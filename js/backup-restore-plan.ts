import { LENS_CONFIG_STORAGE_KEY } from './lens-config-store.js';
import { VOICE_BACKUP_KEYS } from './voice-settings-schema.js';
import { profileStorageKey } from './profile-storage-key.js';
import { canonicalRoutstrUrl } from './url-safety.js';

type BackupRestoreView = Record<string, unknown>;
export const isEncryptedValue = (v: unknown) => typeof v === 'string' && v.startsWith('v1:');

export const GLOBAL_SETTINGS_KEYS = [
  'labcharts-api-key', 'labcharts-lens-key', LENS_CONFIG_STORAGE_KEY,
  'labcharts-venice-key', 'labcharts-openrouter-key', 'labcharts-routstr-key', 'labcharts-routstr-sessions', 'labcharts-ppq-key',
  'labcharts-custom-key', 'labcharts-custom-url', 'labcharts-custom-model', 'labcharts-custom-models',
  'labcharts-ai-provider',
  'labcharts-ppq-credit-id',
  'labcharts-venice-model', 'labcharts-venice-e2ee', 'labcharts-openrouter-model', 'labcharts-routstr-model', 'labcharts-ppq-model', 'labcharts-ppq-private-mode',
  'labcharts-ollama', 'labcharts-ollama-model',
  'labcharts-ollama-pii-url', 'labcharts-ollama-pii-key', 'labcharts-ollama-pii-model',
  'labcharts-nutrition-ai-route',
  ...VOICE_BACKUP_KEYS,
  'labcharts-routstr-node',
  'labcharts-time-format', 'labcharts-theme', 'labcharts-accent-override', 'labcharts-sunset-mode', 'labcharts-crt-effects', 'labcharts-debug',
  'labcharts-pii-review', 'labcharts-ollama-pii-enabled', 'labcharts-chat-sources', 'labcharts-chat-websearch', 'labcharts-ai-paused',
  'labcharts-active-profile'
];

export const PER_PROFILE_PREF_SUFFIXES = [
  'units', 'showAltUnits', 'rangeMode', 'suppOverlay', 'noteOverlay', 'phaseOverlay',
  'correlation-workspace', 'chatPersonality', 'chatPersonalityCustom', 'chatPersonalityDeleted', 'chatRailOpen'
];

const DESTINATION_SETTINGS = [
  ['labcharts-custom-url', 'labcharts-custom-key'], ['labcharts-ollama-pii-url', 'labcharts-ollama-pii-key'],
  ['labcharts-voice-local-server-url', 'labcharts-voice-local-server-key'], [LENS_CONFIG_STORAGE_KEY, 'labcharts-lens-key'],
] as const;

function portableSettings(backup: BackupRestoreView, isCredentialKey: (key: string) => boolean): Record<string, string | null> {
  const source = backup.settings || {};
  if (typeof source !== 'object' || Array.isArray(source)) throw new Error('Invalid backup settings.');
  const values: Record<string, string | null> = {};
  for (const [key, value] of Object.entries(source)) {
    if (!GLOBAL_SETTINGS_KEYS.includes(key)) continue;
    if (typeof value !== 'string') throw new Error('Invalid backup setting value.');
    // Legacy cleartext credentials cannot establish ownership of a destination.
    if (isCredentialKey(key) && (!backup.encrypted || !value.startsWith('v1:'))) continue;
    if (key === 'labcharts-routstr-node') {
      const canonical = canonicalRoutstrUrl(value);
      if (!canonical) continue;
      values[key] = canonical;
      continue;
    }
    values[key] = value;
  }
  for (const [url, credential] of DESTINATION_SETTINGS) {
    const previous = localStorage.getItem(url);
    const next = values[url];
    if (url === 'labcharts-custom-url' && next && values[credential]
      && (next === previous || !localStorage.getItem(credential))) {
      // Only the decrypted credential can attest its intended endpoint. This
      // local guard cannot be supplied or removed by a file's settings object.
      values['labcharts-custom-key-requires-binding'] = 'true';
      continue;
    }
    if (!next || next !== previous) {
      delete values[credential];
      // A destination from a file cannot inherit this device's existing key.
      if (localStorage.getItem(credential) || typeof (source as Record<string, unknown>)[credential] === 'string') delete values[url];
    }
  }
  // Routstr sessions are node-bound in labcharts-routstr-sessions; keep canonical node selection
  // on fresh/migrated restores while never letting a backup redirect a local legacy routstr-key.
  const prevRoutstrNode = localStorage.getItem('labcharts-routstr-node');
  const nextRoutstrNode = values['labcharts-routstr-node'];
  if (!nextRoutstrNode || nextRoutstrNode !== prevRoutstrNode) {
    delete values['labcharts-routstr-key'];
    const hasLocalLegacyKey = Boolean(localStorage.getItem('labcharts-routstr-key'));
    const hasLocalSessions = Boolean(localStorage.getItem('labcharts-routstr-sessions'));
    if (hasLocalLegacyKey && !hasLocalSessions) {
      delete values['labcharts-routstr-node'];
    } else if (hasLocalLegacyKey && nextRoutstrNode) {
      // Clear any retired legacy slot so a malformed sessions payload cannot fall back to it.
      values['labcharts-routstr-key'] = null;
    }
  }
  return values;
}

