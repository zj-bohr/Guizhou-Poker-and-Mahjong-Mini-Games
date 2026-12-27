import { describe, expect, it, vi } from 'vitest';
import { parseEnv } from '../../src/config/env';
import { AppError } from '../../src/errors';
import { AuthService } from '../../src/modules/auth/auth-service';
import { signAccessToken, verifyAccessToken } from '../../src/modules/auth/jwt';
import { HttpWeChatLoginClient } from '../../src/modules/auth/wechat';

const secret = 'unit-test-secret-0123456789abcdef';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('JWT', () => {
  it('round-trips a user id', () => {
    const token = signAccessToken('user-1', secret, 3600);
    expect(verifyAccessToken(token, secret)).toBe('user-1');
  });

  it('rejects tampered, expired and wrong-secret tokens', () => {
    const token = signAccessToken('user-1', secret, 3600);
    expect(() => verifyAccessToken(`${token}x`, secret)).toThrow(AppError);
    expect(() => verifyAccessToken(token, `${secret}-other`)).toThrow(AppError);
    const expired = signAccessToken('user-1', secret, -10);
    expect(() => verifyAccessToken(expired, secret)).toThrow(/登录状态已失效/);
  });
});

describe('HttpWeChatLoginClient', () => {
  it('exchanges code for openid and never requires session_key', async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ openid: 'wx-openid-1', session_key: 'sk' }));
    const client = new HttpWeChatLoginClient({
      appId: 'wx-app',
      appSecret: 'wx-secret',
      apiBase: 'https://api.weixin.qq.com',
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    await expect(client.code2Session('code-1')).resolves.toEqual({ openid: 'wx-openid-1' });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const calledUrl = String((fetchFn.mock.calls[0] as unknown[])[0]);
    expect(calledUrl).toContain('/sns/jscode2session?');
    expect(calledUrl).toContain('js_code=code-1');
  });

  it('fails with 503 when not configured', async () => {
    const client = new HttpWeChatLoginClient({ apiBase: 'https://api.weixin.qq.com' });
    await expect(client.code2Session('code-1')).rejects.toMatchObject({
      statusCode: 503,
      code: 'WX_LOGIN_NOT_CONFIGURED',
    });
  });

  it('maps WeChat errors and network failures to WX_LOGIN_FAILED', async () => {
    const errcodeClient = new HttpWeChatLoginClient({
      appId: 'a',
      appSecret: 'b',
      apiBase: 'https://api.weixin.qq.com',
      fetchFn: (async () => jsonResponse({ errcode: 40029, errmsg: 'invalid code' })) as unknown as typeof fetch,
    });
    await expect(errcodeClient.code2Session('bad')).rejects.toMatchObject({
      statusCode: 502,
      code: 'WX_LOGIN_FAILED',
    });

    const networkClient = new HttpWeChatLoginClient({
      appId: 'a',
      appSecret: 'b',
      apiBase: 'https://api.weixin.qq.com',
      fetchFn: (async () => {
        throw new Error('network down');
      }) as unknown as typeof fetch,
    });
    await expect(networkClient.code2Session('code')).rejects.toMatchObject({
      code: 'WX_LOGIN_FAILED',
    });
  });
});

describe('AuthService dev login', () => {
  const fakeUser = {
    id: 'user-dev-1',
    openid: 'dev:alice',
    nickname: '玩家-alice',
    avatarUrl: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  function makeService(devLogin: boolean) {
    const prisma = {
      user: {
        upsert: vi.fn(async () => fakeUser),
        findUnique: vi.fn(async () => fakeUser),
      },
    };
    const env = parseEnv({ NODE_ENV: 'test', AUTH_DEV_LOGIN: String(devLogin) });
    const wechat = { code2Session: vi.fn(async () => ({ openid: 'unused' })) };
    return {
      service: new AuthService(prisma as never, env, wechat),
      prisma,
      wechat,
    };
  }

  it('issues a JWT for an allowed dev account', async () => {
    const { service, prisma } = makeService(true);
    const result = await service.devLogin('alice');
    expect(prisma.user.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { openid: 'dev:alice' } }),
    );
    expect(result.user).toEqual({ id: 'user-dev-1', nickname: '玩家-alice', avatarUrl: null });
    expect(verifyAccessToken(result.token, parseEnv({ NODE_ENV: 'test' }).JWT_SECRET)).toBe(
      'user-dev-1',
    );
    expect(JSON.stringify(result)).not.toContain('openid');
  });

  it('hides dev login when disabled', async () => {
    const { service, prisma } = makeService(false);
    await expect(service.devLogin('alice')).rejects.toMatchObject({ statusCode: 404 });
    expect(prisma.user.upsert).not.toHaveBeenCalled();
  });

  it('logs in with WeChat code through the injected client', async () => {
    const { service, wechat } = makeService(false);
    await service.loginWithCode('wx-code');
    expect(wechat.code2Session).toHaveBeenCalledWith('wx-code');
  });
});
