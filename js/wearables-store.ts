// wearables-store.js — L1 IndexedDB for raw wearable daily rows
//
// Per-profile database so wearable history doesn't leak across profiles.
// Stays on-device only; never syncs. L2 summary (in importedData) is what
// ships to Evolu.
//
// Row schema (canonical; any adapter normalizes into this shape on write):
//   { source, date, importedAt,
//     hrv_rmssd, rhr, sleep_score, readiness_score,
//     spo2_avg, body_temp_delta, glucose_avg,
//     _raw?: { /* optional debug stash */ } }
//
// Compound key [source, date] — multiple sources coexist per day (Oura +
// WHOOP + Apple Health on the same 2026-04-22 is three distinct rows).

import { transactionCompletion as txPromise } from './transaction-completion.js';
import type { DeviceLocalEnvelope, PassphraseEnvelope, StoredWearableRow, WearableDeleteOptions, WearablesStoreCryptoDeps, WearableVersionGuard } from './wearable-storage-types.js';

import { WITHINGS_MEASUREMENT_VERSION, WITHINGS_RECLASSIFIED_METRICS } from './withings-measurement-version.js';
import { queueManualRowWrite } from './wearables-manual-lock.js';

const DB_PREFIX = 'labcharts-wearables-';
const DB_VERSION = 1;
const STORE_DAILY = 'daily-metrics';
const STORE_META = 'meta';
const DEVICE_LOCAL_KEY_META = 'credential-vault-key:v1';
const ALWAYS_DEVICE_ENCRYPTED_SOURCES = new Set(['google_health', 'whoop']);
const deviceLocalEncoder = new TextEncoder();
const deviceLocalDecoder = new TextDecoder();

const _dbPromises = new Map<string, Promise<IDBDatabase>>();

const wearablesStoreCryptoDeps: WearablesStoreCryptoDeps = {
  getEncryptionEnabled: () => {
    try { return localStorage.getItem('labcharts-encryption-enabled') === 'true'; } catch { return false; }
  },
  encryptObject: async () => null,
  isEncryptedObject: value => !!(value && typeof value === 'object' && (value as PassphraseEnvelope)._enc === 'v1'),
  decryptObject: async () => null,
};

export function configureWearablesStoreCrypto(deps: Partial<WearablesStoreCryptoDeps> = {}) {
  const previous = { ...wearablesStoreCryptoDeps };
  if (typeof deps.getEncryptionEnabled === 'function') wearablesStoreCryptoDeps.getEncryptionEnabled = deps.getEncryptionEnabled;
  if (typeof deps.encryptObject === 'function') wearablesStoreCryptoDeps.encryptObject = deps.encryptObject;
  if (typeof deps.isEncryptedObject === 'function') wearablesStoreCryptoDeps.isEncryptedObject = deps.isEncryptedObject;
  if (typeof deps.decryptObject === 'function') wearablesStoreCryptoDeps.decryptObject = deps.decryptObject;
  return previous;
}

function isDeviceLocalAesKey(value: unknown): value is CryptoKey {
  return !!(value
    && typeof value === 'object'
    && (value as Partial<CryptoKey>).type === 'secret'
    && (value as Partial<CryptoKey>).algorithm?.name === 'AES-GCM');
}

const _deviceLocalKeyQueues = new Map<string, Promise<unknown>>();
async function withDeviceLocalKeyLock<T>(profileId: string, callback: () => T | PromiseLike<T>): Promise<T> {
  const run = () => {
    const locks = globalThis.navigator?.locks;
    if (locks && typeof locks.request === 'function') {
      return locks.request(`getbased-wearable-device-key:${profileId}`, { mode: 'exclusive' }, callback);
    }
    return Promise.resolve().then(callback);
  };
  const previous = _deviceLocalKeyQueues.get(profileId) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(run);
  _deviceLocalKeyQueues.set(profileId, next);
  try {
    return await next;
  } finally {
    if (_deviceLocalKeyQueues.get(profileId) === next) _deviceLocalKeyQueues.delete(profileId);
  }
}

