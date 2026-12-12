// data-wipe.ts — destructive local storage cleanup helpers
import { releaseAppStorageForErasure } from './app-erasure-hooks.js';
import { getBlobKeys } from './blob-storage.js';
import { state } from './state.js';

const APP_SESSION_KEY_RE = /^(?:labcharts|chat-onboard-|or_|welcome-details-open$|(?:oura|withings|ultrahuman|polar|whoop|fitbit|google_health)-oauth-pending$)/;
const SHARE_MANAGEMENT_KEY = 'getbased-profile-shares-v1';
const EVOLU_OPFS_NAME = /^\.(?:getbased4|getbased8g[1-9]\d*)(?:-[A-Za-z0-9_-]+)?$/;
const PROFILE_STORAGE_KEY_ID_RE = /^labcharts-([A-Za-z0-9_-]{1,128})-(?:imported(?:-corrupt)?|agent-draft-claims|persona-transaction)$/;

function failure(label: string, error: unknown) {
  const message = error instanceof Error ? error.message : String(error || 'unknown error');
  return new Error(`${label}: ${message}`, { cause: error });
}

async function deleteIndexedDBDatabase(name: string) {
  if (!name || typeof indexedDB === 'undefined') return;
  if (typeof indexedDB.deleteDatabase !== 'function') {
    throw new Error('IndexedDB deletion is unavailable.');
  }
  await new Promise<void>((resolve, reject) => {
    try {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => resolve(undefined);
      request.onerror = () => reject(request.error || new Error('IndexedDB deletion failed.'));
      request.onblocked = () => reject(
        new Error('Deletion is blocked by another open getbased tab. Close it and try again.'),
      );
    } catch (error) {
      reject(error);
    }
  });
}

async function collectKnownProfileIds(errors: Error[], localKeys: readonly string[] = []) {
  const ids = new Set(['default']);
  const addId = (candidate: unknown) => {
    if (typeof candidate === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(candidate)) ids.add(candidate);
  };
  for (const key of localKeys) {
    const match = key.match(PROFILE_STORAGE_KEY_ID_RE);
    if (match?.[1]) addId(match[1]);
  }
  addId(state.currentProfile);
  if (Array.isArray(state.profiles)) {
    for (const profile of state.profiles) addId((profile as { id?: unknown } | null)?.id);
  }
  try {
    addId(localStorage.getItem('labcharts-active-profile'));
    addId(localStorage.getItem('labcharts-agent-access-migrated-profile'));
  } catch (error) {
    errors.push(failure('Could not read the active profile id', error));
  }
  try {
    const raw = localStorage.getItem('labcharts-profiles');
    if (raw && !raw.startsWith('v1:')) {
      const profiles = JSON.parse(raw);
      if (Array.isArray(profiles)) {
        for (const profile of profiles) addId((profile as { id?: unknown } | null)?.id);
      }
    }
  } catch (error) {
    errors.push(failure('Could not read the stored profile list', error));
  }
  // Discover profiles stored in IndexedDB `labcharts-blobs` before closing the
  // blob connection for deletion. Blob keys remain plaintext (`labcharts-<id>-imported`)
  // even when values are encrypted, so this finds inactive profiles on browsers
  // without `indexedDB.databases()`.
  if (typeof indexedDB !== 'undefined' && typeof indexedDB.open === 'function') {
    try {
      for (const blobKey of await getBlobKeys()) {
        const match = blobKey.match(PROFILE_STORAGE_KEY_ID_RE);
        if (match?.[1]) addId(match[1]);
      }
    } catch {}
  }
  return [...ids];
}

function collectStorageKeys(storage: Storage | null | undefined, ownsKey: (key: string) => boolean, label: string, errors: Error[]): string[] {
  const keys: string[] = [];
  if (!storage) return keys;
  try {
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (key && ownsKey(key)) keys.push(key);
    }
  } catch (error) {
    errors.push(failure(`Could not enumerate ${label}`, error));
  }
  return keys;
}

function removeStorageKeys(storage: Storage, keys: string[], label: string, errors: Error[]) {
  for (const key of keys) {
    try {
      storage.removeItem(key);
    } catch (error) {
      errors.push(failure(`Could not remove ${label} key ${key}`, error));
    }
  }
}

