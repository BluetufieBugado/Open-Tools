// ===== Camada de visualização leve: playhead, rolagem e rótulos =====
// Separado do render() completo para poder ser atualizado a cada frame sem
// reconstruir a timeline inteira.

import { state, TRACK_INFO_W, getSelectedClip } from './state.js';

export function fmtTime(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return m + ':' + s.toFixed(1).padStart(4, '0');
}

export function renderPlayhead() {
  document.getElementById('playhead').style.left =
    (TRACK_INFO_W + state.playheadSec * state.pxPerSec) + 'px';
  document.getElementById('timeLabel').textContent = fmtTime(state.playheadSec);
  const s = getSelectedClip();
  document.getElementById('selName').textContent = s
    ? `${s.clip.name} (${s.clip.duration.toFixed(1)}s)`
    : 'nenhum clipe selecionado (clique num clipe)';
}

// Mantém o playhead dentro da área visível, com uma margem.
export function ensurePlayheadVisible() {
  const wrap = document.getElementById('timeline-wrap');
  const x = TRACK_INFO_W + state.playheadSec * state.pxPerSec;
  const margin = 60;
  if (x < wrap.scrollLeft + margin) wrap.scrollLeft = Math.max(0, x - margin);
  else if (x > wrap.scrollLeft + wrap.clientWidth - margin) wrap.scrollLeft = x - wrap.clientWidth + margin;
}

export function updateTransportUI(playing) {
  document.getElementById('btnPlay').textContent = playing ? '⏸ Pause' : '▶ Play (Espaço)';
}
