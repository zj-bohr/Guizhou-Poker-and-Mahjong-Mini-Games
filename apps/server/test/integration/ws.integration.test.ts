import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { StoredRoomEvent } from '../../src/realtime/event-types';
import {
  auth,
  createRoom,
  createTestApp,
  devLogin,
  joinByCode,
  listen,
  resetAll,
  sendText,
  WsTestClient,
} from './helpers';

describe('P0 realtime websocket (integration)', () => {
  let app: FastifyInstance;
  let port: number;

  beforeEach(async () => {
    app = await createTestApp();
    await app.ready();
    port = await listen(app);
    await resetAll(app);
  });

  afterEach(async () => {
    await app.close();
  });

  it('authenticates, sends role-projected snapshots, broadcasts messages and answers ping', async () => {
    const owner = await devLogin(app, 'owner');
    const bob = await devLogin(app, 'bob');
    const carol = await devLogin(app, 'carol');
    const room = await createRoom(app, owner.token);
    expect((await joinByCode(app, bob.token, room.code, 'play')).statusCode).toBe(200);
    expect((await joinByCode(app, carol.token, room.code, 'spectate')).statusCode).toBe(200);

    const ownerClient = await WsTestClient.connect(port);
    const bobClient = await WsTestClient.connect(port);
    const carolClient = await WsTestClient.connect(port);
    try {
      const ownerAuth = await ownerClient.auth(owner.token, room.id, 'player');
      const bobAuth = await bobClient.auth(bob.token, room.id, 'player');
      const carolAuth = await carolClient.auth(carol.token, room.id, 'spectator');

      expect(ownerAuth.hello).toMatchObject({ roomId: room.id, role: 'player' });
      expect(carolAuth.hello).toMatchObject({ roomId: room.id, role: 'spectator' });

      const ownerSnapshot = ownerClient.frames.find((frame) => frame.type === 'room.snapshot');
      const carolSnapshot = carolClient.frames.find((frame) => frame.type === 'room.snapshot');
      expect(ownerSnapshot.snapshot.viewer).toMatchObject({ role: 'OWNER', seatNo: 1 });
      expect(ownerSnapshot.snapshot.capabilities).toMatchObject({ canSendText: true });
      expect(carolSnapshot.snapshot.viewer).toMatchObject({ role: 'SPECTATOR', seatNo: null });
      expect(carolSnapshot.snapshot.capabilities).toMatchObject({
        canSendText: false,
        canManageRoom: false,
        canLeave: true,
      });
      expect(ownerAuth.complete.seq).toBe(ownerSnapshot.snapshot.eventSeq);
      expect(bobAuth.complete.seq).toBeGreaterThan(0);

      const sent = await sendText(app, bob.token, room.id, '实时消息', 'msg-ws-0001');
      expect(sent.statusCode).toBe(201);
      const seq = sent.json().message.seq as number;

      for (const client of [ownerClient, bobClient, carolClient]) {
        const frame = await client.waitForEvent(seq);
        expect(frame.event.type).toBe('message.created');
        expect(frame.event.data.message.content).toBe('实时消息');
        expect(frame.event.audience).toBe('ALL');
      }

      ownerClient.send({ type: 'ping', nonce: 'n-1' });
      const pong = await ownerClient.waitFor((frame) => frame.type === 'pong');
      expect(pong.nonce).toBe('n-1');
    } finally {
      ownerClient.close();
      bobClient.close();
      carolClient.close();
    }
  });

  it('rejects invalid tokens, role mismatches, non-members and unauthenticated timeouts', async () => {
    const owner = await devLogin(app, 'owner');
    const bob = await devLogin(app, 'bob');
    const dave = await devLogin(app, 'dave');
    const room = await createRoom(app, owner.token);
    expect((await joinByCode(app, bob.token, room.code, 'play')).statusCode).toBe(200);

    const mismatch = await WsTestClient.connect(port);
    mismatch.send({ type: 'auth', token: bob.token, roomId: room.id, role: 'spectator' });
    const mismatchError = await mismatch.waitFor((frame) => frame.type === 'error');
    expect(mismatchError.error.code).toBe('ROLE_MISMATCH');
    expect((await mismatch.waitClose()).code).toBe(4403);

    const nonMember = await WsTestClient.connect(port);
    nonMember.send({ type: 'auth', token: dave.token, roomId: room.id, role: 'spectator' });
    const nonMemberError = await nonMember.waitFor((frame) => frame.type === 'error');
    expect(nonMemberError.error.code).toBe('ROOM_NOT_FOUND');
    expect((await nonMember.waitClose()).code).toBe(4404);

    const badToken = await WsTestClient.connect(port);
    badToken.send({ type: 'auth', token: 'invalid-token-123456', roomId: room.id, role: 'player' });
    const badTokenError = await badToken.waitFor((frame) => frame.type === 'error');
    expect(badTokenError.error.code).toBe('UNAUTHENTICATED');
    expect((await badToken.waitClose()).code).toBe(4401);

    const silent = await WsTestClient.connect(port);
    const timeoutError = await silent.waitFor((frame) => frame.type === 'error');
    expect(timeoutError.error.code).toBe('AUTH_TIMEOUT');
    expect((await silent.waitClose()).code).toBe(4401);
  });

  it('replays missed events on reconnect and supports explicit sync with snapshot fallback', async () => {
    const owner = await devLogin(app, 'owner');
    const bob = await devLogin(app, 'bob');
    const room = await createRoom(app, owner.token);
    expect((await joinByCode(app, bob.token, room.code, 'play')).statusCode).toBe(200);

    const first = await WsTestClient.connect(port);
    const firstAuth = await first.auth(owner.token, room.id, 'player');
    const baseSeq = firstAuth.complete.seq as number;
    first.close();
    await first.waitClose();

    const msg1 = await sendText(app, bob.token, room.id, '离线消息一', 'msg-offline-001');
    const msg2 = await sendText(app, bob.token, room.id, '离线消息二', 'msg-offline-002');
    const seq1 = msg1.json().message.seq as number;
    const seq2 = msg2.json().message.seq as number;
    expect(seq1).toBeGreaterThan(baseSeq);
    expect(seq2).toBeGreaterThan(seq1);

    const resumed = await WsTestClient.connect(port);
    try {
      const resumedAuth = await resumed.auth(owner.token, room.id, 'player', baseSeq);
      expect(resumedAuth.complete.seq).toBe(seq2);
      expect(resumed.frames.some((frame) => frame.type === 'room.snapshot')).toBe(false);
      expect((await resumed.waitForEvent(seq1)).event.data.message.content).toBe('离线消息一');
      expect((await resumed.waitForEvent(seq2)).event.data.message.content).toBe('离线消息二');

      const live = await sendText(app, bob.token, room.id, '在线消息', 'msg-live-00001');
      const liveSeq = live.json().message.seq as number;
      const liveFrame = await resumed.waitForEvent(liveSeq);
      expect(liveFrame.event.data.message.content).toBe('在线消息');

      resumed.send({ type: 'sync', afterSeq: seq1 });
      const complete = await resumed.waitFor(
        (frame) => frame.type === 'sync.complete' && frame.seq === liveSeq,
      );
      expect(complete.seq).toBe(liveSeq);
    } finally {
      resumed.close();
    }

    const invalidCursor = await WsTestClient.connect(port);
    try {
      await invalidCursor.auth(owner.token, room.id, 'player', 999_999);
      expect(invalidCursor.frames.some((frame) => frame.type === 'room.snapshot')).toBe(true);
    } finally {
      invalidCursor.close();
    }
  });

  it('isolates PLAYERS and USER events from spectator connections', async () => {
    const owner = await devLogin(app, 'owner');
    const bob = await devLogin(app, 'bob');
    const carol = await devLogin(app, 'carol');
    const room = await createRoom(app, owner.token);
    expect((await joinByCode(app, bob.token, room.code, 'play')).statusCode).toBe(200);
    expect((await joinByCode(app, carol.token, room.code, 'spectate')).statusCode).toBe(200);

    const ownerClient = await WsTestClient.connect(port);
    const bobClient = await WsTestClient.connect(port);
    const carolClient = await WsTestClient.connect(port);
    try {
      const ownerAuth = await ownerClient.auth(owner.token, room.id, 'player');
      await bobClient.auth(bob.token, room.id, 'player');
      await carolClient.auth(carol.token, room.id, 'spectator');
      const currentSeq = ownerAuth.complete.seq as number;

      const playersEvent: StoredRoomEvent = {
        id: 'synthetic-players-1',
        roomId: room.id,
        seq: currentSeq + 1,
        type: 'game.private.test',
        audience: 'PLAYERS',
        userId: null,
        data: { secret: 'player-hand' },
        createdAt: new Date().toISOString(),
      };
      app.container.wsHub.deliverRoomEvent(playersEvent);
      expect((await ownerClient.waitForEvent(currentSeq + 1)).event.data).toEqual({
        secret: 'player-hand',
      });
      expect((await bobClient.waitForEvent(currentSeq + 1)).event.type).toBe('game.private.test');
      await carolClient.waitForNoFrame(
        (frame) => frame.type === 'event' && frame.event?.seq === currentSeq + 1,
      );

      const userEvent: StoredRoomEvent = {
        id: 'synthetic-user-1',
        roomId: room.id,
        seq: currentSeq + 2,
        type: 'game.private.user',
        audience: 'USER',
        userId: owner.user.id,
        data: { secret: 'owner-only' },
        createdAt: new Date().toISOString(),
      };
      app.container.wsHub.deliverRoomEvent(userEvent);
      expect((await ownerClient.waitForEvent(currentSeq + 2)).event.data).toEqual({
        secret: 'owner-only',
      });
      await bobClient.waitForNoFrame(
        (frame) => frame.type === 'event' && frame.event?.seq === currentSeq + 2,
      );
      await carolClient.waitForNoFrame(
        (frame) => frame.type === 'event' && frame.event?.seq === currentSeq + 2,
      );
    } finally {
      ownerClient.close();
      bobClient.close();
      carolClient.close();
    }
  });

  it('revokes spectators when disabled, kicks leavers and closes everyone when dissolved', async () => {
    const owner = await devLogin(app, 'owner');
    const bob = await devLogin(app, 'bob');
    const carol = await devLogin(app, 'carol');
    const room = await createRoom(app, owner.token, {
      maxPlayers: 2,
      allowSpectators: true,
      spectatorLimit: 2,
    });
    expect((await joinByCode(app, bob.token, room.code, 'play')).statusCode).toBe(200);
    expect((await joinByCode(app, carol.token, room.code, 'spectate')).statusCode).toBe(200);

    const ownerClient = await WsTestClient.connect(port);
    const bobClient = await WsTestClient.connect(port);
    const carolClient = await WsTestClient.connect(port);
    let carolReconnected: WsTestClient | null = null;
    try {
      await ownerClient.auth(owner.token, room.id, 'player');
      await bobClient.auth(bob.token, room.id, 'player');
      await carolClient.auth(carol.token, room.id, 'spectator');

      const disable = await app.inject({
        method: 'PUT',
        url: `/api/v1/rooms/${room.id}/settings`,
        headers: auth(owner.token),
        payload: { allowSpectators: false },
      });
      expect(disable.statusCode).toBe(200);

      const revoked = await carolClient.waitFor((frame) => frame.type === 'access.revoked');
      expect(revoked).toMatchObject({ roomId: room.id, reason: 'SPECTATOR_DISABLED' });
      expect((await carolClient.waitClose()).code).toBe(4403);
      const leftEvent = await ownerClient.waitFor(
        (frame) =>
          frame.type === 'event' &&
          frame.event.type === 'member.left' &&
          frame.event.data.userId === carol.user.id,
      );
      expect(leftEvent.event.data.role).toBe('SPECTATOR');
      expect(await bobClient.waitForEvent(leftEvent.event.seq)).toBeTruthy();

      const audit = await app.container.prisma.roomSpectator.findFirst({
        where: { roomId: room.id, userId: carol.user.id, action: 'REMOVED' },
      });
      expect(audit?.reason).toBe('DISABLED');

      const enable = await app.inject({
        method: 'PUT',
        url: `/api/v1/rooms/${room.id}/settings`,
        headers: auth(owner.token),
        payload: { allowSpectators: true, spectatorLimit: 2 },
      });
      expect(enable.statusCode).toBe(200);
      expect((await joinByCode(app, carol.token, room.code, 'spectate')).statusCode).toBe(200);

      carolReconnected = await WsTestClient.connect(port);
      await carolReconnected.auth(carol.token, room.id, 'spectator');

      const bobLeave = await app.inject({
        method: 'POST',
        url: `/api/v1/rooms/${room.id}/leave`,
        headers: auth(bob.token),
      });
      expect(bobLeave.statusCode).toBe(204);
      const bobRevoked = await bobClient.waitFor((frame) => frame.type === 'access.revoked');
      expect(bobRevoked.reason).toBe('LEFT');
      expect((await bobClient.waitClose()).code).toBe(4403);

      const close = await app.inject({
        method: 'POST',
        url: `/api/v1/rooms/${room.id}/close`,
        headers: auth(owner.token),
      });
      expect(close.statusCode).toBe(200);

      for (const client of [ownerClient, carolReconnected]) {
        const closedEvent = await client.waitFor(
          (frame) => frame.type === 'event' && frame.event.type === 'room.closed',
        );
        expect(closedEvent.event.data.closedAt).toBeTruthy();
        expect((await client.waitClose()).code).toBe(4000);
      }
    } finally {
      ownerClient.close();
      bobClient.close();
      carolClient.close();
      carolReconnected?.close();
    }
  });

  it('does not broadcast rejected moderation content but broadcasts accepted messages', async () => {
    const owner = await devLogin(app, 'owner');
    const bob = await devLogin(app, 'bob');
    const room = await createRoom(app, owner.token);
    expect((await joinByCode(app, bob.token, room.code, 'play')).statusCode).toBe(200);

    const ownerClient = await WsTestClient.connect(port);
    const bobClient = await WsTestClient.connect(port);
    try {
      await ownerClient.auth(owner.token, room.id, 'player');
      await bobClient.auth(bob.token, room.id, 'player');

      const blocked = await sendText(app, bob.token, room.id, '坏内容 [blocked]', 'msg-ws-block-1');
      expect(blocked.statusCode).toBe(422);
      const isBlockedEvent = (frame: Record<string, any>) =>
        frame.type === 'event' &&
        frame.event.type === 'message.created' &&
        String(frame.event.data.message.content).includes('[blocked]');
      await ownerClient.waitForNoFrame(isBlockedEvent, 300);
      await bobClient.waitForNoFrame(isBlockedEvent, 50);

      const accepted = await sendText(app, bob.token, room.id, '正常内容', 'msg-ws-ok-1');
      expect(accepted.statusCode).toBe(201);
      const seq = accepted.json().message.seq as number;
      expect((await ownerClient.waitForEvent(seq)).event.data.message.content).toBe('正常内容');
      expect((await bobClient.waitForEvent(seq)).event.data.message.content).toBe('正常内容');
    } finally {
      ownerClient.close();
      bobClient.close();
    }
  });

  it('fans out events and revocations across two app instances via Redis', async () => {
    const app1 = await createTestApp();
    const app2 = await createTestApp();
    await app1.ready();
    await app2.ready();
    const port1 = await listen(app1);
    const port2 = await listen(app2);
    let ownerClient: WsTestClient | null = null;
    let bobClient: WsTestClient | null = null;
    let carolClient: WsTestClient | null = null;
    try {
      await resetAll(app1);
      const owner = await devLogin(app1, 'owner');
      const bob = await devLogin(app1, 'bob');
      const carol = await devLogin(app1, 'carol');
      const room = await createRoom(app1, owner.token, { spectatorLimit: 2 });
      expect((await joinByCode(app2, bob.token, room.code, 'play')).statusCode).toBe(200);
      expect((await joinByCode(app2, carol.token, room.code, 'spectate')).statusCode).toBe(200);

      ownerClient = await WsTestClient.connect(port1);
      bobClient = await WsTestClient.connect(port2);
      carolClient = await WsTestClient.connect(port2);
      await ownerClient.auth(owner.token, room.id, 'player');
      await bobClient.auth(bob.token, room.id, 'player');
      await carolClient.auth(carol.token, room.id, 'spectator');

      const sent = await sendText(app2, bob.token, room.id, '跨实例消息', 'msg-cross-0001');
      expect(sent.statusCode).toBe(201);
      const seq = sent.json().message.seq as number;
      for (const client of [ownerClient, bobClient, carolClient]) {
        expect((await client.waitForEvent(seq)).event.data.message.content).toBe('跨实例消息');
      }

      const disable = await app1.inject({
        method: 'PUT',
        url: `/api/v1/rooms/${room.id}/settings`,
        headers: auth(owner.token),
        payload: { allowSpectators: false },
      });
      expect(disable.statusCode).toBe(200);
      const revoked = await carolClient.waitFor((frame) => frame.type === 'access.revoked');
      expect(revoked.reason).toBe('SPECTATOR_DISABLED');
      expect((await carolClient.waitClose()).code).toBe(4403);

      const close = await app1.inject({
        method: 'POST',
        url: `/api/v1/rooms/${room.id}/close`,
        headers: auth(owner.token),
      });
      expect(close.statusCode).toBe(200);
      for (const client of [ownerClient, bobClient]) {
        const closedEvent = await client.waitFor(
          (frame) => frame.type === 'event' && frame.event.type === 'room.closed',
        );
        expect(closedEvent.event.data.closedAt).toBeTruthy();
        expect((await client.waitClose()).code).toBe(4000);
      }
    } finally {
      ownerClient?.close();
      bobClient?.close();
      carolClient?.close();
      await app1.close();
      await app2.close();
    }
  });
});
