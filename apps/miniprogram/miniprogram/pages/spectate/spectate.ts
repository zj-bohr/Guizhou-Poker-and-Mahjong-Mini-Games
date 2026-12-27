import { BRAND, roomEntryPath } from '../../config/brand';
import { ApiError, apiErrorMessage } from '../../services/api';
import { ensureAuthenticated } from '../../services/auth';
import {
  emptyRoomPageView,
  RoomRuntime,
  type RoomPageView,
} from '../../services/room-runtime';

const ROOM_CODE_PATTERN = /^[1-9]\d{5}$/;

const REVOKE_TEXT: Record<string, string> = {
  LEFT: '你已退出观战',
  SPECTATOR_DISABLED: '房主已关闭观战，你已退出观战',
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
    readonlyHint: '观战模式：仅可查看公开消息，不能发言或参与操作',
    wsBanner: '',
  },

  onLoad(query: Record<string, string | undefined>) {
    navigating = false;
    entryCode = String(query.code || '').trim();
    wx.setNavigationBarTitle({ title: BRAND.appName });

    if (query.mode === 'play') {
      wx.redirectTo({ url: roomEntryPath('play', entryCode) });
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
      await runtime.enter(entryCode, 'spectate');
      this.setData({ loading: false, loadError: '' });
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
          title: '你已在该房间',
          content: '你已以玩家身份加入该房间，正在前往房间页。',
          showCancel: false,
          success: () => {
            wx.redirectTo({ url: roomEntryPath('play', entryCode) });
          },
        });
      } else if (code === 'SPECTATING_DISABLED' || code === 'SPECTATOR_FULL') {
        wx.showModal({
          title: '暂时无法观战',
          content: apiErrorMessage(error),
          confirmText: '以玩家身份加入',
          cancelText: '返回大厅',
          success: (res) => {
            if (res.confirm) {
              wx.redirectTo({ url: roomEntryPath('play', entryCode) });
            } else {
              this.backToLobby();
            }
          },
        });
      } else {
        wx.showModal({
          title: '无法观战',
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
    this.setData({ ...view, wsBanner });
  },

  handleRevoked(reason: string) {
    if (navigating) return;
    navigating = true;
    wx.showModal({
      title: '观战已结束',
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
      content: '房主已解散房间，观战结束。',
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

  async onLoadMore() {
    if (!runtime) return;
    try {
      await runtime.loadOlderMessages();
    } catch (error) {
      wx.showToast({ title: apiErrorMessage(error), icon: 'none' });
    }
  },

  onLeaveSpectate() {
    if (!runtime || navigating) return;
    wx.showModal({
      title: '退出观战',
      content: '确定要退出观战吗？退出后将不再看到房间内的公开信息。',
      confirmText: '退出观战',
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
});
