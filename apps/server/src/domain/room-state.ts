export type RoomStatus = 'WAITING' | 'PLAYING' | 'SETTLED' | 'CLOSED';

const TRANSITIONS: Record<RoomStatus, readonly RoomStatus[]> = {
  WAITING: ['PLAYING', 'CLOSED'],
  PLAYING: ['SETTLED', 'CLOSED'],
  SETTLED: ['WAITING', 'PLAYING', 'CLOSED'],
  CLOSED: [],
};

export function canTransition(from: RoomStatus, to: RoomStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertCanTransition(from: RoomStatus, to: RoomStatus): void {
  if (!canTransition(from, to)) {
    throw new Error(`非法房间状态迁移: ${from} -> ${to}`);
  }
}

export function isTerminalStatus(status: RoomStatus): boolean {
  return status === 'CLOSED';
}

/** P0 只开放 WAITING -> CLOSED；PLAYING/SETTLED 的迁移在后续里程碑启用。 */
export function canCloseInP0(status: RoomStatus): boolean {
  return status === 'WAITING';
}

export function isRoomExpired(
  room: { status: RoomStatus; lastActivityAt: Date },
  now: Date,
  ttlMinutes: number,
): boolean {
  if (room.status !== 'WAITING') return false;
  return room.lastActivityAt.getTime() + ttlMinutes * 60_000 <= now.getTime();
}
