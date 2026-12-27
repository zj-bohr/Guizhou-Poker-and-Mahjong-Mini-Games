import { AppError } from '../../errors';

export interface WeChatLoginClient {
  code2Session(code: string): Promise<{ openid: string }>;
}

export interface HttpWeChatLoginClientOptions {
  appId?: string;
  appSecret?: string;
  apiBase: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

interface Code2SessionResponse {
  openid?: string;
  session_key?: string;
  unionid?: string;
  errcode?: number;
  errmsg?: string;
}

export class HttpWeChatLoginClient implements WeChatLoginClient {
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly options: HttpWeChatLoginClientOptions) {
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? 5000;
  }

  async code2Session(code: string): Promise<{ openid: string }> {
    if (!this.options.appId || !this.options.appSecret) {
      throw new AppError(503, 'WX_LOGIN_NOT_CONFIGURED', '微信登录暂未配置，请稍后再试');
    }

    const query = new URLSearchParams({
      appid: this.options.appId,
      secret: this.options.appSecret,
      js_code: code,
      grant_type: 'authorization_code',
    });

    let response: Response;
    try {
      response = await this.fetchFn(`${this.options.apiBase}/sns/jscode2session?${query.toString()}`, {
        method: 'GET',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new AppError(502, 'WX_LOGIN_FAILED', '微信登录失败，请稍后重试');
    }

    if (!response.ok) {
      throw new AppError(502, 'WX_LOGIN_FAILED', '微信登录失败，请稍后重试');
    }

    let payload: Code2SessionResponse;
    try {
      payload = (await response.json()) as Code2SessionResponse;
    } catch {
      throw new AppError(502, 'WX_LOGIN_FAILED', '微信登录失败，请稍后重试');
    }

    if (typeof payload.errcode === 'number' && payload.errcode !== 0) {
      throw new AppError(502, 'WX_LOGIN_FAILED', '微信登录失败，请稍后重试');
    }
    if (typeof payload.openid !== 'string' || payload.openid.length === 0) {
      throw new AppError(502, 'WX_LOGIN_FAILED', '微信登录失败，请稍后重试');
    }

    // session_key 不落库、不返回给客户端；当前业务只需要 openid。
    return { openid: payload.openid };
  }
}
