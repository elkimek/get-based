import { openBackupDB, BACKUP_STORE, FOLDER_HANDLE_STORE } from './backup-storage.js';
export { openBackupDB } from './backup-storage.js';
export { exportAutoBackup } from './backup-snapshot-download.js';
import { configureRuntimeFunctions } from './runtime-callbacks.js';
// backup.js — Backup/restore, auto-backup (IndexedDB), folder backup (File System Access API)
import { getErrorMessage, getErrorName } from './caught-error.js';
import { showNotification, showConfirmDialog } from './utils.js';
import { isPublicDemoMode } from './public-demo-mode.js';
import { profileStorageKey } from './profile-storage-key.js';
import { getBlob, setBlob, deleteBlob, getBlobKeys, shouldUseBlob } from './blob-storage.js';
import { parseBackupSnapshot, serializeBackupSnapshot } from './backup-serialization.js';
import { LENS_CONFIG_STORAGE_KEY, replaceLensConfigRaw } from './lens-config-store.js';
import { collectRawChatBackup, collectRawPersonaBackup } from './backup-chat-storage.js';
import { personaJournalFence, recoverAllPersonaStorage } from './persona-storage-transaction.js';
import { prepareRestoredProfilesForSync } from './sync-backup-restore-state.js';
import { getDailyRangeRaw, replaceWearableBackupRows, deleteWearablesDB } from './wearables-store.js';
import { BACKUP_WEARABLE_SOURCES, GLOBAL_SETTINGS_KEYS, PER_PROFILE_PREF_SUFFIXES, prepareBackupRestore, isEncryptedValue, stripAgentAccessSecretsFromImportedJson, collectOrphanedProfileIds, clearNutritionCachesAfterRestore, listExistingDatabaseNames, cleanupOrphanedProfileStorage, readPendingOrphanCleanupIds, formatRemovedProfilesWarning } from './backup-restore-plan.js';
import { getFolderBackupSnapshot } from './settings-protection-view.js';
import { refreshFolderBackupPresentation } from './backup-folder-presentation.js';
export { parseBackupSnapshot, serializeBackupSnapshot } from './backup-serialization.js';

import type { StoredWearableRow } from './wearable-storage-types.js';
import type { RawChatBackup } from './backup-chat-storage.js';

export interface BackupRuntimeDeps {
  encryptedGetItem(key: string): Promise<string | null>;
  encryptedSetItem(key: string, value: string): Promise<void>;
  getEncryptionEnabled(): boolean;
  isCredentialKey(key: string): boolean;
  importClientBundle(serialized: string): Promise<unknown>;
}
interface PermissionOptions { mode?: 'read' | 'readwrite' }
interface BackupDirectory extends AsyncIterable<[string, unknown]> {
  name: string;
  queryPermission(options: PermissionOptions): Promise<PermissionState>;
  requestPermission(options: PermissionOptions): Promise<PermissionState>;
  getFileHandle(name: string, options: { create: boolean }): Promise<FileSystemFileHandle>;
  removeEntry(name: string): Promise<void>;
}
interface BackupWindow { showDirectoryPicker?: (options?: PermissionOptions) => Promise<BackupDirectory> }
interface ClosestActionTarget { closest?: (selector: string) => Element | null }
type BackupActionRoot = Node & { [BACKUP_ACTION_DELEGATE_KEY]?: unknown };
interface ProfileListEntry { id: string; name?: unknown }
interface BackupProfile extends RawChatBackup { name?: unknown }
type WearableBackup = Record<string, Record<string, StoredWearableRow[]>>;
type BackupRestoreView = Record<string, unknown>;
export interface BackupSnapshot extends BackupRestoreView {
  format: 'labcharts-backup'; version: 1; createdAt: string; encrypted: boolean;
  encryptionSalt: string | null; settings: Record<string, string>; profileList: string;
  profiles: BackupProfile[]; wearableIDB: WearableBackup | null;
  cycleIDB: Awaited<ReturnType<typeof import('./backup-cycle.js').collectCycleBackup>>['observations'] | null;
  cycleImportMeta: Awaited<ReturnType<typeof import('./backup-cycle.js').collectCycleBackup>>['importMeta'] | null;
}
export interface AutoBackupRecord { id?: IDBValidKey; createdAt: string; encrypted: boolean; snapshot: BackupSnapshot }

let backupCycleModuleLoad: Promise<typeof import('./backup-cycle.js')> | null = null;

function loadBackupCycleModule() {
  if (!backupCycleModuleLoad) {
    backupCycleModuleLoad = import('./backup-cycle.js').catch(err => {
      backupCycleModuleLoad = null;
      throw err;
    });
  }
  return backupCycleModuleLoad;
}

