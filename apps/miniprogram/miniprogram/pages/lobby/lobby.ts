import { BRAND, roomEntryPath, type ShareMode } from '../../config/brand';
import { getEnvConfig } from '../../config/env';
import { apiErrorMessage } from '../../services/api';
import { loginDev, loginWithWechat, logout } from '../../services/auth';
import { getCurrentUser, getToken } from '../../services/session';
import type { PublicUser } from '../../types/protocol';
import { avatarChar } from '../../utils/format';

const ROOM_CODE_PATTERN = /^[1-9]\d{5}$/;

Page({
  data: {
    brand: BRAND,
    sessionUser: null as PublicUser | null,
    avatarText: '',
    devMode: false,
    devKey: '',
    roomCode: '',
    busy: false,
    loggingIn: false,
  },

  onLoad() {
    this.setData({ brand: BRAND, devMode: getEnvConfig().devLogin });
    this.refreshSession();
  },

  onShow() {
    this.refreshSession();
  },

  refreshSession() {
    const user = getToken() ? getCurrentUser() : null;
    this.setData({
      sessionUser: user,
      avatarText: user ? avatarChar(user.nickname) : '',
    });
  },

  onDevKeyInput(e: { detail: { value: string } }) {
    this.setData({ devKey: e.detail.value });
  },

  onCodeInput(e: { detail: { value: string } }) {
    const digits = String(e.detail.value || '').replace(/\D/g, '').slice(0, 6);
    this.setData({ roomCode: digits });
  },

  async onWechatLogin() {
    if (this.data.loggingIn) return;
    this.setData({ loggingIn: true });
    try {
      await loginWithWechat();
      this.refreshSession();
      wx.showToast({ title: '登录成功', icon: 'success' });
    } catch (error) {
      wx.showModal({
        title: '登录失败',
        content: apiErrorMessage(error),
        showCancel: false,
      });
    } finally {
      this.setData({ loggingIn: false });
    }
  },

  async onDevLogin() {
    if (this.data.loggingIn) return;
    const key = String(this.data.devKey || '').trim();
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(key)) {
      wx.showToast({ title: '请输入测试账号（字母/数字）', icon: 'none' });
      return;
    }
    this.setData({ loggingIn: true });
    try {
      const result = await loginDev(key);
      this.refreshSession();
      wx.showToast({ title: `已登录 ${result.user.nickname}`, icon: 'none' });
    } catch (error) {
      wx.showModal({
        title: '开发登录失败',
        content: apiErrorMessage(error),
        showCancel: false,
      });
    } finally {
      this.setData({ loggingIn: false });
    }
  },

  onSwitchAccount() {
    logout();
    this.refreshSession();
    wx.showToast({ title: '已退出，可切换测试账号', icon: 'none' });
  },

  async ensureLoggedIn(): Promise<boolean> {
    if (getToken()) return true;
    if (this.data.devMode) {
      wx.showToast({ title: '请先输入测试账号并登录', icon: 'none' });
      return false;
    }
    this.setData({ loggingIn: true });
    try {
      await loginWithWechat();
      this.refreshSession();
      return true;
    } catch (error) {
      wx.showModal({
        title: '需要登录',
        content: apiErrorMessage(error),
        showCancel: false,
      });
      return false;
    } finally {
      this.setData({ loggingIn: false });
    }
  },

  async onCreateRoom() {
    if (this.data.busy) return;
    this.setData({ busy: true });
    try {
      if (!(await this.ensureLoggedIn())) return;
      wx.navigateTo({ url: '/pages/create-room/create-room' });
    } finally {
      this.setData({ busy: false });
    }
  },

  async joinWithMode(mode: ShareMode) {
    if (this.data.busy) return;
    const code = String(this.data.roomCode || '');
    if (!ROOM_CODE_PATTERN.test(code)) {
      wx.showToast({ title: '请输入 6 位数字房间号', icon: 'none' });
      return;
    }
    this.setData({ busy: true });
    try {
      if (!(await this.ensureLoggedIn())) return;
      wx.navigateTo({ url: roomEntryPath(mode, code) });
    } finally {
      this.setData({ busy: false });
    }
  },

  onJoinPlay() {
    void this.joinWithMode('play');
  },

  onJoinSpectate() {
    void this.joinWithMode('spectate');
  },

  onPrivacy() {
    wx.navigateTo({ url: '/pages/privacy/privacy' });
  },
});
