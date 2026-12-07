import { createDefaultProfileData } from './profile-defaults.js';
export { createDefaultProfileData } from './profile-defaults.js';
import {tsStateStyles} from './ts-state-ui-inline-style-map.generated.js';
import { rememberProfileData, profileDataValuesEqual, queueProfileDataWrite } from './profile-data-writes.js';
import { configureProfileSelectionOwner } from './profile-selection-runtime.js';
import { renderChatMessagesRuntime } from './chat-runtime.js';
import { beginProfileChatTransition, completeProfileChatTransition, isProfileChatReady } from './profile-chat-state.js';
import { readProfileForLoad, setProfileDataTransitionActive } from './profile-load-safety.js';
import { state, resetCorrelationSelection } from './state.js';
import { restoreCorrelationWorkspace } from './correlation-workspace-store.js';
import { COUNTRY_LATITUDES, LATITUDE_BANDS } from './constants.js';
import { isDebugMode, showConfirmDialog, showNotification } from './utils.js';
import { encryptedSetItem, encryptedGetItem, getEncryptionEnabled, isUnlocked } from './crypto.js';
import { migrateProfileData } from './profile-data-migrations.js';
import { profileStorageKey } from './profile-storage-key.js';
import { clearProfileStorage } from './profile-storage-cleanup.js';
import { createUniqueId } from './unique-id.js';
import { getProxyApiUrl } from './proxy-runtime.js';
import { isOfficialGetbasedHost } from './url-safety.js';
import { normalizeUnitProfile } from './unit-profiles.js';
import { selectSyncedProfile, syncedProfileMetadataClock } from './sync-profile-fields.js';
import {
  configureProfileListStoreDeps,
  getProfiles as getStoredProfiles,
  initProfilesCache as initStoredProfilesCache,
  mutateProfiles,
  readCurrentProfiles,
  saveProfiles as saveStoredProfiles,
  withProfileListLock,
} from './profile-list-store.js';
import {
  clearLocalProfileDeleteIntent, isDemoProfileId, markLocalProfileDeleteIntent,
  queueEligibleProfileSync,
} from './profile-sync-policy.js';
import { isPublicDemoMode, isPublicDemoSeeding, notifyPublicDemoBlocked } from './public-demo-mode.js';
export { migrateProfileData, profileStorageKey };
import type { Biometrics } from '../types/profile-context-data.js';
import type { ProfileData } from '../types/app-state.js';
import type { StoredProfileRecord, ProfileListStoreDeps } from './profile-list-store.js';

interface ProfileDeps {
  deleteProfileFromRelay: (profileId: string) => unknown;
  fetchImpl: typeof fetch;
  isDebugMode: typeof isDebugMode;
  onProfileSaved: (profileId: string, importedData: unknown) => unknown;
  pushContextToGateway: () => unknown;
  showConfirmDialog: typeof showConfirmDialog;
  showNotification: typeof showNotification;
}
interface ProfileRuntimeDeps {
  dispatchProfileSwitched: null | ((profileId: string) => void);
  invalidateProfileContextCache: null | (() => Promise<void> | void);
  refreshProfileButton: null | (() => Promise<void> | void);
  reloadProfileRuntimeShell: null | ((profileId: string) => Promise<void> | void);
  refreshProfileWearables: null | ((profileId: string, biometrics: Biometrics | null | undefined) => Promise<void> | void);
}
interface ProfileLocation { country: string; zip: string }
export interface ProfileRecord extends StoredProfileRecord {
  name: string; sex: string | null; dob: string | null; location: ProfileLocation;
  tags: string[]; notes: string; status: string; avatar: string | null;
  height: number | string | null; heightUnit: string; createdAt: number; lastUpdated: number; pinned: boolean;
}
export interface ProfileMetaUpdates {
  name?: string; sex?: string | null; dob?: string | null; location?: ProfileLocation;
  tags?: string[]; notes?: string; status?: string; avatar?: string | null;
  height?: number | string | null; heightUnit?: string; pinned?: boolean;
}
interface CreateProfileOptions extends Omit<ProfileMetaUpdates, 'name'> { skipInitialSync?: boolean; restoredId?: string }
export interface LocationCacheEntry {
  lat?: unknown; latitude?: unknown; lon?: unknown; longitude?: unknown;
  accuracyKm?: unknown; timezone?: unknown; label?: unknown; resolvedAt?: unknown;
  [key: string]: unknown;
}

