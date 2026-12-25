// ===== Núcleo do OpenStudio: estado, histórico (undo/redo) e buffers =====
// Este módulo é a base do grafo de dependências: não importa nenhum outro.
// Quem quiser redesenhar a tela se inscreve com onChange().

export const TRACK_INFO_W = 178; // largura da coluna de informações da trilha (px)

export const state = {
  name: 'Projeto sem título',
  pxPerSec: 80,
  playheadSec: 0,
  master: 1,                       // ganho master (export e futura faixa master)
  tracks: [],
  selected: { trackId: null, clipId: null },
  clipSeq: 1,                      // gerador de ids de clipe
  bufSeq: 1,                       // gerador de ids de buffer
  savedAt: 0,
};

// id -> AudioBuffer decodificado (imutável; uma edição destrutiva gera outro)
export const bufferStore = {};
// id -> { bytes: ArrayBuffer, mime: string } — bytes originais, usados para persistir
export const bufferRaw = {};

// ---- Observadores de mudança ----
const listeners = new Set();
export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function notify() { for (const fn of [...listeners]) fn(); }

// ---- Observadores do histórico (barras de undo/redo) ----
const historyListeners = new Set();
export function onHistoryChange(fn) { historyListeners.add(fn); return () => historyListeners.delete(fn); }
function emitHistory() { for (const fn of [...historyListeners]) fn(); }

// ---- Buffers ----
export function registerBuffer(buffer, raw) {
  const id = 'b' + (state.bufSeq++);
  bufferStore[id] = buffer;
  if (raw) bufferRaw[id] = raw;
  return id;
}

export function pickColor() {
  const colors = ['#2f4b7c', '#3a6b4f', '#6b3a5d', '#6b5a2e', '#3a5a6b', '#7c4a2f', '#432f7c'];
  return colors[Math.floor(Math.random() * colors.length)];
}

// ---- Consultas ----
export function getSelectedClip() {
  if (!state.selected.clipId) return null;
  for (const t of state.tracks) {
    const c = t.clips.find(x => x.id === state.selected.clipId);
    if (c) return { track: t, clip: c };
  }
  return null;
}

export function projectEnd() {
  let m = 0;
  for (const t of state.tracks) for (const c of t.clips) m = Math.max(m, c.start + c.duration);
  return m;
}

export function trackEnd(t) {
  let m = 0;
  for (const c of t.clips) m = Math.max(m, c.start + c.duration);
  return m;
}

// ---- Criação ----
export function newTrack(name, skipUndo) {
  if (!skipUndo) pushUndo();
  const t = {
    id: 't' + Date.now() + Math.floor(Math.random() * 999),
    name: name || ('Trilha ' + (state.tracks.length + 1)),
    volume: 0.9,
    muted: false,
    clips: [],
  };
  state.tracks.push(t);
  notify();
  return t;
}

// ===== Undo / Redo =====
// Snapshots leves: metadados + id do buffer (o AudioBuffer em si é imutável).
let undoStack = [];
let redoStack = [];

function snapshot() {
  return JSON.stringify(state.tracks.map(t => ({
    id: t.id, name: t.name, volume: t.volume, muted: t.muted,
    clips: t.clips.map(c => ({
      id: c.id, name: c.name, start: c.start, offset: c.offset,
      duration: c.duration, color: c.color, bufId: c.bufId,
    })),
  })));
}

// Registra o estado atual. NÃO redesenha a tela (o chamador faz isso depois de mutar).
export function pushUndo() {
  undoStack.push({ snap: snapshot(), sel: JSON.stringify(state.selected) });
  if (undoStack.length > 60) undoStack.shift();
  redoStack = [];
  emitHistory();
}

export function historyState() {
  return { canUndo: undoStack.length > 0, canRedo: redoStack.length > 0 };
}

export function clearHistory() { undoStack = []; redoStack = []; emitHistory(); }

function restoreState(entry) {
  const arr = JSON.parse(entry.snap);
  state.tracks = arr.map(t => ({
    ...t,
    clips: t.clips
      .map(c => ({ ...c, buffer: bufferStore[c.bufId] }))
      .filter(c => c.buffer), // ignora clipe cujo buffer sumiu (sessão nova)
  }));
  state.selected = JSON.parse(entry.sel || 'null') || { trackId: null, clipId: null };
  notify();
}

export function undo() {
  if (!undoStack.length) return;
  redoStack.push({ snap: snapshot(), sel: JSON.stringify(state.selected) });
  restoreState(undoStack.pop());
  emitHistory();
}

export function redo() {
  if (!redoStack.length) return;
  undoStack.push({ snap: snapshot(), sel: JSON.stringify(state.selected) });
  restoreState(redoStack.pop());
  emitHistory();
}
