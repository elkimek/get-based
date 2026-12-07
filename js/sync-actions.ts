import type {ScalarVersions} from './sync-scalar-snapshot.js';
import {readScalarVersion, writeScalarVersion} from './sync-scalar-snapshot.js';
import {DELTA_SCALARS} from './sync-delta-surfaces.js';
import type { StoredProfileRecord } from './profile-list-store.js';
import type { RuntimeDependencyUpdates } from './runtime-callbacks.js';
// sync-actions.js - user-triggered sync actions.

import { state } from './state.js';
import { showNotification } from './utils.js';
import { pushContextToGateway } from './sync-messenger.js';
import { logSyncEvent } from './sync-state.js';
import {
  bindSyncSaveHookEvents, clearSyncSaveTimers, configureSyncSaveHooks,
  readProfileImportedData,
} from './sync-save-hooks.js';
import { prepareProfileForRelayRebuild } from './sync-cutover.js';
import { discardSyncProfileDirty, getSyncDirtyToken } from './sync-dirty-state.js';
import { getProfileSyncBlockReason } from './profile-sync-policy.js';

export { cleanStorage } from './sync-storage-cleanup.js';
export { onChatSaved, onDataSaved, onProfileSaved } from './sync-save-hooks.js';

export interface SyncPushOptions { force?: boolean; skipUnchanged?: boolean; completeSnapshot?: boolean; allowTombstoneResurrection?: boolean }
export interface SyncPushResult { ok?: boolean; skipped?: boolean; reason?: string; error?: unknown }
type PushProfile = (profileId: string | null | undefined, data: unknown, options?: SyncPushOptions) => Promise<SyncPushResult | null | undefined | void>;

let _pushProfile: PushProfile = async () => {};
let _forcePull: () => unknown = () => {};
let _isSyncEnabled = () => false;
let _isEvoluReady = () => false;
let _isSyncing = () => false;
let _resetLocalSyncHistoryForRelayRebuild: () => Promise<unknown> = async () => {};
let _getProfiles: () => StoredProfileRecord[] = () => [];
let _createDefaultProfileData: () => unknown = () => ({ entries: [] });

interface SyncActionDeps {
  pushProfile: typeof _pushProfile;
  forcePull: typeof _forcePull;
  isSyncEnabled: typeof _isSyncEnabled;
  isEvoluReady: typeof _isEvoluReady;
  isSyncing: typeof _isSyncing;
  resetLocalSyncHistoryForRelayRebuild: typeof _resetLocalSyncHistoryForRelayRebuild;
  getProfiles: typeof _getProfiles;
  createDefaultProfileData: typeof _createDefaultProfileData;
}

export function configureSyncActions({
  pushProfile,
  forcePull,
  isSyncEnabled,
  isEvoluReady,
  isSyncing,
  resetLocalSyncHistoryForRelayRebuild,
  getProfiles,
  createDefaultProfileData,
}: RuntimeDependencyUpdates<SyncActionDeps> = {}) {
  if (typeof pushProfile === 'function') _pushProfile = pushProfile;
  if (typeof forcePull === 'function') _forcePull = forcePull;
  if (typeof isSyncEnabled === 'function') _isSyncEnabled = isSyncEnabled;
  if (typeof isEvoluReady === 'function') _isEvoluReady = isEvoluReady;
  if (typeof isSyncing === 'function') _isSyncing = isSyncing;
  if (typeof resetLocalSyncHistoryForRelayRebuild === 'function') {
    _resetLocalSyncHistoryForRelayRebuild = resetLocalSyncHistoryForRelayRebuild;
  }
  if (typeof getProfiles === 'function') _getProfiles = getProfiles;
  if (typeof createDefaultProfileData === 'function') _createDefaultProfileData = createDefaultProfileData;
  configureSyncSaveHooks({ pushProfile, isSyncEnabled, isEvoluReady, isSyncing, getProfiles });
}

export function bindSyncActionEvents() {
  bindSyncSaveHookEvents();
}

export function clearSyncActionTimers() {
  clearSyncSaveTimers();
}

export async function pushCurrentProfile() {
  const result = (await _pushProfile(state.currentProfile, state.importedData)) as SyncPushResult | null | undefined;
  pushContextToGateway();
  return result;
}

