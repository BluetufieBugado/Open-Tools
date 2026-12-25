// ===== Ponto de entrada: liga a UI ao estado, ao motor de áudio e à persistência =====

import {
  state, bufferStore, bufferRaw, onChange, onHistoryChange, historyState,
  notify, pushUndo, undo, redo, clearHistory, newTrack, projectEnd,
  registerBuffer, trackEnd, pickColor,
} from './state.js';
import { render } from './render.js';
import { ensurePlayheadVisible, updateTransportUI } from './view.js';
import {
  ctx, togglePlay, stop, goTo, panBy, exportWav, decode, encodeWav,
} from './audio.js';
import {
  splitSelected, deleteSelected, applyGain, normalizeSelected,
  applyFade, reverseSelected, withSelectedClip,
} from './edits.js';
import { loadProject, saveProject, clearProject } from './storage.js';

const $ = (id) => document.getElementById(id);

// ---------- Re-render central ----------
onChange(() => {
  render();
  scheduleAutosave();
});

onHistoryChange(() => {
  const { canUndo, canRedo } = historyState();
  $('btnUndo').disabled = !canUndo;
  $('btnRedo').disabled = !canRedo;
  $('btnUndo').style.opacity = canUndo ? 1 : 0.45;
  $('btnRedo').style.opacity = canRedo ? 1 : 0.45;
});

// ---------- Salvar / Abrir ----------
let autosaveTimer = null;

function scheduleAutosave() {
  if (!$('autosave').checked) return;
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => doSave(true), 1500);
}

async function doSave(silent) {
  try {
    $('saveStatus').textContent = 'Salvando…';
    await saveProject();
    $('saveStatus').textContent = 'Salvo ' + new Date(state.savedAt).toLocaleTimeString();
  } catch (e) {
    console.error(e);
    $('saveStatus').textContent = 'Erro ao salvar';
    if (!silent) alert('Falha ao salvar: ' + e.message);
  }
}

async function onNewProject() {
  if (!confirm('Criar um novo projeto? O projeto salvo neste navegador será substituído quando o autosave rodar.')) return;
  clearTimeout(autosaveTimer);
  await clearProject();
  state.tracks = [];
  state.selected = { trackId: null, clipId: null };
  state.playheadSec = 0;
  state.clipSeq = 1;
  state.bufSeq = 1;
  state.name = 'Projeto sem título';
  for (const k of Object.keys(bufferStore)) delete bufferStore[k];
  for (const k of Object.keys(bufferRaw)) delete bufferRaw[k];
  clearHistory();
  newTrack('Trilha 1', true);
  newTrack('Trilha 2', true);
  clearHistory();
  $('projectName').value = state.name;
  $('saveStatus').textContent = 'Novo projeto';
  notify();
}

// ---------- Transporte e edição ----------
$('btnPlay').onclick = togglePlay;
$('btnStop').onclick = stop;
$('btnUndo').onclick = undo;
$('btnRedo').onclick = redo;
$('btnAddTrack').onclick = () => newTrack();
$('btnStart').onclick = () => goTo(0);
$('btnEnd').onclick = () => goTo(projectEnd());
$('btnLeft').onclick = () => panBy(-5);
$('btnRight').onclick = () => panBy(5);
$('btnExport').onclick = exportWav;

$('btnSplitSel').onclick = splitSelected;
$('btnDelSel').onclick = () => deleteSelected(false);
$('gainSlider').oninput = (e) => { $('gainLabel').textContent = e.target.value + '%'; };
$('btnApplyGain').onclick = () => applyGain(parseFloat($('gainSlider').value));
$('btnNorm').onclick = normalizeSelected;
$('btnFadeIn').onclick = () => withSelectedClip((c) => applyFade(c, 'in'));
$('btnFadeOut').onclick = () => withSelectedClip((c) => applyFade(c, 'out'));
$('btnReverse').onclick = reverseSelected;

// ---------- Projeto ----------
$('btnNew').onclick = onNewProject;
$('btnOpen').onclick = () => loadProject().then(ok => { if (!ok) alert('Nenhum projeto salvo encontrado.'); });
$('btnSave').onclick = () => doSave(false);
$('projectName').onchange = (e) => {
  state.name = e.target.value.trim() || 'Projeto sem título';
  e.target.value = state.name;
  notify();
};

