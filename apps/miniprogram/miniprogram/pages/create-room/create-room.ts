import { BRAND, roomEntryPath } from '../../config/brand';
import { apiErrorMessage, apiPost } from '../../services/api';
import { ensureAuthenticated } from '../../services/auth';
import type { RoomView } from '../../types/protocol';

const MAX_SPECTATOR_LIMIT = 32;
const MIN_SPECTATOR_LIMIT = 1;

Page({
  data: {
    brand: BRAND,
    seatOptions: [2, 3, 4],
    maxPlayers: 4,
    allowSpectators: true,
    spectatorLimit: 8,
    submitting: false,
  },

  async onLoad() {
    const ok = await ensureAuthenticated();
    if (!ok) {
      wx.showToast({ title: '请先在大厅登录', icon: 'none' });
      setTimeout(() => {
        wx.reLaunch({ url: '/pages/lobby/lobby' });
      }, 300);
    }
  },

  onSelectSeats(e: { currentTarget: { dataset: { seats: number | string } } }) {
    const seats = Number(e.currentTarget.dataset.seats);
    if (seats >= 2 && seats <= 4) {
      this.setData({ maxPlayers: seats });
    }
  },

  onAllowChange(e: { detail: { value: boolean } }) {
    this.setData({ allowSpectators: Boolean(e.detail.value) });
  },

  onLimitMinus() {
    if (this.data.spectatorLimit > MIN_SPECTATOR_LIMIT) {
      this.setData({ spectatorLimit: this.data.spectatorLimit - 1 });
    }
  },

  onLimitPlus() {
    if (this.data.spectatorLimit < MAX_SPECTATOR_LIMIT) {
      this.setData({ spectatorLimit: this.data.spectatorLimit + 1 });
    }
  },

  onBack() {
    wx.reLaunch({ url: '/pages/lobby/lobby' });
  },

  async onSubmit() {
    if (this.data.submitting) return;
    this.setData({ submitting: true });
    try {
      const result = await apiPost<{ room: RoomView }>('/api/v1/rooms', {
        maxPlayers: this.data.maxPlayers,
        allowSpectators: this.data.allowSpectators,
        spectatorLimit: this.data.spectatorLimit,
      });
      wx.redirectTo({ url: roomEntryPath('play', result.room.code) });
    } catch (error) {
      wx.showModal({
        title: '创建房间失败',
        content: apiErrorMessage(error),
        showCancel: false,
      });
    } finally {
      this.setData({ submitting: false });
    }
  },
});
