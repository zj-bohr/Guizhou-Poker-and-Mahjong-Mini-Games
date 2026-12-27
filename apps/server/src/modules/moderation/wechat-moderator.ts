import type Redis from 'ioredis';
import {
  ModerationProviderError,
  type ContentModerator,
  type ModerationResult,
  type TextModerationInput,
} from './types';

interface TokenResponse {
  access_token?: string;
  expires_in?: number;
  errcode?: number;
  errmsg?: string;
}

interface MsgSecCheckResponse {
  errcode?: number;
  errmsg?: string;
  trace_id?: string;
  result?: {
    suggest?: string;
    label?: number;
  };
}

export interface WeChatModeratorOptions {
  appId: string;
  appSecret: string;
  apiBase: string;
  redis: Redis;
  redisPrefix: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

export class WeChatAccessTokenProvider {
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private inflight: Promise<string> | null = null;

  constructor(
    private readonly options: Pick<
      WeChatModeratorOptions,
      'appId' | 'appSecret' | 'apiBase' | 'redis' | 'redisPrefix' | 'fetchFn' | 'timeoutMs'
    >,
  ) {
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? 5000;
  }

  private get cacheKey(): string {
    return `${this.options.redisPrefix}:wx:access_token:${this.options.appId}`;
  }

  async getToken(forceRefresh = false): Promise<string> {
    if (!forceRefresh) {
      try {
        const cached = await this.options.redis.get(this.cacheKey);
        if (cached) return cached;
      } catch {
        throw new ModerationProviderError('读取微信 access_token 缓存失败');
      }
    }

    if (!this.inflight) {
      this.inflight = this.fetchToken().finally(() => {
        this.inflight = null;
      });
    }
    return this.inflight;
  }

  async invalidate(): Promise<void> {
    try {
      await this.options.redis.del(this.cacheKey);
    } catch {
      // 忽略失效失败；下一次强制刷新会覆盖缓存。
    }
  }

  private async fetchToken(): Promise<string> {
    const query = new URLSearchParams({
      grant_type: 'client_credential',
      appid: this.options.appId,
      secret: this.options.appSecret,
    });

    let response: Response;
    try {
      response = await this.fetchFn(`${this.options.apiBase}/cgi-bin/token?${query.toString()}`, {
        method: 'GET',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new ModerationProviderError('获取微信 access_token 网络失败');
    }
    if (!response.ok) {
      throw new ModerationProviderError(`获取微信 access_token 失败: HTTP ${response.status}`);
    }

    let payload: TokenResponse;
    try {
      payload = (await response.json()) as TokenResponse;
    } catch {
      throw new ModerationProviderError('微信 access_token 响应格式异常');
    }
    if (typeof payload.access_token !== 'string' || payload.access_token.length === 0) {
      throw new ModerationProviderError(
        `获取微信 access_token 失败: errcode=${payload.errcode ?? 'unknown'}`,
      );
    }

    const expiresIn = typeof payload.expires_in === 'number' ? payload.expires_in : 7200;
    const ttlSeconds = Math.max(60, expiresIn - 300);
    try {
      await this.options.redis.set(this.cacheKey, payload.access_token, 'EX', ttlSeconds);
    } catch {
      // 缓存写入失败不影响本次调用；下一次会重新获取。
    }
    return payload.access_token;
  }
}

export class WeChatContentModerator implements ContentModerator {
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly tokenProvider: WeChatAccessTokenProvider;

  constructor(private readonly options: WeChatModeratorOptions) {
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? 5000;
    this.tokenProvider = new WeChatAccessTokenProvider(options);
  }

  async checkText(input: TextModerationInput): Promise<ModerationResult> {
    let lastError: ModerationProviderError | null = null;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const token = await this.tokenProvider.getToken(attempt > 0);
      let payload: MsgSecCheckResponse;
      try {
        const response = await this.fetchFn(
          `${this.options.apiBase}/wxa/msgSecCheck?access_token=${encodeURIComponent(token)}`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              content: input.content,
              version: 2,
              scene: input.scene,
              openid: input.openid,
            }),
            signal: AbortSignal.timeout(this.timeoutMs),
          },
        );
        if (!response.ok) {
          lastError = new ModerationProviderError(`msgSecCheck HTTP ${response.status}`);
          continue;
        }
        payload = (await response.json()) as MsgSecCheckResponse;
      } catch {
        lastError = new ModerationProviderError('msgSecCheck 网络请求失败');
        continue;
      }

      const errcode = typeof payload.errcode === 'number' ? payload.errcode : 0;
      if (errcode === 40001 || errcode === 42001) {
        lastError = new ModerationProviderError(`msgSecCheck access_token 失效: ${errcode}`);
        await this.tokenProvider.invalidate();
        continue;
      }
      if (errcode === 87014) {
        return { decision: 'REJECT', traceId: payload.trace_id };
      }
      if (errcode !== 0) {
        throw new ModerationProviderError(`msgSecCheck 返回错误: errcode=${errcode}`);
      }

      const suggest = payload.result?.suggest;
      if (suggest === 'pass') {
        return { decision: 'PASS', traceId: payload.trace_id };
      }
      if (suggest === 'risky' || suggest === 'review') {
        // 体验版不做人工复核队列，review 同样按拒绝处理。
        return { decision: 'REJECT', traceId: payload.trace_id };
      }
      throw new ModerationProviderError('msgSecCheck 响应缺少有效的 suggest');
    }

    throw lastError ?? new ModerationProviderError('msgSecCheck 调用失败');
  }
}