// Crypto imports this module for backup UI helpers, so inject the two crypto
// operations backup needs instead of coupling the modules through globals.
const appWindow = (typeof window !== 'undefined' ? window : {}) as BackupWindow;

// `var` is intentional: the profile → crypto cycle can configure backup
// while this module is still initializing, before lexical bindings are ready.
var backupRuntimeDeps: BackupRuntimeDeps | undefined;

function getBackupRuntimeDeps() {
  if (!backupRuntimeDeps) {
    backupRuntimeDeps = { encryptedGetItem: async () => null, getEncryptionEnabled: () => false, isCredentialKey: () => false,
      importClientBundle: async () => { throw new Error('Client import is not configured. Reload the app and try again.'); },
      encryptedSetItem: async () => { throw new Error('Credential storage is not configured.'); } };
  }
  return backupRuntimeDeps;
}

export function configureBackupRuntimeDeps(deps: Partial<BackupRuntimeDeps> = {}) {
  const runtimeDeps = getBackupRuntimeDeps();
  return configureRuntimeFunctions(runtimeDeps, deps, ["encryptedGetItem","encryptedSetItem","getEncryptionEnabled","isCredentialKey","importClientBundle"]);
}
const getEncryptionEnabled = () => Boolean(getBackupRuntimeDeps().getEncryptionEnabled());
const backupActionDelegateRoots = new WeakSet();
const BACKUP_ACTION_DELEGATE_KEY = Symbol.for('getbased.backupActionDelegatesInstalled');
const BACKUP_ACTION_ATTR = 'data-backup-action';
const BACKUP_ACTION_SELECTOR = `[${BACKUP_ACTION_ATTR}]`;

function closestBackupAction(target: ClosestActionTarget | null) {
  return (target && typeof target.closest === 'function'
      ? target.closest(BACKUP_ACTION_SELECTOR)
      : null) as HTMLElement | null;
}

function handleBackupActionClick(event: Event) {
  const actionEl = closestBackupAction(event.target as ClosestActionTarget | null);
  if (!actionEl || !(event.currentTarget as Node | null)?.contains?.(actionEl)) return;
  const action = actionEl.getAttribute(BACKUP_ACTION_ATTR);
  if (action === 'pick-folder') pickFolderForBackup();
  else if (action === 'reauthorize-folder') reauthorizeFolderBackup();
  else if (action === 'remove-folder') removeFolderBackup();
  else return;
  event.preventDefault();
  event.stopPropagation();
}

export function installBackupActionDelegates(root: BackupActionRoot | null = typeof document !== 'undefined' ? document : null) {
  if (!root || backupActionDelegateRoots.has(root) || root[BACKUP_ACTION_DELEGATE_KEY]) return;
  backupActionDelegateRoots.add(root);
  Object.defineProperty(root, BACKUP_ACTION_DELEGATE_KEY, { value: true, configurable: true });
  root.addEventListener('click', handleBackupActionClick);
}

if (typeof document !== 'undefined') installBackupActionDelegates();

// Read the RAW stored value (encrypted-if-encryption-on, plaintext-if-off)
// for any key. Big-blob `-imported` keys live in IndexedDB now; everything
// else stays in localStorage. Backup needs the raw form so the encrypted
// envelope (if any) round-trips unchanged through restore.
async function readRawStoredItem(key: string) {
  if (shouldUseBlob(key)) {
    const blob = await getBlob(key);
    if (blob != null) return blob;
    // Migration safety: pre-IDB installs have the value in localStorage.
    return localStorage.getItem(key);
  }
  return localStorage.getItem(key);
}

async function writeRawStoredItem(key: string, value: unknown) {
  if (key === LENS_CONFIG_STORAGE_KEY) await replaceLensConfigRaw(String(value));
  else if (shouldUseBlob(key)) {
    await setBlob(key, value);
    // Best-effort cleanup of any pre-IDB localStorage residue for this key.
    try { localStorage.removeItem(key); } catch {}
  } else {
    localStorage.setItem(key, value as string);
  }
}

