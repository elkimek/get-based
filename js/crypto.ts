import {
  decryptAesGcmString as decrypt,
  decryptObjectWithKey,
  deriveKey,
  encryptAesGcmString as encrypt,
  encryptObjectWithKey,
  ENCRYPTION_MANIFEST_KEY,
  formatEncryptedStringEnvelope as formatEncryptedValue,
  isEncryptedObject,
  openDataKey,
  parseEncryptedStringEnvelope as parseEncryptedValue,
  verifyStoredDataKey,
  wrapDataKey,
} from './crypto-passphrase-key.js';
export type { ObjectEncryptionEnvelope } from './crypto-passphrase-key.js';
export { isEncryptedObject };
import { createPreparedLocalStorageValue } from './crypto-prepared-write.js';
import { configurePersonaJournalProtection, recoverAllPersonaStorage } from './persona-storage-transaction.js';
import { hasWhoopStorageDataToken } from './wearables-whoop-storage-contract.js';
import { configureValidRuntimeCallbacks } from './runtime-callbacks.js';
import { configureEvoluIdentityProtection, createEvolu8IdentityVault } from './sync-evolu8-identity-vault.js';
// crypto.ts — Encryption at rest, backup/restore, cross-tab sync

import type { ProfileData } from '../types/app-state.js';
import type { StorageMode } from './cashu-wallet-storage-types.js';

interface CryptoProfileDeps {
  buildSidebar: null | (() => void);
  invalidateData: null | (() => void);
  migrateProfileData: null | ((data: ProfileData) => unknown);
  navigate: null | ((view: string) => void);
}

import { getErrorMessage } from './caught-error.js';
import { registerAppErasureHook } from './app-erasure-hooks.js';
import { isProfileDataTransitionActive } from './profile-load-safety.js';
import { isAppExtensionSyncEncryptedStorageKey } from './app-extension-runtime.js';
import { state } from './state.js';
import { queueProfileDataWrite, profileDataBaseline, rebaseLiveProfileData, adoptProfileData, rememberProfileData } from './profile-data-writes.js';
import { profileStorageKey } from './profile-storage-key.js';
import { getBlob, getBlobKeys, setBlob, deleteBlob, shouldUseBlob } from './blob-storage.js';
import { configureNutritionStoreCrypto, migrateNutritionProfileDB } from './nutrition-store-reads.js';
import { ensureImportedArray } from './data-merge.js';
import { clearKeyCache, updateKeyCache } from './crypto-key-cache.js';
import {
  configureCycleStoreCrypto,
  getAllCycleImportMetaRaw,
  getAllCycleObservationsRaw,
  upsertCycleImportMetaBatchRaw,
  upsertCycleObservationBatchRaw,
} from './cycle-store.js';
import {
  configureWearablesStoreCrypto,
  decryptWearableDeviceLocalValue,
  deleteMeta,
  encryptWearableDeviceLocalValue,
  getAllDailyRaw,
  getMeta,
  setMeta,
  upsertDailyBatchRaw,
} from './wearables-store.js';
import { isDataProtectionStylesheetLoaded, loadDataProtectionStylesheetForAction } from './modal-lifecycle.js';
import {
  changePassphrase, configureCryptoUi, disableEncryption, installCryptoActionDelegates,
  loadBackupSnapshots, maybeShowBackupNudge, maybeShowEncryptionNudge,
  renderBackupSection, renderEncryptionSection, prepareBackupSection, prepareEncryptionSection,
  hydrateProtectionSettings, disposeSettingsProtection, showEnableEncryptionModal,
  showPassphraseModal, toggleBackupSnapshots,
} from './crypto-ui.js';

export { getCachedKey, updateKeyCache } from './crypto-key-cache.js';
export {
  changePassphrase, disableEncryption, installCryptoActionDelegates,
  loadBackupSnapshots, maybeShowBackupNudge, maybeShowEncryptionNudge,
  renderBackupSection, renderEncryptionSection, prepareBackupSection, prepareEncryptionSection,
  hydrateProtectionSettings, disposeSettingsProtection, showEnableEncryptionModal, toggleBackupSnapshots,
};

const appWindow = (typeof window !== 'undefined' ? window : {}) as Window & typeof globalThis & { __WEARABLES_TEST?: boolean };

const needsDataProtectionStylesheet = () => typeof document !== 'undefined' && !!document.querySelector('[data-data-protection-stylesheet-anchor]') && !isDataProtectionStylesheetLoaded();
const cryptoProfileDeps: CryptoProfileDeps = {
  buildSidebar: null,
  invalidateData: null,
  migrateProfileData: null,
  navigate: null,
};

