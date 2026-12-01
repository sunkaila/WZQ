// cloudfunctions/gobang/index.js
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database();
const _ = db.command;
const $ = db.command.aggregate;

const {
  BOARD_SIZE,
  ROOM_STATUS,
  GAME_STATUS,
  COLOR,
  FINISH_REASON,
  WAITING_TTL,
  PLAYING_TTL
} = require('./const');

const {
  genRoomId,
  createEmptyBoard,
  idx,
  checkWin,
  ok,
  fail
} = require('./utils');

const Rooms = db.collection('rooms');
const Games = db.collection('games');

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------
exports.main = async (event, context) => {
  const wxCtx = cloud.getWXContext();
  // 本地调试：若客户端传入 debugUid，则用它替代真实 OPENID 做身份判定，
  // 使同一开发者工具内可用两个虚拟身份（A/B）互相对战。正式环境不会传 debugUid。
  const OPENID = (event.debugUid && String(event.debugUid)) || wxCtx.OPENID;
  if (!OPENID) return fail(401, '身份无效');

  const action = event.action;
  try {
    switch (action) {
      case 'login':
        return ok({ openid: OPENID });
      case 'initDb':
        return await initDb();
      case 'createRoom':
        return await createRoom(OPENID, event);
      case 'joinRoom':
        return await joinRoom(OPENID, event);
      case 'getState':
        return await getState(OPENID, event);
      case 'move':
        return await move(OPENID, event);
      case 'resign':
        return await resign(OPENID, event);
      case 'undo':
        return await undo(OPENID, event);
      case 'leaveRoom':
        return await leaveRoom(OPENID, event);
      case 'rematch':
        return await rematch(OPENID, event);
      default:
        return fail(400, '未知操作: ' + action);
    }
  } catch (e) {
    console.error('[gobang] action=%s error:', action, e);
    return fail(500, '服务端异常: ' + (e && e.message));
  }
};

// ---------------------------------------------------------------------------
// 初始化数据库：创建集合并设置权限（部署后调用一次即可）
// ---------------------------------------------------------------------------
async function initDb() {
  const results = [];

  // 需要的集合：rooms 房间、games 对局
  const collections = [
    {
      name: 'rooms',
      // 仅管理端可读写：所有读写都通过云函数完成，客户端无直接权限
      acl: { read: false, write: false }
    },
    {
      name: 'games',
      acl: { read: false, write: false }
    }
  ];

  for (const c of collections) {
    try {
      await db.createCollection(c.name);
      results.push({ collection: c.name, created: true });
    } catch (e) {
      // -501001 / "exists" 表示集合已存在，视为成功
      const msg = (e && e.message) || '';
      const exists = /exist|-501001|already/i.test(msg) || (e && e.errCode === -501001);
      results.push({ collection: c.name, created: false, exists, msg });
    }
  }

  // 为高频查询建索引（失败不阻塞，控制台手动补也行）
  const indexResults = [];
  const indexDefs = [
    { collection: 'rooms', name: 'roomId_1', keys: { roomId: 1 }, unique: true },
    { collection: 'games', name: 'roomId_1', keys: { roomId: 1 } },
    { collection: 'games', name: 'gameStatus_1', keys: { gameStatus: 1 } }
  ];
  for (const def of indexDefs) {
    try {
      // wx-server-sdk 2.x 无直接建索引 API，此处仅记录建议
      indexResults.push({ ...def, done: false, note: '请在云开发控制台手动创建索引' });
    } catch (e) {
      indexResults.push({ ...def, done: false, msg: e && e.message });
    }
  }

  return ok({
    message: '数据库初始化完成。集合已就绪；索引请到控制台手动创建。',
    collections: results,
    indexes: indexResults
  });
}

// ---------------------------------------------------------------------------
// 工具：拉取并规范化房间，顺带处理过期
// ---------------------------------------------------------------------------
async function fetchRoom(roomId) {
  const res = await Rooms.where({ roomId }).limit(1).get();
  if (!res.data.length) return null;
  return res.data[0];
}

function isExpired(room) {
  if (!room) return true;
  if (room.roomStatus === ROOM_STATUS.EXPIRED) return true;
  if (room.expiresAt && Date.now() > room.expiresAt) return true;
  return false;
}

