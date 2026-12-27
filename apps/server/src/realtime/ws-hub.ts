import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import type { FastifyBaseLogger } from 'fastify';
import WebSocket, { WebSocketServer, type RawData } from 'ws';
import { z } from 'zod';
import type { Env } from '../config/env';
import type { WsRole } from '../domain/permissions';
import { AppError, isAppError } from '../errors';
import { verifyAccessToken } from '../modules/auth/jwt';
import type { RoomService } from '../modules/rooms/room-service';
import type { BusMessageHandler, RealtimeBus } from './event-bus';
import { roomMembersChannel, roomPublicChannel, userChannel } from './event-bus';
import {
  toEventEnvelope,
  type BusMessage,
  type StoredRoomEvent,
} from './event-types';

const authFrameSchema = z.object({
  type: z.literal('auth'),
  token: z.string().min(10).max(4096),
  roomId: z.string().min(1).max(64),
  role: z.enum(['player', 'spectator']),
  afterSeq: z.number().int().min(0).optional(),
});

const pingFrameSchema = z.object({
  type: z.literal('ping'),
  nonce: z.string().max(64).optional(),
});

const syncFrameSchema = z.object({
  type: z.literal('sync'),
  afterSeq: z.number().int().min(0),
});

interface Conn {
  id: number;
  ws: WebSocket;
  authed: boolean;
  authenticating: boolean;
  detached: boolean;
  userId: string | null;
  roomId: string | null;
  role: WsRole | null;
  lastSeq: number;
  syncing: boolean;
  buffer: StoredRoomEvent[];
  lastSeenAt: number;
  authTimer: NodeJS.Timeout | null;
}

export interface WsHubDeps {
  config: Env;
  roomService: RoomService;
  bus: RealtimeBus;
  logger: FastifyBaseLogger;
}

const CLOSE_ROOM_CLOSED = 4000;
const CLOSE_UNAUTHENTICATED = 4401;
const CLOSE_FORBIDDEN = 4403;
const CLOSE_ROOM_UNAVAILABLE = 4404;
const MAX_BUFFERED_BYTES = 64 * 1024;

function rawDataToString(raw: RawData): string {
  if (Buffer.isBuffer(raw)) return raw.toString('utf8');
  if (Array.isArray(raw)) return Buffer.concat(raw).toString('utf8');
  return Buffer.from(raw).toString('utf8');
}

function isOpen(ws: WebSocket): boolean {
  return ws.readyState === WebSocket.OPEN;
}

function normalizeError(error: unknown): AppError {
  if (isAppError(error)) return error;
  return new AppError(500, 'INTERNAL_ERROR', '服务内部错误');
}

export class WsHub {
  private readonly wss: WebSocketServer;
  private readonly config: Env;
  private readonly roomService: RoomService;
  private readonly bus: RealtimeBus;
  private readonly logger: FastifyBaseLogger;
  private readonly prefix: string;

  private readonly allConns = new Set<Conn>();
  private readonly connsByRoom = new Map<string, Set<Conn>>();
  private readonly connsByUser = new Map<string, Set<Conn>>();
  private readonly roomChannels = new Map<string, { public: boolean; members: boolean }>();
  private readonly userChannels = new Set<string>();

  private server: HttpServer | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private subQueue: Promise<void> = Promise.resolve();
  private nextConnId = 1;
  private closing = false;

  private readonly busHandler: BusMessageHandler = (channel, message) => {
    this.handleBusMessage(channel, message);
  };

