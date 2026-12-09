import { readNutritionMealRows, unwrapNutritionEnvelope, wrapNutritionEnvelope } from './nutrition-store-reads.js';
import { queueNutritionOperation } from './nutrition-operation-lock.js';
import type { ProfileData } from '../types/app-state.js';
import type { StoredNutritionMeal } from './nutrition-sync-sanitize.js';
import type { DeviceLocalEnvelope, PassphraseEnvelope } from './wearable-storage-types.js';

// Storage readers retain opaque extensions; these fields are not validation results.
type MealReader = Record<string, unknown> & { id?: unknown; eatenAt?: unknown; updatedAt?: unknown; createdAt?: unknown };
type NormalizedMeal = MealReader & { id: string; eatenAt: string; updatedAt: string };
type MealEnvelope = Partial<DeviceLocalEnvelope> | PassphraseEnvelope | null | undefined;
type StoredMealRow = MealReader & { _devicePayload?: MealEnvelope };
type NutritionSurface = Parameters<typeof mergeNutritionOperationSurface>[1];
type NutritionProfile = Omit<NutritionSurface, 'nutritionMeals'> & Partial<Pick<ProfileData, 'nutritionMeals'>> & {
  wearableSummary?: { metrics?: Record<string, { primarySource?: string } | null>; sources?: Record<string, unknown> } | null;
  wearableConnections?: Record<string, { lastSyncAt?: unknown } | null> | null;
  [key: string]: unknown;
};
type SummaryReader = Record<string, unknown> & { windows?: { d7?: unknown } | null; totalMeals?: unknown };
type ListMealOptions = { since?: unknown; limit?: unknown };
type ArchiveReader = { version?: unknown; meals?: unknown };

// nutrition-store.js — encrypted local cache for cross-device meal records.
//
// Reviewed meal data and 240px thumbnails are mirrored into importedData for
// encrypted cross-device sync. Full-size uploads exist only in memory while an
// AI request is being prepared and are stripped again at this storage boundary.
// A non-extractable AES key encrypts every local cached meal payload.


import { state } from './state.js';
import { computeNutritionSummary, mergeNutritionOperationSurface, NUTRITION_SUMMARY_VERSION } from './nutrition-summary.js';
import { getDailyRange } from './wearables-store.js';
import { clearTombstone, recordTombstone } from './data-merge.js';
import { sanitizeNutritionMeal, validateNutritionArchiveMeals } from './nutrition-sync-sanitize.js';
import { requestPersistentNutritionStorage } from './nutrition-storage-permission.js';
import { isPublicDemoMode, isPublicDemoSeeding, notifyPublicDemoBlocked } from './public-demo-mode.js';
const demoWriteBlocked = (label: string) => isPublicDemoMode() && !isPublicDemoSeeding() ? (notifyPublicDemoBlocked(label), true) : false;
export { requestPersistentNutritionStorage } from './nutrition-storage-permission.js';

export { sanitizeNutritionMeal } from './nutrition-sync-sanitize.js';

const DB_PREFIX = 'getbased-nutrition-';
const DB_VERSION = 3;
const STORE_MEALS = 'meals';
const STORE_META = 'meta';
const LEGACY_STORE_FOODS = 'food-cache';
const DEVICE_KEY_META = 'meal-device-key:v1';
const SUMMARY_META = 'nutrition-summary:v1';
const COMPARISON_META = 'nutrition-comparison:v1';
const PROFILE_SYNC_INITIALIZED_META = 'nutrition-profile-sync-initialized:v1';
const TOMBSTONE_KEYS = ['_deleted', '_deletedAt', '_deletedClearedAt'] as const;

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const dbPromises = new Map<string, Promise<IDBDatabase>>();
const blockedOpens = new Map<string, Promise<IDBDatabase>>(); // Retain uncancellable native upgrades.

