// sync-diagnostics-snapshot.js - Evolu row diagnostics snapshots.

import { state } from './state.js';
import { getDeltaCutoverReadiness, getDeltaTelemetry } from './sync-delta.js';
import { getSyncRelay } from './sync-environment.js';
import { parseSyncPayload } from './sync-payload-codec.js';
import { logSyncEvent } from './sync-state.js';
import {
  currentDiagnosticAppOwner,
  currentDiagnosticEvolu,
  currentDiagnosticProfileQuery,
  currentDiagnosticPulling,
  currentDiagnosticSubscriptionFireCount,
  currentDiagnosticSyncEnabled,
  currentDiagnosticSyncing,
  currentDiagnosticTombstoneQuery,
} from './sync-diagnostics-context.js';

export interface EvoluDiagnosticRow {
  profileId: unknown;
  profileIdSource: string;
  syncedAt: unknown;
  syncedAtMs: number;
  sun: number;
  dev: number;
  format: string;
  isDeleted: boolean;
  bytes: number | undefined;
}
export interface EvoluDiagnostics {
  syncEnabled: boolean;
  relay: string;
  ownerId: string | null;
  mnemonicConfigured: boolean;
  rows: EvoluDiagnosticRow[];
  rowParseFailureCount: number;
  rowsReadFailed: boolean;
  activeProfileId: string | null;
  activeImported: { sunSessions: number; lightDevices: number };
  deltaTelemetry?: ReturnType<typeof getDeltaTelemetry>;
  cutoverReadiness?: ReturnType<typeof getDeltaCutoverReadiness> | null;
}

export function _syncDiag() {
  const evolu = currentDiagnosticEvolu();
  const profileQuery = currentDiagnosticProfileQuery();
  const appOwner = currentDiagnosticAppOwner();
  const info: {
    enabled: boolean; evoluReady: boolean; relay: string; mnemonic: string | null;
    subscriptionFires: number; syncing: boolean; pulling: boolean;
    evoluRows?: { profileId: unknown; syncedAt: unknown; dataSize: number }[];
    localTimestamps?: { key: string; ts: number; date: string }[];
  } = {
    enabled: currentDiagnosticSyncEnabled(),
    evoluReady: !!evolu,
    relay: getSyncRelay(),
    mnemonic: appOwner?.mnemonic ? '<set>' : null,
    subscriptionFires: currentDiagnosticSubscriptionFireCount(),
    syncing: currentDiagnosticSyncing(),
    pulling: currentDiagnosticPulling(),
  };
  if (evolu && profileQuery) {
    const rows = evolu.getQueryRows(profileQuery);
    info.evoluRows = (rows || []).map(r => ({
      profileId: r.profileId,
      syncedAt: r.syncedAt,
      dataSize: (r.dataJson as { length?: number } | null | undefined)?.length ?? 0,
    }));
  }
  const tsList: { key: string; ts: number; date: string }[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.endsWith('-sync-ts')) {
      const ts = parseInt(localStorage.getItem(key) || '', 10);
      const parsedDate = Number.isFinite(ts) ? new Date(ts) : null;
      const valid = parsedDate !== null && Number.isFinite(parsedDate.getTime());
      tsList.push({ key, ts: valid ? ts : 0, date: valid ? parsedDate.toISOString() : 'invalid' });
    }
  }
  info.localTimestamps = tsList;
  return info;
}

