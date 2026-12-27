export function nextReconnectDelay(attempt: number, random: () => number = Math.random): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  const base = Math.min(15_000, 1000 * 2 ** Math.min(safeAttempt, 4));
  const jitter = Math.floor(base * 0.2 * random());
  return base + jitter;
}