// ---------- Zoom ----------
$('zoom').oninput = (e) => {
  state.pxPerSec = parseInt(e.target.value, 10);
  notify();
  ensurePlayheadVisible();
};
// Shift+rodinha = rolagem horizontal fina (bom p/ ajuste fino com zoom alto)
$('timeline-wrap').addEventListener('wheel', (e) => {
  if (e.shiftKey) { e.preventDefault(); $('timeline-wrap').scrollLeft += e.deltaY; }
}, { passive: false });

// ---------- Importação de áudio ----------
$('btnImport').onclick = () => $('fileInput').click();
$('fileInput').onchange = async (e) => {
  ctx();
  const files = [...e.target.files];
  if (!files.length) return;
  if (!state.tracks.length) newTrack('Trilha 1', true);
  pushUndo();

  // 1 arquivo -> usa a trilha destino (anexa no fim, sem sobrepor).
  // N arquivos -> 1º na trilha destino, demais em faixas novas, alinhados no playhead.
  const firstTrack = state.tracks.find(t => t.id === $('targetTrack').value) || state.tracks[0];

  const addClip = async (file, track) => {
    const ab = await file.arrayBuffer();
    const buf = await decode(ab);
    const bufId = registerBuffer(buf, { bytes: ab, mime: file.type || 'audio/wav' });
    const startAt = Math.max(state.playheadSec, trackEnd(track));
    track.clips.push({
      id: 'c' + (state.clipSeq++), name: file.name, buffer: buf, bufId,
      start: startAt, offset: 0, duration: buf.duration, color: pickColor(),
    });
    return track.clips[track.clips.length - 1];
  };

  if (files.length === 1) {
    const clip = await addClip(files[0], firstTrack);
    state.selected = { trackId: firstTrack.id, clipId: clip.id };
    state.playheadSec = clip.start;
  } else {
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      let target;
      if (i === 0) target = firstTrack;
      else {
        target = {
          id: 't' + Date.now() + '_' + i + '_' + Math.floor(Math.random() * 999),
          name: f.name.replace(/\.[^.]+$/, '').slice(0, 20) || ('Trilha ' + (state.tracks.length + 1)),
          volume: 0.9, muted: false, clips: [],
        };
        state.tracks.push(target);
      }
      await addClip(f, target);
    }
  }

  notify();
  ensurePlayheadVisible();
  e.target.value = '';
};

// ---------- Teclado ----------
window.addEventListener('keydown', (e) => {
  const tag = (e.target.tagName || '').toLowerCase();
  const typing = (tag === 'input' && e.target.type === 'text') || tag === 'textarea';
  const mod = e.ctrlKey || e.metaKey;

  if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); doSave(false); return; }
  if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) { if (!typing) { e.preventDefault(); undo(); } return; }
  if (mod && (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))) {
    if (!typing) { e.preventDefault(); redo(); }
    return;
  }
  if (typing) return;

  if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
  else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSelected(true); }
  else if (e.key.toLowerCase() === 's') splitSelected();
  else if (e.key === 'ArrowLeft') { e.preventDefault(); panBy(e.shiftKey ? -5 : -1); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); panBy(e.shiftKey ? 5 : 1); }
  else if (e.key === 'Home') { e.preventDefault(); goTo(0); }
  else if (e.key === 'End') { e.preventDefault(); goTo(projectEnd()); }
});

// Salva ao esconder a aba (melhor esforço; o autosave já cobre o caso comum).
document.addEventListener('visibilitychange', () => {
  if (document.hidden && $('autosave').checked) doSave(true);
});

// ---------- API de depuração/automação (acessível no console do navegador) ----------
// Ex.: OpenStudio.saveProject() / OpenStudio.loadProject() / OpenStudio.state.tracks
window.OpenStudio = {
  state, bufferStore, bufferRaw, notify, newTrack, registerBuffer,
  saveProject, loadProject, clearProject, ctx, decode, encodeWav,
};

// ---------- Inicialização ----------
async function init() {
  $('zoom').value = state.pxPerSec;
  updateTransportUI(false);

  let loaded = false;
  try {
    loaded = await loadProject();
  } catch (e) {
    console.error('Falha ao carregar projeto', e);
  }

  if (loaded) {
    $('saveStatus').textContent = 'Projeto carregado';
  } else {
    newTrack('Trilha 1', true);
    newTrack('Trilha 2', true);
    clearHistory();
    $('saveStatus').textContent = 'Novo projeto';
  }

  $('projectName').value = state.name;
  $('zoom').value = state.pxPerSec;
  notify();
}

init();
