import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { eraseAllLocalAppData } from '../js/data-wipe.js';

const originalIndexedDB = globalThis.indexedDB;
const originalCaches = globalThis.caches;
const originalLocalStorage = globalThis.localStorage;
const originalSessionStorage = globalThis.sessionStorage;

function openDatabase(name: string) {
  return new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      request.result.close();
      resolve();
    };
  });
}

async function databaseNames() {
  const databases = await indexedDB.databases();
  return databases.map(database => database.name).filter(Boolean).sort();
}

type DeleteEvent = 'onsuccess' | 'onerror' | 'onblocked';
function asyncDeleteRequest(eventName: DeleteEvent) {
  const request: Partial<Record<DeleteEvent, () => void>> = {};
  queueMicrotask(() => request[eventName]?.());
  return request;
}

describe('eraseAllLocalAppData', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    globalThis.indexedDB = new IDBFactory();
    delete (globalThis as { caches?: CacheStorage }).caches;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    globalThis.indexedDB = originalIndexedDB;
    if (originalCaches === undefined) delete (globalThis as { caches?: CacheStorage }).caches;
    else globalThis.caches = originalCaches;
    if (globalThis.localStorage !== originalLocalStorage) {
      globalThis.localStorage = originalLocalStorage;
    }
    if (globalThis.sessionStorage !== originalSessionStorage) {
      globalThis.sessionStorage = originalSessionStorage;
    }
  });

  it('removes every app-owned storage surface while preserving unrelated data', async () => {
    localStorage.setItem('labcharts-active-profile', 'active-profile');
    localStorage.setItem('labcharts-profiles', JSON.stringify([
      { id: 'saved-profile' },
      { id: 42 },
      null,
    ]));
    localStorage.setItem('labcharts-active-profile-imported', 'sensitive');
    localStorage.setItem('labcharts-api-key', 'secret');
    localStorage.setItem('getbased-profile-shares-v1', 'old share index');
    localStorage.setItem('getbased-profile-shares-v1:fixture', 'share credential envelope');
    localStorage.setItem('unrelated-setting', 'keep');
    sessionStorage.setItem('labcharts-import-review-draft-v1', 'sensitive');
    sessionStorage.setItem('oura-oauth-pending', 'sensitive');
    sessionStorage.setItem('google_health-oauth-pending', 'sensitive');
    sessionStorage.setItem('unrelated-session', 'keep');

    const appDatabases = [
      'labcharts-wearables-default',
      'labcharts-cycle-default',
      'labcharts-wearables-active-profile',
      'labcharts-cycle-active-profile',
      'labcharts-wearables-saved-profile',
      'labcharts-cycle-saved-profile',
      'labcharts-wearables-orphaned-profile',
      'labcharts-cycle-orphaned-profile',
      'labcharts-blobs',
      'labcharts-backups',
      'labcharts-wearables-credential-vault',
      'labcharts-future-store',
      'getbased-nutrition-default',
      'getbased-nutrition-active-profile',
      'getbased-nutrition-orphaned-profile',
      'getbased-evolu8-identity',
      'getbased-cashu',
    ];
    await Promise.all([...appDatabases, 'third-party-database'].map(openDatabase));

    const deleteCache = vi.fn<CacheStorage['delete']>(async () => true);
    globalThis.caches = ({
      keys: vi.fn(async () => ['labcharts-app-v1', 'third-party-cache', 'labcharts-runtime-v2']),
      delete: deleteCache,
    } as unknown as CacheStorage);

    await eraseAllLocalAppData();

    expect(localStorage.getItem('labcharts-active-profile')).toBeNull();
    expect(localStorage.getItem('labcharts-profiles')).toBeNull();
    expect(localStorage.getItem('labcharts-active-profile-imported')).toBeNull();
    expect(localStorage.getItem('labcharts-api-key')).toBeNull();
    expect(localStorage.getItem('getbased-profile-shares-v1')).toBeNull();
    expect(localStorage.getItem('getbased-profile-shares-v1:fixture')).toBeNull();
    expect(localStorage.getItem('unrelated-setting')).toBe('keep');
    expect(sessionStorage.getItem('labcharts-import-review-draft-v1')).toBeNull();
    expect(sessionStorage.getItem('oura-oauth-pending')).toBeNull();
    expect(sessionStorage.getItem('google_health-oauth-pending')).toBeNull();
    expect(sessionStorage.getItem('unrelated-session')).toBe('keep');
    expect(await databaseNames()).toEqual(['third-party-database']);
    expect(deleteCache.mock.calls.map(([key]) => key).sort()).toEqual([
      'labcharts-app-v1',
      'labcharts-runtime-v2',
    ]);
  });

  it('deletes owned OPFS directories and preserves unrelated directories', async () => {
    const removeEntry = vi.fn(async () => {});
    const storage = {
      getDirectory: async () => ({
        removeEntry,
        async *entries() {
          for (const name of ['lens-local', '.getbased4', '.getbased8g3', 'third-party']) {
            yield [name, { kind: 'directory' }];
          }
        },
      }),
    };
    const previous = Object.getOwnPropertyDescriptor(navigator, 'storage');
    Object.defineProperty(navigator, 'storage', { configurable: true, value: storage });
    try {
      await eraseAllLocalAppData();
      expect(removeEntry.mock.calls).toEqual([
        ['lens-local', { recursive: true }], ['.getbased4', { recursive: true }], ['.getbased8g3', { recursive: true }],
      ]);
    } finally {
      if (previous) Object.defineProperty(navigator, 'storage', previous);
      else Reflect.deleteProperty(navigator, 'storage');
    }
  });

  it('uses known profile fallbacks when database enumeration is unavailable', async () => {
    localStorage.setItem('labcharts-active-profile', 'active-profile');
    localStorage.setItem('labcharts-profiles', 'v1:encrypted-profile-list');
    localStorage.setItem('labcharts-private', 'remove');

    const deleteDatabase = vi.fn<(name: string) => ReturnType<typeof asyncDeleteRequest>>(() => asyncDeleteRequest('onsuccess'));
    globalThis.indexedDB = ({ deleteDatabase } as unknown as IDBFactory);
    globalThis.caches = ({ keys: vi.fn(async () => []), delete: vi.fn() } as unknown as CacheStorage);

    await eraseAllLocalAppData();

    const deletedNames = deleteDatabase.mock.calls.map(([name]) => name).sort();
    expect(deletedNames).toEqual([
      'getbased-cashu',
      'getbased-evolu8-identity',
      'getbased-migration',
      'getbased-nutrition-active-profile',
      'getbased-nutrition-default',
      'labcharts-backups',
      'labcharts-blobs',
      'labcharts-cycle-active-profile',
      'labcharts-cycle-default',
      'labcharts-wearables-active-profile',
      'labcharts-wearables-credential-vault',
      'labcharts-wearables-default',
    ]);
    expect(localStorage.getItem('labcharts-private')).toBeNull();
  });

  it('attempts every surface but rejects blocked and failed deletions', async () => {
    const storageEntries = ['labcharts-first', 'labcharts-second', 'unrelated'];
    const removedKeys: string[] = [];
    globalThis.localStorage = ({
      getItem: vi.fn(() => { throw new Error('storage read blocked'); }),
      setItem: vi.fn(),
      clear: vi.fn(),
      get length() { return storageEntries.length; },
      key: vi.fn((index: number) => storageEntries[index] ?? null),
      removeItem: vi.fn((key: string) => {
        removedKeys.push(key);
        if (key === 'labcharts-first') throw new Error('storage removal blocked');
      }),
    } as unknown as Storage);

    const deleteDatabase = vi.fn((name: string) => {
      if (name === 'labcharts-blobs') throw new Error('database API blocked');
      if (name.includes('wearables')) return asyncDeleteRequest('onblocked');
      if (name.includes('cycle')) return asyncDeleteRequest('onerror');
      return asyncDeleteRequest('onsuccess');
    });
    globalThis.indexedDB = ({
      databases: vi.fn(async () => { throw new Error('database enumeration blocked'); }),
      deleteDatabase,
    } as unknown as IDBFactory);
    globalThis.caches = ({
      keys: vi.fn(async () => { throw new Error('cache access blocked'); }),
      delete: vi.fn(),
    } as unknown as CacheStorage);

    await expect(eraseAllLocalAppData()).rejects.toThrow(/erasure was incomplete/);

    expect(removedKeys).toEqual(['labcharts-first', 'labcharts-second']);
    expect(deleteDatabase).toHaveBeenCalledWith('labcharts-wearables-default');
    expect(deleteDatabase).toHaveBeenCalledWith('labcharts-cycle-default');
    expect(deleteDatabase).toHaveBeenCalledWith('getbased-nutrition-default');
    expect(deleteDatabase).toHaveBeenCalledWith('getbased-evolu8-identity');
    expect(deleteDatabase).toHaveBeenCalledWith('labcharts-blobs');
    expect(deleteDatabase).toHaveBeenCalledWith('labcharts-wearables-credential-vault');
    expect(deleteDatabase).toHaveBeenCalledWith('getbased-cashu');
    expect(globalThis.caches.delete).not.toHaveBeenCalled();
  });

  it('fails closed when an available browser storage API is malformed', async () => {
    globalThis.localStorage = ({
      getItem: vi.fn(() => '{not-json'),
      setItem: vi.fn(),
      removeItem: vi.fn(),
      clear: vi.fn(),
      get length() { throw new Error('storage enumeration blocked'); },
      key: vi.fn(),
    } as unknown as Storage);
    delete (globalThis as { indexedDB?: IDBFactory }).indexedDB;
    globalThis.caches = ({} as unknown as CacheStorage);

    await expect(eraseAllLocalAppData()).rejects.toThrow(/erasure was incomplete/);

    expect(globalThis.localStorage.removeItem).not.toHaveBeenCalled();
  });
});
