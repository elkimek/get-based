// startup-maintenance.js - startup service boot and non-blocking maintenance

import { state } from './state.js';
import type { WearableConnectionSummary } from './wearables-summary-model.js';
interface MaintenanceConnectionReader {connectedAt?:unknown;accessToken?:unknown;refreshToken?:unknown;hasStoredCredentials?:unknown;lastSyncAt?:unknown}
interface SunRehydrationOperation {then(callback:(value:{rehydrated?:unknown}|null|undefined)=>unknown):{catch(handler:()=>void):unknown}}
import { migrateBiometricsToManual, hasManualData } from './wearables-manual.js';
import { syncWearableSummary } from './wearables-summary.js';
import { loadWearablesConnectModule } from './wearables-connect-loader.js';
import { preloadMitoCompoundData } from './supplement-warnings.js';
import { profileStorageKey } from './profile-storage-key.js';
import {
  getStartupSunEngineVersionRuntime,
  hasSunSessionRehydrateRuntime,
  logStartupMaintenanceRuntime,
  rehydrateStaleSunSessionsRuntime,
} from './startup-maintenance-runtime.js';
import { isPublicDemoMode } from './public-demo-mode.js';

export function runPostProfileStartupMaintenance() {
  if (isPublicDemoMode()) return;
  preloadTrackedSupplementWarnings();
  startConnectedWearableServices().catch(() => {});
  scheduleSunSessionRehydrate();
  hydrateUserLightDevicesFromPresets();
  migrateLegacyBiometrics();
  scheduleAutoImportFeedCheck();
}

function scheduleAutoImportFeedCheck() {
  // Optional, user-configured source of new PDF reports. No module load or
  // network request happens unless the active profile has a feed address.
  // The storage name mirrors AUTO_IMPORT_FEED_STORAGE_SUFFIX in auto-import-feed.js;
  // reading it here keeps the feature's modules out of the cold-load graph.
  let stored = '';
  try { stored = localStorage.getItem(profileStorageKey(state.currentProfile, 'autoImportFeedV1')) || ''; } catch (_) { return; }
  if (!stored.includes('"url":"http')) return;
  const profileId = state.currentProfile;
  setTimeout(() => {
    if (state.currentProfile !== profileId) return;
    import('./auto-import-feed-runtime.js')
      .then(({ startAutoImportFeed }) => startAutoImportFeed())
      .catch(() => {});
  }, 2500);
}

function preloadTrackedSupplementWarnings() {
  if ((state.importedData as {supplements?:{length?:unknown}|null}|null|undefined)?.supplements?.length) {
    Promise.resolve(preloadMitoCompoundData()).catch(() => {});
  }
}

function hasConnectedOAuthWearable() {
  return Object.values((state.importedData as {wearableConnections?:Record<string,MaintenanceConnectionReader|null|undefined>}|null|undefined)?.wearableConnections || {})
    .some(connection => Boolean(connection?.connectedAt
      && (connection?.accessToken || connection?.refreshToken || connection?.hasStoredCredentials)));
}

export async function startConnectedWearableServices() {
  if (isPublicDemoMode()) return false;
  if (!hasConnectedOAuthWearable()) return false;
  const connect = await loadWearablesConnectModule();
  // Start the runtime-config request before the scheduler. Its first sync
  // waits for this bounded request, preserving self-host client overrides.
  connect.loadWearableRuntimeConfig();
  connect.initWearableScheduler();
  return true;
}

function scheduleSunSessionRehydrate() {
  // Self-heal sun-session doses + safety after engine math fixes. The
  // engineVersion stamp on each session lets us detect data computed
  // under an older (buggy) version and re-run hydrate. Fires async so
  // it doesn't block init; one network call per stale session,
  // serialized inside rehydrateStaleSessions. No-op when everything is
  // already stamped at the current version.
  if ((state.importedData as {sunSessions?:{length?:unknown}|null}|null|undefined)?.sunSessions?.length && hasSunSessionRehydrateRuntime()) {
    const profileId = state.currentProfile;
    const data = state.importedData;
    setTimeout(() => {
      if (state.currentProfile !== profileId || state.importedData !== data) return;
      (rehydrateStaleSunSessionsRuntime() as SunRehydrationOperation).then(r => {
        if (r?.rehydrated) {
          // Surface in debug console only - not worth a user-facing
          // notification for a silent self-heal.
          logStartupMaintenanceRuntime('[sun] self-healed', r.rehydrated, 'session(s) under v' + getStartupSunEngineVersionRuntime());
        }
      }).catch(() => {});
    }, 1500); // give the engine modules time to settle
  }
}

