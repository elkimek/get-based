import {PROFILE_METADATA_SURFACE} from './sync-profile-metadata.js';
import { createDeltaQueryAccess } from './sync-delta-observability-context.js';
import type { DeltaQueryOptions } from './sync-delta-observability-context.js';
import type { DeltaItemRow, DeltaImportedData } from './sync-delta-row-codec.js';
// sync-delta-merge.js - Pull-side per-row delta merge overlay.

import { resetPullDeltaSnapshot } from './sync-delta-pull-snapshot.js';
import { DELTA_ARRAYS, DELTA_MAPS, DELTA_SCALARS } from './sync-delta-surfaces.js';
import { getAt } from './data-merge.js';
import { profileDataValuesEqual } from './profile-data-writes.js';
import { decodeRowPayload } from './sync-delta-row-codec.js';
import { _djb2 } from './sync-delta-id.js';
import {scalarValueHash, readScalarVersion, writeScalarVersion} from './sync-scalar-snapshot.js';
import type {ScalarVersions} from './sync-scalar-snapshot.js';
import { _readDeltaSnapshot, _writeDeltaSnapshot, writeArrayVersions } from './sync-delta-snapshot.js';
import type { PulledArrayVersions } from './sync-delta-snapshot.js';
import { DELTA_ARRAY_CONFIG, DELTA_MAP_CONFIG } from './sync-delta-surface-config.js';
import { mergeArrayRowsIntoImported } from './sync-delta-array-merge.js';
import { mergeMapRowsIntoImported } from './sync-delta-map-merge.js';
import { mergeScalarRowsIntoImported } from './sync-delta-scalar-merge.js';
import { packLabPanelRows } from './lab-panel-identity.js';
import type { LabEntryDraft } from './lab-entry.js';
import { reconcileGeneticsSnpState } from './genetics-snp-lifecycle.js';

const mergeQueryAccess = createDeltaQueryAccess();
export type PulledMapSnapshots = Record<string, Record<string, {key?: string; hash: string | null}>>;

export function configureSyncDeltaMerge({ getEvolu, getItemRowQuery }: DeltaQueryOptions = {}) {
  mergeQueryAccess.configure({ getEvolu, getItemRowQuery });
}

function _currentEvolu() {
  return mergeQueryAccess.currentEvolu();
}

function _currentItemRowQuery() {
  return mergeQueryAccess.currentItemRowQuery();
}

/** Only the exact row value that survived durable pull persistence is a receipt. */
export function acknowledgePulledArrayVersions(profileId: string, committed: DeltaImportedData, versions: PulledArrayVersions = {}) {
  for (const [arrayName, candidates] of Object.entries(versions)) {
    const stored = getAt(committed, arrayName);
    if (!Array.isArray(stored)) continue;
    const items = arrayName === 'entries' ? packLabPanelRows(stored as LabEntryDraft[]) : stored;
    const itemIdFn = DELTA_ARRAY_CONFIG[arrayName]?.itemIdFn
      ?? ((item: {id?: unknown}) => typeof item?.id === 'string' ? item.id : null);
    const matching = Object.fromEntries(items.flatMap(item => {
      const id = itemIdFn(item), version = id ? candidates[id] : null;
      return id && version?.hash === _djb2(JSON.stringify(item)) ? [[id, version]] : [];
    }));
    const presentIds = new Set(items.map(itemIdFn));
    for (const [id, version] of Object.entries(candidates)) {
      if (version.hash === null && !presentIds.has(id)) matching[id] = version;
    }
    writeArrayVersions(profileId, arrayName, matching);
  }
}

/** Receiving a committed map value must not republish it on the next reload.
 * Acknowledgement is limited to captured rows that survived persistence. */
