// sync-configure.js - Dependency wiring for the sync subsystem.

import { showNotification, isDebugMode } from './utils.js';
import { saveImportedData } from './data.js';
import {
  createDefaultProfileData, getProfiles, loadProfile, migrateProfileData, saveProfiles,
} from './profile.js';
import { withProfileListLock } from './profile-list-store.js';
import { configureRelayHealth } from './sync-relay-health.js';
import { logSyncEvent, updateSyncStatus } from './sync-state.js';
import { isSyncConfigured, isSyncEnabled, SYNC_STORAGE_KEY } from './sync-settings-state.js';
import { configureSyncDelta } from './sync-delta.js';
import { configureSyncTombstones, deleteProfileFromRelay } from './sync-tombstones.js';
import { buildDefaultSyncMessengerContext, configureSyncMessenger, configureSyncMessengerContextPreparation } from './sync-messenger.js';
import { buildWearableSeriesSection, getAgentWearableSeriesDays } from './lab-context-wearables.js';
import { loadLabContextBuilder } from './lab-context-loader.js';
import { checkRelayConnection, getSyncRelay } from './sync-environment.js';
import {
  configureSyncIdentity, resetLocalSyncHistoryForRelayRebuild, restoreFromMnemonic,
} from './sync-identity.js';
import { configureSyncDiagnostics } from './sync-diagnostics-context.js';
import { bindSyncUIStatusUpdates, configureSyncUI, initSyncUIDelegates } from './sync-ui.js';
import { configureSyncDiagnoseUI, showSyncDiagnose } from './sync-diagnose-ui.js';
import {
  configureSyncActions, forceResendCurrentProfile,
  pushDirtyProfiles, pushProfilesById, syncNow,
} from './sync-actions.js';
import { bindSyncSaveHookEvents, configureSyncSaveHooks } from './sync-save-hooks.js';
import { configureSyncPush, isSyncPushInFlight, pushProfile } from './sync-push.js';
import { configureSyncPayload } from './sync-payload.js';
import { stageBackupRestorePending } from './sync-backup-restore-state.js';
import { configureSyncRecovery } from './sync-recovery.js';
import { configureSyncInit } from './sync-init.js';
import { isSyncRebroadcastSettling } from './sync-pull-rebroadcast.js';
import { configureSyncReconcile, reconcileLocalStorageWithEvolu } from './sync-reconcile.js';
import {
  disablePhase2Cutover, enablePhase2Cutover, isPhase2CutoverEnabled,
} from './sync-cutover.js';
import {
  configureSyncPull, forcePull as _forcePull, isSyncPulling, onSyncReceived,
} from './sync-pull.js';
import {
  configureSyncSubscriptions, getSyncSubscriptionFireCount,
} from './sync-subscriptions.js';
import { cleanStorage, configureSyncStorageCleanup } from './sync-storage-cleanup.js';
import {
  getSyncAppOwner, getSyncAppOwnerError, getSyncEvolu, getSyncItemRowQuery,
  getSyncProfileQuery, getSyncTombstoneQuery, isSyncEvoluReady,
} from './sync-runtime.js';

function dbg(...args: unknown[]) { if (isDebugMode()) console.log('[sync]', ...args); }

