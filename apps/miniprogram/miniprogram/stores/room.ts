import type {
  MessageView,
  RoomEventEnvelope,
  RoomMemberView,
  RoomSpectatorView,
  RoomView,
} from '../types/protocol';

export interface RoomState {
  room: RoomView | null;
  messages: MessageView[];
  lastSeq: number;
  syncing: boolean;
  buffer: RoomEventEnvelope[];
  closed: boolean;
  revokedReason: string | null;
}

export interface ReceiveEventResult {
  state: RoomState;
  needSync: boolean;
  afterSeq: number | null;
}

export function createRoomState(): RoomState {
  return {
    room: null,
    messages: [],
    lastSeq: 0,
    syncing: false,
    buffer: [],
    closed: false,
    revokedReason: null,
  };
}

export function initRoomState(snapshot: RoomView): RoomState {
  return {
    room: snapshot,
    messages: [],
    lastSeq: snapshot.eventSeq,
    syncing: true,
    buffer: [],
    closed: snapshot.status === 'CLOSED',
    revokedReason: null,
  };
}

/** 重连或首次建立 WS 前调用：进入同步态，等待快照/补发后的 sync.complete。 */
export function beginSync(state: RoomState): RoomState {
  return { ...state, syncing: true, buffer: [] };
}

/** 跳号时 receiveEvent 已把状态置为同步态并缓存触发事件，这里只需补发 sync 请求。 */
export function applySnapshot(state: RoomState, snapshot: RoomView): RoomState {
  const sameRoom = state.room?.id === snapshot.id;
  return {
    ...state,
    room: snapshot,
    messages: sameRoom ? state.messages : [],
    lastSeq: snapshot.eventSeq,
    buffer: state.buffer.filter((event) => event.seq > snapshot.eventSeq),
    closed: state.closed || snapshot.status === 'CLOSED',
  };
}

export function receiveEvent(state: RoomState, event: RoomEventEnvelope): ReceiveEventResult {
  if (!state.room || event.roomId !== state.room.id || state.revokedReason) {
    return { state, needSync: false, afterSeq: null };
  }
  if (state.syncing) {
    return {
      state: { ...state, buffer: pushBuffer(state.buffer, event) },
      needSync: false,
      afterSeq: null,
    };
  }
  if (state.closed) {
    return { state, needSync: false, afterSeq: null };
  }
  if (event.seq <= state.lastSeq) {
    return { state, needSync: false, afterSeq: null };
  }
  if (event.seq > state.lastSeq + 1) {
    return {
      state: { ...state, syncing: true, buffer: pushBuffer([], event) },
      needSync: true,
      afterSeq: state.lastSeq,
    };
  }
  const next = applyEvent({ ...state, lastSeq: event.seq }, event);
  return { state: next, needSync: false, afterSeq: null };
}

export function completeSync(state: RoomState, seq: number): RoomState {
  const pending = state.buffer.slice().sort((a, b) => a.seq - b.seq);
  let next: RoomState = { ...state, syncing: false, buffer: [] };
  for (const event of pending) {
    if (event.seq <= next.lastSeq) continue;
    next = applyEvent({ ...next, lastSeq: event.seq }, event);
  }
  if (seq > next.lastSeq) {
    next = { ...next, lastSeq: seq };
  }
  return next;
}

export function applyRevoked(state: RoomState, reason: string): RoomState {
  return { ...state, revokedReason: reason, syncing: false, buffer: [] };
}

export function mergeMessages(existing: MessageView[], incoming: MessageView[]): MessageView[] {
  if (incoming.length === 0) return existing;
  const byId = new Map<string, MessageView>();
  for (const message of existing) byId.set(message.id, message);
  for (const message of incoming) byId.set(message.id, message);
  return Array.from(byId.values()).sort((a, b) => a.seq - b.seq);
}

export function upsertMessage(state: RoomState, message: MessageView): RoomState {
  return { ...state, messages: mergeMessages(state.messages, [message]) };
}

function pushBuffer(buffer: RoomEventEnvelope[], event: RoomEventEnvelope): RoomEventEnvelope[] {
  if (buffer.some((item) => item.seq === event.seq)) return buffer;
  return [...buffer, event];
}

function asRecord(value: unknown): Record<string, any> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, any>) : null;
}

function applyEvent(state: RoomState, event: RoomEventEnvelope): RoomState {
  const room = state.room;
  if (!room) return state;

  switch (event.type) {
    case 'room.updated': {
      const data = asRecord(event.data);
      if (!data) return state;
      const allowSpectators =
        typeof data.allowSpectators === 'boolean' ? data.allowSpectators : room.allowSpectators;
      const spectatorLimit =
        typeof data.spectatorLimit === 'number' ? data.spectatorLimit : room.spectatorLimit;
      return { ...state, room: { ...room, allowSpectators, spectatorLimit } };
    }
    case 'member.joined': {
      const member = asRecord(asRecord(event.data)?.member);
      if (
        !member ||
        typeof member.userId !== 'string' ||
        (member.role !== 'OWNER' && member.role !== 'PLAYER' && member.role !== 'SPECTATOR')
      ) {
        return state;
      }
      const userId = member.userId as string;
      let members = room.members.filter((item) => item.userId !== userId);
      let spectators = room.spectators.filter((item) => item.userId !== userId);
      if (member.role === 'SPECTATOR') {
        const spectator: RoomSpectatorView = {
          userId,
          nickname: typeof member.nickname === 'string' ? member.nickname : '',
          avatarUrl: typeof member.avatarUrl === 'string' ? member.avatarUrl : null,
          joinedAt: typeof member.joinedAt === 'string' ? member.joinedAt : '',
        };
        spectators = [...spectators, spectator].sort((a, b) =>
          a.joinedAt.localeCompare(b.joinedAt),
        );
      } else {
        if (typeof member.seatNo !== 'number') return state;
        const player: RoomMemberView = {
          userId,
          nickname: typeof member.nickname === 'string' ? member.nickname : '',
          avatarUrl: typeof member.avatarUrl === 'string' ? member.avatarUrl : null,
          role: member.role === 'OWNER' ? 'OWNER' : 'PLAYER',
          seatNo: member.seatNo,
          isReady: Boolean(member.isReady),
          joinedAt: typeof member.joinedAt === 'string' ? member.joinedAt : '',
        };
        members = [...members, player].sort((a, b) => a.seatNo - b.seatNo);
      }
      return {
        ...state,
        room: { ...room, members, spectators, spectatorCount: spectators.length },
      };
    }
    case 'member.left': {
      const data = asRecord(event.data);
      if (!data || typeof data.userId !== 'string') return state;
      const userId = data.userId as string;
      const members = room.members.filter((item) => item.userId !== userId);
      const spectators = room.spectators.filter((item) => item.userId !== userId);
      return {
        ...state,
        room: { ...room, members, spectators, spectatorCount: spectators.length },
      };
    }
    case 'message.created': {
      const message = asRecord(asRecord(event.data)?.message) as MessageView | null;
      if (!message || typeof message.id !== 'string' || typeof message.seq !== 'number') {
        return state;
      }
      return { ...state, messages: mergeMessages(state.messages, [message]) };
    }
    case 'room.closed': {
      return {
        ...state,
        closed: true,
        room: { ...room, status: 'CLOSED' },
      };
    }
    default:
      return state;
  }
}