// ═══════════════════════════════════════════════
// BACKUP / RESTORE
// ═══════════════════════════════════════════════
function collectLocalProfileKeys(p: Pick<ProfileListEntry, 'id'>) {
  if (localStorage.getItem(personaJournalFence(p.id)) !== null) throw new Error('Finish persona storage recovery before creating a backup.');
  const keys: Record<string, string> = {};
  const imported = localStorage.getItem(profileStorageKey(p.id, 'imported'));
  if (imported) keys.imported = getEncryptionEnabled() ? imported : stripAgentAccessSecretsFromImportedJson(imported);
  const chat = localStorage.getItem(`labcharts-${p.id}-chat`);
  if (chat) keys.chat = chat;
  const threadIndex = localStorage.getItem(`labcharts-${p.id}-chat-threads`);
  if (threadIndex) {
    keys['chat-threads'] = threadIndex;
    try {
      const threads = JSON.parse(threadIndex) as Array<{ id: unknown }>;
      for (const t of threads) {
        const tk = `labcharts-${p.id}-chat-t_${t.id}`;
        const tv = localStorage.getItem(tk);
        if (tv !== null) keys[`chat-t_${t.id}`] = tv;
      }
    } catch {}
  }
  for (const suffix of PER_PROFILE_PREF_SUFFIXES) {
    const v = localStorage.getItem(`labcharts-${p.id}-${suffix}`);
    if (v !== null) keys[suffix] = v;
  }
  return keys;
}

function restoreBackupEncryptionSettings(backup: BackupRestoreView) {
  if (backup.encrypted && backup.encryptionSalt) {
    localStorage.setItem('labcharts-encryption-enabled', 'true');
    localStorage.setItem('labcharts-encryption-salt', (backup.encryptionSalt as string));
  } else {
    localStorage.removeItem('labcharts-encryption-enabled');
    localStorage.removeItem('labcharts-encryption-salt');
  }
}

// Wearable L1 IndexedDB lives outside localStorage (per-profile DB
// `labcharts-wearables-${profileId}`) — read raw daily rows for every
// connected source so backups can round-trip the full 90 days of HRV/sleep/
// RHR + manual entries. Returns { profileId: { source: rows[] } }.
async function collectWearableIDB(profileIds: Iterable<string>) {
  const out: WearableBackup = {};
  for (const pid of profileIds) {
    // Read raw rows so encrypted envelopes stay encrypted; WHOOP and Google Health raw rows use an always-on device key and are omitted.
    const perProfile: Record<string, StoredWearableRow[]> = {};
    for (const src of BACKUP_WEARABLE_SOURCES) {
      const srcRows = await getDailyRangeRaw(pid, src, '', '\uffff');
      if (Array.isArray(srcRows) && srcRows.length > 0) perProfile[src] = srcRows;
    }
    if (Object.keys(perProfile).length > 0) out[pid] = perProfile;
  }
  return out;
}

type SideStoreSnapshot = Pick<BackupSnapshot, 'wearableIDB' | 'cycleIDB' | 'cycleImportMeta'>;

async function restoreBackupSideStores(backup: SideStoreSnapshot, profileIds: string[]) {
  const { replaceCycleBackup } = await loadBackupCycleModule();
  const operations = profileIds.flatMap(id => {
    const writes: Promise<void>[] = [];
    if (backup.wearableIDB) writes.push(replaceWearableBackupRows(id, BACKUP_WEARABLE_SOURCES, Object.values(backup.wearableIDB[id] || {}).flat()));
    if (backup.cycleIDB || backup.cycleImportMeta) writes.push(replaceCycleBackup(id, backup.cycleIDB ? backup.cycleIDB[id] || {} : null, backup.cycleImportMeta ? backup.cycleImportMeta[id] || [] : null));
    return writes;
  });
  const failed = (await Promise.allSettled(operations)).find(result => result.status === 'rejected');
  if (failed?.status === 'rejected') throw new Error('Backup restore incomplete.', { cause: failed.reason });
}

const RESTORE_FENCE = 'labcharts-backup-restore-pending';
const RESTORE_JOURNAL = 'labcharts-backup-restore-journal-v1';
interface RestoreRollback extends SideStoreSnapshot { profileIds: string[]; values: Record<string, string | null> }
async function writeRollbackValue(key: string, value: string | null) {
  if (value !== null) return writeRawStoredItem(key, value);
  if (key === LENS_CONFIG_STORAGE_KEY) await replaceLensConfigRaw(null);
  else {
    if (shouldUseBlob(key)) await deleteBlob(key, { throwOnError: true });
    localStorage.removeItem(key);
  }
}

async function rollbackPendingRestore() {
  if (localStorage.getItem(RESTORE_FENCE) === null) return;
  const protectedJournal = await getBlob<string>(RESTORE_JOURNAL);
  const { decryptDeviceCredential } = await import('./wearables-credential-vault.js');
  const raw = protectedJournal && await decryptDeviceCredential(RESTORE_JOURNAL, protectedJournal);
  if (!raw) throw new Error('Backup recovery could not open its journal. Reopen getbased to retry.');
  const before = parseBackupSnapshot(raw) as RestoreRollback;
  await restoreBackupSideStores(before, before.profileIds);
  for (const [key, value] of Object.entries(before.values)) await writeRollbackValue(key, value);
  localStorage.removeItem(RESTORE_FENCE);
  await deleteBlob(RESTORE_JOURNAL);
}

