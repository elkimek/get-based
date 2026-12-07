// Durable browser identity handoff from Evolu 7 to Evolu 8.
//
// The recovery mnemonic stays in IndexedDB. localStorage contains only a
// random, non-secret commit token so identity changes can invalidate the vault
// synchronously before either Evolu generation mutates its durable owner.

export interface EvoluIdentity { ownerId: string; mnemonic: string }
export interface EvoluIdentityStorage {
  getItem?: (key: string) => string | null;
  setItem?: (key: string, value: string) => unknown;
  removeItem?: (key: string) => unknown;
}
interface VaultLockManager {
  request?(name: string, operation: () => Promise<void>): Promise<void>;
}
interface VaultOptions {
  storage?: EvoluIdentityStorage | null;
  indexedDb?: IDBFactory | null;
  tokenFactory?: () => string;
  lockManager?: VaultLockManager | null;
}
interface VaultRecord { version?: unknown; token?: unknown; ownerId?: unknown; mnemonic?: unknown; envelope?: unknown }
type VaultOperation<Result> = (store: IDBObjectStore) => IDBRequest<Result> | void;

export const EVOLU8_IDENTITY_TOKEN_KEY = 'labcharts-sync-evolu8-identity-token';
const DATABASE_NAME = 'getbased-evolu8-identity';
const STORE_NAME = 'identity';
const RECORD_KEY = 'app-owner';
const RECORD_VERSION = 1;
const OPERATION_TIMEOUT_MS = 5_000;

interface IdentityProtection {
  getEncryptionEnabled(): boolean;
  encryptObject(value: unknown): Promise<unknown>;
  decryptObject(value: unknown): Promise<unknown>;
}
let passphraseProtection: IdentityProtection | undefined;
export function configureEvoluIdentityProtection(protection: IdentityProtection) {
  passphraseProtection = protection;
}

function openVaultDatabase(indexedDb: IDBFactory) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDb.open(DATABASE_NAME, 1);
    let settled = false;
    const timeout = setTimeout(() => {
      settled = true;
      reject(new Error('Evolu 8 identity vault timed out'));
    }, OPERATION_TIMEOUT_MS);
    const finish = (callback: () => void) => {
      if (settled) return false;
      settled = true;
      clearTimeout(timeout);
      callback();
      return true;
    };
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => {
      if (!finish(() => resolve(request.result))) request.result.close();
    };
    request.onerror = () => finish(() => reject(request.error || new Error('Identity vault open failed')));
    request.onblocked = () => finish(() => reject(new Error('Evolu 8 identity vault is blocked')));
  });
}

function runVaultTransaction<Result>(database: IDBDatabase, mode: IDBTransactionMode, operation: VaultOperation<Result>) {
  return new Promise<Result | undefined>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, mode);
    let result: Result | undefined;
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      callback();
    };
    const timeout = setTimeout(() => {
      try { transaction.abort(); } catch {}
      finish(() => reject(new Error('Evolu 8 identity vault transaction timed out')));
    }, OPERATION_TIMEOUT_MS);
    try {
      const request = operation(transaction.objectStore(STORE_NAME));
      if (request) {
        request.onsuccess = () => { result = request.result; };
        request.onerror = () => {};
      }
    } catch (error) {
      try { transaction.abort(); } catch {}
      finish(() => reject(error));
      return;
    }
    transaction.oncomplete = () => finish(() => resolve(result));
    transaction.onabort = () => finish(() => reject(
      transaction.error || new Error('Evolu 8 identity vault transaction aborted'),
    ));
    transaction.onerror = () => {};
  });
}

async function accessVault<Result>(indexedDb: IDBFactory, mode: IDBTransactionMode, operation: VaultOperation<Result>) {
  const database = (await openVaultDatabase(indexedDb) as IDBDatabase);
  try {
    return await runVaultTransaction(database, mode, operation);
  } finally {
    database.close();
  }
}

function createCommitToken() {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  }
  return `${Date.now()}-${Math.random()}`;
}

function readCommitToken(storage: EvoluIdentityStorage | null | undefined) {
  try { return String(storage?.getItem?.(EVOLU8_IDENTITY_TOKEN_KEY) || ''); } catch { return ''; }
}

async function sealMnemonic(token: string, mnemonic: string, mode?: 'encrypted' | 'plain') {
  if (mode === 'encrypted' || (mode === undefined && passphraseProtection?.getEncryptionEnabled())) {
    const envelope = await passphraseProtection?.encryptObject({ token, mnemonic });
    if (!envelope) throw new Error('Unlock storage before protecting the Sync identity.');
    return envelope;
  }
  const { encryptDeviceCredential } = await import('./wearables-credential-vault.js');
  return encryptDeviceCredential(`evolu-identity:${token}`, mnemonic);
}

async function openMnemonic(record: VaultRecord, token: string) {
  if (!record.envelope) return typeof record.mnemonic === 'string' ? record.mnemonic : null;
  if (typeof record.envelope === 'string') {
    const { decryptDeviceCredential } = await import('./wearables-credential-vault.js');
    return decryptDeviceCredential(`evolu-identity:${token}`, record.envelope);
  }
  const plain = await passphraseProtection?.decryptObject(record.envelope) as { token?: unknown; mnemonic?: unknown } | null | undefined;
  return plain?.token === token && typeof plain.mnemonic === 'string' ? plain.mnemonic : null;
}

