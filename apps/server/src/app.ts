import { randomUUID } from 'node:crypto';
import Fastify, {
  type FastifyInstance,
  type FastifyServerOptions,
} from 'fastify';
import type { PrismaClient } from '@prisma/client';
import type Redis from 'ioredis';
import { ZodError } from 'zod';
import { parseEnv, type Env } from './config/env';
import { AppError } from './errors';
import { AppMessageError } from './domain/message-content';
import { createRedis } from './infra/redis';
import { createPrisma } from './infra/prisma';
import { RedisRateLimiter, type RateLimiter } from './infra/rate-limit';
import { createAuthenticate } from './plugins/auth';
import { AuthService } from './modules/auth/auth-service';
import { registerAuthRoutes } from './modules/auth/routes';
import { HttpWeChatLoginClient, type WeChatLoginClient } from './modules/auth/wechat';
import { registerHealthRoutes } from './modules/health/routes';
import { registerMessageRoutes } from './modules/messages/routes';
import { MessageService } from './modules/messages/message-service';
import { createModerator } from './modules/moderation';
import type { ContentModerator } from './modules/moderation/types';
import { registerRoomRoutes } from './modules/rooms/routes';
import { RoomService } from './modules/rooms/room-service';
import { RedisRealtimeBus } from './realtime/event-bus';
import { RealtimeService } from './realtime/realtime-service';
import { WsHub } from './realtime/ws-hub';

export interface AppContainer {
  config: Env;
  prisma: PrismaClient;
  redis: Redis;
  bus: RedisRealtimeBus;
  realtime: RealtimeService;
  wsHub: WsHub;
  roomService: RoomService;
  messageService: MessageService;
  authService: AuthService;
  rateLimiter: RateLimiter;
  moderator: ContentModerator;
}

export interface BuildAppOptions {
  config?: Env;
  prisma?: PrismaClient;
  redis?: Redis;
  moderator?: ContentModerator;
  wechatLoginClient?: WeChatLoginClient;
  rateLimiter?: RateLimiter;
  codeGenerator?: () => string;
  clock?: () => Date;
  logger?: boolean | FastifyServerOptions['logger'];
  enableSweeper?: boolean;
  enableWs?: boolean;
}

function defaultLogger(config: Env): FastifyServerOptions['logger'] {
  if (config.NODE_ENV === 'test') return false;
  return {
    level: 'info',
    base: { app: config.APP_NAME, version: config.APP_VERSION },
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'headers.authorization',
        '*.token',
        '*.openid',
        '*.password',
        '*.secret',
      ],
      censor: '[redacted]',
    },
  };
}

export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const config = options.config ?? parseEnv(process.env);
  const logger = options.logger ?? defaultLogger(config);

  const app = Fastify({
    logger,
    trustProxy: true,
    bodyLimit: 64 * 1024,
    genReqId: () => randomUUID(),
  });

  const ownsPrisma = !options.prisma;
  const ownsRedis = !options.redis;
  const prisma =
    options.prisma ??
    createPrisma(config.DATABASE_URL);
  const redis =
    options.redis ??
    createRedis(config.REDIS_URL, (error) => {
      app.log.error({ err: error }, 'Redis 连接异常');
    });

  const bus = new RedisRealtimeBus(redis, config.REDIS_PREFIX, app.log);
  const realtime = new RealtimeService(bus, app.log);
  const rateLimiter = options.rateLimiter ?? new RedisRateLimiter(redis, config.REDIS_PREFIX);
  const moderator = options.moderator ?? createModerator(config, redis);
  const wechatClient =
    options.wechatLoginClient ??
    new HttpWeChatLoginClient({
      appId: config.WX_APPID,
      appSecret: config.WX_SECRET,
      apiBase: config.WX_API_BASE,
    });

  const authService = new AuthService(prisma, config, wechatClient);
  const roomService = new RoomService({
    prisma,
    config,
    realtime,
    rateLimiter,
    codeGenerator: options.codeGenerator,
    clock: options.clock,
    logger: app.log,
  });
  const messageService = new MessageService({
    prisma,
    config,
    moderator,
    rateLimiter,
    realtime,
    clock: options.clock,
    logger: app.log,
  });
  const wsHub = new WsHub({ config, roomService, bus, logger: app.log });
  realtime.attachHub(wsHub);

  const container: AppContainer = {
    config,
    prisma,
    redis,
    bus,
    realtime,
    wsHub,
    roomService,
    messageService,
    authService,
    rateLimiter,
    moderator,
  };

  app.decorate('config', config);
  app.decorate('authenticate', createAuthenticate(config));
  app.decorate('container', container);

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      return reply.code(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          ...(error.details !== undefined ? { details: error.details } : {}),
        },
      });
    }
    if (error instanceof AppMessageError) {
      return reply.code(422).send({ error: { code: error.code, message: error.message } });
    }
    if (error instanceof ZodError) {
      return reply.code(400).send({
        error: { code: 'VALIDATION_ERROR', message: '请求参数不正确' },
      });
    }

    const statusCode =
      typeof error === 'object' &&
      error !== null &&
      typeof (error as { statusCode?: unknown }).statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : 500;
    if (statusCode === 400 || statusCode === 413 || statusCode === 415) {
      return reply.code(statusCode).send({
        error: {
          code: statusCode === 413 ? 'PAYLOAD_TOO_LARGE' : 'BAD_REQUEST',
          message: statusCode === 413 ? '请求体过大' : '请求格式不正确',
        },
      });
    }

    request.log.error({ err: error }, '未处理的服务端错误');
    return reply.code(500).send({
      error: { code: 'INTERNAL_ERROR', message: '服务内部错误' },
    });
  });

  app.setNotFoundHandler((_request, reply) => {
    return reply.code(404).send({ error: { code: 'NOT_FOUND', message: '接口不存在' } });
  });

  registerHealthRoutes(app, { config, prisma, redis });
  registerAuthRoutes(app, authService, config);
  registerRoomRoutes(app, roomService, config);
  registerMessageRoutes(app, messageService);

  if (options.enableWs !== false) {
    wsHub.attach(app.server);
  }

  let sweeperTimer: NodeJS.Timeout | null = null;
  if (options.enableSweeper !== false) {
    sweeperTimer = setInterval(() => {
      void roomService
        .closeExpiredRooms()
        .then((count) => {
          if (count > 0) app.log.info({ count }, '已清理超时房间');
        })
        .catch((error) => {
          app.log.error({ err: error }, '清理超时房间任务失败');
        });
    }, config.ROOM_CLEANUP_INTERVAL_SECONDS * 1000);
    sweeperTimer.unref();
  }

  app.addHook('preClose', async () => {
    if (sweeperTimer) {
      clearInterval(sweeperTimer);
      sweeperTimer = null;
    }
    await wsHub.close();
  });

  app.addHook('onClose', async () => {
    await bus.close();
    if (ownsRedis) {
      try {
        await redis.quit();
      } catch {
        redis.disconnect();
      }
    }
    if (ownsPrisma) {
      await prisma.$disconnect();
    }
  });

  return app;
}