function navigateCryptoView(view: string) {
  cryptoProfileDeps.navigate?.(view);
}

function buildCryptoSidebar() {
  cryptoProfileDeps.buildSidebar?.();
}

export function configureCryptoProfileDeps(deps: Partial<CryptoProfileDeps> = {}) {
  return configureValidRuntimeCallbacks(cryptoProfileDeps, deps, ["buildSidebar","invalidateData","migrateProfileData","navigate"]);
}

// ═══════════════════════════════════════════════
// SENSITIVE KEY PATTERNS
// ═══════════════════════════════════════════════
const SENSITIVE_PATTERNS = [
  /^labcharts-.+-(?:focusCard|contextHealth|suppImpact)$/,
  /^labcharts-agent-access-revocation-[a-f0-9]{64}$/,
  /^labcharts-.+-correlation-workspace$/,
  /^labcharts-.+-imported$/,
  /^labcharts-.+-imported-corrupt$/,
  /^labcharts-.+-chat$/,
  /^labcharts-.+-chat-threads$/,
  /^labcharts-.+-agent-draft-claims$/,
  /^labcharts-.+-app-control-.+$/,
  /^labcharts-.+-chat-t_.+$/,
  /^labcharts-.+-chatDraft_.+$/,
  /^labcharts-.+-chatPersonalityCustom$/,
  /^labcharts-.+-chatPersonalityDeleted$/,
  /^labcharts-imported$/,
  /^labcharts-profiles$/,
  /^labcharts-api-key$/,
  /^labcharts-agent-host-token$/,
  /^labcharts-companion-pairing$/,
  /^labcharts-venice-key$/,
  /^labcharts-openrouter-key$/,
  /^labcharts-routstr-key$/,
  /^labcharts-routstr-sessions$/,
  /^labcharts-ppq-key$/, /^labcharts-ppq-credit-id$/,
  /^labcharts-custom-key$/,
  /^labcharts-lens-key$/,
  /^labcharts-ollama$/,
  /^labcharts-ollama-pii-key$/,
  /^labcharts-xai-voice-key$/,
  /^labcharts-elevenlabs-voice-key$/,
  /^labcharts-voice-local-server-key$/,
  /^labcharts-cashu-wallet-mnemonic$/,
  /^labcharts-meteo-config$/,
];

export function isSensitiveKey(key: string) {
  return SENSITIVE_PATTERNS.some(p => p.test(key))
    || isAppExtensionSyncEncryptedStorageKey(key);
}

const whoopStorageDeps = {
  decryptWearableDeviceLocalValue,
  deleteMeta,
  encryptWearableDeviceLocalValue,
  getMeta,
  setMeta,
};
const transformWhoopStorage = (key: string, value: string, mode: string, encrypted = false) => hasWhoopStorageDataToken(value)
  ? import('./wearables-whoop-storage.js')
    .then(module => module.transformWhoopStorageValue(key, value, mode, encrypted, whoopStorageDeps))
  : Promise.resolve({ value, storedValue: value, migrated: false });

// ═══════════════════════════════════════════════
// KEY LIFECYCLE
// ═══════════════════════════════════════════════
let _sessionKey: CryptoKey | null = null;

let deviceCredentialCryptoLoad: Promise<typeof import('./wearables-credential-vault.js')> | null = null;
function loadDeviceCredentialCrypto() {
  if (!deviceCredentialCryptoLoad) deviceCredentialCryptoLoad = import('./wearables-credential-vault.js');
  return deviceCredentialCryptoLoad;
}
function isDeviceCredentialValue(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('d1:');
}
async function encryptDeviceCredential(storageKey: string, plaintext: string) {
  return (await loadDeviceCredentialCrypto()).encryptDeviceCredential(storageKey, plaintext);
}
async function decryptDeviceCredential(storageKey: string, envelope: string) {
  return (await loadDeviceCredentialCrypto()).decryptDeviceCredential(storageKey, envelope);
}

// ═══════════════════════════════════════════════
// API KEY CACHE — sync access to decrypted API keys
// ═══════════════════════════════════════════════
const API_KEY_LS_KEYS = [
  'labcharts-api-key',
  'labcharts-agent-host-token',
  'labcharts-companion-pairing',
  'labcharts-venice-key',
  'labcharts-openrouter-key',
  'labcharts-routstr-key',
  'labcharts-routstr-sessions',
  'labcharts-ppq-key', 'labcharts-ppq-credit-id',
  'labcharts-lens-key',
  'labcharts-custom-key',
  'labcharts-ollama',
  'labcharts-ollama-pii-key',
  'labcharts-xai-voice-key',
  'labcharts-elevenlabs-voice-key',
  'labcharts-voice-local-server-key',
  'labcharts-cashu-wallet-mnemonic',
  'labcharts-meteo-config',
];