async function deleteIndexedDBDatabasesByPrefix(prefixes: string[], fallbackNames: string[], errors: Error[]) {
  if (typeof indexedDB === 'undefined') return;
  const names = new Set(fallbackNames);
  if (typeof indexedDB.databases === 'function') {
    try {
      const databases = await indexedDB.databases();
      for (const database of databases || []) {
        const name = database?.name || '';
        if (prefixes.some(prefix => name.startsWith(prefix))) names.add(name);
      }
    } catch (error) {
      errors.push(failure('Could not enumerate IndexedDB databases', error));
    }
  }
  const results = await Promise.allSettled([...names].map(deleteIndexedDBDatabase));
  results.forEach((result, index) => {
    if (result.status === 'rejected') {
      errors.push(failure(`Could not delete IndexedDB database ${[...names][index]}`, result.reason));
    }
  });
}

async function deleteAppCaches(errors: Error[]) {
  if (typeof caches === 'undefined' || typeof caches.keys !== 'function') return;
  let keys;
  try {
    keys = await caches.keys();
  } catch (error) {
    errors.push(failure('Could not enumerate application caches', error));
    return;
  }
  const appKeys = keys.filter(key => key.startsWith('labcharts-') || key === 'transformers-cache');
  const results = await Promise.allSettled(appKeys.map(async key => {
    const deleted = await caches.delete(key);
    if (!deleted) throw new Error('Cache was not deleted.');
  }));
  results.forEach((result, index) => {
    if (result.status === 'rejected') {
      errors.push(failure(`Could not delete application cache ${appKeys[index]}`, result.reason));
    }
  });
}

async function eraseAppFiles(errors: Error[]) {
  if (typeof globalThis.navigator?.storage?.getDirectory !== 'function') return;
  try {
    const directory = await navigator.storage.getDirectory() as FileSystemDirectoryHandle & {
      entries(): AsyncIterable<[string, FileSystemHandle]>;
    };
    for await (const [name, handle] of directory.entries()) {
      if (handle.kind !== 'directory' || (name !== 'lens-local' && !EVOLU_OPFS_NAME.test(name))) continue;
      try {
        await directory.removeEntry(name, { recursive: true });
      } catch (error) {
        if ((error as { name?: string })?.name !== 'NotFoundError') errors.push(failure(`Could not erase application files in ${name}`, error));
      }
    }
  } catch (error) {
    errors.push(failure('Could not erase origin-private application files', error));
  }
}

export async function eraseAllLocalAppData() {
  const errors: Error[] = [];
  const localKeys = collectStorageKeys(
    globalThis.localStorage,
    key => key.startsWith('labcharts')
      || key.startsWith('getbased-')
      || key === SHARE_MANAGEMENT_KEY
      || key.startsWith(SHARE_MANAGEMENT_KEY + ':')
      || key.startsWith('meteo:')
      || key.startsWith('meteo-cache-')
      || key === 'cashu-fee-proofs'
      || key === 'wearables-mock-off'
      || key === 'wearables-strip-collapsed'
      || key === 'wearable-detail-range'
      || key === 'nutrition-history-range'
      || key === 'nutrition-history-view',
    'local storage',
    errors,
  );
  const profileIds = await collectKnownProfileIds(errors, localKeys);
  const sessionKeys = collectStorageKeys(
    globalThis.sessionStorage,
    key => APP_SESSION_KEY_RE.test(key),
    'session storage',
    errors,
  );

  try { await releaseAppStorageForErasure(); } catch (error) { errors.push(failure('Could not close application data owners', error)); }
  await eraseAppFiles(errors);
  removeStorageKeys(globalThis.localStorage, localKeys, 'local storage', errors);
  removeStorageKeys(globalThis.sessionStorage, sessionKeys, 'session storage', errors);
  await deleteIndexedDBDatabasesByPrefix(
    ['labcharts-', 'getbased-nutrition-', 'getbased-evolu8-', 'evolu'],
    [
      ...profileIds.flatMap(id => [
        `labcharts-wearables-${id}`,
        `labcharts-cycle-${id}`,
        `getbased-nutrition-${id}`,
      ]),
      'labcharts-backups',
      'labcharts-blobs',
      'labcharts-wearables-credential-vault',
      'getbased-evolu8-identity',
    ],
    errors,
  );
  for (const name of ['getbased-cashu', 'getbased-migration']) {
    try {
      await deleteIndexedDBDatabase(name);
    } catch (error) {
      errors.push(failure(`Could not delete IndexedDB database ${name}`, error));
    }
  }
  await deleteAppCaches(errors);

  if (errors.length) {
    throw new AggregateError(
      errors,
      `Local data erasure was incomplete (${errors.length} operation${errors.length === 1 ? '' : 's'} failed).`,
    );
  }
}
