import { BRAND, roomEntryPath, type ShareMode } from '../../config/brand';
import { ApiError, apiErrorMessage } from '../../services/api';
import { ensureAuthenticated } from '../../services/auth';
import {
  emptyRoomPageView,
  RoomRuntime,
  type RoomPageView,
} from '../../services/room-runtime';

const ROOM_CODE_PATTERN = /^[1-9]\d{5}$/;

const REVOKE_TEXT: Record<string, string> = {
  LEFT: '你已退出该房间',
  SPECTATOR_DISABLED: '房主已关闭观战',
  ROOM_CLOSED: '房间已解散',
};

let runtime: RoomRuntime | null = null;
let navigating = false;
let entryCode = '';

Page({
  data: {
    brand: BRAND,
    ...emptyRoomPageView(),
    loading: true,
    loadError: '',
    isOwner: false,
    sending: false,
    updatingSettings: false,
    clearToken: 0,
    shareCode: '',
    wsBanner: '',
  },

  onLoad(query: Record<string, string | undefined>) {
    navigating = false;
    entryCode = String(query.code || '').trim();
    const mode = query.mode === 'spectate' ? 'spectate' : 'play';
    wx.setNavigationBarTitle({ title: BRAND.appName });

    if (mode === 'spectate') {
      wx.redirectTo({ url: roomEntryPath('spectate', entryCode) });
      return;
    }
    if (!ROOM_CODE_PATTERN.test(entryCode)) {
      this.setData({ loading: false, loadError: '房间号不正确，请返回大厅重新输入。' });
      return;
    }

    runtime = new RoomRuntime({
      onChange: () => this.syncView(),
      onRevoked: (reason) => this.handleRevoked(reason),
      onClosed: () => this.handleClosed(),
      onError: (message) => {
        if (!navigating) wx.showToast({ title: message, icon: 'none' });
      },
    });
    void this.bootstrap();
  },

  onShow() {
    if (runtime && !navigating && this.data.room) {
      runtime.reconnect();
    }
  },

  onUnload() {
    runtime?.stop();
    runtime = null;
  },

  async bootstrap() {
    const ok = await ensureAuthenticated();
    if (!ok) {
      this.backToLobby('请先在大厅登录');
      return;
    }
    if (!runtime) return;

    try {
      const room = await runtime.enter(entryCode, 'play');
      this.setData({ loading: false, loadError: '', shareCode: room.code });
      this.syncView();

      try {
        await runtime.loadInitialMessages();
      } catch {
        if (!navigating) wx.showToast({ title: '消息加载失败，可稍后重试', icon: 'none' });
      }
      if (!runtime) return;
      runtime.connect();
    } catch (error) {
      this.setData({ loading: false, loadError: apiErrorMessage(error) });
      const code = error instanceof ApiError ? error.code : '';
      if (code === 'ALREADY_MEMBER') {
        wx.showModal({
          title: '当前身份无法加入玩家席位',
          content: '你正在该房间观战，请先退出观战后再以玩家身份加入。',
          confirmText: '去观战',
          cancelText: '返回大厅',
          success: (res) => {
            if (res.confirm) {
              wx.redirectTo({ url: roomEntryPath('spectate', entryCode) });
            } else {
              this.backToLobby();
            }
          },
        });
      } else if (code === 'ROOM_FULL' || code === 'ROOM_IN_PROGRESS') {
        wx.showModal({
          title: '暂时无法加入玩家席位',
          content: apiErrorMessage(error),
          confirmText: '尝试观战',
          cancelText: '返回大厅',
          success: (res) => {
            if (res.confirm) {
              wx.redirectTo({ url: roomEntryPath('spectate', entryCode) });
            } else {
              this.backToLobby();
            }
          },
        });
      } else {
        wx.showModal({
          title: '进入房间失败',
          content: apiErrorMessage(error),
          showCancel: false,
          success: () => this.backToLobby(),
        });
      }
    }
  },

  syncView() {
    if (!runtime || navigating) return;
    const view: RoomPageView = runtime.getView();
    const wsBanner =
      view.wsStatus === 'reconnecting'
        ? '实时连接已断开，正在重连…'
        : view.wsStatus === 'closed'
          ? '实时连接已断开'
          : view.wsStatus === 'connecting'
            ? '正在连接实时服务…'
            : '';
    this.setData({
      ...view,
      isOwner: view.viewerRole === 'OWNER',
      shareCode: view.room?.code ?? entryCode,
      wsBanner,
    });
  },

  handleRevoked(reason: string) {
    if (navigating) return;
    navigating = true;
    wx.showModal({
      title: '已离开房间',
      content: REVOKE_TEXT[reason] ?? '你已不在该房间',
      showCancel: false,
      success: () => {
        wx.reLaunch({ url: '/pages/lobby/lobby' });
      },
    });
  },

  handleClosed() {
    if (navigating) return;
    navigating = true;
    wx.showModal({
      title: '房间已解散',
      content: '房主已解散房间，感谢参与。',
      showCancel: false,
      success: () => {
        wx.reLaunch({ url: '/pages/lobby/lobby' });
      },
    });
  },

  backToLobby(toast?: string) {
    if (navigating) return;
    navigating = true;
    if (toast) wx.showToast({ title: toast, icon: 'none' });
    setTimeout(() => {
      wx.reLaunch({ url: '/pages/lobby/lobby' });
    }, toast ? 400 : 0);
  },

  onBackLobby() {
    this.backToLobby();
  },

  async onSend(e: { detail: { content: string } }) {
    if (!runtime || this.data.sending) return;
    this.setData({ sending: true });
    try {
      await runtime.sendText(e.detail.content);
      this.setData({ clearToken: this.data.clearToken + 1 });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'UNAUTHENTICATED') {
        this.backToLobby('登录已失效，请重新登录');
        return;
      }
      wx.showToast({ title: apiErrorMessage(error), icon: 'none' });
    } finally {
      this.setData({ sending: false });
    }
  },

  async onLoadMore() {
    if (!runtime) return;
    try {
      await runtime.loadOlderMessages();
    } catch (error) {
      wx.showToast({ title: apiErrorMessage(error), icon: 'none' });
    }
  },

  async onToggleAllow(e: { detail: { value: boolean } }) {
    if (!runtime || this.data.updatingSettings) return;
    this.setData({ updatingSettings: true });
    try {
      await runtime.updateSettings({ allowSpectators: Boolean(e.detail.value) });
    } catch (error) {
      wx.showToast({ title: apiErrorMessage(error), icon: 'none' });
    } finally {
      this.setData({ updatingSettings: false });
    }
  },

  async onChangeLimit(e: { detail: { delta: number } }) {
    if (!runtime || this.data.updatingSettings) return;
    const current = runtime.getView().room?.spectatorLimit ?? 8;
    const next = current + Number(e.detail.delta);
    if (next < 1 || next > 32) return;
    this.setData({ updatingSettings: true });
    try {
      await runtime.updateSettings({ spectatorLimit: next });
    } catch (error) {
      wx.showToast({ title: apiErrorMessage(error), icon: 'none' });
    } finally {
      this.setData({ updatingSettings: false });
    }
  },

  onLeave() {
    if (!runtime || navigating) return;
    wx.showModal({
      title: '退出房间',
      content: '确定要退出房间吗？退出后需要重新输入房间号或通过分享卡片加入。',
      confirmText: '退出',
      success: async (res) => {
        if (!res.confirm || !runtime) return;
        navigating = true;
        try {
          await runtime.leave();
          wx.reLaunch({ url: '/pages/lobby/lobby' });
        } catch (error) {
          navigating = false;
          const revokedReason = runtime?.getView().revokedReason ?? '';
          if (revokedReason) {
            this.handleRevoked(revokedReason);
          } else {
            wx.showToast({ title: apiErrorMessage(error), icon: 'none' });
          }
        }
      },
    });
  },

  onCloseRoom() {
    if (!runtime || navigating) return;
    wx.showModal({
      title: '解散房间',
      content: '解散后所有成员和观战者都会离开，房间号将被释放。确定解散吗？',
      confirmText: '解散',
      confirmColor: '#a33a2a',
      success: async (res) => {
        if (!res.confirm || !runtime) return;
        navigating = true;
        try {
          await runtime.closeRoom();
          wx.reLaunch({ url: '/pages/lobby/lobby' });
        } catch (error) {
          navigating = false;
          if (runtime?.getView().closed) {
            this.handleClosed();
          } else {
            wx.showToast({ title: apiErrorMessage(error), icon: 'none' });
          }
        }
      },
    });
  },

  onShareAppMessage(res: { from?: string; target?: { dataset?: { mode?: string } } }) {
    const mode: ShareMode = res.target?.dataset?.mode === 'spectate' ? 'spectate' : 'play';
    const code = this.data.shareCode || entryCode;
    return {
      title: BRAND.shareTitle,
      path: roomEntryPath(mode, code),
    };
  },
});
