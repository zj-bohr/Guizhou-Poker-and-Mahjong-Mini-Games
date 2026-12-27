import { describe, expect, it } from 'vitest';
import { toMessageView } from '../../src/modules/projections/message';
import {
  toMemberJoinedData,
  toRoomSnapshot,
  type SnapshotMemberRow,
  type SnapshotRoomRow,
} from '../../src/modules/projections/room';

const room: SnapshotRoomRow & { activeCode: string; secretInternal: string } = {
  id: 'room-1',
  code: '123456',
  activeCode: '123456',
  status: 'WAITING',
  ownerId: 'u-owner',
  maxPlayers: 4,
  allowSpectators: true,
  spectatorLimit: 8,
  eventSeq: 12,
  lastActivityAt: new Date('2026-01-01T10:00:00.000Z'),
  createdAt: new Date('2026-01-01T09:00:00.000Z'),
  secretInternal: 'internal-sentinel',
};

function member(
  id: string,
  role: 'OWNER' | 'PLAYER' | 'SPECTATOR',
  seatNo: number | null,
  extra: Record<string, unknown> = {},
): SnapshotMemberRow & Record<string, unknown> {
  return {
    role,
    seatNo,
    isReady: false,
    joinedAt: new Date('2026-01-01T09:30:00.000Z'),
    user: {
      id,
      nickname: `昵称-${id}`,
      avatarUrl: null,
      // 模拟数据库查询意外带出的敏感字段，投影必须丢弃。
      ...({ openid: `openid-${id}`, sessionKey: `session-${id}` } as Record<string, unknown>),
    },
    ...extra,
  } as SnapshotMemberRow & Record<string, unknown>;
}

const rows = [
  member('u-owner', 'OWNER', 1),
  member('u-player', 'PLAYER', 2),
  member('u-spectator', 'SPECTATOR', null),
];

describe('room snapshot projection', () => {
  it('builds an owner snapshot with owner capabilities', () => {
    const snapshot = toRoomSnapshot(room, rows, 'u-owner');
    expect(snapshot).not.toBeNull();
    expect(snapshot?.viewer).toEqual({ userId: 'u-owner', role: 'OWNER', seatNo: 1 });
    expect(snapshot?.capabilities).toMatchObject({
      canSendText: true,
      canManageRoom: true,
      canCloseRoom: true,
      canLeave: false,
      canShare: true,
    });
    expect(snapshot?.members.map((m) => [m.userId, m.role, m.seatNo])).toEqual([
      ['u-owner', 'OWNER', 1],
      ['u-player', 'PLAYER', 2],
    ]);
    expect(snapshot?.spectators.map((s) => s.userId)).toEqual(['u-spectator']);
    expect(snapshot?.spectatorCount).toBe(1);
    expect(snapshot?.eventSeq).toBe(12);
  });

  it('builds a read-only spectator snapshot', () => {
    const snapshot = toRoomSnapshot(room, rows, 'u-spectator');
    expect(snapshot?.viewer).toEqual({ userId: 'u-spectator', role: 'SPECTATOR', seatNo: null });
    expect(snapshot?.capabilities).toEqual({
      canSendText: false,
      canManageRoom: false,
      canCloseRoom: false,
      canLeave: true,
      canShare: false,
      canVote: false,
      canStartGame: false,
      canSendVoice: false,
      canApproveVote: false,
    });
  });

  it('uses a whitelist and never leaks openid, session keys or internal room fields', () => {
    const snapshot = toRoomSnapshot(room, rows, 'u-owner');
    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain('openid-');
    expect(serialized).not.toContain('session-');
    expect(serialized).not.toContain('internal-sentinel');
    expect(serialized).not.toContain('activeCode');
    expect(serialized).not.toContain('leftAt');
    expect(serialized).not.toContain('sessionKey');
  });

  it('returns null for non-members', () => {
    expect(toRoomSnapshot(room, rows, 'u-stranger')).toBeNull();
  });

  it('projects member joined events without private fields', () => {
    const data = toMemberJoinedData(rows[2]);
    expect(data.member.role).toBe('SPECTATOR');
    expect(data.member.seatNo).toBeNull();
    expect(JSON.stringify(data)).not.toContain('openid-');
  });
});

describe('message projection', () => {
  it('projects text messages with sender and system messages without sender', () => {
    const text = toMessageView({
      id: 'm1',
      seq: 5,
      kind: 'TEXT',
      content: '你好',
      createdAt: new Date('2026-01-01T10:00:00.000Z'),
      sender: { id: 'u1', nickname: '小明', ...({ openid: 'secret' } as Record<string, unknown>) },
    });
    expect(text).toEqual({
      id: 'm1',
      seq: 5,
      kind: 'TEXT',
      sender: { userId: 'u1', nickname: '小明' },
      content: '你好',
      createdAt: '2026-01-01T10:00:00.000Z',
    });
    expect(JSON.stringify(text)).not.toContain('secret');

    const system = toMessageView({
      id: 'm2',
      seq: 6,
      kind: 'SYSTEM',
      content: '小明 加入了房间',
      createdAt: new Date('2026-01-01T10:01:00.000Z'),
      sender: null,
    });
    expect(system.sender).toBeNull();
    expect(system.kind).toBe('SYSTEM');
  });
});
