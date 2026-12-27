import type Redis from 'ioredis';
import { AppError, Errors } from '../errors';

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

export interface RateLimiter {
  consume(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult>;
}

const FIXED_WINDOW_LUA = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {current, ttl}
`;

export class RedisRateLimiter implements RateLimiter {
  constructor(
    private readonly redis: Redis,
    private readonly prefix: string,
  ) {}

  async consume(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
    const windowMs = windowSeconds * 1000;
    try {
      const result = (await this.redis.eval(
        FIXED_WINDOW_LUA,
        1,
        `${this.prefix}:rl:${key}`,
        String(windowMs),
      )) as [number, number];
      const current = Number(result[0]);
      const ttlMs = Math.max(0, Number(result[1]));
      return {
        allowed: current <= limit,
        retryAfterSeconds: Math.max(1, Math.ceil(ttlMs / 1000)),
      };
    } catch {
      // 限流依赖不可用时按失败关闭处理，避免失去保护。
      throw new AppError(503, 'RATE_LIMITER_UNAVAILABLE', '服务繁忙，请稍后再试');
    }
  }
}

interface MemoryBucket {
  count: number;
  resetAt: number;
}

export class MemoryRateLimiter implements RateLimiter {
  private readonly buckets = new Map<string, MemoryBucket>();

  constructor(private readonly now: () => number = Date.now) {}

  async consume(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
    const now = this.now();
    const existing = this.buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      const resetAt = now + windowSeconds * 1000;
      this.buckets.set(key, { count: 1, resetAt });
      return { allowed: 1 <= limit, retryAfterSeconds: windowSeconds };
    }
    existing.count += 1;
    return {
      allowed: existing.count <= limit,
      retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    };
  }
}

export async function enforceRateLimit(
  limiter: RateLimiter,
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<void> {
  const result = await limiter.consume(key, limit, windowSeconds);
  if (!result.allowed) {
    throw Errors.rateLimited(result.retryAfterSeconds);
  }
}