let restoreOperation: Promise<unknown> = Promise.resolve();
function withRestoreLock<T>(run: () => Promise<T>) {
  const task = restoreOperation.then(() => typeof navigator !== 'undefined' && navigator.locks?.request
    ? navigator.locks.request(RESTORE_FENCE, run) : run());
  restoreOperation = task.catch(() => {});
  return task;
}
const readDecryptedProfileListRaw = () => { const raw = localStorage.getItem('labcharts-profiles'); return isEncryptedValue(raw) ? getBackupRuntimeDeps().encryptedGetItem('labcharts-profiles').catch(() => null) : Promise.resolve(raw); };
export function recoverPendingBackupRestore() {
  return withRestoreLock(async () => {
    await rollbackPendingRestore();
    const pending = readPendingOrphanCleanupIds(await readDecryptedProfileListRaw());
    if (pending.length) await cleanupOrphanedProfileStorage(pending, { deleteBlob, deleteWearablesDB, deleteCycleDB: async id => (await loadBackupCycleModule()).deleteCycleDB(id) });
  });
}

async function applyFullBackup(backup: BackupRestoreView) {
  return withRestoreLock(async () => {
    await rollbackPendingRestore();
    const { values, profileIds } = prepareBackupRestore(backup, getBackupRuntimeDeps().isCredentialKey);
    const orphanedProfileIds = collectOrphanedProfileIds(profileIds, await readDecryptedProfileListRaw(), await getBlobKeys().catch(() => [] as string[]), await listExistingDatabaseNames());
    const before: RestoreRollback = { profileIds, values: {}, wearableIDB: null, cycleIDB: null, cycleImportMeta: null };
    for (const key of [...Object.keys(values), 'labcharts-profiles','labcharts-encryption-enabled','labcharts-encryption-salt']) before.values[key] = await readRawStoredItem(key);
    if (backup.wearableIDB) before.wearableIDB = await collectWearableIDB(profileIds);
    if (backup.cycleIDB || backup.cycleImportMeta) {
      const cycle = await (await loadBackupCycleModule()).collectCycleBackup(profileIds);
      if (backup.cycleIDB) before.cycleIDB = cycle.observations;
      if (backup.cycleImportMeta) before.cycleImportMeta = cycle.importMeta;
    }
    const { encryptDeviceCredential } = await import('./wearables-credential-vault.js');
    const journal = await encryptDeviceCredential(RESTORE_JOURNAL, serializeBackupSnapshot(before));
    await setBlob(RESTORE_JOURNAL, journal);
    localStorage.setItem(RESTORE_FENCE, 'rollback');
    try {
      await restoreBackupSideStores(backup as BackupSnapshot, profileIds);
      for (const [key, value] of Object.entries(values)) await writeRollbackValue(key, value);
      restoreBackupEncryptionSettings(backup);
      localStorage.setItem('labcharts-profiles', backup.profileList as string);
      prepareRestoredProfilesForSync(backup);
      localStorage.removeItem(RESTORE_FENCE);
      await clearNutritionCachesAfterRestore([...profileIds, ...orphanedProfileIds]);
      const { failedProfileIds } = await cleanupOrphanedProfileStorage(orphanedProfileIds, { deleteBlob, deleteWearablesDB, deleteCycleDB: async id => (await loadBackupCycleModule()).deleteCycleDB(id) });
      if (failedProfileIds.length) showNotification('Backup restored, but some removed profile databases were busy in another tab. Close other tabs and reload to finish cleanup.', 'warning', 8000);
    } catch (error) {
      try { await rollbackPendingRestore(); }
      catch { throw new Error('Backup recovery is pending. Reopen getbased to retry before editing.'); }
      throw error;
    }
    await deleteBlob(RESTORE_JOURNAL);
  });
}

