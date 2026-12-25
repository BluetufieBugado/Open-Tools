// ===== Render da timeline: régua, trilhas e clipes =====

import { state, TRACK_INFO_W, notify, pushUndo, projectEnd } from './state.js';
import { renderPlayhead } from './view.js';
import { splitClipAtPlayhead } from './edits.js';
import { goTo } from './audio.js';

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, ch => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}

export function render() {
  const tracksDiv = document.getElementById('tracks');
  tracksDiv.innerHTML = '';
  const sel = document.getElementById('targetTrack');
  const prev = sel.value;
  sel.innerHTML = '';

  const totalSec = Math.max(30, state.playheadSec + 10, projectEnd() + 5);
  document.getElementById('timeline').style.width = (TRACK_INFO_W + 8 + totalSec * state.pxPerSec) + 'px';

  // ---- régua ----
  const ruler = document.getElementById('ruler');
  ruler.innerHTML = '';
  ruler.style.marginLeft = TRACK_INFO_W + 'px';
  const step = state.pxPerSec > 120 ? 1 : 5;
  for (let s = 0; s < totalSec; s += step) {
    const d = document.createElement('div');
    d.style.cssText = `position:absolute;left:${s * state.pxPerSec}px;font-size:10px;color:#888;`;
    d.textContent = s + 's';
    ruler.appendChild(d);
  }
  ruler.onclick = (e) => {
    const r = ruler.getBoundingClientRect();
    goTo(Math.max(0, (e.clientX - r.left) / state.pxPerSec));
  };

  // ---- trilhas ----
  state.tracks.forEach((t, ti) => {
    const opt = document.createElement('option');
    opt.value = t.id; opt.textContent = t.name;
    sel.appendChild(opt);
    if (t.id === prev) sel.value = prev;

    const row = document.createElement('div'); row.className = 'track';
    const info = document.createElement('div'); info.className = 'track-info';
    info.innerHTML = `<input type="text" value="${escapeHtml(t.name)}" />
      <div style="margin-top:6px;font-size:12px">
        Vol <input type="range" min="0" max="1" step="0.01" value="${t.volume}" style="width:80px" class="vol" />
        <button class="mute" title="Mudo">${t.muted ? '🔈' : '🔊'}</button>
        <button class="del" title="Apagar trilha">🗑</button>
      </div>`;
    info.querySelector('input[type=text]').onchange = (e) => { pushUndo(); t.name = e.target.value; notify(); };
    info.querySelector('.vol').oninput = (e) => { t.volume = parseFloat(e.target.value); };
    info.querySelector('.mute').onclick = () => { pushUndo(); t.muted = !t.muted; notify(); };
    info.querySelector('.del').onclick = () => { pushUndo(); state.tracks.splice(ti, 1); notify(); };

    const lane = document.createElement('div'); lane.className = 'track-lane';
    lane.style.width = (totalSec * state.pxPerSec) + 'px';
    t.clips.forEach(c => lane.appendChild(clipEl(t, c)));
    row.appendChild(info); row.appendChild(lane);
    tracksDiv.appendChild(row);
  });

  renderPlayhead();
}

// Muda a seleção. rerender=false atualiza só as classes (útil ao iniciar um arrasto,
// para não recriar o elemento e "soltar" o mouse).
export function selectClip(trackId, clipId, rerender = true) {
  state.selected = { trackId, clipId };
  if (rerender) { notify(); return; }
  document.querySelectorAll('.clip.selected').forEach(n => n.classList.remove('selected'));
  const node = document.querySelector(`.clip[data-clip-id="${clipId}"]`);
  if (node) node.classList.add('selected');
  renderPlayhead();
}