async function getOrCreateDeviceLocalKey(profileId: string) {
  return withDeviceLocalKeyLock(profileId, async () => {
    const existing = await getMeta(profileId, DEVICE_LOCAL_KEY_META);
    if (isDeviceLocalAesKey(existing)) return existing;
    if (!globalThis.crypto?.subtle) throw new Error('Secure browser storage is unavailable.');
    const key = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
    await setMeta(profileId, DEVICE_LOCAL_KEY_META, key);
    return key;
  });
}

// Always-on, device-local encryption used for restricted provider data and all
// wearable credentials. The non-extractable key remains in this profile's
// wearable IndexedDB and is deliberately excluded from backup/sync paths.
export async function encryptWearableDeviceLocalValue(profileId: string, value: unknown): Promise<DeviceLocalEnvelope> {
  const key = await getOrCreateDeviceLocalKey(profileId);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = deviceLocalEncoder.encode(JSON.stringify(value));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
  return { version: 1, iv, ciphertext };
}

export async function decryptWearableDeviceLocalValue(profileId: string, envelope: DeviceLocalEnvelope | null | undefined): Promise<Record<string, unknown> | null> {
  if (envelope?.version !== 1 || !envelope.iv || !envelope.ciphertext) return null;
  const key = await getMeta(profileId, DEVICE_LOCAL_KEY_META);
  if (!isDeviceLocalAesKey(key)) return null;
  try {
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: envelope.iv },
      key,
      envelope.ciphertext,
    );
    const parsed: unknown = JSON.parse(deviceLocalDecoder.decode(plaintext));
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function dbNameFor(profileId?: string | null) {
  // Fall back to 'default' so a missing profile id still gets a valid db name.
  return DB_PREFIX + (profileId || 'default');
}

export function openWearablesDB(profileId?: string | null) {
  const name = dbNameFor(profileId);
  if (_dbPromises.has(name)) return _dbPromises.get(name)!;
  const p = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB not available'));
      return;
    }
    const req = indexedDB.open(name, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_DAILY)) {
        const store = db.createObjectStore(STORE_DAILY, { keyPath: ['source', 'date'] });
        store.createIndex('by_source', 'source', { unique: false });
        store.createIndex('by_date', 'date', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'k' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); resetWearablesDB(profileId); };
      resolve(db);
    };
    req.onerror = () => { _dbPromises.delete(name); reject(req.error); };
  });
  _dbPromises.set(name, p);
  return p;
}

// Evict the cached promise so a subsequent open reconnects — useful after
// close() or when Safari evicts storage.
export function resetWearablesDB(profileId?: string | null) {
  _dbPromises.delete(dbNameFor(profileId));
}

// ─────────────────────────────────────────────────────────
// Row CRUD
// ─────────────────────────────────────────────────────────


// Field-level AES-GCM envelope around the non-key fields of an L1 row when
// encryption-at-rest is enabled. Compound key fields (`source`, `date`) stay
// plaintext so IDB cursors / range queries still work. The envelope replaces
// every other field with `{ source, date, _payload: { _enc:'v1', iv, ct }}`.
//
// When encryption is OFF, returns the row as-is — same plaintext shape as
// pre-v1.29.0. When encryption is ON but the session is LOCKED (key cleared
// after passphrase prompt dismiss / lock timeout), THROWS rather than
// silently degrading the at-rest guarantee. Callers can catch and queue
// the write; better than landing cleartext rows in an "encrypted at rest"
// IDB without telling anyone.
async function _encryptRowIfEnabled(row: StoredWearableRow): Promise<StoredWearableRow> {
  if (!wearablesStoreCryptoDeps.getEncryptionEnabled()) return row;
  // Already-encrypted rows (e.g. from a backup-restore RAW path) pass through
  // untouched. Note: when encryption is OFF we DON'T hit this branch because
  // we returned above; that scenario goes through the RAW upsert API
  // (upsertDailyBatchRaw) which doesn't call this helper.
  const { source, date, _payload, ...rest } = row;
  if (_payload?._enc === 'v1') return row;
  const env = await wearablesStoreCryptoDeps.encryptObject(rest);
  if (!env) {
    // Encryption-on but session locked (or unavailable). Refuse rather than
    // silently writing cleartext. The error propagates up to the adapter
    // sync orchestrator, which logs + shows a toast asking the user to
    // unlock. Better than silent downgrade.
    const e: Error & { code?: string } = new Error('Wearable storage is encrypted; unlock with your passphrase before syncing.');
    e.code = 'session-locked';
    throw e;
  }
  return { source, date, _payload: env };
}