// 创建一局新对局数据（随机黑白）
function buildNewGame(roomId, playerIds) {
  const black = Math.random() < 0.5 ? playerIds[0] : playerIds[1];
  const white = playerIds[0] === black ? playerIds[1] : playerIds[0];
  return {
    roomId,
    blackPlayerId: black,
    whitePlayerId: white,
    board: createEmptyBoard(),
    currentTurn: COLOR.BLACK,
    gameStatus: GAME_STATUS.PLAYING,
    winnerId: null,
    finishReason: null,
    moveCount: 0,
    lastMove: null,
    history: [],   // 落子历史（用于悔棋回溯），元素 {x,y,color}
    undoReq: null, // 待处理的悔棋请求 {requesterId,status,createdAt}
    version: 1,
    createdAt: Date.now(),
    updatedAt: Date.now()
  };
}

// ---------------------------------------------------------------------------
// 创建房间
// ---------------------------------------------------------------------------
async function createRoom(openid, event) {
  const userInfo = event.userInfo || {};
  const now = Date.now();

  // 生成唯一房间号。调试模式可通过 event.roomId 指定固定房间号（如 888888）。
  let roomId = '';
  const fixedId = String(event.roomId || '').trim();
  if (/^\d{4,8}$/.test(fixedId)) {
    const exist = await Rooms.where({
      roomId: fixedId,
      roomStatus: _.neq(ROOM_STATUS.EXPIRED)
    }).count();
    if (exist.total === 0) roomId = fixedId;
    // 若固定房间号已存在且未过期，则直接返回，让调用方走加入流程
    else return fail(409, '房间已存在', { roomId: fixedId, exists: true });
  } else {
    for (let i = 0; i < 5; i++) {
      const candidate = genRoomId();
      const exist = await Rooms.where({
        roomId: candidate,
        roomStatus: _.neq(ROOM_STATUS.EXPIRED)
      }).count();
      if (exist.total === 0) { roomId = candidate; break; }
    }
  }
  if (!roomId) return fail(500, '房间号生成失败，请重试');

  const room = {
    roomId,
    ownerId: openid,
    playerIds: [openid],
    players: { [openid]: { nickname: userInfo.nickName || '玩家', avatarUrl: userInfo.avatarUrl || '', online: true, lastActiveAt: now } },
    roomStatus: ROOM_STATUS.WAITING,
    gameId: null,
    createdAt: now,
    lastActiveAt: now,
    expiresAt: now + WAITING_TTL
  };
  const addRes = await Rooms.add({ data: room });
  return ok({ roomId, _id: addRes._id, room });
}

// ---------------------------------------------------------------------------
// 加入房间
// ---------------------------------------------------------------------------
async function joinRoom(openid, event) {
  const roomId = String(event.roomId || '').trim();
  if (!/^\d{4,8}$/.test(roomId)) return fail(400, '房间号格式不正确');

  const userInfo = event.userInfo || {};
  const now = Date.now();

  const room = await fetchRoom(roomId);
  if (!room) return fail(404, '房间不存在或已失效');
  if (isExpired(room)) {
    await Rooms.doc(room._id).update({ data: { roomStatus: ROOM_STATUS.EXPIRED } });
    return fail(410, '房间已过期，请重新创建');
  }

  // 已是房间成员：恢复在线状态（重连/多端）
  if (room.playerIds.indexOf(openid) >= 0) {
    await Rooms.doc(room._id).update({
      data: {
        [`players.${openid}.online`]: true,
        [`players.${openid}.lastActiveAt`]: now,
        lastActiveAt: now
      }
    });

    // 对局结束后双方退出又重新进入房间：不重开新局的话房间会一直停在
    // finished 态，等待页永远不会跳对局页。这里在两人都回到房间时自动开新局。
    if (room.roomStatus === ROOM_STATUS.FINISHED) {
      const latest = await fetchRoom(roomId);
      const bothBack = latest.playerIds.length === 2 &&
        latest.playerIds.every(id => (latest.players[id] || {}).online);
      if (bothBack) await startGame(latest);
    }
    return ok({ roomId, rejoin: true });
  }

  // 房间已满
  if (room.playerIds.length >= 2) return fail(409, '房间已满，无法加入');

  // 原子加入第二个席位（防止并发双加入）
  const playerData = { nickname: userInfo.nickName || '玩家', avatarUrl: userInfo.avatarUrl || '', online: true, lastActiveAt: now };
  const upd = await Rooms.where({
    roomId,
    playerIds: _.size(1),
    roomStatus: ROOM_STATUS.WAITING
  }).update({
    data: {
      playerIds: _.push([openid]),
      [`players.${openid}`]: playerData,
      lastActiveAt: now
    }
  });
  if (upd.stats.updated === 0) {
    // 并发导致满员或状态变化，重新读取判断
    const latest = await fetchRoom(roomId);
    if (latest && latest.playerIds.indexOf(openid) >= 0) return ok({ roomId, rejoin: true });
    return fail(409, '房间已满，无法加入');
  }

  // 两人到齐 -> 创建对局并切换房间状态
  const latest = await fetchRoom(roomId);
  if (latest.playerIds.length === 2 && !latest.gameId) {
    await startGame(latest);
  }
  return ok({ roomId, joined: true });
}

