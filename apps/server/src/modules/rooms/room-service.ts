import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient, RoomSpectator } from '@prisma/client';
import type { Env } from '../../config/env';
import {
  isRoomExpired,
  canCloseInP0,
  type RoomStatus,
} from '../../domain/room-state';
import { generateRoomCode, isValidRoomCode } from '../../domain/room-code';
import { wsRoleFor, type WsRole } from '../../domain/permissions';
import { AppError, Errors } from '../../errors';
import { enforceRateLimit, type RateLimiter } from '../../infra/rate-limit';
import { appendRoomEvent } from '../../realtime/event-log';
import type { EventAudience, RealtimePort, StoredRoomEvent } from '../../realtime/event-types';
import { insertSystemMessage } from '../messages/message-writer';
import {
  toMemberJoinedData,
  toRoomSnapshot,
  type RoomSpectatorView,
  type RoomView,
  type SnapshotMemberRow,
} from '../projections/room';
import { isUniqueViolation, lockRoom } from './room-lock';

export type JoinMode = 'play' | 'spectate';

export interface CreateRoomInput {
  maxPlayers: number;
  allowSpectators: boolean;
  spectatorLimit: number;
}

export interface UpdateRoomSettingsInput {
  allowSpectators?: boolean;
  spectatorLimit?: number;
}

export interface SpectatorListResult {
  spectators: RoomSpectatorView[];
  count: number;
  limit: number;
  allowed: boolean;
}

export interface CloseRoomResult {
  roomId: string;
  status: 'CLOSED';
}

export type SyncData =
  | { mode: 'snapshot'; snapshot: RoomView }
  | { mode: 'replay'; events: StoredRoomEvent[]; seq: number };

export interface RoomServiceDeps {
  prisma: PrismaClient;
  config: Env;
  realtime: RealtimePort;
  rateLimiter: RateLimiter;
  codeGenerator?: () => string;
  clock?: () => Date;
  logger?: { error(obj: unknown, msg?: string): void };
}

type JoinOutcome =
  | { kind: 'joined'; events: StoredRoomEvent[] }
  | { kind: 'existing' }
  | { kind: 'rejected'; error: AppError; audit?: { action: 'REJECTED' | 'CAP_REACHED'; reason: string } }
  | { kind: 'expired'; events: StoredRoomEvent[] };

const MEMBER_INCLUDE = {
  user: { select: { id: true, nickname: true, avatarUrl: true } },
} satisfies Prisma.RoomMemberInclude;

const CODE_RETRY_LIMIT = 12;

export class RoomService {
  private readonly prisma: PrismaClient;
  private readonly config: Env;
  private readonly realtime: RealtimePort;
  private readonly rateLimiter: RateLimiter;
  private readonly codeGenerator: () => string;
  private readonly clock: () => Date;
  private readonly logger?: { error(obj: unknown, msg?: string): void };

  constructor(deps: RoomServiceDeps) {
    this.prisma = deps.prisma;
    this.config = deps.config;
    this.realtime = deps.realtime;
    this.rateLimiter = deps.rateLimiter;
    this.codeGenerator = deps.codeGenerator ?? (() => generateRoomCode());
    this.clock = deps.clock ?? (() => new Date());
    this.logger = deps.logger;
  }

