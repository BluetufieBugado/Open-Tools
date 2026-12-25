// ===== Motor de áudio: contexto, transporte (play/pause/stop) e export WAV =====

import { state, notify, projectEnd } from './state.js';
import { renderPlayhead, ensurePlayheadVisible, updateTransportUI } from './view.js';

let audioCtx = null;
let isPlaying = false;
let playStartedCtxTime = 0;
let playStartedOffset = 0;
let activeSources = [];
let rafId = null;

// O AudioContext só pode ser criado/retomado após um gesto do usuário.
export function ctx() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}

export function isPlayingNow() { return isPlaying; }

// Decodifica bytes -> AudioBuffer (faz uma cópia: decodeAudioData "detacha" a entrada).
export function decode(arrayBuffer) {
  return ctx().decodeAudioData(arrayBuffer.slice(0));
}

function stopSources() {
  for (const s of activeSources) { try { s.stop(); } catch (e) { /* já parado */ } }
  activeSources = [];
}

export function play() {
  ctx();
  stopSources();
  isPlaying = true;
  updateTransportUI(true);
  playStartedCtxTime = ctx().currentTime + 0.05;
  playStartedOffset = state.playheadSec;

  for (const t of state.tracks) {
    if (t.muted) continue;
    const g = ctx().createGain();
    g.gain.value = t.volume;
    g.connect(ctx().destination);
    for (const c of t.clips) {
      const clipEnd = c.start + c.duration;
      if (clipEnd <= state.playheadSec) continue;
      const when = Math.max(0, c.start - state.playheadSec) + playStartedCtxTime;
      const srcOffset = c.offset + Math.max(0, state.playheadSec - c.start);
      const dur = c.duration - Math.max(0, state.playheadSec - c.start);
      if (dur <= 0) continue;
      const src = ctx().createBufferSource();
      src.buffer = c.buffer;
      src.connect(g);
      try { src.start(when, srcOffset, dur); } catch (e) { console.warn(e); }
      activeSources.push(src);
    }
  }
  tick();
}

export function pause() {
  state.playheadSec = currentPlaySec();
  stopSources();
  isPlaying = false;
  updateTransportUI(false);
  cancelAnimationFrame(rafId);
  notify();
}

export function stop() {
  stopSources();
  isPlaying = false;
  state.playheadSec = 0;
  updateTransportUI(false);
  cancelAnimationFrame(rafId);
  notify();
}

export function togglePlay() { isPlaying ? pause() : play(); }

function currentPlaySec() {
  if (!isPlaying) return state.playheadSec;
  return playStartedOffset + (ctx().currentTime - playStartedCtxTime);
}

function tick() {
  state.playheadSec = currentPlaySec();
  const end = projectEnd();
  if (state.playheadSec >= end + 0.5 && end > 0) { stop(); return; }
  renderPlayhead();
  if (document.getElementById('follow').checked) ensurePlayheadVisible();
  rafId = requestAnimationFrame(tick);
}

// Move o playhead; se estiver tocando, reinicia o play da nova posição.
export function goTo(sec) {
  state.playheadSec = Math.max(0, sec);
  if (isPlaying) play();
  else { notify(); ensurePlayheadVisible(); }
}

export function panBy(delta) { goTo(state.playheadSec + delta); }

// ===== Export =====
export async function exportWav() {
  if (!state.tracks.length) { alert('Nada para exportar.'); return; }
  const sr = 44100;
  const end = Math.max(projectEnd(), 1);
  const off = new OfflineAudioContext(2, Math.ceil(end * sr), sr);
  for (const t of state.tracks) {
    if (t.muted) continue;
    const g = off.createGain();
    g.gain.value = t.volume * state.master;
    g.connect(off.destination);
    for (const c of t.clips) {
      const src = off.createBufferSource();
      src.buffer = c.buffer;
      src.connect(g);
      src.start(c.start, c.offset, c.duration);
    }
  }
  const mix = await off.startRendering();
  downloadWav(mix, sr);
}

// Codifica um AudioBuffer em WAV 16-bit (qualquer nº de canais). Retorna ArrayBuffer.
export function encodeWav(buffer) {
  const nCh = buffer.numberOfChannels;
  const sr = buffer.sampleRate;
  const len = buffer.length;
  const bytes = 44 + len * nCh * 2;
  const ab = new ArrayBuffer(bytes);
  const v = new DataView(ab);
  const wstr = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  wstr(0, 'RIFF'); v.setUint32(4, bytes - 8, true); wstr(8, 'WAVEfmt '); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, nCh, true); v.setUint32(24, sr, true);
  v.setUint32(28, sr * nCh * 2, true); v.setUint16(32, nCh * 2, true); v.setUint16(34, 16, true);
  wstr(36, 'data'); v.setUint32(40, len * nCh * 2, true);
  const chans = [];
  for (let ch = 0; ch < nCh; ch++) chans.push(buffer.getChannelData(ch));
  let o = 44;
  for (let i = 0; i < len; i++) {
    for (let ch = 0; ch < nCh; ch++) {
      v.setInt16(o, Math.max(-1, Math.min(1, chans[ch][i])) * 32767, true);
      o += 2;
    }
  }
  return ab;
}

function downloadWav(buffer, sr) {
  const ab = encodeWav(buffer);
  const blob = new Blob([ab], { type: 'audio/wav' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = (state.name || 'openstudio') + '-mix.wav';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