const profileDeps: ProfileDeps = {
  deleteProfileFromRelay: async () => {},
  fetchImpl: (input, init) => fetch(input, init),
  isDebugMode,
  onProfileSaved: async () => {},
  pushContextToGateway: async () => {},
  showConfirmDialog,
  showNotification,
};
export function configureProfileDeps(deps: Partial<ProfileDeps & ProfileListStoreDeps> = {}) {
  const previous = { ...profileDeps };
  const previousStoreDeps = configureProfileListStoreDeps(deps);
  if (typeof deps.deleteProfileFromRelay === 'function') profileDeps.deleteProfileFromRelay = deps.deleteProfileFromRelay;
  if (typeof deps.fetchImpl === 'function') profileDeps.fetchImpl = deps.fetchImpl;
  if (typeof deps.isDebugMode === 'function') profileDeps.isDebugMode = deps.isDebugMode;
  if (typeof deps.onProfileSaved === 'function') profileDeps.onProfileSaved = deps.onProfileSaved;
  if (typeof deps.pushContextToGateway === 'function') profileDeps.pushContextToGateway = deps.pushContextToGateway;
  if (typeof deps.showConfirmDialog === 'function') profileDeps.showConfirmDialog = deps.showConfirmDialog;
  if (typeof deps.showNotification === 'function') profileDeps.showNotification = deps.showNotification;
  return { ...previous, ...previousStoreDeps };
}

const profileRuntimeDeps: ProfileRuntimeDeps = {
  dispatchProfileSwitched: null,
  invalidateProfileContextCache: null,
  refreshProfileButton: null,
  reloadProfileRuntimeShell: null,
  refreshProfileWearables: null,
};

export function configureProfileRuntimeDeps(deps: Partial<ProfileRuntimeDeps> = {}) {
  const previous = { ...profileRuntimeDeps };
  if (Object.hasOwn(deps, 'dispatchProfileSwitched')) {
    profileRuntimeDeps.dispatchProfileSwitched = typeof deps.dispatchProfileSwitched === 'function'
      ? deps.dispatchProfileSwitched
      : null;
  }
  if (Object.hasOwn(deps, 'invalidateProfileContextCache')) {
    profileRuntimeDeps.invalidateProfileContextCache = typeof deps.invalidateProfileContextCache === 'function'
      ? deps.invalidateProfileContextCache
      : null;
  }
  if (Object.hasOwn(deps, 'refreshProfileButton')) {
    profileRuntimeDeps.refreshProfileButton = typeof deps.refreshProfileButton === 'function'
      ? deps.refreshProfileButton
      : null;
  }
  if (Object.hasOwn(deps, 'reloadProfileRuntimeShell')) {
    profileRuntimeDeps.reloadProfileRuntimeShell = typeof deps.reloadProfileRuntimeShell === 'function'
      ? deps.reloadProfileRuntimeShell
      : null;
  }
  if (Object.hasOwn(deps, 'refreshProfileWearables')) {
    profileRuntimeDeps.refreshProfileWearables = typeof deps.refreshProfileWearables === 'function'
      ? deps.refreshProfileWearables
      : null;
  }
  return previous;
}

function dispatchProfileSwitched(profileId: string) {
  profileRuntimeDeps.dispatchProfileSwitched?.(profileId);
}

async function invalidateProfileContextCache() {
  await profileRuntimeDeps.invalidateProfileContextCache?.();
}

async function refreshProfileButton() {
  await profileRuntimeDeps.refreshProfileButton?.();
}

async function reloadProfileRuntimeShell(profileId: string) {
  await profileRuntimeDeps.reloadProfileRuntimeShell?.(profileId);
}

const pendingProfileWearableRefreshes = new Map<string, Promise<void>>();

function refreshProfileWearables(profileId: string, biometrics: Biometrics | null | undefined) {
    let pending: Promise<void>;
  try {
    pending = Promise.resolve(
      profileRuntimeDeps.refreshProfileWearables?.(profileId, biometrics),
    ).then(() => undefined, () => undefined);
  } catch {
    pending = Promise.resolve();
  }
  pendingProfileWearableRefreshes.set(profileId, pending);
  void pending.finally(() => {
    if (pendingProfileWearableRefreshes.get(profileId) === pending) {
      pendingProfileWearableRefreshes.delete(profileId);
    }
  });
}

export async function waitForProfileWearables(profileId: string) {
  await pendingProfileWearableRefreshes.get(profileId);
}

export function getProfiles(): ProfileRecord[] {
  return getStoredProfiles() as ProfileRecord[];
}

export async function readCurrentProfileMeta(profileId: string) {
  return (await readCurrentProfiles()).find(profile => profile.id === profileId) || null;
}

export async function initProfilesCache() {
  await initStoredProfilesCache();
}

export async function saveProfiles(profiles: ProfileRecord[]) {
  await saveStoredProfiles(profiles);
}

export function getActiveProfileId(): string {
  return _normalizeProfileId(localStorage.getItem('labcharts-active-profile')) || 'default';
}

export function setActiveProfileId(id: string) {
  localStorage.setItem('labcharts-active-profile', _normalizeProfileId(id) || 'default');
}

function _normalizeProfileId(id: unknown): string {
  return String(id || '').replace(/[^a-z0-9_-]/gi, '').slice(0, 128);
}


function queueProfileSync(profileId: string, importedData: ProfileData | null = null) {
  queueEligibleProfileSync(profileId, getProfiles(), importedData, profileDeps);
}

