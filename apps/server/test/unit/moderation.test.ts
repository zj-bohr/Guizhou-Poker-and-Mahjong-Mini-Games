import { describe, expect, it, vi } from 'vitest';
import { StubContentModerator } from '../../src/modules/moderation/stub-moderator';
import {
  ModerationProviderError,
  type TextModerationInput,
} from '../../src/modules/moderation/types';
import { WeChatContentModerator } from '../../src/modules/moderation/wechat-moderator';

class FakeRedis {
  readonly store = new Map<string, string>();
  async get(key: string): Promise<string | null> {
    return this.store.get(key) ?? null;
  }
  async set(key: string, value: string): Promise<'OK'> {
    this.store.set(key, value);
    return 'OK';
  }
  async del(key: string): Promise<number> {
    return this.store.delete(key) ? 1 : 0;
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const input: TextModerationInput = { openid: 'openid-1', content: '你好', scene: 2 };

describe('StubContentModerator', () => {
  it('passes normal content and rejects the local test marker', async () => {
    const moderator = new StubContentModerator();
    await expect(moderator.checkText(input)).resolves.toMatchObject({ decision: 'PASS' });
    await expect(moderator.checkText({ ...input, content: '包含[blocked]内容' })).resolves.toMatchObject({
      decision: 'REJECT',
    });
    await expect(moderator.checkText({ ...input, content: '包含[拒绝]内容' })).resolves.toMatchObject({
      decision: 'REJECT',
    });
  });
});

describe('WeChatContentModerator', () => {
  function makeModerator(fetchFn: ReturnType<typeof vi.fn>) {
    const redis = new FakeRedis();
    const moderator = new WeChatContentModerator({
      appId: 'wx-app',
      appSecret: 'wx-secret',
      apiBase: 'https://api.weixin.qq.com',
      redis: redis as never,
      redisPrefix: 'pds-test',
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    return { moderator, redis };
  }

  it('fetches and caches access_token, then passes clean content', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'token-1', expires_in: 7200 }))
      .mockResolvedValueOnce(jsonResponse({ errcode: 0, trace_id: 'trace-1', result: { suggest: 'pass' } }));
    const { moderator, redis } = makeModerator(fetchFn);

    await expect(moderator.checkText(input)).resolves.toEqual({
      decision: 'PASS',
      traceId: 'trace-1',
    });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(redis.store.get('pds-test:wx:access_token:wx-app')).toBe('token-1');
    const msgCall = fetchFn.mock.calls[1] as unknown[];
    expect(String(msgCall[0])).toContain('/wxa/msgSecCheck?access_token=token-1');
    const body = JSON.parse(String((msgCall[1] as { body: string }).body));
    expect(body).toEqual({ content: '你好', version: 2, scene: 2, openid: 'openid-1' });
  });

  it('treats risky and review suggestions as REJECT', async () => {
    for (const suggest of ['risky', 'review']) {
      const fetchFn = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse({ access_token: 'token-1', expires_in: 7200 }))
        .mockResolvedValueOnce(jsonResponse({ errcode: 0, result: { suggest } }));
      const { moderator } = makeModerator(fetchFn);
      await expect(moderator.checkText(input)).resolves.toMatchObject({ decision: 'REJECT' });
    }
  });

  it('treats errcode 87014 as REJECT', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'token-1', expires_in: 7200 }))
      .mockResolvedValueOnce(jsonResponse({ errcode: 87014, errmsg: 'risky content' }));
    const { moderator } = makeModerator(fetchFn);
    await expect(moderator.checkText(input)).resolves.toMatchObject({ decision: 'REJECT' });
  });

  it('refreshes an expired token once on errcode 40001', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'token-1', expires_in: 7200 }))
      .mockResolvedValueOnce(jsonResponse({ errcode: 40001, errmsg: 'invalid credential' }))
      .mockResolvedValueOnce(jsonResponse({ access_token: 'token-2', expires_in: 7200 }))
      .mockResolvedValueOnce(jsonResponse({ errcode: 0, result: { suggest: 'pass' } }));
    const { moderator, redis } = makeModerator(fetchFn);
    await expect(moderator.checkText(input)).resolves.toMatchObject({ decision: 'PASS' });
    expect(fetchFn).toHaveBeenCalledTimes(4);
    expect(redis.store.get('pds-test:wx:access_token:wx-app')).toBe('token-2');
  });

  it('fails closed on network errors, malformed responses and token failures', async () => {
    const networkFn = vi.fn().mockRejectedValue(new Error('network down'));
    const { moderator: networkModerator } = makeModerator(networkFn);
    await expect(networkModerator.checkText(input)).rejects.toBeInstanceOf(ModerationProviderError);

    const badTokenFn = vi.fn().mockResolvedValue(jsonResponse({ errcode: 40013, errmsg: 'invalid appid' }));
    const { moderator: badTokenModerator } = makeModerator(badTokenFn);
    await expect(badTokenModerator.checkText(input)).rejects.toBeInstanceOf(ModerationProviderError);

    const missingSuggestFn = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'token-1', expires_in: 7200 }))
      .mockResolvedValueOnce(jsonResponse({ errcode: 0, result: {} }));
    const { moderator: missingSuggestModerator } = makeModerator(missingSuggestFn);
    await expect(missingSuggestModerator.checkText(input)).rejects.toBeInstanceOf(
      ModerationProviderError,
    );
  });
});