export const BACKUP_WEARABLE_SOURCES = ['oura', 'fitbit', 'withings', 'ultrahuman', 'polar', 'apple_health', 'manual'];

const plainRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const validProfileId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value) && !['__proto__', 'prototype', 'constructor'].includes(value);

function validEncryptionManifest(value: unknown) {
  if (typeof value !== 'string') return false;
  const parts = value.split(':');
  const sizes = parts[0] === 'v2' ? [16, 12, 48] : [16];
  if (parts[0] === 'v2') parts.shift();
  if (parts.length !== sizes.length) return false;
  try { return parts.every((part, index) => atob(part).length === sizes[index]); }
  catch { return false; }
}

const SENSITIVE_PROFILE_KEY_SUFFIXES = new Set([
  'imported', 'chat', 'chat-threads', 'correlation-workspace', 'chatPersonalityCustom', 'chatPersonalityDeleted',
]);

function isSensitiveProfileSuffix(suffix: string) {
  return SENSITIVE_PROFILE_KEY_SUFFIXES.has(suffix) || suffix.startsWith('chat-t_');
}

function isEncryptedObjectEnvelope(value: unknown) {
  if (!plainRecord(value)) return false;
  return value._enc === 'v1' && value.iv instanceof Uint8Array && value.ct instanceof Uint8Array;
}

export function stripAgentAccessSecretsFromImportedJson(raw: string): string {
  if (!raw || isEncryptedValue(raw)) return raw;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!plainRecord(parsed) || !plainRecord(parsed.agentAccess)) return raw;
    const access = parsed.agentAccess;
    if (!access.token && !access.contextKey && access.enabled !== true) return raw;
    const sanitized = {
      ...parsed,
      agentAccess: {
        ...access,
        enabled: false,
        token: null,
        contextKey: null,
      },
    };
    return JSON.stringify(sanitized);
  } catch {
    return raw;
  }
}