async function pushCurrentProfileWhenIdle() {
  const deadline = Date.now() + 30_000;
  let result;
  do {
    while (_isSyncing() && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    result = await pushCurrentProfile();
    if (result?.reason !== 'in-flight' && result?.reason !== 'superseded') return result;
    // A pull can schedule a union rebroadcast just before it resolves. If
    // that timer wins the race with this manual push, wait for it instead of
    // reporting a false failure (or asking the user to press Sync again).
    if (Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  } while (Date.now() < deadline);
  return result;
}

// "Force resend" - bypasses the _syncing guard so a wedged in-flight flag
// doesn't silently no-op the push.
export async function forceResendCurrentProfile() {
  if (!_isEvoluReady() || !_isSyncEnabled()) {
    showNotification('Sync is not enabled — nothing to push.', 'warning');
    return;
  }
  logSyncEvent('forced', `Force resend ${state.currentProfile?.slice(0,8) || '?'}`);
  await _pushProfile(state.currentProfile, state.importedData, { force: true, completeSnapshot: true });
  pushContextToGateway();
}

export async function syncNow() {
  // A local save can be waiting in the normal 10-second debounce period.
  // Pulling first in that state lets an older remote scalar overwrite the
  // durable local edit before it ever reaches Evolu. Flush dirty local state
  // first; clean devices still pull first so they cannot publish stale data.
  if (getSyncDirtyToken(state.currentProfile)) {
    const localResult = await pushCurrentProfileWhenIdle();
    if (!localResult?.ok) return localResult;
    try {
      await _forcePull();
    } catch (error) {
      console.warn('[sync] Manual pull failed after flushing local changes:', error);
      logSyncEvent('skip', 'Manual pull failed — local changes were still committed');
      return localResult;
    }
    return pushCurrentProfileWhenIdle();
  }
  // A clean device has nothing to publish. Its replica can still be stale
  // just after reconnect; pushing it would give old scalars a newer timestamp.
  // Pull now and let incoming subscriptions finish catching up.
  try {
    await _forcePull();
  } catch (error) {
    console.warn('[sync] Manual pull failed:', error);
    logSyncEvent('skip', 'Manual pull failed — clean local state was not republished');
    return { ok: false, reason: 'pull-failed' };
  }
  if (getSyncDirtyToken(state.currentProfile)) return pushCurrentProfileWhenIdle();
  return { ok: true, skipped: true, reason: 'unchanged' };
}

// Push all profiles on first enable.
export async function pushAllProfiles(options: SyncPushOptions = {}) {
  return pushSelectedProfiles(_getProfiles(), options);
}

async function pushSelectedProfiles(profiles: readonly StoredProfileRecord[], options: SyncPushOptions = {}) {
  const summary = { total: profiles.length, succeeded: 0, failed: 0, skipped: 0 };
  for (const p of profiles) {
    const blockReason = getProfileSyncBlockReason(p?.id, profiles);
    if (blockReason && !options.allowTombstoneResurrection) {
      // A quarantined remote delete still needs the local dirty generation if
      // the user chooses Restore. Demo and committed delete-intent profiles
      // can never be pushed, so their markers remain safe to discard.
      if (blockReason !== 'pending-delete') discardSyncProfileDirty(p?.id);
      summary.skipped++;
      continue;
    }
    try {
      let dataJson;
      if (p.id === state.currentProfile) {
        dataJson = state.importedData || _createDefaultProfileData();
      } else {
        dataJson = await readProfileImportedData(p.id);
      }
      if (!dataJson) {
        summary.skipped++;
        continue;
      }
      const result = (await _pushProfile(p.id, dataJson, options)) as SyncPushResult | null | undefined;
      if (result?.skipped) summary.skipped++;
      else if (result?.ok === true) summary.succeeded++;
      else summary.failed++;
    } catch (e) {
      summary.failed++;
      console.error('[sync] Push failed for profile:', p.id, e);
    }
  }
  return summary;
}

/**
 * Publish only the requested local profiles. A missing profile is reported as
 * skipped so restore preflight can fail closed instead of accepting relay
 * tombstones over a profile it could not read.
 *
 */
export async function pushProfilesById(profileIds: readonly unknown[], options: SyncPushOptions = {}) {
  const requested = [...new Set(
    (Array.isArray(profileIds) ? profileIds : [])
      .filter(profileId => typeof profileId === 'string' && /^[a-zA-Z0-9_-]+$/.test(profileId)),
  )];
  const byId = new Map(_getProfiles().map(profile => [profile?.id, profile]));
  const available: StoredProfileRecord[] = [];
  let missing = 0;
  for (const profileId of requested) {
    const profile = byId.get(profileId);
    if (profile) available.push(profile);
    else missing++;
  }
  const summary = await pushSelectedProfiles(available, options);
  summary.total = requested.length;
  summary.skipped += missing;
  return summary;
}

export async function pushDirtyProfiles(options: SyncPushOptions = {}) {
  const profiles = _getProfiles();
  const dirtyProfiles = profiles.filter(profile => {
    if (!getSyncDirtyToken(profile?.id)) return false;
    const blockReason = getProfileSyncBlockReason(profile?.id, profiles);
    if (!blockReason) return true;
    if (blockReason !== 'pending-delete') discardSyncProfileDirty(profile?.id);
    return false;
  });
  return pushSelectedProfiles(dirtyProfiles, options);
}

async function flushDirtyProfilesForRelayCompaction(profiles: readonly StoredProfileRecord[]) {
  for (const profile of profiles) {
    const profileId = profile?.id;
    if (!profileId) continue;
    const blockReason = getProfileSyncBlockReason(profileId, profiles);
    if (blockReason) {
      if (blockReason !== 'pending-delete') discardSyncProfileDirty(profileId);
      continue;
    }
    // Token-safe clearing in pushProfile leaves a newer generation dirty if
    // another tab saves while this push commits. Retry a bounded number of
    // generations and fail closed rather than compacting over live edits.
    for (let attempt = 0; attempt < 5 && getSyncDirtyToken(profileId); attempt++) {
      const deadline = Date.now() + 30_000;
      while (_isSyncing() && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      if (_isSyncing()) throw new Error('Sync is still busy; wait for it to finish and retry compaction');

      const importedData = await readProfileImportedData(profileId);
      if (!importedData) {
        throw new Error(`Could not read local data for profile ${profileId.slice(0, 8)}; compaction stopped safely`);
      }
      const result = (await _pushProfile(profileId, importedData)) as SyncPushResult | null | undefined;
      if (!result?.ok) {
        throw new Error(`Could not commit pending changes for profile ${profileId.slice(0, 8)}`);
      }
    }
    if (getSyncDirtyToken(profileId)) {
      throw new Error(`New changes kept arriving for profile ${profileId.slice(0, 8)}; pause editing and retry compaction`);
    }
  }
}

export async function prepareRelayCompaction() {
  if (!_isEvoluReady() || !_isSyncEnabled()) {
    throw new Error('Sync is not ready on this device');
  }
  const profiles = _getProfiles();
  if (profiles.length === 0) throw new Error('No local profiles are available to rebuild the relay');
  // forcePull merges every profile returned by the relay. Commit all durable
  // local edits first, including inactive profiles whose debounce survived a
  // profile switch, so stale relay scalars cannot overwrite the rebuild source.
  await flushDirtyProfilesForRelayCompaction(profiles);
  await _forcePull();
}

function cloneRelayRebuildData(importedData: unknown): unknown {
  if (typeof structuredClone === 'function') return structuredClone(importedData);
  return JSON.parse(JSON.stringify(importedData));
}

export async function rebuildOwnerRelayState() {
  const allProfiles = _getProfiles();
  const profiles = allProfiles.filter(profile => !getProfileSyncBlockReason(profile?.id, allProfiles));
  // Capture every source profile before resetting Evolu. restoreAppOwner can
  // synchronously fire empty/new-database subscriptions; reading
  // state.importedData afterward lets those callbacks replace the canonical
  // compaction source while the rebuild is in progress.
  const snapshots: Array<{ profile: StoredProfileRecord; importedData: unknown; scalarVersions: ScalarVersions }> = [];
  for (const profile of profiles) {
    const importedData = profile.id === state.currentProfile
      ? (state.importedData || _createDefaultProfileData())
      : await readProfileImportedData(profile.id);
    if (!importedData) {
      throw new Error(`Could not capture local data for profile ${String(profile?.id || '').slice(0, 8)}; relay rebuild stopped safely`);
    }
    const scalarVersions: ScalarVersions = Object.create(null);
    for (const field of DELTA_SCALARS) {const version = readScalarVersion(profile.id, field); if (version) scalarVersions[field] = version;}
    snapshots.push({ profile, importedData: cloneRelayRebuildData(importedData), scalarVersions });
  }

  await _resetLocalSyncHistoryForRelayRebuild();
  for (const profile of profiles) prepareProfileForRelayRebuild(profile?.id);
  const summary = { total: snapshots.length, succeeded: 0, failed: 0, skipped: 0 };
  for (const { profile, importedData, scalarVersions } of snapshots) {
    for (const [field, version] of Object.entries(scalarVersions)) if (!writeScalarVersion(profile.id, field, version)) throw new Error('Could not preserve scalar edit clocks for relay rebuild');
    try {
      const result = (await _pushProfile(profile.id, importedData, { force: true, completeSnapshot: true })) as SyncPushResult | null | undefined;
      if (result?.skipped) summary.skipped++;
      else if (result?.ok === true) summary.succeeded++;
      else summary.failed++;
    } catch (error) {
      summary.failed++;
      console.error('[sync] Relay rebuild push failed for profile:', profile.id, error);
    }
  }
  if (summary.failed > 0 || summary.skipped > 0 || summary.succeeded !== summary.total) {
    throw new Error(`Relay rebuild incomplete (${summary.succeeded}/${summary.total} profiles sent)`);
  }
  return summary;
}
