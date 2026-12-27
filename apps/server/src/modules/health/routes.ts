import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import type Redis from 'ioredis';
import type { Env } from '../../config/env';
import { BRAND } from '../../config/brand';

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
    timer.unref();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export interface HealthRouteDeps {
  config: Env;
  prisma: PrismaClient;
  redis: Redis;
}

export function registerHealthRoutes(app: FastifyInstance, deps: HealthRouteDeps): void {
  app.get('/healthz', async () => ({
    status: 'ok',
    app: deps.config.APP_NAME,
    edition: BRAND.edition,
    version: deps.config.APP_VERSION,
  }));

  app.get('/readyz', async (_request, reply) => {
    const [database, redis] = await Promise.allSettled([
      withTimeout(deps.prisma.$queryRaw`SELECT 1`, 1500),
      withTimeout(deps.redis.ping(), 1500),
    ]);
    const checks = {
      database: database.status === 'fulfilled',
      redis: redis.status === 'fulfilled',
    };
    const ready = checks.database && checks.redis;
    return reply.code(ready ? 200 : 503).send({
      status: ready ? 'ready' : 'unavailable',
      app: deps.config.APP_NAME,
      edition: BRAND.edition,
      version: deps.config.APP_VERSION,
      checks,
    });
  });
}
