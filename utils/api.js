// utils/api.js
// 云函数调用封装，统一错误处理

const debug = require('./debug');

/**
 * 调用 gobang 云函数
 * @param {string} action 动作名
 * @param {object} data 参数
 * @returns {Promise<object>} 云函数 result
 */
function call(action, data = {}) {
  // 调试模式下自动携带虚拟身份，服务端据此替代真实 OPENID
  const payload = Object.assign({ action }, data);
  const debugUid = debug.getDebugUid();
  if (debugUid) payload.debugUid = debugUid;
  return wx.cloud
    .callFunction({ name: 'gobang', data: payload })
    .then(res => res.result || { code: 500, msg: '无返回' })
    .catch(err => {
      console.error('[api] %s error:', action, err);
      return { code: 500, msg: '网络异常，请重试' };
    });
}

module.exports = {
  login: () => call('login'),
  createRoom: (userInfo, roomId) => call('createRoom', { userInfo, roomId }),
  joinRoom: (roomId, userInfo) => call('joinRoom', { roomId, userInfo }),
  getState: (roomId) => call('getState', { roomId }),
  move: (roomId, x, y, version) => call('move', { roomId, x, y, version }),
  resign: (roomId) => call('resign', { roomId }),
  undo: (roomId) => call('undo', { roomId }),
  undoRespond: (roomId, agree) => call('undo', { roomId, respond: !!agree }),
  leaveRoom: (roomId) => call('leaveRoom', { roomId }),
  rematch: (roomId) => call('rematch', { roomId })
};
