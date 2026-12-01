// cloudfunctions/gobang/const.js
// 全局常量与可配置参数（服务端唯一可信来源）

const BOARD_SIZE = 15; // 15x15 棋盘

// 房间状态
const ROOM_STATUS = {
  WAITING: 'waiting',
  PLAYING: 'playing',
  FINISHED: 'finished',
  EXPIRED: 'expired'
};

// 对局状态
const GAME_STATUS = {
  WAITING: 'waiting',
  PLAYING: 'playing',
  FINISHED: 'finished',
  DRAW: 'draw'
};

// 棋色
const COLOR = {
  EMPTY: 0,
  BLACK: 1,
  WHITE: 2
};

// 结束原因
const FINISH_REASON = {
  FIVE: 'five',
  RESIGN: 'resign',
  DRAW: 'draw'
};

// 生命周期（毫秒），可按需调整
const WAITING_TTL = 30 * 60 * 1000;        // 等待房间 30 分钟
const PLAYING_TTL = 24 * 60 * 60 * 1000;   // 进行中房间 24 小时
const ROOM_ID_LENGTH = 6;                  // 房间号长度

module.exports = {
  BOARD_SIZE,
  ROOM_STATUS,
  GAME_STATUS,
  COLOR,
  FINISH_REASON,
  WAITING_TTL,
  PLAYING_TTL,
  ROOM_ID_LENGTH
};
