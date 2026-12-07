import {planProfileMetadata, commitProfileMetadataClock, PROFILE_METADATA_SURFACE} from './sync-profile-metadata.js';
import type { ProfileData } from '../types/app-state.js';
import type { StoredProfileRecord } from './profile-list-store.js';
import type { SyncProfileRow } from './sync-payload.js';
import type { SyncRuntimeClient } from './sync-runtime.js';
import type { SyncPushOptions, SyncPushResult } from './sync-actions.js';
import type { SyncChatData } from './sync-chat-merge.js';
import type { RuntimeDependencyUpdates } from './runtime-callbacks.js';

// sync-push.js - Evolu profile push path and in-flight watchdog state.

import { getErrorMessage } from './caught-error.js';
import { buildSyncPayload, latestProfileRow, parseSyncPayload } from './sync-payload.js';
import {
  notePushCommitted, scheduleOwnerStorageRefresh, trackPushBytes,
} from './sync-relay-health.js';
import {
  logSyncEvent, updateSyncStatus,
} from './sync-state.js';
import { getDeltaCutoverReadiness } from './sync-delta.js';
import { migrateProfileData } from './profile.js';
import { applyCommittedDeltas, planProfileDeltas } from './sync-push-deltas.js';
import {
  clearSyncProfileDirty, discardSyncProfileDirty, getSyncDirtyToken,
} from './sync-dirty-state.js';
import { noteLocalSyncCommit, noteSupersededProfileMetadata } from './sync-origin-state.js';
import { getProfileSyncBlockReason } from './profile-sync-policy.js';
import { sanitizeNutritionProfileData } from './nutrition-sync-sanitize.js';
import { equivalentSyncPayload, scalarPayloadClocks, commitScalarPayloadClocks } from './sync-scalar-snapshot.js';

type SyncPushClient = Pick<SyncRuntimeClient, 'insert' | 'update'> & {
  readonly name?: unknown;
  getQueryRows(query: unknown): readonly SyncProfileRow[] | null | undefined;
};

let _getEvolu: () => SyncPushClient | null = () => null;
let _getProfileQuery: () => unknown = () => null;
let _isSyncEnabled = () => false;
let _isPhase2CutoverEnabled: (profileId?: string | null) => boolean = () => false;
let _disablePhase2Cutover: (profileId: string) => unknown = () => {};
let _debug: (...args: unknown[]) => unknown = () => {};
let _getProfiles: () => StoredProfileRecord[] = () => [];

// Tracks when _syncing was last set so a hung push (Evolu onComplete never
// fires) can be detected and the flag cleared on the next push attempt
// instead of silently blocking every subsequent push for the session.
let _syncing = false;
let _syncingSince = 0;
let pushSequence = 0;
let activePushGeneration = 0;
const profilePushGenerations = new Map<string, number>();

interface SyncPushDependencies {
  getEvolu: typeof _getEvolu;
  getProfileQuery: typeof _getProfileQuery;
  isSyncEnabled: typeof _isSyncEnabled;
  isPhase2CutoverEnabled: typeof _isPhase2CutoverEnabled;
  disablePhase2Cutover: typeof _disablePhase2Cutover;
  debug: typeof _debug;
  getProfiles: typeof _getProfiles;
}

export function configureSyncPush({
  getEvolu,
  getProfileQuery,
  isSyncEnabled,
  isPhase2CutoverEnabled,
  disablePhase2Cutover,
  debug,
  getProfiles,
}: RuntimeDependencyUpdates<SyncPushDependencies> = {}) {
  if (typeof getEvolu === 'function') _getEvolu = getEvolu;
  if (typeof getProfileQuery === 'function') _getProfileQuery = getProfileQuery;
  if (typeof isSyncEnabled === 'function') _isSyncEnabled = isSyncEnabled;
  if (typeof isPhase2CutoverEnabled === 'function') _isPhase2CutoverEnabled = isPhase2CutoverEnabled;
  if (typeof disablePhase2Cutover === 'function') _disablePhase2Cutover = disablePhase2Cutover;
  if (typeof debug === 'function') _debug = debug;
  if (typeof getProfiles === 'function') _getProfiles = getProfiles;
}

export function isSyncPushInFlight() {
  return _syncing;
}

