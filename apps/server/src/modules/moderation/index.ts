import type Redis from 'ioredis';
import type { Env } from '../../config/env';
import { StubContentModerator } from './stub-moderator';
import { WeChatContentModerator } from './wechat-moderator';
import type { ContentModerator } from './types';

export function createModerator(config: Env, redis: Redis, fetchFn?: typeof fetch): ContentModerator {
  if (config.MODERATION_MODE === 'stub') {
    return new StubContentModerator();
  }
  if (!config.WX_APPID || !config.WX_SECRET) {
    throw new Error('MODERATION_MODE=wechat 时必须配置 WX_APPID 与 WX_SECRET');
  }
  return new WeChatContentModerator({
    appId: config.WX_APPID,
    appSecret: config.WX_SECRET,
    apiBase: config.WX_API_BASE,
    redis,
    redisPrefix: config.REDIS_PREFIX,
    fetchFn,
  });
}
