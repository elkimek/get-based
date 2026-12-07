export interface RebroadcastOptions {
  profileId?: string | undefined;
  needsRebroadcast?: unknown;
  pushProfile?: ((profileId: string, data: object) => unknown) | undefined;
  debug?: ((...args: unknown[]) => unknown) | undefined;
  readProfileData?: ((profileId: string) => Promise<unknown>) | undefined;
}

// sync-pull-rebroadcast.ts - safe pull-side rebroadcast scheduling.

import { state } from './state.js';
import {
  consumeRebroadcastBudget, getSyncStatus, logSyncEvent,
} from './sync-state.js';

// Evolu 8 opens its durable local database before relay replay necessarily
// finishes. After owner compaction that local view can contain the old rows
// while the relay's fresh canonical rebuild is still arriving. Publishing a
// union from that transient view can turn an incomplete row overlay into new,
// post-compaction mutations that win over the rebuild. initSync brackets this
// short startup window and performs a final pull before releasing it.
let _startupSettling = false;
const _rebroadcastTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function clearSyncRebroadcastTimers() {
  for (const timer of _rebroadcastTimers.values()) clearTimeout(timer);
  _rebroadcastTimers.clear();
}

export function beginSyncRebroadcastSettling() {
  _startupSettling = true;
}

export function finishSyncRebroadcastSettling() {
  _startupSettling = false;
}

export function isSyncRebroadcastSettling() {
  return _startupSettling;
}

function dbg(debug: RebroadcastOptions['debug'], ...args: unknown[]) {
  try { debug?.(...args); } catch {}
}

export function maybeScheduleRebroadcast({
  profileId,
  needsRebroadcast,
  pushProfile,
  debug,
  readProfileData,
}: RebroadcastOptions = {}) {
  // Rebroadcast the union if local had rows the remote lacked. Defer
  // with setTimeout to avoid recursing inside the pull tick + give
  // chat/profile/aiSettings appliers a chance to settle first. Inactive
  // profiles require a durable reader so we never publish active-profile data
  // under another profile's ID.
  if (!needsRebroadcast || !profileId || typeof pushProfile !== 'function') return false;
  if (profileId !== state.currentProfile && !readProfileData) return false;

  if (_startupSettling) {
    dbg(debug, `Row ${profileId.slice(0,8)}: rebroadcast deferred — initial replica still settling`);
    logSyncEvent('skip', 'Rebroadcast deferred — initial replica settling');
    return false;
  }

  // Don't pile rebroadcast pushes on top of an in-flight push - Evolu
  // serializes them and the relay can lag, producing the
  // sun=0/sun=1/sun=1 push storm seen in v1.7.5 diagnostics. Skip the
  // rebroadcast if a push is already pending; the next pull cycle
  // (after that push lands) will redo this check correctly.
  if (getSyncStatus().push === 'pending') {
    dbg(debug, `Row ${profileId.slice(0,8)}: rebroadcast deferred — push already pending`);
    logSyncEvent('skip', `Rebroadcast deferred — push pending`);
    return false;
  }
  if (!consumeRebroadcastBudget(profileId)) {
    dbg(debug, `Row ${profileId.slice(0,8)}: rebroadcast suppressed — budget exhausted in last 5min (clock skew?)`);
    logSyncEvent('skip', `Rebroadcast budget exhausted — possible clock skew`);
    return false;
  }

  dbg(debug, `Row ${profileId.slice(0,8)}: rebroadcast — local had unsynced rows`);
  logSyncEvent('rebroadcast', `Rebroadcast ${profileId.slice(0,8)}`);

  // Re-verify the active profile when the timer fires, then publish its latest
  // state. Capturing `merged` here is unsafe: another pull or local edit can
  // replace state.importedData during the 100ms gap, and the delayed stale
  // snapshot would then regress scalar fields on every device.
  const prev = _rebroadcastTimers.get(profileId);
  if (prev) clearTimeout(prev);
  const timer = setTimeout(async () => {
    if (_rebroadcastTimers.get(profileId) === timer) _rebroadcastTimers.delete(profileId);
    try {
      if (profileId !== state.currentProfile && !readProfileData) {
        dbg(debug, `Rebroadcast aborted — active profile switched`);
        return;
      }
      const latestImported = profileId === state.currentProfile
        ? state.importedData : await readProfileData?.(profileId);
      if (!latestImported || typeof latestImported !== 'object') {
        dbg(debug, `Rebroadcast aborted — active profile data unavailable`);
        return;
      }
      await Promise.resolve(pushProfile(profileId, latestImported));
    } catch (error) {
      dbg(debug, `Rebroadcast failed for ${profileId.slice(0, 8)}:`, error);
    }
  }, 100);
  _rebroadcastTimers.set(profileId, timer);
  return true;
}