async function _prepareRowForStorage(profileId: string, row: StoredWearableRow): Promise<StoredWearableRow> {
  let prepared = row;
  if (ALWAYS_DEVICE_ENCRYPTED_SOURCES.has(row?.source) && !row?._devicePayload) {
    const { source, date, _payload, ...rest } = row;
    // A user-passphrase envelope is already encrypted. Preserve it when it
    // arrives through restore; it can be converted to a device envelope after
    // the user unlocks it, without ever landing plaintext in IndexedDB.
    if (_payload) return row;
    prepared = {
      source,
      date,
      _devicePayload: await encryptWearableDeviceLocalValue(profileId, rest),
    };
  }
  // When the user also enables passphrase encryption, it becomes an outer
  // envelope around the always-on device envelope. Disabling the passphrase
  // therefore never downgrades restricted provider rows to plaintext.
  return _encryptRowIfEnabled(prepared);
}

async function _decryptRowIfWrapped(profileId: string, row: StoredWearableRow | null): Promise<StoredWearableRow | null> {
  if (!row) return row;
  let unwrapped = row;
  if (row._payload) {
    if (!wearablesStoreCryptoDeps.isEncryptedObject(row._payload)) return null;
    const decrypted = await wearablesStoreCryptoDeps.decryptObject(row._payload).catch(() => null);
    if (!decrypted) return null;
    unwrapped = { source: row.source, date: row.date, ...decrypted };
  }

  if (unwrapped._devicePayload) {
    const decrypted = await decryptWearableDeviceLocalValue(profileId, unwrapped._devicePayload);
    if (!decrypted) return null;
    return { source: unwrapped.source, date: unwrapped.date, ...decrypted };
  }

  // Session locked / corrupt → return null. Earlier we returned the
  // wrapped row, but downstream consumers (`_mergeManualRow`,
  // `upsertDailyBatch`'s read-modify-write) would spread `_payload` into
  // a "merged" row and then `_encryptRowIfEnabled` re-wrapped it,
  // producing nested envelopes that `isEncryptedObject` couldn't detect
  // on the next read. Returning null forces callers to treat the row as
  // unreadable, which is the honest semantic when the session is locked.
  if (unwrapped.source === 'withings' && unwrapped.withingsMeasurementVersion !== WITHINGS_MEASUREMENT_VERSION) {
    for (const metric of WITHINGS_RECLASSIFIED_METRICS) delete unwrapped[metric];
  }
  return unwrapped;
}

export async function upsertDaily(profileId: string, row: StoredWearableRow) {
  if (!row || !row.source || !row.date) throw new Error('upsertDaily requires {source, date}');
  const stamped = { importedAt: Date.now(), ...row };
  const towrite = await _prepareRowForStorage(profileId, stamped);
  const db = await openWearablesDB(profileId);
  const tx = db.transaction(STORE_DAILY, 'readwrite');
  tx.objectStore(STORE_DAILY).put(towrite);
  return txPromise(tx);
}

// Remove a single row by compound key. Used by deleteManualMetric when
// the last metric field on a row is cleared — otherwise stub rows pile up
// in IDB and sources.coverageDays over-counts. Idempotent (silent on
// missing key).
export async function deleteDaily(profileId: string, source: string, date: string) {
  const db = await openWearablesDB(profileId);
  const tx = db.transaction(STORE_DAILY, 'readwrite');
  tx.objectStore(STORE_DAILY).delete([source, date]);
  return txPromise(tx);
}

