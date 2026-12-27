import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { appendRoomEvent } from '../../realtime/event-log';
import type { StoredRoomEvent } from '../../realtime/event-types';
import type { MessageView } from '../projections/message';

export interface MessageWriteResult {
  event: StoredRoomEvent;
  message: MessageView;
}

/**
 * 写入文字消息与 message.created 事件。调用方必须已锁定房间行并完成成员/审核校验。
 */
export async function insertTextMessage(
  tx: Prisma.TransactionClient,
  roomId: string,
  sender: { id: string; nickname: string },
  content: string,
  clientMsgId: string,
  now: Date,
): Promise<MessageWriteResult> {
  const id = randomUUID();
  const createdAt = now.toISOString();
  const senderView = { userId: sender.id, nickname: sender.nickname };

  const event = await appendRoomEvent(
    tx,
    roomId,
    {
      type: 'message.created',
      audience: 'ALL',
      data: (seq) => ({
        message: {
          id,
          seq,
          kind: 'TEXT',
          sender: senderView,
          content,
          createdAt,
        },
      }),
    },
    now,
  );

  await tx.message.create({
    data: {
      id,
      roomId,
      seq: event.seq,
      kind: 'TEXT',
      senderId: sender.id,
      content,
      clientMsgId,
      createdAt: now,
    },
  });

  return {
    event,
    message: {
      id,
      seq: event.seq,
      kind: 'TEXT',
      sender: senderView,
      content,
      createdAt,
    },
  };
}

/**
 * 写入服务端生成的系统消息（加入、离开、观战、设置变更等）。
 */
export async function insertSystemMessage(
  tx: Prisma.TransactionClient,
  roomId: string,
  content: string,
  now: Date,
): Promise<MessageWriteResult> {
  const id = randomUUID();
  const createdAt = now.toISOString();

  const event = await appendRoomEvent(
    tx,
    roomId,
    {
      type: 'message.created',
      audience: 'ALL',
      data: (seq) => ({
        message: {
          id,
          seq,
          kind: 'SYSTEM',
          sender: null,
          content,
          createdAt,
        },
      }),
    },
    now,
  );

  await tx.message.create({
    data: {
      id,
      roomId,
      seq: event.seq,
      kind: 'SYSTEM',
      senderId: null,
      content,
      clientMsgId: null,
      createdAt: now,
    },
  });

  return {
    event,
    message: {
      id,
      seq: event.seq,
      kind: 'SYSTEM',
      sender: null,
      content,
      createdAt,
    },
  };
}