export function isCredentialKey(key: string) {
  if (/^labcharts-agent-access-revocation-[a-f0-9]{64}$/.test(key)) return true;
  return API_KEY_LS_KEYS.includes(key) || isAppExtensionSyncEncryptedStorageKey(key);
}

export async function decryptKeyCache() {
  clearKeyCache();
  const keys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index));
  for (const lsKey of keys) {
    if (!lsKey || !isCredentialKey(lsKey)) continue;
    const raw = localStorage.getItem(lsKey);
    if (raw === null) continue;
    if (isDeviceCredentialValue(raw)) {
      try {
        const plaintext = await decryptDeviceCredential(lsKey, raw);
        if (plaintext !== null) updateKeyCache(lsKey, plaintext);
      } catch (error) {
        console.warn(`[crypto] device credential ${lsKey} could not be loaded`, error);
      }
    } else if (isEncryptedValue(raw) && _sessionKey) {
      const parsed = parseEncryptedValue(raw);
      if (!parsed) continue;
      try {
        const plaintext = await decrypt(_sessionKey, parsed.iv, parsed.ciphertext, parsed.aadBound ? lsKey : undefined);
        updateKeyCache(lsKey, plaintext);
      } catch { /* skip if can't decrypt */ }
    } else if (!isEncryptedValue(raw)) {
      updateKeyCache(lsKey, raw);
    }
  }
}

export function getEncryptionEnabled() {
  return localStorage.getItem('labcharts-encryption-enabled') === 'true';
}

export function isUnlocked() {
  return _sessionKey !== null;
}

export function isEncryptedValue(val: unknown): val is string {
  return typeof val === 'string' && val.startsWith('v1:');
}

// ═══════════════════════════════════════════════
// OBJECT ENCRYPTION (for IDB rows where the envelope IS an object)
// ═══════════════════════════════════════════════
// Wearable L1 IndexedDB stores rows as objects; we don't want to base64-
// stringify them like we do for localStorage. These helpers wrap a JSON-
// serializable plain object into `{_enc:'v1', iv:Uint8Array, ct:Uint8Array}`
// that re-serializes through structured-clone (IDB) without coercion.
//
// Returns null when encryption is off / locked — callers fall back to
// writing the plain object. Reads detect the envelope marker and decrypt
// transparently; legacy plaintext rows pass through.

export async function encryptObject(plainObj: unknown) {
  if (!getEncryptionEnabled() || !_sessionKey) return null;
  return encryptObjectWithKey(plainObj, _sessionKey);
}

export async function decryptObject<Value = Record<string, unknown>>(envelope: unknown): Promise<Value | null> {
  return decryptObjectWithKey<Value>(envelope, _sessionKey);
}
const indexedDBCryptoDeps = {
  getEncryptionEnabled, encryptObject, isEncryptedObject, decryptObject,
};
configureEvoluIdentityProtection(indexedDBCryptoDeps);
configurePersonaJournalProtection({ enabled: getEncryptionEnabled, seal: encryptObject, open: decryptObject });
export const getCashuWalletStoreCryptoDeps = () => ({
  ...indexedDBCryptoDeps,
  encryptedGetItem: (key: string) => encryptedGetItem(key, { throwOnDecryptError: true }),
  encryptedSetItem: encryptedSetCredentialItem,
  encryptDeviceCredential,
  decryptDeviceCredential,
});
configureCycleStoreCrypto(indexedDBCryptoDeps);
configureWearablesStoreCrypto(indexedDBCryptoDeps);
configureNutritionStoreCrypto(indexedDBCryptoDeps);

// TEST-ONLY: injects a freshly-derived key so behavioral tests can drive
// the encrypt/decrypt round-trip without going through the passphrase
// modal. Gated on the runtime __WEARABLES_TEST flag so a missed call site can't
// reach into production. The matching `_setEncryptionEnabledForTest`
// pair lives below.
export async function _setTestSessionKey(passphrase: string | null) {
  if (!appWindow.__WEARABLES_TEST) {
    throw new Error('_setTestSessionKey is test-only — enable the runtime __WEARABLES_TEST flag first');
  }
  if (passphrase === null) { _sessionKey = null; return null; }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  _sessionKey = await deriveKey(passphrase, salt);
  return salt;
}