// Merge two canonical rows: incoming wins UNLESS its field is null/undefined,
// in which case the existing value survives. This is the central protection
// against partial-fetch overwrites — vendor adapters initialise every
// canonical field to null and only populate what came back, so a same-day
// re-sync that returns a subset (e.g. Withings `lastupdate` finds nothing
// new for weight but does for sleep) must not blank the fields it didn't
// fetch. Special-cased: `source`, `date`, `importedAt`, `tags` always come
// from the incoming row. Mirrors `_mergeManualRow` semantics.
function _mergeRow(existing: StoredWearableRow | null, incoming: StoredWearableRow): StoredWearableRow {
  if (!existing) return incoming;
  const out = { ...existing };
  for (const [k, v] of Object.entries(incoming)) {
    if (k === 'source' || k === 'date') { out[k] = v as string; continue; }
    if (k === 'importedAt') { out[k] = v as string; continue; }
    if (k === 'tags') { out[k] = v as string; continue; }
    if (v === null || v === undefined) continue; // preserve existing
    out[k] = v;
  }
  return out;
}

export async function upsertDailyBatch(profileId: string, rows: readonly (StoredWearableRow | null | undefined)[], versionGuard: WearableVersionGuard | null = null) {
  if (!rows || rows.length === 0) return false;
  const stamp = Date.now();
  const cleaned = rows.filter(r => r && r.source && r.date) as StoredWearableRow[];
  if (cleaned.length === 0) return false;
  const db = await openWearablesDB(profileId);

  // Phase 1 — read existing rows in a read tx. We can't await between
  // get() and put() inside a single tx (IDB auto-closes the tx on the
  // first microtask yield), so the read and decrypt happen first, then
  // a fresh write tx applies all merged puts in one shot. Race window:
  // a concurrent write between phases could be overwritten — acceptable
  // because (a) wearable syncs are serialized via _syncing/_pulling
  // guards upstream, (b) we're protecting against the much more common
  // partial-fetch overwrite.
  const existingRows = await new Promise<Map<string, StoredWearableRow>>((resolve, reject) => {
    const tx = db.transaction(STORE_DAILY, 'readonly');
    const store = tx.objectStore(STORE_DAILY);
    const out = new Map<string, StoredWearableRow>();
    let pending = cleaned.length;
    if (pending === 0) return resolve(out);
    for (const incoming of cleaned) {
      const req: IDBRequest<StoredWearableRow | undefined> = store.get([incoming.source, incoming.date]);
      req.onsuccess = () => {
        if (req.result) out.set(`${incoming.source}|${incoming.date}`, req.result);
        if (--pending === 0) resolve(out);
      };
      req.onerror = () => reject(req.error);
    }
  });

  // Decrypt existing rows + build merged payloads (await-friendly outside tx)
  const mergedByKey = new Map<string, StoredWearableRow>();
  for (const incoming of cleaned) {
    const key = `${incoming.source}|${incoming.date}`;
    const existing = mergedByKey.has(key) ? null : existingRows.get(key);
    const existingPlain = mergedByKey.has(key)
      ? mergedByKey.get(key)!
      : (existing ? await _decryptRowIfWrapped(profileId, existing) : null);
    const merged = _mergeRow(existingPlain, { importedAt: stamp, ...incoming });
    mergedByKey.set(key, merged);
  }
  const towrite: StoredWearableRow[] = [];
  for (const merged of mergedByKey.values()) {
    towrite.push(await _prepareRowForStorage(profileId, merged));
  }

  // Phase 2 — write all merged rows in a single fresh tx, no awaits. OAuth
  // adapters may supply a generation guard so disconnect and stale cross-tab
  // writes are ordered atomically even without Web Locks.
  const stores = versionGuard ? [STORE_DAILY, STORE_META] : STORE_DAILY;
  const tx = db.transaction(stores, 'readwrite');
  const done = txPromise(tx);
  const dailyStore = tx.objectStore(STORE_DAILY);
  let written = !versionGuard;
  const putRows = () => { for (const row of towrite) dailyStore.put(row); };
  if (versionGuard) {
    const request: IDBRequest<{ v?: unknown } | undefined> = tx.objectStore(STORE_META).get(versionGuard.versionKey);
    request.onsuccess = () => {
      const rawVersion = request.result?.v;
      const version = Number.isSafeInteger(rawVersion) ? rawVersion as number : 0;
      if (version !== versionGuard.expectedVersion) return;
      putRows();
      written = true;
    };
  } else {
    putRows();
  }
  await done;
  return written;
}

