import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  auth,
  createRoom,
  createTestApp,
  devLogin,
  joinByCode,
  resetAll,
  sendText,
} from './helpers';

describe('P0 rooms, spectators and auth (integration)', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    app = await createTestApp({}, { enableWs: false });
    await app.ready();
    await resetAll(app);
  });

  afterEach(async () => {
    await app.close();
  });

  it('exposes branded health checks and requires auth for room APIs', async () => {
    const health = await app.inject({ method: 'GET', url: '/healthz' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toMatchObject({ status: 'ok', app: '偏刀水家庭娱乐', edition: '体验版' });

    const ready = await app.inject({ method: 'GET', url: '/readyz' });
    expect(ready.statusCode).toBe(200);
    expect(ready.json()).toMatchObject({
      status: 'ready',
      checks: { database: true, redis: true },
    });

    const unauth = await app.inject({ method: 'POST', url: '/api/v1/rooms', payload: {} });
    expect(unauth.statusCode).toBe(401);
    expect(unauth.json()).toMatchObject({ error: { code: 'UNAUTHENTICATED' } });

    const badMe = await app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: auth('not-a-token'),
    });
    expect(badMe.statusCode).toBe(401);

    const alice = await devLogin(app, 'alice');
    const me = await app.inject({ method: 'GET', url: '/api/v1/me', headers: auth(alice.token) });
    expect(me.statusCode).toBe(200);
    expect(me.json().user).toMatchObject({ id: alice.user.id, nickname: '玩家-alice' });
    expect(JSON.stringify(me.json())).not.toContain('openid');
  });

  it('runs the create, share-code join, leave, rejoin and dissolve lifecycle', async () => {
    const alice = await devLogin(app, 'alice');
    const bob = await devLogin(app, 'bob');
    const carol = await devLogin(app, 'carol');

    const room = await createRoom(app, alice.token, {
      maxPlayers: 2,
      allowSpectators: true,
      spectatorLimit: 2,
    });
    expect(room.code).toMatch(/^[1-9]\d{5}$/);
    expect(room.viewer).toEqual({ userId: alice.user.id, role: 'OWNER', seatNo: 1 });
    expect(room.members).toHaveLength(1);
    expect(room.capabilities).toMatchObject({ canManageRoom: true, canLeave: false });

    const bobJoin = await joinByCode(app, bob.token, room.code, 'play');
    expect(bobJoin.statusCode).toBe(200);
    expect(bobJoin.json().room.viewer).toEqual({ userId: bob.user.id, role: 'PLAYER', seatNo: 2 });
    expect(bobJoin.json().room.members).toHaveLength(2);

    const carolJoin = await joinByCode(app, carol.token, room.code, 'play');
    expect(carolJoin.statusCode).toBe(409);
    expect(carolJoin.json()).toMatchObject({ error: { code: 'ROOM_FULL' } });

    const aliceView = await app.inject({
      method: 'GET',
      url: `/api/v1/rooms/${room.id}`,
      headers: auth(alice.token),
    });
    expect(aliceView.statusCode).toBe(200);
    expect(aliceView.json().room.members.map((m: { seatNo: number }) => m.seatNo)).toEqual([1, 2]);

    const bobLeave = await app.inject({
      method: 'POST',
      url: `/api/v1/rooms/${room.id}/leave`,
      headers: auth(bob.token),
    });
    expect(bobLeave.statusCode).toBe(204);
    const afterLeave = await app.inject({
      method: 'GET',
      url: `/api/v1/rooms/${room.id}`,
      headers: auth(alice.token),
    });
    expect(afterLeave.json().room.members).toHaveLength(1);
    const bobViewAfterLeave = await app.inject({
      method: 'GET',
      url: `/api/v1/rooms/${room.id}`,
      headers: auth(bob.token),
    });
    expect(bobViewAfterLeave.statusCode).toBe(404);

    const bobRejoin = await joinByCode(app, bob.token, room.code, 'play');
    expect(bobRejoin.statusCode).toBe(200);
    expect(bobRejoin.json().room.viewer.seatNo).toBe(2);

    const ownerLeave = await app.inject({
      method: 'POST',
      url: `/api/v1/rooms/${room.id}/leave`,
      headers: auth(alice.token),
    });
    expect(ownerLeave.statusCode).toBe(409);
    expect(ownerLeave.json()).toMatchObject({ error: { code: 'OWNER_CANNOT_LEAVE' } });

    const bobClose = await app.inject({
      method: 'POST',
      url: `/api/v1/rooms/${room.id}/close`,
      headers: auth(bob.token),
    });
    expect(bobClose.statusCode).toBe(403);

    const close = await app.inject({
      method: 'POST',
      url: `/api/v1/rooms/${room.id}/close`,
      headers: auth(alice.token),
    });
    expect(close.statusCode).toBe(200);
    expect(close.json()).toEqual({ roomId: room.id, status: 'CLOSED' });

    const closedView = await app.inject({
      method: 'GET',
      url: `/api/v1/rooms/${room.id}`,
      headers: auth(alice.token),
    });
    expect(closedView.statusCode).toBe(410);
    expect(closedView.json()).toMatchObject({ error: { code: 'ROOM_CLOSED' } });

    const joinClosed = await joinByCode(app, bob.token, room.code, 'play');
    expect(joinClosed.statusCode).toBe(404);
    expect(joinClosed.json()).toMatchObject({ error: { code: 'ROOM_NOT_FOUND' } });

    const stored = await app.container.prisma.room.findUniqueOrThrow({ where: { id: room.id } });
    expect(stored.status).toBe('CLOSED');
    expect(stored.activeCode).toBeNull();

    const closeAgain = await app.inject({
      method: 'POST',
      url: `/api/v1/rooms/${room.id}/close`,
      headers: auth(alice.token),
    });
    expect(closeAgain.statusCode).toBe(200);
  });

  it('enforces spectator read-only access, capacity, owner settings and audit trails', async () => {
    const owner = await devLogin(app, 'owner');
    const player = await devLogin(app, 'player');
    const spec1 = await devLogin(app, 'spec1');
    const spec2 = await devLogin(app, 'spec2');

    const room = await createRoom(app, owner.token, {
      maxPlayers: 2,
      allowSpectators: true,
      spectatorLimit: 1,
    });

    const spec1Join = await joinByCode(app, spec1.token, room.code, 'spectate');
    expect(spec1Join.statusCode).toBe(200);
    const specRoom = spec1Join.json().room;
    expect(specRoom.viewer).toEqual({ userId: spec1.user.id, role: 'SPECTATOR', seatNo: null });
    expect(specRoom.members).toHaveLength(1);
    expect(specRoom.spectators).toHaveLength(1);
    expect(specRoom.spectatorCount).toBe(1);
    expect(specRoom.capabilities).toMatchObject({
      canSendText: false,
      canManageRoom: false,
      canCloseRoom: false,
      canLeave: true,
      canShare: false,
    });

    const specSend = await sendText(app, spec1.token, room.id, '观战者发言', 'msg-spec-0001');
    expect(specSend.statusCode).toBe(403);
    expect(specSend.json()).toMatchObject({ error: { code: 'SPECTATOR_READ_ONLY' } });

    const specPatch = await app.inject({
      method: 'PUT',
      url: `/api/v1/rooms/${room.id}/settings`,
      headers: auth(spec1.token),
      payload: { allowSpectators: false },
    });
    expect(specPatch.statusCode).toBe(403);

    const specClose = await app.inject({
      method: 'POST',
      url: `/api/v1/rooms/${room.id}/close`,
      headers: auth(spec1.token),
    });
    expect(specClose.statusCode).toBe(403);

    const specMessages = await app.inject({
      method: 'GET',
      url: `/api/v1/rooms/${room.id}/messages`,
      headers: auth(spec1.token),
    });
    expect(specMessages.statusCode).toBe(200);
    expect(specMessages.json().messages.length).toBeGreaterThan(0);

    const playerJoin = await joinByCode(app, player.token, room.code, 'play');
    expect(playerJoin.statusCode).toBe(200);
    const playerAsSpec = await joinByCode(app, player.token, room.code, 'spectate');
    expect(playerAsSpec.statusCode).toBe(409);
    expect(playerAsSpec.json()).toMatchObject({ error: { code: 'ALREADY_MEMBER' } });

    const spec2Full = await joinByCode(app, spec2.token, room.code, 'spectate');
    expect(spec2Full.statusCode).toBe(409);
    expect(spec2Full.json()).toMatchObject({ error: { code: 'SPECTATOR_FULL' } });

    const capAudit = await app.container.prisma.roomSpectator.findFirst({
      where: { roomId: room.id, userId: spec2.user.id, action: 'CAP_REACHED' },
    });
    expect(capAudit).not.toBeNull();

    const raiseLimit = await app.inject({
      method: 'PUT',
      url: `/api/v1/rooms/${room.id}/settings`,
      headers: auth(owner.token),
      payload: { spectatorLimit: 2 },
    });
    expect(raiseLimit.statusCode).toBe(200);
    expect(raiseLimit.json().room.spectatorLimit).toBe(2);

    const spec2Join = await joinByCode(app, spec2.token, room.code, 'spectate');
    expect(spec2Join.statusCode).toBe(200);
    expect(spec2Join.json().room.spectatorCount).toBe(2);

    const lowerLimit = await app.inject({
      method: 'PUT',
      url: `/api/v1/rooms/${room.id}/settings`,
      headers: auth(owner.token),
      payload: { spectatorLimit: 1 },
    });
    expect(lowerLimit.statusCode).toBe(422);
    expect(lowerLimit.json()).toMatchObject({ error: { code: 'SPECTATOR_LIMIT_BELOW_CURRENT' } });

    const emptyPatch = await app.inject({
      method: 'PUT',
      url: `/api/v1/rooms/${room.id}/settings`,
      headers: auth(owner.token),
      payload: {},
    });
    expect(emptyPatch.statusCode).toBe(400);

    const disable = await app.inject({
      method: 'PUT',
      url: `/api/v1/rooms/${room.id}/settings`,
      headers: auth(owner.token),
      payload: { allowSpectators: false },
    });
    expect(disable.statusCode).toBe(200);
    expect(disable.json().room.allowSpectators).toBe(false);
    expect(disable.json().room.spectators).toHaveLength(0);
    expect(disable.json().room.spectatorCount).toBe(0);

    const removedAudits = await app.container.prisma.roomSpectator.findMany({
      where: { roomId: room.id, action: 'REMOVED' },
    });
    expect(removedAudits).toHaveLength(2);
    expect(removedAudits.every((row) => row.reason === 'DISABLED')).toBe(true);

    const spec1AfterRemoval = await app.inject({
      method: 'GET',
      url: `/api/v1/rooms/${room.id}`,
      headers: auth(spec1.token),
    });
    expect(spec1AfterRemoval.statusCode).toBe(404);

    const rejoinDisabled = await joinByCode(app, spec1.token, room.code, 'spectate');
    expect(rejoinDisabled.statusCode).toBe(403);
    expect(rejoinDisabled.json()).toMatchObject({ error: { code: 'SPECTATING_DISABLED' } });
    const disabledAudit = await app.container.prisma.roomSpectator.findFirst({
      where: { roomId: room.id, userId: spec1.user.id, action: 'REJECTED', reason: 'DISABLED' },
    });
    expect(disabledAudit).not.toBeNull();

    const enable = await app.inject({
      method: 'PUT',
      url: `/api/v1/rooms/${room.id}/settings`,
      headers: auth(owner.token),
      payload: { allowSpectators: true, spectatorLimit: 1 },
    });
    expect(enable.statusCode).toBe(200);

    const spec1Rejoin = await joinByCode(app, spec1.token, room.code, 'spectate');
    expect(spec1Rejoin.statusCode).toBe(200);
    expect(spec1Rejoin.json().room.spectatorCount).toBe(1);

    const leave = await app.inject({
      method: 'POST',
      url: `/api/v1/rooms/${room.id}/leave`,
      headers: auth(spec1.token),
    });
    expect(leave.statusCode).toBe(204);
    const leftAudit = await app.container.prisma.roomSpectator.findFirst({
      where: { roomId: room.id, userId: spec1.user.id, action: 'LEFT' },
    });
    expect(leftAudit).not.toBeNull();

    const ownerView = await app.inject({
      method: 'GET',
      url: `/api/v1/rooms/${room.id}`,
      headers: auth(owner.token),
    });
    expect(ownerView.json().room.spectatorCount).toBe(0);
    expect(ownerView.json().room.members).toHaveLength(2);
  });

  it('serializes concurrent joins so seats and spectator caps are never exceeded', async () => {
    const owner = await devLogin(app, 'owner');
    const room = await createRoom(app, owner.token, {
      maxPlayers: 2,
      allowSpectators: true,
      spectatorLimit: 1,
    });

    const players = await Promise.all(
      Array.from({ length: 4 }, (_, index) => devLogin(app, `racer${index}`)),
    );
    const playerResults = await Promise.all(
      players.map((player) => joinByCode(app, player.token, room.code, 'play')),
    );
    const playerStatuses = playerResults.map((result) => result.statusCode).sort();
    expect(playerStatuses).toEqual([200, 409, 409, 409]);
    expect(
      playerResults.filter((result) => result.statusCode === 409).every(
        (result) => result.json().error.code === 'ROOM_FULL',
      ),
    ).toBe(true);

    const activeMembers = await app.container.prisma.roomMember.findMany({
      where: { roomId: room.id, leftAt: null, role: { in: ['OWNER', 'PLAYER'] } },
      orderBy: { seatNo: 'asc' },
    });
    expect(activeMembers.map((member) => member.seatNo)).toEqual([1, 2]);

    const spectators = await Promise.all(
      Array.from({ length: 5 }, (_, index) => devLogin(app, `watcher${index}`)),
    );
    const spectatorResults = await Promise.all(
      spectators.map((spectator) => joinByCode(app, spectator.token, room.code, 'spectate')),
    );
    const spectatorStatuses = spectatorResults.map((result) => result.statusCode).sort();
    expect(spectatorStatuses).toEqual([200, 409, 409, 409, 409]);
    expect(
      spectatorResults.filter((result) => result.statusCode === 409).every(
        (result) => result.json().error.code === 'SPECTATOR_FULL',
      ),
    ).toBe(true);

    const activeSpectators = await app.container.prisma.roomMember.count({
      where: { roomId: room.id, leftAt: null, role: 'SPECTATOR' },
    });
    expect(activeSpectators).toBe(1);

    const audits = await app.container.prisma.roomSpectator.findMany({
      where: { roomId: room.id },
    });
    expect(audits.filter((audit) => audit.action === 'JOINED')).toHaveLength(1);
    expect(audits.filter((audit) => audit.action === 'CAP_REACHED')).toHaveLength(4);
  });

  it('retries room code collisions, reuses codes only after close, and lazily closes expired rooms', async () => {
    let now = new Date('2026-01-01T00:00:00.000Z');
    let counter = 0;
    const codes = ['123456', '123456', '654321', '123456'];
    const extra = await createTestApp(
      { ROOM_IDLE_TTL_MINUTES: '60' },
      {
        enableWs: false,
        clock: () => now,
        codeGenerator: () => {
          const next = codes[counter] ?? '777777';
          counter += 1;
          return next;
        },
      },
    );
    await extra.ready();
    try {
      await resetAll(extra);
      const alice = await devLogin(extra, 'alice');
      const bob = await devLogin(extra, 'bob');

      const first = await createRoom(extra, alice.token);
      expect(first.code).toBe('123456');
      const second = await createRoom(extra, bob.token);
      expect(second.code).toBe('654321');

      const closeFirst = await extra.inject({
        method: 'POST',
        url: `/api/v1/rooms/${first.id}/close`,
        headers: auth(alice.token),
      });
      expect(closeFirst.statusCode).toBe(200);
      const third = await createRoom(extra, alice.token);
      expect(third.code).toBe('123456');
      expect(third.id).not.toBe(first.id);

      now = new Date('2026-01-01T01:01:00.000Z');
      const lazyJoin = await joinByCode(extra, bob.token, third.code, 'play');
      expect(lazyJoin.statusCode).toBe(404);
      const closedRoom = await extra.container.prisma.room.findUniqueOrThrow({
        where: { id: third.id },
      });
      expect(closedRoom.status).toBe('CLOSED');
      expect(closedRoom.activeCode).toBeNull();
      const closeEvent = await extra.container.prisma.roomEvent.findFirst({
        where: { roomId: third.id, type: 'room.closed' },
      });
      expect(closeEvent).not.toBeNull();

      now = new Date('2026-01-01T01:02:00.000Z');
      const fourth = await createRoom(extra, bob.token);
      now = new Date('2026-01-01T02:03:00.000Z');
      const swept = await extra.container.roomService.closeExpiredRooms();
      // 第二间房（654321）与第四间房（777777）都处于 WAITING 且已超过空闲时限。
      expect(swept).toBe(2);
      const sweptRoom = await extra.container.prisma.room.findUniqueOrThrow({
        where: { id: fourth.id },
      });
      expect(sweptRoom.status).toBe('CLOSED');
      expect(sweptRoom.activeCode).toBeNull();
      const sweptSecond = await extra.container.prisma.room.findUniqueOrThrow({
        where: { id: second.id },
      });
      expect(sweptSecond.status).toBe('CLOSED');
    } finally {
      await extra.close();
    }
  });

  it('rate limits join attempts per user', async () => {
    const limited = await createTestApp(
      { JOIN_RATE_LIMIT_COUNT: '2', JOIN_RATE_LIMIT_WINDOW_SECONDS: '60' },
      { enableWs: false },
    );
    await limited.ready();
    try {
      await resetAll(limited);
      const alice = await devLogin(limited, 'alice');
      const first = await joinByCode(limited, alice.token, '999999', 'play');
      const second = await joinByCode(limited, alice.token, '999999', 'play');
      expect(first.statusCode).toBe(404);
      expect(second.statusCode).toBe(404);
      const third = await joinByCode(limited, alice.token, '999999', 'play');
      expect(third.statusCode).toBe(429);
      expect(third.json()).toMatchObject({
        error: { code: 'RATE_LIMITED', details: { retryAfterSeconds: 60 } },
      });
    } finally {
      await limited.close();
    }
  });
});