// Snapshot Evolu's current state for the in-popover Diagnose button. Used
// when push/pull behave correctly per-device but cross-device convergence
// stalls - usually a mnemonic mismatch (different Evolu owners, so devices
// can't see each other's rows) or stale-row replication (relay has the
// data, this device's local Evolu DB hasn't pulled it down yet).
export async function getEvoluDiagnostics() {
  const evolu = currentDiagnosticEvolu();
  const profileQuery = currentDiagnosticProfileQuery();
  const tombstoneQuery = currentDiagnosticTombstoneQuery();
  const appOwner = currentDiagnosticAppOwner();
  const out: EvoluDiagnostics = {
    syncEnabled: currentDiagnosticSyncEnabled(),
    relay: getSyncRelay(),
    ownerId: appOwner?.id ? String(appOwner.id).slice(0, 12) + '…' : null,
    mnemonicConfigured: !!appOwner?.mnemonic,
    rows: ([]),
    rowParseFailureCount: 0,
    rowsReadFailed: false,
    activeProfileId: state.currentProfile,
    activeImported: { sunSessions: 0, lightDevices: 0 },
  };
  try {
    const liveRows = (evolu && profileQuery) ? evolu.getQueryRows(profileQuery) : [];
    const tombstoneRows = (evolu && tombstoneQuery) ? evolu.getQueryRows(tombstoneQuery) : [];
    const rows = [
      ...(liveRows || []).map(r => ({ ...r, isDeleted: false })),
      ...(tombstoneRows || []).map(r => ({ ...r, isDeleted: true })),
    ];
    for (const row of rows) {
      let sun = 0, dev = 0, payloadProfileId: unknown = null, format = 'plain';
      try {
        // parseSyncPayload routes plain JSON + the v1.6.4 GZ envelope.
        // Without it the new compressed rows would render as 0/0 + ? in
        // the diagnose modal (raw JSON.parse on `GZ|v1|<base64>` throws).
        if (typeof row.dataJson === 'string' && row.dataJson.startsWith('GZ|v1|')) format = 'gz';
        const parsed = await parseSyncPayload((row.dataJson || '{}') as string);
        const imp = (parsed?.importedData || parsed) as Record<string, unknown>;
        sun = Array.isArray(imp?.sunSessions) ? imp.sunSessions.length : 0;
        dev = Array.isArray(imp?.lightDevices) ? imp.lightDevices.length : 0;
        // Fallback when the row's profileId column is empty (seen in the
        // wild on cross-device replication of older inserts) - read it
        // from the payload's nested profile object.
        payloadProfileId = (parsed?.profile as { id?: unknown } | null | undefined)?.id || null;
      } catch {
        // v1.7.15 audit fix: previously silent. The diagnose modal would
        // render the row as 0/0 - indistinguishable from a real empty row.
        // Record only a fixed status and bounded count: parser messages can
        // quote malformed payload content and must not enter support output.
        format = 'invalid';
        out.rowParseFailureCount++;
        logSyncEvent('skip', 'Diagnose row parse failed');
      }
      out.rows.push({
        profileId: row.profileId || payloadProfileId,
        profileIdSource: row.profileId ? 'column' : (payloadProfileId ? 'payload' : 'missing'),
        syncedAt: row.syncedAt,
        syncedAtMs: (() => {
          const parsedMs = row.syncedAt ? new Date(row.syncedAt as string).getTime() : 0;
          return Number.isFinite(parsedMs) ? parsedMs : 0;
        })(),
        sun, dev, format,
        isDeleted: !!row.isDeleted,
        bytes: ((row.dataJson || '') as { length?: number }).length,
      });
    }
  } catch {
    out.rowsReadFailed = true;
    logSyncEvent('skip', 'Diagnose row query failed');
  }
  // What's actually in this device's active state right now.
  out.activeImported.sunSessions = Array.isArray(state.importedData?.sunSessions) ? state.importedData.sunSessions.length : 0;
  out.activeImported.lightDevices = Array.isArray(state.importedData?.lightDevices) ? state.importedData.lightDevices.length : 0;
  // Phase 1 dual-write health for the active profile. Surfaces (a) recent
  // push payload sizes (blob vs delta) so we can confirm the per-row
  // datapath is shipping a small fraction of the blob (Phase 2 cutover
  // gate), and (b) per-array row counts seen by the pull side (cross-
  // device replication gauge).
  out.deltaTelemetry = state.currentProfile ? getDeltaTelemetry(state.currentProfile) : null;
  // Phase 2 cutover readiness - per-surface gap analysis. Surfaces in
  // 'missing-rows' state would silently lose data on Phase 2 flip; the
  // modal renders the full table so any blocker is visible.
  out.cutoverReadiness = state.currentProfile ? getDeltaCutoverReadiness(state.currentProfile, state.importedData) : null;
  return out;
}
