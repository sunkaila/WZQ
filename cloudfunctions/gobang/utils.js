// cloudfunctions/gobang/utils.js
const { BOARD_SIZE, COLOR, ROOM_ID_LENGTH } = require('./const');

/**
 * 生成一个随机房间号（数字字符串，避免易混淆字符）。
 */
function genRoomId() {
  let s = '';
  for (let i = 0; i < ROOM_ID_LENGTH; i++) {
    s += Math.floor(Math.random() * 10);
  }
  return s;
}

/**
 * 创建一个空棋盘，使用一维数组存储（长度 225），便于数据库存取。
 */
function createEmptyBoard() {
  return new Array(BOARD_SIZE * BOARD_SIZE).fill(COLOR.EMPTY);
}

function idx(x, y) {
  return y * BOARD_SIZE + x;
}

function getCell(board, x, y) {
  if (x < 0 || x >= BOARD_SIZE || y < 0 || y >= BOARD_SIZE) return -1;
  return board[idx(x, y)];
}

/**
 * 判断在 (x, y) 落下 color 后是否形成五连。
 */
function checkWin(board, x, y, color) {
  const dirs = [
    [1, 0],  // 横
    [0, 1],  // 竖
    [1, 1],  // 右斜
    [1, -1]  // 左斜
  ];
  for (const [dx, dy] of dirs) {
    let count = 1;
    // 正方向
    for (let step = 1; step < 5; step++) {
      if (getCell(board, x + dx * step, y + dy * step) === color) count++;
      else break;
    }
    // 反方向
    for (let step = 1; step < 5; step++) {
      if (getCell(board, x - dx * step, y - dy * step) === color) count++;
      else break;
    }
    if (count >= 5) return true;
  }
  return false;
}

/**
 * 统一返回结构
 */
function ok(data) {
  return Object.assign({ code: 0 }, data || {});
}
function fail(code, msg, data) {
  return Object.assign({ code, msg: msg || '操作失败' }, data || {});
}

module.exports = {
  genRoomId,
  createEmptyBoard,
  idx,
  getCell,
  checkWin,
  ok,
  fail
};
