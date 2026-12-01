// pages/index/index.js
const api = require('../../utils/api');
const debug = require('../../utils/debug');

Page({
  data: {
    roomIdInput: '',
    creating: false,
    joining: false,
    // 调试区
    debugEnabled: debug.ENABLED,
    debugRole: '',
    debugRoomId: debug.ROOM_ID,
    debugNick: '',
    debugEntering: false
  },

  onLoad(options) {
    this.refreshDebug();
    // 通过分享卡片进入：自动携带房间号，直接加入
    const roomId = (options.roomId || '').trim();
    if (roomId) {
      this.setData({ roomIdInput: roomId });
      this.onJoinRoom();
    }
  },

  onShow() {
    this.refreshDebug();
  },

  // 同步当前虚拟身份到界面
  refreshDebug() {
    if (!debug.ENABLED) return;
    this.setData({
      debugRole: debug.getRole(),
      debugNick: debug.getUser().nickName
    });
  },

  // 切换虚拟身份 A <-> B
  onToggleRole() {
    debug.toggleRole();
    this.refreshDebug();
    wx.showToast({ title: `当前：${debug.getUser().nickName}`, icon: 'none' });
  },

  // 一键进入固定调试房间：不存在则创建，存在则加入（两人到齐自动开局）
  async onEnterDebugRoom() {
    if (this.data.debugEntering) return;
    this.setData({ debugEntering: true });
    wx.showLoading({ title: '进入中...' });
    const roomId = debug.ROOM_ID;
    const user = debug.getUser();

    // 先尝试加入；房间不存在则用固定房间号创建
    let res = await api.joinRoom(roomId, user);
    console.log('[debug] joinRoom:', res);
    if (res.code === 404 || res.code === 410) {
      const created = await api.createRoom(user, roomId);
      console.log('[debug] createRoom:', created);
      // 并发下房间可能刚被另一身份创建（409 exists），此时回退再加入一次
      if (created.code === 409 && created.exists) {
        res = await api.joinRoom(roomId, user);
        console.log('[debug] rejoin:', res);
      } else {
        res = created;
      }
    }

    wx.hideLoading();
    this.setData({ debugEntering: false });
    if (res.code !== 0) {
      // 调试阶段用 Modal 完整展示错误码，便于定位（创建失败/集合缺失等）
      wx.showModal({
        title: '进入失败',
        content: `code=${res.code} ${res.msg || ''}`,
        showCancel: false
      });
      return;
    }
    wx.navigateTo({ url: `/pages/room/room?roomId=${roomId}` });
  },

  onInput(e) {
    this.setData({ roomIdInput: e.detail.value.replace(/\D/g, '') });
  },

  // 创建房间（防连点）
  async onCreateRoom() {
    if (this.data.creating) return;
    this.setData({ creating: true });
    wx.showLoading({ title: '创建中...' });
    const res = await api.createRoom(this._userInfo());
    wx.hideLoading();
    this.setData({ creating: false });
    if (res.code !== 0) {
      wx.showToast({ title: res.msg || '创建失败', icon: 'none' });
      return;
    }
    wx.navigateTo({ url: `/pages/room/room?roomId=${res.roomId}` });
  },

  // 房间号加入
  async onJoinRoom() {
    const roomId = String(this.data.roomIdInput || '').trim();
    if (!/^\d{4,8}$/.test(roomId)) {
      wx.showToast({ title: '请输入正确的房间号', icon: 'none' });
      return;
    }
    if (this.data.joining) return;
    this.setData({ joining: true });
    wx.showLoading({ title: '加入中...' });
    const res = await api.joinRoom(roomId, this._userInfo());
    wx.hideLoading();
    this.setData({ joining: false });
    if (res.code !== 0) {
      wx.showToast({ title: res.msg || '加入失败', icon: 'none' });
      return;
    }
    wx.navigateTo({ url: `/pages/room/room?roomId=${roomId}` });
  },

  // 本地缓存的昵称头像（仅用于展示，身份以 openid 为准）
  _userInfo() {
    return wx.getStorageSync('userInfo') || {};
  }
});
