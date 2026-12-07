// sync-state.js - in-memory sync status, activity log, and rebroadcast guard

// Ring buffer of recent sync events - surfaced in the sync popover so phone
// users can see push/pull payload counts without USB-debugging the console.
// Each entry: { at: ms, kind: 'push'|'pull'|'skip'|'rebroadcast', text }.

export type DevicePersistenceStatus = 'Persisted' | 'NotPersisted' | 'Unknown';
export type OwnerReplicationStatus = {type: 'NoRelays' | 'Syncing' | 'Synced' | 'Offline'}
  | {type: 'Error'; error: {type: string; at: number}};

export interface SyncStatus {
  relay: 'unknown' | 'connected' | 'unreachable';
  relayCheckedAt: number | null;
  push: 'idle' | 'pending' | 'confirmed' | 'error';
  pushStartedAt: number | null;
  pushConfirmedAt: number | null;
  pull: 'idle' | 'pulling' | 'received';
  pullReceivedAt: number | null;
  lastError: { type: string; message?: string; at: number } | null;
  replication?: OwnerReplicationStatus['type'];
  devicePersistence?: DevicePersistenceStatus;
  databaseError?: string | null;
}

const _syncEvents: { at: number; kind: string; text: string }[] = [];
const _SYNC_EVENT_CAP = 12;

// Per-profile rebroadcast counters with a 5-minute reset interval.
// Caps runaway rebroadcast loops if two devices' clocks skew enough
// that same-id timestamp comparisons keep flipping which side "won".

const _rebroadcastCounts = new Map<string, { count: number; since: number }>(); // profileId -> { count, since: ms }
const _REBROADCAST_CAP = 3;
const _REBROADCAST_WINDOW_MS = 5 * 60 * 1000;

const DEFAULT_SYNC_STATUS = Object.freeze<SyncStatus>( ({
  relay: 'unknown',        // 'unknown' | 'connected' | 'unreachable'
  relayCheckedAt: null,
  push: 'idle',            // 'idle' | 'pending' | 'confirmed' | 'error'
  pushStartedAt: null,
  pushConfirmedAt: null,
  pull: 'idle',            // 'idle' | 'pulling' | 'received'
  pullReceivedAt: null,
  lastError: null,
  databaseError: null,
}));

const _syncStatus: SyncStatus & Record<string, unknown> = { ...DEFAULT_SYNC_STATUS };

const _syncStatusListeners = new Set<(status: SyncStatus) => void>();

function _emitSyncStatus() {
  for (const fn of _syncStatusListeners) {
    try { fn(_syncStatus); } catch {}
  }
}

export function consumeRebroadcastBudget(profileId: string) {
  const now = Date.now();
  let entry = _rebroadcastCounts.get(profileId);
  if (!entry || (now - entry.since) > _REBROADCAST_WINDOW_MS) {
    entry = { count: 0, since: now };
    _rebroadcastCounts.set(profileId, entry);
  }
  if (entry.count >= _REBROADCAST_CAP) return false;
  entry.count++;
  return true;
}

export function logSyncEvent(kind: string, text: string) {
  _syncEvents.push({ at: Date.now(), kind, text });
  if (_syncEvents.length > _SYNC_EVENT_CAP) _syncEvents.shift();
}

export function getRecentSyncEvents() {
  return _syncEvents.slice();
}

export function getSyncStatus() {
  return { ..._syncStatus };
}

export function getSyncStatusNotice(status: SyncStatus): string | null {
  switch (status.databaseError) {
    case 'DatabaseHeldError': return 'Close other app tabs or restart the browser, then reload to reopen Sync.';
    case 'OtherBuildRunningError': return 'Another app version is using Sync. Close its tabs, then reload.';
    case 'UnsupportedDbVersionError': return 'This Sync database needs a newer app version. Update the app, close its other tabs, then reload.';
    case 'ReloadRequired': return 'Finish your edits, close the other app tabs, then reload to continue Sync.';
    case 'UnknownError': return 'Sync storage needs attention. Close the other app tabs, then reload. Keep your recovery phrase.';
  }
  const temporary = status.devicePersistence === 'NotPersisted'
    ? 'Sync storage is temporary in this browser. Keep this tab open until changes have synced.' : null;
  if (status.replication === 'Error') {
    const failure = status.lastError?.type === 'ProtocolQuotaError'
      ? 'Relay storage is full. Review storage in Sync settings, then try syncing again.'
      : 'Sync needs attention. Open Sync status for details.';
    return temporary ? `${temporary} ${failure}` : failure;
  }
  if (temporary) return temporary;
  if (status.replication === 'Offline') return 'Offline. Changes will sync when the connection returns.';
  if (status.devicePersistence === 'Unknown') return 'This browser may clear local Sync storage. Keep your recovery phrase.';
  return null;
}

export function updateSyncStatus(partial: Partial<SyncStatus>) {
  if (Object.entries(partial).every(([key, value]) => Object.is(_syncStatus[key as keyof SyncStatus], value))) return;
  Object.assign(_syncStatus, partial);
  _emitSyncStatus();
}

export function resetSyncStatus() {
  for (const key of Object.keys(_syncStatus)) delete _syncStatus[key];
  Object.assign(_syncStatus, DEFAULT_SYNC_STATUS);
  _emitSyncStatus();
}

export function subscribeSyncStatus(fn: (status: SyncStatus) => void) {
  _syncStatusListeners.add(fn);
  return () => _syncStatusListeners.delete(fn);
}

export function getSyncDisplayState(syncEnabled: boolean) {
  if (!syncEnabled) return 'disabled';
  if (_syncStatus.databaseError || _syncStatus.replication === 'Error') return 'error';
  if (_syncStatus.lastError && _syncStatus.push === 'error') return 'error';
  if (_syncStatus.push === 'pending' && _syncStatus.pushStartedAt && Date.now() - _syncStatus.pushStartedAt > 8000) return 'error';
  if (_syncStatus.relay === 'unreachable' || _syncStatus.replication === 'Offline') return 'offline';
  if (_syncStatus.replication === 'Syncing' || _syncStatus.replication === 'NoRelays') return 'syncing';
  if (_syncStatus.relay === 'unknown') return 'syncing';
  if (_syncStatus.push === 'pending' || _syncStatus.pull === 'pulling') return 'syncing';
  return 'synced';
}