export async function _migrateAllStorageForTest(mode: string) {
  if (!appWindow.__WEARABLES_TEST) throw new Error('_migrateAllStorageForTest is test-only.');
  if (mode === 'encrypted') {
    await migrateSensitiveKeys();
    return migrateLocalIDB('encrypted');
  }
  if (mode === 'plain') {
    const migrated = await migrateLocalIDB('plain');
    await decryptAllSensitiveKeys();
    return migrated;
  }
  throw new Error(`Unsupported migration mode: ${mode}`);
}

// ═══════════════════════════════════════════════
// STORAGE WRAPPERS
// ═══════════════════════════════════════════════
export async function encryptedSetCredentialItem(key: string, value: string) {
  if (!isCredentialKey(key)) throw new Error(`Credential key is not allowlisted: ${key}`);
  let stored;
  if (getEncryptionEnabled()) {
    if (!_sessionKey) throw new Error('Credential storage is locked; unlock encryption before saving.');
    const { iv, ciphertext } = await encrypt(_sessionKey, value, key);
    stored = formatEncryptedValue(iv, ciphertext, true);
  } else {
    stored = await encryptDeviceCredential(key, value);
  }
  localStorage.setItem(key, stored);
  updateKeyCache(key, value);
}

/** Native storage owners can prepare ciphertext before a synchronous guarded commit. */
export const prepareEncryptedLocalStorageValue = createPreparedLocalStorageValue({
  usesNativeWriter: key => isCredentialKey(key) || shouldUseBlob(key), isSensitiveKey,
  encryptionEnabled: getEncryptionEnabled, sessionKey: () => _sessionKey,
  encryptValue: async (key, value, storageKey) => {
    const { iv, ciphertext } = await encrypt(key, value, storageKey);
    return formatEncryptedValue(iv, ciphertext, true);
  },
});

export async function encryptedSetItem(key: string, value: string) {
  if (isCredentialKey(key)) return encryptedSetCredentialItem(key, value);
  const valueForStorage = key.endsWith('-imported')
    ? (await transformWhoopStorage(key, value, 'protect')).value
    : value;
  if (isSensitiveKey(key) && getEncryptionEnabled() && !_sessionKey) {
    throw new Error('Profile storage is locked; unlock encryption before saving.');
  }
  let stored;
  if (isSensitiveKey(key) && getEncryptionEnabled() && _sessionKey) {
    const { iv, ciphertext } = await encrypt(_sessionKey, valueForStorage, key);
    stored = formatEncryptedValue(iv, ciphertext, true);
  } else {
    stored = valueForStorage;
  }
  // Big-blob keys (currently `*-imported`) go to IndexedDB to escape
  // the ~5 MB localStorage cap. Failed IDB writes propagate so callers
  // can show a quota error — falling back to localStorage on failure
  // would just trade an explicit error for the silent wedge we're
  // trying to leave behind.
  if (shouldUseBlob(key)) {
    await setBlob(key, stored);
    // Best-effort cleanup of any localStorage leftover from a pre-IDB
    // install. We've already written to IDB above so the canonical
    // copy is safe.
    try { localStorage.removeItem(key); } catch {}
  } else {
    localStorage.setItem(key, stored);
  }
}

export async function encryptedGetItem(key: string, options: { throwOnDecryptError?: boolean } = {}) {
  let raw;
  if (shouldUseBlob(key)) {
    raw = await getBlob(key);
    // Migration path: pre-IDB installs have the blob in localStorage.
    // On the first read we copy it into IDB and (only on successful
    // write) clear it from localStorage. Failed migration keeps the
    // localStorage copy intact so the value isn't lost.
    if (raw == null) {
      const lsRaw = localStorage.getItem(key);
      if (lsRaw !== null) {
        raw = lsRaw;
        try {
          await setBlob(key, lsRaw);
          try { localStorage.removeItem(key); } catch {}
        } catch (e) {
          console.warn('[crypto] blob migration failed for', key, '—', getErrorMessage(e, e));
        }
      }
    }
  } else {
    raw = localStorage.getItem(key);
  }
  if (raw == null) return null;
  if (options.throwOnDecryptError && isEncryptedValue(raw) && !_sessionKey) {
    throw new Error('Profile storage is locked; unlock encryption before reading.');
  }
  let plaintext: string | null = raw;
  if (isDeviceCredentialValue(raw)) {
    plaintext = await decryptDeviceCredential(key, raw);
    if (plaintext !== null && isCredentialKey(key)) updateKeyCache(key, plaintext);
  } else if (isEncryptedValue(raw)) {
    if (!_sessionKey) return null;
    const parsed = parseEncryptedValue(raw);
    if (!parsed) {
      if (options.throwOnDecryptError) throw new Error('Stored data has an invalid encryption envelope.');
      return raw;
    }
    try {
      plaintext = await decrypt(_sessionKey, parsed.iv, parsed.ciphertext, parsed.aadBound ? key : undefined);
      if (isCredentialKey(key)) updateKeyCache(key, plaintext);
    } catch (error) {
      if (options.throwOnDecryptError) throw error;
      return null; // wrong key or corrupt
    }
  }
  if (plaintext === null) {
    if (options.throwOnDecryptError) throw new Error('Stored data could not be decrypted.');
    return null;
  }

  if (!key.endsWith('-imported')) return plaintext;
  const hydrated = await transformWhoopStorage(key, plaintext, 'hydrate', isEncryptedValue(raw));
  if (hydrated.migrated) {
    if (shouldUseBlob(key)) await setBlob(key, hydrated.storedValue);
    else localStorage.setItem(key, hydrated.storedValue);
  }
  return hydrated.value;
}

