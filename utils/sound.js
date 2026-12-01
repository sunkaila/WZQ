// utils/sound.js — 落子音效与背景音乐
// 音频资源位于 /assets/audio/move.wav 与 /assets/audio/bgm.wav（可用同名文件替换）
const MOVE_SRC = '/assets/audio/move.wav';
const BGM_SRC = '/assets/audio/bgm.wav';
const BGM_VOLUME = 0.35;

let enabled = wx.getStorageSync('wzq_sound_enabled') !== 'off';
let moveCtx = null;
let bgmCtx = null;

function isEnabled() {
  return enabled;
}

// 落子音效（可快速连续触发）
function playMove() {
  if (!enabled) return;
  try {
    if (!moveCtx) {
      moveCtx = wx.createInnerAudioContext();
      moveCtx.src = MOVE_SRC;
    }
    moveCtx.stop();
    moveCtx.play();
  } catch (e) { /* 音频不可用时静默降级 */ }
}

function startBgm() {
  if (!enabled) return;
  try {
    if (!bgmCtx) {
      bgmCtx = wx.createInnerAudioContext();
      bgmCtx.src = BGM_SRC;
      bgmCtx.loop = true;
      bgmCtx.volume = BGM_VOLUME;
    }
    bgmCtx.play();
  } catch (e) { /* ignore */ }
}

function pauseBgm() {
  try { if (bgmCtx) bgmCtx.pause(); } catch (e) { /* ignore */ }
}

function setEnabled(next) {
  enabled = !!next;
  try {
    wx.setStorageSync('wzq_sound_enabled', enabled ? 'on' : 'off');
  } catch (e) { /* ignore */ }
  if (!enabled) pauseBgm();
  return enabled;
}

function toggle() {
  return setEnabled(!enabled);
}

module.exports = {
  isEnabled,
  playMove,
  startBgm,
  pauseBgm,
  setEnabled,
  toggle
};