export function configureSyncModules({ enableSync }: {
  enableSync?: NonNullable<Parameters<typeof configureSyncDiagnoseUI>[0]>['enableSync'];
} = {}) {
  configureSyncPayload({ getProfiles });
  configureSyncStorageCleanup({ saveImportedData });

  configureRelayHealth({
    getAppOwner: getSyncAppOwner,
    getSyncRelay,
    isOwnerProvisional: () => localStorage.getItem(SYNC_STORAGE_KEY) !== 'true',
    onQuotaThreshold(q) {
      if (q.level === 'red') {
        logSyncEvent('skip', `Relay storage ${q.pct}% — pushes will start failing soon; reduce storage`);
        try { showNotification(`Relay storage is ${q.pct}% full. Open Sync status and choose Reduce storage so new updates are not rejected.`, 'error'); } catch {}
      } else {
        try { showNotification(`Relay storage is ${q.pct}% full. Open Sync status and choose Reduce storage when all devices are up to date.`, 'warning'); } catch {}
      }
    },
  });

  configureSyncDelta({
    getEvolu: getSyncEvolu,
    getItemRowQuery: getSyncItemRowQuery,
  });

  configureSyncPush({
    getEvolu: getSyncEvolu,
    getProfileQuery: getSyncProfileQuery,
    isSyncEnabled,
    isPhase2CutoverEnabled,
    disablePhase2Cutover,
    debug: dbg,
    getProfiles,
  });

  configureSyncPull({
    getEvolu: getSyncEvolu,
    getProfileQuery: getSyncProfileQuery,
    isSyncPushInFlight,
    isSyncEnabled,
    pushProfile,
    pushDirtyProfiles,
    pushProfilesById,
    getProfiles,
    deleteProfileFromRelay,
    debug: dbg,
  });

  configureSyncSubscriptions({
    isSyncing: isSyncPushInFlight,
    isPulling: isSyncPulling,
    isSyncEnabled,
    isStartupSettling: isSyncRebroadcastSettling,
    onSyncReceived,
    checkRelayConnection,
    updateSyncStatus,
    debug: dbg,
  });

  configureSyncTombstones({
    getEvolu: getSyncEvolu,
    getProfileQuery: getSyncProfileQuery,
    getTombstoneQuery: getSyncTombstoneQuery,
    isSyncEnabled,
    pushProfile,
    debug: dbg,
    getProfiles,
    saveProfiles: (saveProfiles as NonNullable<NonNullable<Parameters<typeof configureSyncTombstones>[0]>['saveProfiles']>),
    withProfileListLock: (withProfileListLock as NonNullable<NonNullable<Parameters<typeof configureSyncTombstones>[0]>['withProfileListLock']>),
    loadProfile,
  });

  configureSyncMessenger({
    getSyncRelay,
    getAppOwner: getSyncAppOwner,
    debug: dbg,
    buildLabContext: buildDefaultSyncMessengerContext,
    buildWearableSeriesSection,
    getAgentWearableSeriesDays,
    getProfiles,
  });

  configureSyncMessengerContextPreparation(loadLabContextBuilder);

  configureSyncIdentity({
    getAppOwner: getSyncAppOwner,
    getAppOwnerError: getSyncAppOwnerError,
    getEvolu: getSyncEvolu,
    seedLocalProfiles: async options => stageBackupRestorePending(getProfiles().map(profile => profile.id), options),
  });

  configureSyncDiagnostics({
    getEvolu: getSyncEvolu,
    getProfileQuery: getSyncProfileQuery,
    getTombstoneQuery: getSyncTombstoneQuery,
    getAppOwner: getSyncAppOwner,
    isSyncEnabled,
    getSubscriptionFireCount: getSyncSubscriptionFireCount,
    isSyncing: isSyncPushInFlight,
    isPulling: isSyncPulling,
  });

  configureSyncUI({
    isSyncEnabled,
    syncNow,
    forceResendCurrentProfile,
    cleanStorage,
    checkRelayConnection,
    showSyncDiagnose,
  });
  initSyncUIDelegates();
  bindSyncUIStatusUpdates();

  configureSyncDiagnoseUI({
    enableSync,
    restoreFromMnemonic,
    isSyncEnabled,
    pushProfile,
    enablePhase2Cutover,
    disablePhase2Cutover,
    isPhase2CutoverEnabled,
  });

  configureSyncActions({
    pushProfile,
    forcePull: _forcePull,
    isSyncEnabled,
    isEvoluReady: isSyncEvoluReady,
    isSyncing: isSyncPushInFlight,
    resetLocalSyncHistoryForRelayRebuild,
    getProfiles,
    createDefaultProfileData,
  });

  configureSyncSaveHooks({
    pushProfile,
    isSyncEnabled,
    isSyncConfigured,
    isEvoluReady: isSyncEvoluReady,
    isSyncing: isSyncPushInFlight,
    createDefaultProfileData,
    migrateProfileData,
    getProfiles,
  });
  bindSyncSaveHookEvents();

  configureSyncRecovery({
    isSyncEnabled,
    isEvoluReady: isSyncEvoluReady,
    syncNow,
    debug: dbg,
    notify: (...args: Parameters<typeof showNotification>) => {
      try { showNotification(...args); } catch {}
    },
  });

  configureSyncReconcile({
    getEvolu: getSyncEvolu,
    getProfileQuery: getSyncProfileQuery,
    isSyncEnabled,
    pushProfile,
    debug: dbg,
    getProfiles,
  });

  configureSyncInit({
    reconcileLocalStorageWithEvolu,
    forcePull: _forcePull,
    isSyncPulling,
  });
}