export async function getDaily(profileId: string, source: string, date: string) {
  const db = await openWearablesDB(profileId);
  const raw = await new Promise<StoredWearableRow | null>((resolve, reject) => {
    const tx = db.transaction(STORE_DAILY, 'readonly');
    const req: IDBRequest<StoredWearableRow | undefined> = tx.objectStore(STORE_DAILY).get([source, date]);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
  if (!raw) return null;
  if (ALWAYS_DEVICE_ENCRYPTED_SOURCES.has(source)) {
    await (await import('./wearables-whoop-storage.js')).migrateRestrictedProviderRows(
      profileId,
      source,
      { encryptWearableDeviceLocalValue, openWearablesDB },
    );
  }
  return _decryptRowIfWrapped(profileId, raw);
}

// One cursor implementation keeps raw backup and decrypted range boundaries aligned.
function readDailyRange(db: IDBDatabase, source: string, startDate: string, endDate: string) {
  return new Promise<StoredWearableRow[]>((resolve, reject) => {
    const tx = db.transaction(STORE_DAILY, 'readonly');
    const store = tx.objectStore(STORE_DAILY);
    const keyRange = IDBKeyRange.bound([source, startDate], [source, endDate]);
    const rows: StoredWearableRow[] = [];
    const req = store.openCursor(keyRange);
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) { rows.push(cursor.value); cursor.continue(); }
      else resolve(rows);
    };
    req.onerror = () => reject(req.error);
  });
}

// Raw range read — returns rows AS STORED in IDB without decrypt. Used by
// the backup snapshot path so encrypted rows survive the round-trip
// AS-WRAPPERS instead of being decrypted into the snapshot in plaintext
// (which would silently downgrade the at-rest encryption guarantee).
export async function getDailyRangeRaw(profileId: string, source: string, startDate: string, endDate: string) {
  const db = await openWearablesDB(profileId);
  return readDailyRange(db, source, startDate, endDate);
}