let profileLoadGeneration = 0;
let profileLoadPending = false;
// A selected ID does not own the preceding profile's object while the context
// handoff yields. Only installing the new object establishes ownership again.
let profileDataTransition: number | null = null;
export function isActiveProfileDataOwner(profileId: string, data: unknown): boolean {
  return profileDataTransition === null && data !== null && typeof data === 'object'
    && profileId === state.currentProfile && data === state.importedData;
}

export interface ProfileLoadOptions { beforePublish?: (saved: string | null) => boolean | Promise<boolean> }
export async function loadProfile(profileId: string, options: ProfileLoadOptions = {}): Promise<void | false> {
  const generation = ++profileLoadGeneration;
  const isCurrent = () => generation === profileLoadGeneration;
  profileLoadPending = true;
  try {
    const savedImported = await readProfileForLoad(profileId, () => encryptedGetItem(profileStorageKey(profileId, 'imported'), { throwOnDecryptError: true }), (message, severity, duration) => {
      if (isCurrent()) profileDeps.showNotification(message, severity, duration);
    });
    if (!isCurrent()) return;
    if (options.beforePublish && !await options.beforePublish(savedImported)) return false;
    if (!isCurrent()) return;
    profileDataTransition = generation;
    setProfileDataTransitionActive(true);
    state.currentProfile = profileId;
    // Retire source conversation/marker ownership before any target-side await.
    // A failed context or workspace rebuild must not let a later Send publish
    // the source transcript under the newly selected profile.
    state.chatHistory = [];
    state.chatThreads = [];
    state.currentThreadId = null;
    state.markerRegistry = {};
    const chatTransition = beginProfileChatTransition(profileId);
    renderChatMessagesRuntime();
    setActiveProfileId(profileId);
    await invalidateProfileContextCache();
    if (!isCurrent()) return;
    const defaultData = createDefaultProfileData();
    state.importedData = defaultData;
    profileDataTransition = null;
    setProfileDataTransitionActive(false);
    rememberProfileData(defaultData);
    if (savedImported) {
      try {
        const d = JSON.parse(savedImported);
        if (!d || typeof d !== 'object' || Array.isArray(d)) {
          throw new Error('Invalid profile data format.');
        }
        if (!d.notes) d.notes = [];
        if (!d.supplements) d.supplements = [];
        state.importedData = migrateProfileData(d);
        rememberProfileData(state.importedData);
      } catch (e) {
        // Don't silently substitute defaults — preserve the corrupted bytes so
        // the user can recover (or we can debug). Same key suffix every time
        // so a second corruption doesn't shadow the first recoverable copy.
        // The recovery key is sensitive and blob-backed, so encryptedSetItem
        // preserves the at-rest guarantee and removes any legacy localStorage
        // duplicate only after IndexedDB has the canonical copy.
        let recoverySaved = false;
        try {
          const corruptKey = profileStorageKey(profileId, 'imported-corrupt');
          const existingRecovery = await encryptedGetItem(corruptKey);
          if (existingRecovery === null) {
            if (getEncryptionEnabled() && !isUnlocked()) {
              throw new Error('Encryption key is locked; refusing a plaintext recovery write.');
            }
            await encryptedSetItem(corruptKey, savedImported);
          }
          recoverySaved = true;
        } catch (recoveryError) {
          console.warn('[profile] Could not preserve corrupt profile bytes:', recoveryError);
        }
        if (!isCurrent()) return;
        profileDeps.showNotification(
          recoverySaved
            ? 'Profile data was corrupted and could not be loaded. The original bytes were saved as a recovery copy. Contact support before making more changes.'
            : 'Profile data was corrupted and could not be loaded, and the recovery copy could not be saved. Contact support before making more changes.',
          'error',
          12000,
        );
      }
    }
    if (!isCurrent()) return;
    const savedUnits = localStorage.getItem(profileStorageKey(profileId, 'units'));
    state.unitSystem = normalizeUnitProfile(savedUnits);
    const savedRange = localStorage.getItem(profileStorageKey(profileId, 'rangeMode'));
    state.rangeMode = savedRange === 'reference' ? 'reference' : savedRange === 'both' ? 'both' : 'optimal';
    state.showAltUnits = localStorage.getItem(profileStorageKey(profileId, 'showAltUnits')) === 'on';
    const savedSuppOverlay = localStorage.getItem(profileStorageKey(profileId, 'suppOverlay'));
    state.suppOverlayMode = savedSuppOverlay === 'on' ? 'on' : 'off';
    const savedNoteOverlay = localStorage.getItem(profileStorageKey(profileId, 'noteOverlay'));
    state.noteOverlayMode = savedNoteOverlay === 'on' ? 'on' : 'off';
    const savedPhaseOverlay = localStorage.getItem(profileStorageKey(profileId, 'phaseOverlay'));
    state.phaseOverlayMode = savedPhaseOverlay === 'on' ? 'on' : 'off';
    state.profileSex = getProfileSex(profileId);
    state.profileDob = getProfileDob(profileId);
    resetCorrelationSelection();
    await restoreCorrelationWorkspace(profileId);
    if (!isCurrent()) return;
    await reloadProfileRuntimeShell(profileId);
    if (!isCurrent()) return;
    refreshProfileWearables(profileId, state.importedData?.biometrics);
    completeProfileChatTransition(chatTransition);
  } finally {
    // An interrupted handoff remains unowned until a successful installation;
    // a stale or failed load must not certify the old object under a new ID.
    if (isCurrent()) profileLoadPending = false;
  }
}

