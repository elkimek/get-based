import {resolveProfileMetadata} from './sync-profile-metadata.js';
import type { StoredProfileRecord } from './profile-list-store.js';
import type { SyncProfileRow } from './sync-payload.js';
import type { ParsedSyncPayload } from './sync-payload-codec.js';
import type { SyncChatData } from './sync-chat-merge.js';
import type { PulledImportedData, SyncPullBaseline } from './sync-pull-merge.js';
import type { RuntimeDependencyUpdates } from './runtime-callbacks.js';

type PullClient = { getQueryRows(query: unknown): readonly SyncProfileRow[] | null | undefined };
interface PulledAISettingsSelection {
  latestAiSettings: Record<string, unknown> | null; latestAiRowTs: number;
  latestRoutstrSettings: Record<string, unknown> | null; routstrSessions: string | null;
  latestRoutstrClock: number; latestRoutstrRowTs: number;
}
interface SyncPullDeps {
  getEvolu: () => PullClient | null;
  getProfileQuery: () => unknown;
  isSyncPushInFlight: () => boolean;
  isSyncEnabled: () => boolean;
  pushProfile: typeof import('./sync-push.js').pushProfile;
  pushDirtyProfiles: typeof import('./sync-actions.js').pushDirtyProfiles;
  pushProfilesById: typeof import('./sync-actions.js').pushProfilesById;
  renderProfileButton: () => void;
  getProfiles: () => StoredProfileRecord[];
  deleteProfileFromRelay: (profileId: string) => Promise<unknown>;
  reconcilePulledManualWearables: (profileId: string, imported: unknown) => Promise<unknown>;
  debug: (...args: unknown[]) => unknown;
}

// sync-pull.js - inbound Evolu rows -> localStorage merge path.

import { encodeMergedRoutstrSessions, ROUTSTR_SESSIONS_KEY } from './routstr-session.js';

import { state } from './state.js';
import { getSyncAppOwner } from './sync-runtime.js';
import { configureSyncPullViewDeps, renderProfileButtonAfterSync, reconcileManualWearablesAfterSync } from './sync-pull-view-runtime.js';
import { parseSyncPayload } from './sync-payload.js';
import { applyChatData, chatDataNeedsRebroadcast, getChatDataLocalLockRemainingMs } from './sync-chat-apply.js';
import { refreshActiveProfileAfterPull } from './sync-pull-active-refresh.js';
import { clearStaleSyncHashKeysOnce } from './sync-pull-maintenance.js';
import {
  captureSyncPullBaseline, isMalformedPulledImportedData, isSafeProfileId, mergePulledImportedData,
  mergePulledProfile, persistPulledImportedData, prepareSyncPullRows,
} from './sync-pull-merge.js';
import { clearSyncRebroadcastTimers, maybeScheduleRebroadcast } from './sync-pull-rebroadcast.js';
import { applyRemoteTombstones } from './sync-tombstones.js';
import { clearRestoreJoinPending, isRestoreJoinPending } from './sync-identity.js';
import {
  logSyncEvent, updateSyncStatus,
} from './sync-state.js';
import { isLocalSyncCommitEcho } from './sync-origin-state.js';
import {
  getPendingBackupRestoreProfileIds, republishPendingBackupRestore, resetBackupRestoreRetryBudget,
} from './sync-backup-restore-state.js';
import {
  getProfileSyncBlockReason, isDemoProfileRecord,
} from './profile-sync-policy.js';
import { sanitizeNutritionProfileData } from './nutrition-sync-sanitize.js';
import { readProfileImportedData } from './sync-save-hooks.js';