  async createRoom(ownerId: string, input: CreateRoomInput): Promise<RoomView> {
    await enforceRateLimit(
      this.rateLimiter,
      `room:create:${ownerId}`,
      this.config.ROOM_CREATE_RATE_LIMIT_COUNT,
      this.config.ROOM_CREATE_RATE_LIMIT_WINDOW_SECONDS,
    );

    for (let attempt = 0; attempt < CODE_RETRY_LIMIT; attempt += 1) {
      const code = this.codeGenerator();
      if (!isValidRoomCode(code)) {
        throw new Error(`房间号生成器返回了非法房间号: ${code}`);
      }
      const roomId = randomUUID();
      const now = this.clock();
      try {
        const events: StoredRoomEvent[] = [];
        await this.prisma.$transaction(async (tx) => {
          await tx.room.create({
            data: {
              id: roomId,
              code,
              activeCode: code,
              ownerId,
              status: 'WAITING',
              maxPlayers: input.maxPlayers,
              allowSpectators: input.allowSpectators,
              spectatorLimit: input.spectatorLimit,
              eventSeq: 0,
              lastActivityAt: now,
              createdAt: now,
            },
          });
          await tx.roomMember.create({
            data: {
              roomId,
              userId: ownerId,
              role: 'OWNER',
              seatNo: 1,
              isReady: false,
              joinedAt: now,
            },
          });
          events.push(
            await appendRoomEvent(
              tx,
              roomId,
              { type: 'room.created', audience: 'ALL', data: { ownerId } },
              now,
            ),
          );
        });
        await this.realtime.publishEvents(events);
        return await this.getSnapshot(roomId, ownerId);
      } catch (error) {
        if (
          isUniqueViolation(error, 'active_code') ||
          isUniqueViolation(error, 'activeCode') ||
          isUniqueViolation(error, 'rooms_active_code_key')
        ) {
          continue;
        }
        throw error;
      }
    }

    throw new AppError(503, 'ROOM_CODE_EXHAUSTED', '房间号生成失败，请稍后重试');
  }

  async joinByCode(userId: string, code: string, mode: JoinMode): Promise<RoomView> {
    await this.consumeJoinLimit(userId);
    if (!isValidRoomCode(code)) {
      throw Errors.roomNotFound();
    }
    const room = await this.prisma.room.findUnique({
      where: { activeCode: code },
      select: { id: true },
    });
    if (!room) {
      throw Errors.roomNotFound();
    }
    return this.performJoin(userId, room.id, mode, true);
  }

  async joinRoom(userId: string, roomId: string, mode: JoinMode): Promise<RoomView> {
    await this.consumeJoinLimit(userId);
    return this.performJoin(userId, roomId, mode, false);
  }

  async getSnapshot(roomId: string, viewerId: string): Promise<RoomView> {
    return this.prisma.$transaction((tx) => this.loadSnapshot(tx, roomId, viewerId));
  }

