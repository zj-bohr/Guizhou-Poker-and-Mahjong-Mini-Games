import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { ContentModerator, ModerationResult } from '../../src/modules/moderation/types';
import {
  auth,
  createRoom,
  createTestApp,
  devLogin,
  joinByCode,
  resetAll,
  sendText,
} from './helpers';

describe('P0 messages and content moderation (integration)', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    app = await createTestApp({}, { enableWs: false });
    await app.ready();
    await resetAll(app);
  });

  afterEach(async () => {
    await app.close();
  });

  it('sends, deduplicates, paginates and authorizes text messages', async () => {
    const owner = await devLogin(app, 'owner');
    const bob = await devLogin(app, 'bob');
    const carol = await devLogin(app, 'carol');
    const dave = await devLogin(app, 'dave');

    const room = await createRoom(app, owner.token);
    expect((await joinByCode(app, bob.token, room.code, 'play')).statusCode).toBe(200);
    expect((await joinByCode(app, carol.token, room.code, 'spectate')).statusCode).toBe(200);

    const first = await sendText(app, owner.token, room.id, '  大家好  ', 'msg-00000001');
    expect(first.statusCode).toBe(201);
    const firstMessage = first.json().message;
    expect(firstMessage).toMatchObject({
      kind: 'TEXT',
      content: '大家好',
      sender: { userId: owner.user.id, nickname: '玩家-owner' },
    });
    expect(firstMessage.seq).toBeGreaterThan(0);

    const countAfterFirst = await app.container.prisma.message.count({ where: { roomId: room.id } });
    const eventsAfterFirst = await app.container.prisma.roomEvent.count({
      where: { roomId: room.id },
    });

    const duplicate = await sendText(app, owner.token, room.id, '  大家好  ', 'msg-00000001');
    expect(duplicate.statusCode).toBe(201);
    expect(duplicate.json().message.id).toBe(firstMessage.id);
    expect(await app.container.prisma.message.count({ where: { roomId: room.id } })).toBe(
      countAfterFirst,
    );
    expect(await app.container.prisma.roomEvent.count({ where: { roomId: room.id } })).toBe(
      eventsAfterFirst,
    );

    const bobMessage = await sendText(app, bob.token, room.id, '晚上好', 'msg-00000002');
    expect(bobMessage.statusCode).toBe(201);

    const specSend = await sendText(app, carol.token, room.id, '观战发言', 'msg-00000003');
    expect(specSend.statusCode).toBe(403);
    expect(specSend.json()).toMatchObject({ error: { code: 'SPECTATOR_READ_ONLY' } });

    const nonMemberSend = await sendText(app, dave.token, room.id, '陌生人', 'msg-00000004');
    expect(nonMemberSend.statusCode).toBe(404);

    const nonMemberRead = await app.inject({
      method: 'GET',
      url: `/api/v1/rooms/${room.id}/messages`,
      headers: auth(dave.token),
    });
    expect(nonMemberRead.statusCode).toBe(404);

    const specRead = await app.inject({
      method: 'GET',
      url: `/api/v1/rooms/${room.id}/messages`,
      headers: auth(carol.token),
    });
    expect(specRead.statusCode).toBe(200);

    const collected: Array<{ id: string; seq: number; kind: string; content: string }> = [];
    let beforeSeq: number | undefined;
    for (let page = 0; page < 10; page += 1) {
      const query = beforeSeq ? `?limit=2&beforeSeq=${beforeSeq}` : '?limit=2';
      const response = await app.inject({
        method: 'GET',
        url: `/api/v1/rooms/${room.id}/messages${query}`,
        headers: auth(owner.token),
      });
      expect(response.statusCode).toBe(200);
      const body = response.json() as {
        messages: Array<{ id: string; seq: number; kind: string; content: string }>;
        nextBeforeSeq: number | null;
      };
      collected.unshift(...body.messages);
      if (body.nextBeforeSeq === null) break;
      beforeSeq = body.nextBeforeSeq;
    }
    const ids = collected.map((message) => message.id);
    expect(new Set(ids).size).toBe(ids.length);
    const seqs = collected.map((message) => message.seq);
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs);
    expect(collected.some((message) => message.content === '大家好')).toBe(true);
    expect(collected.some((message) => message.content === '晚上好')).toBe(true);
    expect(collected.some((message) => message.kind === 'SYSTEM')).toBe(true);

    const spaces = await sendText(app, owner.token, room.id, '   ', 'msg-00000005');
    expect(spaces.statusCode).toBe(422);
    expect(spaces.json()).toMatchObject({ error: { code: 'EMPTY_MESSAGE' } });

    const tooLong = await sendText(app, owner.token, room.id, '字'.repeat(201), 'msg-00000006');
    expect(tooLong.statusCode).toBe(422);
    expect(tooLong.json()).toMatchObject({ error: { code: 'MESSAGE_TOO_LONG' } });

    const badClientId = await sendText(app, owner.token, room.id, '你好', 'bad id');
    expect(badClientId.statusCode).toBe(400);

    const close = await app.inject({
      method: 'POST',
      url: `/api/v1/rooms/${room.id}/close`,
      headers: auth(owner.token),
    });
    expect(close.statusCode).toBe(200);
    const readClosed = await app.inject({
      method: 'GET',
      url: `/api/v1/rooms/${room.id}/messages`,
      headers: auth(bob.token),
    });
    expect(readClosed.statusCode).toBe(410);
  });

  it('never persists or broadcasts content rejected by moderation', async () => {
    const owner = await devLogin(app, 'owner');
    const room = await createRoom(app, owner.token);
    const before = await app.container.prisma.message.count({ where: { roomId: room.id } });
    const eventsBefore = await app.container.prisma.roomEvent.count({ where: { roomId: room.id } });

    const blocked = await sendText(app, owner.token, room.id, '包含[blocked]内容', 'msg-block-0001');
    expect(blocked.statusCode).toBe(422);
    expect(blocked.json()).toMatchObject({ error: { code: 'CONTENT_REJECTED' } });

    const blockedCn = await sendText(app, owner.token, room.id, '包含[拒绝]内容', 'msg-block-0002');
    expect(blockedCn.statusCode).toBe(422);

    expect(await app.container.prisma.message.count({ where: { roomId: room.id } })).toBe(before);
    expect(await app.container.prisma.roomEvent.count({ where: { roomId: room.id } })).toBe(
      eventsBefore,
    );
  });

  it('fails closed when the moderation provider errors', async () => {
    const brokenModerator: ContentModerator = {
      async checkText() {
        throw new Error('provider down');
      },
    };
    const extra = await createTestApp({}, { enableWs: false, moderator: brokenModerator });
    await extra.ready();
    try {
      await resetAll(extra);
      const owner = await devLogin(extra, 'owner');
      const room = await createRoom(extra, owner.token);
      const response = await sendText(extra, owner.token, room.id, '正常内容', 'msg-00000001');
      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({ error: { code: 'MODERATION_UNAVAILABLE' } });
      expect(await extra.container.prisma.message.count({ where: { roomId: room.id } })).toBe(0);
    } finally {
      await extra.close();
    }
  });

  it('handles concurrent duplicate submissions idempotently', async () => {
    const owner = await devLogin(app, 'owner');
    const room = await createRoom(app, owner.token);

    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        sendText(app, owner.token, room.id, '并发消息', 'msg-concurrent-1'),
      ),
    );
    expect(responses.map((response) => response.statusCode)).toEqual([201, 201, 201, 201, 201]);
    const ids = new Set(responses.map((response) => response.json().message.id));
    expect(ids.size).toBe(1);
    expect(
      await app.container.prisma.message.count({
        where: { roomId: room.id, clientMsgId: 'msg-concurrent-1' },
      }),
    ).toBe(1);
    expect(
      await app.container.prisma.roomEvent.count({
        where: { roomId: room.id, type: 'message.created' },
      }),
    ).toBe(1);
  });

  it('rate limits new messages but still returns an idempotent retry', async () => {
    const limited = await createTestApp(
      { MESSAGE_RATE_LIMIT_COUNT: '2', MESSAGE_RATE_LIMIT_WINDOW_SECONDS: '60' },
      { enableWs: false },
    );
    await limited.ready();
    try {
      await resetAll(limited);
      const owner = await devLogin(limited, 'owner');
      const room = await createRoom(limited, owner.token);
      const first = await sendText(limited, owner.token, room.id, '第一条', 'msg-rate-0001');
      const second = await sendText(limited, owner.token, room.id, '第二条', 'msg-rate-0002');
      expect(first.statusCode).toBe(201);
      expect(second.statusCode).toBe(201);

      const third = await sendText(limited, owner.token, room.id, '第三条', 'msg-rate-0003');
      expect(third.statusCode).toBe(429);
      expect(third.json()).toMatchObject({
        error: { code: 'RATE_LIMITED', details: { retryAfterSeconds: 60 } },
      });

      const retry = await sendText(limited, owner.token, room.id, '第一条', 'msg-rate-0001');
      expect(retry.statusCode).toBe(201);
      expect(retry.json().message.id).toBe(first.json().message.id);
    } finally {
      await limited.close();
    }
  });

  it('re-checks membership after moderation so a user who left cannot send', async () => {
    let releaseModeration: ((result: ModerationResult) => void) | null = null;
    let signalStarted: (() => void) | null = null;
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const slowModerator: ContentModerator = {
      checkText() {
        signalStarted?.();
        return new Promise<ModerationResult>((resolve) => {
          releaseModeration = resolve;
        });
      },
    };
    const extra = await createTestApp({}, { enableWs: false, moderator: slowModerator });
    await extra.ready();
    try {
      await resetAll(extra);
      const owner = await devLogin(extra, 'owner');
      const bob = await devLogin(extra, 'bob');
      const room = await createRoom(extra, owner.token);
      expect((await joinByCode(extra, bob.token, room.code, 'play')).statusCode).toBe(200);

      const pendingSend = sendText(extra, bob.token, room.id, '审核期间离开', 'msg-leave-0001');
      await started;
      const leave = await extra.inject({
        method: 'POST',
        url: `/api/v1/rooms/${room.id}/leave`,
        headers: auth(bob.token),
      });
      expect(leave.statusCode).toBe(204);
      (releaseModeration as ((result: ModerationResult) => void) | null)?.({ decision: 'PASS' });

      const response = await pendingSend;
      expect(response.statusCode).toBe(404);
      expect(
        await extra.container.prisma.message.count({
          where: { roomId: room.id, clientMsgId: 'msg-leave-0001' },
        }),
      ).toBe(0);
    } finally {
      await extra.close();
    }
  });
});
