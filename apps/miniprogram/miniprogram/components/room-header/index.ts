import type { RoomView } from '../../types/protocol';

const STATUS_TEXT: Record<string, string> = {
  WAITING: '等待中',
  PLAYING: '对局中',
  SETTLED: '已结算',
  CLOSED: '已关闭',
};

const ROLE_TEXT: Record<string, string> = {
  OWNER: '房主',
  PLAYER: '玩家',
  SPECTATOR: '观战者',
};

const WS_STATE: Record<string, { text: string; tone: string }> = {
  connecting: { text: '连接中…', tone: 'pending' },
  connected: { text: '实时连接正常', tone: 'ok' },
  reconnecting: { text: '正在重连…', tone: 'pending' },
  closed: { text: '连接已断开', tone: 'bad' },
};

Component({
  properties: {
    room: { type: Object, value: null },
    wsStatus: { type: String, value: 'connecting' },
  },
  data: {
    codeText: '------',
    statusText: '—',
    roleText: '—',
    wsText: '连接中…',
    wsTone: 'pending',
  },
  observers: {
    'room, wsStatus': function (room: RoomView | null, wsStatus: string) {
      const ws = WS_STATE[wsStatus] ?? WS_STATE.connecting;
      this.setData({
        codeText: room ? room.code : '------',
        statusText: room ? STATUS_TEXT[room.status] ?? room.status : '—',
        roleText: room ? ROLE_TEXT[room.viewer.role] ?? '成员' : '—',
        wsText: ws.text,
        wsTone: ws.tone,
      });
    },
  },
  methods: {
    copyCode() {
      const room = this.data.room as RoomView | null;
      if (!room) return;
      wx.setClipboardData({ data: room.code });
    },
  },
});
