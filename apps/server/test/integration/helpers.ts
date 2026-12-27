import type { FastifyInstance } from 'fastify';
import WebSocket from 'ws';
import { buildApp, type BuildAppOptions } from '../../src/app';
import { parseEnv, type Env } from '../../src/config/env';

export function testConfig(overrides: Record<string, string> = {}): Env {
  return parseEnv({
    NODE_ENV: 'test',
    DATABASE_URL: process.env.DATABASE_URL ?? 'mysql://pds:pds@127.0.0.1:3306/pds_test',
    REDIS_URL: process.env.REDIS_URL ?? 'redis://127.0.0.1:6379/15',
    REDIS_PREFIX: 'pds-test',
    JWT_SECRET: 'integration-test-secret-0123456789abcdef',
    AUTH_DEV_LOGIN: 'true',
    MODERATION_MODE: 'stub',
    ROOM_CREATE_RATE_LIMIT_COUNT: '1000',
    JOIN_RATE_LIMIT_COUNT: '1000',
    MESSAGE_RATE_LIMIT_COUNT: '1000',
    WS_AUTH_TIMEOUT_MS: '500',
    ...overrides,
  });
}

export async function createTestApp(
  overrides: Record<string, string> = {},
  options: Partial<BuildAppOptions> = {},
): Promise<FastifyInstance> {
  return buildApp({
    config: testConfig(overrides),
    logger: false,
    enableSweeper: false,
    ...options,
  });
}

export async function resetAll(app: FastifyInstance): Promise<void> {
  const { prisma, redis } = app.container;
  await prisma.message.deleteMany();
  await prisma.roomEvent.deleteMany();
  await prisma.roomSpectator.deleteMany();
  await prisma.roomMember.deleteMany();
  await prisma.room.deleteMany();
  await prisma.user.deleteMany();
  await redis.flushdb();
}

export async function listen(app: FastifyInstance): Promise<number> {
  await app.listen({ port: 0, host: '127.0.0.1' });
  const address = app.server.address();
  if (!address || typeof address === 'string') {
    throw new Error('无法获取测试端口');
  }
  return address.port;
}

export interface LoginResponse {
  token: string;
  user: { id: string; nickname: string; avatarUrl: string | null };
  expiresIn: number;
}

export async function devLogin(app: FastifyInstance, key: string): Promise<LoginResponse> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/dev-login',
    payload: { devUserKey: key },
  });
  if (response.statusCode !== 200) {
    throw new Error(`dev login failed: ${response.statusCode} ${response.body}`);
  }
  return response.json() as LoginResponse;
}

export function auth(token: string): { authorization: string } {
  return { authorization: `Bearer ${token}` };
}

export interface RoomResponse {
  room: {
    id: string;
    code: string;
    status: string;
    ownerId: string;
    maxPlayers: number;
    allowSpectators: boolean;
    spectatorLimit: number;
    eventSeq: number;
    viewer: { userId: string; role: string; seatNo: number | null };
    capabilities: Record<string, boolean>;
    members: Array<{ userId: string; role: string; seatNo: number; nickname: string }>;
    spectators: Array<{ userId: string; nickname: string }>;
    spectatorCount: number;
  };
}

export async function createRoom(
  app: FastifyInstance,
  token: string,
  payload: Record<string, unknown> = {},
): Promise<RoomResponse['room']> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/rooms',
    headers: auth(token),
    payload,
  });
  if (response.statusCode !== 201) {
    throw new Error(`create room failed: ${response.statusCode} ${response.body}`);
  }
  return (response.json() as RoomResponse).room;
}

export async function joinByCode(
  app: FastifyInstance,
  token: string,
  code: string,
  mode: 'play' | 'spectate' = 'play',
) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/rooms/join',
    headers: auth(token),
    payload: { code, mode },
  });
}

