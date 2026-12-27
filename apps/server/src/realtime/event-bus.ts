import type Redis from 'ioredis';
import type { FastifyBaseLogger } from 'fastify';
import type { BusMessage, StoredRoomEvent, UserControl } from './event-types';

export type BusMessageHandler = (channel: string, message: BusMessage) => void;

export interface RealtimeBus {
  publishRoomEvent(event: StoredRoomEvent): Promise<void>;
  publishUserControl(userId: string, control: UserControl): Promise<void>;
  subscribe(channel: string, handler: BusMessageHandler): Promise<void>;
  unsubscribe(channel: string): Promise<void>;
  close(): Promise<void>;
}

export function roomPublicChannel(prefix: string, roomId: string): string {
  return `${prefix}:room:${roomId}:public`;
}

export function roomMembersChannel(prefix: string, roomId: string): string {
  return `${prefix}:room:${roomId}:members`;
}

export function userChannel(prefix: string, userId: string): string {
  return `${prefix}:user:${userId}`;
}

function isBusMessage(value: unknown): value is BusMessage {
  if (typeof value !== 'object' || value === null) return false;
  const kind = (value as { kind?: unknown }).kind;
  return kind === 'room.event' || kind === 'user.control';
}

export class RedisRealtimeBus implements RealtimeBus {
  private readonly subscriber: Redis;
  private readonly handlers = new Map<string, BusMessageHandler>();
  private closed = false;

  constructor(
    private readonly publisher: Redis,
    private readonly prefix: string,
    private readonly logger: FastifyBaseLogger,
  ) {
    this.subscriber = publisher.duplicate();
    this.subscriber.on('error', (error: Error) => {
      this.logger.error({ err: error }, 'Redis 订阅连接异常');
    });
    this.subscriber.on('message', (channel: string, raw: string) => {
      this.handleMessage(channel, raw);
    });
  }

  private handleMessage(channel: string, raw: string): void {
    const handler = this.handlers.get(channel);
    if (!handler) return;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!isBusMessage(parsed)) {
        this.logger.warn({ channel }, '忽略格式不正确的实时总线消息');
        return;
      }
      handler(channel, parsed);
    } catch (error) {
      this.logger.warn({ err: error, channel }, '解析实时总线消息失败');
    }
  }

  async publishRoomEvent(event: StoredRoomEvent): Promise<void> {
    let channel: string;
    if (event.audience === 'ALL') {
      channel = roomPublicChannel(this.prefix, event.roomId);
    } else if (event.audience === 'PLAYERS') {
      channel = roomMembersChannel(this.prefix, event.roomId);
    } else {
      if (!event.userId) throw new Error('USER 事件缺少 userId');
      channel = userChannel(this.prefix, event.userId);
    }
    const message: BusMessage = { kind: 'room.event', event };
    await this.publisher.publish(channel, JSON.stringify(message));
  }

  async publishUserControl(userId: string, control: UserControl): Promise<void> {
    const message: BusMessage = { kind: 'user.control', control };
    await this.publisher.publish(userChannel(this.prefix, userId), JSON.stringify(message));
  }

  async subscribe(channel: string, handler: BusMessageHandler): Promise<void> {
    if (this.closed) throw new Error('实时总线已关闭');
    if (this.handlers.has(channel)) {
      throw new Error(`重复订阅频道: ${channel}`);
    }
    this.handlers.set(channel, handler);
    try {
      await this.subscriber.subscribe(channel);
    } catch (error) {
      this.handlers.delete(channel);
      throw error;
    }
  }

  async unsubscribe(channel: string): Promise<void> {
    if (!this.handlers.delete(channel)) return;
    try {
      await this.subscriber.unsubscribe(channel);
    } catch (error) {
      this.logger.warn({ err: error, channel }, '取消订阅 Redis 频道失败');
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.handlers.clear();
    try {
      await this.subscriber.quit();
    } catch {
      this.subscriber.disconnect();
    }
  }
}
