import { describe, expect, it } from 'vitest';
import { enforceRateLimit, MemoryRateLimiter, RedisRateLimiter } from '../../src/infra/rate-limit';

describe('MemoryRateLimiter', () => {
  it('allows up to the limit and then rejects until the window resets', async () => {
    let now = 1_000_000;
    const limiter = new MemoryRateLimiter(() => now);
    await expect(limiter.consume('k', 2, 10)).resolves.toMatchObject({ allowed: true });
    await expect(limiter.consume('k', 2, 10)).resolves.toMatchObject({ allowed: true });
    await expect(limiter.consume('k', 2, 10)).resolves.toMatchObject({
      allowed: false,
      retryAfterSeconds: 10,
    });
    now += 10_000;
    await expect(limiter.consume('k', 2, 10)).resolves.toMatchObject({ allowed: true });
  });

  it('enforceRateLimit throws a 429 AppError with retryAfterSeconds', async () => {
    const limiter = new MemoryRateLimiter(() => 0);
    await limiter.consume('k', 1, 5);
    await expect(enforceRateLimit(limiter, 'k', 1, 5)).rejects.toMatchObject({
      statusCode: 429,
      code: 'RATE_LIMITED',
      details: { retryAfterSeconds: 5 },
    });
  });
});

describe('RedisRateLimiter', () => {
  it('fails closed when Redis is unavailable', async () => {
    const redis = {
      eval: async () => {
        throw new Error('redis down');
      },
    };
    const limiter = new RedisRateLimiter(redis as never, 'pds');
    await expect(limiter.consume('k', 5, 5)).rejects.toMatchObject({
      statusCode: 503,
      code: 'RATE_LIMITER_UNAVAILABLE',
    });
  });

  it('reads count and ttl from the Lua result', async () => {
    const redis = {
      eval: async () => [2, 4300],
    };
    const limiter = new RedisRateLimiter(redis as never, 'pds');
    await expect(limiter.consume('k', 5, 5)).resolves.toEqual({
      allowed: true,
      retryAfterSeconds: 5,
    });
    await expect(limiter.consume('k', 1, 5)).resolves.toEqual({
      allowed: false,
      retryAfterSeconds: 5,
    });
  });
});