export function acknowledgePulledMapSnapshots(profileId: string, committed: DeltaImportedData, observedAt: number, snapshots: PulledMapSnapshots = {}) {
  for (const [surface, values] of Object.entries(snapshots)) {
    if (!DELTA_MAPS.includes(surface)) continue;
    const map = getAt(committed, surface);
    if (!map || typeof map !== 'object' || Array.isArray(map)) continue;
    const previous = _readDeltaSnapshot(profileId, surface), next = {...previous};
    const keyId = DELTA_MAP_CONFIG[surface]?.keyIdFn ?? ((key: string) => key);
    for (const [id, value] of Object.entries(values)) {
      if (value.hash === null) {
        if (!Object.keys(map).some(key => keyId(key) === id)) delete next[id];
      } else if (value.key && Object.hasOwn(map, value.key) && value.hash === _djb2(JSON.stringify({k: value.key, v: (map as Record<string, unknown>)[value.key]}))) next[id] = value.hash;
    }
    if (!profileDataValuesEqual(previous, next)) _writeDeltaSnapshot(profileId, surface, next, observedAt);
  }
}

/** A durable pull also acknowledges a scalar's value. Without this, a device
 * which only received that value mistakes it for a local edit on its next
 * unrelated save. Never acknowledge a local edit that differs from the actual
 * row, or advance a snapshot before the profile write has succeeded. */
export async function acknowledgePulledScalarSnapshots(profileId: string, committed: DeltaImportedData, observedAt: number, versions?: ScalarVersions) {
  if (versions) {
    for (const [field, version] of Object.entries(versions)) {
      if (scalarValueHash(field, getAt(committed, field)) !== version.hash || (readScalarVersion(profileId, field)?.clock || 0) > version.clock) continue;
      if (!writeScalarVersion(profileId, field, version)) continue;
      const previous = _readDeltaSnapshot(profileId, field);
      if (version.hash ? previous[field] !== version.hash : Object.keys(previous).length > 0) {
        _writeDeltaSnapshot(profileId, field, version.hash ? {[field]: version.hash} : {}, observedAt);
      }
    }
    return;
  }
  const evolu = _currentEvolu(), query = _currentItemRowQuery();
  if (!evolu || !query) return;
  const rows = evolu.getQueryRows(query) || [];
  for (const scalarName of DELTA_SCALARS) {
    const matching = rows.filter(row => row?.profileId === profileId && row.arrayName === scalarName && row.itemId === scalarName);
    const canonical = matching.slice().sort((a, b) => (Date.parse(String(b.syncedAt || '')) || 0) - (Date.parse(String(a.syncedAt || '')) || 0)
      || Number(!!b.isDeleted) - Number(!!a.isDeleted))[0];
    if (!canonical || !canonical.syncedAt) continue;
    let value = getAt(committed, scalarName);
    if (scalarName === 'genetics' && value && typeof value === 'object' && !Array.isArray(value)) {
      const { snps: _snps, ...metadata } = value as Record<string, unknown>;
      value = metadata;
    }
    if (canonical.isDeleted) {
      if (value === null || value === undefined || value === '') {
        const clock = Date.parse(String(canonical.syncedAt));
        if (clock > 0) writeScalarVersion(profileId, scalarName, {clock, hash: null});
        _writeDeltaSnapshot(profileId, scalarName, {}, observedAt);
      }
      continue;
    }
    try {
      const payload = await decodeRowPayload(canonical) as { v?: unknown } | null;
      if (!payload || !Object.hasOwn(payload, 'v') || !profileDataValuesEqual(payload.v, value)) continue;
      const clock = Date.parse(String(canonical.syncedAt));
      if (clock > 0) writeScalarVersion(profileId, scalarName, {clock, hash: scalarValueHash(scalarName, value)});
      _writeDeltaSnapshot(profileId, scalarName, { [scalarName]: _djb2(JSON.stringify({ v: value })) }, observedAt);
    } catch { /* Invalid/incomplete rows remain eligible for a later push. */ }
  }
}