// These use var + self-preserving defaults because sync.js can be re-entered
// through app module cycles while sync-pull.js is still evaluating. An early
// configureSyncPull call must not hit TDZ or get overwritten by defaults.
var _getEvolu: SyncPullDeps["getEvolu"] = _getEvolu! || (() => null);
var _getProfileQuery: SyncPullDeps["getProfileQuery"] = _getProfileQuery! || (() => null);
var _isSyncPushInFlight: SyncPullDeps["isSyncPushInFlight"] = _isSyncPushInFlight! || (() => false);
var _isSyncEnabled: SyncPullDeps["isSyncEnabled"] = _isSyncEnabled! || (() => true);
var _pushProfile: SyncPullDeps["pushProfile"] = _pushProfile! || (async () => {});
var _pushDirtyProfiles: SyncPullDeps["pushDirtyProfiles"] = _pushDirtyProfiles! || (async () => ({ total: 0, succeeded: 0, failed: 0, skipped: 0 }));
var _pushProfilesById: SyncPullDeps["pushProfilesById"] = _pushProfilesById! || (async () => ({ total: 0, succeeded: 0, failed: 0, skipped: 0 }));
const _renderProfileButton = renderProfileButtonAfterSync;
var _getProfiles: SyncPullDeps["getProfiles"] = _getProfiles! || (() => []);
var _deleteProfileFromRelay: SyncPullDeps["deleteProfileFromRelay"] = _deleteProfileFromRelay! || (async () => {});
let syncApplyPromise: Promise<typeof import('./sync-apply.js')> | undefined;

function loadSyncApply() {
  syncApplyPromise ||= import('./sync-apply.js');
  return syncApplyPromise;
}
const _reconcilePulledManualWearables = reconcileManualWearablesAfterSync;
var _debug: SyncPullDeps["debug"] = _debug! || (() => {});
let _pulling = false;
let _pullPromise: Promise<void> | null = null;
const _chatPullRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();
const ROUTSTR_SESSION_UPDATED_AT_KEY = 'labcharts-routstr-session-updated-at';
const ROUTSTR_SESSION_KEYS = [
  'labcharts-routstr-key',
  ROUTSTR_SESSIONS_KEY,
  'labcharts-routstr-node',
  ROUTSTR_SESSION_UPDATED_AT_KEY,
];

export function createPulledAISettingsSelection(): PulledAISettingsSelection {
  return {
    latestAiSettings: null,
    latestAiRowTs: -1,
    latestRoutstrSettings: null,
    routstrSessions: null,
    latestRoutstrClock: -1,
    latestRoutstrRowTs: -1,
  };
}

/**
 * AI settings are duplicated in every profile row. General settings follow
 * the newest profile row, while the global Routstr session follows its own
 * explicit clock so an unrelated newer profile save cannot hide funded keys.
 */
export function selectPulledAISettings(selection: PulledAISettingsSelection, settings: unknown, rowSyncedAt: unknown) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return selection;
  const next = { ...selection };
  const rowTs = Number.isFinite(Number(rowSyncedAt)) ? Number(rowSyncedAt) : 0;
  if (rowTs > next.latestAiRowTs) {
    next.latestAiSettings = settings as Record<string, unknown>;
    next.latestAiRowTs = rowTs;
  }
  if (!ROUTSTR_SESSION_KEYS.some(key => Object.prototype.hasOwnProperty.call(settings, key))) return next;
  const rawClock = Number((settings as Record<string, unknown>)[ROUTSTR_SESSION_UPDATED_AT_KEY] || 0);
  const clock = Number.isFinite(rawClock) && rawClock >= 0 ? rawClock : 0;
  if (Object.hasOwn(settings, ROUTSTR_SESSIONS_KEY) || Object.hasOwn(settings, 'labcharts-routstr-key')) {
    next.routstrSessions = encodeMergedRoutstrSessions(next.routstrSessions, null, (settings as Record<string, unknown>)[ROUTSTR_SESSIONS_KEY] ?? (settings as Record<string, unknown>)['labcharts-routstr-key'], (settings as Record<string, unknown>)['labcharts-routstr-node'], 0, clock);
  }
  if (clock > next.latestRoutstrClock
      || clock === next.latestRoutstrClock && rowTs > next.latestRoutstrRowTs) {
    next.latestRoutstrSettings = settings as Record<string, unknown>;
    next.latestRoutstrClock = clock;
    next.latestRoutstrRowTs = rowTs;
  }
  return next;
}

