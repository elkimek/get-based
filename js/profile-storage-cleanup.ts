import { configureRuntimeFunctions } from './runtime-callbacks.js';
interface ProfileCleanupDeps {
  encryptedGetItem: typeof encryptedGetItem;
  encryptedRemoveItem: typeof encryptedRemoveItem;
  getBlobKeys: () => Promise<readonly string[]>;
  getDatabaseNames: () => Promise<readonly string[]>;
  deleteWearablesDB: (profileId: string) => Promise<void>;
  deleteCycleDB: (profileId: string) => Promise<void>;
  deleteNutritionDB: (profileId: string) => Promise<void>;
}

// profile-storage-cleanup.ts — complete profile-scoped browser storage cleanup.

import { encryptedGetItem, encryptedRemoveItem } from './crypto.js';
import { getBlobKeys } from './blob-storage.js';
import { profileStorageKey } from './profile-storage-key.js';
import { clearProfileReadBlock } from './profile-load-safety.js';
import { state } from './state.js';
import { AGENT_ACCESS_MIGRATION_PROFILE_KEY, MESSENGER_ENABLED_KEY, retireAgentAccessLegacySource } from './agent-access-legacy-source.js';
import { deleteCycleDB } from './cycle-store.js';
import { deleteWearablesDB } from './wearables-store.js';

const PROFILE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const PROFILE_BLOB_KEY_RE = /^labcharts-([A-Za-z0-9_-]{1,128})-(?:imported(?:-corrupt)?|agent-draft-claims|persona-transaction)$/;
const PROFILE_DATABASE_RE = /^(?:labcharts-(?:wearables|cycle)|getbased-nutrition)-([A-Za-z0-9_-]{1,128})$/;
const ALTERNATE_LOCAL_PREFIXES = [
  'labcharts-onboard-provider-pending-',
  'labcharts-onboard-provider-skipped-',
  'labcharts-onboard-extras-done-',
  'labcharts-onboard-context-cards-skipped-',
  'labcharts-onboard-context-cards-done-',
  'labcharts-chat-nudge-dismissed-',
  'labcharts-wearable-stub-dismissed-',
  'labcharts-tombstone-pending-',
];

const cleanupDeps: ProfileCleanupDeps = {
  encryptedGetItem,
  encryptedRemoveItem,
  getBlobKeys,
  getDatabaseNames: async () => {
    if (typeof indexedDB === 'undefined' || typeof indexedDB.databases !== 'function') return [];
    const databases = await indexedDB.databases();
    return databases.map(database => database.name).filter(name => typeof name === 'string');
  },
  deleteWearablesDB: async (profileId: string) => {
    if (typeof indexedDB === 'undefined') return;
    await deleteWearablesDB(profileId);
  },
  deleteCycleDB: async (profileId: string) => {
    if (typeof indexedDB === 'undefined') return;
    await deleteCycleDB(profileId);
  },
  deleteNutritionDB: async (profileId: string) => {
    if (typeof indexedDB === 'undefined') return;
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(`getbased-nutrition-${profileId}`);
      request.onsuccess = () => resolve(undefined);
      request.onerror = () => reject(request.error || new Error('Meal data could not be deleted.'));
      request.onblocked = () => reject(new Error('Meal data deletion is blocked by another open tab.'));
    });
  },
};

export function configureProfileStorageCleanupDeps(deps: Partial<ProfileCleanupDeps> = {}) {
  return configureRuntimeFunctions(cleanupDeps, deps);
}

function storageKeys(storage: Storage | null | undefined) {
  const keys: string[] = [];
  if (!storage) return keys;
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key) keys.push(key);
  }
  return keys;
}

function addProfileId(ids: Set<string>, value: unknown) {
  if (typeof value === 'string' && PROFILE_ID_RE.test(value)) ids.add(value);
}

function addProfileIdFromBlobKey(ids: Set<string>, key: unknown) {
  const match = typeof key === 'string' ? key.match(PROFILE_BLOB_KEY_RE) : null;
  if (match) addProfileId(ids, match[1]);
}

function addProfileIdFromDatabaseName(ids: Set<string>, name: unknown) {
  const match = typeof name === 'string' ? name.match(PROFILE_DATABASE_RE) : null;
  if (match) addProfileId(ids, match[1]);
}

export async function listStoredProfileIds(seedIds: readonly unknown[] = []) {
  const ids = new Set<string>();
  for (const id of seedIds) addProfileId(ids, id);
  for (const key of storageKeys(globalThis.localStorage)) addProfileIdFromBlobKey(ids, key);
  addProfileId(ids, globalThis.localStorage?.getItem(AGENT_ACCESS_MIGRATION_PROFILE_KEY));
  for (const key of await cleanupDeps.getBlobKeys()) addProfileIdFromBlobKey(ids, key);
  for (const name of await cleanupDeps.getDatabaseNames()) addProfileIdFromDatabaseName(ids, name);
  return [...ids];
}