// Pull-side row overlay. A newer canonical profile blob can bound stale
// array tombstones left in an old replica after compaction.
export async function _mergeItemRowsIntoImported<Data extends DeltaImportedData>(
  profileId: unknown, imported: Data,
  options: { baselineImported?: unknown; baselineSyncedAt?: number | undefined; scalarClocks?: Record<string, number> | undefined; localImported?: unknown; scalarVersions?: ScalarVersions; arrayVersions?: PulledArrayVersions; mapSnapshots?: PulledMapSnapshots } = {},
): Promise<Data> {
  const evolu = _currentEvolu();
  const itemRowQuery = _currentItemRowQuery();
  if (!evolu || !itemRowQuery) return imported;
  const rows = evolu.getQueryRows(itemRowQuery) || [];
  const byArray = new Map<string | undefined, DeltaItemRow[]>();
  for (const row of rows) {
    if (!row || row.profileId !== profileId) continue;
    if (!byArray.has(row.arrayName)) byArray.set(row.arrayName, []);
    byArray.get(row.arrayName)!.push(row);
  }
  // Reset the pull-side telemetry snapshot for this merge — only keep
  // counts for arrays still present in the relay's row set so a profile
  // switch doesn't carry stale counts forward.
  resetPullDeltaSnapshot(profileId);
  const captureMapValue = (surface: string) => ({
    onValue: (id: string, value: { key?: string; hash: string | null }) => {
      if (options.mapSnapshots) (options.mapSnapshots[surface] ??= Object.create(null))[id] = value;
    },
  });
  const _DELTA_ARRAYS_SET = new Set<string>(DELTA_ARRAYS);
  const _DELTA_MAPS_SET = new Set(DELTA_MAPS);
  const _DELTA_SCALARS_SET = new Set(DELTA_SCALARS);
  // Lifecycle state precedes transport deletes and metadata, independently of
  // relay scan order. A final reconciliation also covers metadata-only rows.
  const lifecycle = byArray.get('geneticsLifecycle');
  if (lifecycle) await mergeMapRowsIntoImported(imported, 'geneticsLifecycle', lifecycle, captureMapValue('geneticsLifecycle'));
  const snpHistory = byArray.get('geneticsSnpTombstones');
  if (snpHistory) await mergeMapRowsIntoImported(imported, 'geneticsSnpTombstones', snpHistory, captureMapValue('geneticsSnpTombstones'));
  for (const [arrayName, arrRows] of byArray) {
    if (arrayName === 'geneticsSnpTombstones' || arrayName === 'geneticsLifecycle') continue;
    if (_DELTA_SCALARS_SET.has(arrayName!) || arrayName === PROFILE_METADATA_SURFACE) continue;
    if (_DELTA_MAPS_SET.has(arrayName!)) {
      await mergeMapRowsIntoImported(imported, arrayName!, arrRows, captureMapValue(arrayName!));
      continue;
    }
    if (!arrayName || !_DELTA_ARRAYS_SET.has(arrayName)) continue;
    const baselineItems = options.baselineImported
      ? getAt(options.baselineImported, arrayName)
      : null;
    const localItems = getAt(options.localImported, arrayName);
    await mergeArrayRowsIntoImported(imported, arrayName!, arrRows, {
      profileId: typeof profileId === 'string' ? profileId : undefined,
      baselineItems: Array.isArray(baselineItems) ? baselineItems : [],
      localItems: Array.isArray(localItems) ? localItems : [],
      baselineSyncedAt: options.baselineSyncedAt,
      onVersion: (id, version) => {
        if (options.arrayVersions) (options.arrayVersions[arrayName!] ??= Object.create(null))[id] = version;
      },
    });
  }
  for (const field of DELTA_SCALARS) {
    const baselineValue = getAt(options.baselineImported, field);
    await mergeScalarRowsIntoImported(imported, field, byArray.get(field) || [], {
      hasBaseline: baselineValue !== undefined,
      baselineSyncedAt: options.scalarClocks ? options.scalarClocks[field] || 0 : options.baselineSyncedAt,
      clockedBaseline: options.scalarClocks !== undefined, baselineValue,
      profileId: typeof profileId === 'string' ? profileId : undefined,
      localValue: getAt(options.localImported, field), hasLocal: !!options.localImported,
      onVersion: version => {if (options.scalarVersions) options.scalarVersions[field] = version;},
    });
  }
  reconcileGeneticsSnpState(imported); return imported;
}