function localDay(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function sleepCandidateSources(importedData: NutritionProfile = state.importedData) {
  const metrics = importedData?.wearableSummary?.metrics || {};
  const preferred = metrics.sleep_total_min?.primarySource || metrics.sleep_score?.primarySource || '';
  const connected = Object.keys(importedData?.wearableSummary?.sources || {});
  return [...new Set([preferred, ...connected, 'oura'].filter(Boolean))];
}

export async function loadLocalSleepIntervals(profileId: string, {
  days = 100,
  now = new Date(),
  importedData = state.importedData,
}: { days?: unknown; now?: Date; importedData?: NutritionProfile } = {}) {
  const end = new Date(now);
  const start = new Date(now);
  start.setDate(start.getDate() - Math.max(7, Number(days) || 100));
  for (const source of sleepCandidateSources(importedData)) {
    const rows = await getDailyRange(profileId, source, localDay(start), localDay(end)).catch(() => []);
        const intervals = rows.flatMap(row => row?.sleep_start_at && row?.sleep_end_at ? [{
      source,
      sleepStart: row.sleep_start_at,
      sleepEnd: row.sleep_end_at,
    }] : []);
    if (intervals.length) return intervals;
  }
  return [];
}

export class NutritionStorageIntegrityError extends Error {
  constructor(message = 'A stored meal could not be decrypted. The local meal database may be damaged or its device key may be unavailable.') {
    super(message);
    this.name = 'NutritionStorageIntegrityError';
  }
}

function normalizeProfileId(profileId: unknown) {
  return String(profileId || 'default').replace(/[^a-z0-9_-]/gi, '').slice(0, 128) || 'default';
}

function databaseName(profileId: unknown) {
  return DB_PREFIX + normalizeProfileId(profileId);
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(undefined);
    tx.onerror = () => reject(tx.error || new Error('Nutrition storage transaction failed.'));
    tx.onabort = () => reject(tx.error || new Error('Nutrition storage transaction was aborted.'));
  });
}

export function openNutritionDB(profileId?: unknown) {
  const normalized = normalizeProfileId(profileId);
  const name = databaseName(normalized);
  if (blockedOpens.has(name)) return blockedOpens.get(name)!;
  if (dbPromises.has(name)) return dbPromises.get(name)!;
  const promise = new Promise<IDBDatabase>((resolve, reject) => {
    let blocked = false;
    if (typeof indexedDB === 'undefined') {
      reject(new Error('Secure meal storage is unavailable in this browser.'));
      return;
    }
    const request = indexedDB.open(name, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_MEALS)) {
        const meals = db.createObjectStore(STORE_MEALS, { keyPath: 'id' });
        meals.createIndex('by_eaten_at', 'eatenAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'k' });
      }
      if (db.objectStoreNames.contains(LEGACY_STORE_FOODS)) {
        db.deleteObjectStore(LEGACY_STORE_FOODS);
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) { db.close(); blockedOpens.delete(name); if (dbPromises.get(name) === promise) dbPromises.delete(name); return; }
      db.onversionchange = () => {
        db.close();
        if (dbPromises.get(name) === promise) resetNutritionDB(normalized);
      };
      resolve(db);
    };
    request.onblocked = () => {
      blocked = true; blockedOpens.set(name, promise);
      reject(new Error('Meal storage is blocked by another open tab.'));
    };
    request.onerror = () => {
      blockedOpens.delete(name); if (dbPromises.get(name) === promise) dbPromises.delete(name);
      reject(request.error || new Error('Secure meal storage could not be opened.'));
    };
  });
  dbPromises.set(name, promise);
  return promise;
}

export function resetNutritionDB(profileId: unknown) {
  const name = databaseName(profileId);
  const cached = dbPromises.get(name);
  dbPromises.delete(name);
  cached?.then(db => db?.close?.()).catch(() => {});
}

function isAesKey(value: unknown): value is CryptoKey {
  return !!(value
    && typeof value === 'object'
    && (value as Partial<CryptoKey>).type === 'secret'
    && (value as Partial<CryptoKey>).algorithm?.name === 'AES-GCM');
}

async function readMeta(profileId: unknown, key: string): Promise<unknown> {
  const db = (await openNutritionDB(profileId));
  return new Promise((resolve, reject) => {
    const request = db.transaction(STORE_META, 'readonly').objectStore(STORE_META).get(key);
    request.onsuccess = () => resolve(request.result?.value ?? null);
    request.onerror = () => reject(request.error);
  });
}

async function writeMeta(profileId: unknown, key: string, value: unknown) {
  const db = (await openNutritionDB(profileId));
  const tx = db.transaction(STORE_META, 'readwrite');
  tx.objectStore(STORE_META).put({ k: key, value });
  await transactionDone(tx);
}

async function deleteMeta(profileId: unknown, key: string) {
  const db = (await openNutritionDB(profileId));
  const tx = db.transaction(STORE_META, 'readwrite');
  tx.objectStore(STORE_META).delete(key);
  await transactionDone(tx);
}

async function claimDeviceKey(profileId: unknown, candidate: CryptoKey): Promise<CryptoKey> {
  const db = (await openNutritionDB(profileId));
  const tx = db.transaction(STORE_META, 'readwrite');
  const store = tx.objectStore(STORE_META);
  const request = store.get(DEVICE_KEY_META);
  let selected = candidate;
  return new Promise((resolve, reject) => {
    request.onsuccess = () => {
      const existing = request.result?.value;
      if (isAesKey(existing)) selected = existing;
      else store.put({ k: DEVICE_KEY_META, value: candidate });
    };
    request.onerror = () => reject(request.error || new Error('The meal encryption key could not be read.'));
    tx.oncomplete = () => resolve(selected);
    tx.onerror = () => reject(tx.error || new Error('The meal encryption key could not be stored.'));
    tx.onabort = () => reject(tx.error || new Error('The meal encryption key transaction was aborted.'));
  });
}

