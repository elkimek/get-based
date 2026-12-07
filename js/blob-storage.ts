// blob-storage.js — IndexedDB-backed key/value store for big blobs.
//
// localStorage's typical 5 MB cap is too small for the imported profile
// blob: lab entries + change history + light measurements + audits +
// chat threads + screenshots can collectively grow past it on a long-
// running install. Hitting the cap throws QuotaExceededError on every
// setItem, which silently wedges sync (every saveImportedData throws,
// pushes never write fresh state). IndexedDB has GB-scale quotas and
// no equivalent silent-rejection failure mode.
//
// Scope: imported profile blobs, proposal claims and the browser Knowledge Base
// configuration commit receipt and private persona recovery journals use this store.
// Claims need a committed cross-process read after the Web Lock, rather than
// a renderer's asynchronously replicated localStorage snapshot.
// Everything else stays in localStorage where the synchronous read
// API and small payload sizes are a better fit.

import { getErrorMessage } from './caught-error.js';
import { registerAppErasureHook } from './app-erasure-hooks.js';

const DB_NAME = 'labcharts-blobs';
const STORE_NAME = 'kv';
const DB_VERSION = 1;

// Detect IDB availability up-front. Test environments and pre-IDB
// browsers should fall back to plain localStorage so existing read/
// write semantics survive — shouldUseBlob() returns false there.
const _idbAvailable = typeof indexedDB !== 'undefined';

let _dbPromise: Promise<IDBDatabase> | null = null;

function _openDB(): Promise<IDBDatabase> {
  if (!_idbAvailable) return Promise.reject(new Error('IndexedDB not available'));
  if (_dbPromise) return _dbPromise;
  const pending = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      if (_dbPromise !== pending) {
        db.close();
        reject(new Error('Blob storage connection was closed.'));
        return;
      }
      db.onversionchange = () => {
        db.close();
        if (_dbPromise === pending) _dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('IndexedDB open blocked'));
  });
  _dbPromise = pending;
  // Reset on failure so the next caller can retry instead of forever
  // returning the same rejected promise.
  pending.catch(() => { if (_dbPromise === pending) _dbPromise = null; });
  return pending;
}

export async function closeBlobDB(): Promise<void> {
  const pending = _dbPromise;
  _dbPromise = null;
  if (!pending) return;
  try {
    (await pending).close();
  } catch { /* connection may already have failed to open */ }
}

registerAppErasureHook(closeBlobDB);

export async function getBlob<T = string>(key: string): Promise<T | null> {
  if (!_idbAvailable) return null;
  const db = await _openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(key) as IDBRequest<T | null | undefined>;
    tx.oncomplete = () => resolve(req.result ?? null);
    tx.onabort = () => reject(tx.error || new Error('Profile read was aborted'));
    tx.onerror = () => reject(tx.error || req.error || new Error('Profile read failed'));
  });
}

export async function setBlob(key: string, value: unknown): Promise<void> {
  if (!_idbAvailable) throw new Error('IndexedDB not available');
  const db = await _openDB();
  return (new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.put(value, key);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new Error('Storage transaction was aborted'));
    tx.onerror = () => reject(tx.error || req.error || new Error('Storage transaction failed'));
    req.onerror = () => reject(req.error);
  }));
}

/** Conditional journal writes/deletes share one IDB transaction, including the read. */
export async function compareAndSwapBlob(key: string, expected: unknown, next: unknown | null): Promise<boolean> {
  const expectedJSON = JSON.stringify(expected), db = await _openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite'), store = tx.objectStore(STORE_NAME), read = store.get(key);
    let changed = false, failure: unknown;
    read.onsuccess = () => {
      try {
        if (JSON.stringify(read.result ?? null) !== expectedJSON) return;
        if (next === null) store.delete(key); else store.put(next, key);
        changed = true;
      } catch (error) { failure = error; tx.abort(); }
    };
    tx.oncomplete = () => resolve(changed);
    tx.onabort = () => reject(failure || tx.error || new Error('Conditional storage write was aborted'));
    tx.onerror = () => reject(failure || tx.error || new Error('Conditional storage write failed'));
  });
}

export async function deleteBlob(key: string, options: { throwOnError?: boolean | undefined } = {}): Promise<void> {
  if (!_idbAvailable) return;
  try {
    const db = await _openDB();
    await (new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.delete(key);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error || new Error('Storage transaction was aborted'));
      tx.onerror = () => reject(tx.error || req.error || new Error('Storage transaction failed'));
      req.onerror = () => reject(req.error);
    }));
  } catch (e) {
    console.warn('[blob-storage] deleteBlob failed:', getErrorMessage(e, e));
    if (options.throwOnError) throw e;
  }
}

export async function getBlobKeys(): Promise<string[]> {
  if (!_idbAvailable) return [];
  const db = await _openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.getAllKeys();
    req.onsuccess = () => resolve((req.result || []).filter(key => typeof key === 'string'));
    req.onerror = () => reject(req.error);
  });
}

// Sum of stored blob sizes — for diagnostics. Walks all keys.
export async function getBlobStorageSize(): Promise<number> {
  if (!_idbAvailable) return 0;
  try {
    const db = await _openDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll() as IDBRequest<unknown[]>;
      req.onsuccess = () => {
        let total = 0;
        for (const v of req.result || []) {
          if (typeof v === 'string') total += v.length;
          else if (v && typeof (v as { byteLength?: unknown }).byteLength === 'number') total += (v as { byteLength: number }).byteLength;
        }
        resolve(total);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return 0;
  }
}

// Detect which keys should be backed by IDB (vs localStorage).
// Currently: any `*-imported` profile blob and its corrupt-recovery copy.
// Also routed: the legacy pre-profile `labcharts-imported` key from very old
// installs (handled by the same suffix match).
export function shouldUseBlob(key: unknown): boolean {
  return _idbAvailable
    && typeof key === 'string'
    && (key.endsWith('-imported') || key.endsWith('-imported-corrupt') || /^labcharts-.+-(?:agent-draft-claims|persona-transaction)$/.test(key));
}