export async function getAllDailyRaw(profileId: string) {
  const db = await openWearablesDB(profileId);
  return new Promise<StoredWearableRow[]>((resolve, reject) => {
    const tx = db.transaction(STORE_DAILY, 'readonly');
    const req: IDBRequest<StoredWearableRow[]> = tx.objectStore(STORE_DAILY).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

// Read all sources without returning encrypted envelopes or connection credentials.
export async function getDailyForReport(profileId: string, startDate: string | null = null, endDate: string | null = null) {
  const raw = (await getAllDailyRaw(profileId)).filter(row => (!startDate || row.date >= startDate) && (!endDate || row.date <= endDate));
  const rows = await Promise.all(raw.map(row => _decryptRowIfWrapped(profileId, row)));
  return { rows: rows.filter(Boolean) as StoredWearableRow[], unavailable: rows.filter(row => !row).length };
}

// Raw write — accepts rows AS-IS without re-encrypting. Used by the
// backup-restore path so wrapped rows go back into IDB untouched. Restricted
// provider sources are excluded because their device key never leaves the
// source device.
export async function upsertDailyBatchRaw(profileId: string, rows: readonly (StoredWearableRow | null | undefined)[]) {
  if (!rows || rows.length === 0) return;
  const write = async () => {
    const db = await openWearablesDB(profileId);
    const tx = db.transaction(STORE_DAILY, 'readwrite');
    const store = tx.objectStore(STORE_DAILY);
    for (const row of rows) {
      if (!row || !row.source || !row.date) continue;
      if (ALWAYS_DEVICE_ENCRYPTED_SOURCES.has(row.source) && !row._devicePayload && !row._payload) continue;
      store.put(row);
    }
    return txPromise(tx);
  };
  // Restore and encryption migration replace raw rows intentionally. Serialize
  // manual batches with live read/modify/write operations so a mid-read restore
  // cannot be silently overwritten by a patch computed from an older row.
  return rows.some(row => row?.source === 'manual')
    ? queueManualRowWrite(profileId, write) : write();
}

/** A full restore replaces transportable rows. Device-key-only sources stay on their owning device. */
export async function replaceWearableBackupRows(profileId: string, sources: readonly string[], rows: StoredWearableRow[]) {
  await queueManualRowWrite(profileId, async () => {
    const db = await openWearablesDB(profileId);
    const tx = db.transaction(STORE_DAILY, 'readwrite');
    const done = txPromise(tx);
    try {
      const store = tx.objectStore(STORE_DAILY);
      for (const source of sources) store.delete(IDBKeyRange.bound([source], [source, []]));
      for (const row of rows) store.put(row);
    } catch (error) {
      tx.abort(); await done.catch(() => {}); throw error;
    }
    await done;
  });
}

// Inclusive range query for ONE source. ISO dates; lexicographic order matches
// chronological because format is YYYY-MM-DD.
export async function getDailyRange(profileId: string, source: string, startDate: string, endDate: string) {
  const db = await openWearablesDB(profileId);
  const raws = await readDailyRange(db, source, startDate, endDate);
  // Upgrade legacy restricted-provider rows before returning their plaintext
  // view. Plaintext rows from unrestricted sources pass through untouched;
  // encrypted rows unwrap. Any single-row decrypt failure (session locked / corrupt)
  // returns null from _decryptRowIfWrapped — drop those rows from the
  // range rather than passing them through, since downstream consumers
  // can't render a wrapped row safely.
  if (ALWAYS_DEVICE_ENCRYPTED_SOURCES.has(source)) {
    await (await import('./wearables-whoop-storage.js')).migrateRestrictedProviderRows(
      profileId,
      source,
      { encryptWearableDeviceLocalValue, openWearablesDB },
    );
  }
  const decrypted = await Promise.all(raws.map(r => _decryptRowIfWrapped(profileId, r)));
  return decrypted.filter(r => r !== null);
}

// Count rows for a given source (fast sanity check, also used by Safari-eviction recovery).
export async function countSource(profileId: string, source: string) {
  const db = await openWearablesDB(profileId);
  return new Promise<number>((resolve, reject) => {
    const tx = db.transaction(STORE_DAILY, 'readonly');
    const idx = tx.objectStore(STORE_DAILY).index('by_source');
    const req = idx.count(IDBKeyRange.only(source));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// Wipe every row for a source — used by "disconnect wearable" action.
export async function clearSource(profileId: string, source: string) {
  const db = await openWearablesDB(profileId);
  const tx = db.transaction(STORE_DAILY, 'readwrite');
  const idx = tx.objectStore(STORE_DAILY).index('by_source');
  const req = idx.openCursor(IDBKeyRange.only(source));
  req.onsuccess = () => {
    const c = req.result;
    if (c) { c.delete(); c.continue(); }
  };
  return txPromise(tx);
}

// ─────────────────────────────────────────────────────────
// Meta KV (last-sync cursors, token fingerprints, one-off flags)
// ─────────────────────────────────────────────────────────

export async function getMeta<T = unknown>(profileId: string, key: string) {
  const db = await openWearablesDB(profileId);
  const tx = db.transaction(STORE_META, 'readonly');
  const done = txPromise(tx);
  const value = await new Promise<T | null>((resolve, reject) => {
    const req: IDBRequest<{ v: T } | undefined> = tx.objectStore(STORE_META).get(key);
    req.onsuccess = () => resolve(req.result ? req.result.v : null);
    req.onerror = () => reject(req.error);
  });
  await done;
  return value;
}

export async function setMeta(profileId: string, key: string, value: unknown) {
  const db = await openWearablesDB(profileId);
  const tx = db.transaction(STORE_META, 'readwrite');
  tx.objectStore(STORE_META).put({ k: key, v: value, updatedAt: Date.now() });
  return txPromise(tx);
}

export async function deleteMeta(profileId: string, key: string) {
  const db = await openWearablesDB(profileId);
  const tx = db.transaction(STORE_META, 'readwrite');
  tx.objectStore(STORE_META).delete(key);
  return txPromise(tx);
}

// Version-guarded meta operations use one IndexedDB transaction so separate
// tabs remain ordered even when the Web Locks API is unavailable.
export async function getMetaVersioned<T = unknown>(profileId: string, key: string, versionKey: string) {
  const db = await openWearablesDB(profileId);
  const tx = db.transaction(STORE_META, 'readonly');
  const done = txPromise(tx);
  const store = tx.objectStore(STORE_META);
  const read = <V = unknown>(request: IDBRequest<{ v?: V } | undefined>) => new Promise<V | null>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result?.v ?? null);
    request.onerror = () => reject(request.error);
  });
  const [value, rawVersion] = await Promise.all([read<T>(store.get(key)), read(store.get(versionKey))]);
  await done;
  return { value, version: Number.isSafeInteger(rawVersion) ? rawVersion as number : 0 };
}

export async function setMetaVersioned(profileId: string, key: string, value: unknown, versionKey: string, expectedVersion: number | null = null) {
  const db = await openWearablesDB(profileId);
  const tx = db.transaction(STORE_META, 'readwrite');
  const done = txPromise(tx);
  const store = tx.objectStore(STORE_META);
  let saved = false;
  let version = 0;
  const request: IDBRequest<{ v?: unknown } | undefined> = store.get(versionKey);
  request.onsuccess = () => {
    const rawVersion = request.result?.v;
    version = Number.isSafeInteger(rawVersion) ? rawVersion as number : 0;
    if (expectedVersion !== null && version !== expectedVersion) return;
    store.put({ k: key, v: value, updatedAt: Date.now() });
    saved = true;
  };
  await done;
  return { saved, version };
}

/**
 * Atomically revoke a versioned record and, when requested, purge all daily
 * rows and extra metadata owned by the same source. Sharing one transaction
 * with guarded restricted-provider writes means either the stale write lands first
 * and is then deleted, or the version bump lands first and rejects it.
 *
 */
export async function bumpMetaVersionAndDelete(profileId: string, key: string, versionKey: string, options: WearableDeleteOptions = {}) {
  const db = await openWearablesDB(profileId);
  const source = options.source || null;
  const tx = db.transaction(source ? [STORE_META, STORE_DAILY] : STORE_META, 'readwrite');
  const done = txPromise(tx);
  const store = tx.objectStore(STORE_META);
  let version = 1;
  const request: IDBRequest<{ v?: unknown } | undefined> = store.get(versionKey);
  request.onsuccess = () => {
    const rawVersion = request.result?.v;
    version = (Number.isSafeInteger(rawVersion) ? rawVersion as number : 0) + 1;
    store.put({ k: versionKey, v: version, updatedAt: Date.now() });
    store.delete(key);
    for (const metaKey of options.metaKeys || []) store.delete(metaKey);
    for (const [metaKey, value] of Object.entries(options.metaWrites || {})) {
      store.put({ k: metaKey, v: value, updatedAt: Date.now() });
    }
    if (source) {
      const cursorRequest = tx.objectStore(STORE_DAILY)
        .index('by_source')
        .openCursor(IDBKeyRange.only(source));
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result;
        if (cursor) { cursor.delete(); cursor.continue(); }
      };
    }
  };
  await done;
  return version;
}

// Delete the entire wearable database for this profile — used by the nuke
// path in Settings → Data and by deleteProfile.
export async function deleteWearablesDB(profileId?: string | null) {
  // Close the cached connection first — a held-open connection blocks
  // indexedDB.deleteDatabase. Without this, the delete fires `onblocked`
  // and the actual disk-level removal waits until every tab closes.
  const name = dbNameFor(profileId);
  const cached = _dbPromises.get(name);
  if (cached) {
    try { (await cached)?.close?.(); } catch { /* connection might be in error state */ }
  }
  resetWearablesDB(profileId);
  const deleted = new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase(name);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('Wearable data deletion is blocked by another open tab.'));
  });
  return deleted;
}