export function createEvolu8IdentityVault({
  storage = globalThis.localStorage,
  indexedDb = globalThis.indexedDB,
  tokenFactory = createCommitToken,
  lockManager = globalThis.navigator?.locks,
}: VaultOptions = {}) {
  // Invalidate in-flight work even when the first write has no token yet.
  // Token rechecks also detect changes made by a different vault/context.
  let revision = 0;
  const read = async () => {
    const startedRevision = revision;
    const token = readCommitToken(storage);
    if (!token || !indexedDb) return null;
    const record = (await accessVault(indexedDb, 'readonly', store => store.get(RECORD_KEY)) as VaultRecord | undefined);
    if (revision !== startedRevision || readCommitToken(storage) !== token || record?.token !== token) return null;
    if (record.version !== RECORD_VERSION || typeof record.ownerId !== 'string' || !record.ownerId) {
      throw new Error('The stored Sync identity could not be verified.');
    }
    const mnemonic = await openMnemonic(record, token);
    if (!mnemonic) throw new Error('The stored Sync identity could not be unlocked.');
    if (revision !== startedRevision || readCommitToken(storage) !== token) return null;
    if (!record.envelope) await reprotect();
    if (revision !== startedRevision || readCommitToken(storage) !== token) return null;
    return { ownerId: record.ownerId, mnemonic };
  };

  const withWriteLock = (operation: () => Promise<void>) => {
    if (typeof lockManager?.request !== 'function') {
      throw new Error('Evolu 8 identity vault coordination is unavailable');
    }
    return lockManager.request('getbased-evolu8-identity-write', operation);
  };

  const reprotect = async (mode?: 'encrypted' | 'plain') => {
    if (!indexedDb || !readCommitToken(storage)) return;
    return withWriteLock(async () => {
      const token = readCommitToken(storage);
      if (!token) return;
      const record = (await accessVault(indexedDb, 'readonly', store => store.get(RECORD_KEY)) as VaultRecord | undefined);
      if (record?.token !== token || record.version !== RECORD_VERSION) return;
      if (mode === undefined && record.envelope) return;
      if (mode === 'plain' && typeof record.envelope === 'string') return;
      if (mode === 'encrypted' && record.envelope && typeof record.envelope !== 'string') return;
      const mnemonic = await openMnemonic(record, token);
      if (!mnemonic) throw new Error('The stored Sync identity could not be unlocked.');
      const envelope = await sealMnemonic(token, mnemonic, mode);
      if (readCommitToken(storage) !== token) return;
      await accessVault(indexedDb, 'readwrite', store => store.put({
        version: RECORD_VERSION, token, ownerId: record.ownerId, envelope,
      }, RECORD_KEY));
    });
  };

  const write = async ({ ownerId, mnemonic }: { ownerId: unknown; mnemonic: unknown }) => {
    if (!indexedDb || typeof storage?.setItem !== 'function' || typeof storage?.getItem !== 'function') {
      throw new Error('Evolu 8 identity vault storage is unavailable');
    }
    if (typeof ownerId !== 'string' || !ownerId.trim() || typeof mnemonic !== 'string' || !mnemonic.trim()) {
      throw new Error('Evolu 8 identity vault requires a valid ownerId and mnemonic');
    }
    const publishToken = storage.setItem.bind(storage);
    const readToken = storage.getItem.bind(storage);
    const startedRevision = ++revision;
    return withWriteLock(async () => {
      if (revision !== startedRevision) throw new Error('Evolu 8 identity vault write was invalidated or superseded');
      const previousToken = readCommitToken(storage);
      const token = String(tokenFactory() || '');
      if (!token) throw new Error('Evolu 8 identity vault token is unavailable');
      const envelope = await sealMnemonic(token, String(mnemonic));
      if (revision !== startedRevision || readCommitToken(storage) !== previousToken) {
        throw new Error('Evolu 8 identity vault write was invalidated or superseded');
      }
      await accessVault(indexedDb, 'readwrite', store => store.put({
        version: RECORD_VERSION,
        token,
        ownerId: String(ownerId),
        envelope,
      }, RECORD_KEY));
      if (revision !== startedRevision || readCommitToken(storage) !== previousToken) {
        throw new Error('Evolu 8 identity vault write was invalidated or superseded');
      }
      publishToken(EVOLU8_IDENTITY_TOKEN_KEY, token);
      if (readToken(EVOLU8_IDENTITY_TOKEN_KEY) !== token) {
        throw new Error('Evolu 8 identity vault commit was not retained');
      }
    });
  };

  const invalidate = () => {
    revision += 1;
    if (typeof storage?.removeItem !== 'function' || typeof storage?.getItem !== 'function') {
      throw new Error('Evolu 8 identity vault cannot be invalidated');
    }
    const removeToken = storage.removeItem.bind(storage);
    const readToken = storage.getItem.bind(storage);
    const clearToken = () => {
      removeToken(EVOLU8_IDENTITY_TOKEN_KEY);
      if (readToken(EVOLU8_IDENTITY_TOKEN_KEY) !== null) {
        throw new Error('Evolu 8 identity vault invalidation was not retained');
      }
    };
    clearToken();
    if (!indexedDb) return Promise.resolve();
    return Promise.resolve().then(() => withWriteLock(async () => {
      // A writer ahead of this deletion may have published since the synchronous
      // invalidation. Clear again under the lock before deleting its record.
      clearToken();
      await accessVault(indexedDb, 'readwrite', store => store.delete(RECORD_KEY)).catch(() => {});
    }));
  };

  return { invalidate, read, write, reprotect };
}