function clipEl(track, clip) {
  const el = document.createElement('div');
  el.className = 'clip' + (state.selected.clipId === clip.id ? ' selected' : '');
  el.dataset.clipId = clip.id;
  el.style.left = (clip.start * state.pxPerSec) + 'px';
  el.style.width = Math.max(132, clip.duration * state.pxPerSec) + 'px';
  el.style.background = clip.color;
  el.innerHTML = `<div class="label">${escapeHtml(clip.name)} (${clip.duration.toFixed(1)}s)</div>
    <canvas></canvas>
    <div class="actions"><button class="split" title="Cortar no playhead (S)">✂️</button><button class="edit" title="Selecionar p/ editar">🎚️</button><button class="delc" title="Apagar (Delete)">🗑</button></div>
    <div class="handle left" title="Aparar início"></div><div class="handle right" title="Aparar fim"></div>`;
  // desenha depois de estar no layout (clientWidth correto)
  requestAnimationFrame(() => drawWave(el.querySelector('canvas'), clip));

  el.querySelector('.delc').onclick = (e) => {
    e.stopPropagation();
    pushUndo();
    track.clips = track.clips.filter(x => x !== clip);
    if (state.selected.clipId === clip.id) state.selected = { trackId: null, clipId: null };
    notify();
  };
  el.querySelector('.edit').onclick = (e) => { e.stopPropagation(); selectClip(track.id, clip.id); };
  el.querySelector('.split').onclick = (e) => {
    e.stopPropagation();
    selectClip(track.id, clip.id);
    splitClipAtPlayhead(track, clip);
  };
  el.onclick = () => { if (state.selected.clipId !== clip.id) selectClip(track.id, clip.id); };

  // ---- arrastar para mover ----
  el.onmousedown = (e) => {
    if (e.target.classList.contains('handle') || e.target.tagName === 'BUTTON') return;
    e.preventDefault();
    if (state.selected.clipId !== clip.id) selectClip(track.id, clip.id, false);
    const startX = e.clientX, origStart = clip.start;
    let moved = false;
    const mv = (ev) => {
      const d = (ev.clientX - startX) / state.pxPerSec;
      if (Math.abs(d) > 0.02 && !moved) { moved = true; pushUndo(); }
      if (moved) {
        clip.start = Math.max(0, origStart + d);
        el.style.left = (clip.start * state.pxPerSec) + 'px';
      }
    };
    const up = () => {
      window.removeEventListener('mousemove', mv); window.removeEventListener('mouseup', up);
      notify();
    };
    window.addEventListener('mousemove', mv); window.addEventListener('mouseup', up);
  };

  // ---- aparar bordas ----
  const hl = el.querySelector('.handle.left'), hr = el.querySelector('.handle.right');
  hl.onmousedown = (e) => {
    e.stopPropagation(); e.preventDefault();
    pushUndo();
    const sx = e.clientX, oOff = clip.offset, oSt = clip.start, oDur = clip.duration;
    const mv = (ev) => {
      const d = (ev.clientX - sx) / state.pxPerSec;
      const nd = Math.min(Math.max(0.1, oOff + d), oOff + oDur - 0.1);
      clip.offset = nd; clip.start = oSt + (nd - oOff); clip.duration = oDur - (nd - oOff);
      el.style.left = (clip.start * state.pxPerSec) + 'px';
      el.style.width = Math.max(132, clip.duration * state.pxPerSec) + 'px';
    };
    const up = () => {
      window.removeEventListener('mousemove', mv); window.removeEventListener('mouseup', up);
      notify();
    };
    window.addEventListener('mousemove', mv); window.addEventListener('mouseup', up);
  };
  hr.onmousedown = (e) => {
    e.stopPropagation(); e.preventDefault();
    pushUndo();
    const sx = e.clientX, oDur = clip.duration, maxDur = clip.buffer.duration - clip.offset;
    const mv = (ev) => {
      clip.duration = Math.min(maxDur, Math.max(0.2, oDur + (ev.clientX - sx) / state.pxPerSec));
      el.style.width = Math.max(132, clip.duration * state.pxPerSec) + 'px';
    };
    const up = () => {
      window.removeEventListener('mousemove', mv); window.removeEventListener('mouseup', up);
      notify();
    };
    window.addEventListener('mousemove', mv); window.addEventListener('mouseup', up);
  };

  return el;
}

function drawWave(canvas, clip) {
  if (!canvas || !clip.buffer) return;
  const w = canvas.clientWidth || 200, h = 52;
  canvas.width = w; canvas.height = h;
  const g = canvas.getContext('2d');
  g.fillStyle = 'rgba(0,0,0,.25)'; g.fillRect(0, 0, w, h);
  g.fillStyle = '#c8ffce';
  const data = clip.buffer.getChannelData(0);
  const step = Math.max(1, Math.floor(data.length / w));
  const startSamp = Math.floor(clip.offset * clip.buffer.sampleRate);
  const endSamp = Math.floor((clip.offset + clip.duration) * clip.buffer.sampleRate);
  for (let x = 0; x < w; x++) {
    const idx = startSamp + Math.floor((x / w) * (endSamp - startSamp));
    let peak = 0;
    for (let i = 0; i < step; i += 50) peak = Math.max(peak, Math.abs(data[idx + i] || 0));
    const bh = Math.max(1, peak * h);
    g.fillRect(x, (h - bh) / 2, 1, bh);
  }
}