function hydrateUserLightDevicesFromPresets() {
  // Round 7: backfill channelGroups / modes / coupling onto user devices
  // that pre-date the schema additions. Without this, existing Maxi UVB
  // / Trinity device records have no `modes` array, so the session-log
  // dialog can't render the mode picker for them. Idempotent - re-runs
  // are no-ops once devices carry the fields.
  // Sessions keep a device snapshot, so stale history can still be repaired
  // after the user removes the live device from their library.
  if (!(state.importedData as {lightDevices?:{length?:unknown}|null}|null|undefined)?.lightDevices?.length && !(state.importedData as {deviceSessions?:{length?:unknown}|null}|null|undefined)?.deviceSessions?.length) return;
  import('./light-devices.js')
    .then(async ({ hydrateDevicesFromPresets, rehydrateStaleDeviceSessions }) => {
      const dirty = await hydrateDevicesFromPresets();
      const sessions = await rehydrateStaleDeviceSessions();
      return { dirty, sessions };
    })
    .then(({ dirty, sessions }) => {
      if (dirty) logStartupMaintenanceRuntime('[light] hydrated user devices from preset library');
      if (sessions?.rehydrated) logStartupMaintenanceRuntime('[light] self-healed', sessions.rehydrated, 'device session(s)');
    })
    .catch(() => {});
}

function migrateLegacyBiometrics() {
  const profileId = state.currentProfile, data = state.importedData;
  const current = () => state.currentProfile === profileId && state.importedData === data;
  // Health Metrics unification (Commit 1/5): walk legacy importedData.biometrics
  // into the wearables IndexedDB with source: 'manual'. Idempotent - tagged in
  // the wearables meta store so it only runs once per profile. Old biometrics
  // data is preserved; the Edit Client modal keeps writing there during the
  // dual-write transition (cleanup lands in Commit 4).
  (migrateBiometricsToManual as (profileId:Parameters<typeof migrateBiometricsToManual>[0],biometrics:unknown)=>ReturnType<typeof migrateBiometricsToManual>)(state.currentProfile, (state.importedData as {biometrics?:unknown}|null|undefined)?.biometrics)
    .then(async () => {
      if (!current()) return;
      if (Object.keys(data.manualBodyReadings || {}).length || await hasManualData(profileId)) {
        if (!current()) return;
        try {
          const manual = await import('./wearables-manual-sync.js');
          if (!current()) return;
          await manual.catchUpManualBodyReadings(profileId);
        } catch { /* Optional mirror catch-up must not prevent the existing L2 refresh. */ }
        if (!current()) return;
      }
      // Rebuild the L2 summary on every load that has manual data - covers
      // both the first-run migration AND catching up a stale cached summary
      // after a DEFAULT_METRIC_ORDER change or bug fix. The L2 change-gate
      // (shouldWriteL2) prevents redundant writes when nothing has shifted.
      if (await hasManualData(profileId) && current()) {
        await syncWearableSummary(profileId, listStoredConnectedSources());
      }
    })
    .catch(() => { /* non-fatal; Safari can refuse IDB in some contexts */ });
}

function listStoredConnectedSources() {
  const out: Record<string,WearableConnectionSummary> = {};
  for (const [sourceId, connection] of Object.entries(
    (state.importedData as {wearableConnections?:Record<string,MaintenanceConnectionReader|null|undefined>}|null|undefined)?.wearableConnections || {},
  )) {
    if (!connection?.connectedAt) continue;
    out[sourceId] = {
      connectedSince: connection.connectedAt,
      lastSyncAt: connection.lastSyncAt || 0,
    };
  }
  return out;
}
