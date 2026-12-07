import { configureRuntimeFunctions } from './runtime-callbacks.js';
// profile-list-store.js — Durable, serialized storage for profile metadata.

import { encryptedGetItem, encryptedSetItem } from './crypto.js';
import { state } from './state.js';
import { showNotification } from './utils.js';

export interface StoredProfileRecord {
  id: string;
  name?: string;
  sex?: string | null;
  dob?: string | null;
  avatar?: string | null;
  location?: { country: string; zip: string };
  tags?: string[];
  notes?: string;
  status?: string;
  createdAt?: number;
  lastUpdated?: number;
  pinned?: boolean;
  height?: number | string | null;
  heightUnit?: string;
  [key: string]: unknown;
}
export interface ProfileListStoreDeps {
  encryptedGetItem: typeof encryptedGetItem;
  encryptedSetItem: typeof encryptedSetItem;
  showNotification: typeof showNotification;
}

const profileListStoreDeps: ProfileListStoreDeps = {
  encryptedGetItem,
  encryptedSetItem,
  showNotification,
};

const profileSnapshotOrigins = new WeakMap<object, StoredProfileRecord[]>();

export function configureProfileListStoreDeps(deps: Partial<ProfileListStoreDeps> = {}) {
  return configureRuntimeFunctions(profileListStoreDeps, deps, ["encryptedGetItem","encryptedSetItem","showNotification"]);
}

function cloneProfileRecord(profile: StoredProfileRecord): StoredProfileRecord {
  return {
    ...profile,
    location: profile.location ? { ...profile.location } : { country: '', zip: '' },
    tags: Array.isArray(profile.tags) ? [...profile.tags] : [],
  };
}

function cloneProfiles(profiles: StoredProfileRecord[]) {
  return profiles.map(cloneProfileRecord);
}

/**
 * Retain the durable base behind a caller-visible snapshot. Tracking both the
 * array and its records preserves provenance through common transforms such
 * as filter and spread.
 *
 */
function rememberProfileSnapshot(snapshot: StoredProfileRecord[]) {
  const base = cloneProfiles(snapshot);
  profileSnapshotOrigins.set(snapshot, base);
  for (const profile of snapshot) profileSnapshotOrigins.set(profile, base);
  return snapshot;
}

function getProfileSnapshotOrigin(profiles: StoredProfileRecord[]) {
  let origin = profileSnapshotOrigins.get(profiles);
  for (const profile of profiles) {
    const profileOrigin = profileSnapshotOrigins.get(profile);
    if (!profileOrigin) continue;
    if (origin && origin !== profileOrigin) return null;
    origin = profileOrigin;
  }
  return origin ? cloneProfiles(origin) : null;
}

function profileValuesEqual(left: unknown, right: unknown) {
  return JSON.stringify(left) === JSON.stringify(right);
}

/**
 * Apply only the fields changed by the caller to the latest durable record.
 *
 */
function rebaseProfileRecord(base: StoredProfileRecord, desired: StoredProfileRecord, current: StoredProfileRecord) {
  const rebased = cloneProfileRecord(current);
  const keys = new Set([...Object.keys(base), ...Object.keys(desired)]);
  for (const key of keys) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (profileValuesEqual(base[key], desired[key])) continue;
    if (Object.hasOwn(desired, key)) {
      rebased[key] = desired[key];
    } else {
      delete rebased[key];
    }
  }
  return cloneProfileRecord(rebased);
}

/**
 * Rebase a whole-list save over writes that completed after the caller read
 * the cache. Caller removals and additions win, while unrelated concurrent
 * profile and field changes remain intact.
 *
 */
function rebaseProfiles(base: StoredProfileRecord[], desired: StoredProfileRecord[], current: StoredProfileRecord[]) {
  const baseById = new Map(base.map(profile => [profile.id, profile]));
  const currentById = new Map(current.map(profile => [profile.id, profile]));
  const desiredIds = new Set(desired.map(profile => profile.id));
  const rebased: StoredProfileRecord[] = [];

  for (const desiredProfile of desired) {
    const baseProfile = baseById.get(desiredProfile.id);
    const currentProfile = currentById.get(desiredProfile.id);
    if (!baseProfile) {
      // Newly added by this caller; if an earlier write also added the same ID,
      // rebase against empty base so existing fields aren't silently lost.
      rebased.push(currentProfile
        ? rebaseProfileRecord({ id: desiredProfile.id }, desiredProfile, currentProfile)
        : cloneProfileRecord(desiredProfile));
      continue;
    }
    // A concurrently deleted profile stays deleted; stale edits cannot revive a
    // profile whose storage was already wiped.
    if (!currentProfile) continue;
    rebased.push(rebaseProfileRecord(baseProfile, desiredProfile, currentProfile));
  }

  for (const currentProfile of current) {
    const addedByEarlierWrite = !baseById.has(currentProfile.id);
    if (addedByEarlierWrite && !desiredIds.has(currentProfile.id)) {
      rebased.push(cloneProfileRecord(currentProfile));
    }
  }

  return rebased;
}

/**
 * Return a snapshot so callers cannot make the cache claim a change was
 * saved merely by mutating an object reference.
 *
 */
export function getProfiles(): StoredProfileRecord[] {
  if (Array.isArray(state.profiles)) {
    return rememberProfileSnapshot(cloneProfiles(state.profiles));
  }
  try {
    const raw = localStorage.getItem('labcharts-profiles');
    const profiles = raw ? JSON.parse(raw) : [];
    const snapshot = Array.isArray(profiles) ? cloneProfiles(profiles) : [];
    return rememberProfileSnapshot(snapshot);
  } catch {
    return rememberProfileSnapshot([]);
  }
}

