import { describe, expect, it } from 'vitest';
import {
  AppMessageError,
  normalizeClientMsgId,
  normalizeMessageContent,
} from '../../src/domain/message-content';
import {
  canLeave,
  canManageRoom,
  canSendText,
  capabilitiesFor,
  roleMatchesWsRole,
  wsRoleFor,
} from '../../src/domain/permissions';
import { generateRoomCode, isValidRoomCode } from '../../src/domain/room-code';
import {
  assertCanTransition,
  canCloseInP0,
  canTransition,
  isRoomExpired,
  isTerminalStatus,
} from '../../src/domain/room-state';

describe('room state machine', () => {
  it('defines the full transition table and a terminal CLOSED state', () => {
    expect(canTransition('WAITING', 'PLAYING')).toBe(true);
    expect(canTransition('WAITING', 'CLOSED')).toBe(true);
    expect(canTransition('PLAYING', 'SETTLED')).toBe(true);
    expect(canTransition('SETTLED', 'WAITING')).toBe(true);
    expect(canTransition('CLOSED', 'WAITING')).toBe(false);
    expect(isTerminalStatus('CLOSED')).toBe(true);
    expect(() => assertCanTransition('CLOSED', 'WAITING')).toThrow(/非法房间状态迁移/);
  });

  it('only allows closing WAITING rooms in P0', () => {
    expect(canCloseInP0('WAITING')).toBe(true);
    expect(canCloseInP0('PLAYING')).toBe(false);
    expect(canCloseInP0('SETTLED')).toBe(false);
    expect(canCloseInP0('CLOSED')).toBe(false);
  });

  it('expires only WAITING rooms after the idle TTL', () => {
    const now = new Date('2026-01-01T12:00:00.000Z');
    const old = new Date('2026-01-01T11:59:00.000Z');
    expect(isRoomExpired({ status: 'WAITING', lastActivityAt: old }, now, 0.5)).toBe(true);
    expect(isRoomExpired({ status: 'WAITING', lastActivityAt: old }, now, 5)).toBe(false);
    expect(isRoomExpired({ status: 'PLAYING', lastActivityAt: old }, now, 0.5)).toBe(false);
  });
});

describe('permissions', () => {
  it('keeps spectators read-only while allowing them to leave', () => {
    const caps = capabilitiesFor('SPECTATOR');
    expect(caps).toMatchObject({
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
    expect(canSendText('SPECTATOR')).toBe(false);
    expect(canManageRoom('SPECTATOR')).toBe(false);
  });

  it('allows owner and players to chat, owner to manage, owner cannot leave', () => {
    expect(canSendText('OWNER')).toBe(true);
    expect(canSendText('PLAYER')).toBe(true);
    expect(canManageRoom('OWNER')).toBe(true);
    expect(canManageRoom('PLAYER')).toBe(false);
    expect(canLeave('OWNER')).toBe(false);
    expect(canLeave('PLAYER')).toBe(true);
    expect(canLeave('SPECTATOR')).toBe(true);
  });

  it('maps database roles to websocket roles', () => {
    expect(wsRoleFor('OWNER')).toBe('player');
    expect(wsRoleFor('PLAYER')).toBe('player');
    expect(wsRoleFor('SPECTATOR')).toBe('spectator');
    expect(roleMatchesWsRole('SPECTATOR', 'player')).toBe(false);
    expect(roleMatchesWsRole('PLAYER', 'player')).toBe(true);
  });
});

describe('room code', () => {
  it('generates six digit codes', () => {
    const code = generateRoomCode((min, max) => {
      expect(min).toBe(100000);
      expect(max).toBe(1000000);
      return 123456;
    });
    expect(code).toBe('123456');
    expect(isValidRoomCode(code)).toBe(true);
  });

  it('always generates a valid code with real randomness', () => {
    for (let i = 0; i < 200; i += 1) {
      expect(isValidRoomCode(generateRoomCode())).toBe(true);
    }
  });

  it('rejects codes with leading zero or wrong length', () => {
    expect(isValidRoomCode('012345')).toBe(false);
    expect(isValidRoomCode('12345')).toBe(false);
    expect(isValidRoomCode('1234567')).toBe(false);
    expect(isValidRoomCode('12a456')).toBe(false);
  });
});

describe('message content', () => {
  it('normalizes whitespace and counts unicode code points', () => {
    expect(normalizeMessageContent('  你好\r\n世界  ', 200)).toBe('你好\n世界');
    expect(normalizeMessageContent('😀😀', 2)).toBe('😀😀');
    expect(() => normalizeMessageContent('😀😀😀', 2)).toThrow(AppMessageError);
  });

  it('rejects empty and control characters', () => {
    expect(() => normalizeMessageContent('   ', 200)).toThrow(/不能为空/);
    expect(() => normalizeMessageContent('a\u0000b', 200)).toThrow(/控制字符/);
    expect(() => normalizeMessageContent('a\u0007b', 200)).toThrow(/控制字符/);
  });

  it('validates client message ids', () => {
    expect(normalizeClientMsgId('msg-12345678')).toBe('msg-12345678');
    expect(() => normalizeClientMsgId('short')).toThrow(/clientMsgId/);
    expect(() => normalizeClientMsgId('bad id with spaces')).toThrow(/clientMsgId/);
  });
});
