import type { FastifyBaseLogger } from 'fastify';
import type { RealtimeBus } from './event-bus';
import type { RealtimePort, StoredRoomEvent } from './event-types';

export interface LocalRevoker {
  revokeLocal(userId: string, roomId: string, reason: string): void;
}

export class RealtimeService implements RealtimePort {
  private hub: LocalRevoker | null = null;

  constructor(
    private readonly bus: RealtimeBus,
    private readonly logger: FastifyBaseLogger,
  ) {}

  attachHub(hub: LocalRevoker): void {
    this.hub = hub;
  }

  async publishEvents(events: StoredRoomEvent[]): Promise<void> {
    for (const event of events) {
      try {
        await this.bus.publishRoomEvent(event);
      } catch (error) {
        // 事件已持久化，发布失败不影响写操作成功；客户端可通过 sync 从事件日志补回。
        this.logger.error(
          { err: error, roomId: event.roomId, seq: event.seq, type: event.type },
          '发布房间事件失败',
        );
      }
    }
  }

  async revokeAccess(userId: string, roomId: string, reason: string): Promise<void> {
    // 先踢本实例连接，保证即使 Redis 发布失败，本机也不会继续收到房间事件。
    this.hub?.revokeLocal(userId, roomId, reason);
    try {
      await this.bus.publishUserControl(userId, {
        type: 'access.revoked',
        userId,
        roomId,
        reason,
      });
    } catch (error) {
      this.logger.error({ err: error, roomId, userId, reason }, '发布访问撤销事件失败');
    }
  }
}