export async function sendText(
  app: FastifyInstance,
  token: string,
  roomId: string,
  content: string,
  clientMsgId: string,
) {
  return app.inject({
    method: 'POST',
    url: `/api/v1/rooms/${roomId}/messages/text`,
    headers: auth(token),
    payload: { content, clientMsgId },
  });
}

type Frame = Record<string, any>;

interface FrameWaiter {
  predicate: (frame: Frame) => boolean;
  resolve: (frame: Frame) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export class WsTestClient {
  readonly frames: Frame[] = [];
  private readonly waiters: FrameWaiter[] = [];
  private readonly closeWaiters: Array<(info: { code: number; reason: string }) => void> = [];
  private closeInfo: { code: number; reason: string } | null = null;

  private constructor(private readonly ws: WebSocket) {
    ws.on('message', (data) => {
      let frame: Frame;
      try {
        frame = JSON.parse(data.toString()) as Frame;
      } catch {
        return;
      }
      this.frames.push(frame);
      for (let i = this.waiters.length - 1; i >= 0; i -= 1) {
        const waiter = this.waiters[i];
        if (waiter && waiter.predicate(frame)) {
          this.waiters.splice(i, 1);
          clearTimeout(waiter.timer);
          waiter.resolve(frame);
        }
      }
    });
    ws.on('close', (code, reason) => {
      this.closeInfo = { code, reason: reason.toString() };
      for (const waiter of this.waiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error(`socket closed before frame: ${code} ${this.closeInfo.reason}`));
      }
      for (const resolve of this.closeWaiters.splice(0)) {
        resolve(this.closeInfo);
      }
    });
    ws.on('error', () => {
      // 测试中通过 close 事件观察结果。
    });
  }

  static async connect(port: number): Promise<WsTestClient> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', (error) => reject(error));
    });
    return new WsTestClient(ws);
  }

  send(frame: Record<string, unknown>): void {
    this.ws.send(JSON.stringify(frame));
  }

  waitFor(predicate: (frame: Frame) => boolean, timeoutMs = 4000): Promise<Frame> {
    const existing = this.frames.find(predicate);
    if (existing) return Promise.resolve(existing);
    if (this.closeInfo) {
      return Promise.reject(new Error(`socket already closed: ${this.closeInfo.code}`));
    }
    return new Promise<Frame>((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = this.waiters.findIndex((item) => item.timer === timer);
        if (index >= 0) this.waiters.splice(index, 1);
        reject(new Error('timeout waiting for websocket frame'));
      }, timeoutMs);
      timer.unref();
      this.waiters.push({ predicate, resolve, reject, timer });
    });
  }

  waitForEvent(seq: number, timeoutMs = 4000): Promise<Frame> {
    return this.waitFor((frame) => frame.type === 'event' && frame.event?.seq === seq, timeoutMs);
  }

  async waitForNoFrame(predicate: (frame: Frame) => boolean, durationMs = 250): Promise<void> {
    const start = this.frames.length;
    await new Promise((resolve) => setTimeout(resolve, durationMs));
    const found = this.frames.slice(start).find(predicate);
    if (found) {
      throw new Error(`unexpected frame received: ${JSON.stringify(found)}`);
    }
  }

  async auth(
    token: string,
    roomId: string,
    role: 'player' | 'spectator',
    afterSeq?: number,
  ): Promise<{ hello: Frame; complete: Frame }> {
    this.send({
      type: 'auth',
      token,
      roomId,
      role,
      ...(afterSeq !== undefined ? { afterSeq } : {}),
    });
    const hello = await this.waitFor((frame) => frame.type === 'hello');
    const complete = await this.waitFor((frame) => frame.type === 'sync.complete');
    return { hello, complete };
  }

  waitClose(timeoutMs = 4000): Promise<{ code: number; reason: string }> {
    if (this.closeInfo) return Promise.resolve(this.closeInfo);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout waiting for socket close')), timeoutMs);
      timer.unref();
      this.closeWaiters.push((info) => {
        clearTimeout(timer);
        resolve(info);
      });
    });
  }

  close(): void {
    this.ws.close();
  }
}
