import {
  applyRevoked,
  applySnapshot,
  beginSync,
  completeSync,
  createRoomState,
  initRoomState,
  mergeMessages,
  receiveEvent,
  type RoomState,
} from '../stores/room';
import type {
  MemberRole,
  MessagePage,
  MessageView,
  RoomMemberView,
  RoomSpectatorView,
  RoomView,
  ServerFrame,
} from '../types/protocol';
import { apiGet, apiPost, apiPut } from './api';
import { getToken } from './session';
import { RoomSocket, type WsStatus } from './ws';

export type RoomMode = 'play' | 'spectate';

export interface RoomPageView {
  room: RoomView | null;
  members: RoomMemberView[];
  spectators: RoomSpectatorView[];
  spectatorCount: number;
  spectatorLimit: number;
  allowSpectators: boolean;
  messages: MessageView[];
  viewerId: string;
  viewerRole: MemberRole | '';
  canSendText: boolean;
  canManageRoom: boolean;
  canCloseRoom: boolean;
  canLeave: boolean;
  canShare: boolean;
  wsStatus: WsStatus;
  hasMore: boolean;
  loadingMore: boolean;
  closed: boolean;
  revokedReason: string;
}

export interface RoomRuntimeCallbacks {
  onChange: () => void;
  onRevoked: (reason: string) => void;
  onClosed: () => void;
  onError: (message: string) => void;
}

export function emptyRoomPageView(): RoomPageView {
  return {
    room: null,
    members: [],
    spectators: [],
    spectatorCount: 0,
    spectatorLimit: 8,
    allowSpectators: false,
    messages: [],
    viewerId: '',
    viewerRole: '',
    canSendText: false,
    canManageRoom: false,
    canCloseRoom: false,
    canLeave: false,
    canShare: false,
    wsStatus: 'connecting',
    hasMore: false,
    loadingMore: false,
    closed: false,
    revokedReason: '',
  };
}

