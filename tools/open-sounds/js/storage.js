// ===== Persistência do projeto no navegador (IndexedDB) =====
// Guarda dois tipos de registro:
//   projects/<id>  -> metadados (trilhas, clipes, posições, contadores)
//   buffers/<id>   -> { mime, bytes } bytes originais de cada áudio usado
// Os bytes ficam fora do JSON do projeto para não inflar os snapshots de undo.

import { state, bufferStore, bufferRaw, notify, clearHistory } from './state.js';
import { ctx, encodeWav } from './audio.js';

const DB_NAME = 'openstudio';
const DB_VERSION = 1;
const STORE_PROJECTS = 'projects';
const STORE_BUFFERS = 'buffers';
const PROJECT_ID = 'current';

let dbPromise = null;
// Ids de buffer já gravados no IndexedDB (evita regravar áudios grandes a cada autosave).
const persisted = new Set();

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PROJECTS)) db.createObjectStore(STORE_PROJECTS, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORE_BUFFERS)) db.createObjectStore(STORE_BUFFERS, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

// Cada operação usa sua própria transação (nunca await entre requisições da mesma
// transação, que sofreria commit automático).
function getOne(db, storeName, key) {
  return new Promise((resolve, reject) => {
    const req = db.transaction(storeName, 'readonly').objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function getAllKeys(db, storeName) {
  return new Promise((resolve, reject) => {
    const req = db.transaction(storeName, 'readonly').objectStore(storeName).getAllKeys();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function putOne(db, storeName, value) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(value);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
function delOne(db, storeName, key) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
function clearStore(db, storeName) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function serializeProject() {
  return {
    id: PROJECT_ID,
    name: state.name,
    savedAt: Date.now(),
    pxPerSec: state.pxPerSec,
    playheadSec: state.playheadSec,
    master: state.master,
    clipSeq: state.clipSeq,
    bufSeq: state.bufSeq,
    tracks: state.tracks.map(t => ({
      id: t.id, name: t.name, volume: t.volume, muted: !!t.muted,
      clips: t.clips.map(c => ({
        id: c.id, name: c.name, start: c.start, offset: c.offset,
        duration: c.duration, color: c.color, bufId: c.bufId,
      })),
    })),
  };
}

export async function saveProject() {
  const db = await openDB();
  const used = new Set();
  for (const t of state.tracks) for (const c of t.clips) used.add(c.bufId);

  // 1) Grava os buffers novos/alterados (com seus bytes originais ou WAV gerado).
  for (const id of used) {
    if (persisted.has(id) || !bufferStore[id]) continue;
    const raw = bufferRaw[id] || { bytes: encodeWav(bufferStore[id]), mime: 'audio/wav' };
    await putOne(db, STORE_BUFFERS, { id, mime: raw.mime || 'audio/wav', bytes: raw.bytes });
    persisted.add(id);
  }

  // 2) Remove buffers órfãos (não referenciados por nenhum clipe).
  for (const key of await getAllKeys(db, STORE_BUFFERS)) {
    if (!used.has(key)) { await delOne(db, STORE_BUFFERS, key); persisted.delete(key); }
  }

  // 3) Grava o projeto.
  const project = serializeProject();
  await putOne(db, STORE_PROJECTS, project);
  state.savedAt = project.savedAt;
  return project;
}

export async function loadProject() {
  const db = await openDB();
  const project = await getOne(db, STORE_PROJECTS, PROJECT_ID);
  if (!project) return false;

  // Decodifica os buffers referenciados.
  const decoded = {};
  const used = new Set(project.tracks.flatMap(t => t.clips.map(c => c.bufId)));
  for (const id of used) {
    const rec = await getOne(db, STORE_BUFFERS, id);
    if (!rec) continue;
    try {
      const buf = await ctx().decodeAudioData(rec.bytes.slice(0));
      decoded[id] = buf;
      bufferStore[id] = buf;
      bufferRaw[id] = { bytes: rec.bytes, mime: rec.mime };
      persisted.add(id);
    } catch (e) {
      console.warn('Falha ao decodificar buffer', id, e);
    }
  }

  state.tracks = project.tracks.map(t => ({
    id: t.id, name: t.name, volume: t.volume ?? 0.9, muted: !!t.muted,
    clips: t.clips
      .filter(c => decoded[c.bufId])
      .map(c => ({
        id: c.id, name: c.name, start: c.start, offset: c.offset,
        duration: c.duration, color: c.color, bufId: c.bufId, buffer: decoded[c.bufId],
      })),
  }));
  state.name = project.name || 'Projeto sem título';
  state.pxPerSec = project.pxPerSec || 80;
  state.playheadSec = project.playheadSec || 0;
  state.master = project.master || 1;
  state.clipSeq = project.clipSeq || 1;
  state.bufSeq = project.bufSeq || 1;
  state.savedAt = project.savedAt || 0;
  state.selected = { trackId: null, clipId: null };
  clearHistory();
  notify();
  return true;
}

export async function projectExists() {
  const db = await openDB();
  return !!(await getOne(db, STORE_PROJECTS, PROJECT_ID));
}

// Apaga o projeto salvo e todos os buffers.
export async function clearProject() {
  const db = await openDB();
  await clearStore(db, STORE_PROJECTS);
  await clearStore(db, STORE_BUFFERS);
  persisted.clear();
}