export async function initProfilesCache() {
  const raw = await profileListStoreDeps.encryptedGetItem('labcharts-profiles', { throwOnDecryptError: true });
  let profiles: StoredProfileRecord[] = [];
  try {
    const parsed = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) profiles = parsed;
  } catch {}
  state.profiles = cloneProfiles(profiles);
  await migrateProfiles(profiles);
}

function applyProfileDefaults(rawProfiles: StoredProfileRecord[]): { changed: boolean; migrated: StoredProfileRecord[] } {
  const migrated = cloneProfiles(rawProfiles);
  let changed = false;
  const now = Date.now();
  for (let i = 0; i < migrated.length; i++) {
    const rawProfile = rawProfiles[i];
    const profile = migrated[i]!;
    if (!Array.isArray(rawProfile?.tags)) { profile.tags = []; changed = true; }
    if (typeof profile.notes !== 'string') { profile.notes = ''; changed = true; }
    if (!profile.status) { profile.status = 'active'; changed = true; }
    if (!profile.createdAt) { profile.createdAt = now; changed = true; }
    if (!profile.lastUpdated) { profile.lastUpdated = now; changed = true; }
    if (typeof profile.pinned !== 'boolean') { profile.pinned = false; changed = true; }
    if (profile.height === undefined) { profile.height = null; changed = true; }
    if (profile.heightUnit === undefined) { profile.heightUnit = 'cm'; changed = true; }
  }
  return { changed, migrated };
}

async function migrateProfiles(initialProfiles: StoredProfileRecord[]) {
  if (!applyProfileDefaults(initialProfiles).changed) return;
  await enqueueProfileWrite(async () => {
    const raw = await profileListStoreDeps.encryptedGetItem('labcharts-profiles', { throwOnDecryptError: true });
    const parsed: unknown = raw === null ? [] : JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.some(profile => !profile || typeof profile !== 'object' || Array.isArray(profile) || typeof profile.id !== 'string' || !profile.id)
      || new Set(parsed.map(profile => profile.id)).size !== parsed.length) return;
    const { changed, migrated } = applyProfileDefaults(parsed as StoredProfileRecord[]);
    if (changed) await persistProfiles(migrated);
  });
}

let profileWriteTail = Promise.resolve();

function enqueueProfileWrite<T>(operation: () => Promise<T>): Promise<T> {
  const result = profileWriteTail.catch(() => {}).then(() => (globalThis as { navigator?: { locks?: { request?: LockManager['request'] } } }).navigator?.locks?.request
    ? navigator.locks.request('getbased-profile-list', operation) : operation());
  profileWriteTail = result.then(() => {}, () => {});
  return result;
}

async function readDurableProfiles(): Promise<StoredProfileRecord[]> {
  const raw = await profileListStoreDeps.encryptedGetItem('labcharts-profiles', { throwOnDecryptError: true });
  const profiles: unknown = raw === null ? [] : JSON.parse(raw);
  if (!Array.isArray(profiles) || profiles.some(profile => !profile || typeof profile !== 'object' || Array.isArray(profile) || typeof profile.id !== 'string' || !profile.id)
    || new Set(profiles.map(profile => profile.id)).size !== profiles.length) throw new Error('The saved profile list needs review before editing.');
  return cloneProfiles(profiles);
}

/** Refresh a read snapshot under the same lock used by metadata writers. */
export function readCurrentProfiles() {
  return enqueueProfileWrite(async () => {
    state.profiles = await readDurableProfiles();
    return getProfiles();
  });
}

async function persistProfiles(profiles: StoredProfileRecord[]) {
  try {
    const snapshot = cloneProfiles(profiles);
    const value = JSON.stringify(snapshot);
    await profileListStoreDeps.encryptedSetItem('labcharts-profiles', value);
    state.profiles = snapshot;
  } catch (error) {
    profileListStoreDeps.showNotification(
      'Storage limit reached — could not save profile changes.',
      'error',
    );
    throw error;
  }
}

export async function saveProfiles(profiles: StoredProfileRecord[]) {
  const trackedBase = getProfileSnapshotOrigin(profiles);
  const fallbackBase = trackedBase || getProfiles();
  const desired = cloneProfiles(profiles);
  await enqueueProfileWrite(async () => {
    const current = await readDurableProfiles();
    // When a caller passes an untracked literal list while durable storage is
    // empty (e.g. initial setup or after a wipe), do not treat stale in-memory
    // state.profiles as a baseline that drops the caller's list.
    const base = trackedBase || (current.length === 0 ? [] : fallbackBase);
    const next = rebaseProfiles(base, desired, current);
    await persistProfiles(next);
  });
}

export function mutateProfiles<T>(mutate: (profiles: StoredProfileRecord[]) => { changed: boolean; value: T }): Promise<T> {
  return enqueueProfileWrite(async () => {
    const profiles = await readDurableProfiles();
    const result = mutate(profiles);
    if (result.changed) await persistProfiles(profiles);
    return result.value;
  });
}

export function withProfileListLock<T>(
  operation: (ctx: {
    read: () => Promise<StoredProfileRecord[]>;
    persist: (profiles: StoredProfileRecord[]) => Promise<void>;
  }) => Promise<T>,
): Promise<T> {
  return enqueueProfileWrite(() => operation({
    read: readDurableProfiles,
    persist: persistProfiles,
  }));
}