export function prepareBackupRestore(backup: BackupRestoreView, isCredentialKey: (key: string) => boolean) {
  if (backup.encrypted != null && typeof backup.encrypted !== 'boolean') throw new Error('Invalid backup encryption flag.');
  if (typeof backup.profileList !== 'string' || !Array.isArray(backup.profiles)) throw new Error('Invalid backup profile index.');
  const ids = new Set<string>();
  const values: Record<string, string | null> = portableSettings(backup, isCredentialKey);
  for (const profile of backup.profiles) {
    if (!plainRecord(profile) || !validProfileId(profile.profileId) || ids.has(profile.profileId) || !plainRecord(profile.keys)) throw new Error('Invalid backup profile.');
    ids.add(profile.profileId);
    const saved = profile.keys;
    const known = ['imported','chat','chat-threads',...PER_PROFILE_PREF_SUFFIXES];
    const messagePrefix = profileStorageKey(profile.profileId, 'chat-t_');
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(messagePrefix) && !Object.hasOwn(saved, key.slice(profileStorageKey(profile.profileId, '').length))) values[key] = null;
    }
    for (const suffix of known) if (!Object.hasOwn(saved, suffix)) values[profileStorageKey(profile.profileId, suffix)] = null;
    for (const [suffix, value] of Object.entries(profile.keys)) {
      if (!known.includes(suffix) && !/^chat-t_[A-Za-z0-9_-]{1,160}$/.test(suffix)) throw new Error('Unexpected profile storage field.');
      if (typeof value !== 'string') throw new Error('Invalid profile storage value.');
      if (backup.encrypted === true && isSensitiveProfileSuffix(suffix) && !isEncryptedValue(value)) {
        throw new Error('Encrypted backup contains unencrypted profile data.');
      }
      const nextValue = !backup.encrypted && suffix === 'imported'
        ? stripAgentAccessSecretsFromImportedJson(value)
        : value;
      values[profileStorageKey(profile.profileId, suffix)] = nextValue;
    }
  }
  if (backup.encrypted === true) {
    if (!validEncryptionManifest(backup.encryptionSalt) || !isEncryptedValue(backup.profileList)) throw new Error('Incomplete encrypted backup.');
  } else {
    const list: unknown = JSON.parse(backup.profileList);
    if (!Array.isArray(list) || list.length !== ids.size
      || list.some(profile => !plainRecord(profile) || !validProfileId(profile.id) || !ids.has(profile.id))
      || new Set(list.map(profile => profile.id)).size !== ids.size) throw new Error('Invalid backup profile list.');
  }
  for (const field of ['wearableIDB', 'cycleIDB', 'cycleImportMeta']) {
    const table = backup[field];
    if (table == null) continue;
    if (!plainRecord(table)) throw new Error('Invalid backup side store.');
    for (const [id, sources] of Object.entries(table)) {
      if (!ids.has(id)) throw new Error('Backup side store references an unknown profile.');
      if (field === 'cycleImportMeta') {
        if (!Array.isArray(sources) || sources.some(row => !plainRecord(row) || typeof row.importId !== 'string' || !row.importId || typeof row.source !== 'string' || !row.source || (backup.encrypted === true && !isEncryptedObjectEnvelope(row._payload)))) throw new Error('Invalid cycle import record.');
        continue;
      }
      if (!plainRecord(sources)) throw new Error('Invalid backup source.');
      for (const [source, rows] of Object.entries(sources)) {
        if (!source || field === 'wearableIDB' && !BACKUP_WEARABLE_SOURCES.includes(source) || !Array.isArray(rows)
          || rows.some(row => !plainRecord(row) || row.source !== source || typeof row.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.date) || (backup.encrypted === true && !isEncryptedObjectEnvelope(row._payload)))) throw new Error('Invalid daily backup record.');
      }
    }
  }
  return { values, profileIds: [...ids] };
}

const ORPHAN_LOCAL_KEY_RE = /^labcharts-([A-Za-z0-9_-]{1,128})-(?:imported(?:-corrupt)?|agent-draft-claims|persona-transaction(?:-pending)?|chat|chat-threads|suppImpact|autoImportFeedV1|focusCard|contextHealth|units|showAltUnits|rangeMode|suppOverlay|noteOverlay|phaseOverlay|correlation-workspace|chatPersonality|chatPersonalityCustom|chatPersonalityDeleted|chatRailOpen)$/;
const ORPHAN_BLOB_KEY_RE = /^labcharts-([A-Za-z0-9_-]{1,128})-(?:imported(?:-corrupt)?|agent-draft-claims|persona-transaction)$/;
const ORPHAN_DB_NAME_RE = /^(?:labcharts-(?:wearables|cycle)|getbased-nutrition)-([A-Za-z0-9_-]{1,128})$/;
const ORPHAN_ALT_PREFIXES = [
  'labcharts-onboard-provider-pending-', 'labcharts-onboard-provider-skipped-', 'labcharts-onboard-extras-done-',
  'labcharts-onboard-context-cards-skipped-', 'labcharts-onboard-context-cards-done-',
  'labcharts-chat-nudge-dismissed-', 'labcharts-wearable-stub-dismissed-',
];
export const PENDING_ORPHAN_CLEANUP_KEY = 'labcharts-pending-orphan-cleanup';

function readRawPendingOrphanCleanupIds(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(PENDING_ORPHAN_CLEANUP_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter(validProfileId) : [];
  } catch {
    return [];
  }
}