const SAFE_PROFILE_AVATAR_RE = /^data:image\/(?:png|jpe?g|webp|gif|avif);base64,[A-Za-z0-9+/]+={0,2}$/i;
const MAX_PROFILE_AVATAR_CHARS = 512_000;

export function sanitizeProfileAvatar(value: unknown): string | null {
  return typeof value === 'string' && value.length <= MAX_PROFILE_AVATAR_CHARS && SAFE_PROFILE_AVATAR_RE.test(value) ? value : null;
}

function guardDemoCreate(): void {
  if (!isPublicDemoMode() || isPublicDemoSeeding()) return;
  notifyPublicDemoBlocked('Creating profiles');
  throw new Error('Creating profiles is disabled in the public demo.');
}

export async function createProfile(name: string, opts: CreateProfileOptions = {}) {
  guardDemoCreate();
  const id = await mutateProfiles(profiles => {
    let candidate: string;
    if (opts.restoredId) {
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(opts.restoredId) || ['__proto__', 'prototype', 'constructor'].includes(opts.restoredId) || profiles.some(p => p.id === opts.restoredId)) {
        throw new Error('The restored profile ID is invalid or is already in use. Retry the import.');
      }
      candidate = opts.restoredId;
    } else {
      do candidate = createUniqueId('p_');
      while (profiles.some(p => p.id === candidate));
    }
    const now = Date.now();
    profiles.push({
      id: candidate, name, sex: opts.sex || null, dob: opts.dob || null,
      location: opts.location || { country: '', zip: '' }, tags: opts.tags || [], notes: opts.notes || '',
      status: opts.status || 'active', avatar: sanitizeProfileAvatar(opts.avatar),
      height: opts.height || null, heightUnit: opts.heightUnit || 'cm',
      createdAt: now, _syncMetadataAt: now, lastUpdated: now, pinned: opts.pinned === true
    });
    return { changed: true, value: candidate };
  });
  if (!opts.skipInitialSync) queueProfileSync(id, createDefaultProfileData());
  return id;
}

// A failed first save owns only its empty, untouched registry reservation.
export function discardEmptyImportedProfile(profileId: string) {
  return queueProfileDataWrite(profileId, async () => {
    if (await encryptedGetItem(profileStorageKey(profileId, 'imported'), { throwOnDecryptError: true }) !== null) return;
    await mutateProfiles(profiles => {
      const index = profiles.findIndex(profile => profile.id === profileId && profile.createdAt === profile._syncMetadataAt
        && profile.createdAt === profile.lastUpdated);
      if (index < 0 || state.currentProfile === profileId) return { changed: false, value: undefined };
      profiles.splice(index, 1);
      return { changed: true, value: undefined };
    });
  });
}

/** Apply an edit inside the serialized store; stamp only an existing record. */
function profileEdit(profileId: string, edit: (profile: StoredProfileRecord) => void) {
  return (profiles: StoredProfileRecord[]) => {
    const profile = profiles.find(candidate => candidate.id === profileId);
    if (!profile) return { changed: false, value: false };
    const before = JSON.stringify(selectSyncedProfile(profile));
    edit(profile);
    if (JSON.stringify(selectSyncedProfile(profile)) !== before) {
      profile._syncMetadataAt = Math.max(Date.now(), syncedProfileMetadataClock(profile) + 1);
    }
    profile.lastUpdated = Date.now();
    return { changed: true, value: true };
  };
}

export async function renameProfile(profileId: string, newName: string) {
  if (isPublicDemoMode() && !isPublicDemoSeeding()) {
    notifyPublicDemoBlocked('Renaming profiles');
    return false;
  }
  const changed = await mutateProfiles(profileEdit(profileId, profile => {
    profile.name = newName;
  }));
  if (changed && profileId === state.currentProfile) {
    await invalidateProfileContextCache();
  }
  if (changed) queueProfileSync(profileId);
  return changed;
}

