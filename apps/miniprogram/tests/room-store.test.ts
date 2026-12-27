import { describe, expect, it } from 'vitest';
import {
  applyRevoked,
  applySnapshot,
  beginSync,
  completeSync,
  createRoomState,
  initRoomState,
  mergeMessages,
  receiveEvent,
  upsertMessage,
} from '../miniprogram/stores/room';
import type {
  MessageView,
  RoomEventEnvelope,
  RoomMemberView,
  RoomView,
} from '../miniprogram/types/protocol';

function member(userId: string, role: 'OWNER' | 'PLAYER', seatNo: number): RoomMemberView {
  return {
    userId,
    nickname: `昵称-${userId}`,
    avatarUrl: null,
    role,
    seatNo,
    isReady: false,
    joinedAt: '2026-01-01T09:00:00.000Z',
  };
}

function makeRoom(overrides: Partial<RoomView> = {}): RoomView {
  return {
    id: 'room-1',
    code: '123456',
    status: 'WAITING',
    ownerId: 'u-owner',
    maxPlayers: 4,
    allowSpectators: true,
    spectatorLimit: 8,
    eventSeq: 3,
    lastActivityAt: '2026-01-01T09:00:00.000Z',
    createdAt: '2026-01-01T09:00:00.000Z',
    viewer: { userId: 'u-owner', role: 'OWNER', seatNo: 1 },
    capabilities: {
      canSendText: true,
      canManageRoom: true,
      canCloseRoom: true,
      canLeave: false,
      canShare: true,
      canVote: false,
      canStartGame: false,
      canSendVoice: false,
      canApproveVote: false,
    },
    members: [member('u-owner', 'OWNER', 1)],
    spectators: [],
    spectatorCount: 0,
    ...overrides,
  };
}

function event(seq: number, type: string, data: unknown): RoomEventEnvelope {
  return {
    v: 1,
    roomId: 'room-1',
    seq,
    type,
    audience: 'ALL',
    ts: '2026-01-01T09:00:00.000Z',
    data,
  };
}

function message(id: string, seq: number, content: string): MessageView {
  return {
    id,
    seq,
    kind: 'TEXT',
    sender: { userId: 'u-player', nickname: '玩家-玩家' },
    content,
    createdAt: '2026-01-01T09:05:00.000Z',
  };
}