export function buildBackupSnapshot(): BackupSnapshot | null {
  const profiles = localStorage.getItem('labcharts-profiles');
  if (!profiles) return null;
  if (getEncryptionEnabled() && !isEncryptedValue(profiles)) throw new Error('Finish encrypting the profile list before creating a backup.');

  let profileList: ProfileListEntry[];
  try {
    profileList = JSON.parse(isEncryptedValue(profiles) ? '[]' : profiles);
  } catch {
    profileList = [];
  }

  const backupProfiles: BackupProfile[] = [];
  if (profileList.length > 0) {
    for (const p of profileList) {
      const keys = collectLocalProfileKeys(p);
      backupProfiles.push({ profileId: p.id, ...(getEncryptionEnabled() ? {} : { name: p.name }), keys });
    }
  } else {
    const profileIds = new Set<string>();
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      const match = key && key.match(/^labcharts-(.+)-(?:imported|persona-transaction-pending)$/);
      if (match) profileIds.add(match[1]!);
    }
    for (const pid of profileIds) {
      const keys = collectLocalProfileKeys({ id: pid });
      backupProfiles.push({ profileId: pid, keys });
    }
  }

  const settings: Record<string, string> = {};
  for (const k of GLOBAL_SETTINGS_KEYS) {
    // Device-key envelopes are not portable; only passphrase-encrypted backups include credentials.
    if (!getEncryptionEnabled() && getBackupRuntimeDeps().isCredentialKey(k)) continue;
    const v = localStorage.getItem(k);
    if (v !== null) settings[k] = v;
  }

  return {
    format: 'labcharts-backup',
    version: 1,
    createdAt: new Date().toISOString(),
    encrypted: getEncryptionEnabled(),
    encryptionSalt: localStorage.getItem('labcharts-encryption-salt') || null,
    settings,
    profileList: profiles,
    profiles: backupProfiles,
    wearableIDB: null, // populated async by augmentBackupWithWearables
    cycleIDB: null,
    cycleImportMeta: null,
  };
}

// Build a snapshot AND populate the wearable L1 rows + the IDB-backed
// `-imported` blobs. Most callers (auto-backup, folder-backup, manual
// export) want the full payload; the legacy synchronous
// `buildBackupSnapshot` stays for tests that don't need IDB rows.
//
// `buildBackupSnapshot` reads only localStorage, so post-IDB-migration
// the `-imported` slot in each profile.keys would be empty for users
// whose blob already moved. Patch that here by fetching from IDB when
// localStorage didn't have the value.
export async function buildFullBackupSnapshot() {
  await recoverAllPersonaStorage();
  const snap = buildBackupSnapshot();
  if (!snap) return null;

  // Always enumerate the decrypted profile index: localStorage may contain
  // only a legacy subset while other profiles have already migrated to IDB.
  if (snap.profileList && isEncryptedValue(snap.profileList)) {
    let profileList: ProfileListEntry[] | null = null;
    try {
      const decrypted = await getBackupRuntimeDeps().encryptedGetItem('labcharts-profiles');
      if (decrypted) profileList = JSON.parse(decrypted);
    } catch {}
    if (!Array.isArray(profileList)) {
      throw new Error('The encrypted profile list could not be read. Unlock your data before creating a backup.');
    }
    snap.profiles = [];
    for (const p of profileList) {
      const keys = collectLocalProfileKeys(p);
      snap.profiles.push({ profileId: p.id, keys });
    }
  }
  for (const p of snap.profiles || []) {
    if (p.keys) {
      const key = profileStorageKey(p.profileId, 'imported');
      // Hydrate WHOOP's sidecar before copying the deliberately stripped canonical value.
      try { await getBackupRuntimeDeps().encryptedGetItem(key); } catch {}
      const rawImported = await readRawStoredItem(key);
      if (rawImported != null) {
        p.keys.imported = getEncryptionEnabled() || typeof rawImported !== 'string'
          ? rawImported
          : stripAgentAccessSecretsFromImportedJson(rawImported);
      }
    }
    await collectRawChatBackup(p, { encryptedGetItem: getBackupRuntimeDeps().encryptedGetItem, readRawStoredItem });
    await collectRawPersonaBackup(p);
  }
  const profileIds = (snap.profiles || []).map(p => p.profileId);
  snap.wearableIDB = await collectWearableIDB(profileIds);
  const { collectCycleBackup } = await loadBackupCycleModule();
  const cycleBackup = await collectCycleBackup(profileIds);
  snap.cycleIDB = cycleBackup.observations;
  snap.cycleImportMeta = cycleBackup.importMeta;
  return snap;
}

