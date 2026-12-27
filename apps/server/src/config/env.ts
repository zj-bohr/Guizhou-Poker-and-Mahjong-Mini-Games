import { z } from 'zod';

const booleanFromEnv = z.preprocess((value) => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') return true;
    if (normalized === 'false' || normalized === '0' || normalized === '') return false;
  }
  return value;
}, z.boolean());

const optionalString = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().min(1).optional(),
);

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().min(1).default('0.0.0.0'),
  APP_NAME: z.string().min(1).default('偏刀水家庭娱乐'),
  APP_VERSION: z.string().min(1).default('0.1.0'),

  DATABASE_URL: z.string().min(1).default('mysql://pds:pds@127.0.0.1:3306/pds'),
  REDIS_URL: z.string().min(1).default('redis://127.0.0.1:6379/0'),
  REDIS_PREFIX: z.string().min(1).default('pds'),

  JWT_SECRET: z.string().min(32).default('local-dev-secret-change-me-0123456789'),
  JWT_TTL_SECONDS: z.coerce.number().int().min(60).max(60 * 60 * 24).default(7200),

  AUTH_DEV_LOGIN: booleanFromEnv.default(false),
  WX_APPID: optionalString,
  WX_SECRET: optionalString,
  WX_API_BASE: z.string().url().default('https://api.weixin.qq.com'),
  MODERATION_MODE: z.enum(['stub', 'wechat']).default('stub'),
  WX_SECCHECK_SCENE: z.coerce.number().int().min(1).max(4).default(2),

  ROOM_IDLE_TTL_MINUTES: z.coerce.number().int().min(1).max(60 * 24 * 30).default(1440),
  ROOM_CLEANUP_INTERVAL_SECONDS: z.coerce.number().int().min(5).max(3600).default(60),
  SPECTATOR_DEFAULT_LIMIT: z.coerce.number().int().min(1).max(64).default(8),
  SPECTATOR_MAX_LIMIT: z.coerce.number().int().min(1).max(64).default(32),

  MESSAGE_MAX_LENGTH: z.coerce.number().int().min(1).max(2000).default(200),
  MESSAGE_RATE_LIMIT_COUNT: z.coerce.number().int().min(1).max(1000).default(5),
  MESSAGE_RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(1).max(3600).default(5),
  JOIN_RATE_LIMIT_COUNT: z.coerce.number().int().min(1).max(10000).default(30),
  JOIN_RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(1).max(3600).default(60),
  ROOM_CREATE_RATE_LIMIT_COUNT: z.coerce.number().int().min(1).max(1000).default(5),
  ROOM_CREATE_RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(1).max(3600).default(60),

  WS_AUTH_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(5000),
  WS_HEARTBEAT_INTERVAL_MS: z.coerce.number().int().min(1000).max(120_000).default(20_000),
  WS_HEARTBEAT_TIMEOUT_MS: z.coerce.number().int().min(2000).max(600_000).default(60_000),
  WS_SYNC_MAX_EVENTS: z.coerce.number().int().min(1).max(5000).default(200),
  WS_MAX_PAYLOAD_BYTES: z.coerce.number().int().min(512).max(1024 * 1024).default(4096),
});

export type Env = z.infer<typeof envSchema>;

const INSECURE_JWT_PATTERNS = ['change-me', 'replace-with', 'changeme'];

export function parseEnv(raw: Record<string, string | undefined> = process.env): Env {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`环境变量配置无效: ${details}`);
  }
  const env = parsed.data;

  if (env.SPECTATOR_DEFAULT_LIMIT > env.SPECTATOR_MAX_LIMIT) {
    throw new Error('环境变量配置无效: SPECTATOR_DEFAULT_LIMIT 不能大于 SPECTATOR_MAX_LIMIT');
  }

  if (env.NODE_ENV === 'production') {
    const problems: string[] = [];
    if (env.AUTH_DEV_LOGIN) problems.push('生产环境禁止开启 AUTH_DEV_LOGIN');
    if (env.MODERATION_MODE !== 'wechat') problems.push('生产环境必须使用 MODERATION_MODE=wechat');
    if (!env.WX_APPID || !env.WX_SECRET) problems.push('生产环境必须配置 WX_APPID 与 WX_SECRET');
    if (!raw.DATABASE_URL) problems.push('生产环境必须显式配置 DATABASE_URL');
    if (!raw.REDIS_URL) problems.push('生产环境必须显式配置 REDIS_URL');
    if (INSECURE_JWT_PATTERNS.some((pattern) => env.JWT_SECRET.toLowerCase().includes(pattern))) {
      problems.push('生产环境 JWT_SECRET 不能使用示例或默认值');
    }
    if (problems.length > 0) {
      throw new Error(`生产环境配置不安全: ${problems.join('; ')}`);
    }
  } else if (env.MODERATION_MODE === 'wechat' && (!env.WX_APPID || !env.WX_SECRET)) {
    throw new Error('MODERATION_MODE=wechat 时必须配置 WX_APPID 与 WX_SECRET');
  }

  return env;
}
