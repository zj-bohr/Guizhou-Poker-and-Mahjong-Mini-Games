import { getEnvConfig } from '../config/env';
import type { AuthResult } from '../types/protocol';
import { apiPost } from './api';
import { clearSession, getToken, saveSession } from './session';

function wxLoginCode(): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    wx.login({
      success: (result) => {
        if (result.code) resolve(result.code);
        else reject(new Error('未能获取微信登录凭证'));
      },
      fail: () => reject(new Error('微信登录失败，请稍后重试')),
    });
  });
}

export async function loginWithWechat(): Promise<AuthResult> {
  const code = await wxLoginCode();
  const result = await apiPost<AuthResult>('/api/v1/auth/login', { code });
  saveSession(result.token, result.expiresIn, result.user);
  return result;
}

export async function loginDev(devUserKey: string): Promise<AuthResult> {
  const key = devUserKey.trim();
  const result = await apiPost<AuthResult>('/api/v1/auth/dev-login', { devUserKey: key });
  saveSession(result.token, result.expiresIn, result.user);
  return result;
}

export function logout(): void {
  clearSession();
}

/** 页面进入前调用：已有有效会话直接通过；体验版/正式环境尝试静默微信登录。 */
export async function ensureAuthenticated(): Promise<boolean> {
  if (getToken()) return true;
  if (getEnvConfig().devLogin) return false;
  try {
    await loginWithWechat();
    return true;
  } catch {
    return false;
  }
}