function newClientMsgId(): string {
  return `msg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export class RoomRuntime {
  state: RoomState = createRoomState();
  wsStatus: WsStatus = 'connecting';
  hasMore = false;
  nextBeforeSeq: number | null = null;
  loadingMore = false;

  private socket: RoomSocket | null = null;
  private stopped = false;
  private closedNotified = false;
  private revokedNotified = false;

  constructor(private readonly callbacks: RoomRuntimeCallbacks) {}

  async enter(code: string, mode: RoomMode): Promise<RoomView> {
    const result = await apiPost<{ room: RoomView }>('/api/v1/rooms/join', { code, mode });
    this.state = initRoomState(result.room);
    this.hasMore = false;
    this.nextBeforeSeq = null;
    this.loadingMore = false;
    this.closedNotified = false;
    this.revokedNotified = false;
    this.wsStatus = 'connecting';
    this.callbacks.onChange();
    return result.room;
  }

  async loadInitialMessages(): Promise<void> {
    const room = this.state.room;
    if (!room) return;
    const page = await apiGet<MessagePage>(`/api/v1/rooms/${room.id}/messages?limit=50`);
    this.state = {
      ...this.state,
      messages: mergeMessages(this.state.messages, page.messages),
    };
    this.nextBeforeSeq = page.nextBeforeSeq;
    this.hasMore = page.nextBeforeSeq !== null;
    this.callbacks.onChange();
  }

  connect(): void {
    const room = this.state.room;
    if (!room || this.stopped) return;
    const token = getToken();
    if (!token) {
      this.callbacks.onError('登录状态已失效，请重新进入房间');
      return;
    }
    const role = room.viewer.role === 'SPECTATOR' ? 'spectator' : 'player';
    this.socket = new RoomSocket({
      roomId: room.id,
      role,
      token,
      getAfterSeq: () => (this.state.lastSeq > 0 ? this.state.lastSeq : undefined),
      onFrame: (frame) => this.handleFrame(frame),
      onStatus: (status) => this.handleStatus(status),
    });
    this.socket.start();
  }

  reconnect(): void {
    if (this.stopped) return;
    if (this.socket) {
      this.socket.ensureConnected();
    } else if (this.state.room) {
      this.connect();
    }
  }

  stop(): void {
    this.stopped = true;
    const socket = this.socket;
    this.socket = null;
    socket?.stop();
  }

  async loadOlderMessages(): Promise<void> {
    const room = this.state.room;
    if (!room || this.loadingMore || !this.hasMore || this.nextBeforeSeq === null) return;
    this.loadingMore = true;
    this.callbacks.onChange();
    try {
      const page = await apiGet<MessagePage>(
        `/api/v1/rooms/${room.id}/messages?limit=50&beforeSeq=${this.nextBeforeSeq}`,
      );
      this.state = {
        ...this.state,
        messages: mergeMessages(this.state.messages, page.messages),
      };
      this.nextBeforeSeq = page.nextBeforeSeq;
      this.hasMore = page.nextBeforeSeq !== null;
    } finally {
      this.loadingMore = false;
      this.callbacks.onChange();
    }
  }

  async sendText(content: string): Promise<MessageView> {
    const room = this.state.room;
    if (!room) throw new Error('房间不存在');
    const result = await apiPost<{ message: MessageView }>(
      `/api/v1/rooms/${room.id}/messages/text`,
      { content, clientMsgId: newClientMsgId() },
    );
    this.state = {
      ...this.state,
      messages: mergeMessages(this.state.messages, [result.message]),
    };
    this.callbacks.onChange();
    return result.message;
  }

  async updateSettings(patch: {
    allowSpectators?: boolean;
    spectatorLimit?: number;
  }): Promise<RoomView> {
    const room = this.state.room;
    if (!room) throw new Error('房间不存在');
    const result = await apiPut<{ room: RoomView }>(`/api/v1/rooms/${room.id}/settings`, patch);
    this.applyServerSnapshot(result.room);
    return result.room;
  }

  async leave(): Promise<void> {
    const room = this.state.room;
    if (!room) return;
    await apiPost<unknown>(`/api/v1/rooms/${room.id}/leave`);
    this.stop();
  }

  async closeRoom(): Promise<void> {
    const room = this.state.room;
    if (!room) return;
    await apiPost<unknown>(`/api/v1/rooms/${room.id}/close`);
    this.stop();
  }

  getView(): RoomPageView {
    const room = this.state.room;
    const caps = room?.capabilities;
    return {
      room,
      members: room?.members ?? [],
      spectators: room?.spectators ?? [],
      spectatorCount: room?.spectatorCount ?? 0,
      spectatorLimit: room?.spectatorLimit ?? 8,
      allowSpectators: room?.allowSpectators ?? false,
      messages: this.state.messages,
      viewerId: room?.viewer.userId ?? '',
      viewerRole: room?.viewer.role ?? '',
      canSendText: caps?.canSendText ?? false,
      canManageRoom: caps?.canManageRoom ?? false,
      canCloseRoom: caps?.canCloseRoom ?? false,
      canLeave: caps?.canLeave ?? false,
      canShare: caps?.canShare ?? false,
      wsStatus: this.wsStatus,
      hasMore: this.hasMore,
      loadingMore: this.loadingMore,
      closed: this.state.closed,
      revokedReason: this.state.revokedReason ?? '',
    };
  }

  private applyServerSnapshot(room: RoomView): void {
    if (!this.state.room || this.state.room.id !== room.id) return;
    // REST 快照不包含消息时间线，因此不能把 lastSeq 直接推进到快照的 eventSeq，
    // 否则同一批变更里的 message.created 事件会被当成旧事件丢弃。这里只更新房间视图，
    // 事件序号仍由 WebSocket 的 event / sync.complete 推进，消息不会漏。
    this.state = {
      ...this.state,
      room,
      closed: this.state.closed || room.status === 'CLOSED',
    };
    this.callbacks.onChange();
  }

  private handleStatus(status: WsStatus): void {
    if (this.stopped) return;
    if (status === 'connecting' || status === 'reconnecting') {
      this.state = beginSync(this.state);
    }
    this.wsStatus = status;
    this.callbacks.onChange();
  }

  private handleFrame(frame: ServerFrame): void {
    if (this.stopped) return;
    switch (frame.type) {
      case 'room.snapshot': {
        this.state = applySnapshot(this.state, frame.snapshot);
        this.callbacks.onChange();
        this.notifyIfClosed();
        break;
      }
      case 'event': {
        const result = receiveEvent(this.state, frame.event);
        this.state = result.state;
        if (result.needSync && result.afterSeq !== null) {
          this.socket?.sync(result.afterSeq);
        }
        this.callbacks.onChange();
        this.notifyIfClosed();
        break;
      }
      case 'sync.complete': {
        this.state = completeSync(this.state, frame.seq);
        this.callbacks.onChange();
        this.notifyIfClosed();
        break;
      }
      case 'access.revoked': {
        this.handleRevoked(frame.reason);
        break;
      }
      case 'error': {
        if (!this.state.closed && !this.state.revokedReason) {
          this.callbacks.onError(frame.error.message);
        }
        break;
      }
      case 'hello':
      case 'pong':
      default:
        break;
    }
  }

  private handleRevoked(reason: string): void {
    if (this.revokedNotified) return;
    this.revokedNotified = true;
    this.state = applyRevoked(this.state, reason);
    this.stopped = true;
    const socket = this.socket;
    this.socket = null;
    socket?.stop();
    this.wsStatus = 'closed';
    this.callbacks.onChange();
    this.callbacks.onRevoked(reason);
  }

  private notifyIfClosed(): void {
    if (this.state.closed && !this.closedNotified) {
      this.closedNotified = true;
      this.callbacks.onClosed();
    }
  }
}
