import {compareSyncRows} from './sync-conflict-order.js';
import type {DeltaItemRow, DeltaImportedData} from './sync-delta-row-codec.js';
import type {ScalarVersion} from './sync-scalar-snapshot.js';
import {getAt, setAt} from './data-merge.js';
import {recordPullDeltaSurface} from './sync-delta-pull-snapshot.js';
import {decodeRowPayload} from './sync-delta-row-codec.js';
import {reconcileGeneticsSnpState} from './genetics-snp-lifecycle.js';
import {mergeGeneticsMetadata, geneticsRecordTime, mergeGeneticsLifecycle} from './genetics-lifecycle.js';
import {readScalarVersion, scalarValue, scalarValueHash} from './sync-scalar-snapshot.js';

function agentAccessRevokedAt(value: unknown): number {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 0;
  const revokedAt = Number((value as { revokedAt?: unknown }).revokedAt);
  return Number.isFinite(revokedAt) && revokedAt > 0 ? revokedAt : 0;
}

function agentAccessCreatedAt(value: unknown): number {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 0;
  const record = value as { credentialCreatedAt?: unknown; createdAt?: unknown };
  const credentialCreatedAt = Number(record.credentialCreatedAt);
  const createdAt = Number(record.createdAt);
  const a = Number.isFinite(credentialCreatedAt) && credentialCreatedAt > 0 ? credentialCreatedAt : 0;
  const b = Number.isFinite(createdAt) && createdAt > 0 ? createdAt : 0;
  return Math.max(a, b);
}

export async function mergeScalarRowsIntoImported(
  imported: DeltaImportedData, arrayName: string, arrRows: readonly DeltaItemRow[],
  options: {hasBaseline?: boolean | undefined; baselineSyncedAt?: number | undefined;
    clockedBaseline?: boolean; baselineValue?: unknown; profileId?: string | undefined; localValue?: unknown; hasLocal?: boolean;
    onVersion?: (version: ScalarVersion) => void} = {},
) {
  let live = 0, tombs = 0;
  let chosen: {v?: unknown} | null = null;
  const geneticsCandidates: unknown[] = [];
  const agentAccessCandidates: unknown[] = [];
  let chosenRow: DeltaItemRow | null = null;
  let tombRow: DeltaItemRow | null = null;
  for (const row of arrRows) {
    if (row.itemId !== arrayName) continue;
    if (row.isDeleted) {
      tombs++;
      if (!tombRow || compareSyncRows(row, tombRow) > 0) tombRow = row;
      continue;
    }
    try {
      const parsed = await decodeRowPayload(row) as {v?: unknown} | null;
      if (!parsed || !Object.hasOwn(parsed, 'v')) continue;
      live++;
      if (arrayName === 'genetics') geneticsCandidates.push(parsed.v);
      if (arrayName === 'agentAccess') agentAccessCandidates.push(parsed.v);
      if (!chosenRow || compareSyncRows(row, chosenRow) > 0) { chosen = parsed; chosenRow = row; }
    } catch { /* Malformed rows cannot replace valid data. */ }
  }
  let selected: {value: unknown; clock: number} | null = null;
  const tombClock = tombRow ? (Date.parse(String(tombRow.syncedAt || '')) || 0) : 0;
  const chosenClock = chosenRow ? (Date.parse(String(chosenRow.syncedAt || '')) || 0) : 0;
  const deleted = !!tombRow && tombClock > 0 && (!chosenRow || compareSyncRows(tombRow, chosenRow) > 0);
  if (deleted || chosen) selected = {value: deleted ? null : chosen!.v,
    clock: deleted ? tombClock : chosenClock};
  const baselineAt = options.hasBaseline ? options.baselineSyncedAt || 0 : 0;
  if (options.hasBaseline && baselineAt > 0 && baselineAt >= (selected?.clock || 0)) {
    selected = {value: options.clockedBaseline ? options.baselineValue : getAt(imported, arrayName), clock: baselineAt};
  }
  // Successful local edits can precede both query subscriptions. Preserve only
  // the exact durably committed value, never an unrelated unsaved draft.
  const local = options.profileId ? readScalarVersion(options.profileId, arrayName) : null;
  if (options.hasLocal && local && local.hash === scalarValueHash(arrayName, options.localValue) && local.clock > (selected?.clock || 0)) {
    selected = {value: scalarValue(arrayName, options.localValue), clock: local.clock};
  }
  const stampedGenetics = (value: unknown) => geneticsRecordTime(value) > 0 || !!value && typeof value === 'object' && geneticsRecordTime((value as {mtdna?: unknown}).mtdna) > 0;
  const semanticGenetics = arrayName === 'genetics' && (stampedGenetics(imported.genetics) || geneticsCandidates.some(stampedGenetics) || Object.keys(mergeGeneticsLifecycle(imported.geneticsLifecycle, null)).length > 0);
  if (selected || semanticGenetics) {
    // Transport clocks protect ordinary scalar edits. Genetics also retains its
    // independent record/generation histories across older transport envelopes.
    let value = semanticGenetics
      ? [...geneticsCandidates, ...(selected ? [selected.value] : [])].reduce<Record<string, unknown>>((previous, candidate) => mergeGeneticsMetadata(previous, candidate, imported.geneticsLifecycle), mergeGeneticsMetadata(imported.genetics, imported.genetics, imported.geneticsLifecycle))
      : selected!.value;
    if (arrayName === 'agentAccess') {
      // A newer revocation tombstone must never be resurrected by an older restored credential
      // pushed with a fresher transport syncedAt timestamp.
      const allCandidates = [
        ...agentAccessCandidates,
        ...(selected ? [selected.value] : []),
        ...(options.hasLocal ? [options.localValue] : []),
        imported.agentAccess,
      ];
      let latestRevocation: unknown = null;
      let latestRevokedAt = 0;
      for (const candidate of allCandidates) {
        const revokedAt = agentAccessRevokedAt(candidate);
        if (revokedAt > latestRevokedAt) {
          latestRevokedAt = revokedAt;
          latestRevocation = candidate;
        }
      }
      if (latestRevokedAt > 0 && value && typeof value === 'object' && !Array.isArray(value)
        && (value as { enabled?: unknown }).enabled === true
        && agentAccessCreatedAt(value) <= latestRevokedAt) {
        value = latestRevocation;
      }
    }
    if (arrayName === 'genetics' && imported.genetics?.snps && typeof imported.genetics.snps === 'object') {
      const snps = imported.genetics.snps;
      value = value && typeof value === 'object' ? {...value, snps} : {snps};
    }
    setAt(imported, arrayName, value);
    if (selected && selected.clock > 0) {
      const versionValue = arrayName === 'agentAccess' ? value : selected.value;
      options.onVersion?.({clock: selected.clock, hash: scalarValueHash(arrayName, versionValue)});
    }
  }
  if (arrayName === 'genetics') reconcileGeneticsSnpState(imported);
  if (arrRows.length) recordPullDeltaSurface(arrayName, {live, tombstones: tombs});
}