// Companion to encryptedSetItem/encryptedGetItem — ensures big-blob
// keys are removed from BOTH backends. Use this for any cleanup path
// that wipes profile data, otherwise IDB residue accumulates after
// profile deletion / reset.
export async function encryptedRemoveItem(key: string, options: { throwOnBlobError?: boolean | undefined } = {}) {
  if (shouldUseBlob(key)) {
    try {
      await deleteBlob(key, { throwOnError: options.throwOnBlobError });
    } catch (error) {
      if (options.throwOnBlobError) throw error;
    }
  }
  try { localStorage.removeItem(key); } catch {}
  if (isSensitiveKey(key)) updateKeyCache(key, null);
}

// ═══════════════════════════════════════════════
// INITIALIZATION
// ═══════════════════════════════════════════════
export async function initEncryption() {
  if (!getEncryptionEnabled()) {
    const volatileCredentials = await migrateDeviceProtectedKeys();
    await decryptKeyCache();
    for (const [key, value] of volatileCredentials) updateKeyCache(key, value);
    return;
  }
  if (needsDataProtectionStylesheet()) await loadDataProtectionStylesheetForAction();
  await new Promise<void>((resolve) => {
    showPassphraseModal(resolve);
  });
  await migrateSensitiveKeys();
  await migrateLocalIDB('encrypted');
  await purgePlaintextAutoBackups().catch(() => {});
  await decryptKeyCache();
}

async function migrationProfileIds() {
  const ids = new Set<string>();
  for (const profile of Array.isArray(state.profiles) ? state.profiles : []) {
    if (profile?.id) ids.add(profile.id as string);
  }
  if (state.currentProfile) ids.add(state.currentProfile);
  const active = localStorage.getItem('labcharts-active-profile');
  if (active) ids.add(active);
  let profilesRaw = localStorage.getItem('labcharts-profiles');
  if (profilesRaw && isEncryptedValue(profilesRaw)) {
    const parsed = parseEncryptedValue(profilesRaw);
    if (!parsed || !_sessionKey) throw new Error('Encrypted profile list could not be read for storage migration.');
    profilesRaw = await decrypt(_sessionKey, parsed.iv, parsed.ciphertext, parsed.aadBound ? 'labcharts-profiles' : undefined);
  }
  if (profilesRaw) {
    const profiles: unknown = JSON.parse(profilesRaw);
    for (const profile of (Array.isArray(profiles) ? profiles : []) as Array<{ id?: unknown } | null>) {
      if (profile?.id) ids.add(profile.id as string);
    }
  }
  return [...ids];
}

async function sensitiveBlobKeys() {
  const keys = new Set(['labcharts-imported']);
  for (const profileId of await migrationProfileIds()) {
    keys.add(profileStorageKey(profileId, 'imported'));
    keys.add(profileStorageKey(profileId, 'imported-corrupt'));
    keys.add(profileStorageKey(profileId, 'agent-draft-claims'));
  }
  try {
    for (const key of await getBlobKeys()) if (isSensitiveKey(key)) keys.add(key);
  } catch {}
  return [...keys];
}

