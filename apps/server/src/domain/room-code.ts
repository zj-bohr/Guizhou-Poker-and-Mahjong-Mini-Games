import { randomInt } from 'node:crypto';

export const ROOM_CODE_PATTERN = /^[1-9]\d{5}$/;

export function generateRoomCode(randomIntFn: (min: number, max: number) => number = randomInt): string {
  return String(randomIntFn(100_000, 1_000_000));
}

export function isValidRoomCode(code: string): boolean {
  return ROOM_CODE_PATTERN.test(code);
}