export async function exportEncryptedBackup() {
  let backup;
  try {
    backup = await buildFullBackupSnapshot();
  } catch (err) {
    showNotification('Backup could not be created: ' + getErrorMessage(err), 'error');
    return;
  }
  if (!backup) {
    showNotification('No data to back up', 'error');
    return;
  }

  const blob = new Blob([serializeBackupSnapshot(backup)!], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `labcharts-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  localStorage.setItem('labcharts-last-manual-backup', new Date().toISOString());
  showNotification('Backup exported successfully', 'success');
}

const MAX_BACKUP_FILE_BYTES = 512 * 1024 * 1024;
export function importEncryptedBackup(file: Blob): Promise<void> {
  if (Number(file?.size || 0) > MAX_BACKUP_FILE_BYTES) {
    showNotification('This backup is too large to import safely in the browser.', 'error');
    return Promise.resolve();
  }
  return new Promise(resolve => {
    const reader = new FileReader();
    reader.onload = async (e) => {
      try {
        const result = e.target?.result;
        if (typeof result !== 'string') {
          showNotification('Invalid backup file format', 'error');
          return;
        }
        // Decoding restores byte arrays, not a validated backup schema. Keep the
        // legacy field reads and coercions explicit at this import boundary.
        const backup = parseBackupSnapshot(result) as BackupRestoreView;
        if (backup.type === 'database' && backup.version === 2 && Array.isArray(backup.profiles)) {
          if (await showConfirmDialog(
            `Import ${backup.profiles.length} exported client(s)? Matching clients will be merged and new clients added. App settings and API keys will stay unchanged.`,
            { confirmLabel: 'Import clients', ariaLabel: 'Import exported clients' }
          )) await getBackupRuntimeDeps().importClientBundle(result);
          return;
        }
        if (backup.format !== 'labcharts-backup' || !backup.profileList) {
          showNotification('Invalid backup file format', 'error');
          return;
        }

        const profileCount = backup.profiles ? (backup.profiles as { length: number }).length : 0;
        const encMsg = backup.encrypted ? ' This backup is encrypted \u2014 you\'ll need the same passphrase.' : '';
        const removedMsg = formatRemovedProfilesWarning(backup, await readDecryptedProfileListRaw());

        if (await showConfirmDialog(
          `Restore backup from ${new Date((backup.createdAt as string | number)).toLocaleDateString()}? This will overwrite ${profileCount} profile(s).${removedMsg}${encMsg}`
        )) {
          await applyFullBackup(backup);
          showNotification('Backup restored \u2014 reloading...', 'success');
          setTimeout(() => location.reload(), 1000);
        }
      } catch (err) {
        showNotification('Error reading backup: ' + getErrorMessage(err), 'error');
      } finally { resolve(); }
    };
    reader.onerror = () => {
      showNotification('Error reading backup file. Try selecting the file again.', 'error');
      resolve();
    };
    reader.readAsText(file);
  });
}

// ═══════════════════════════════════════════════
// AUTO-BACKUP (IndexedDB)
// ═══════════════════════════════════════════════
export const MAX_SNAPSHOTS = 5;
const AUTO_BACKUP_COOLDOWN = 300000; // 5 minutes
let _autoBackupTimer: ReturnType<typeof setTimeout> | null = null;

// Folder backup state
let _folderHandle: BackupDirectory | null = null;
let _folderPermissionLost = false;
let _folderWriteInProgress = false;
let _folderReauthListener: (() => void) | null = null;

function detachFolderReauthListeners() {
  if (!_folderReauthListener || typeof document === 'undefined') return;
  document.removeEventListener('click', _folderReauthListener);
  document.removeEventListener('keydown', _folderReauthListener);
  _folderReauthListener = null;
}

async function performAutoBackup() {
  if (isPublicDemoMode()) return;
  try {
    const snapshot = await buildFullBackupSnapshot();
    if (!snapshot) return;
    const db = await openBackupDB();
    const tx = db.transaction(BACKUP_STORE, 'readwrite');
    const store = tx.objectStore(BACKUP_STORE);
    store.add({ createdAt: snapshot.createdAt, encrypted: snapshot.encrypted, snapshot });
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });

    const tx2 = db.transaction(BACKUP_STORE, 'readwrite');
    const store2 = tx2.objectStore(BACKUP_STORE);
    const countReq = store2.count();
    countReq.onsuccess = () => {
      const total = countReq.result;
      if (total > MAX_SNAPSHOTS) {
        const cursorReq = store2.openCursor();
        let deleted = 0;
        const toDelete = total - MAX_SNAPSHOTS;
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (cursor && deleted < toDelete) {
            cursor.delete();
            deleted++;
            cursor.continue();
          }
        };
      }
    };
    await new Promise((resolve) => { tx2.oncomplete = resolve; tx2.onerror = resolve; });
    localStorage.setItem('labcharts-last-autobackup', snapshot.createdAt);
    showNotification('Auto-backup saved', 'info', 2000);
    writeFolderBackup();
  } catch { /* silent — auto-backup is best-effort */ }
}

export function scheduleAutoBackup() {
  if (isPublicDemoMode() || _autoBackupTimer) return;
  _autoBackupTimer = setTimeout(async () => { _autoBackupTimer = null; if (!isPublicDemoMode()) await performAutoBackup(); }, AUTO_BACKUP_COOLDOWN);
}

export async function getAutoBackupSnapshots(): Promise<AutoBackupRecord[]> {
  try {
    const db = await openBackupDB();
    const tx = db.transaction(BACKUP_STORE, 'readonly');
    const store = tx.objectStore(BACKUP_STORE);
    const req = store.getAll();
    return new Promise((resolve) => {
      req.onsuccess = () => resolve((req.result || []).reverse());
      req.onerror = () => resolve([]);
    });
  } catch { return []; }
}

export async function purgePlaintextAutoBackups(): Promise<number> {
  if (typeof indexedDB === 'undefined') return 0;
  const db = await openBackupDB();
  const tx = db.transaction(BACKUP_STORE, 'readwrite');
  let removed = 0;
  await new Promise<void>((resolve, reject) => {
    const req = tx.objectStore(BACKUP_STORE).openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return;
      const val = cursor.value as AutoBackupRecord | null;
      if (!val?.encrypted && !val?.snapshot?.encrypted) { cursor.delete(); removed++; }
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Plaintext auto-backup purge aborted.'));
  });
  return removed;
}

export async function restoreAutoBackup(id: IDBValidKey) {
  const db = await openBackupDB();
  const tx = db.transaction(BACKUP_STORE, 'readonly');
  const store = tx.objectStore(BACKUP_STORE);
  const req = store.get(id);
  const record = await new Promise<AutoBackupRecord | null | undefined>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  if (!record || !record.snapshot) {
    showNotification('Snapshot not found', 'error');
    return;
  }
  const backup = record.snapshot;

  const removedMsg = formatRemovedProfilesWarning(backup, await readDecryptedProfileListRaw());
  if (await showConfirmDialog(
    `Restore auto-backup from ${new Date((backup.createdAt as string | number)).toLocaleString()}? This will overwrite all current data.${removedMsg}`
  )) {
    await applyFullBackup(backup);
    showNotification('Backup restored \u2014 reloading...', 'success');
    setTimeout(() => location.reload(), 1000);
  }
}

// ═══════════════════════════════════════════════
// FOLDER BACKUP (File System Access API)
// ═══════════════════════════════════════════════
function isFolderBackupSupported() {
  return typeof appWindow.showDirectoryPicker === 'function';
}

async function saveFolderHandle(handle: BackupDirectory) {
  const db = await openBackupDB();
  const tx = db.transaction(FOLDER_HANDLE_STORE, 'readwrite');
  tx.objectStore(FOLDER_HANDLE_STORE).put(handle, 'handle');
  await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
}

async function loadFolderHandle(): Promise<BackupDirectory | null> {
  const db = await openBackupDB();
  const tx = db.transaction(FOLDER_HANDLE_STORE, 'readonly');
  const req = tx.objectStore(FOLDER_HANDLE_STORE).get('handle');
  return new Promise((resolve) => {
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => resolve(null);
  });
}

async function clearFolderHandle() {
  const db = await openBackupDB();
  const tx = db.transaction(FOLDER_HANDLE_STORE, 'readwrite');
  tx.objectStore(FOLDER_HANDLE_STORE).delete('handle');
  await new Promise((resolve) => { tx.oncomplete = resolve; tx.onerror = resolve; });
}

export async function initFolderBackup() {
  if (isPublicDemoMode() || !isFolderBackupSupported()) return;
  try {
    const handle = await loadFolderHandle();
    if (!handle) return;
    const perm = await handle.queryPermission({ mode: 'readwrite' });
    detachFolderReauthListeners();
    if (perm === 'granted') {
      _folderHandle = handle;
      _folderPermissionLost = false;
    } else {
      _folderHandle = handle;
      _folderPermissionLost = true;
      const reauth = async () => {
        detachFolderReauthListeners();
        if (_folderHandle !== handle) return;
        try {
          const p = await handle.requestPermission({ mode: 'readwrite' });
          if (_folderHandle === handle && p === 'granted') {
            _folderPermissionLost = false;
            refreshFolderBackupUI();
          }
        } catch { /* user denied or browser blocked */ }
      };
      _folderReauthListener = reauth;
      document.addEventListener('click', reauth);
      document.addEventListener('keydown', reauth);
    }
    refreshFolderBackupUI();
  } catch { /* silent — folder may have been deleted */ }
}

export async function pickFolderForBackup() {
  if (!isFolderBackupSupported()) return;
  const pickDirectory = appWindow.showDirectoryPicker!;
  try {
    const handle = await pickDirectory.call(appWindow, { mode: 'readwrite' });
    const testFile = await handle.getFileHandle('getbased-backup-latest.json', { create: true });
    const snapshot = await buildFullBackupSnapshot();
    if (snapshot) {
      const writable = await testFile.createWritable();
      await writable.write(serializeBackupSnapshot(snapshot)!);
      await writable.close();
    }
    await saveFolderHandle(handle);
    detachFolderReauthListeners();
    _folderHandle = handle;
    _folderPermissionLost = false;
    localStorage.setItem('labcharts-folder-backup-last', new Date().toISOString());
    showNotification(`Backup folder set: ${handle.name}`, 'success');
    refreshFolderBackupUI();
  } catch (err) {
    if (getErrorName(err) === 'AbortError') return;
    showNotification('Could not set backup folder: ' + getErrorMessage(err), 'error');
  }
}

export async function reauthorizeFolderBackup() {
  if (!_folderHandle) return;
  try {
    const perm = await _folderHandle.requestPermission({ mode: 'readwrite' });
    if (perm === 'granted') {
      detachFolderReauthListeners();
      _folderPermissionLost = false;
      showNotification('Folder access restored', 'success');
      refreshFolderBackupUI();
    } else {
      showNotification('Permission denied — try picking the folder again', 'error');
    }
  } catch (err) {
    showNotification('Could not restore access: ' + getErrorMessage(err), 'error');
  }
}

export async function removeFolderBackup() {
  if (await showConfirmDialog('Stop backing up to this folder?')) {
    detachFolderReauthListeners();
    _folderHandle = null;
    _folderPermissionLost = false;
    await clearFolderHandle();
    localStorage.removeItem('labcharts-folder-backup-last');
    showNotification('Folder backup removed', 'info');
    refreshFolderBackupUI();
  }
}

export function getFolderBackupState() {
  return {
    supported: isFolderBackupSupported(),
    folderName: _folderHandle ? _folderHandle.name : null,
    permissionLost: _folderPermissionLost,
    lastBackup: localStorage.getItem('labcharts-folder-backup-last') || null
  };
}

async function writeFolderBackup() {
  if (!_folderHandle || _folderPermissionLost || _folderWriteInProgress) return;
  _folderWriteInProgress = true;
  try {
    const perm = await _folderHandle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') {
      _folderPermissionLost = true;
      refreshFolderBackupUI();
      return;
    }
    const snapshot = await buildFullBackupSnapshot();
    if (!snapshot) return;
    const json = serializeBackupSnapshot(snapshot)!;
    const latestFile = await _folderHandle.getFileHandle('getbased-backup-latest.json', { create: true });
    const w1 = await latestFile.createWritable();
    await w1.write(json);
    await w1.close();
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    const tsName = `getbased-backup-${day}.json`;
    const tsFile = await _folderHandle.getFileHandle(tsName, { create: true });
    const w2 = await tsFile.createWritable();
    await w2.write(json);
    await w2.close();
    const MAX_FOLDER_SNAPSHOTS = 30;
    const backupFiles: string[] = [];
    for await (const [name] of _folderHandle) {
      if (name.startsWith('getbased-backup-') && name.endsWith('.json') && name !== 'getbased-backup-latest.json') {
        backupFiles.push(name);
      }
    }
    if (backupFiles.length > MAX_FOLDER_SNAPSHOTS) {
      backupFiles.sort();
      const toDelete = backupFiles.slice(0, backupFiles.length - MAX_FOLDER_SNAPSHOTS);
      for (const name of toDelete) {
        await _folderHandle.removeEntry(name).catch(() => {});
      }
    }
    localStorage.setItem('labcharts-folder-backup-last', new Date().toISOString());
  } catch (err) {
    if (getErrorName(err) === 'NotAllowedError') {
      _folderPermissionLost = true;
      refreshFolderBackupUI();
    } else if (getErrorName(err) === 'QuotaExceededError') {
      showNotification('Backup folder is full — free up disk space', 'error');
    } else {
      showNotification('Folder backup failed: ' + getErrorMessage(err), 'error');
    }
  } finally {
    _folderWriteInProgress = false;
  }
}

function refreshFolderBackupUI(): void { refreshFolderBackupPresentation(getFolderBackupSnapshot(getFolderBackupState())); }

export function renderFolderBackupSection(): string {
  if (!isFolderBackupSupported()) return '';
  queueMicrotask(() => {
    void import('./backup-folder-component.js').then(refreshFolderBackupUI).catch(error => {
      showNotification('Folder backup controls could not be loaded: ' + getErrorMessage(error), 'error');
    });
  });
  return '<div data-folder-backup-root></div>';
}
