import type { SyncRuntimeClient } from './sync-runtime.js';
import type { StoredProfileRecord } from './profile-list-store.js';
import type { RuntimeDependencyUpdates } from './runtime-callbacks.js';
import type { configureSyncActions } from './sync-actions.js';

// sync-reconcile.js - startup reconciliation for localStorage vs Evolu rows.

import { state } from './state.js';
import { localHasRowsRemoteLacks } from './data-merge.js';
import { collectAISettings } from './sync-payload-collectors.js';
import { latestProfileRow, parseSyncPayload } from './sync-payload.js';
import { logSyncEvent } from './sync-state.js';
import { isRestoreJoinPending } from './sync-identity.js';
import { getProfileSyncBlockReason } from './profile-sync-policy.js';
import { chatDataNeedsRebroadcast } from './sync-chat-apply.js';

let _getEvolu: () => Pick<SyncRuntimeClient, 'getQueryRows'> | null = () => null;
let _getProfileQuery: () => unknown = () => null;
let _isSyncEnabled = () => false;
let _pushProfile: NonNullable<NonNullable<Parameters<typeof configureSyncActions>[0]>['pushProfile']> = async () => {};
let _debug: (...args: unknown[]) => unknown = () => {};
let _getProfiles: () => StoredProfileRecord[] = () => [];

interface SyncReconcileDependencies {
  getEvolu: typeof _getEvolu;
  getProfileQuery: typeof _getProfileQuery;
  isSyncEnabled: typeof _isSyncEnabled;
  pushProfile: typeof _pushProfile;
  debug: typeof _debug;
  getProfiles: typeof _getProfiles;
}

export function configureSyncReconcile({
  getEvolu,
  getProfileQuery,
  isSyncEnabled,
  pushProfile,
  debug,
  getProfiles,
}: RuntimeDependencyUpdates<SyncReconcileDependencies> = {}) {
  if (typeof getEvolu === 'function') _getEvolu = getEvolu;
  if (typeof getProfileQuery === 'function') _getProfileQuery = getProfileQuery;
  if (typeof isSyncEnabled === 'function') _isSyncEnabled = isSyncEnabled;
  if (typeof pushProfile === 'function') _pushProfile = pushProfile;
  if (typeof debug === 'function') _debug = debug;
  if (typeof getProfiles === 'function') _getProfiles = getProfiles;
}

// Compare state.importedData (loaded from localStorage on page-load) with
// the Evolu DB row's dataJson for the active profile. If local has unsynced
// changes - either new ids the remote lacks OR same-id rows where the local
// copy has a strictly higher pickTimestamp (the canonical signal data-merge.js
// uses to pick a winner) - trigger a forced push so the divergence catches up
// without the user needing to tap Force Resend.
//
// The within-id timestamp branch is what catches the "phone stopped a session
// then closed before the 10s debounce push fired" failure mode: ids match on
// both sides but local has the stopped session (endedAt set, ts=endedAt) while
// remote still has the active session (endedAt=null, ts=startedAt). Without it
// the stop sits in localStorage indefinitely until some other edit triggers
// onDataSaved.
export async function reconcileLocalStorageWithEvolu() {
  const evolu = _getEvolu();
  const profileQuery = _getProfileQuery();
  const profileId = state.currentProfile;
  const capturedData = state.importedData;
  if (!evolu || !_isSyncEnabled() || !profileId || !capturedData) return;
  if (getProfileSyncBlockReason(profileId, _getProfiles())) return;
  if (isRestoreJoinPending()) {
    _debug('Startup reconciliation skipped until restored mnemonic pulls remote owner data');
    logSyncEvent('reconcile', `Reconcile ${profileId.slice(0, 8)} skipped - restore join pending`);
    return;
  }
  const rows = evolu.getQueryRows(profileQuery);
  const existing = latestProfileRow(rows, profileId);
  // No existing row -> first sync ever for this profile, normal push path
  // (onDataSaved or enableSync) will handle it. Skip.
  if (!existing) return;
  const isCurrent = () => !!_getEvolu() && _isSyncEnabled()
    && state.currentProfile === profileId && state.importedData === capturedData;
  let remoteImported;
  let localAiSettingsDiffer = false;
  let localChatDiffer = false;
  try {
    const parsed = await parseSyncPayload(existing.dataJson);
    if (!isCurrent()) return;
    remoteImported = (parsed?.importedData || null) as Parameters<typeof localHasRowsRemoteLacks>[1];
    localChatDiffer = await chatDataNeedsRebroadcast(profileId, parsed?.chatData);
    if (!isCurrent()) return;
    const remoteAiSettings = (parsed?.aiSettings || {}) as Record<string, unknown>;
    const localAiSettings = await collectAISettings();
    if (!isCurrent()) return;
    localAiSettingsDiffer = Object.entries(localAiSettings)
      .some(([key, val]) => remoteAiSettings?.[key] !== val);
  } catch {
    // Malformed row -> reconciliation can't reason about it. The user can
    // still recover via the Force Resend button.
    return;
  }
  if (!remoteImported && !localAiSettingsDiffer && !localChatDiffer) return;

  // Reuse the rebroadcast helper - same semantic ("local has anything remote
  // doesn't reflect"), same id-keyed array list, same pickTimestamp tiebreak.
  // Returns true on (a) new local ids, (b) same-id with lTs>rTs, (c) tombstones
  // local has remote lacks. Without (b) the start-then-stop-then-close sequence
  // strands the stop on the phone forever - relay row keeps endedAt=null and
  // every other device shows the session as still running.
  const localHasUnsynced = remoteImported ? localHasRowsRemoteLacks(state.importedData, remoteImported) : false;
  if (!localHasUnsynced && !localAiSettingsDiffer && !localChatDiffer) {
    _debug('No local changes');
    return;
  }
  const reason = localHasUnsynced ? 'unsynced rows' : localChatDiffer ? 'unsynced chat' : 'newer local AI settings';
  _debug(reason);
  logSyncEvent('reconcile', `Reconcile ${profileId.slice(0, 8)} - local has ${reason}`);
  // Force-push so the next watchdog cycle can't lose us a clearly-needed
  // catch-up. Bypasses the _syncing guard if it was wedged from a prior
  // session - the same wedge that caused the divergence in the first place.
  if (!isCurrent()) return;
  await _pushProfile(state.currentProfile, state.importedData, { force: true, skipUnchanged: true });
}
