import { getEnvConfig, isPlaceholderApiUrl } from '../config/env';
import { clearSession, getToken } from './session';

export class ApiError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';

function normalizeBody(raw: unknown): any {
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }
  return raw;
}

function settle<T>(
  status: number,
  rawBody: unknown,
  resolve: (value: T) => void,
  reject: (reason: ApiError) => void,
): void {
  const body = normalizeBody(rawBody);
  if (status >= 200 && status < 300) {
    resolve(body as T);
    return;
  }
  const payload = body && typeof body === 'object' && body.error ? body.error : {};
  if (status === 401) {
    clearSession();
  }
  reject(
    new ApiError(
      status,
      typeof payload.code === 'string' ? payload.code : 'HTTP_ERROR',
      typeof payload.message === 'string' ? payload.message : '请求失败，请稍后重试',
      payload.details,
    ),
  );
}

export function request<T>(
  method: HttpMethod,
  path: string,
  data?: Record<string, unknown>,
): Promise<T> {
  const env = getEnvConfig();
  if (!env.useCloudContainer && isPlaceholderApiUrl(env.apiBaseUrl)) {
    return Promise.reject(
      new ApiError(0, 'ENV_NOT_CONFIGURED', '服务地址尚未配置，请检查 config/env.ts'),
    );
  }

  const token = getToken();
  const header: Record<string, string> = { 'content-type': 'application/json' };
  if (token) header.Authorization = `Bearer ${token}`;

  return new Promise<T>((resolve, reject) => {
    if (env.useCloudContainer) {
      // 微信云托管私有协议：不依赖服务器域名配置，直接调用本环境内的 express-0yfe 服务。
      wx.cloud.callContainer({
        config: { env: env.cloudEnvId },
        path,
        method,
        data: data ?? {},
        header: { 'X-WX-SERVICE': env.cloudServiceName, ...header },
        timeout: 10000,
        success: (response) => {
          settle(response.statusCode, response.data, resolve, reject);
        },
        fail: () => {
          reject(new ApiError(0, 'NETWORK_ERROR', '云托管服务连接失败，请检查网络后重试'));
        },
      });
      return;
    }

    wx.request({
      url: `${env.apiBaseUrl}${path}`,
      method,
      data: data ?? {},
      timeout: 10000,
      header,
      success: (response) => {
        settle(response.statusCode, response.data, resolve, reject);
      },
      fail: () => {
        reject(new ApiError(0, 'NETWORK_ERROR', '网络连接失败，请检查网络后重试'));
      },
    });
  });
}

export function apiGet<T>(path: string): Promise<T> {
  return request<T>('GET', path);
}

export function apiPost<T>(path: string, data?: Record<string, unknown>): Promise<T> {
  return request<T>('POST', path, data);
}

export function apiPut<T>(path: string, data?: Record<string, unknown>): Promise<T> {
  return request<T>('PUT', path, data);
}

const FRIENDLY_MESSAGES: Record<string, string> = {
  ROOM_NOT_FOUND: '房间不存在或已关闭',
  ROOM_CLOSED: '房间已关闭',
  ROOM_FULL: '房间玩家席位已满，可以尝试观战',
  ROOM_IN_PROGRESS: '对局进行中，可以尝试观战',
  SPECTATOR_FULL: '观战人数已满',
  SPECTATING_DISABLED: '房主暂未开放观战',
  ALREADY_MEMBER: '你已在该房间，请先离开后再切换身份',
  OWNER_CANNOT_LEAVE: '房主不能直接退出，请解散房间',
  SPECTATOR_READ_ONLY: '观战者仅可查看，不能执行该操作',
  CONTENT_REJECTED: '消息未通过内容安全检测，请修改后重试',
  RATE_LIMITED: '操作过于频繁，请稍后再试',
  UNAUTHENTICATED: '登录状态已失效，请重新登录',
  NETWORK_ERROR: '网络连接失败，请检查网络后重试',
};

export function apiErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    return FRIENDLY_MESSAGES[error.code] ?? error.message;
  }
  if (error instanceof Error && error.message) return error.message;
  return '操作失败，请稍后重试';
}