// 开始一局并将 gameId 写回房间
async function startGame(room) {
  const game = buildNewGame(room.roomId, room.playerIds);
  const addRes = await Games.add({ data: game });
  await Rooms.doc(room._id).update({
    data: {
      gameId: addRes._id,
      roomStatus: ROOM_STATUS.PLAYING,
      rematch: null,
      lastActiveAt: Date.now(),
      expiresAt: Date.now() + PLAYING_TTL
    }
  });
  return addRes._id;
}

// ---------------------------------------------------------------------------
// 获取完整状态（断线重连 / 全量校准）
// ---------------------------------------------------------------------------
async function getState(openid, event) {
  const roomId = String(event.roomId || '').trim();
  const room = await fetchRoom(roomId);
  if (!room) return fail(404, '房间不存在或已失效');
  if (room.playerIds.indexOf(openid) < 0) return fail(403, '你不在该房间中');

  // 标记在线
  await Rooms.doc(room._id).update({
    data: {
      [`players.${openid}.online`]: true,
      [`players.${openid}.lastActiveAt`]: Date.now(),
      lastActiveAt: Date.now()
    }
  });

  let game = null;
  if (room.gameId) {
    const g = await Games.doc(room.gameId).get().catch(() => null);
    game = g && g.data;
  }
  const latestRoom = await fetchRoom(roomId);
  return ok({ room: latestRoom, game });
}