function normalizedImportedDataForPush(importedData: ProfileData) {
  if (!importedData || typeof importedData !== 'object') return importedData;
  let normalized: ProfileData;
  try {
    normalized = typeof structuredClone === 'function'
      ? structuredClone(importedData)
      : JSON.parse(JSON.stringify(importedData));
  } catch {
    normalized = { ...importedData };
  }
  migrateProfileData(normalized);
  return sanitizeNutritionProfileData(normalized);
}

export async function pushProfile(profileId: unknown, importedData: unknown, opts: SyncPushOptions = {}): Promise<SyncPushResult | void> {
  if (!profileId || typeof profileId !== 'string') return;
  // Never turn a failed profile-storage read into an authoritative empty
  // relay update. Callers that intentionally create an empty profile pass an
  // explicit default object; null/undefined/arrays are always invalid here.
  if (!importedData || typeof importedData !== 'object' || Array.isArray(importedData)) {
    console.warn(`[sync] ${profileId.slice(0, 8)} imported profile data is unavailable`);
    return { ok: false, skipped: true, reason: 'missing-profile-data' };
  }
  const blockReason = getProfileSyncBlockReason(profileId, _getProfiles());
  if (blockReason && !opts.allowTombstoneResurrection) {
    discardSyncProfileDirty(profileId);
    return { ok: true, skipped: true, reason: blockReason };
  }
  const evolu = _getEvolu();
  const profileQuery = _getProfileQuery();
  if (!evolu || !_isSyncEnabled()) return;
  // _syncing was a guard against concurrent pushes, but if a previous push
  // hangs (Evolu's onComplete never fires) _syncing stays true and every
  // subsequent push (including manual Sync now / Reload-and-retry) silently
  // no-ops. Replaced with a stale-flag reset: if more than 60s have passed
  // since _syncing was set, assume the prior push is dead and proceed.
  // `opts.force` skips the in-flight check entirely — used by the Force
  // Resend popover button + startup reconciliation, both of which need to
  // run regardless of a stuck flag from a prior wedged push.
  if (!opts.force && _syncing && Date.now() - _syncingSince < 60_000) {
    console.warn('[sync] another push is in-flight');
    return { ok: false, skipped: true, reason: 'in-flight' };
  }
  const generation = ++pushSequence;
  activePushGeneration = generation;
  profilePushGenerations.set(profileId, generation);
  _syncing = true;
  _syncingSince = Date.now();
  const dirtyToken = getSyncDirtyToken(profileId);
  const runtimeName = evolu.name;
  const isCurrentGeneration = () => profilePushGenerations.get(profileId) === generation
    && _getEvolu() === evolu && evolu.name === runtimeName && _isSyncEnabled();
  const isCurrentSnapshot = () => isCurrentGeneration() && getSyncDirtyToken(profileId) === dirtyToken;
  const releasePush = () => {
    if (profilePushGenerations.get(profileId) === generation) profilePushGenerations.delete(profileId);
    _syncing = profilePushGenerations.size > 0;
  };
  const updateCurrentStatus = (status: Parameters<typeof updateSyncStatus>[0]) => {
    const ownsStatus = activePushGeneration === generation
      || (isCurrentGeneration() && profilePushGenerations.size === 1);
    if (!ownsStatus || ((status.push === 'confirmed' || status.push === 'idle') && profilePushGenerations.size > 1)) return;
    updateSyncStatus(status);
  };
  const superseded = (): SyncPushResult => {
    // Decide ownership before releasing this generation; another profile may
    // still own a pending send, or this may be the last outstanding plan.
    updateCurrentStatus({push: 'idle', pushStartedAt: null});
    releasePush();
    return {ok: false, skipped: true, reason: 'superseded'};
  };
  const outboundData = normalizedImportedDataForPush(importedData as ProfileData);
  // Post-enable schema-drift detection. enablePhase2Cutover gates ON
  // readiness AT FLIP TIME, but if a future commit adds a new write site
  // OUTSIDE DELTA_ARRAYS/MAPS/SCALARS (the exact failure mode of the
  // burdenAI bug fixed alongside this change), v4 silently drops it: the
  // blob is suppressed, no per-row planner exists for the new field, and
  // peers pulling v4 see no rows. This re-runs the readiness check on
  // every push when cutover is on; on drift, auto-disable cutover (so
  // the next push reverts to v3 dual-write and the data flows again),
  // log the event for the diagnose modal, and reload the cutover flag
  // for the rest of this push so it ships v3 too. Cost: one walk of 37
  // surfaces, ~1-3 ms — paid only when cutover is on.
  if (_isPhase2CutoverEnabled(profileId) && outboundData && typeof outboundData === 'object') {
    try {
      const driftCheck = getDeltaCutoverReadiness(profileId, outboundData);
      if (driftCheck && !driftCheck.ready) {
        const blockerNames = Object.entries(driftCheck.surfaces || {})
          .filter(([, v]) => v && v.status === 'missing-rows')
          .map(([k]) => k)
          .slice(0, 3)
          .join(', ');
        console.warn('[sync] Phase 2 cutover drift detected; reverting to dual-write');
        _disablePhase2Cutover(profileId);
        logSyncEvent('skip', `Cutover reverted: ${driftCheck.blockerCount} missing surfaces (${blockerNames || 'unknown'})`);
      }
    } catch (e) { /* readiness check failures are non-fatal */ }
  }
  try {
    const rows = evolu.getQueryRows(profileQuery);
    // A tombstone/recreate race can leave more than one live row for an ID.
    // Always update the newest row; updating an arbitrary older row lets a
    // stale duplicate keep winning pulls and encourages another recreation.
    const existing = latestProfileRow(rows, profileId);

    // Dirty/startup pushes can precede the first application-level pull.
    // Preserve chat from every available replica row before replacing the
    // profile blob, including duplicates left by a restore/create race.
    let remoteChatData: SyncChatData | null = null;
    const supersededMetadata: { syncedAt?: unknown; profile?: unknown }[] = [];
    for (const row of rows || []) {
      if (row?.profileId !== profileId) continue;
      try {
        const parsed = await parseSyncPayload(row.dataJson);
        supersededMetadata.push({ syncedAt: row.syncedAt, profile: parsed.profile });
        if (parsed.chatData) remoteChatData = (await import('./sync-chat-merge.js')).mergeChatData(remoteChatData, parsed.chatData as SyncChatData);
      } catch {
        logSyncEvent('skip', 'Invalid chat replica skipped');
      }
    }
    const sunCount = Array.isArray(outboundData?.sunSessions) ? outboundData.sunSessions.length : 0;
    const devCount = Array.isArray(outboundData?.lightDevices) ? outboundData.lightDevices.length : 0;
    const { deltaPlans, deltaOpCount: dataDeltaOpCount, planningErrors } = await planProfileDeltas(profileId, outboundData, {forceScalars: opts.completeSnapshot === true});
    if (planningErrors?.length) {
      updateCurrentStatus({ push: 'error', lastError: { type: 'DeltaPlanError', message: 'Sync could not prepare a complete update. Your local changes are still queued.', at: Date.now() } });
      releasePush();
      return { ok: false, skipped: true, reason: 'delta-plan-failed' };
    }
    const metadataSource = _getProfiles().find(profile => profile.id === profileId);
    const metadata = await planProfileMetadata(profileId, metadataSource, opts.completeSnapshot === true);
    if (metadata.plan.ops.length) deltaPlans.push({arrayName: PROFILE_METADATA_SURFACE, plan: metadata.plan});
    const deltaOpCount = dataDeltaOpCount + metadata.plan.ops.length;
    const scalarClocks = scalarPayloadClocks(profileId, outboundData, deltaPlans, opts.completeSnapshot === true);
    const dataJson = await buildSyncPayload(profileId, outboundData, remoteChatData, {
      scalarClocks,
      ...(metadata.profile ? {profileSnapshot: metadata.profile} : {}),
      completeSnapshot: opts.completeSnapshot === true,
    });

    // Forced startup/recovery sends may overlap another push. Planning and
    // gzip can yield while a newer edit commits; the older snapshot must not
    // assign that stale value a fresh clock or acknowledge the newer save.
    if (!isCurrentSnapshot()) return superseded();

    // Evolu's relay quota measures append-only message history, not the size
    // of the current profile. Updating an identical row therefore consumes
    // storage even though the user added nothing. Compare the complete wire
    // payload and delta plan before assigning a new syncedAt clock. Explicit
    // force pushes bypass this guard for relay rebuild/recovery workflows.
    // Startup may bypass the in-flight guard while still skipping an identical
    // canonical wire payload; its local divergence check can be conservative.
    if ((!opts.force || opts.skipUnchanged) && existing && deltaOpCount === 0
        && (existing.dataJson === dataJson || await equivalentSyncPayload(existing.dataJson, dataJson))) {
      if (!isCurrentSnapshot()) return superseded();
      if (!await commitProfileMetadataClock(profileId, metadataSource, metadata.profile)) throw new Error('Could not retain the metadata edit clock');
      if (!isCurrentSnapshot()) return superseded();
      const skipMsg = `No changes to push ${profileId.slice(0,8)}`;
      _debug(skipMsg);
      logSyncEvent('skip', skipMsg);
      updateCurrentStatus({
        push: 'confirmed', pushStartedAt: null, pushConfirmedAt: Date.now(), lastError: null,
      });
      clearSyncProfileDirty(profileId, dirtyToken);
      releasePush();
      return { ok: true, skipped: true, reason: 'unchanged' };
    }

    let maxSeenClock = 0;
    for (const row of rows || []) {
      if (row?.profileId !== profileId) continue;
      const seen = Date.parse(typeof row.syncedAt === 'string' ? row.syncedAt : '');
      if (Number.isFinite(seen)) maxSeenClock = Math.max(maxSeenClock, seen);
    }
    const syncedAt = new Date(Math.max(Date.now(), maxSeenClock + 1)).toISOString();
    const queueMsg = `Queued ${profileId.slice(0,8)} — sun=${sunCount} dev=${devCount}`;
    const queuedAt = Date.now();
    _debug(`${queueMsg} @ ${queuedAt}`);
    logSyncEvent('queue', queueMsg);
    updateCurrentStatus({ push: 'pending', pushStartedAt: queuedAt });

    return await new Promise<SyncPushResult>((resolve) => {
      let completed = false, completing = false;
      const deltaAbort = new AbortController();
      let watchdogId: ReturnType<typeof setTimeout> | null = null;
      const finish = (result: SyncPushResult) => {
        completed = true;
        deltaAbort.abort();
        releasePush();
        if (watchdogId !== null) { clearTimeout(watchdogId); watchdogId = null; }
        resolve(result);
      };
      const onComplete = async () => {
        if (completed || completing) return;
        completing = true;
        try {
          if (!isCurrentGeneration()) { finish(superseded()); return; }
          const deltasCommitted=await applyCommittedDeltas(profileId,dataJson,deltaPlans,deltaOpCount,_debug,{signal:deltaAbort.signal,isCurrent:isCurrentGeneration});
          if (completed) return;
          if (!isCurrentGeneration()) { finish(superseded()); return; }
          if (!deltasCommitted
              || !commitScalarPayloadClocks(profileId, outboundData, scalarClocks)
              || !await commitProfileMetadataClock(profileId, metadataSource, metadata.profile)) {
            if (completed) return;
            updateCurrentStatus({ push: 'error', pushStartedAt: null, lastError: { type: 'DeltaCommitError', message: 'Sync could not commit a complete update. Your local changes are still queued.', at: Date.now() } });
            finish({ ok: false, reason: 'delta-commit-failed' });
            return;
          }
          if (!isCurrentGeneration()) { finish(superseded()); return; }
          if (completed) return;
          const elapsed = Date.now() - queuedAt;
          updateCurrentStatus({
            push: 'confirmed', pushStartedAt: null, pushConfirmedAt: Date.now(), lastError: null,
          });
          const okMsg = `Push committed ${profileId.slice(0,8)} (${elapsed}ms) — sun=${sunCount} dev=${devCount}`;
          _debug(okMsg);
          logSyncEvent('push', okMsg);
          // Mark the moment a push committed locally so the relay-health
          // verifier (verifyPushLanded) can distinguish "no push happened
          // yet" from "push happened but relay didn't advance" (silent
          // reject).
          notePushCommitted();
          // Only advance the local-sync-ts watermark when the push actually
          // landed. The previous (synchronous) bump after evolu.update meant
          // a wedged push set the watermark anyway → subsequent pulls saw
          // `remote.syncedAt < local-sync-ts` and skipped, leaving the local
          // Evolu row stuck at older state with no auto-recovery. Now the
          // watermark only moves on real success.
          // Use syncedAt (same value stored in Evolu) so pulls see exact
          // equality and don't skip the row from 1ms clock drift.
          const syncedAtMs = new Date(syncedAt).getTime();
          localStorage.setItem(`labcharts-${profileId}-sync-ts`, String(syncedAtMs));
          noteLocalSyncCommit(profileId, syncedAtMs);
          noteSupersededProfileMetadata(profileId, supersededMetadata);
          // Track bytes immediately for the relay-storage estimate, then replace
          // it with authoritative storedBytes + configured quota via the
          // debounced self-service probe below.
          trackPushBytes((dataJson || '').length);
          scheduleOwnerStorageRefresh();
          clearSyncProfileDirty(profileId, dirtyToken);
          finish({ ok: true });
        } catch (error) {
          if (completed) return;
          updateCurrentStatus({push:'error',lastError:{type:'DeltaCommitError',message:getErrorMessage(error),at:Date.now()}});
          finish({ok:false,error});
        }
      };
      // Watchdog: if Evolu never calls onComplete within 30s, the worker is
      // wedged (broken WS, OPFS lock, dead replication). Log explicitly so
      // the user / popover can show "Stuck — try reloading the page" instead
      // of silent forever-pending. Cleared on success so a slow-but-eventually-
      // successful push doesn't get a spurious "stuck" event in the activity log.
      watchdogId = setTimeout(() => {
        if (!completed) {
          console.warn('[sync] Push NOT committed after 30s');
          logSyncEvent('skip', `Push stuck >30s — try reloading`);
          updateCurrentStatus({ push: 'error', lastError: { type: 'PushStuck', message: 'Evolu replication did not complete in 30s', at: Date.now() } });
          finish({ ok: false, reason: 'timeout' });
        }
      }, 30_000);

      try {
        if (!isCurrentSnapshot()) { completed = true; finish(superseded()); return; }
        let writeRes: unknown;
        if (existing) {
          // profileId is repeated on every update so post-compaction replicas
          // see it on every CRDT message — without this, a relay that drops
          // the original insert from `evolu_message` (e.g. /compact-owner)
          // strands every receiving device with an empty profileId column,
          // which onSyncReceived's allowlist regex rejects → row never merges.
          writeRes = evolu.update("profileData", {
            id: existing.id,
            profileId,
            dataJson,
            syncedAt,
          }, { onComplete });
        } else {
          writeRes = evolu.insert("profileData", {
            profileId,
            dataJson,
            syncedAt,
          }, { onComplete });
        }
        if (!completed && writeRes && typeof writeRes === 'object' && 'ok' in writeRes && (writeRes as { ok?: unknown }).ok === false) {
          const err = (writeRes as { error?: unknown }).error;
          console.error('[sync] Push rejected:', err);
          updateCurrentStatus({ push: 'error', lastError: { type: 'PushError', message: getErrorMessage(err), at: Date.now() } });
          finish({ ok: false, error: err });
          return;
        }
        // local-sync-ts is now bumped inside onComplete only — see comment there.
      } catch (e) {
        console.error('[sync] Push failed:', e);
        updateCurrentStatus({ push: 'error', lastError: { type: 'PushError', message: getErrorMessage(e), at: Date.now() } });
        finish({ ok: false, error: e });
      }
    });
  } catch (e) {
    console.error('[sync] Push failed:', e);
    updateCurrentStatus({ push: 'error', lastError: { type: 'PushError', message: getErrorMessage(e), at: Date.now() } });
    // Synchronous error path — onComplete will never fire, release the lock.
    releasePush();
    return { ok: false, error: e };
  }
  // _syncing now released by onComplete / watchdog / catch — NOT here. The
  // earlier synchronous `finally { _syncing = false }` released it before
  // Evolu's async replication completed, so the concurrent-push guard the
  // outer 60s stale-clear logic relies on was effectively cosmetic.
}
