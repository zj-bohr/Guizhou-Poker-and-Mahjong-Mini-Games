import type { Prisma, Room } from '@prisma/client';
import { Errors } from '../../errors';

/**
 * 在当前事务中锁定房间行并读取最新数据。
 * 房间内所有成员/观战/设置/事件变更都先取得该锁，保证 seq、座位与人数上限的串行一致性。
 */
export async function lockRoom(tx: Prisma.TransactionClient, roomId: string): Promise<Room> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM rooms WHERE id = ${roomId} FOR UPDATE
  `;
  if (rows.length === 0) {
    throw Errors.roomNotFound();
  }
  const room = await tx.room.findUnique({ where: { id: roomId } });
  if (!room) {
    throw Errors.roomNotFound();
  }
  return room;
}

export function isUniqueViolation(error: unknown, needle: string): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { code?: unknown; meta?: { target?: unknown } };
  if (candidate.code !== 'P2002') return false;
  const target = candidate.meta?.target;
  const text = Array.isArray(target) ? target.join(',') : String(target ?? '');
  return text.toLowerCase().includes(needle.toLowerCase());
}