async function getOrCreateDeviceKey(profileId: unknown) {
  const existing = await readMeta(profileId, DEVICE_KEY_META);
  if (isAesKey(existing)) return existing;
  if (!globalThis.crypto?.subtle) {
    throw new Error('Secure browser encryption is unavailable. No meal was saved.');
  }
  const candidate = await globalThis.crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
  // IndexedDB read/write transactions are serialized. Rechecking and
  // claiming the key inside one transaction prevents two first-save tabs
  // from encrypting records with different keys when Web Locks is absent.
  return claimDeviceKey(profileId, candidate);
}

async function encryptPayload(profileId: unknown, value: unknown) {
  const key = await getOrCreateDeviceKey(profileId);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const plaintext = encoder.encode(JSON.stringify(value));
  const ciphertext = await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
  return wrapNutritionEnvelope({ version: 1, iv, ciphertext });
}

async function decryptPayload(profileId: unknown, rawEnvelope: MealEnvelope, readKey?: () => Promise<unknown>): Promise<Record<string, unknown> | null> {
  const envelope = await unwrapNutritionEnvelope(rawEnvelope);
  if (envelope?.version !== 1 || !envelope.iv || !envelope.ciphertext) return null;
  const key = await (readKey ? readKey() : readMeta(profileId, DEVICE_KEY_META));
  if (!isAesKey(key)) return null;
  try {
    const plaintext = await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: envelope.iv },
      key,
      envelope.ciphertext,
    );
    const parsed: unknown = JSON.parse(decoder.decode(plaintext));
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function createMealId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  return `meal-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeMeal(meal: unknown, { preserveUpdatedAt = false } = {}): NormalizedMeal {
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const sanitized = (sanitizeNutritionMeal(meal) as MealReader | null | undefined);
  const eatenAt = new Date((sanitized?.eatenAt || now) as string | number);
  if (!Number.isFinite(eatenAt.getTime())) throw new Error('A valid meal date is required.');
  const suppliedUpdatedAt = new Date((sanitized?.updatedAt || '') as string | number);
  const suppliedMs = suppliedUpdatedAt.getTime();
  const validSuppliedMs = Number.isFinite(suppliedMs) && suppliedMs >= 0 && suppliedMs < Date.UTC(2100, 0, 1);
  const updatedAt = preserveUpdatedAt && validSuppliedMs
    ? suppliedUpdatedAt.toISOString()
    : new Date(validSuppliedMs ? Math.max(nowMs, suppliedMs + 1) : nowMs).toISOString();
  return {
    ...sanitized,
    id: String(sanitized?.id || createMealId()),
    eatenAt: eatenAt.toISOString(),
    createdAt: sanitized?.createdAt || now,
    updatedAt,
    reviewed: sanitized?.reviewed !== false,
  };
}

export async function putNutritionMeal(profileId: unknown, meal: unknown, options = {}) {
  if (demoWriteBlocked('Saving meals')) throw new Error('Saving meals is disabled in the public demo.');
  const normalized = normalizeMeal(meal, options);
  const { id, eatenAt, updatedAt, ...payload } = normalized;
  const encrypted = await encryptPayload(profileId, payload);
  const db = (await openNutritionDB(profileId));
  const tx = db.transaction(STORE_MEALS, 'readwrite');
  tx.objectStore(STORE_MEALS).put({ id, eatenAt, updatedAt, _devicePayload: encrypted });
  await transactionDone(tx);
  return normalized;
}

async function decryptStoredMeal(profileId: unknown, row: StoredMealRow, readKey?: () => Promise<unknown>): Promise<MealReader> {
  if (!row?._devicePayload) throw new NutritionStorageIntegrityError('A stored meal is missing its encrypted payload.');
  const payload = await decryptPayload(profileId, row._devicePayload, readKey);
  if (!payload) throw new NutritionStorageIntegrityError();
  return { id: row.id, eatenAt: row.eatenAt, updatedAt: row.updatedAt, ...payload };
}

export async function getNutritionMeal(profileId: unknown, id: unknown) {
  const db = (await openNutritionDB(profileId));
  const row = await new Promise<StoredMealRow | null>((resolve, reject) => {
    const request = db.transaction(STORE_MEALS, 'readonly').objectStore(STORE_MEALS).get(String(id || ''));
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
  return row ? decryptStoredMeal(profileId, row) : null;
}

export async function listNutritionMeals(profileId: unknown, { since = null, limit = 500 }: ListMealOptions = {}) {
  const db = (await openNutritionDB(profileId));
  const rows = await readNutritionMealRows<StoredMealRow>(db, {since, limit});
  let key: Promise<unknown> | undefined;
  const readKey = typeof profileId === 'string' && profileId.length > 0
    ? () => key ??= readMeta(profileId, DEVICE_KEY_META) : undefined;
  return Promise.all(rows.map(row => decryptStoredMeal(profileId, row, readKey)));
}

export async function deleteNutritionMeal(profileId: unknown, id: unknown) {
  if (demoWriteBlocked('Deleting meals')) return;
  const db = (await openNutritionDB(profileId));
  const tx = db.transaction(STORE_MEALS, 'readwrite');
  tx.objectStore(STORE_MEALS).delete(String(id || ''));
  await transactionDone(tx);
}

export async function clearNutritionMeals(profileId: unknown) {
  if (demoWriteBlocked('Clearing meals')) return;
  const db = (await openNutritionDB(profileId));
  const tx = db.transaction(STORE_MEALS, 'readwrite');
  tx.objectStore(STORE_MEALS).clear();
  await transactionDone(tx);
}

export async function setLocalNutritionSummary(profileId: unknown, summary: unknown) {
  const encrypted = await encryptPayload(profileId, summary || null);
  await writeMeta(profileId, SUMMARY_META, encrypted);
}

export async function getLocalNutritionSummary(profileId: unknown): Promise<SummaryReader | null> {
  const encrypted = await readMeta(profileId, SUMMARY_META);
  if (!encrypted) return null;
  return decryptPayload(profileId, encrypted as MealEnvelope);
}

export function setLocalNutritionComparison<T>(profileId: unknown, comparison: T) {
  if (demoWriteBlocked('Saving nutrition comparisons')) return Promise.resolve(null);
  return queueNutritionOperation(String(profileId), async () => {
    if (comparison == null) {
      await deleteMeta(profileId, COMPARISON_META);
      return null;
    }
    const encrypted = await encryptPayload(profileId, comparison);
    await writeMeta(profileId, COMPARISON_META, encrypted);
    return comparison;
  });
}

export async function getLocalNutritionComparison(profileId: unknown) {
  const encrypted = await readMeta(profileId, COMPARISON_META);
  if (!encrypted) return null;
  return decryptPayload(profileId, encrypted as MealEnvelope);
}

export async function deleteNutritionDB(profileId: unknown): Promise<void> {
  if (demoWriteBlocked('Deleting nutrition data')) return;
  return queueNutritionOperation(String(profileId || ''), async () => {
    const name = databaseName(profileId);
    const cached = dbPromises.get(name);
    if (cached) {
      try { (await cached)?.close?.(); } catch {}
    }
    resetNutritionDB(profileId);
    if (typeof indexedDB === 'undefined') return;
    return new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => resolve(undefined);
      request.onerror = () => reject(request.error || new Error('Meal data could not be deleted.'));
      request.onblocked = () => reject(new Error('Meal data deletion is blocked by another open tab.'));
    });
  });
}

export async function buildNutritionArchive(profileId: unknown, canonicalData?: NutritionProfile | null) {
  let rawMeals: unknown[];
  if (Array.isArray(canonicalData?.nutritionMeals)) {
    const tombstones = new Set(Array.isArray(canonicalData._deleted?.nutritionMeals) ? canonicalData._deleted.nutritionMeals : []);
    rawMeals = canonicalNutritionMeals(canonicalData.nutritionMeals).filter(meal => !tombstones.has(meal.id));
  } else {
    rawMeals = await listNutritionMeals(profileId, { limit: 10000 });
  }
  const meals = (rawMeals.map(sanitizeNutritionMeal) as MealReader[]);
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    includesPhotos: meals.some(meal => Array.isArray(meal?.images) ? meal.images.length > 0 : !!meal?.image),
    meals,
  };
}

export async function restoreNutritionArchive(profileId: string, archive: ArchiveReader | null | undefined, options: { profileData?: NutritionProfile | null } = {}) {
  if (demoWriteBlocked('Importing nutrition data')) return 0;
  return queueNutritionOperation(profileId, () => restoreNutritionArchiveOperation(profileId, archive, options));
}
async function restoreNutritionArchiveOperation(profileId: string, archive: ArchiveReader | null | undefined, options: { profileData?: NutritionProfile | null } = {}) {
  if (!archive) return 0;
  const validatedMeals = validateNutritionArchiveMeals(archive);
  // An active profile (or a non-active profile whose canonical data is supplied
  // during multi-profile bundle import) must seed the canonical cross-device
  // surface before reconciling; otherwise an initialized empty nutritionMeals
  // array is authoritative and immediately deletes every archive row in IDB.
  const targetData = state.currentProfile === profileId
    ? (state.importedData || ((state as { importedData: NutritionProfile }).importedData = ({}))) as NutritionProfile
    : (options.profileData || null);
  if (targetData) {
    const baseData = structuredClone(targetData);
    const byId = new Map(canonicalNutritionMeals(targetData.nutritionMeals)
      .map(meal => [meal.id, meal]));
    for (const meal of canonicalNutritionMeals(validatedMeals)) {
      const existing = byId.get(meal.id);
      if (!existing || mealFreshness(meal) >= mealFreshness(existing)) byId.set(meal.id, meal);
      // A deliberate archive restore revives a row that was previously
      // deleted, while retaining the clear clock for later sync merges.
      clearTombstone(targetData, 'nutritionMeals', meal.id);
    }
    targetData.nutritionMeals = canonicalNutritionMeals([...byId.values()]);
    const persistedData = await persistAlignedNutritionProfileData(profileId, targetData, baseData);
    if (!persistedData) throw new Error('The Meals & Nutrition archive could not be prepared for cross-device sync.');
    await writeMeta(profileId, PROFILE_SYNC_INITIALIZED_META, true);
    await reconcileNutritionMealsFromProfileData(profileId, persistedData);
    await recomputeActiveSummary(profileId, persistedData);
    return validatedMeals.length;
  }
  let restored = 0;
  for (const meal of validatedMeals) {
    await putNutritionMeal(profileId, meal, { preserveUpdatedAt: true });
    restored += 1;
  }
  if (restored && state.currentProfile === profileId) {
    await reconcileNutritionMealsFromProfileData(profileId);
  }
  if (restored) await recomputeActiveSummary(profileId, {});
  return restored;
}

export function mealFreshness(meal: MealReader | null | undefined) {
  for (const value of [meal?.updatedAt, meal?.createdAt, meal?.eatenAt]) {
    const clock = Date.parse((value || '') as string);
    if (Number.isFinite(clock)) return clock;
  }
  return 0;
}

function canonicalNutritionMeals(meals: unknown): StoredNutritionMeal[] {
  return ((Array.isArray(meals) ? meals : []).map(sanitizeNutritionMeal) as MealReader[])
    .filter(meal => meal && typeof meal.id === 'string' && meal.id
      && Number.isFinite(Date.parse((meal.eatenAt || '') as string)))
    .sort((a, b) => {
      const dateOrder = Date.parse(b.eatenAt as string) - Date.parse(a.eatenAt as string);
      return dateOrder || String(a.id).localeCompare(String(b.id));
    }) as StoredNutritionMeal[];
}

function mealSnapshot(value: unknown) {
  try { return JSON.stringify(value); } catch { return ''; }
}

async function persistNutritionProfileData(profileId: string, importedData: NutritionProfile, baseData: NutritionProfile) {
  const { saveImportedDataForProfile } = await import('./data.js');
  // Meal writes can outlive the initiating profile view. Persist the captured
  // profile snapshot explicitly so a mid-save switch cannot split the IDB
  // cache from the canonical sync surface or write profile A into profile B.
  // The baseline limits this write to its mutation; a stale view must not
  // replace unrelated changes already committed by another writer.
  return saveImportedDataForProfile(profileId, importedData, { forceProfileScope: true, baseData });
}

async function persistAlignedNutritionProfileData(profileId: string, source: NutritionProfile, baseData: NutritionProfile) {
  let candidate = source;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const active = state.currentProfile === profileId ? state.importedData : null;
    const activeAtStart = active && active !== candidate ? active : null;
    if (activeAtStart) {
      baseData = structuredClone(activeAtStart);
      candidate = mergeNutritionOperationSurface(activeAtStart, candidate);
      candidate.nutritionMeals = canonicalNutritionMeals(candidate.nutritionMeals);
    }
    if (!await persistNutritionProfileData(profileId, candidate, baseData)) return null;
    const latest = state.currentProfile === profileId ? state.importedData : null;
    if (!latest || latest === candidate) return candidate;
    if (latest === activeAtStart) return mergeNutritionOperationSurface(latest, candidate, { mutate: true });
  }
  return null;
}

export async function reconcileNutritionMealsFromProfileData(profileId = state.currentProfile, snapshot?: NutritionProfile) {
  if (!profileId || !snapshot && state.currentProfile !== profileId) return { meals: [], cacheChanged: false };
  const importedData = snapshot || (state.importedData || ((state as { importedData: NutritionProfile }).importedData = ({}))) as NutritionProfile;
  const alreadyInitialized = await readMeta(profileId, PROFILE_SYNC_INITIALIZED_META) === true;
  let localMeals: MealReader[];
  let healedCorruptCache = false;
  try {
    localMeals = await listNutritionMeals(profileId, { limit: 10000 });
  } catch (error) {
    const canonicalCanRebuild = Array.isArray(importedData.nutritionMeals)
      && (alreadyInitialized || importedData.nutritionMeals.length > 0);
    if (error instanceof NutritionStorageIntegrityError && canonicalCanRebuild) {
      // Canonical profile meals are intact; rebuild the local encrypted cache
      // rather than permanently wedging Nutrition after a backup/DEK change or
      // single damaged cache row.
      await clearNutritionMeals(profileId);
      await deleteMeta(profileId, SUMMARY_META).catch(() => {});
      localMeals = [];
      healedCorruptCache = true;
    } else {
      throw error;
    }
  }
  const initialized = healedCorruptCache || alreadyInitialized;
  const syncedMeals = canonicalNutritionMeals(importedData.nutritionMeals);
  const tombstones = new Set(Array.isArray(importedData?._deleted?.nutritionMeals)
    ? importedData._deleted.nutritionMeals
    : []);

  let desiredMeals = syncedMeals.filter(meal => !tombstones.has(meal.id));
  if (!initialized || !Array.isArray(importedData.nutritionMeals)) {
    const byId = new Map(desiredMeals.map(meal => [meal.id, meal]));
    for (const localMeal of canonicalNutritionMeals(localMeals)) {
      if (tombstones.has(localMeal.id)) continue;
      const existing = byId.get(localMeal.id);
      if (!existing || mealFreshness(localMeal) > mealFreshness(existing)) {
        byId.set(localMeal.id, localMeal);
      }
    }
    desiredMeals = canonicalNutritionMeals([...byId.values()]);
  }

  const stateChanged = mealSnapshot(importedData.nutritionMeals) !== mealSnapshot(desiredMeals);
  if (stateChanged) {
    const baseData = structuredClone(importedData);
    importedData.nutritionMeals = desiredMeals;
    const saved = await persistNutritionProfileData(profileId, importedData, baseData);
    if (!saved) throw new Error('Meal data was cached locally but could not be prepared for cross-device sync.');
  }

  const localById = new Map(localMeals.map(meal => [meal.id, meal]));
  const desiredIds = new Set<unknown>(desiredMeals.map(meal => meal.id));
  let cacheChanged = healedCorruptCache;
  for (const localMeal of localMeals) {
    if (!desiredIds.has(localMeal.id)) { cacheChanged = true; await deleteNutritionMeal(profileId, localMeal.id); }
  }
  for (const meal of desiredMeals) {
    const localMeal = localById.get(meal.id);
    const sanitizedLocalMeal = sanitizeNutritionMeal(localMeal);
    if (!localMeal
        || mealSnapshot(localMeal) !== mealSnapshot(sanitizedLocalMeal)
        || mealSnapshot(sanitizedLocalMeal) !== mealSnapshot(meal)) {
      cacheChanged = true;
      await putNutritionMeal(profileId, meal, { preserveUpdatedAt: true });
    }
  }
  await writeMeta(profileId, PROFILE_SYNC_INITIALIZED_META, true);
  return { meals: desiredMeals, cacheChanged };
}

async function recomputeActiveSummary(profileId: string, importedData: NutritionProfile = state.importedData) {
  const meals = await listNutritionMeals(profileId, { limit: 10000 });
  const sleepIntervals = await loadLocalSleepIntervals(profileId, { importedData }).catch(() => []);
  const wearableRevision = Object.values(importedData?.wearableConnections || {}).reduce(
    (latest, connection) => Math.max(latest, Number(connection?.lastSyncAt || 0)),
    0,
  );
  const summary = { ...computeNutritionSummary(meals, { sleepIntervals }), wearableRevision };
  await setLocalNutritionSummary(profileId, summary);
  if (state.currentProfile === profileId) {
    state.nutritionSummary = summary;
    notifyNutritionSummaryChanged(profileId, summary);
  }
  return { meals, summary };
}

function isUsableNutritionSummary(value: SummaryReader | null | undefined) {
  return !!(value && typeof value === 'object' && value.windows?.d7 && Number.isFinite(Number(value.totalMeals)));
}

function notifyNutritionSummaryChanged(profileId: string, summary: SummaryReader | null | undefined) {
  if (typeof globalThis.dispatchEvent !== 'function' || typeof globalThis.CustomEvent !== 'function') return;
  try {
    globalThis.dispatchEvent(new globalThis.CustomEvent('labcharts-nutrition-summary-changed', {
      detail: { profileId, totalMeals: Number(summary?.totalMeals || 0) },
    }));
  } catch {}
}

function nutritionStorageRetryDelay() {
  return new Promise(resolve => setTimeout(resolve, 40));
}

async function hydrateNutritionSummaryOperation(profileId: string) {
  if (!profileId || state.currentProfile !== profileId) return null;
  state.nutritionSummary = null;
  const wearableRevision = Object.values((state.importedData as NutritionProfile)?.wearableConnections || {}).reduce(
    (latest, connection) => Math.max(latest, Number(connection?.lastSyncAt || 0)),
    0,
  );
  let fallback: SummaryReader | null = null;
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const cached = await getLocalNutritionSummary(profileId);
      if (cached?.version === NUTRITION_SUMMARY_VERSION && isUsableNutritionSummary(cached)) fallback = cached;
      const reconciliation = await reconcileNutritionMealsFromProfileData(profileId);
      if (state.currentProfile !== profileId) return null;
      const todayKey = localDay(new Date());
      const sameDay = !cached?.updatedAt
        ? Number(cached?.totalMeals || 0) === 0
        : localDay(new Date(String(cached.updatedAt))) === todayKey;
      if (!reconciliation.cacheChanged && cached?.version === NUTRITION_SUMMARY_VERSION && Number(cached?.wearableRevision || 0) === wearableRevision && sameDay) {
        state.nutritionSummary = cached;
        notifyNutritionSummaryChanged(profileId, cached);
        return cached;
      }
      return (await recomputeActiveSummary(profileId)).summary;
    } catch (error) {
      lastError = error;
      resetNutritionDB(profileId);
      if (attempt < 2) await nutritionStorageRetryDelay();
    }
  }
  if (fallback && state.currentProfile === profileId) {
    state.nutritionSummary = fallback;
    notifyNutritionSummaryChanged(profileId, fallback);
    return fallback;
  }
  throw lastError || new Error('Saved nutrition data could not be loaded.');
}

export function hydrateNutritionSummary(profileId = state.currentProfile) {
  return queueNutritionOperation(profileId, () => hydrateNutritionSummaryOperation(profileId));
}

/** Called inside the meal operation lock after an already committed domain edit. */
export async function refreshNutritionMealsFromSnapshot(profileId: string, snapshot: NutritionProfile) {
  await writeMeta(profileId, PROFILE_SYNC_INITIALIZED_META, true);
  await reconcileNutritionMealsFromProfileData(profileId, snapshot);
  return recomputeActiveSummary(profileId, snapshot);
}

export async function isNutritionSyncInitialized(profileId: string) { return await readMeta(profileId, PROFILE_SYNC_INITIALIZED_META) === true; }

export async function refreshNutritionSummaryFromWearables(profileId = state.currentProfile) {
  if (state.currentProfile !== profileId || !state.nutritionSummary?.totalMeals) return null;
  return (await recomputeActiveSummary(profileId)).summary;
}

export async function listActiveProfileMeals(options: ListMealOptions = {}) {
  return listNutritionMeals(state.currentProfile, options);
}

export async function getActiveProfileMeal(id: unknown) {
  return getNutritionMeal(state.currentProfile, id);
}

function captureNutritionRollback(importedData: NutritionProfile) {
  const previousMeals = importedData.nutritionMeals;
  const previousTombstoneSurfaces = new Map(TOMBSTONE_KEYS.map(key => [key, {
    had: Object.hasOwn(importedData, key),
    value: importedData[key],
  }]));
  return () => {
    (importedData as Record<string, unknown>).nutritionMeals = previousMeals;
    for (const [key, previous] of previousTombstoneSurfaces) {
      if (previous.had) (importedData as Record<string, unknown>)[key] = previous.value;
      else delete importedData[key];
    }
  };
}

export function saveActiveProfileMeal(meal: MealReader | null | undefined) {
  if (demoWriteBlocked('Saving meals')) return Promise.reject(new Error('Saving meals is disabled in the public demo.'));
  const profileId = state.currentProfile;
  const importedData = (state.importedData || ((state as { importedData: NutritionProfile }).importedData = ({}))) as NutritionProfile;
  return queueNutritionOperation(profileId, () => saveProfileMeal(profileId, importedData, meal));
}

async function saveProfileMeal(profileId: string, importedData: NutritionProfile, meal: MealReader | null | undefined) {
  const previousLocalMeal = meal?.id
    ? await getNutritionMeal(profileId, String(meal.id)).catch(() => null)
    : null;
  const saved = await putNutritionMeal(profileId, meal);

  const baseData = structuredClone(importedData);
  const rollback = captureNutritionRollback(importedData);
  for (const key of TOMBSTONE_KEYS) {
    const surface = importedData[key];
    if (!surface || typeof surface !== 'object') continue;
    (importedData as Record<string, unknown>)[key] = {
      ...surface,
      nutritionMeals: Array.isArray(surface.nutritionMeals)
        ? [...surface.nutritionMeals]
        : surface.nutritionMeals && typeof surface.nutritionMeals === 'object'
          ? { ...surface.nutritionMeals }
          : surface.nutritionMeals,
    };
  }

  const byId = new Map(canonicalNutritionMeals(importedData.nutritionMeals).map(item => [item.id, item]));
  byId.set(saved.id, (sanitizeNutritionMeal(saved) as StoredNutritionMeal));
  importedData.nutritionMeals = canonicalNutritionMeals([...byId.values()]);
  clearTombstone(importedData, 'nutritionMeals', saved.id);
  let persistedData: NutritionProfile | null = null;
  try { persistedData = await persistAlignedNutritionProfileData(profileId, importedData, baseData); } catch {}
  if (!persistedData) {
    rollback();
    try {
      if (previousLocalMeal) await putNutritionMeal(profileId, previousLocalMeal, { preserveUpdatedAt: true });
      else await deleteNutritionMeal(profileId, saved.id);
    } catch (rollbackError) {
      console.warn('[nutrition] Could not roll back a failed canonical meal save:', rollbackError);
    }
    throw new Error('Meal could not be saved because its cross-device copy could not be persisted.');
  }
  // A newer synchronized edit or tombstone can win while persistence is in
  // flight. Mirror the timestamp-resolved record, not the captured draft.
  // Canonical persistence already succeeded; cache refresh errors must not
  // fail the save and invite duplicate submissions.
  const committedMeal = canonicalNutritionMeals(persistedData.nutritionMeals).find(meal => meal.id === saved.id);
  try {
    if (committedMeal) await putNutritionMeal(profileId, committedMeal, { preserveUpdatedAt: true });
    else await deleteNutritionMeal(profileId, saved.id);
    await writeMeta(profileId, PROFILE_SYNC_INITIALIZED_META, true);
    void requestPersistentNutritionStorage();
    await recomputeActiveSummary(profileId, persistedData);
  } catch (cacheError) {
    console.warn('[nutrition] Canonical meal saved, but local cache refresh failed:', cacheError);
  }
  return committedMeal || saved;
}

export function deleteActiveProfileMeal(id: unknown) {
  if (demoWriteBlocked('Deleting meals')) return Promise.reject(new Error('Deleting meals is disabled in the public demo.'));
  const profileId = state.currentProfile;
  const importedData = (state.importedData || ((state as { importedData: NutritionProfile }).importedData = ({}))) as NutritionProfile;
  return queueNutritionOperation(profileId, async () => {
    const baseData = structuredClone(importedData);
    const rollback = captureNutritionRollback(importedData);
    const deleted = importedData._deleted && typeof importedData._deleted === 'object' ? importedData._deleted : {};
    importedData._deleted = {
      ...deleted,
      nutritionMeals: Array.isArray(deleted.nutritionMeals) ? [...deleted.nutritionMeals] : [],
    };
    for (const key of ['_deletedAt', '_deletedClearedAt'] as const) {
      const surface = importedData[key];
      if (!surface || typeof surface !== 'object') continue;
      (importedData as Record<string, unknown>)[key] = {
        ...surface,
        nutritionMeals: surface.nutritionMeals && typeof surface.nutritionMeals === 'object'
          ? { ...surface.nutritionMeals }
          : surface.nutritionMeals,
      };
    }
    recordTombstone(importedData, 'nutritionMeals', String(id || ''));
    importedData.nutritionMeals = canonicalNutritionMeals(importedData.nutritionMeals)
      .filter(meal => meal.id !== id);
    const persistedData = await persistAlignedNutritionProfileData(profileId, importedData, baseData)
      .catch((error: unknown) => { rollback(); throw error; });
    if (!persistedData) {
      rollback();
      throw new Error('Meal could not be deleted because its cross-device deletion could not be saved.');
    }
    try {
      await writeMeta(profileId, PROFILE_SYNC_INITIALIZED_META, true);
      const retainedMeal = canonicalNutritionMeals(persistedData.nutritionMeals).find(meal => meal.id === id);
      if (retainedMeal) await putNutritionMeal(profileId, retainedMeal, { preserveUpdatedAt: true });
      else await deleteNutritionMeal(profileId, id);
      await recomputeActiveSummary(profileId, persistedData);
    } catch (cacheError) {
      console.warn('[nutrition] Canonical meal deletion saved, but local cache refresh failed:', cacheError);
    }
  });
}