  constructor(deps: WsHubDeps) {
    this.config = deps.config;
    this.roomService = deps.roomService;
    this.bus = deps.bus;
    this.logger = deps.logger;
    this.prefix = deps.config.REDIS_PREFIX;
    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: deps.config.WS_MAX_PAYLOAD_BYTES,
    });
  }

  attach(server: HttpServer): void {
    this.server = server;
    server.on('upgrade', this.onUpgrade);
    this.heartbeatTimer = setInterval(() => this.heartbeat(), this.config.WS_HEARTBEAT_INTERVAL_MS);
    this.heartbeatTimer.unref();
  }

  private readonly onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    if (this.closing) {
      socket.destroy();
      return;
    }
    let pathname: string;
    try {
      pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    if (pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => this.onConnection(ws));
  };

  private onConnection(ws: WebSocket): void {
    const conn: Conn = {
      id: this.nextConnId++,
      ws,
      authed: false,
      authenticating: false,
      detached: false,
      userId: null,
      roomId: null,
      role: null,
      lastSeq: 0,
      syncing: false,
      buffer: [],
      lastSeenAt: Date.now(),
      authTimer: null,
    };
    this.allConns.add(conn);

    conn.authTimer = setTimeout(() => {
      if (!conn.authed && isOpen(conn.ws)) {
        this.sendFrame(conn, {
          type: 'error',
          error: { code: 'AUTH_TIMEOUT', message: '连接认证超时' },
        });
        this.closeSocket(conn, CLOSE_UNAUTHENTICATED, 'AUTH_TIMEOUT');
      }
    }, this.config.WS_AUTH_TIMEOUT_MS);
    conn.authTimer.unref();

    ws.on('message', (raw) => {
      this.onMessage(conn, raw);
    });
    ws.on('pong', () => {
      conn.lastSeenAt = Date.now();
    });
    ws.on('close', () => {
      this.allConns.delete(conn);
      if (conn.authed) this.detachConn(conn);
      else if (conn.authTimer) clearTimeout(conn.authTimer);
    });
    ws.on('error', () => {
      // close 事件会统一清理；这里不输出可能包含敏感信息的帧内容。
    });
  }

  private onMessage(conn: Conn, raw: RawData): void {
    if (this.closing) return;
    conn.lastSeenAt = Date.now();

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawDataToString(raw));
    } catch {
      this.sendFrame(conn, {
        type: 'error',
        error: { code: 'INVALID_JSON', message: '消息格式不正确' },
      });
      return;
    }

    if (!conn.authed) {
      const auth = authFrameSchema.safeParse(parsed);
      if (!auth.success) {
        this.sendFrame(conn, {
          type: 'error',
          error: { code: 'UNAUTHENTICATED', message: '请先完成连接认证' },
        });
        this.closeSocket(conn, CLOSE_UNAUTHENTICATED, 'UNAUTHENTICATED');
        return;
      }
      if (conn.authenticating) return;
      conn.authenticating = true;
      void this.handleAuth(conn, auth.data).catch((error) => {
        this.logger.error({ err: error }, 'WebSocket 认证处理异常');
        this.failAuth(conn, 1011, 'INTERNAL_ERROR', '服务内部错误');
      });
      return;
    }

    const ping = pingFrameSchema.safeParse(parsed);
    if (ping.success) {
      this.sendFrame(conn, { type: 'pong', ...(ping.data.nonce ? { nonce: ping.data.nonce } : {}) });
      return;
    }
    const sync = syncFrameSchema.safeParse(parsed);
    if (sync.success) {
      if (conn.syncing) return;
      conn.syncing = true;
      conn.buffer = [];
      void this.runSync(conn, sync.data.afterSeq);
      return;
    }

    this.sendFrame(conn, {
      type: 'error',
      error: { code: 'INVALID_FRAME', message: '不支持的客户端消息' },
    });
  }

  private async handleAuth(
    conn: Conn,
    frame: z.infer<typeof authFrameSchema>,
  ): Promise<void> {
    let userId: string;
    try {
      userId = verifyAccessToken(frame.token, this.config.JWT_SECRET);
    } catch {
      this.failAuth(conn, CLOSE_UNAUTHENTICATED, 'UNAUTHENTICATED', '登录状态已失效，请重新登录');
      return;
    }

    try {
      await this.roomService.assertWsAccess(frame.roomId, userId, frame.role);
    } catch (error) {
      const appError = normalizeError(error);
      const closeCode =
        appError.code === 'ROLE_MISMATCH'
          ? CLOSE_FORBIDDEN
          : appError.code === 'ROOM_NOT_FOUND' || appError.code === 'ROOM_CLOSED'
            ? CLOSE_ROOM_UNAVAILABLE
            : 1011;
      this.failAuth(conn, closeCode, appError.code, appError.message);
      return;
    }

    if (!isOpen(conn.ws)) return;

    conn.userId = userId;
    conn.roomId = frame.roomId;
    conn.role = frame.role;
    conn.authed = true;
    conn.authenticating = false;
    conn.syncing = true;
    conn.buffer = [];
    conn.lastSeenAt = Date.now();
    if (conn.authTimer) {
      clearTimeout(conn.authTimer);
      conn.authTimer = null;
    }
    this.addConn(conn);

    try {
      await this.enqueue(() => this.reconcileRoom(frame.roomId));
      await this.enqueue(() => this.reconcileUser(userId));
    } catch (error) {
      this.logger.error({ err: error, roomId: frame.roomId }, '订阅房间实时频道失败');
      this.sendFrame(conn, {
        type: 'error',
        error: { code: 'REALTIME_UNAVAILABLE', message: '实时服务暂不可用，请稍后重试' },
      });
      this.detachConn(conn);
      this.closeSocket(conn, 1011, 'REALTIME_UNAVAILABLE');
      return;
    }

    if (!isOpen(conn.ws)) return;
    this.sendFrame(conn, {
      type: 'hello',
      roomId: frame.roomId,
      role: frame.role,
      serverTime: new Date().toISOString(),
    });
    await this.runSync(conn, frame.afterSeq);
  }

  private failAuth(conn: Conn, closeCode: number, code: string, message: string): void {
    if (conn.authTimer) {
      clearTimeout(conn.authTimer);
      conn.authTimer = null;
    }
    conn.authenticating = false;
    this.sendFrame(conn, { type: 'error', error: { code, message } });
    this.closeSocket(conn, closeCode, code);
  }

  private async runSync(conn: Conn, afterSeq?: number): Promise<void> {
    if (!isOpen(conn.ws)) return;
    try {
      const data = await this.roomService.getSyncData(
        conn.roomId as string,
        conn.userId as string,
        conn.role as WsRole,
        afterSeq,
      );
      if (!isOpen(conn.ws)) return;

      if (data.mode === 'snapshot') {
        this.sendFrame(conn, { type: 'room.snapshot', snapshot: data.snapshot });
        conn.lastSeq = data.snapshot.eventSeq;
        this.sendFrame(conn, { type: 'sync.complete', seq: data.snapshot.eventSeq });
      } else {
        for (const event of data.events) {
          this.sendEvent(conn, event);
        }
        conn.lastSeq = data.seq;
        this.sendFrame(conn, { type: 'sync.complete', seq: data.seq });
      }
      conn.syncing = false;
      this.flushBuffer(conn);
    } catch (error) {
      const appError = normalizeError(error);
      if (!isOpen(conn.ws)) return;
      if (
        appError.code === 'ROOM_NOT_FOUND' ||
        appError.code === 'ROOM_CLOSED' ||
        appError.code === 'ROLE_MISMATCH'
      ) {
        this.sendFrame(conn, {
          type: 'error',
          error: { code: appError.code, message: appError.message },
        });
        this.detachConn(conn);
        this.closeSocket(
          conn,
          appError.code === 'ROLE_MISMATCH' ? CLOSE_FORBIDDEN : CLOSE_ROOM_UNAVAILABLE,
          appError.code,
        );
        return;
      }
      this.logger.error({ err: error, roomId: conn.roomId }, 'WebSocket 同步房间状态失败');
      conn.syncing = false;
      this.sendFrame(conn, {
        type: 'error',
        error: { code: 'SYNC_FAILED', message: '同步房间状态失败，请稍后重试' },
      });
    }
  }

  private flushBuffer(conn: Conn): void {
    if (!isOpen(conn.ws)) return;
    const pending = conn.buffer
      .slice()
      .sort((a, b) => a.seq - b.seq);
    conn.buffer = [];
    for (const event of pending) {
      if (event.seq <= conn.lastSeq) continue;
      if (!this.audienceAllows(conn, event)) continue;
      this.sendEvent(conn, event);
    }
  }

  private sendEvent(conn: Conn, event: StoredRoomEvent): void {
    if (event.seq <= conn.lastSeq) return;
    if (!this.audienceAllows(conn, event)) return;
    this.sendFrame(conn, { type: 'event', event: toEventEnvelope(event) });
    conn.lastSeq = event.seq;
  }

  private audienceAllows(conn: Conn, event: StoredRoomEvent): boolean {
    if (event.audience === 'ALL') return true;
    if (event.audience === 'PLAYERS') return conn.role === 'player';
    return event.userId !== null && event.userId === conn.userId;
  }

  /** 处理总线事件；测试可直接调用以验证 audience 隔离。 */
  deliverRoomEvent(event: StoredRoomEvent): void {
    const conns = this.connsByRoom.get(event.roomId);
    if (!conns || conns.size === 0) return;

    for (const conn of [...conns]) {
      if (!this.audienceAllows(conn, event)) continue;
      if (conn.syncing) {
        conn.buffer.push(event);
        continue;
      }
      if (event.seq <= conn.lastSeq) continue;
      this.sendEvent(conn, event);
    }

    if (event.type === 'room.closed') {
      this.scheduleCloseRoom(event.roomId, CLOSE_ROOM_CLOSED, 'ROOM_CLOSED');
    }
  }

  private handleBusMessage(_channel: string, message: BusMessage): void {
    if (message.kind === 'user.control') {
      if (message.control.type === 'access.revoked') {
        const conns = this.connsByUser.get(message.control.userId);
        if (!conns) return;
        for (const conn of [...conns]) {
          if (conn.roomId === message.control.roomId) {
            this.revokeConn(conn, message.control.reason);
          }
        }
      }
      return;
    }
    this.deliverRoomEvent(message.event);
  }

  /** 供 RealtimeService 在本地立即踢出连接，避免依赖 Redis 往返。 */
  revokeLocal(userId: string, roomId: string, reason: string): void {
    const conns = this.connsByUser.get(userId);
    if (!conns) return;
    for (const conn of [...conns]) {
      if (conn.roomId === roomId) this.revokeConn(conn, reason);
    }
  }

  private revokeConn(conn: Conn, reason: string): void {
    this.sendFrame(conn, { type: 'access.revoked', roomId: conn.roomId, reason });
    this.detachConn(conn);
    this.closeSocket(conn, CLOSE_FORBIDDEN, reason);
  }

  private scheduleCloseRoom(roomId: string, code: number, reason: string): void {
    const timer = setTimeout(() => {
      const conns = this.connsByRoom.get(roomId);
      if (!conns) return;
      for (const conn of [...conns]) {
        this.detachConn(conn);
        this.closeSocket(conn, code, reason);
      }
    }, 50);
    timer.unref();
  }

  private addConn(conn: Conn): void {
    const roomId = conn.roomId as string;
    const userId = conn.userId as string;
    let roomConns = this.connsByRoom.get(roomId);
    if (!roomConns) {
      roomConns = new Set();
      this.connsByRoom.set(roomId, roomConns);
    }
    roomConns.add(conn);
    let userConns = this.connsByUser.get(userId);
    if (!userConns) {
      userConns = new Set();
      this.connsByUser.set(userId, userConns);
    }
    userConns.add(conn);
  }

  private detachConn(conn: Conn): void {
    if (conn.detached) return;
    conn.detached = true;
    if (conn.authTimer) {
      clearTimeout(conn.authTimer);
      conn.authTimer = null;
    }
    const roomId = conn.roomId;
    const userId = conn.userId;
    if (userId) {
      const set = this.connsByUser.get(userId);
      if (set) {
        set.delete(conn);
        if (set.size === 0) this.connsByUser.delete(userId);
      }
    }
    if (roomId) {
      const set = this.connsByRoom.get(roomId);
      if (set) {
        set.delete(conn);
        if (set.size === 0) this.connsByRoom.delete(roomId);
      }
    }
    if (roomId) {
      void this.enqueue(() => this.reconcileRoom(roomId)).catch((error) => {
        this.logger.warn({ err: error, roomId }, '释放房间实时频道失败');
      });
    }
    if (userId) {
      void this.enqueue(() => this.reconcileUser(userId)).catch((error) => {
        this.logger.warn({ err: error, userId }, '释放用户实时频道失败');
      });
    }
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const next = this.subQueue.then(task, task);
    this.subQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async reconcileRoom(roomId: string): Promise<void> {
    if (this.closing) return;
    const conns = this.connsByRoom.get(roomId);
    const desiredPublic = !!conns && conns.size > 0;
    const desiredMembers = !!conns && [...conns].some((conn) => conn.role === 'player');
    const current = this.roomChannels.get(roomId) ?? { public: false, members: false };
    const publicChannel = roomPublicChannel(this.prefix, roomId);
    const membersChannel = roomMembersChannel(this.prefix, roomId);

    if (desiredPublic && !current.public) {
      await this.bus.subscribe(publicChannel, this.busHandler);
      current.public = true;
      this.roomChannels.set(roomId, current);
    }
    if (desiredMembers && !current.members) {
      await this.bus.subscribe(membersChannel, this.busHandler);
      current.members = true;
      this.roomChannels.set(roomId, current);
    }
    if (!desiredMembers && current.members) {
      await this.bus.unsubscribe(membersChannel);
      current.members = false;
    }
    if (!desiredPublic && current.public) {
      await this.bus.unsubscribe(publicChannel);
      current.public = false;
    }
    if (current.public || current.members) {
      this.roomChannels.set(roomId, current);
    } else {
      this.roomChannels.delete(roomId);
    }
  }

  private async reconcileUser(userId: string): Promise<void> {
    if (this.closing) return;
    const conns = this.connsByUser.get(userId);
    const desired = !!conns && conns.size > 0;
    const subscribed = this.userChannels.has(userId);
    const channel = userChannel(this.prefix, userId);
    if (desired && !subscribed) {
      await this.bus.subscribe(channel, this.busHandler);
      this.userChannels.add(userId);
    } else if (!desired && subscribed) {
      await this.bus.unsubscribe(channel);
      this.userChannels.delete(userId);
    }
  }

  private sendFrame(conn: Conn, frame: Record<string, unknown>): void {
    if (!isOpen(conn.ws)) return;
    if (conn.ws.bufferedAmount > MAX_BUFFERED_BYTES) {
      conn.ws.terminate();
      return;
    }
    try {
      conn.ws.send(JSON.stringify(frame));
    } catch {
      conn.ws.terminate();
    }
  }

  private closeSocket(conn: Conn, code: number, reason: string): void {
    if (conn.ws.readyState === WebSocket.OPEN || conn.ws.readyState === WebSocket.CONNECTING) {
      try {
        conn.ws.close(code, reason.slice(0, 100));
      } catch {
        conn.ws.terminate();
      }
    }
    const timer = setTimeout(() => {
      if (conn.ws.readyState !== WebSocket.CLOSED) conn.ws.terminate();
    }, 500);
    timer.unref();
  }

  private heartbeat(): void {
    const now = Date.now();
    for (const conn of this.allConns) {
      if (!conn.authed) continue;
      if (now - conn.lastSeenAt > this.config.WS_HEARTBEAT_TIMEOUT_MS) {
        conn.ws.terminate();
        continue;
      }
      try {
        conn.ws.ping();
      } catch {
        conn.ws.terminate();
      }
    }
  }

  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.server) {
      this.server.off('upgrade', this.onUpgrade);
      this.server = null;
    }
    for (const conn of [...this.allConns]) {
      if (conn.authTimer) {
        clearTimeout(conn.authTimer);
        conn.authTimer = null;
      }
      try {
        conn.ws.terminate();
      } catch {
        // 忽略关闭时的套接字异常。
      }
    }
    this.allConns.clear();
    this.connsByRoom.clear();
    this.connsByUser.clear();
    await this.subQueue.catch(() => undefined);
    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
  }
}