function siblingProfilePrefixes(
  profileId: string,
  storage: Storage | null | undefined,
  extraProfileIds: readonly unknown[] = [],
): string[] {
  const siblings = new Set<string>();
  const prefix = `${profileId}-`;
  const consider = (candidate: unknown) => {
    if (typeof candidate === 'string' && candidate.startsWith(prefix) && PROFILE_ID_RE.test(candidate)) {
      siblings.add(`labcharts-${candidate}-`);
    }
  };
  for (const id of extraProfileIds) consider(id);
  if (Array.isArray(state.profiles)) {
    for (const profile of state.profiles) consider((profile as { id?: unknown } | null)?.id);
  }
  if (storage) {
    try {
      const rawProfiles = storage.getItem('labcharts-profiles');
      if (rawProfiles && !rawProfiles.startsWith('v1:')) {
        const parsed: unknown = JSON.parse(rawProfiles);
        if (Array.isArray(parsed)) {
          for (const profile of parsed) consider((profile as { id?: unknown } | null)?.id);
        }
      }
    } catch {}
    for (const key of storageKeys(storage)) {
      const match = key.match(PROFILE_BLOB_KEY_RE);
      if (match) consider(match[1]);
    }
  }
  return [...siblings];
}

async function discoverSiblingProfileIds(): Promise<string[]> {
  const ids = new Set<string>();
  try {
    const rawProfiles = await cleanupDeps.encryptedGetItem('labcharts-profiles');
    if (rawProfiles) {
      const parsed: unknown = JSON.parse(rawProfiles);
      if (Array.isArray(parsed)) {
        for (const profile of parsed) addProfileId(ids, (profile as { id?: unknown } | null)?.id);
      }
    }
  } catch {}
  try {
    for (const key of await cleanupDeps.getBlobKeys()) addProfileIdFromBlobKey(ids, key);
  } catch {}
  try {
    for (const name of await cleanupDeps.getDatabaseNames()) addProfileIdFromDatabaseName(ids, name);
  } catch {}
  return [...ids];
}

function clearProfileLocalKeys(profileId: string, extraProfileIds: readonly unknown[] = []) {
  const storage = globalThis.localStorage;
  const standardPrefix = `labcharts-${profileId}-`;
  const alternateKeys = new Set(ALTERNATE_LOCAL_PREFIXES.map(prefix => `${prefix}${profileId}`));
  const protectedPrefixes = siblingProfilePrefixes(profileId, storage, extraProfileIds);
  for (const key of storageKeys(storage)) {
    if (alternateKeys.has(key)) {
      storage.removeItem(key);
      continue;
    }
    if (key.startsWith(standardPrefix) && !protectedPrefixes.some(otherPrefix => key.startsWith(otherPrefix))) {
      storage.removeItem(key);
    }
  }
}

function clearProfileSessionKeys(profileId: string) {
  const storage = globalThis.sessionStorage;
  for (const key of storageKeys(storage)) {
    if (key.startsWith('chat-onboard-') && key.endsWith(`-${profileId}`)) {
      storage.removeItem(key);
    }
  }
}

export async function clearProfileStorage(profileId: string) {
  if (!PROFILE_ID_RE.test(profileId || '')) throw new Error('Invalid profile id for storage cleanup.');

  // Delete dedicated databases first. If another tab blocks either delete,
  // leave the canonical profile/localStorage records intact so the user can
  // close the tab and retry instead of seeing a false-success deletion.
  await Promise.all([
    cleanupDeps.deleteWearablesDB(profileId),
    cleanupDeps.deleteCycleDB(profileId),
    cleanupDeps.deleteNutritionDB(profileId),
  ]);

  await Promise.all([
    cleanupDeps.encryptedRemoveItem(
      profileStorageKey(profileId, 'imported'),
      { throwOnBlobError: true },
    ),
    cleanupDeps.encryptedRemoveItem(
      profileStorageKey(profileId, 'imported-corrupt'),
      { throwOnBlobError: true },
    ),
    cleanupDeps.encryptedRemoveItem(
      profileStorageKey(profileId, 'agent-draft-claims'),
      { throwOnBlobError: true },
    ),
    cleanupDeps.encryptedRemoveItem(profileStorageKey(profileId, 'persona-transaction'), { throwOnBlobError: true }),
  ]);

  // Discover fresh sibling profile IDs (including cross-tab encrypted/IDB
  // profiles) before prefix cleanup so hyphen-prefixed IDs cannot wipe siblings.
  const discoveredSiblings = await discoverSiblingProfileIds();
  // Prefix cleanup covers chat messages even when an encrypted/corrupt thread
  // index cannot be parsed, plus new profile-scoped keys added in the future.
  clearProfileLocalKeys(profileId, discoveredSiblings);
  clearProfileSessionKeys(profileId);
  clearProfileReadBlock(profileId);
  if (globalThis.localStorage?.getItem(AGENT_ACCESS_MIGRATION_PROFILE_KEY) === profileId
      && retireAgentAccessLegacySource(profileId)) localStorage.removeItem(MESSENGER_ENABLED_KEY);
  if (typeof globalThis.CustomEvent === 'function') {
    try {
      globalThis.dispatchEvent(new CustomEvent('labcharts-profile-deleted', { detail: { profileId } }));
    } catch {}
  }
}