async function migrateSensitiveKeys() {
  if (!_sessionKey) throw new Error('Encryption key is locked.');
  await recoverAllPersonaStorage();
  const blobKeys = await sensitiveBlobKeys();
  const lsKeys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
  for (const key of lsKeys) {
    if (!key || !isSensitiveKey(key)) continue;
    const raw = localStorage.getItem(key);
    if (raw === null || isEncryptedValue(raw)) continue; // already encrypted
    const plaintext = isDeviceCredentialValue(raw)
      ? await decryptDeviceCredential(key, raw)
      : raw;
    if (plaintext === null) throw new Error(`Device credential ${key} could not be decrypted.`);
    const { iv, ciphertext } = await encrypt(_sessionKey, plaintext, key);
    localStorage.setItem(key, formatEncryptedValue(iv, ciphertext, true));
  }
  for (const key of blobKeys) {
    const raw = await getBlob(key);
    if (typeof raw !== 'string' || !raw || isEncryptedValue(raw)) continue;
    const { iv, ciphertext } = await encrypt(_sessionKey, raw, key);
    await setBlob(key, formatEncryptedValue(iv, ciphertext, true));
  }
}

async function decryptAllSensitiveKeys() {
  if (!_sessionKey) throw new Error('Encryption key is locked.');
  await recoverAllPersonaStorage();
  const blobKeys = await sensitiveBlobKeys();
  const lsKeys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
  for (const key of lsKeys) {
    if (!key || !isSensitiveKey(key)) continue;
    const raw = localStorage.getItem(key);
    if (raw === null || !isEncryptedValue(raw)) continue;
    const parsed = parseEncryptedValue(raw);
    if (!parsed) throw new Error(`Encrypted value ${key} is malformed.`);
    let plaintext = await decrypt(_sessionKey, parsed.iv, parsed.ciphertext, parsed.aadBound ? key : undefined);
    if (key.endsWith('-imported')) plaintext = (await transformWhoopStorage(key, plaintext, 'protect')).value;
    if (isCredentialKey(key)) {
      localStorage.setItem(key, await encryptDeviceCredential(key, plaintext));
      updateKeyCache(key, plaintext);
    } else {
      localStorage.setItem(key, plaintext);
    }
  }
  for (const key of blobKeys) {
    const raw = await getBlob(key);
    if (typeof raw !== 'string' || !isEncryptedValue(raw)) continue;
    const parsed = parseEncryptedValue(raw);
    if (!parsed) throw new Error(`Encrypted value ${key} is malformed.`);
    let plaintext = await decrypt(_sessionKey, parsed.iv, parsed.ciphertext, parsed.aadBound ? key : undefined);
    if (key.endsWith('-imported')) plaintext = (await transformWhoopStorage(key, plaintext, 'protect')).value;
    await setBlob(key, plaintext);
  }
}

async function migrateDeviceProtectedKeys() {
  const volatileCredentials = new Map<string, string>();
  const storageKeys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index));
  for (const key of storageKeys) {
    if (!key || !isCredentialKey(key)) continue;
    const raw = localStorage.getItem(key);
    if (raw === null || isDeviceCredentialValue(raw) || isEncryptedValue(raw)) continue;
    try {
      localStorage.setItem(key, await encryptDeviceCredential(key, raw));
      updateKeyCache(key, raw);
    } catch (error) {
      // A blocked/evicted IndexedDB vault must not abort the rest of startup
      // or leave a legacy credential in clear text. Keep it usable in memory
      // for this session; the provider will ask for it again after reload.
      volatileCredentials.set(key, raw);
      try { localStorage.removeItem(key); } catch {}
      console.warn(`[crypto] device protection unavailable for ${key}; keeping it in memory only`, error);
    }
  }
  return volatileCredentials;
}

async function transformPayloadRows<Row extends Record<string, unknown>>(rows: Row[], keyFields: Array<keyof Row & string>, mode: StorageMode) {
  const changed: Row[] = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row?._payload) {
      if (mode === 'plain') continue;
      const keys: Record<string, unknown> = {};
      const payload = { ...row };
      for (const key of keyFields) {
        keys[key] = payload[key];
        delete payload[key];
      }
      changed.push({ ...keys, _payload: await encryptObjectWithKey(payload, _sessionKey!) } as unknown as Row);
      continue;
    }
    if (!isEncryptedObject(row._payload)) throw new Error('Encrypted IndexedDB row has an invalid envelope.');
    if (mode === 'encrypted') continue;
    const payload = await decryptObject(row._payload);
    if (!payload) throw new Error('Encrypted IndexedDB row could not be decrypted.');
    const keys: Record<string, unknown> = {};
    for (const key of keyFields) keys[key] = row[key];
    changed.push({ ...keys, ...payload } as Row);
  }
  return changed;
}

let _holdingWalletLock = false;