export function readPendingOrphanCleanupIds(resolvedProfileListRaw?: string | null): string[] {
  const pending = readRawPendingOrphanCleanupIds();
  if (!pending.length) return [];
  const storedRaw = localStorage.getItem('labcharts-profiles');
  const active = new Set<string>();
  if (storedRaw !== null) {
    const readableRaw = resolvedProfileListRaw !== undefined ? resolvedProfileListRaw : storedRaw;
    // Fail closed whenever labcharts-profiles is encrypted or unreadable so startup
    // orphan cleanup can never delete an active profile.
    if (!readableRaw || isEncryptedValue(readableRaw)) return [];
    try {
      const list: unknown = JSON.parse(readableRaw);
      if (!Array.isArray(list)) return [];
      for (const p of list) if (validProfileId((p as { id?: unknown } | null)?.id)) active.add((p as { id: string }).id);
    } catch {
      return [];
    }
  }
  return pending.filter(id => !active.has(id));
}

export function collectOrphanedProfileIds(
  restoredIds: readonly string[],
  existingProfileListRaw: string | null,
  blobKeys: readonly string[],
  dbNames: readonly string[],
): string[] {
  const restored = new Set(restoredIds);
  const found = new Set<string>();
  const add = (id: unknown) => { if (validProfileId(id) && !restored.has(id)) found.add(id); };
  for (const id of readRawPendingOrphanCleanupIds()) add(id);
  if (existingProfileListRaw && !isEncryptedValue(existingProfileListRaw)) {
    try {
      const parsed: unknown = JSON.parse(existingProfileListRaw);
      if (Array.isArray(parsed)) for (const p of parsed) if (plainRecord(p)) add(p.id);
    } catch {}
  }
  for (let i = 0; i < localStorage.length; i++) {
    const m = localStorage.key(i)?.match(ORPHAN_LOCAL_KEY_RE);
    if (m) add(m[1]);
  }
  for (const key of blobKeys) { const m = key.match(ORPHAN_BLOB_KEY_RE); if (m) add(m[1]); }
  for (const name of dbNames) { const m = name.match(ORPHAN_DB_NAME_RE); if (m) add(m[1]); }
  return [...found];
}

const ORPHAN_PROFILE_EXACT_SUFFIXES = new Set([
  'imported', 'imported-corrupt', 'agent-draft-claims',
  'persona-transaction', 'persona-transaction-pending',
  'chat', 'chat-threads', 'chat-deleted-threads',
  'suppImpact', 'autoImportFeedV1', 'contextHealth', 'focusCard',
  'dashboardBiometricMetricsV1', 'dashboardQuickMarkerPinsV1',
  'lastViewV1', 'emptyTour', 'onboarded', 'ai-reminder-dismissed',
  'agent-wearable-series', 'ai-include-body-regions', 'usage',
  'sync-ts', 'sync-dirty', 'sync-cutover-v2',
  'delta-telemetry', 'delta-scalarVersions',
  ...PER_PROFILE_PREF_SUFFIXES,
]);

const ORPHAN_PROFILE_DYNAMIC_SUFFIX_RES = [
  /^chat-t_[A-Za-z0-9_-]{1,160}$/,
  /^chatDraft_[A-Za-z0-9_-]{1,160}$/,
  /^ai-ctx-[A-Za-z0-9_-]{1,128}$/,
  /^app-control-[A-Za-z0-9_.:-]{1,160}$/,
  /^dashboardWidgetsV\d+$/,
  /^lensPageOrder-[A-Za-z0-9_-]{1,64}-v\d+$/,
  /^recommendations-[A-Za-z0-9_-]{1,64}-v\d+$/,
  /^delta-[A-Za-z0-9_.-]{1,128}$/,
];

function isOrphanProfileLocalKey(profileId: string, key: string): boolean {
  const prefix = `labcharts-${profileId}-`;
  if (!key.startsWith(prefix)) return false;
  const suffix = key.slice(prefix.length);
  if (ORPHAN_PROFILE_EXACT_SUFFIXES.has(suffix)) return true;
  return ORPHAN_PROFILE_DYNAMIC_SUFFIX_RES.some(re => re.test(suffix));
}

