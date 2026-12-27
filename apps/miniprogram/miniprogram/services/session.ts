import type { PublicUser } from '../types/protocol';

const STORAGE_KEY = 'pds.session.v1';

export interface Session {
  token: string;
  expiresAt: number;
  user: PublicUser;
}

let cached: Session | null | undefined;

function isSession(value: unknown): value is Session {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<Session>;
  return (
    typeof candidate.token === 'string' &&
    typeof candidate.expiresAt === 'number' &&
    typeof candidate.user === 'object' &&
    candidate.user !== null &&
    typeof candidate.user.id === 'string' &&
    typeof candidate.user.nickname === 'string'
  );
}

export function getSession(): Session | null {
  if (cached !== undefined) return cached;
  try {
    const stored: unknown = wx.getStorageSync(STORAGE_KEY);
    cached = isSession(stored) ? stored : null;
  } catch {
    cached = null;
  }
  return cached;
}

export function saveSession(token: string, expiresIn: number, user: PublicUser): Session {
  const session: Session = {
    token,
    expiresAt: Date.now() + expiresIn * 1000,
    user,
  };
  cached = session;
  try {
    wx.setStorageSync(STORAGE_KEY, session);
  } catch {
    // 本地缓存失败不影响当前会话使用。
  }
  return session;
}

export function clearSession(): void {
  cached = null;
  try {
    wx.removeStorageSync(STORAGE_KEY);
  } catch {
    // 忽略缓存清理失败。
  }
}

export function getToken(): string | null {
  const session = getSession();
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    clearSession();
    return null;
  }
  return session.token;
}

export function getCurrentUser(): PublicUser | null {
  return getSession()?.user ?? null;
}
