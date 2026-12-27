import { describe, expect, it } from 'vitest';
import { parseEnv } from '../../src/config/env';

const productionBase = {
  NODE_ENV: 'production',
  DATABASE_URL: 'mysql://pds:pds@db:3306/pds',
  REDIS_URL: 'redis://redis:6379/0',
  JWT_SECRET: 'a-very-long-production-secret-0123456789',
  MODERATION_MODE: 'wechat',
  WX_APPID: 'wx1234567890',
  WX_SECRET: 'wechat-secret',
  AUTH_DEV_LOGIN: 'false',
};

describe('parseEnv', () => {
  it('provides safe local defaults', () => {
    const env = parseEnv({});
    expect(env.NODE_ENV).toBe('development');
    expect(env.APP_NAME).toBe('偏刀水家庭娱乐');
    expect(env.AUTH_DEV_LOGIN).toBe(false);
    expect(env.MODERATION_MODE).toBe('stub');
    expect(env.SPECTATOR_DEFAULT_LIMIT).toBe(8);
    expect(env.PORT).toBe(3000);
  });

  it('parses booleans and numbers from strings', () => {
    const env = parseEnv({ AUTH_DEV_LOGIN: 'true', PORT: '4100', SPECTATOR_DEFAULT_LIMIT: '6' });
    expect(env.AUTH_DEV_LOGIN).toBe(true);
    expect(env.PORT).toBe(4100);
    expect(env.SPECTATOR_DEFAULT_LIMIT).toBe(6);
  });

  it('accepts a complete production configuration', () => {
    const env = parseEnv(productionBase);
    expect(env.NODE_ENV).toBe('production');
    expect(env.MODERATION_MODE).toBe('wechat');
  });

  it('rejects dev login in production', () => {
    expect(() => parseEnv({ ...productionBase, AUTH_DEV_LOGIN: 'true' })).toThrow(/AUTH_DEV_LOGIN/);
  });

  it('rejects stub moderation in production', () => {
    expect(() => parseEnv({ ...productionBase, MODERATION_MODE: 'stub' })).toThrow(/MODERATION_MODE=wechat/);
  });

  it('rejects missing WeChat credentials when using WeChat moderation', () => {
    expect(() => parseEnv({ ...productionBase, WX_APPID: '', WX_SECRET: '' })).toThrow(/WX_APPID/);
  });

  it('rejects example JWT secrets in production', () => {
    expect(() =>
      parseEnv({ ...productionBase, JWT_SECRET: 'replace-with-at-least-32-random-characters' }),
    ).toThrow(/JWT_SECRET/);
  });

  it('requires explicit database and redis URLs in production', () => {
    const { DATABASE_URL: _db, REDIS_URL: _redis, ...withoutInfra } = productionBase;
    expect(() => parseEnv(withoutInfra)).toThrow(/DATABASE_URL/);
  });

  it('rejects a spectator default larger than the maximum', () => {
    expect(() => parseEnv({ SPECTATOR_DEFAULT_LIMIT: '40', SPECTATOR_MAX_LIMIT: '32' })).toThrow(
      /SPECTATOR_DEFAULT_LIMIT/,
    );
  });
});
