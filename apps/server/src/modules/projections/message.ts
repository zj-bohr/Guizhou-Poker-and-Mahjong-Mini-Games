export type MessageKindView = 'TEXT' | 'SYSTEM';

export interface MessageSenderView {
  userId: string;
  nickname: string;
}

export interface MessageView {
  id: string;
  seq: number;
  kind: MessageKindView;
  sender: MessageSenderView | null;
  content: string;
  createdAt: string;
}

export interface MessageProjectionRow {
  id: string;
  seq: number;
  kind: MessageKindView;
  content: string;
  createdAt: Date;
  sender: {
    id: string;
    nickname: string;
  } | null;
}

export function toMessageView(row: MessageProjectionRow): MessageView {
  return {
    id: row.id,
    seq: row.seq,
    kind: row.kind,
    sender: row.sender ? { userId: row.sender.id, nickname: row.sender.nickname } : null,
    content: row.content,
    createdAt: row.createdAt.toISOString(),
  };
}
