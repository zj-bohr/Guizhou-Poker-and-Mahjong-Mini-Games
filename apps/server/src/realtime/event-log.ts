import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { EventAudience, StoredRoomEvent } from './event-types';

export type EventDataInput = Record<string, unknown> | ((seq: number) => unknown);

export interface NewRoomEventInput {
  type: string;
  audience: EventAudience;
  userId?: string | null;
  data: EventDataInput;
}

/**
 * 追加房间事件并分配单调递增 seq。调用方应已在同一事务中锁定房间行（lockRoom）。
 * 同时刷新 lastActivityAt，用于 WAITING 房间的空闲清理。
 */
export async function appendRoomEvent(
  tx: Prisma.TransactionClient,
  roomId: string,
  input: NewRoomEventInput,
  now: Date = new Date(),
): Promise<StoredRoomEvent> {
  if (input.audience === 'USER' && !input.userId) {
    throw new Error('USER 事件必须指定 userId');
  }

  const updated = await tx.room.update({
    where: { id: roomId },
    data: {
      eventSeq: { increment: 1 },
      lastActivityAt: now,
    },
    select: { eventSeq: true },
  });

  const seq = updated.eventSeq;
  const data = typeof input.data === 'function' ? input.data(seq) : input.data;
  const id = randomUUID();

  await tx.roomEvent.create({
    data: {
      id,
      roomId,
      seq,
      type: input.type,
      audience: input.audience,
      userId: input.userId ?? null,
      data: data as Prisma.InputJsonValue,
      createdAt: now,
    },
  });

  return {
    id,
    roomId,
    seq,
    type: input.type,
    audience: input.audience,
    userId: input.userId ?? null,
    data,
    createdAt: now.toISOString(),
  };
}
