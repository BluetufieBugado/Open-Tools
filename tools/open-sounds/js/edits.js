// ===== Edição destrutiva do áudio do clipe =====
// Cada operação consolida o trecho atual do clipe num buffer novo (bounce) e
// aplica o processamento só nele. O buffer novo é registrado com bytes WAV para
// poder ser persistido no IndexedDB.

import { state, getSelectedClip, registerBuffer, notify, pushUndo } from './state.js';
import { ctx, encodeWav } from './audio.js';

export function splitClipAtPlayhead(track, clip) {
  const cutAt = state.playheadSec - clip.start; // relativo ao clipe
  if (cutAt <= 0.05 || cutAt >= clip.duration - 0.05) {
    alert('Posicione o playhead (linha vermelha) no meio do clipe para cortar.');
    return false;
  }
  pushUndo();
  const right = {
    id: 'c' + (state.clipSeq++), name: clip.name, buffer: clip.buffer, bufId: clip.bufId,
    start: clip.start + cutAt, offset: clip.offset + cutAt,
    duration: clip.duration - cutAt, color: clip.color,
  };
  clip.duration = cutAt;
  track.clips.push(right);
  state.selected = { trackId: track.id, clipId: right.id };
  notify();
  return true;
}

export function splitSelected() {
  const s = getSelectedClip();
  if (!s) { alert('Selecione um clipe primeiro.'); return; }
  splitClipAtPlayhead(s.track, s.clip);
}

function bounceClipToNewBuffer(clip) {
  const sr = clip.buffer.sampleRate;
  const len = Math.max(1, Math.floor(clip.duration * sr));
  const nCh = clip.buffer.numberOfChannels;
  const nb = ctx().createBuffer(nCh, len, sr);
  const off = Math.floor(clip.offset * sr);
  for (let ch = 0; ch < nCh; ch++) {
    const src = clip.buffer.getChannelData(ch);
    const dst = nb.getChannelData(ch);
    for (let i = 0; i < len; i++) dst[i] = src[off + i] || 0;
  }
  clip.buffer = nb;
  clip.bufId = registerBuffer(nb, { bytes: encodeWav(nb), mime: 'audio/wav' });
  clip.offset = 0; // agora o buffer contém exatamente o clipe
}

export function withSelectedClip(fn) {
  const s = getSelectedClip();
  if (!s) { alert('Selecione um clipe primeiro (clique nele).'); return; }
  ctx();
  pushUndo();
  bounceClipToNewBuffer(s.clip);
  fn(s.clip);
  notify();
}

export function applyGain(pct) {
  withSelectedClip((clip) => {
    const k = pct / 100;
    for (let ch = 0; ch < clip.buffer.numberOfChannels; ch++) {
      const d = clip.buffer.getChannelData(ch);
      for (let i = 0; i < d.length; i++) d[i] = Math.max(-1, Math.min(1, d[i] * k));
    }
  });
}

export function normalizeSelected() {
  withSelectedClip((clip) => {
    let peak = 0;
    for (let ch = 0; ch < clip.buffer.numberOfChannels; ch++) {
      const d = clip.buffer.getChannelData(ch);
      for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i]));
    }
    if (peak < 0.01) { alert('Áudio quase silencioso, nada a normalizar.'); return; }
    const k = 0.98 / peak;
    for (let ch = 0; ch < clip.buffer.numberOfChannels; ch++) {
      const d = clip.buffer.getChannelData(ch);
      for (let i = 0; i < d.length; i++) d[i] *= k;
    }
  });
}

export function applyFade(clip, dir) {
  const fadeSec = Math.min(1.0, clip.duration * 0.25); // fade de até 1s
  const fadeN = Math.max(1, Math.floor(fadeSec * clip.buffer.sampleRate));
  for (let ch = 0; ch < clip.buffer.numberOfChannels; ch++) {
    const d = clip.buffer.getChannelData(ch);
    for (let i = 0; i < fadeN && i < d.length; i++) {
      const g = i / fadeN;
      if (dir === 'in') d[i] *= g;
      else d[d.length - 1 - i] *= g;
    }
  }
}

export function reverseSelected() {
  withSelectedClip((clip) => {
    for (let ch = 0; ch < clip.buffer.numberOfChannels; ch++) {
      const d = clip.buffer.getChannelData(ch);
      for (let i = 0, j = d.length - 1; i < j; i++, j--) {
        const t = d[i]; d[i] = d[j]; d[j] = t;
      }
    }
  });
}

export function deleteSelected(silent) {
  const s = getSelectedClip();
  if (!s) { if (!silent) alert('Selecione um clipe primeiro.'); return; }
  pushUndo();
  s.track.clips = s.track.clips.filter(x => x !== s.clip);
  state.selected = { trackId: null, clipId: null };
  notify();
}