export async function updateProfileMeta(profileId: string, updates: ProfileMetaUpdates, options: { expected?: StoredProfileRecord; canCommit?: () => boolean } = {}) {
  if (isPublicDemoMode() && !isPublicDemoSeeding()) {
    notifyPublicDemoBlocked('Editing profiles');
    return false;
  }
  const expected = options.expected ? structuredClone(options.expected) : null;
  const changed = await mutateProfiles(profiles => {
    if (options.canCommit && !options.canCommit()) throw Object.assign(new Error('Profile editing authorization changed. No change was applied.'), { noChangeApplied: true });
    const profile = profiles.find(candidate => candidate.id === profileId);
    if (expected && (!profile || [...new Set([...Object.keys(expected), ...Object.keys(updates)])].some(key => !profileDataValuesEqual(profile[key], expected[key])))) {
      throw Object.assign(new Error('Profile details changed since the proposal. Ask for a new proposal. No change was applied.'), { noChangeApplied: true });
    }
    return profileEdit(profileId, profile => {
      for (const [key, val] of Object.entries(updates)) {
        if (key === 'id' || key === 'createdAt' || key === '_syncMetadataAt' || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
        profile[key] = key === 'avatar' ? sanitizeProfileAvatar(val) : val;
      }
    })(profiles);
  });
  if (changed && profileId === state.currentProfile) {
    await invalidateProfileContextCache();
  }
  if (changed) queueProfileSync(profileId);
  return changed;
}

/** Refresh derived context and the visible profile after a reviewed metadata edit. */
export async function refreshProfileMetaRuntime(profileId: string) {
  if (state.currentProfile !== profileId) return;
  const profile = getProfiles().find(profile => profile.id === profileId);
  state.profileSex = profile?.sex || null; state.profileDob = profile?.dob || null;
  await invalidateProfileContextCache();
  if (state.currentProfile === profileId) await refreshProfileButton();
}

export function getAllTags() {
  const tags = new Set<string>();
  for (const p of getProfiles()) {
    if (Array.isArray(p.tags)) p.tags.forEach(t => tags.add(t));
  }
  return [...tags].sort();
}

export function touchProfileTimestamp(profileId: string) {
  return mutateProfiles(profiles => {
    const profile = profiles.find(candidate => candidate.id === profileId);
    if (!profile) return { changed: false, value: false };
    profile.lastUpdated = Date.now();
    return { changed: true, value: true };
  });
}

export async function deleteProfile(profileId: string, onComplete?: () => void) {
  if (isPublicDemoMode() && !isPublicDemoSeeding()) {
    notifyPublicDemoBlocked('Deleting profiles');
    return;
  }
  const initialProfiles = getProfiles();
  if (initialProfiles.length <= 1) { profileDeps.showNotification("Cannot delete the last profile", "error"); return; }
  if (await profileDeps.showConfirmDialog('Delete this profile and all its data? This cannot be undone.')) {
    // Acquire the profile data queue BEFORE the profile-list lock to match the
    // global lock order used by persistProfileSnapshot (data queue -> list lock)
    // and prevent AB-BA deadlocks with concurrent saves touching timestamps.
    const outcome = await queueProfileDataWrite(profileId, () => withProfileListLock(async ({ read, persist: saveProfiles }) => {
      const currentProfiles = await read().catch(() => getProfiles());
      if (!currentProfiles.some(p => p.id === profileId)) return { status: 'already-deleted' as const, updated: currentProfiles };
      if (currentProfiles.length <= 1) return { status: 'last-profile' as const, updated: currentProfiles };
      // Persist the user's decision before any async cleanup. If the relay is
      // unavailable, the next pull will retry the tombstone instead of accepting
      // an old live row and recreating the deleted profile.
      markLocalProfileDeleteIntent(profileId, isDemoProfileId(profileId, currentProfiles) ? 'local-demo' : 'local');
      try {
        const raw = await encryptedGetItem(profileStorageKey(profileId, 'imported'), { throwOnDecryptError: true });
        let agentAccess: { token?: unknown } | null = null;
        if (raw) {
          try {
            const parsed: unknown = JSON.parse(raw);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              agentAccess = (parsed as { agentAccess?: { token?: unknown } | null }).agentAccess ?? null;
            }
          } catch { /* Corrupt JSON must not make a broken profile undeletable. */ }
        }
        if (typeof agentAccess?.token === 'string' && agentAccess.token) {
          const { captureAgentAccessOperationScope, queueMessengerRevocation } = await import('./sync-messenger.js');
          await queueMessengerRevocation(agentAccess.token, captureAgentAccessOperationScope(profileId));
        }
        await clearProfileStorage(profileId);
      } catch (error) {
        clearLocalProfileDeleteIntent(profileId);
        return { status: 'cleanup-failed' as const, error, updated: currentProfiles };
      }
      const updated = currentProfiles.filter(p => p.id !== profileId) as ProfileRecord[];
      await saveProfiles(updated);
      return { status: 'deleted' as const, updated };
    }));
    if (outcome.status === 'already-deleted') { if (onComplete) onComplete(); return; }
    if (outcome.status === 'last-profile') { profileDeps.showNotification("Cannot delete the last profile", "error"); return; }
    if (outcome.status === 'cleanup-failed') {
      console.warn('[profile] Profile cleanup failed:', outcome.error);
      profileDeps.showNotification('Could not delete all profile data. Close other Get Based tabs and try again.', 'error', 8000);
      return;
    }
    const updated = outcome.updated;
    // Propagate the delete to the relay so other devices stop seeing this
    // profile. Without this, a paired device pulling later would resurrect
    // the profile (the Evolu row's dataJson outlives our local wipe).
    // Soft-delete via Evolu's isDeleted column — the query filter drops
    // tombstoned rows; CRDT LWW handles cross-device conflict resolution.
    await Promise.resolve(profileDeps.deleteProfileFromRelay(profileId)).catch(() => {});
    const { flushQueuedMessengerRevocations } = await import('./sync-messenger.js');
    void flushQueuedMessengerRevocations().then(done => {
      if (!done) profileDeps.showNotification('Agent Access relay removal is pending.', 'info');
    });
    if (state.currentProfile === profileId) {
      const nextProfileId = getProfiles()[0]?.id || updated[0]?.id || 'default';
      await loadProfile(nextProfileId);
      if (state.currentProfile === nextProfileId) dispatchProfileSwitched(nextProfileId);
    } else {
      await refreshProfileButton();
    }
    profileDeps.showNotification('Profile deleted', 'info');
    if (onComplete) onComplete();
  }
}

