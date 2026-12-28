import type { VoiceKind } from '../types/voice-local.js';
import { getLocalModel } from './voice-model-catalog.js';

// voice-local-cache.js — Cache API and IndexedDB inspection/cleanup for local voice weights.

const PARAKEET_CACHE_DB = 'parakeet-cache-db';
const PARAKEET_CACHE_STORE = 'file-store';

function openExistingParakeetDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    let createdFresh = false;
    const request = indexedDB.open(PARAKEET_CACHE_DB);
    request.onupgradeneeded = () => {
      createdFresh = true;
      try { request.transaction?.abort(); } catch {}
    };
    request.onsuccess = () => {
      const db = request.result;
      if (createdFresh || !db.objectStoreNames.contains(PARAKEET_CACHE_STORE)) {
        try { db.close(); } catch {}
        resolve(null);
        return;
      }
      resolve(db);
    };
    request.onerror = () => {
      if (createdFresh) {
        resolve(null);
        return;
      }
      reject(request.error || new Error('Could not open local model database.'));
    };
  });
}

async function hasCachedParakeetAssets(model: string | undefined, backend: string): Promise<boolean> {
  if (typeof indexedDB === 'undefined') return true;
  let db: IDBDatabase | null = null;
  try {
    db = await openExistingParakeetDb();
    if (!db) return false;
    const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
      const tx = db!.transaction([PARAKEET_CACHE_STORE], 'readonly');
      const req = tx.objectStore(PARAKEET_CACHE_STORE).getAllKeys();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => reject(req.error || new Error('Could not read local model keys.'));
    });
    const prefix = `hf-${String(model)}-`;
    const modelKeys = keys.map(key => String(key)).filter(key => key.startsWith(prefix));
    if (!modelKeys.length) return false;
    const expectedEncoder = backend === 'webgpu' ? 'encoder-model.fp16.onnx' : 'encoder-model.int8.onnx';
    return modelKeys.some(key => key.endsWith(expectedEncoder));
  } catch {
    return true;
  } finally {
    try { db?.close(); } catch {}
  }
}

async function removeCachedParakeetAssets(model: string | undefined): Promise<number> {
  if (typeof indexedDB === 'undefined') return 0;
  let db: IDBDatabase | null = null;
  try {
    db = await openExistingParakeetDb();
    if (!db) return 0;
    const prefix = `hf-${String(model)}-`;
    return await new Promise<number>((resolve, reject) => {
      const tx = db!.transaction([PARAKEET_CACHE_STORE], 'readwrite');
      const store = tx.objectStore(PARAKEET_CACHE_STORE);
      const keysReq = store.getAllKeys();
      let removed = 0;
      keysReq.onsuccess = () => {
        const keys = Array.isArray(keysReq.result) ? keysReq.result : [];
        for (const key of keys) {
          if (!String(key).startsWith(prefix)) continue;
          store.delete(key);
          removed += 1;
        }
      };
      keysReq.onerror = () => reject(keysReq.error || new Error('Could not read local model keys.'));
      tx.oncomplete = () => resolve(removed);
      tx.onerror = () => reject(tx.error || new Error('Could not remove local model files.'));
    });
  } finally {
    try { db?.close(); } catch {}
  }
}

export async function hasCachedLocalVoiceAssets(
  kind: VoiceKind,
  model: string | undefined,
  resolvedBackend: string,
): Promise<boolean> {
  if (getLocalModel(kind, model).cacheBackend === 'indexeddb') {
    return hasCachedParakeetAssets(model, resolvedBackend);
  }
  if (typeof caches === 'undefined') return true;
  const needles = [
    String(model),
    encodeURIComponent(String(model)),
    String(model).replaceAll('/', '%2F'),
  ];
  try {
    for (const cacheName of await caches.keys()) {
      const cache = await caches.open(cacheName);
      const requests = await cache.keys();
      if (requests.some(request => needles.some(needle => request.url.includes(needle)))) {
        return true;
      }
    }
  } catch {
    // Cache inspection can be restricted independently from model execution.
    // Preserve the marker when the browser does not allow verification.
    return true;
  }
  return false;
}

export async function removeCachedLocalVoiceAssets(
  kind: VoiceKind,
  model: string | undefined,
): Promise<number> {
  if (getLocalModel(kind, model).cacheBackend === 'indexeddb') {
    return removeCachedParakeetAssets(model);
  }
  if (typeof caches === 'undefined') return 0;
  const needles = [
    String(model),
    encodeURIComponent(String(model)),
    String(model).replaceAll('/', '%2F'),
  ];
  let removed = 0;
  for (const cacheName of await caches.keys()) {
    const cache = await caches.open(cacheName);
    for (const request of await cache.keys()) {
      if (!needles.some(needle => request.url.includes(needle))) continue;
      if (await cache.delete(request)) removed += 1;
    }
  }
  return removed;
}
