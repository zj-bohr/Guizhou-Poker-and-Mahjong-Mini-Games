import type { PrismaClient } from '@prisma/client';
import type { Env } from '../../config/env';
import { normalizeClientMsgId, normalizeMessageContent } from '../../domain/message-content';
import { Errors } from '../../errors';
import { enforceRateLimit, type RateLimiter } from '../../infra/rate-limit';
import type { RealtimePort, StoredRoomEvent } from '../../realtime/event-types';
import type { ContentModerator } from '../moderation/types';
import { toMessageView, type MessageView } from '../projections/message';
import { lockRoom, isUniqueViolation } from '../rooms/room-lock';
import { insertTextMessage } from './message-writer';

export interface SendTextInput {
  content: string;
  clientMsgId: string;
}

export interface MessagePage {
  messages: MessageView[];
  nextBeforeSeq: number | null;
}

export interface ListMessagesQuery {
  beforeSeq?: number;
  limit?: number;
}

export interface MessageServiceDeps {
  prisma: PrismaClient;
  config: Env;
  moderator: ContentModerator;
  rateLimiter: RateLimiter;
  realtime: RealtimePort;
  clock?: () => Date;
  logger?: {
    info(obj: unknown, msg?: string): void;
    error(obj: unknown, msg?: string): void;
  };
}

const SENDER_SELECT = { select: { id: true, nickname: true } } as const;

export class MessageService {
  private readonly prisma: PrismaClient;
  private readonly config: Env;
  private readonly moderator: ContentModerator;
  private readonly rateLimiter: RateLimiter;
  private readonly realtime: RealtimePort;
  private readonly clock: () => Date;
  private readonly logger?: MessageServiceDeps['logger'];

  constructor(deps: MessageServiceDeps) {
    this.prisma = deps.prisma;
    this.config = deps.config;
    this.moderator = deps.moderator;
    this.rateLimiter = deps.rateLimiter;
    this.realtime = deps.realtime;
    this.clock = deps.clock ?? (() => new Date());
    this.logger = deps.logger;
  }

  async sendText(roomId: string, userId: string, input: SendTextInput): Promise<MessageView> {
    const content = normalizeMessageContent(input.content, this.config.MESSAGE_MAX_LENGTH);
    const clientMsgId = normalizeClientMsgId(input.clientMsgId);

    const precheck = await this.prisma.roomMember.findUnique({
      where: { roomId_userId: { roomId, userId } },
      include: {
        room: { select: { status: true } },
        user: { select: { openid: true } },
      },
    });
    if (!precheck || precheck.leftAt !== null) throw Errors.roomNotFound();
    if (precheck.room.status === 'CLOSED') throw Errors.roomClosed();
    if (precheck.role === 'SPECTATOR') throw Errors.spectatorReadOnly();

    const existing = await this.findByClientMsgId(roomId, userId, clientMsgId);
    if (existing) return existing;

    await enforceRateLimit(
      this.rateLimiter,
      `msg:${roomId}:${userId}`,
      this.config.MESSAGE_RATE_LIMIT_COUNT,
      this.config.MESSAGE_RATE_LIMIT_WINDOW_SECONDS,
    );

    let moderationDecision: 'PASS' | 'REJECT';
    try {
      const moderation = await this.moderator.checkText({
        openid: precheck.user.openid,
        content,
        scene: this.config.WX_SECCHECK_SCENE,
      });
      moderationDecision = moderation.decision;
      if (moderationDecision !== 'PASS') {
        this.logger?.info(
          { roomId, userId, traceId: moderation.traceId },
          '文字消息未通过内容安全检测',
        );
      }
    } catch (error) {
      // 失败关闭：内容安全服务异常时不落库、不广播。
      this.logger?.error({ err: error, roomId, userId }, '内容安全服务调用失败');
      throw Errors.moderationUnavailable();
    }
    if (moderationDecision !== 'PASS') {
      throw Errors.contentRejected();
    }

    type Outcome =
      | { kind: 'created'; event: StoredRoomEvent; message: MessageView }
      | { kind: 'existing'; message: MessageView };

    let outcome: Outcome;
    try {
      outcome = await this.prisma.$transaction(async (tx): Promise<Outcome> => {
        const room = await lockRoom(tx, roomId);
        const member = await tx.roomMember.findUnique({
          where: { roomId_userId: { roomId, userId } },
          include: { user: { select: { id: true, nickname: true } } },
        });
        if (!member || member.leftAt !== null) throw Errors.roomNotFound();
        if (member.role === 'SPECTATOR') throw Errors.spectatorReadOnly();
        if (room.status === 'CLOSED') throw Errors.roomClosed();

        const duplicate = await tx.message.findUnique({
          where: { roomId_senderId_clientMsgId: { roomId, senderId: userId, clientMsgId } },
          include: { sender: SENDER_SELECT },
        });
        if (duplicate) {
          return { kind: 'existing', message: toMessageView(duplicate) };
        }

        const written = await insertTextMessage(
          tx,
          roomId,
          { id: member.user.id, nickname: member.user.nickname },
          content,
          clientMsgId,
          this.clock(),
        );
        return { kind: 'created', event: written.event, message: written.message };
      });
    } catch (error) {
      if (isUniqueViolation(error, 'client_msg_id') || isUniqueViolation(error, 'clientMsgId')) {
        const raced = await this.findByClientMsgId(roomId, userId, clientMsgId);
        if (raced) return raced;
      }
      throw error;
    }

    if (outcome.kind === 'created') {
      await this.realtime.publishEvents([outcome.event]);
    }
    return outcome.message;
  }

  async listMessages(
    roomId: string,
    userId: string,
    query: ListMessagesQuery,
  ): Promise<MessagePage> {
    const membership = await this.prisma.roomMember.findUnique({
      where: { roomId_userId: { roomId, userId } },
      include: { room: { select: { status: true } } },
    });
    if (!membership || membership.leftAt !== null) throw Errors.roomNotFound();
    if (membership.room.status === 'CLOSED') throw Errors.roomClosed();

    const limit = Math.min(Math.max(query.limit ?? 50, 1), 100);
    const rows = await this.prisma.message.findMany({
      where: {
        roomId,
        ...(query.beforeSeq !== undefined ? { seq: { lt: query.beforeSeq } } : {}),
      },
      orderBy: { seq: 'desc' },
      take: limit + 1,
      include: { sender: SENDER_SELECT },
    });

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const messages = pageRows.map(toMessageView).reverse();
    return {
      messages,
      nextBeforeSeq: hasMore && messages.length > 0 ? messages[0].seq : null,
    };
  }

  private async findByClientMsgId(
    roomId: string,
    userId: string,
    clientMsgId: string,
  ): Promise<MessageView | null> {
    const existing = await this.prisma.message.findUnique({
      where: { roomId_senderId_clientMsgId: { roomId, senderId: userId, clientMsgId } },
      include: { sender: SENDER_SELECT },
    });
    return existing ? toMessageView(existing) : null;
  }
}
