// pages/room/room.js
const api = require('../../utils/api');

const POLL_INTERVAL = 1500; // 等待房间轮询间隔（更快感知好友加入）

Page({
  data: {
    roomId: '',
    statusText: '等待好友加入...',
    seats: [],
    defaultAvatar: 'https://mmbiz.qpic.cn/mmbiz/icTdbqWNOwNRna42FI242Lcia07jQodd2FJGIYQfG0LAJGFxM4FbnQP6yfMxBgJ0F3YRqJCJ1aPAK2dQagdusBZg/0'
  },

  onLoad(options) {
    const roomId = (options.roomId || '').trim();
    if (!roomId) {
      wx.showToast({ title: '房间号缺失', icon: 'none' });
      setTimeout(() => wx.reLaunch({ url: '/pages/index/index' }), 800);
      return;
    }
    this.setData({ roomId });
    this._polling = true;
    this._pollTimer = null;
    this.refresh();
    this.startPolling();
  },

  onUnload() {
    this.stopPolling();
  },

  onShow() {
    // 从后台切回时立即刷新并恢复轮询（修复：之前 onHide 停掉后不再重启，导致好友加入无反应）
    if (this.data.roomId && this._polling !== false) {
      this.refresh();
      this.startPolling();
    }
  },

  onHide() {
    this.stopPolling();
  },

  startPolling() {
    this.stopPolling();
    this._pollTimer = setInterval(() => {
      if (this._polling) this.refresh();
    }, POLL_INTERVAL);
  },

  stopPolling() {
    if (this._pollTimer) {
      clearInterval(this._pollTimer);
      this._pollTimer = null;
    }
  },

  // 拉取房间状态；一旦开局跳转对局页
  async refresh() {
    if (this._refreshing) return;
    this._refreshing = true;
    const res = await api.getState(this.data.roomId);
    this._refreshing = false;

    if (res.code !== 0) {
      wx.showToast({ title: res.msg || '房间已失效', icon: 'none' });
      this.stopPolling();
      setTimeout(() => wx.reLaunch({ url: '/pages/index/index' }), 1000);
      return;
    }

    const room = res.room;
    const players = room.players || {};
    // finished 房间（上一局结束后重进）：playerIds 仍保留双方，
    // 只有真正回到房间（online=true，joinRoom/getState 会标记）的玩家才显示在座位上，
    // 双方都回来后服务端会自动开新局并跳转对局页
    const seatIds = room.roomStatus === 'finished'
      ? room.playerIds.filter(id => (players[id] || {}).online)
      : room.playerIds;
    const seats = seatIds.map(id => players[id] || {});
    this.setData({
      seats,
      statusText: seats.length >= 2 ? '双方已就绪，正在开始对局...' : '等待好友加入...'
    });

    // 已开局 -> 停止轮询并进入对局页
    if (room.roomStatus === 'playing' && room.gameId) {
      this.stopPolling();
      this._polling = false;
      wx.redirectTo({ url: `/pages/game/game?roomId=${this.data.roomId}` });
    }
  },

  onCopy() {
    wx.setClipboardData({ data: this.data.roomId });
  },

  // 退出房间：等待中房主退出会关闭房间
  async onLeave() {
    const res = await api.leaveRoom(this.data.roomId);
    this.stopPolling();
    this._polling = false;
    if (res.code === 0 && res.closed) {
      wx.showToast({ title: '房间已关闭', icon: 'none' });
    }
    wx.reLaunch({ url: '/pages/index/index' });
  },

  // 转发给好友：卡片带房间号参数，好友点击直接进入房间
  onShareAppMessage() {
    return {
      title: `来和我下五子棋！房间号 ${this.data.roomId}`,
      path: `/pages/index/index?roomId=${this.data.roomId}`
    };
  }
});
