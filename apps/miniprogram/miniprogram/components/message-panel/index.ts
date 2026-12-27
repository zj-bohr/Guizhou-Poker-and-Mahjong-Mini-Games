import type { MessageView } from '../../types/protocol';
import { avatarChar, formatMessageTime } from '../../utils/format';

interface DisplayMessage {
  id: string;
  seq: number;
  kind: 'TEXT' | 'SYSTEM';
  content: string;
  isSelf: boolean;
  senderName: string;
  avatarChar: string;
  timeText: string;
}

Component({
  properties: {
    messages: { type: Array, value: [] },
    viewerId: { type: String, value: '' },
    canSend: { type: Boolean, value: false },
    sending: { type: Boolean, value: false },
    hasMore: { type: Boolean, value: false },
    loadingMore: { type: Boolean, value: false },
    clearToken: { type: Number, value: 0 },
    readonlyHint: { type: String, value: '观战模式：仅可查看公开消息' },
  },
  data: {
    displayMessages: [] as DisplayMessage[],
    draft: '',
    scrollIntoView: '',
    lastMessageId: '',
    lastClearToken: 0,
  },
  observers: {
    'messages, viewerId': function (messages: MessageView[], viewerId: string) {
      const list: MessageView[] = Array.isArray(messages) ? messages : [];
      const displayMessages: DisplayMessage[] = list.map((message) => ({
        id: message.id,
        seq: message.seq,
        kind: message.kind,
        content: message.content,
        isSelf: message.kind === 'TEXT' && message.sender?.userId === viewerId,
        senderName: message.sender?.nickname ?? '',
        avatarChar: avatarChar(message.sender?.nickname ?? ''),
        timeText: formatMessageTime(message.createdAt),
      }));

      const last = list[list.length - 1];
      const lastId = last ? last.id : '';
      const patch: Record<string, unknown> = { displayMessages };
      if (lastId && lastId !== this.data.lastMessageId) {
        patch.scrollIntoView = `msg-${lastId}`;
        patch.lastMessageId = lastId;
      } else if (!lastId) {
        patch.lastMessageId = '';
      }
      this.setData(patch);
    },
    clearToken: function (token: number) {
      if (token !== this.data.lastClearToken) {
        this.setData({ draft: '', lastClearToken: token });
      }
    },
  },
  methods: {
    onInput(e: { detail: { value: string } }) {
      this.setData({ draft: e.detail.value });
    },
    onSend() {
      if (this.data.sending) return;
      const content = String(this.data.draft || '').trim();
      if (!content) return;
      this.triggerEvent('send', { content });
    },
    onLoadMore() {
      if (this.data.hasMore && !this.data.loadingMore) {
        this.triggerEvent('loadmore');
      }
    },
  },
});