export function combinePulledAISettings(selection: PulledAISettingsSelection) {
  if (!selection.latestAiSettings && !selection.latestRoutstrSettings) return null;
  const combined = { ...(selection.latestAiSettings || {}) };
  if (!selection.latestRoutstrSettings) return combined;
  for (const key of ROUTSTR_SESSION_KEYS) delete combined[key];
  for (const key of ROUTSTR_SESSION_KEYS) {
    if (Object.prototype.hasOwnProperty.call(selection.latestRoutstrSettings, key)) {
      combined[key] = selection.latestRoutstrSettings[key];
    }
  }
  if (selection.routstrSessions) {
    combined[ROUTSTR_SESSIONS_KEY] = selection.routstrSessions;
    combined['labcharts-routstr-key'] = null;
  }
  return combined;
}

export function configureSyncPull({
  getEvolu,
  getProfileQuery,
  isSyncPushInFlight,
  isSyncEnabled,
  pushProfile,
  pushDirtyProfiles,
  pushProfilesById,
  renderProfileButton,
  getProfiles,
  deleteProfileFromRelay,
  reconcilePulledManualWearables,
  debug,
}: RuntimeDependencyUpdates<SyncPullDeps> = {}) {
  if (typeof getEvolu === 'function') _getEvolu = getEvolu;
  if (typeof getProfileQuery === 'function') _getProfileQuery = getProfileQuery;
  if (typeof isSyncPushInFlight === 'function') _isSyncPushInFlight = isSyncPushInFlight;
  if (typeof isSyncEnabled === 'function') _isSyncEnabled = isSyncEnabled;
  if (typeof pushProfile === 'function') _pushProfile = pushProfile;
  if (typeof pushDirtyProfiles === 'function') _pushDirtyProfiles = pushDirtyProfiles;
  if (typeof pushProfilesById === 'function') _pushProfilesById = pushProfilesById;
  configureSyncPullViewDeps({ renderProfileButton, reconcilePulledManualWearables });
  if (typeof getProfiles === 'function') _getProfiles = getProfiles;
  if (typeof deleteProfileFromRelay === 'function') _deleteProfileFromRelay = deleteProfileFromRelay;
  if (typeof debug === 'function') _debug = debug;
}

function currentEvolu() {
  try { return _getEvolu?.() || null; } catch { return null; }
}

function currentProfileQuery() {
  try { return _getProfileQuery?.() || null; } catch { return null; }
}

function isPushInFlight() {
  try { return !!_isSyncPushInFlight?.(); } catch { return false; }
}

function dbg(...args: unknown[]) {
  try { _debug?.(...args); } catch {}
}

export function isSyncPulling() {
  return _pulling;
}

let _pullGeneration = 0;

export function clearSyncPullTimers() {
  _pullGeneration++;
  for (const t of _chatPullRetryTimers.values()) clearTimeout(t);
  _chatPullRetryTimers.clear();
  if (_localWriteRetryTimer !== null) clearTimeout(_localWriteRetryTimer);
  _localWriteRetryTimer = null;
  clearSyncRebroadcastTimers();
}

let _localWriteRetryTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleLocalWritePullRetry() {
  if (_localWriteRetryTimer !== null) return;
  _localWriteRetryTimer = setTimeout(() => {
    _localWriteRetryTimer = null;
    void forcePull()?.catch(error => dbg('Deferred local-write pull retry failed:', error));
  }, 100);
}

export function forcePull() {
  resetBackupRestoreRetryBudget();
  if (!currentEvolu() || !currentProfileQuery()) {
    console.warn('[sync] Cannot force pull — Evolu not initialized');
    return undefined;
  }
  dbg('Force pull triggered');
  // Let the current merge finish before taking a fresh replica snapshot.
  // Resetting its guard lets an older pull overwrite a newer one mid-rebuild.
  // The queued request still runs after a failure; the original caller keeps
  // its rejected promise while this caller observes the fresh pull's result.
  if (_pullPromise) return _pullPromise.then(onSyncReceived, onSyncReceived);
  return onSyncReceived();
}

function scheduleChatPullRetry(profileId: string, delayMs: number) {
  if (!profileId || delayMs <= 0) return;
  const prev = _chatPullRetryTimers.get(profileId);
  if (prev) clearTimeout(prev);
  const waitMs = Math.min(Math.max(delayMs + 250, 1000), 120000);
  const timer = setTimeout(() => {
    _chatPullRetryTimers.delete(profileId);
    if (!currentEvolu() || !currentProfileQuery()) return;
    if (isPushInFlight() || _pulling) {
      scheduleChatPullRetry(profileId, 1000);
      return;
    }
    dbg(`Retrying chat pull for ${profileId.slice(0, 8)} after local freshness lock`);
    onSyncReceived();
  }, waitMs);
  _chatPullRetryTimers.set(profileId, timer);
}