// ---------------------------------------------------------------------------
// 落子（核心校验 + 原子条件更新）
// ---------------------------------------------------------------------------
async function move(openid, event) {
  const roomId = String(event.roomId || '').trim();
  const x = Number(event.x);
  const y = Number(event.y);
  const clientVersion = Number(event.version);

  // 坐标范围
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x >= BOARD_SIZE || y < 0 || y >= BOARD_SIZE) {
    return fail(400, '坐标非法');
  }

  const room = await fetchRoom(roomId);
  if (!room) return fail(404, '房间不存在');
  if (!room.gameId) return fail(400, '对局尚未开始');
  if (room.playerIds.indexOf(openid) < 0) return fail(403, '你不在该房间中');

  const gRes = await Games.doc(room.gameId).get();
  const game = gRes.data;
  if (game.gameStatus !== GAME_STATUS.PLAYING) return fail(400, '对局已结束', { game });

  // 版本号校验
  if (clientVersion && clientVersion !== game.version) {
    return fail(409, '棋局已更新，请以最新状态为准', { game });
  }

  // 身份与回合校验
  const myColor = game.blackPlayerId === openid ? COLOR.BLACK
    : (game.whitePlayerId === openid ? COLOR.WHITE : 0);
  if (!myColor) return fail(403, '你不是对局玩家');
  if (game.currentTurn !== myColor) return fail(403, '还没轮到你落子', { game });

  // 位置为空校验
  const cellIndex = idx(x, y);
  if (game.board[cellIndex] !== COLOR.EMPTY) return fail(409, '该位置已有棋子', { game });

  // 构造新棋盘
  const newBoard = game.board.slice();
  newBoard[cellIndex] = myColor;
  const newMoveCount = game.moveCount + 1;
  const lastMove = { x, y, color: myColor };

  // 胜负 / 平局判断
  let gameStatus = GAME_STATUS.PLAYING;
  let winnerId = null;
  let finishReason = null;
  let nextTurn = myColor === COLOR.BLACK ? COLOR.WHITE : COLOR.BLACK;

  if (checkWin(newBoard, x, y, myColor)) {
    gameStatus = GAME_STATUS.FINISHED;
    winnerId = openid;
    finishReason = FINISH_REASON.FIVE;
  } else if (newMoveCount >= BOARD_SIZE * BOARD_SIZE) {
    gameStatus = GAME_STATUS.DRAW;
    finishReason = FINISH_REASON.DRAW;
  }

  // 原子条件更新：事务内二次校验版本号，杜绝并发连续两手。
  // 注意：云函数端 collection.where().update() 批量更新受限（collection.update:fail -502xxx），
  // 这里改用事务 + doc().update() 单文档更新，既合法又保证并发安全。
  try {
    await db.runTransaction(async transaction => {
      const cur = await transaction.collection('games').doc(room.gameId).get();
      const g = cur.data;
      // 事务内再次确认版本与状态，防止并发两手
      if (!g || g.gameStatus !== GAME_STATUS.PLAYING || g.version !== game.version) {
        throw { __conflict: true, game: g };
      }
      await transaction.collection('games').doc(room.gameId).update({
        data: {
          board: newBoard,
          moveCount: newMoveCount,
          // 用 _.set 整体替换：当原 lastMove 为 null 时，直接传对象会被当作逐字段合并，
          // 从而报错 "Cannot create field 'color' in element {lastMove: null}"。
          lastMove: _.set(lastMove),
          // 追加到落子历史，供悔棋回溯（事务内不能用 _.push，直接整体写回）
          history: _.set([...((g.history) || []), lastMove]),
          // 有人落子，之前的悔棋请求作废
          undoReq: _.set(null),
          currentTurn: gameStatus === GAME_STATUS.PLAYING ? nextTurn : game.currentTurn,
          gameStatus,
          winnerId,
          finishReason,
          // 事务内不能用 _.inc()（更新操作符在事务 update 中不支持），
          // 直接用读到的版本号 +1，并发由上面的 g.version 校验保证
          version: g.version + 1,
          updatedAt: Date.now()
        }
      });
    });
  } catch (e) {
    if (e && e.__conflict) {
      const latest = await Games.doc(room.gameId).get();
      return fail(409, '落子冲突，请重试', { game: latest.data });
    }
    throw e;
  }

  if (gameStatus !== GAME_STATUS.PLAYING) {
    await Rooms.doc(room._id).update({
      data: { roomStatus: ROOM_STATUS.FINISHED, lastActiveAt: Date.now(), rematch: null }
    });
  } else {
    await Rooms.doc(room._id).update({ data: { lastActiveAt: Date.now() } });
  }

  const latest = await Games.doc(room.gameId).get();
  return ok({ game: latest.data });
}

// ---------------------------------------------------------------------------
// 认输
// ---------------------------------------------------------------------------
async function resign(openid, event) {
  const roomId = String(event.roomId || '').trim();
  const room = await fetchRoom(roomId);
  if (!room || !room.gameId) return fail(404, '对局不存在');
  if (room.playerIds.indexOf(openid) < 0) return fail(403, '你不在该房间中');

  const gRes = await Games.doc(room.gameId).get();
  const game = gRes.data;
  if (game.gameStatus !== GAME_STATUS.PLAYING) return ok({ game });

  const winnerId = room.playerIds.find(id => id !== openid) || null;
  // 用事务 + doc().update()，避免 collection.where().update() 批量更新受限
  try {
    await db.runTransaction(async transaction => {
      const cur = await transaction.collection('games').doc(room.gameId).get();
      const g = cur.data;
      if (!g || g.gameStatus !== GAME_STATUS.PLAYING) {
        throw { __done: true };
      }
      await transaction.collection('games').doc(room.gameId).update({
        data: {
          gameStatus: GAME_STATUS.FINISHED,
          winnerId,
          finishReason: FINISH_REASON.RESIGN,
          // 事务内不能用 _.inc()，用读到的版本号 +1
          version: g.version + 1,
          updatedAt: Date.now()
        }
      });
    });
  } catch (e) {
    if (!(e && e.__done)) throw e;
    // 已结束，直接返回最新状态
  }
  await Rooms.doc(room._id).update({
    data: { roomStatus: ROOM_STATUS.FINISHED, lastActiveAt: Date.now(), rematch: null }
  });
  const latest = await Games.doc(room.gameId).get();
  return ok({ game: latest.data });
}