export async function switchProfile(profileId: string, options: ProfileLoadOptions = {}): Promise<boolean | undefined> {
  if (profileId === state.currentProfile && !profileLoadPending && isProfileChatReady(profileId)) return;
  // loadProfile is async (encryptedGetItem awaits IDB / OPFS). Earlier
  // draft fired-and-forgot it, leaving switchProfile resolving before
  // state.importedData was actually populated — callers like loadDemoData
  // could then race the import against the still-running profile load
  // and end up with the demo data saved to the WRONG profile id, or
  // overwritten when the (delayed) loadProfile finally read the empty
  // localStorage row for the new profile.
  const load = loadProfile(profileId, options);
  const generation = profileLoadGeneration;
  const loaded = await load;
  if (loaded === false || generation !== profileLoadGeneration || state.currentProfile !== profileId) return false;
  // loadProfile keeps the ordinary app-shell refresh non-blocking, but a
  // caller explicitly awaiting a profile switch needs a stable imported-data
  // snapshot. Otherwise the old background wearable refresh can finish after
  // an immediate import and replace its wearable summary.
  await waitForProfileWearables(profileId);
  if (generation !== profileLoadGeneration || state.currentProfile !== profileId) return false;
  const profiles = getProfiles();
  const p = profiles.find(p => p.id === profileId);
  profileDeps.showNotification(`Switched to ${p ? p.name : 'profile'}`, 'info');
  // Modules with per-profile module-singleton state (sun.js region map cache,
  // overlay cache, tick counters, in-flight rehydrate flag) listen for this
  // event so their caches don't bleed across profiles after a switch.
  dispatchProfileSwitched(profileId);
  // Push updated context to messenger gateway so bots see the new profile
  Promise.resolve(profileDeps.pushContextToGateway()).catch(() => {});
  return true;
}

configureProfileSelectionOwner({
  readProfiles: readCurrentProfiles,
  ownsData: isActiveProfileDataOwner,
  switchProfile: (profileId, beforePublish) => switchProfile(profileId, { beforePublish }),
  validateSnapshot: saved => {
    if (saved === null) return true;
    try {
      const value: unknown = JSON.parse(saved);
      if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
      migrateProfileData(value); return true;
    } catch { return false; }
  },
});

export function getProfileSex(profileId: string) {
  const profiles = getProfiles();
  const p = profiles.find(p => p.id === profileId);
  return (p && p.sex) || null;
}

export async function setProfileSex(profileId: string, sex: string | null) {
  const changed = await mutateProfiles(profileEdit(profileId, profile => {
    profile.sex = sex;
  }));
  if (changed && profileId === state.currentProfile) {
    await invalidateProfileContextCache();
  }
  if (changed) queueProfileSync(profileId);
  return changed;
}

export function getProfileDob(profileId: string) {
  const profiles = getProfiles();
  const p = profiles.find(p => p.id === profileId);
  return (p && p.dob) || null;
}

export async function setProfileDob(profileId: string, dob: string | null | undefined) {
  const changed = await mutateProfiles(profileEdit(profileId, profile => {
    profile.dob = dob || null;
  }));
  if (changed && profileId === state.currentProfile) {
    await invalidateProfileContextCache();
  }
  if (changed) queueProfileSync(profileId);
  return changed;
}

export function getProfileLocation(profileId?: string): ProfileLocation {
  const profiles = getProfiles();
  const p = profiles.find(p => p.id === (profileId || state.currentProfile));
  return (p && p.location) || { country: '', zip: '' };
}

export async function setProfileLocation(profileId: string, country: string, zip: string) {
  const resolvedProfileId = profileId || state.currentProfile;
  const changed = await mutateProfiles(profileEdit(resolvedProfileId, profile => {
    profile.location = { country: (country || '').trim(), zip: (zip || '').trim() };
  }));
  if (changed) await invalidateProfileContextCache();
  if (changed) queueProfileSync(resolvedProfileId);
  return changed;
}