export function onSyncReceived() {
  if (_pullPromise) {
    dbg('onSyncReceived skipped: already pulling');
    return _pullPromise;
  }
  _pullPromise = receiveSync().finally(() => { _pullPromise = null; });
  return _pullPromise;
}

async function receiveSync() {
  if (!_isSyncEnabled()) {
    dbg('onSyncReceived skipped: sync paused or off');
    return;
  }
  const evolu = currentEvolu();
  const profileQuery = currentProfileQuery();
  if (!evolu || !profileQuery || _pulling) {
    dbg('onSyncReceived skipped:', !evolu ? 'no evolu' : !profileQuery ? 'no query' : 'already pulling');
    return;
  }
  const pullGeneration = _pullGeneration;
  const evoluName = (evolu as { name?: unknown }).name;
  const isPullCurrent = () => {
    if (pullGeneration !== _pullGeneration || !_isSyncEnabled()) return false;
    const activeEvolu = currentEvolu();
    const activeQuery = currentProfileQuery();
    if (!activeEvolu || !activeQuery) return false;
    const activeName = (activeEvolu as { name?: unknown }).name;
    if (evoluName && activeName && activeName !== evoluName) return false;
    return true;
  };
  _pulling = true;
  clearStaleSyncHashKeysOnce(dbg);
  updateSyncStatus({ pull: 'pulling' });
  const earlyBaselines = new Map<string, { ok: true; value: SyncPullBaseline } | { ok: false; error: unknown }>();
  try {
    // Reserve every existing local profile read before the first await. Query
    // rows may have missing IDs recovered only by async decoding, so known
    // local profiles/current profile are the correctness fallback. This adds
    // one queued read/copy per local profile; no lock spans preflight or decode.
    const baselineIds = new Set(_getProfiles().map(profile => profile.id).filter(isSafeProfileId));
    if (state.currentProfile && isSafeProfileId(state.currentProfile)) baselineIds.add(state.currentProfile);
    await Promise.all([...baselineIds].map(async profileId => {
      try { earlyBaselines.set(profileId, { ok: true, value: await captureSyncPullBaseline(profileId) }); }
      catch (error) { earlyBaselines.set(profileId, { ok: false, error }); }
    }));

    // Backup restore is an explicit local recovery action. Republish every
    // restored profile before processing any relay tombstones; otherwise a
    // Join Existing pull can make the recovered data flash briefly and then
    // disappear. The durable pending list survives the identity-switch reload.
    const restoredProfileIds = getPendingBackupRestoreProfileIds();
    if (restoredProfileIds.length > 0) {
      dbg(`Restore preflight: republishing ${restoredProfileIds.length} restored profile(s)`);
      const ownerId = getSyncAppOwner()?.id || '';
      const restored = await republishPendingBackupRestore({
        runtime: evolu, ownerId, ownerMnemonic: getSyncAppOwner()?.mnemonic || '', getProfiles: _getProfiles, pushProfilesById: _pushProfilesById,
        isCurrent: () => currentEvolu() === evolu && getSyncAppOwner()?.id === ownerId && _isSyncEnabled(),
      });
      if (!restored.complete) {
        logSyncEvent('skip', `Pull deferred — ${restored.remaining} restored profile(s) still need recovery`);
        if (restored.reason !== 'identity-changed' && restored.reason !== 'identity-unavailable') {
          updateSyncStatus({lastError: {type: 'BackupRestorePending', message: 'Some restored profiles could not be committed. Local data is retained. Make those profiles available, then retry Sync now.', at: Date.now()}});
        }
        return;
      }
    }

    // Resolve remote tombstones before processing live rows. The tombstone
    // layer quarantines any delete that collides with a dirty local profile,
    // so this cannot erase pending edits before the dirty-profile pass.
    await applyRemoteTombstones();
    if (!isPullCurrent()) return;

    // Paused devices keep dirty markers while offline. Effective tombstones
    // and quarantined deletes are applied first so a dirty local snapshot
    // cannot recreate a profile before the user has accepted or rejected its
    // deletion. Policy-blocked dirty markers are discarded as intentional.
    const dirty = await _pushDirtyProfiles({ force: true });
    if (!isPullCurrent()) return;
    if (dirty.failed > 0 || dirty.skipped > 0) {
      logSyncEvent('skip', 'Pull deferred — local changes are not committed yet');
      return;
    }

    let rawRows = evolu.getQueryRows(profileQuery);
    dbg(`onSyncReceived: ${rawRows?.length ?? 0} rows`);
    if (!rawRows || rawRows.length === 0) return;

    const rows = await prepareSyncPullRows(rawRows);
    // A restored device is joining an existing owner, so the relay's provider
    // session must win over any stale local key/5-minute edit lock left by the
    // browser before restore. Capture before the first profile merge clears
    // the restore marker; AI settings are applied once after the row loop.
    const preferRemoteAiSettings = isRestoreJoinPending();

    let profilesChanged = false;
    let aiSettingsSelection = createPulledAISettingsSelection();

    for (const row of rows) {
      if (!isPullCurrent()) break;
      try {
        const profileId = row.profileId;
        // Allowlist regex - defense-in-depth against a compromised relay
        // injecting a profileId that maps to a sensitive localStorage key
        // collision (e.g. "default-imported-chat-threads" -> would land at
        // labcharts-default-imported-chat-threads-imported).
        if (!isSafeProfileId(profileId)) continue;
        const localProfiles = _getProfiles();
        const localBlockReason = getProfileSyncBlockReason(profileId, localProfiles);
        if (localBlockReason) {
          if (localBlockReason === 'demo' || localBlockReason === 'delete-intent') {
            await _deleteProfileFromRelay(profileId);
          }
          continue;
        }
        const remoteUpdated = row.syncedAt ? new Date(row.syncedAt as string).getTime() : 0;
        const localMeta = localStorage.getItem(`labcharts-${profileId}-sync-ts`);
        const localUpdated = localMeta ? parseInt(localMeta, 10) : 0;
        const localCommitEcho = isLocalSyncCommitEcho(profileId, remoteUpdated);

        // No skip-decision before the merge runs. Both the timestamp-skip
        // and the hash-skip have caused users to miss cross-device data:
        // - Timestamp-skip: clock-skew across phone vs desktop made the
        //   strictly-older comparison silently drop newer pushes.
        // - Hash-skip: a stale -sync-hash from a previous code version
        //   matched the relay row's content but the local state didn't
        //   actually have the data, so the skip path stranded the row.
        // The merge itself (mergeImportedData) is structurally idempotent
        // and union-based, so re-applying the same bytes is a no-op when
        // local already equals remote. Cheap (one JSON parse + one
        // pass over id-keyed arrays per pull tick); cheaper than a sync
        // bug that leaves users insisting it's broken.
        dbg(`Row ${profileId.slice(0,8)}: PULLING (remote ${remoteUpdated}, local ${localUpdated})`);

        // Remote is newer - parse payload (async because the gzip envelope
        // routes through DecompressionStream)
        const parsedPayload = await parseSyncPayload(row.dataJson) as ParsedSyncPayload;
        const importedData = sanitizeNutritionProfileData(parsedPayload.importedData);
        const { aiSettings, chatData, displayPrefs } = parsedPayload;
        const metadata = await resolveProfileMetadata(profileId, parsedPayload.profile, remoteUpdated);
        const profile = metadata.profile;

        // Older releases could publish demos despite creation-time skip flags.
        // Remove every matching legacy row and never materialize it locally.
        if (isDemoProfileRecord(profile)) {
          await _deleteProfileFromRelay(profileId);
          continue;
        }

        aiSettingsSelection = selectPulledAISettings(aiSettingsSelection, aiSettings, remoteUpdated);

        // Validate importedData shape. v4 (Phase 2 cutover) intentionally
        // omits importedData - it's null by design, not malformed. We
        // still want to run the per-row pull for that case, so detect v4
        // (importedData strictly === null after parseSyncPayload) and
        // continue with an empty-object placeholder; the per-row overlay
        // step downstream will fill in every field from itemRow data.
        // Anything else falsy/non-object is genuinely malformed -> skip.
        if (isMalformedPulledImportedData(importedData)) {
          // v1.7.15 audit fix: log so a chronically-corrupted row is
          // visible in the activity log instead of silently disappearing.
          logSyncEvent('skip', `Pull ${profileId.slice(0, 8)} — malformed importedData shape, skipping row`);
          continue;
        }

        const earlyBaseline = earlyBaselines.get(profileId);
        // A failed read belongs only to this row; it is never an absent profile.
        // Preserve the original thrown value, including null or undefined.
        if (earlyBaseline && !earlyBaseline.ok) throw earlyBaseline.error;
        const {
          localKey, merged, mergeMsg,
          needsRebroadcast, remoteBroughtNewRows, localDataChanged, restoreJoinApplied,
        } = await mergePulledImportedData(profileId, importedData as PulledImportedData | null, {
          debug: dbg,
          remoteUpdated, scalarClocks: parsedPayload.scalarClocks,
          // An unknown remote profile had no local data at pull start. A
          // profile created meanwhile is a local mutation against that absence.
          earlyBaseline: earlyBaseline?.ok ? earlyBaseline.value : { stored: null, live: null, baseline: null },
        });
        dbg(mergeMsg);
        logSyncEvent('pull', mergeMsg);

        // Raw manual wearable rows are intentionally device-local, while
        // per-metric/date deletion markers sync. Apply those markers before
        // persistence/render so an old local row cannot recreate a pulse the
        // user deleted on another device.
        await _reconcilePulledManualWearables(profileId, merged);
        if (!isPullCurrent()) break;
        const committedPull = await persistPulledImportedData(localKey, profileId, merged, remoteUpdated);
        if (committedPull.retry) { scheduleLocalWritePullRetry(); continue; }
        if (restoreJoinApplied) clearRestoreJoinPending();

        if (await mergePulledProfile(profileId, profile, metadata.clock)) {
          profilesChanged = true;
          dbg('Merged profile:', profileId, (profile as { name?: unknown }).name);
        }

        // Apply chat data and display preferences
        const chatApplied = chatData ? await applyChatData(profileId, chatData as SyncChatData) : false;
        if (chatData) {
          scheduleChatPullRetry(profileId, getChatDataLocalLockRemainingMs(profileId));
        }
        const displayPrefsChanged = displayPrefs ? (await loadSyncApply()).applyDisplayPrefs(profileId, displayPrefs as Record<string, string>) : false;

        if (!refreshActiveProfileAfterPull({
          profileId,
          merged,
          chatApplied,
          displayPrefsChanged,
          remoteBroughtNewRows,
          localDataChanged,
          localCommitEcho,
          dataAlreadyApplied: true,
          debug: dbg,
        })) {
          dbg('Pulled profile:', profileId);
        }

        maybeScheduleRebroadcast({
          profileId,
          needsRebroadcast: needsRebroadcast || committedPull.needsRebroadcast || await chatDataNeedsRebroadcast(profileId, chatData),
          pushProfile: _pushProfile,
          readProfileData: readProfileImportedData,
          debug: dbg,
        });
      } catch (e) {
        console.error('[sync] Pull failed for row:', e);
      } finally {
        if (typeof row.profileId === 'string') {
          const baseline = earlyBaselines.get(row.profileId);
          if (baseline?.ok) baseline.value.mutations?.release();
          earlyBaselines.delete(row.profileId);
        }
      }
    }

    // Apply general settings from the newest row, but choose Routstr's global
    // session by its own clock across every profile row.
    const selectedAiSettings = combinePulledAISettings(aiSettingsSelection);
    if (selectedAiSettings && isPullCurrent()) {
      await (await loadSyncApply()).applyAISettings(selectedAiSettings, {
        preferRemote: preferRemoteAiSettings,
      });
    }

    // Rebuild profile dropdown if profiles changed
    if (profilesChanged) {
      _renderProfileButton();
    }
  } finally {
    for (const baseline of earlyBaselines.values()) if (baseline.ok) baseline.value.mutations?.release();
    earlyBaselines.clear();
    _pulling = false;
    updateSyncStatus({ pull: 'received', pullReceivedAt: Date.now() });
  }
}