// ---------------------------------------------------------------------------
// 悔棋（需对方同意，双方各退一步 = 撤销最近两手）
// 两段式：
//   action 省略/'request' -> 发起方请求悔棋，写入 game.undoReq，等待对方应答
//   action 'respond'     -> 对方同意/拒绝；同意则撤销最近两手，棋权回到发起方
// 规则：对局进行中、且至少有两手棋（发起方自己也落过一手）才可悔。
// ---------------------------------------------------------------------------
async function undo(openid, event) {
  const roomId = String(event.roomId || '').trim();
  const room = await fetchRoom(roomId);
  if (!room || !room.gameId) return fail(404, '对局不存在');
  if (room.playerIds.indexOf(openid) < 0) return fail(403, '你不在该房间中');

  const gRes = await Games.doc(room.gameId).get();
  const game = gRes.data;
  if (game.gameStatus !== GAME_STATUS.PLAYING) return fail(400, '对局已结束，无法悔棋', { game });

  const myColor = game.blackPlayerId === openid ? COLOR.BLACK
    : (game.whitePlayerId === openid ? COLOR.WHITE : 0);
  if (!myColor) return fail(403, '你不是对局玩家');

  const respond = event.respond;  // true 同意 / false 拒绝（为布尔即表示这是一次应答）
  const isRespond = typeof respond === 'boolean';

  // ---------- 应答分支：对方同意/拒绝 ----------
  if (isRespond) {
    try {
      const result = await db.runTransaction(async transaction => {
        const cur = await transaction.collection('games').doc(room.gameId).get();
        const g = cur.data;
        if (!g || g.gameStatus !== GAME_STATUS.PLAYING) throw { __fail: fail(400, '对局已结束', { game: g }) };
        const req = g.undoReq;
        if (!req || req.status !== 'waiting') throw { __fail: fail(400, '没有待处理的悔棋请求', { game: g }) };
        // 只能由被请求方（非发起方）应答
        if (req.requesterId === openid) throw { __fail: fail(403, '不能应答自己发起的悔棋', { game: g }) };

        // 拒绝：清掉请求即可
        if (!respond) {
          await transaction.collection('games').doc(room.gameId).update({
            data: { undoReq: _.set(null), version: g.version + 1, updatedAt: Date.now() }
          });
          return { rejected: true };
        }

        // 同意：撤销最近两手（对方刚落 1 手 + 发起方上一手）
        const hist = Array.isArray(g.history) ? g.history.slice() : [];
        const newBoard = g.board.slice();
        let removed = 0;
        let firstUndoneColor = null;
        for (let i = 0; i < 2 && hist.length; i++) {
          const m = hist.pop();
          newBoard[idx(m.x, m.y)] = COLOR.EMPTY;
          if (firstUndoneColor === null) firstUndoneColor = m.color;
          removed++;
        }
        const prev = hist.length ? hist[hist.length - 1] : null;
        // 棋权回到发起方；撤销两手后天然轮回发起方，兜底用发起方颜色
        const requesterColor = g.blackPlayerId === req.requesterId ? COLOR.BLACK : COLOR.WHITE;

        await transaction.collection('games').doc(room.gameId).update({
          data: {
            board: newBoard,
            moveCount: Math.max(0, (g.moveCount || 0) - removed),
            currentTurn: requesterColor,
            lastMove: _.set(prev),
            history: _.set(hist),
            undoReq: _.set(null),
            version: g.version + 1,
            updatedAt: Date.now()
          }
        });
        return { accepted: true };
      });
      await Rooms.doc(room._id).update({ data: { lastActiveAt: Date.now() } });
      const latest = await Games.doc(room.gameId).get();
      return ok({ game: latest.data, undoResult: result });
    } catch (e) {
      if (e && e.__fail) return e.__fail;
      throw e;
    }
  }

  // ---------- 请求分支：发起悔棋，等待对方同意 ----------
  const history = Array.isArray(game.history) ? game.history : [];
  // 需至少两手，且最后一手是对方落的（即此刻轮到发起方），这样撤两手后刚好回到发起方落子前
  if (history.length < 2) return fail(400, '棋子太少，无法悔棋', { game });
  if (game.currentTurn !== myColor) return fail(403, '只能在轮到你时发起悔棋', { game });

  try {
    await db.runTransaction(async transaction => {
      const cur = await transaction.collection('games').doc(room.gameId).get();
      const g = cur.data;
      if (!g || g.gameStatus !== GAME_STATUS.PLAYING || g.version !== game.version) {
        throw { __conflict: true };
      }
      if (g.undoReq && g.undoReq.status === 'waiting') {
        throw { __fail: fail(400, '已有待处理的悔棋请求', { game: g }) };
      }
      await transaction.collection('games').doc(room.gameId).update({
        data: {
          undoReq: _.set({ requesterId: openid, status: 'waiting', createdAt: Date.now() }),
          version: g.version + 1,
          updatedAt: Date.now()
        }
      });
    });
  } catch (e) {
    if (e && e.__fail) return e.__fail;
    if (e && e.__conflict) {
      const latest = await Games.doc(room.gameId).get();
      return fail(409, '棋局已更新，请以最新状态为准', { game: latest.data });
    }
    throw e;
  }

  await Rooms.doc(room._id).update({ data: { lastActiveAt: Date.now() } });
  const latest = await Games.doc(room.gameId).get();
  return ok({ game: latest.data, undoRequested: true });
}