export function getProfileHeight(profileId?: string) {
  const profiles = getProfiles();
  const p = profiles.find(p => p.id === (profileId || state.currentProfile));
  return { height: (p && p.height) || null, unit: (p && p.heightUnit) || 'cm' };
}

export async function setProfileHeight(profileId: string, height: number | string | null, unit?: string) {
  const resolvedProfileId = profileId || state.currentProfile;
  const changed = await mutateProfiles(profileEdit(resolvedProfileId, profile => {
    profile.height = height;
    profile.heightUnit = unit || 'cm';
  }));
  if (changed) await invalidateProfileContextCache();
  if (changed) queueProfileSync(resolvedProfileId);
  return changed;
}

// Privacy-rounded home-area resolution; the legacy export name is retained.
export function getLocationCache(): Record<string, LocationCacheEntry | number> { try { return JSON.parse(localStorage.getItem('labcharts-location-cache') || '{}'); } catch(e) { return {}; } }
export function setLocationCache(key: string, value: LocationCacheEntry | number) { var c = getLocationCache(); c[key] = value; try { localStorage.setItem('labcharts-location-cache', JSON.stringify(c)); } catch(e) {} }

function cachedLatitude(value: unknown) {
  if (Number.isFinite(value)) return Number(value);
  const latitude = Number((value as LocationCacheEntry | undefined)?.lat ?? (value as LocationCacheEntry | undefined)?.latitude);
  return Number.isFinite(latitude) ? latitude : null;
}

export function getResolvedProfileCoords(optCountry?: string, optZip?: string) {
  const loc = getProfileLocation();
  const country = (optCountry !== undefined ? optCountry : loc.country || '').trim();
  const zip = (optZip !== undefined ? optZip : loc.zip || '').trim();
  if (!country || !zip) return null;
  const cached = getLocationCache()[`${country}|${zip}`.toLowerCase()] as LocationCacheEntry | undefined;
  const lat = cachedLatitude(cached);
  const lon = Number(cached?.lon ?? cached?.longitude);
  if (lat == null || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return {
    lat,
    lon,
    accuracyKm: Number.isFinite(Number(cached?.accuracyKm)) ? Number(cached!.accuracyKm) : null,
    timezone: typeof cached?.timezone === 'string' ? cached.timezone : null,
    label: typeof cached?.label === 'string' ? cached.label : '',
    resolvedAt: Number.isFinite(Number(cached?.resolvedAt)) ? Number(cached!.resolvedAt) : null,
    source: 'home-postal',
  };
}
export function latitudeToBand(lat: number) { var a = Math.abs(lat); if (a < 25) return 0; if (a < 40) return 1; if (a < 50) return 2; if (a < 60) return 3; return 4; }

export async function detectLatitudeWithAI(country: string, zip: string) {
  var cacheKey = (country + '|' + zip).toLowerCase();
  const cached = getLocationCache()[cacheKey] as LocationCacheEntry | undefined;
  if (cached && typeof cached === 'object'
      && Number.isFinite(Number(cached.lat ?? cached.latitude))
      && Number.isFinite(Number(cached.lon ?? cached.longitude))) return;
  if (!String(country || '').trim() || !String(zip || '').trim()) return;
  if (isOfficialGetbasedHost()) return;
  try {
    const response = await profileDeps.fetchImpl(getProxyApiUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        meteo: 'postal_geocode',
        country: String(country).trim(),
        postalCode: String(zip).trim(),
      }),
    });
    if (!response.ok) return;
    const resolved = await response.json();
    const lat = Number(resolved?.latitude);
    const lon = Number(resolved?.longitude);
    if (Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
      setLocationCache(cacheKey, {
        lat,
        lon,
        accuracyKm: Number.isFinite(Number(resolved?.accuracyKm)) ? Number(resolved.accuracyKm) : 11,
        timezone: typeof resolved?.timezone === 'string' ? resolved.timezone : null,
        label: typeof resolved?.label === 'string' ? resolved.label : '',
        source: 'postal-area',
        resolvedAt: Number.isFinite(Number(resolved?.resolvedAt)) ? Number(resolved.resolvedAt) : Date.now(),
      });
      var el = typeof document !== 'undefined' ? document.getElementById('loc-lat-display') : null;
      if (el) {
        const locCountry = (document.getElementById('loc-country') as HTMLInputElement | null)?.value?.trim();
        const locZip = (document.getElementById('loc-zip') as HTMLInputElement | null)?.value?.trim();
        const matchesDom = (locCountry === undefined || locCountry.toLowerCase() === String(country).trim().toLowerCase())
          && (locZip === undefined || locZip.toLowerCase() === String(zip).trim().toLowerCase());
        if (matchesDom) {
          var band = latitudeToBand(lat);
          el.style.color = tsStateStyles.successColor;
          el.textContent = '\u2713 ' + Math.abs(Math.round(lat)) + '\u00b0' + (lat >= 0 ? 'N' : 'S') + ' \u2014 ' + LATITUDE_BANDS[band]!;
        }
      }
    }
  } catch(e) {
    if (profileDeps.isDebugMode()) console.warn('[Location] postal-area resolution failed:', e);
  }
}