export function clearOrphanedProfileLocalKeys(profileId: string) {
  const alt = new Set(ORPHAN_ALT_PREFIXES.map(p => `${p}${profileId}`));
  const toRemove: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key && (isOrphanProfileLocalKey(profileId, key) || alt.has(key))) toRemove.push(key);
  }
  for (const key of toRemove) localStorage.removeItem(key);
  if (typeof sessionStorage !== 'undefined') {
    const sessionRemove: string[] = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i);
      if (key && key.startsWith('chat-onboard-') && key.endsWith(`-${profileId}`)) sessionRemove.push(key);
    }
    for (const key of sessionRemove) sessionStorage.removeItem(key);
  }
}

export async function clearNutritionCachesAfterRestore(profileIds: readonly string[]) {
  if (typeof indexedDB === 'undefined') return;
  const names = new Set<string>(profileIds.map(id => `getbased-nutrition-${String(id || 'default').replace(/[^a-zA-Z0-9_-]/g, '_') || 'default'}`));
  try {
    if (typeof indexedDB.databases === 'function') {
      for (const db of await indexedDB.databases()) {
        if (db?.name?.startsWith('getbased-nutrition-')) names.add(db.name);
      }
    }
  } catch {}
  await Promise.allSettled([...names].map(name => new Promise<void>(resolve => {
    try {
      const req = indexedDB.deleteDatabase(name);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    } catch { resolve(); }
  })));
}

export async function listExistingDatabaseNames(): Promise<string[]> {
  if (typeof indexedDB === 'undefined' || typeof indexedDB.databases !== 'function') return [];
  try {
    return (await indexedDB.databases()).map(d => d?.name).filter((n): n is string => typeof n === 'string');
  } catch {
    return [];
  }
}

export function formatRemovedProfilesWarning(backup: BackupRestoreView, existingProfileListRaw: string | null): string {
  if (!existingProfileListRaw || isEncryptedValue(existingProfileListRaw)) return '';
  let existing: unknown;
  try { existing = JSON.parse(existingProfileListRaw); } catch { return ''; }
  if (!Array.isArray(existing)) return '';
  const restoredIds = new Set<string>();
  if (Array.isArray(backup.profiles)) {
    for (const p of backup.profiles) if (plainRecord(p) && validProfileId(p.profileId)) restoredIds.add(p.profileId);
  }
  if (typeof backup.profileList === 'string' && !isEncryptedValue(backup.profileList)) {
    try {
      const parsed: unknown = JSON.parse(backup.profileList);
      if (Array.isArray(parsed)) for (const p of parsed) if (plainRecord(p) && validProfileId(p.id)) restoredIds.add(p.id);
    } catch {}
  }
  const removed = existing
    .filter((p): p is Record<string, unknown> => plainRecord(p) && validProfileId(p.id) && !restoredIds.has(p.id))
    .map(p => (typeof p.name === 'string' && p.name.trim()) ? p.name.trim() : String(p.id));
  if (!removed.length) return '';
  return ` Profiles not in this backup will be permanently deleted: ${removed.join(', ')}.`;
}

export async function cleanupOrphanedProfileStorage(
  profileIds: readonly string[],
  deps: { deleteBlob: (key: string) => Promise<unknown>; deleteWearablesDB: (id: string) => Promise<unknown>; deleteCycleDB: (id: string) => Promise<unknown> },
): Promise<{ failedProfileIds: string[] }> {
  if (!profileIds.length) {
    localStorage.removeItem(PENDING_ORPHAN_CLEANUP_KEY);
    return { failedProfileIds: [] };
  }
  const failedProfileIds: string[] = [];
  await Promise.all(profileIds.map(async id => {
    clearOrphanedProfileLocalKeys(id);
    const ops = [
      ...['imported', 'imported-corrupt', 'agent-draft-claims', 'persona-transaction'].map(s => deps.deleteBlob(profileStorageKey(id, s))),
      ...(typeof indexedDB !== 'undefined' ? [deps.deleteWearablesDB(id), deps.deleteCycleDB(id)] : []),
    ];
    const settled = await Promise.allSettled(ops);
    if (settled.some(result => result.status === 'rejected')) failedProfileIds.push(id);
  }));
  if (failedProfileIds.length) localStorage.setItem(PENDING_ORPHAN_CLEANUP_KEY, JSON.stringify(failedProfileIds));
  else localStorage.removeItem(PENDING_ORPHAN_CLEANUP_KEY);
  return { failedProfileIds };
}
