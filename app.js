// app.js
const debug = require('./utils/debug');

App({
  globalData: {
    env: 'cloud1-d8gt7vtpc2c9ce2a5', // 云开发环境ID，请替换为你自己的环境ID；留空则使用默认环境
    openid: '',    // 当前用户 openid（由云函数返回）
    userInfo: null // 当前用户昵称/头像
  },

  onLaunch() {
    if (!wx.cloud) {
      console.error('请使用 2.2.3 或以上的基础库以使用云能力');
      return;
    }
    wx.cloud.init({
      env: this.globalData.env || undefined,
      traceUser: true
    });
    // 提前获取 openid，避免进入对局页时身份未就绪导致无法判定黑白/回合
    this.ensureOpenid().catch(() => {});
  },

  /**
   * 获取当前用户 openid（带缓存），用于身份识别。
   * 真实身份以云函数返回的 openid 为准。
   */
  async ensureOpenid() {
    // 调试模式：身份以当前虚拟身份为准，与云函数的 debugUid 替换保持一致
    const debugUid = debug.getDebugUid();
    if (debugUid) {
      this.globalData.openid = debugUid;
      return debugUid;
    }
    if (this.globalData.openid) return this.globalData.openid;
    const cached = wx.getStorageSync('openid');
    if (cached) {
      this.globalData.openid = cached;
      return cached;
    }
    const res = await wx.cloud.callFunction({ name: 'gobang', data: { action: 'login' } });
    const openid = res.result && res.result.openid;
    if (openid) {
      this.globalData.openid = openid;
      wx.setStorageSync('openid', openid);
    }
    return openid;
  }
});
