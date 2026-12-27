Component({
  properties: {
    spectators: { type: Array, value: [] },
    count: { type: Number, value: 0 },
    limit: { type: Number, value: 8 },
    allowed: { type: Boolean, value: true },
    isOwner: { type: Boolean, value: false },
    updating: { type: Boolean, value: false },
  },
  methods: {
    onSwitchChange(e: { detail: { value: boolean } }) {
      if (this.data.updating) return;
      this.triggerEvent('toggleallow', { value: e.detail.value });
    },
    onDecrease() {
      if (this.data.updating || this.data.limit <= 1) return;
      this.triggerEvent('changelimit', { delta: -1 });
    },
    onIncrease() {
      if (this.data.updating) return;
      this.triggerEvent('changelimit', { delta: 1 });
    },
  },
});