export function getLatitudeFromLocation(optCountry?: string, optZip?: string): string | null {
  const loc = getProfileLocation();
  const country = optCountry !== undefined ? optCountry : loc.country;
  if (!country) return null;
  const c = country.toLowerCase().trim();
  const zip = (optZip !== undefined ? optZip : loc.zip || '').trim();

  var cacheKey = (c + '|' + zip).toLowerCase();
  var aiCached = cachedLatitude(getLocationCache()[cacheKey]);
  if (aiCached !== null) return LATITUDE_BANDS[latitudeToBand(aiCached)]!;

  var zn = zip.replace(/\s/g, '');
  if (zn && (c === 'usa' || c === 'us' || c === 'united states' || c === 'america')) {
    var p3 = zn.substring(0, 3);
    if (p3 >= '006' && p3 <= '009') return LATITUDE_BANDS[0]!; // PR/VI → tropical
    if (p3 >= '967' && p3 <= '968') return LATITUDE_BANDS[0]!; // Hawaii → tropical
    if (p3 >= '995') return LATITUDE_BANDS[4]!; // Alaska → subarctic
    var d = zn.charAt(0);
    var usb: Record<string, number> = { '0':2, '1':2, '2':2, '3':1, '4':2, '5':2, '6':2, '7':1, '8':2, '9':2 };
    if (usb[d] !== undefined) return LATITUDE_BANDS[usb[d]!]!;
  }

  if (zn && (c === 'canada' || c === 'ca')) {
    var letter = zn.charAt(0).toUpperCase();
    var cab: Record<string, number> = { 'A':3,'B':2,'C':2,'E':2, 'G':2,'H':2,'J':2,'K':2,'L':2,'M':2,'N':2, 'P':3,'R':3,'S':3,'T':3, 'V':2, 'X':4,'Y':4 };
    if (cab[letter] !== undefined) return LATITUDE_BANDS[cab[letter]!]!;
  }

  var zd = zn.charAt(0);
  if (zn && (c === 'norway' || c === 'norge')) {
    if (zd >= '0' && zd <= '5') return LATITUDE_BANDS[3]!;
    return LATITUDE_BANDS[4]!;
  }
  if (zn && (c === 'sweden' || c === 'sverige')) {
    if (zd >= '1' && zd <= '6') return LATITUDE_BANDS[3]!;
    if (zd >= '7') return LATITUDE_BANDS[4]!;
  }
  if (zn && (c === 'finland' || c === 'suomi')) {
    var f2 = parseInt(zn.substring(0, 2));
    if (!isNaN(f2)) return LATITUDE_BANDS[f2 < 40 ? 3 : 4]!;
  }
  if (zn && (c === 'germany' || c === 'deutschland')) {
    if (zd >= '7') return LATITUDE_BANDS[2]!;
    return LATITUDE_BANDS[3]!;
  }
  if (zn && (c === 'italy' || c === 'italia')) {
    var i2 = parseInt(zn.substring(0, 2));
    if (!isNaN(i2)) return LATITUDE_BANDS[i2 >= 80 ? 1 : 2]!;
  }
  if (zn && (c === 'spain' || c === 'españa' || c === 'espana')) {
    var s2 = parseInt(zn.substring(0, 2));
    if (!isNaN(s2) && (s2 >= 15 && s2 <= 16 || s2 >= 20 && s2 <= 24 || s2 >= 26 && s2 <= 28 || s2 >= 31 && s2 <= 34 || s2 >= 39 && s2 <= 50)) return LATITUDE_BANDS[2]!;
    return LATITUDE_BANDS[1]!;
  }
  if (zn && (c === 'france')) {
    var fr2 = parseInt(zn.substring(0, 2));
    if (!isNaN(fr2) && (fr2 >= 59 && fr2 <= 62 || fr2 === 80 || fr2 === 2)) return LATITUDE_BANDS[3]!;
    return LATITUDE_BANDS[2]!;
  }
  if (zn && (c === 'russia' || c === 'россия' || c === 'rossiya')) {
    var r3 = parseInt(zn.substring(0, 3));
    if (!isNaN(r3)) {
      if (r3 >= 350 && r3 <= 385) return LATITUDE_BANDS[2]!;
      if (r3 >= 163 && r3 <= 164 || r3 >= 183 && r3 <= 184) return LATITUDE_BANDS[4]!;
    }
    return LATITUDE_BANDS[3]!;
  }
  const band = COUNTRY_LATITUDES[c];
  if (band !== undefined) return LATITUDE_BANDS[band]!;
  for (const [key, val] of Object.entries(COUNTRY_LATITUDES)) {
    if (c.includes(key) || key.includes(c)) return LATITUDE_BANDS[val]!;
  }
  return null;
}