// ---------------------------------------------------------------------------
// 退出房间（标记离线；房主在等待态退出则关闭房间）
// ---------------------------------------------------------------------------
async function leaveRoom(openid, event) {
  const roomId = String(event.roomId || '').trim();
  const room = await fetchRoom(roomId);
  if (!room) return ok({ left: true });
  if (room.playerIds.indexOf(openid) < 0) return ok({ left: true });

  // 等待房间中房主退出 -> 关闭房间
  if (room.roomStatus === ROOM_STATUS.WAITING && room.ownerId === openid) {
    await Rooms.doc(room._id).update({ data: { roomStatus: ROOM_STATUS.EXPIRED, lastActiveAt: Date.now() } });
    return ok({ left: true, closed: true });
  }

  await Rooms.doc(room._id).update({
    data: {
      [`players.${openid}.online`]: false,
      [`players.${openid}.lastActiveAt`]: Date.now(),
      lastActiveAt: Date.now()
    }
  });
  return ok({ left: true });
}

// ---------------------------------------------------------------------------
// 再来一局（双方确认后重置）
// ---------------------------------------------------------------------------
async function rematch(openid, event) {
  const roomId = String(event.roomId || '').trim();
  const room = await fetchRoom(roomId);
  if (!room) return fail(404, '房间不存在');
  if (room.playerIds.indexOf(openid) < 0) return fail(403, '你不在该房间中');
  if (room.playerIds.length < 2) return fail(400, '对方已离开，无法再来一局');

  // 用事务做「读取-合并-写回」，防止双方几乎同时点"再来一局"时相互覆盖
  // requesterIds（导致两人都点了却都卡在等待），以及并发创建两局互相覆盖 gameId。
  let result = null;
  try {
    await db.runTransaction(async transaction => {
      const cur = await transaction.collection('rooms').doc(room._id).get();
      const r = cur.data;
      if (!r || r.playerIds.indexOf(openid) < 0) throw { __fail: fail(403, '你不在该房间中') };
      if (r.playerIds.length < 2) throw { __fail: fail(400, '对方已离开，无法再来一局') };

      const requesterIds = (r.rematch && r.rematch.requesterIds) || [];
      if (requesterIds.indexOf(openid) < 0) requesterIds.push(openid);

      const bothConfirmed = r.playerIds.every(id => requesterIds.indexOf(id) >= 0);
      if (bothConfirmed) {
        // 双方都确认 -> 重置棋盘，开新局
        const game = buildNewGame(r.roomId, r.playerIds);
        const addRes = await transaction.collection('games').add({ data: game });
        await transaction.collection('rooms').doc(room._id).update({
          data: {
            gameId: addRes._id,
            roomStatus: ROOM_STATUS.PLAYING,
            rematch: null,
            lastActiveAt: Date.now(),
            expiresAt: Date.now() + PLAYING_TTL
          }
        });
        result = { reset: true, gameId: addRes._id };
      } else {
        // 仅一方确认 -> 记录等待状态
        // 用 _.set 整体替换：当原 rematch 为 null 时，直接传对象会被当作逐字段合并，
        // 从而报错 "Cannot create field 'requesterIds' in element {rematch: null}"。
        await transaction.collection('rooms').doc(room._id).update({
          data: {
            rematch: _.set({ requesterIds, status: 'waiting', updatedAt: Date.now() }),
            lastActiveAt: Date.now()
          }
        });
        result = { waiting: true, requesterIds };
      }
    });
  } catch (e) {
    if (e && e.__fail) return e.__fail;
    throw e;
  }

  if (result && result.reset) {
    const latest = await Games.doc(result.gameId).get();
    return ok({ game: latest.data, reset: true });
  }
  return ok({ waiting: true, requesterIds: result.requesterIds });
}