async function migrateLocalIDB(mode: StorageMode) {
  if (!_sessionKey) throw new Error('Encryption key is locked.');
  await createEvolu8IdentityVault().reprotect(mode);
  let migrated = 0;
  if (!_holdingWalletLock) {
    const cashuStore = await import('./cashu-wallet-store.js');
    cashuStore.configureCashuWalletStoreCryptoDeps(getCashuWalletStoreCryptoDeps());
    const migrateWallet = () => cashuStore.migrateCashuWalletStorage(mode);
    migrated = navigator.locks?.request
      ? await navigator.locks.request(cashuStore.WALLET_LOCK_NAME, migrateWallet)
      : await migrateWallet();
  }
  for (const profileId of await migrationProfileIds()) {
    const wearableRows = await transformPayloadRows(await getAllDailyRaw(profileId), ['source', 'date'], mode);
    const cycleRows = await transformPayloadRows(await getAllCycleObservationsRaw(profileId), ['source', 'date', 'importId'], mode);
    const importRows = await transformPayloadRows(await getAllCycleImportMetaRaw(profileId), ['importId', 'source'], mode);
    await upsertDailyBatchRaw(profileId, wearableRows);
    await upsertCycleObservationBatchRaw(profileId, cycleRows);
    await upsertCycleImportMetaBatchRaw(profileId, importRows);
    migrated += wearableRows.length + cycleRows.length + importRows.length + await migrateNutritionProfileDB(profileId, mode);
  }
  return migrated;
}

async function verifyDataKey(key: CryptoKey) {
  await verifyStoredDataKey(key, { isSensitiveKey, getBlobKeys, getBlob });
}

async function unlockEncryption(passphrase: string) {
  const manifest = localStorage.getItem(ENCRYPTION_MANIFEST_KEY);
  if (!manifest) throw new Error('No encryption salt found');
  const key = await openDataKey(passphrase, manifest);
  if (!manifest.startsWith('v2:')) await verifyDataKey(key);
  if (localStorage.getItem(ENCRYPTION_MANIFEST_KEY) !== manifest) throw new Error('Encryption settings changed in another tab.');
  _sessionKey = key;
  if (getEncryptionEnabled()) await purgePlaintextAutoBackups().catch(() => {});
}

async function prepareEncryption(passphrase: string) {
  const prepare = async () => {
    if (getEncryptionEnabled() || localStorage.getItem(ENCRYPTION_MANIFEST_KEY)) throw new Error('Encryption is already enabled. Reload to unlock with your existing passphrase.');
    const dek = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
    const manifest = await wrapDataKey(passphrase, dek);
    _sessionKey = await openDataKey(passphrase, manifest);
    localStorage.setItem(ENCRYPTION_MANIFEST_KEY, manifest);
    localStorage.setItem('labcharts-encryption-enabled', 'true');
  };
  if (globalThis.navigator?.locks) await navigator.locks.request(ENCRYPTION_MANIFEST_KEY, prepare);
  else await prepare();
}

async function migrateEncryptionStorage() {
  await migrateSensitiveKeys();
  await migrateLocalIDB('encrypted');
  await purgePlaintextAutoBackups();
  await decryptKeyCache();
}

async function disableEncryptionStorage() {
  const runDisable = async () => {
    const cashuStore = await import('./cashu-wallet-store.js');
    cashuStore.configureCashuWalletStoreCryptoDeps(getCashuWalletStoreCryptoDeps());
    const finalizeUnderWalletLock = async () => {
      const wasEnabled = localStorage.getItem('labcharts-encryption-enabled');
      // Clear the enabled flag while holding WALLET_LOCK_NAME and keeping
      // ENCRYPTION_MANIFEST_KEY + _sessionKey intact so no concurrent tab or
      // funding monitor can write new v1 rows under a DEK about to be removed.
      localStorage.removeItem('labcharts-encryption-enabled');
      _holdingWalletLock = true;
      try {
        await migrateLocalIDB('plain');
        await cashuStore.migrateCashuWalletStorage('plain');
        await decryptAllSensitiveKeys();
      } catch (error) {
        if (wasEnabled !== null) localStorage.setItem('labcharts-encryption-enabled', wasEnabled);
        throw error;
      } finally {
        _holdingWalletLock = false;
      }
      localStorage.removeItem(ENCRYPTION_MANIFEST_KEY);
      _sessionKey = null;
      clearKeyCache();
      await decryptKeyCache();
    };
    if (globalThis.navigator?.locks) {
      await navigator.locks.request(cashuStore.WALLET_LOCK_NAME, finalizeUnderWalletLock);
    } else {
      await finalizeUnderWalletLock();
    }
  };
  if (globalThis.navigator?.locks) {
    await navigator.locks.request(ENCRYPTION_MANIFEST_KEY, runDisable);
  } else {
    await runDisable();
  }
}