  /** WebSocket 认证阶段的轻量成员/角色校验；具体同步数据由 getSyncData 返回。 */
  async assertWsAccess(roomId: string, userId: string, role: WsRole): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const room = await tx.room.findUnique({ where: { id: roomId } });
      if (!room) throw Errors.roomNotFound();
      const membership = await tx.roomMember.findUnique({
        where: { roomId_userId: { roomId, userId } },
      });
      if (!membership || membership.leftAt !== null) throw Errors.roomNotFound();
      if (room.status === 'CLOSED') throw Errors.roomClosed();
      if (wsRoleFor(membership.role) !== role) {
        throw new AppError(403, 'ROLE_MISMATCH', '当前身份与连接角色不一致');
      }
      if (isRoomExpired(room, this.clock(), this.config.ROOM_IDLE_TTL_MINUTES)) {
        throw Errors.roomClosed();
      }
    });
  }

  async getSpectators(roomId: string, viewerId: string): Promise<SpectatorListResult> {
    const snapshot = await this.getSnapshot(roomId, viewerId);
    return {
      spectators: snapshot.spectators,
      count: snapshot.spectatorCount,
      limit: snapshot.spectatorLimit,
      allowed: snapshot.allowSpectators,
    };
  }

  async leaveRoom(userId: string, roomId: string): Promise<void> {
    const events = await this.prisma.$transaction(async (tx) => {
      const room = await lockRoom(tx, roomId);
      if (room.status === 'CLOSED') throw Errors.roomClosed();

      const membership = await tx.roomMember.findUnique({
        where: { roomId_userId: { roomId, userId } },
      });
      if (!membership || membership.leftAt !== null) throw Errors.roomNotFound();
      if (membership.role === 'OWNER') throw Errors.ownerCannotLeave();
      if (membership.role === 'PLAYER' && room.status !== 'WAITING') {
        throw Errors.cannotLeaveDuringGame();
      }

      const now = this.clock();
      const user = await this.loadUser(tx, userId);

      await tx.roomMember.update({
        where: { roomId_userId: { roomId, userId } },
        data: { leftAt: now, seatNo: null, isReady: false },
      });
      if (membership.role === 'SPECTATOR') {
        await tx.roomSpectator.create({
          data: { roomId, userId, action: 'LEFT', reason: null },
        });
      }

      const out: StoredRoomEvent[] = [];
      out.push(
        await appendRoomEvent(
          tx,
          roomId,
          {
            type: 'member.left',
            audience: 'ALL',
            data: { userId, role: membership.role, seatNo: membership.seatNo },
          },
          now,
        ),
      );
      const systemText =
        membership.role === 'SPECTATOR'
          ? `${user.nickname} 退出了观战`
          : `${user.nickname} 离开了房间`;
      const system = await insertSystemMessage(tx, roomId, systemText, now);
      out.push(system.event);
      return out;
    });

    await this.realtime.publishEvents(events);
    await this.realtime.revokeAccess(userId, roomId, 'LEFT');
  }

  async closeRoom(ownerId: string, roomId: string): Promise<CloseRoomResult> {
    const outcome = await this.prisma.$transaction(async (tx) => {
      const room = await lockRoom(tx, roomId);
      if (room.ownerId !== ownerId) {
        throw Errors.forbidden('只有房主可以解散房间');
      }
      if (room.status === 'CLOSED') {
        return { alreadyClosed: true, events: [] as StoredRoomEvent[] };
      }
      if (!canCloseInP0(room.status)) {
        throw Errors.roomNotWaiting();
      }
      const event = await this.markRoomClosed(tx, roomId, this.clock());
      return { alreadyClosed: false, events: [event] };
    });

    if (!outcome.alreadyClosed) {
      await this.realtime.publishEvents(outcome.events);
    }
    return { roomId, status: 'CLOSED' };
  }

  async updateSettings(
    ownerId: string,
    roomId: string,
    input: UpdateRoomSettingsInput,
  ): Promise<RoomView> {
    const outcome = await this.prisma.$transaction(async (tx) => {
      const room = await lockRoom(tx, roomId);
      if (room.ownerId !== ownerId) {
        throw Errors.forbidden('只有房主可以修改观战设置');
      }
      if (!canCloseInP0(room.status)) {
        throw Errors.roomNotWaiting();
      }

      const nextAllow = input.allowSpectators ?? room.allowSpectators;
      const nextLimit = input.spectatorLimit ?? room.spectatorLimit;
      if (nextAllow === room.allowSpectators && nextLimit === room.spectatorLimit) {
        return { events: [] as StoredRoomEvent[], revokedUserIds: [] as string[] };
      }

      const activeSpectators = await tx.roomMember.findMany({
        where: { roomId, leftAt: null, role: 'SPECTATOR' },
        select: { userId: true },
        orderBy: { joinedAt: 'asc' },
      });

      if (nextAllow && activeSpectators.length > nextLimit) {
        throw Errors.spectatorLimitBelowCurrent(activeSpectators.length);
      }

      const now = this.clock();
      const events: StoredRoomEvent[] = [];
      const revokedUserIds: string[] = [];

      if (!nextAllow && activeSpectators.length > 0) {
        await tx.roomMember.updateMany({
          where: { roomId, leftAt: null, role: 'SPECTATOR' },
          data: { leftAt: now, seatNo: null, isReady: false },
        });
        for (const spectator of activeSpectators) {
          await tx.roomSpectator.create({
            data: { roomId, userId: spectator.userId, action: 'REMOVED', reason: 'DISABLED' },
          });
          revokedUserIds.push(spectator.userId);
          events.push(
            await appendRoomEvent(
              tx,
              roomId,
              {
                type: 'member.left',
                audience: 'ALL',
                data: { userId: spectator.userId, role: 'SPECTATOR', seatNo: null },
              },
              now,
            ),
          );
        }
      }

      await tx.room.update({
        where: { id: roomId },
        data: { allowSpectators: nextAllow, spectatorLimit: nextLimit },
      });
      events.push(
        await appendRoomEvent(
          tx,
          roomId,
          {
            type: 'room.updated',
            audience: 'ALL',
            data: { allowSpectators: nextAllow, spectatorLimit: nextLimit },
          },
          now,
        ),
      );
      const systemText =
        !nextAllow && activeSpectators.length > 0
          ? '房主关闭了观战，观战者已离开'
          : '房主更新了观战设置';
      const system = await insertSystemMessage(tx, roomId, systemText, now);
      events.push(system.event);

      return { events, revokedUserIds };
    });

    await this.realtime.publishEvents(outcome.events);
    for (const userId of outcome.revokedUserIds) {
      await this.realtime.revokeAccess(userId, roomId, 'SPECTATOR_DISABLED');
    }
    return this.getSnapshot(roomId, ownerId);
  }

  async closeExpiredRooms(): Promise<number> {
    const now = this.clock();
    const threshold = new Date(now.getTime() - this.config.ROOM_IDLE_TTL_MINUTES * 60_000);
    const candidates = await this.prisma.room.findMany({
      where: { status: 'WAITING', lastActivityAt: { lte: threshold } },
      select: { id: true },
      take: 50,
    });

    let closed = 0;
    for (const candidate of candidates) {
      try {
        const didClose = await this.closeExpiredRoom(candidate.id, now);
        if (didClose) closed += 1;
      } catch (error) {
        this.logger?.error({ err: error, roomId: candidate.id }, '清理超时房间失败');
      }
    }
    return closed;
  }

  async getSyncData(
    roomId: string,
    userId: string,
    role: WsRole,
    afterSeq?: number,
  ): Promise<SyncData> {
    return this.prisma.$transaction(async (tx) => {
      const room = await tx.room.findUnique({ where: { id: roomId } });
      if (!room) throw Errors.roomNotFound();

      const activeMembers = await tx.roomMember.findMany({
        where: { roomId, leftAt: null },
        include: MEMBER_INCLUDE,
      });
      const viewer = activeMembers.find((member) => member.user.id === userId);
      if (!viewer) throw Errors.roomNotFound();
      if (room.status === 'CLOSED') throw Errors.roomClosed();
      if (wsRoleFor(viewer.role) !== role) {
        throw new AppError(403, 'ROLE_MISMATCH', '当前身份与连接角色不一致');
      }
      if (isRoomExpired(room, this.clock(), this.config.ROOM_IDLE_TTL_MINUTES)) {
        throw Errors.roomClosed();
      }

      const snapshot = toRoomSnapshot(room, activeMembers, userId);
      if (!snapshot) throw Errors.roomNotFound();

      const wantReplay =
        typeof afterSeq === 'number' &&
        Number.isInteger(afterSeq) &&
        afterSeq >= 0 &&
        afterSeq <= room.eventSeq;
      if (!wantReplay) {
        return { mode: 'snapshot', snapshot };
      }

      const audienceFilter: Prisma.RoomEventWhereInput[] =
        role === 'spectator'
          ? [{ audience: 'ALL' }]
          : [{ audience: 'ALL' }, { audience: 'PLAYERS' }, { audience: 'USER', userId }];

      const rows = await tx.roomEvent.findMany({
        where: {
          roomId,
          seq: { gt: afterSeq, lte: room.eventSeq },
          OR: audienceFilter,
        },
        orderBy: { seq: 'asc' },
        take: this.config.WS_SYNC_MAX_EVENTS + 1,
      });
      if (rows.length > this.config.WS_SYNC_MAX_EVENTS) {
        return { mode: 'snapshot', snapshot };
      }

      const events: StoredRoomEvent[] = rows.map((row) => ({
        id: row.id,
        roomId: row.roomId,
        seq: row.seq,
        type: row.type,
        audience: row.audience as EventAudience,
        userId: row.userId,
        data: row.data,
        createdAt: row.createdAt.toISOString(),
      }));
      return { mode: 'replay', events, seq: room.eventSeq };
    });
  }

  private async consumeJoinLimit(userId: string): Promise<void> {
    await enforceRateLimit(
      this.rateLimiter,
      `room:join:${userId}`,
      this.config.JOIN_RATE_LIMIT_COUNT,
      this.config.JOIN_RATE_LIMIT_WINDOW_SECONDS,
    );
  }

  private async performJoin(
    userId: string,
    roomId: string,
    mode: JoinMode,
    fromCode: boolean,
  ): Promise<RoomView> {
    const outcome = await this.prisma.$transaction((tx) => this.joinInTx(tx, userId, roomId, mode));

    if (outcome.kind === 'expired') {
      await this.realtime.publishEvents(outcome.events);
      throw fromCode ? Errors.roomNotFound() : Errors.roomClosed();
    }

    if (outcome.kind === 'rejected') {
      if (outcome.audit) {
        await this.recordSpectatorAudit(roomId, userId, outcome.audit.action, outcome.audit.reason);
      }
      if (fromCode && outcome.error.code === 'ROOM_CLOSED') {
        throw Errors.roomNotFound();
      }
      throw outcome.error;
    }

    if (outcome.kind === 'joined') {
      await this.realtime.publishEvents(outcome.events);
    }

    return this.getSnapshot(roomId, userId);
  }

  private async joinInTx(
    tx: Prisma.TransactionClient,
    userId: string,
    roomId: string,
    mode: JoinMode,
  ): Promise<JoinOutcome> {
    const room = await lockRoom(tx, roomId);
    const now = this.clock();

    if (room.status === 'CLOSED') {
      return mode === 'spectate'
        ? {
            kind: 'rejected',
            error: Errors.roomClosed(),
            audit: { action: 'REJECTED', reason: 'ROOM_CLOSED' },
          }
        : { kind: 'rejected', error: Errors.roomClosed() };
    }

    if (isRoomExpired(room, now, this.config.ROOM_IDLE_TTL_MINUTES)) {
      const event = await this.markRoomClosed(tx, roomId, now);
      return { kind: 'expired', events: [event] };
    }

    const existing = await tx.roomMember.findUnique({
      where: { roomId_userId: { roomId, userId } },
    });
    if (existing && existing.leftAt === null) {
      const sameRole =
        mode === 'play' ? existing.role !== 'SPECTATOR' : existing.role === 'SPECTATOR';
      if (sameRole) return { kind: 'existing' };
      return { kind: 'rejected', error: Errors.alreadyMember() };
    }

    if (mode === 'play') {
      if (room.status !== 'WAITING') {
        return { kind: 'rejected', error: Errors.roomInProgress() };
      }

      const activePlayers = await tx.roomMember.findMany({
        where: { roomId, leftAt: null, role: { in: ['OWNER', 'PLAYER'] } },
        select: { seatNo: true },
      });
      if (activePlayers.length >= room.maxPlayers) {
        return { kind: 'rejected', error: Errors.roomFull() };
      }
      const usedSeats = new Set(
        activePlayers
          .map((player) => player.seatNo)
          .filter((seatNo): seatNo is number => seatNo !== null),
      );
      let seatNo: number | null = null;
      for (let seat = 1; seat <= room.maxPlayers; seat += 1) {
        if (!usedSeats.has(seat)) {
          seatNo = seat;
          break;
        }
      }
      if (seatNo === null) {
        return { kind: 'rejected', error: Errors.roomFull() };
      }

      const user = await this.loadUser(tx, userId);
      const membershipData = {
        role: 'PLAYER' as const,
        seatNo,
        isReady: false,
        joinedAt: now,
        leftAt: null,
      };
      if (existing) {
        await tx.roomMember.update({
          where: { roomId_userId: { roomId, userId } },
          data: membershipData,
        });
      } else {
        await tx.roomMember.create({ data: { roomId, userId, ...membershipData } });
      }

      const events: StoredRoomEvent[] = [];
      events.push(
        await appendRoomEvent(
          tx,
          roomId,
          {
            type: 'member.joined',
            audience: 'ALL',
            data: toMemberJoinedData({
              role: 'PLAYER',
              seatNo,
              isReady: false,
              joinedAt: now,
              user,
            } satisfies SnapshotMemberRow),
          },
          now,
        ),
      );
      const system = await insertSystemMessage(tx, roomId, `${user.nickname} 加入了房间`, now);
      events.push(system.event);
      return { kind: 'joined', events };
    }

    if (!room.allowSpectators) {
      return {
        kind: 'rejected',
        error: Errors.spectatorDisabled(),
        audit: { action: 'REJECTED', reason: 'DISABLED' },
      };
    }

    const activeSpectators = await tx.roomMember.count({
      where: { roomId, leftAt: null, role: 'SPECTATOR' },
    });
    if (activeSpectators >= room.spectatorLimit) {
      return {
        kind: 'rejected',
        error: Errors.spectatorFull(),
        audit: { action: 'CAP_REACHED', reason: 'LIMIT' },
      };
    }

    const user = await this.loadUser(tx, userId);
    const membershipData = {
      role: 'SPECTATOR' as const,
      seatNo: null,
      isReady: false,
      joinedAt: now,
      leftAt: null,
    };
    if (existing) {
      await tx.roomMember.update({
        where: { roomId_userId: { roomId, userId } },
        data: membershipData,
      });
    } else {
      await tx.roomMember.create({ data: { roomId, userId, ...membershipData } });
    }
    await tx.roomSpectator.create({
      data: { roomId, userId, action: 'JOINED', reason: null },
    });

    const events: StoredRoomEvent[] = [];
    events.push(
      await appendRoomEvent(
        tx,
        roomId,
        {
          type: 'member.joined',
          audience: 'ALL',
          data: toMemberJoinedData({
            role: 'SPECTATOR',
            seatNo: null,
            isReady: false,
            joinedAt: now,
            user,
          } satisfies SnapshotMemberRow),
        },
        now,
      ),
    );
    const system = await insertSystemMessage(tx, roomId, `${user.nickname} 进入观战`, now);
    events.push(system.event);
    return { kind: 'joined', events };
  }

  private async loadSnapshot(
    tx: Prisma.TransactionClient,
    roomId: string,
    viewerId: string,
  ): Promise<RoomView> {
    const room = await tx.room.findUnique({ where: { id: roomId } });
    if (!room) throw Errors.roomNotFound();

    const activeMembers = await tx.roomMember.findMany({
      where: { roomId, leftAt: null },
      include: MEMBER_INCLUDE,
    });
    const viewer = activeMembers.find((member) => member.user.id === viewerId);
    if (!viewer) throw Errors.roomNotFound();
    if (room.status === 'CLOSED') throw Errors.roomClosed();

    const snapshot = toRoomSnapshot(room, activeMembers, viewerId);
    if (!snapshot) throw Errors.roomNotFound();
    return snapshot;
  }

  private async loadUser(tx: Prisma.TransactionClient, userId: string) {
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { id: true, nickname: true, avatarUrl: true },
    });
    if (!user) throw Errors.unauthenticated('用户不存在，请重新登录');
    return user;
  }

  private async markRoomClosed(
    tx: Prisma.TransactionClient,
    roomId: string,
    now: Date,
  ): Promise<StoredRoomEvent> {
    await tx.room.update({
      where: { id: roomId },
      data: { status: 'CLOSED' as RoomStatus, activeCode: null, closedAt: now },
    });
    return appendRoomEvent(
      tx,
      roomId,
      { type: 'room.closed', audience: 'ALL', data: { closedAt: now.toISOString() } },
      now,
    );
  }

  private async closeExpiredRoom(roomId: string, now: Date): Promise<boolean> {
    const event = await this.prisma.$transaction(async (tx) => {
      const room = await lockRoom(tx, roomId);
      if (!isRoomExpired(room, now, this.config.ROOM_IDLE_TTL_MINUTES)) {
        return null;
      }
      return this.markRoomClosed(tx, roomId, now);
    });
    if (!event) return false;
    await this.realtime.publishEvents([event]);
    return true;
  }

  private async recordSpectatorAudit(
    roomId: string,
    userId: string,
    action: Extract<RoomSpectator['action'], 'REJECTED' | 'CAP_REACHED'>,
    reason: string,
  ): Promise<void> {
    try {
      await this.prisma.roomSpectator.create({
        data: { roomId, userId, action, reason },
      });
    } catch (error) {
      this.logger?.error({ err: error, roomId, action, reason }, '写入观战审计失败');
    }
  }
}
