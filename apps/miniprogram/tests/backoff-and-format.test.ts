import { describe, expect, it } from 'vitest';
import { nextReconnectDelay } from '../miniprogram/utils/backoff';
import { avatarChar, formatMessageTime } from '../miniprogram/utils/format';

describe('nextReconnectDelay', () => {
  it('backs off exponentially and caps at 15 seconds base', () => {
    expect([0, 1, 2, 3, 4, 5, 20].map((attempt) => nextReconnectDelay(attempt, () => 0))).toEqual([
      1000, 2000, 4000, 8000, 15000, 15000, 15000,
    ]);
  });

  it('adds bounded jitter', () => {
    expect(nextReconnectDelay(0, () => 1)).toBe(1200);
    expect(nextReconnectDelay(4, () => 1)).toBe(18000);
    expect(nextReconnectDelay(-5, () => 0)).toBe(1000);
  });
});

describe('format helpers', () => {
  it('formats same-day and cross-day message times in local time', () => {
    const now = new Date(2026, 0, 2, 12, 0, 0);
    const sameDay = new Date(2026, 0, 2, 9, 5, 0).toISOString();
    const otherDay = new Date(2026, 0, 1, 21, 7, 0).toISOString();
    expect(formatMessageTime(sameDay, now)).toBe('09:05');
    expect(formatMessageTime(otherDay, now)).toBe('1/1 21:07');
    expect(formatMessageTime('not-a-date', now)).toBe('');
  });

  it('uses the first unicode character as avatar text', () => {
    expect(avatarChar('小明')).toBe('小');
    expect(avatarChar('😀玩家')).toBe('😀');
    expect(avatarChar('   ')).toBe('客');
  });
});