async function changeEncryptionPassphrase(oldPassphrase: string, newPassphrase: string) {
  const rotate = async () => {
    const previous = localStorage.getItem(ENCRYPTION_MANIFEST_KEY);
    if (!previous || !getEncryptionEnabled()) throw new Error('Encryption is disabled.');
    const dataKey = await openDataKey(oldPassphrase, previous, true);
    if (!previous.startsWith('v2:')) await verifyDataKey(dataKey);
    const manifest = await wrapDataKey(newPassphrase, dataKey);
    const session = await openDataKey(newPassphrase, manifest);
    if (localStorage.getItem(ENCRYPTION_MANIFEST_KEY) !== previous) throw new Error('Encryption settings changed in another tab.');
    localStorage.setItem(ENCRYPTION_MANIFEST_KEY, manifest);
    _sessionKey = session;
  };
  if (globalThis.navigator?.locks) await navigator.locks.request(ENCRYPTION_MANIFEST_KEY, rotate);
  else await rotate();
}

globalThis.addEventListener?.('storage', event => {
  const key = (event as StorageEvent).key;
  if (key === ENCRYPTION_MANIFEST_KEY || key === null || (key === 'labcharts-encryption-enabled' && !getEncryptionEnabled())) {
    _sessionKey = null;
    clearKeyCache();
  }
});

import { buildBackupSnapshot, configureBackupRuntimeDeps, scheduleAutoBackup, openBackupDB, initFolderBackup, purgePlaintextAutoBackups } from './backup.js';
export { buildBackupSnapshot, scheduleAutoBackup, openBackupDB, initFolderBackup };

configureBackupRuntimeDeps({ encryptedGetItem, encryptedSetItem: encryptedSetCredentialItem, getEncryptionEnabled, isCredentialKey });
configureCryptoUi({
  changeEncryptionPassphrase,
  clearEncryptionSession: () => { _sessionKey = null; clearKeyCache(); },
  disableEncryptionStorage, encryptedGetItem, getEncryptionEnabled, migrateEncryptionStorage, prepareEncryption, unlockEncryption,
});

// ═══════════════════════════════════════════════
// CROSS-TAB SYNC (BroadcastChannel)
// ═══════════════════════════════════════════════
let _bc: BroadcastChannel | null = null;
registerAppErasureHook(() => { _sessionKey = null; clearKeyCache(); try { _bc?.close(); } catch {} _bc = null; });

export function initBroadcastChannel() {
  if (typeof BroadcastChannel === 'undefined') return;
  try { _bc?.close(); } catch {}
  _bc = new BroadcastChannel('labcharts-sync');
  _bc.onmessage = async (event) => {
    const { type, profileId } = (event.data || {}) as { type?: unknown; profileId?: string };
    if (type !== 'data-changed' || profileId !== state.currentProfile || isProfileDataTransitionActive()) return;
    // Serialize reads with saves so an older broadcast cannot roll back a
    // newer commit. Retain unsaved edits and their conflict baseline.
    await queueProfileDataWrite(profileId, async () => {
      if (profileId !== state.currentProfile || isProfileDataTransitionActive()) return;
      const live = state.importedData;
      const raw = await encryptedGetItem(profileStorageKey(profileId, 'imported'), { throwOnDecryptError: true });
      if (!raw || profileId !== state.currentProfile || isProfileDataTransitionActive() || state.importedData !== live) return;
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      const persisted = parsed as ProfileData;
      ensureImportedArray(persisted, 'notes');
      ensureImportedArray(persisted, 'supplements');
      cryptoProfileDeps.migrateProfileData?.(persisted);
      const baseline = profileDataBaseline(live);
      if (!baseline) return; // Unknown snapshot: do not discard local edits.
      const result = rebaseLiveProfileData(baseline, live, persisted);
      state.importedData = adoptProfileData(live, result.data);
      rememberProfileData(state.importedData, result.baseline);
      cryptoProfileDeps.invalidateData?.();
      if (typeof CustomEvent === 'function') globalThis.dispatchEvent?.(new CustomEvent('labcharts-sync-applied', { detail: { profileId, source: 'broadcast' } }));
      buildCryptoSidebar();
      navigateCryptoView(state.currentView || 'dashboard');
    }).catch(() => { /* retain current data if the remote snapshot cannot be read */ });
  };
}

export function broadcastDataChanged(profileId: string) {
  if (_bc) {
    _bc.postMessage({ type: 'data-changed', profileId });
  }
}
