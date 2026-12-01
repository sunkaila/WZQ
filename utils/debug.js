// utils/debug.js
// 本地调试辅助：固定两个虚拟身份 A / B，用于一个人在开发者工具里自测对战。
// 原理：开启后客户端把虚拟 openid 通过 debugUid 传给云函数，
// 云函数在身份判定时用它替代真实 OPENID（见 cloudfunctions/gobang/index.js）。
// ⚠️ 仅用于开发调试，正式发布前请将 ENABLED 置为 false。

const ENABLED = false;              // 调试总开关
const ROOM_ID = '888888';          // 固定调试房间号
const STORAGE_KEY = 'debug_role';  // 当前虚拟身份缓存键，值为 'A' | 'B'

// 两个虚拟玩家：uid 即虚拟 openid（服务端据此判定黑白/回合）
const USERS = {
  A: { uid: 'debug_user_A', nickName: '调试-甲', avatarUrl: '' },
  B: { uid: 'debug_user_B', nickName: '调试-乙', avatarUrl: '' }
};

// 当前选中的虚拟身份（默认 A）
function getRole() {
  if (!ENABLED) return '';
  return wx.getStorageSync(STORAGE_KEY) || 'A';
}

function setRole(role) {
  if (role !== 'A' && role !== 'B') return;
  wx.setStorageSync(STORAGE_KEY, role);
}

// 切换到另一个身份并返回新身份
function toggleRole() {
  const next = getRole() === 'A' ? 'B' : 'A';
  setRole(next);
  return next;
}

// 当前虚拟用户对象（含 uid / nickName / avatarUrl）
function getUser() {
  return USERS[getRole()] || USERS.A;
}

// 当前虚拟 openid（供云函数身份替换使用）；未开启返回空
function getDebugUid() {
  if (!ENABLED) return '';
  return getUser().uid;
}

module.exports = {
  ENABLED,
  ROOM_ID,
  USERS,
  getRole,
  setRole,
  toggleRole,
  getUser,
  getDebugUid
};