describe('room store', () => {
  it('initializes from a snapshot and enters sync mode', () => {
    const state = initRoomState(makeRoom());
    expect(state.room?.id).toBe('room-1');
    expect(state.lastSeq).toBe(3);
    expect(state.syncing).toBe(true);
    expect(state.messages).toEqual([]);
    expect(state.closed).toBe(false);
  });

  it('applies an in-order member join, update, message and leave sequence', () => {
    let state = { ...initRoomState(makeRoom()), syncing: false };

    const joined = receiveEvent(
      state,
      event(4, 'member.joined', {
        member: {
          userId: 'u-player',
          nickname: '玩家-bob',
          avatarUrl: null,
          role: 'PLAYER',
          seatNo: 2,
          isReady: false,
          joinedAt: '2026-01-01T09:01:00.000Z',
        },
      }),
    );
    expect(joined.needSync).toBe(false);
    state = joined.state;
    expect(state.lastSeq).toBe(4);
    expect(state.room?.members.map((item) => item.seatNo)).toEqual([1, 2]);

    state = receiveEvent(
      state,
      event(5, 'member.joined', {
        member: {
          userId: 'u-spec',
          nickname: '观战者',
          avatarUrl: null,
          role: 'SPECTATOR',
          seatNo: null,
          isReady: false,
          joinedAt: '2026-01-01T09:02:00.000Z',
        },
      }),
    ).state;
    expect(state.room?.spectators.map((item) => item.userId)).toEqual(['u-spec']);
    expect(state.room?.spectatorCount).toBe(1);
    expect(state.room?.members).toHaveLength(2);

    state = receiveEvent(
      state,
      event(6, 'message.created', { message: message('m1', 6, '大家好') }),
    ).state;
    expect(state.messages.map((item) => item.content)).toEqual(['大家好']);

    state = receiveEvent(
      state,
      event(7, 'room.updated', { allowSpectators: false, spectatorLimit: 3 }),
    ).state;
    expect(state.room?.allowSpectators).toBe(false);
    expect(state.room?.spectatorLimit).toBe(3);

    state = receiveEvent(
      state,
      event(8, 'member.left', { userId: 'u-spec', role: 'SPECTATOR', seatNo: null }),
    ).state;
    expect(state.room?.spectators).toEqual([]);
    expect(state.room?.spectatorCount).toBe(0);

    state = receiveEvent(state, event(9, 'room.closed', { closedAt: '2026-01-01T09:10:00.000Z' })).state;
    expect(state.closed).toBe(true);
    expect(state.room?.status).toBe('CLOSED');
  });

  it('ignores duplicate and stale events', () => {
    const base = { ...initRoomState(makeRoom()), syncing: false, lastSeq: 5 };
    const result = receiveEvent(base, event(5, 'message.created', { message: message('m5', 5, '旧') }));
    expect(result.state).toBe(base);
    expect(result.needSync).toBe(false);
  });

  it('detects a gap, buffers live events and resolves them on sync.complete', () => {
    let state = { ...initRoomState(makeRoom()), syncing: false, lastSeq: 5 };

    const gap = receiveEvent(state, event(8, 'message.created', { message: message('m8', 8, '八') }));
    expect(gap.needSync).toBe(true);
    expect(gap.afterSeq).toBe(5);
    expect(gap.state.syncing).toBe(true);
    expect(gap.state.buffer.map((item) => item.seq)).toEqual([8]);
    state = gap.state;

    const buffered = receiveEvent(state, event(9, 'message.created', { message: message('m9', 9, '九') }));
    expect(buffered.needSync).toBe(false);
    expect(buffered.state.buffer.map((item) => item.seq)).toEqual([8, 9]);
    state = buffered.state;

    const completed = completeSync(state, 9);
    expect(completed.syncing).toBe(false);
    expect(completed.lastSeq).toBe(9);
    expect(completed.messages.map((item) => item.content)).toEqual(['八', '九']);
  });

  it('applies filtered replay events during sync and advances to sync.complete seq', () => {
    const state = {
      ...initRoomState(makeRoom()),
      lastSeq: 5,
      syncing: true,
      buffer: [
        event(7, 'message.created', { message: message('m7', 7, '七') }),
        event(9, 'message.created', { message: message('m9', 9, '九') }),
      ],
    };
    const completed = completeSync(state, 10);
    expect(completed.lastSeq).toBe(10);
    expect(completed.messages.map((item) => item.seq)).toEqual([7, 9]);
    expect(completed.syncing).toBe(false);
  });

  it('applies a snapshot, filters stale buffered events and keeps messages for the same room', () => {
    const state = {
      ...initRoomState(makeRoom()),
      messages: [message('m1', 1, '已有消息')],
      syncing: true,
      buffer: [
        event(3, 'message.created', { message: message('m3', 3, '旧') }),
        event(5, 'message.created', { message: message('m5', 5, '新') }),
      ],
    };
    const snapshot = makeRoom({ eventSeq: 4, members: [member('u-owner', 'OWNER', 1), member('u-player', 'PLAYER', 2)] });
    const next = applySnapshot(state, snapshot);
    expect(next.lastSeq).toBe(4);
    expect(next.room?.members).toHaveLength(2);
    expect(next.messages.map((item) => item.id)).toEqual(['m1']);
    expect(next.buffer.map((item) => item.seq)).toEqual([5]);

    const otherRoom = applySnapshot(next, makeRoom({ id: 'room-2', eventSeq: 1 }));
    expect(otherRoom.messages).toEqual([]);
    expect(otherRoom.room?.id).toBe('room-2');
  });

  it('handles revocation, beginSync and message merging helpers', () => {
    let state = initRoomState(makeRoom());
    state = beginSync({ ...state, syncing: false, buffer: [event(4, 'x', {})] });
    expect(state.syncing).toBe(true);
    expect(state.buffer).toEqual([]);

    const revoked = applyRevoked(state, 'SPECTATOR_DISABLED');
    expect(revoked.revokedReason).toBe('SPECTATOR_DISABLED');
    expect(revoked.syncing).toBe(false);

    const merged = mergeMessages(
      [message('m2', 2, '二'), message('m1', 1, '一')],
      [message('m3', 3, '三'), message('m2', 2, '二-更新')],
    );
    expect(merged.map((item) => item.seq)).toEqual([1, 2, 3]);
    expect(merged[1]?.content).toBe('二-更新');

    const upserted = upsertMessage({ ...createRoomState(), room: makeRoom() }, message('m1', 1, '一'));
    expect(upserted.messages).toHaveLength(1);
  });

  it('ignores malformed or unknown events without crashing', () => {
    const base = { ...initRoomState(makeRoom()), syncing: false };
    const unknown = receiveEvent(base, event(4, 'game.unknown', { anything: true }));
    expect(unknown.state.lastSeq).toBe(4);
    expect(unknown.state.room).toEqual(base.room);

    const badJoin = receiveEvent(base, event(4, 'member.joined', { member: { role: 'PLAYER' } }));
    expect(badJoin.state.room?.members).toHaveLength(1);
  });
});
