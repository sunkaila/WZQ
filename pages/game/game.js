// pages/game/game.js
const api = require('../../utils/api');
const debug = require('../../utils/debug');
const sound = require('../../utils/sound');

const BOARD_SIZE = 15;
const POLL_INTERVAL = 2000;   // 轮询间隔（兜底同步）
const WATCH_INTERVAL = 1500;  // 数据库 watch 失败后的重试间隔

Page({
  data: {
    roomId: '',
    size: BOARD_SIZE,
    cells: [],          // 渲染用棋盘：[{x,y,color,isLast,star}]
    myColor: 0,         // 1 黑 2 白
    myTurn: false,
    currentTurn: 1,
    gameStatus: 'playing',
    opponentOnline: true,
    blackNick: '',
    whiteNick: '',
    showResult: false,
    resultTitle: '',
    resultDesc: '',
    rematchWaiting: false,
    canUndo: false,
    undoWaiting: false,
    // 调试区
    debugEnabled: debug.ENABLED,
    debugNick: '',
    soundOn: sound.isEnabled()
  },

  onLoad(options) {
    const roomId = (options.roomId || '').trim();
    if (!roomId) {
      wx.reLaunch({ url: '/pages/index/index' });
      return;
    }
    this.setData({ roomId });
    this._game = null;
    this._room = null;
    this._myOpenid = '';
    this._placing = false;   // 落子请求进行中
    this._undoing = false;   // 悔棋请求进行中
    this._lastUndoReq = null;      // 上一次的悔棋请求快照（用于检测被同意/拒绝）
    this._undoModalShown = false;  // 对方悔棋弹窗是否正在显示（防重复弹）
    this._undoReqMoveCount = null; // 发起悔棋时的手数（用于判断是否被同意撤销）
    this._pending = null;    // 待确认的预览落子：{x,y}，再点同一点才真正落子
    this._lastMoveCount = null; // 上次同步到的手数（用于识别对方落子并播放音效）
    this._refreshing = false;
    this._pollTimer = null;
    this._watcher = null;
    this._watchRetry = null;
    this._closed = false;

    this.init();
  },

  onUnload() {
    this._closed = true;
    this.stopSync();
    sound.pauseBgm();
    // 调试模式下不通知离线，避免切换身份时把虚拟玩家标记为掉线
    if (!debug.ENABLED) api.leaveRoom(this.data.roomId);
  },

  onHide() {
    this.stopSync();
    sound.pauseBgm();
  },

  onShow() {
    sound.startBgm();
    // 初始化完成（_myOpenid 就绪）后才同步，避免身份未定导致黑白判断错误
    if (this.data.roomId && !this._closed && this._myOpenid) {
      this.refresh(true);
      this.startPolling();
      this.setupWatch();
    }
  },

  // ------------------------------------------------------------------
  // 初始化
  // ------------------------------------------------------------------
  async init() {
    wx.showLoading({ title: '加载棋局...' });
    const app = getApp();
    // 关键：确保拿到 openid，否则无法判定己方黑白/回合（会导致双方都不能落子）
    this._myOpenid = await app.ensureOpenid();
    if (!this._myOpenid) {
      wx.hideLoading();
      wx.showToast({ title: '身份获取失败，请重试', icon: 'none' });
      setTimeout(() => wx.reLaunch({ url: '/pages/index/index' }), 1000);
      return;
    }
    const res = await api.getState(this.data.roomId);
    wx.hideLoading();
    if (res.code !== 0 || !res.game) {
      wx.showToast({ title: res.msg || '棋局加载失败', icon: 'none' });
      setTimeout(() => wx.reLaunch({ url: '/pages/index/index' }), 1000);
      return;
    }

    this.applyState(res.room, res.game);
    if (debug.ENABLED) this.setData({ debugNick: debug.getUser().nickName });
    this.setupWatch();
    this.startPolling();
  },

  // 调试：在同一对局页切换当前虚拟身份，刷新己方黑白判定后重新同步，
  // 从而用一个页面轮流代替甲/乙双方落子。
  async onToggleDebugRole() {
    debug.toggleRole();
    const app = getApp();
    this._myOpenid = await app.ensureOpenid();
    this.setData({ debugNick: debug.getUser().nickName });
    wx.showToast({ title: `当前：${debug.getUser().nickName}`, icon: 'none' });
    this.refresh(true);
  },

  // ------------------------------------------------------------------
  // 实时同步：优先 watch 云数据库，失败退回轮询
  // ------------------------------------------------------------------
  setupWatch() {
    if (this._closed || this._watcher || !wx.cloud || !wx.cloud.database) return;
    try {
      const db = wx.cloud.database();
      this._watcher = db.collection('games')
        .where({ roomId: this.data.roomId })
        .watch({
          onChange: () => this.refresh(false),
          onError: () => {
            this.closeWatcher();
            this._watchRetry = setTimeout(() => {
              this._watchRetry = null;
              this.setupWatch();
            }, WATCH_INTERVAL);
          }
        });
    } catch (e) {
      console.warn('watch 不可用，退回轮询', e);
    }
  },

  closeWatcher() {
    if (this._watcher) {
      try { this._watcher.close(); } catch (e) { /* ignore */ }
      this._watcher = null;
    }
  },

  startPolling() {
    if (this._pollTimer) return;
    this._pollTimer = setInterval(() => this.refresh(false), POLL_INTERVAL);
  },

  stopSync() {
    if (this._pollTimer) { clearInterval(this._pollTimer); this._pollTimer = null; }
    this.closeWatcher();
    if (this._watchRetry) { clearTimeout(this._watchRetry); this._watchRetry = null; }
  },

  // ------------------------------------------------------------------
  // 状态拉取与应用
  // ------------------------------------------------------------------
  async refresh(showLoading) {
    if (this._refreshing || this._placing || this._closed || !this._myOpenid) return;
    this._refreshing = true;
    if (showLoading) wx.showLoading({ title: '同步中...' });
    const res = await api.getState(this.data.roomId);
    if (showLoading) wx.hideLoading();
    this._refreshing = false;
    if (res.code !== 0) return;
    this.applyState(res.room, res.game);
  },

  applyState(room, game) {
    if (!game) return;
    // 「再来一局」会创建一局全新对局（version 从 1 开始，_id/createdAt 变化）。
    // 新局版本号必然小于旧局，若仍走版本守卫会被误判为旧状态而丢弃，
    // 导致点了「再来一局」的一方始终收不到新局、按钮一直转圈。
    // 这里先识别「换局」：对局标识（_id 或 createdAt）变化即视为新局，直接接受。
    const isNewGame = !!this._game &&
      ((game._id && this._game._id && game._id !== this._game._id) ||
       (game.createdAt && this._game.createdAt && game.createdAt !== this._game.createdAt));

    // 落子请求进行中不接受任何外部状态覆盖（watch/轮询拉到的都是不含本次落子的
    // 旧快照，若放进来会把乐观更新的棋子闪掉，等请求返回后再以服务端为准）。
    // 换局（对方点了再来一局）除外。
    if (this._placing && !isNewGame) return;

    // 需求 13.4：客户端只接受版本号更大的状态，旧版本（轮询/乱序响应）不得覆盖新状态。
    if (!isNewGame && this._game && !this._placing &&
        typeof game.version === 'number' &&
        typeof this._game.version === 'number' &&
        game.version < this._game.version) {
      return;
    }

    // 收到新局：清除本地「再来一局 / 悔棋」等待态与残留预览
    if (isNewGame) {
      this._pending = null;
      this._rematchSending = false;
      this._lastUndoReq = null;
      this._undoReqMoveCount = null;
      if (this.data.rematchWaiting) this.setData({ rematchWaiting: false });
    }
    this._game = game;
    this._room = room;

    const myColor = game.blackPlayerId === this._myOpenid ? 1 : 2;    const players = (room && room.players) || {};
    const blackNick = (players[game.blackPlayerId] || {}).nickname || '黑方';
    const whiteNick = (players[game.whitePlayerId] || {}).nickname || '白方';

    const opponentId = myColor === 1 ? game.whitePlayerId : game.blackPlayerId;
    const opponentOnline = !!(players[opponentId] || {}).online;

    const finished = game.gameStatus !== 'playing';
    let resultTitle = '';
    let resultDesc = '';
    if (finished) {
      if (game.gameStatus === 'draw') {
        resultTitle = '平局';
        resultDesc = '棋盘已满，势均力敌';
      } else if (game.winnerId === this._myOpenid) {
        resultTitle = '你赢了 🎉';
        resultDesc = game.finishReason === 'resign' ? '对方认输' : '五子连珠';
      } else {
        resultTitle = '你输了';
        resultDesc = game.finishReason === 'resign' ? '你已认输' : '对方五子连珠';
      }
    }

    const myTurn = !finished && game.currentTurn === myColor;

    // 悔棋请求状态
    const undoReq = game.undoReq || null;
    const undoPending = !!(undoReq && undoReq.status === 'waiting');
    const iAmRequester = undoPending && undoReq.requesterId === this._myOpenid;
    // 悔棋可用条件：对局进行中、轮到我、历史≥2手、且当前无待处理悔棋请求
    const history = Array.isArray(game.history) ? game.history : [];
    const canUndo = myTurn && history.length >= 2 && !undoPending;
    // 我方发起、等待对方同意时，按钮显示 loading
    const undoWaiting = iAmRequester;

    // 若已不是我的回合，或预览位置已被占用（对方落子/状态同步），清除待确认预览
    if (this._pending) {
      const occupied = game.board[this._pending.y * BOARD_SIZE + this._pending.x] !== 0;
      if (!myTurn || occupied) this._pending = null;
    }

    // 对方落子到达时播放落子音（己方落子的音效在点击确认时已播放）
    if (typeof game.moveCount === 'number') {
      if (this._lastMoveCount != null && game.moveCount > this._lastMoveCount &&
          game.lastMove && game.lastMove.color !== myColor) {
        sound.playMove();
      }
      this._lastMoveCount = game.moveCount;
    }

    this.setData({
      myColor,
      myTurn,
      currentTurn: game.currentTurn,
      gameStatus: game.gameStatus,
      opponentOnline,
      blackNick, whiteNick,
      showResult: finished,
      resultTitle, resultDesc,
      canUndo,
      undoWaiting
    });

    this.renderBoard(game);

    // 悔棋请求的交互反馈（放在 setData/渲染之后，基于前后状态变化）
    this.handleUndoReq(undoReq, iAmRequester, finished);
  },

  // 根据悔棋请求的变化，驱动「对方弹窗同意/拒绝」与「发起方结果提示」
  handleUndoReq(undoReq, iAmRequester, finished) {
    const prev = this._lastUndoReq || null;
    const pending = !!(undoReq && undoReq.status === 'waiting');

    // 对方向我发起悔棋请求 -> 弹窗询问（避免重复弹）
    if (pending && !iAmRequester && !this._undoModalShown) {
      this._undoModalShown = true;
      wx.showModal({
        title: '悔棋请求',
        content: '对方请求悔棋（双方各退一步），是否同意？',
        confirmText: '同意',
        cancelText: '拒绝',
        success: async r => {
          const res = await api.undoRespond(this.data.roomId, r.confirm);
          if (res.code === 0 && res.game) this.applyState(this._room, res.game);
          else if (res.code !== 0) wx.showToast({ title: res.msg || '操作失败', icon: 'none' });
        },
        complete: () => { this._undoModalShown = false; }
      });
    }

    // 我方发起的请求消失了 -> 说明被同意（棋盘已回退）或被拒绝，给出提示
    if (!pending && prev && prev.status === 'waiting' &&
        prev.requesterId === this._myOpenid && !finished) {
      // moveCount 减少说明撤销成功；否则视为被拒绝
      const accepted = this._undoReqMoveCount != null &&
        this._game && this._game.moveCount < this._undoReqMoveCount;
      wx.showToast({ title: accepted ? '对方已同意悔棋' : '对方拒绝了悔棋', icon: 'none' });
    }

    // 记录基准，供下次比较
    this._lastUndoReq = undoReq;
    if (pending && iAmRequester) this._undoReqMoveCount = this._game.moveCount;
  },

  // 渲染棋盘（含星位、最后一手标记与待确认预览）
  renderBoard(game) {
    const size = BOARD_SIZE;
    const pending = this._pending;
    const cells = [];
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const color = game.board[y * size + x] || 0;
        const isLast = !!(game.lastMove && game.lastMove.x === x && game.lastMove.y === y);
        const preview = !!(pending && pending.x === x && pending.y === y && color === 0);
        cells.push({ id: y * size + x, x, y, color, isLast, preview, star: this.isStar(x, y) });
      }
    }
    this.setData({ cells });
  },

  isStar(x, y) {
    const s = [3, 7, 11];
    return s.indexOf(x) >= 0 && s.indexOf(y) >= 0;
  },

  // ------------------------------------------------------------------
  // 落子（乐观更新 + 服务端校验回滚）
  // ------------------------------------------------------------------
  async onBoardTap(e) {
    if (this.data.gameStatus !== 'playing' || !this.data.myTurn) return;
    if (this._placing) return; // 防连点/并发

    const x = Number(e.currentTarget.dataset.x);
    const y = Number(e.currentTarget.dataset.y);
    const game = this._game;
    if (!game) return;
    if (game.board[y * BOARD_SIZE + x] !== 0) {
      wx.showToast({ title: '此处已有棋子', icon: 'none' });
      return;
    }

    // 两段式落子：第一下仅预览，再点同一位置才真正落子；
    // 点到另一空位则把预览移动过去。
    const pending = this._pending;
    if (!pending || pending.x !== x || pending.y !== y) {
      this._pending = { x, y };
      this.renderBoard(game);
      return;
    }

    // 第二次点击同一位置：确认落子
    this._pending = null;
    this._placing = true;
    // 乐观更新：先本地显示，失败以服务端为准回滚
    const optimistic = game.board.slice();
    optimistic[y * BOARD_SIZE + x] = this.data.myColor;
    this._game = Object.assign({}, game, {
      board: optimistic,
      lastMove: { x, y, color: this.data.myColor }
    });
    this.renderBoard(this._game);
    sound.playMove();

    const res = await api.move(this.data.roomId, x, y, game.version);
    this._placing = false;

    if (res.code !== 0) {
      if (res.game) {
        this.applyState(this._room, res.game); // 冲突时以服务端状态为准
      } else {
        // 用 Modal 完整展示错误码（Toast 会截断长文案），方便定位服务端异常
        wx.showModal({
          title: '落子失败',
          content: res.msg || '未知错误',
          showCancel: false
        });
        this.refresh(false);
      }
      return;
    }
    this.applyState(this._room, res.game);
  },

  // ------------------------------------------------------------------
  // 音效开关
  // ------------------------------------------------------------------
  onToggleSound() {
    const on = sound.toggle();
    this.setData({ soundOn: on });
    if (on) sound.startBgm();
  },

  // ------------------------------------------------------------------
  // 认输 / 退出 / 再来一局
  // ------------------------------------------------------------------
  onResign() {
    wx.showModal({
      title: '认输',
      content: '确定要认输吗？',
      confirmText: '认输',
      cancelText: '再想想',
      success: async r => {
        if (!r.confirm) return;
        const res = await api.resign(this.data.roomId);
        if (res.code === 0 && res.game) this.applyState(this._room, res.game);
        else wx.showToast({ title: res.msg || '操作失败', icon: 'none' });
      }
    });
  },

  async onUndo() {
    if (this.data.gameStatus !== 'playing' || !this.data.canUndo) return;
    if (this._undoing) return;
    this._undoing = true;
    wx.showLoading({ title: '请求中...' });
    const res = await api.undo(this.data.roomId);   // 发起悔棋请求，等待对方同意
    wx.hideLoading();
    this._undoing = false;
    if (res.code !== 0) {
      if (res.game) this.applyState(this._room, res.game);
      else wx.showToast({ title: res.msg || '操作失败', icon: 'none' });
      return;
    }
    this.applyState(this._room, res.game);
    wx.showToast({ title: '已发送，等待对方同意', icon: 'none' });
  },

  async onExit() {
    this._closed = true;
    this.stopSync();
    await api.leaveRoom(this.data.roomId);
    wx.reLaunch({ url: '/pages/index/index' });
  },

  async onRematch() {
    if (this._rematchSending) return;
    this._rematchSending = true;
    this.setData({ rematchWaiting: true });
    wx.showLoading({ title: '请求中...' });
    const res = await api.rematch(this.data.roomId);
    wx.hideLoading();
    this._rematchSending = false;
    if (res.code !== 0) {
      this.setData({ rematchWaiting: false });
      wx.showToast({ title: res.msg || '操作失败', icon: 'none' });
      return;
    }
    if (res.reset && res.game) {
      this.setData({ rematchWaiting: false });
      this.applyState(this._room, res.game);
      wx.showToast({ title: '新对局开始！', icon: 'success' });
    } else {
      wx.showToast({ title: '已发送，等待对方确认', icon: 'none' });
    }
  },

  // ------------------------------------------------------------------
  // 分享
  // ------------------------------------------------------------------
  onShareAppMessage() {
    return {
      title: `来和我下五子棋！房间号 ${this.data.roomId}`,
      path: `/pages/index/index?roomId=${this.data.roomId}`
    };
  }
});
