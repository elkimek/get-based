// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { state } from '../js/state.js';
import { mergeScalarRowsIntoImported } from '../js/sync-delta-scalar-merge.js';
import { mergeMapRowsIntoImported } from '../js/sync-delta-map-merge.js';
import { _planArrayDelta } from '../js/sync-delta-array-planner.js';
import { _planKeyedMapDelta } from '../js/sync-delta-map-planner.js';
import { _mergeItemRowsIntoImported, acknowledgePulledScalarSnapshots } from '../js/sync-delta-merge.js';
import { _applyArrayDelta, configureSyncDelta } from '../js/sync-delta.js';
import { _readDeltaSnapshot, _writeDeltaSnapshot, enablePhase2CutoverFlag, isPhase2CutoverEnabled } from '../js/sync-delta-snapshot.js';
import { configureSyncTombstones, deleteProfileFromRelay, applyPendingTombstone } from '../js/sync-tombstones.js';
import { configureSyncPush, pushProfile } from '../js/sync-push.js';
import { isMalformedPulledImportedData } from '../js/sync-pull-merge.js';
import { createPulledAISettingsSelection, selectPulledAISettings } from '../js/sync-pull.js';
import { applyDisplayPrefs } from '../js/sync-apply.js';
import { collectChatData } from '../js/sync-payload-collectors.js';
import { normalizeSyncRelayUrl, getSyncRelay, getSyncRelayError, setSyncRelay, checkRelayConnection } from '../js/sync-environment.js';
import { configureSyncMessenger, queueMessengerRevocation } from '../js/sync-messenger.js';
import { initSync } from '../js/sync-init.js';
import { getSyncAppOwnerError, setSyncAppOwnerError } from '../js/sync-runtime.js';
import { setSyncEnabled } from '../js/sync-settings-state.js';
import { resolveRelaySelfServiceUrl } from '../js/sync-relay-self-service.js';
import { configureRelayHealth, compactOwnerSelfServe, getRelayQuotaEstimate, notePushCommitted, verifyPushLanded } from '../js/sync-relay-health.js';
import { createEvolu8IdentityVault } from '../js/sync-evolu8-identity-vault.js';
import { isSyncDisableCleanupKey, clearSyncDisableStorage } from '../js/sync-disable-cleanup.js';
import { configureSyncActions, prepareRelayCompaction } from '../js/sync-actions.js';
import { configureSyncReconcile, reconcileLocalStorageWithEvolu } from '../js/sync-reconcile.js';
import { createSyncSaveHooks } from '../js/sync-save-hooks-core.js';
import { bindSyncSubscriptions, clearSyncSubscriptionTimers, configureSyncSubscriptions, startRelayProbe } from '../js/sync-subscriptions.js';
import { clearSyncRebroadcastTimers, finishSyncRebroadcastSettling, maybeScheduleRebroadcast } from '../js/sync-pull-rebroadcast.js';
import { getChatDataLocalLockRemainingMs, markChatDataLocal } from '../js/sync-chat-local-state.js';
import { createEvolu8Candidate } from '../js/sync-evolu8-candidate.js';
import { getSyncStatus, logSyncEvent, resetSyncStatus, subscribeSyncStatus, updateSyncStatus } from '../js/sync-state.js';
import { _syncDiag, getEvoluDiagnostics } from '../js/sync-diagnostics-snapshot.js';
import { configureSyncDiagnostics } from '../js/sync-diagnostics-context.js';
import { _evoluDiagnosticsText } from '../js/sync-diagnostics-text.js';
import { projectSyncDiagnose } from '../js/sync-diagnose-projector.js';
import { configureSyncUI, copySyncEvents, renderSyncIndicator, toggleSyncDetail } from '../js/sync-ui.js';
import { disposeSyncSettings, mountSyncSettings } from '../js/settings-sync-component.js';
import { discardSyncProfileDirty, getSyncDirtyToken, markSyncProfileDirty } from '../js/sync-dirty-state.js';
import { makeEvolu, PROFILE_QUERY, ITEM_ROW_QUERY } from './helpers/sync-runtime-fixture.js';

const ORIGINAL_PROFILE = state.currentProfile;
const ORIGINAL_DATA = state.importedData;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetSyncStatus();
  finishSyncRebroadcastSettling();
  clearSyncRebroadcastTimers();
  clearSyncSubscriptionTimers();
});

afterEach(() => {
  state.currentProfile = ORIGINAL_PROFILE;
  state.importedData = ORIGINAL_DATA;
  disposeSyncSettings();
  document.body.innerHTML = '';
  localStorage.clear();
  sessionStorage.clear();
  resetSyncStatus();
  clearSyncRebroadcastTimers();
  clearSyncSubscriptionTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Sync & Evolu Engine Audit — Delta, Merge & Tombstone Correctness', () => {
  it('preserves a newly regenerated Agent Access credential (credentialCreatedAt > revokedAt) across scalar merge', async () => {
    const imported: Record<string, unknown> = {
      agentAccess: { version: 1, enabled: false, token: null, contextKey: null, revokedAt: 2000 },
    };
    const newerCredential = {
      version: 1,
      enabled: true,
      token: 'fresh-token-abc',
      contextKey: 'fresh-key-xyz',
      credentialCreatedAt: 5000,
      revokedAt: null,
      updatedAt: 5000,
    };
    await mergeScalarRowsIntoImported(imported, 'agentAccess', [
      {
        id: 'row-revoke',
        itemId: 'agentAccess',
        syncedAt: '2026-06-01T10:00:00.000Z',
        payload: JSON.stringify({ v: { version: 1, enabled: false, token: null, contextKey: null, revokedAt: 2000 } }),
      },
      {
        id: 'row-new',
        itemId: 'agentAccess',
        syncedAt: '2026-06-01T10:05:00.000Z',
        payload: JSON.stringify({ v: newerCredential }),
      },
    ]);
    expect(imported.agentAccess).toMatchObject({ enabled: true, token: 'fresh-token-abc', credentialCreatedAt: 5000 });
  });

  it('still blocks an older Agent Access credential (credentialCreatedAt <= revokedAt) even with a newer transport syncedAt', async () => {
    const imported: Record<string, unknown> = {
      agentAccess: { version: 1, enabled: false, token: null, contextKey: null, revokedAt: 5000 },
    };
    await mergeScalarRowsIntoImported(imported, 'agentAccess', [
      {
        id: 'row-stale-repush',
        itemId: 'agentAccess',
        syncedAt: '2026-06-01T12:00:00.000Z',
        payload: JSON.stringify({ v: { version: 1, enabled: true, token: 'old-token', credentialCreatedAt: 3000, revokedAt: null } }),
      },
    ]);
    expect(imported.agentAccess).toMatchObject({ enabled: false, revokedAt: 5000 });
  });

  it('ignores malformed non-date tombstone strings and orders timezone offsets chronologically in scalar merge', async () => {
    const imported: Record<string, unknown> = {};
    await mergeScalarRowsIntoImported(imported, 'diet', [
      {
        id: 'row-live',
        itemId: 'diet',
        syncedAt: '2026-06-01T10:00:00.000Z',
        payload: JSON.stringify({ v: 'whole foods' }),
      },
      {
        id: 'row-bad-tomb',
        itemId: 'diet',
        isDeleted: 1,
        syncedAt: 'not-a-valid-date',
        payload: JSON.stringify({ v: null }),
      },
    ]);
    expect(imported.diet).toBe('whole foods');

    // +02:00 at 11:00 is 09:00Z, which is OLDER than 10:00Z even though '11' > '10' lexicographically.
    const importedTz: Record<string, unknown> = {};
    await mergeScalarRowsIntoImported(importedTz, 'diet', [
      {
        id: 'row-live-utc',
        itemId: 'diet',
        syncedAt: '2026-06-01T10:00:00.000Z',
        payload: JSON.stringify({ v: 'mediterranean' }),
      },
      {
        id: 'row-older-tomb-offset',
        itemId: 'diet',
        isDeleted: 1,
        syncedAt: '2026-06-01T11:00:00+02:00',
        payload: JSON.stringify({ v: null }),
      },
    ]);
    expect(importedTz.diet).toBe('mediterranean');
  });

  it('acknowledges scalar snapshots using chronological clock order rather than localeCompare', async () => {
    const profileId = 'scalar-ack-order';
    const fixture = makeEvolu();
    fixture.itemRows.push(
      {
        id: 'r1',
        profileId,
        arrayName: 'diet',
        itemId: 'diet',
        syncedAt: '2026-06-01T11:00:00+02:00', // 09:00Z (older)
        payload: JSON.stringify({ v: 'old' }),
      },
      {
        id: 'r2',
        profileId,
        arrayName: 'diet',
        itemId: 'diet',
        syncedAt: '2026-06-01T10:00:00.000Z', // 10:00Z (newer)
        payload: JSON.stringify({ v: 'new' }),
      },
    );
    configureSyncDelta({ getEvolu: () => fixture.evolu, getItemRowQuery: () => ITEM_ROW_QUERY });
    await acknowledgePulledScalarSnapshots(profileId, { diet: 'new' }, Date.now());
    expect(Object.keys(_readDeltaSnapshot(profileId, 'diet'))).toEqual(['diet']);
  });

  it('preserves un-tombstoned prev snapshot entries when tombstone storm guard fires in array and map planners', async () => {
    const profileId = 'storm-guard-prof';
    const fixture = makeEvolu();
    configureSyncDelta({ getEvolu: () => fixture.evolu, getItemRowQuery: () => ITEM_ROW_QUERY });

    const prevArraySnap: Record<string, string> = {};
    const prevMapSnap: Record<string, string> = {};
    for (let i = 0; i < 24; i++) {
      prevArraySnap[`s${i}`] = `hash-${i}`;
      prevMapSnap[`k${i}`] = `hash-${i}`;
      fixture.itemRows.push(
        { id: `arr-${i}`, profileId, arrayName: 'sunSessions', itemId: `s${i}`, syncedAt: '2026-06-01T00:00:00.000Z', payload: JSON.stringify({ id: `s${i}` }) },
        { id: `map-${i}`, profileId, arrayName: 'markerNotes', itemId: `k${i}`, syncedAt: '2026-06-01T00:00:00.000Z', payload: JSON.stringify({ k: `k${i}`, v: 'note' }) },
      );
    }
    _writeDeltaSnapshot(profileId, 'sunSessions', prevArraySnap);
    _writeDeltaSnapshot(profileId, 'markerNotes', prevMapSnap);

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const arrPlan = await _planArrayDelta(profileId, 'sunSessions', [{ id: 's0', updated: true }]);
    const mapPlan = await _planKeyedMapDelta(profileId, 'markerNotes', { k0: 'updated-note' });
    expect(warnSpy).toHaveBeenCalledTimes(2);
    expect(arrPlan.ops.filter(op => op.kind === 'tombstone')).toHaveLength(0);
    expect(mapPlan.ops.filter(op => op.kind === 'tombstone')).toHaveLength(0);
    expect(Object.keys(arrPlan.next)).toHaveLength(24);
    expect(Object.keys(mapPlan.next)).toHaveLength(24);
    expect(arrPlan.next.s23).toBe('hash-23');
    expect(mapPlan.next.k23).toBe('hash-23');
  });

  it('blocks prototype-pollution keys in map planner (including custom hex-encoded maps) and own-property reads in map merge', async () => {
    const profileId = 'proto-map-prof';
    const fixture = makeEvolu();
    configureSyncDelta({ getEvolu: () => fixture.evolu, getItemRowQuery: () => ITEM_ROW_QUERY });

    const hostile = JSON.parse('{"__proto__":{"pwn":1},"constructor":{"pwn":2},"prototype":{"pwn":3},"safe:key":"ok"}');
    const plan = await _planKeyedMapDelta(profileId, 'markerPlacements', hostile);
    expect(plan.ops).toHaveLength(1);
    expect(plan.ops[0]!.args.payload).toContain('safe:key');
    expect(plan.ops[0]!.args.payload).not.toContain('__proto__');

    // Pre-existing plain object map must not leak Object.prototype.toString into pickTimestamp / merge logic
    const imported: Record<string, unknown> = { manualBodyReadings: {} };
    await mergeMapRowsIntoImported(imported, 'manualBodyReadings', [
      {
        id: 'row-tostring',
        itemId: 'toString',
        syncedAt: '2026-06-01T10:00:00.000Z',
        payload: JSON.stringify({ k: 'toString', v: { value: 70, updatedAt: 1000 } }),
      },
    ]);
    expect(Object.hasOwn(imported.manualBodyReadings as object, 'toString')).toBe(true);
    expect((imported.manualBodyReadings as Record<string, unknown>).toString).toEqual({ value: 70, updatedAt: 1000 });
  });

  it('captures mapSnapshots receipts for geneticsLifecycle and geneticsSnpTombstones during pull overlay', async () => {
    const profileId = 'genetics-ack-prof';
    const fixture = makeEvolu();
    fixture.itemRows.push(
      {
        id: 'gl-1',
        profileId,
        arrayName: 'geneticsLifecycle',
        itemId: 'genome',
        syncedAt: '2026-06-01T10:00:00.000Z',
        payload: JSON.stringify({ k: 'genome', v: { deletedAt: 1000, restoredAt: 0, updatedAt: 1000 } }),
      },
      {
        id: 'gs-1',
        profileId,
        arrayName: 'geneticsSnpTombstones',
        itemId: 'rs1234',
        syncedAt: '2026-06-01T10:00:00.000Z',
        payload: JSON.stringify({ k: 'rs1234', v: { deletedAt: 1000, restoredAt: 0, updatedAt: 1000 } }),
      },
    );
    configureSyncDelta({ getEvolu: () => fixture.evolu, getItemRowQuery: () => ITEM_ROW_QUERY });
    const mapSnapshots: Record<string, Record<string, { key?: string; hash: string | null }>> = {};
    await _mergeItemRowsIntoImported(profileId, {}, { mapSnapshots });
    expect(mapSnapshots.geneticsLifecycle?.genome?.hash).toBeTruthy();
    expect(mapSnapshots.geneticsSnpTombstones?.rs1234?.hash).toBeTruthy();
  });

  it('fails immediately without hanging when Evolu rejects a delta or profile write via { ok: false } result', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const rejectingEvolu = {
      name: 'reject-test',
      getQueryRows: () => [],
      insert: vi.fn(() => ({ ok: false, error: new Error('schema rejected') })),
      update: vi.fn(() => ({ ok: false, error: new Error('schema rejected') })),
    };
    configureSyncDelta({ getEvolu: () => rejectingEvolu as never, getItemRowQuery: () => ITEM_ROW_QUERY });
    const completed = vi.fn();
    const ok = _applyArrayDelta('notes', { ops: [{ kind: 'insert', args: { itemId: 'n1', payload: '{}' } }] }, completed);
    expect(ok).toBe(false);
    expect(completed).toHaveBeenCalledWith(false);
    expect(warnSpy).toHaveBeenCalled();

    configureSyncPush({
      getEvolu: () => rejectingEvolu as never,
      getProfileQuery: () => PROFILE_QUERY,
      isSyncEnabled: () => true,
      getProfiles: () => [{ id: 'p-reject' }],
    });
    const pushRes = await pushProfile('p-reject', { entries: [] });
    expect(pushRes).toMatchObject({ ok: false });
    expect(errSpy).toHaveBeenCalled();
  });

  it('emits monotonic syncedAt past future-skewed rows in deleteProfileFromRelay and pushProfile', async () => {
    const futureIso = new Date(Date.now() + 3_600_000).toISOString();
    const fixture = makeEvolu();
    fixture.profileRows.push({
      id: 'row-skew',
      profileId: 'p-skew',
      syncedAt: futureIso,
      dataJson: JSON.stringify({ _v: 3, importedData: { entries: [] }, profile: { id: 'p-skew', name: 'Skew' } }),
    });
    configureSyncDelta({ getEvolu: () => fixture.evolu, getItemRowQuery: () => ITEM_ROW_QUERY });
    configureSyncPush({
      getEvolu: () => fixture.evolu,
      getProfileQuery: () => PROFILE_QUERY,
      isSyncEnabled: () => true,
      getProfiles: () => [{ id: 'p-skew' }],
    });
    const pushed = await pushProfile('p-skew', { entries: [], diet: 'updated' }, { force: true });
    expect(pushed).toMatchObject({ ok: true });
    const pushedSyncedAt = Date.parse(String(fixture.profileRows[0]!.syncedAt));
    expect(pushedSyncedAt).toBeGreaterThan(Date.parse(futureIso));

    configureSyncTombstones({
      getEvolu: () => fixture.evolu,
      getProfileQuery: () => PROFILE_QUERY,
      isSyncEnabled: () => true,
    });
    const delRes = await deleteProfileFromRelay('p-skew');
    expect(delRes).toMatchObject({ ok: true });
    const lastUpdate = fixture.calls.update.at(-1)?.args as { syncedAt?: string; isDeleted?: number };
    expect(lastUpdate.isDeleted).toBe(1);
    expect(Date.parse(lastUpdate.syncedAt!)).toBeGreaterThan(pushedSyncedAt);
  });

  it('re-reads profiles after async wipe in applyPendingTombstone so concurrently added profiles survive', async () => {
    const profiles = [{ id: 'p-del', name: 'Delete Me' }, { id: 'p-keep', name: 'Keep' }];
    let saved: unknown[] = [];
    configureSyncTombstones({
      getProfiles: () => [...profiles],
      saveProfiles: async (next) => { saved = next; },
      loadProfile: async () => {},
    });
    state.currentProfile = 'p-keep';
    // Simulate a profile added before saveProfiles runs by mutating profiles via clearProfileStorage microtask timing.
    let added = false;
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, key: string) {
      if (!added && key.includes('p-del')) {
        added = true;
        profiles.push({ id: 'p-concurrent', name: 'Added Mid-Wipe' });
      }
    });
    await applyPendingTombstone('p-del');
    expect((saved as Array<{ id: string }>).map(p => p.id)).toEqual(['p-keep', 'p-concurrent']);
  });

  it('does not falsely revert Phase 2 cutover on an inactive profile using active profile state.importedData', async () => {
    const fixture = makeEvolu();
    configureSyncDelta({ getEvolu: () => fixture.evolu, getItemRowQuery: () => ITEM_ROW_QUERY });
    configureSyncPush({
      getEvolu: () => fixture.evolu,
      getProfileQuery: () => PROFILE_QUERY,
      isSyncEnabled: () => true,
      isPhase2CutoverEnabled,
      disablePhase2Cutover: vi.fn(),
      getProfiles: () => [{ id: 'active-p' }, { id: 'inactive-p' }],
    });
    state.currentProfile = 'active-p';
    (state as { importedData: unknown }).importedData = { entries: [] };
    // Initial push populates inactive-p's own migrated default surfaces into itemRow
    expect(await pushProfile('inactive-p', { entries: [] }, { force: true })).toMatchObject({ ok: true });
    enablePhase2CutoverFlag('inactive-p');

    // Now active-p has unsynced sunSessions in state.importedData while inactive-p has none
    (state as { importedData: unknown }).importedData = { entries: [], sunSessions: [{ id: 'sun-active' }] };
    const disableSpy = vi.fn();
    configureSyncPush({ disablePhase2Cutover: disableSpy });
    const res = await pushProfile('inactive-p', { entries: [] }, { force: true });
    expect(res).toMatchObject({ ok: true });
    expect(disableSpy).not.toHaveBeenCalled();
  });

  it('hardens malformed pull payloads, display prefs, AI settings selection, and chat collection', async () => {
    expect(isMalformedPulledImportedData([])).toBe(true);
    expect(isMalformedPulledImportedData(null)).toBe(false);
    expect(isMalformedPulledImportedData({})).toBe(false);

    const sel = createPulledAISettingsSelection();
    expect(selectPulledAISettings(sel, ['not-an-object'], 100)).toBe(sel);

    expect(() => applyDisplayPrefs('p1', 'primitive' as never)).not.toThrow();
    expect(() => applyDisplayPrefs('p1', ['units'] as never)).not.toThrow();
    applyDisplayPrefs('p1', { units: 'metric', rangeMode: 'x'.repeat(200), suppOverlay: 123 as never });
    expect(localStorage.getItem('labcharts-p1-units')).toBe('metric');
    expect(localStorage.getItem('labcharts-p1-rangeMode')).toBeNull();
    expect(localStorage.getItem('labcharts-p1-suppOverlay')).toBeNull();

    // Corrupted chat threads JSON still preserves custom personalities
    localStorage.setItem('labcharts-pchat-chat-threads', '{corrupt json');
    localStorage.setItem('labcharts-pchat-chatPersonalityCustom', JSON.stringify([{ id: 'custom_1', name: 'Coach' }]));
    const collected = await collectChatData('pchat');
    expect(collected?.customPersonalities).toEqual([{ id: 'custom_1', name: 'Coach' }]);

    // Null / __proto__ thread records inside threads array do not crash or pollute Object.prototype
    localStorage.setItem('labcharts-pchat-chat-threads', JSON.stringify([null, { id: '__proto__', messageCount: 0 }, { id: 't1', messageCount: 0 }]));
    const collected2 = await collectChatData('pchat');
    expect(Object.keys(collected2?.messages || {})).toEqual(['t1']);
    expect(({} as Record<string, unknown>).pwn).toBeUndefined();
  });
});

describe('Sync & Evolu Engine Audit — Relay, Identity Vault, Health & Cleanup', () => {
  it('enforces wss:// / localhost / .onion relay URL policy, strips trailing slashes, and rejects unsafe URLs', () => {
    expect(normalizeSyncRelayUrl('wss://relay.example.com/')).toBe('wss://relay.example.com');
    expect(normalizeSyncRelayUrl('ws://localhost:4000/')).toBe('ws://localhost:4000');
    expect(normalizeSyncRelayUrl('ws://127.0.0.1:41999')).toBe('ws://127.0.0.1:41999');
    expect(normalizeSyncRelayUrl('ws://[::1]:4000')).toBe('ws://[::1]:4000');
    expect(normalizeSyncRelayUrl('ws://example12345.onion/')).toBe('ws://example12345.onion');

    for (const bad of [
      'ws://remote.example.com',
      'http://relay.example.com',
      'javascript:alert(1)',
      'wss://user:pass@relay.example.com',
      'wss://relay.example.com?token=1',
      'wss://relay.example.com#frag',
      'wss://',
    ]) {
      expect(() => normalizeSyncRelayUrl(bad)).toThrow();
      expect(() => setSyncRelay(bad)).toThrow();
    }

    // Invalid stored custom relay fails closed instead of silently rerouting to sync.getbased.health
    localStorage.setItem('labcharts-sync-relay', 'ws://192.168.1.10:4003');
    expect(getSyncRelay()).toBe('');
    expect(getSyncRelayError()).toMatch(/wss:\/\//);
    expect(resolveRelaySelfServiceUrl(getSyncRelay())).toBeNull();

    setSyncRelay('wss://custom.relay.test/');
    expect(getSyncRelay()).toBe('wss://custom.relay.test');
    expect(getSyncRelayError()).toBeNull();
    setSyncRelay('');
    expect(localStorage.getItem('labcharts-sync-relay')).toBeNull();
    expect(getSyncRelay()).toBe('wss://sync.getbased.health');
    expect(getSyncRelayError()).toBeNull();
  });

  it('refuses to probe, init sync, or queue messenger revocations against the default relay when a stored custom relay is invalid', async () => {
    localStorage.setItem('labcharts-sync-relay', 'ws://192.168.1.10:4003');

    const wsUrls: string[] = [];
    vi.stubGlobal('WebSocket', class {
      constructor(url: string) { wsUrls.push(url); }
      close() {}
    });
    expect(await checkRelayConnection(100)).toBe(false);
    expect(wsUrls).toEqual([]);

    configureSyncMessenger({
      getSyncRelay,
      getAppOwner: () => ({ id: 'owner-invalid-relay', writeKey: new Uint8Array([1, 2, 3, 4]) }),
    });
    try {
      await expect(queueMessengerRevocation('tok_invalid_relay')).rejects.toThrow(/relay URL is invalid/i);
    } finally {
      configureSyncMessenger({ getSyncRelay: () => 'wss://sync.getbased.health', getAppOwner: () => null });
    }

    vi.stubGlobal('navigator', {
      locks: { request: vi.fn() },
      storage: { getDirectory: vi.fn() },
    });
    setSyncAppOwnerError(null);
    setSyncEnabled(true, { persist: true });
    try {
      await initSync();
      expect(getSyncAppOwnerError()).toMatch(/wss:\/\//);
    } finally {
      setSyncEnabled(false, { persist: true });
      setSyncAppOwnerError(null);
    }
  });

  it('strips embedded credentials in resolveRelaySelfServiceUrl and avoids //ping in checkRelayConnection', async () => {
    expect(resolveRelaySelfServiceUrl('wss://user:secret@relay.example:8443/ws')).toBe('https://relay.example:8443');

    const urls: string[] = [];
    vi.stubGlobal('WebSocket', class {
      onopen: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(url: string) {
        urls.push(url);
        setTimeout(() => this.onopen?.(), 0);
      }
      close() { throw new Error('already closing'); }
    });
    localStorage.setItem('labcharts-sync-relay', 'wss://relay.example.test///');
    expect(await checkRelayConnection(100)).toBe(true);
    expect(urls).toEqual(['wss://relay.example.test/ping']);
  });

  it('guards compactOwnerSelfServe against owner switch and resets verifyPushLanded baseline after compaction or owner change', async () => {
    let owner = { id: 'owner-A', writeKey: new Uint8Array([1, 2, 3, 4]) };
    configureRelayHealth({
      getAppOwner: () => owner,
      getSyncRelay: () => 'wss://relay.example.test',
    });

    // Establish a large pre-compaction baseline on owner-A
    let relayState = { storedBytes: 40_000_000, messageCount: 500, lastWriteToken: null as string | null };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('/self/compact-owner')) {
        relayState = { storedBytes: 12_000, messageCount: 1, lastWriteToken: null };
        return { ok: true, json: async () => ({ afterStoredBytes: 0 }) };
      }
      return { ok: true, json: async () => relayState };
    }));

    expect((await verifyPushLanded()).reason).toBe('no-baseline-yet');
    await compactOwnerSelfServe();
    notePushCommitted();
    // Because compaction reset the baseline, smaller post-compaction byte count must establish a fresh baseline instead of falsely reporting 'wedged'
    const afterCompact = await verifyPushLanded();
    expect(afterCompact.verdict).toBe('unknown');
    expect(afterCompact.reason).toBe('no-baseline-yet');

    // Owner switch mid-compaction must not overwrite the new owner's quota cache
    vi.stubGlobal('fetch', vi.fn(async () => {
      owner = { id: 'owner-B', writeKey: new Uint8Array([9, 8, 7, 6]) };
      return { ok: true, json: async () => ({ afterStoredBytes: 777 }) };
    }));
    await compactOwnerSelfServe();
    expect(getRelayQuotaEstimate()?.bytes).toBe(0);

    // Owner A pushes, then switches to fresh owner C whose relay is empty: must not report 'wedged'
    owner = { id: 'owner-A', writeKey: new Uint8Array([1, 2, 3, 4]) };
    notePushCommitted();
    owner = { id: 'owner-C', writeKey: new Uint8Array([5, 5, 5, 5]) };
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ storedBytes: 0, messageCount: 0, lastWriteToken: null }),
    })));
    const freshOwnerVerdict = await verifyPushLanded();
    expect(freshOwnerVerdict.verdict).toBe('unknown');
    expect(freshOwnerVerdict.reason).toBe('no-baseline-yet');

    // Post-compaction empty log on the same owner must also not report 'wedged'
    notePushCommitted();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('/self/compact-owner')) {
        return { ok: true, json: async () => ({ afterStoredBytes: 0 }) };
      }
      return { ok: true, json: async () => ({ storedBytes: 0, messageCount: 0, lastWriteToken: null }) };
    }));
    await compactOwnerSelfServe();
    const afterEmptyCompact = await verifyPushLanded();
    expect(afterEmptyCompact.verdict).toBe('unknown');
    expect(afterEmptyCompact.reason).toBe('no-baseline-yet');
  });

  it('rejects blank or non-string ownerId/mnemonic in createEvolu8IdentityVault.write()', async () => {
    const vault = createEvolu8IdentityVault({
      storage: localStorage,
      indexedDb: {} as IDBFactory,
      lockManager: { request: async (_name, op) => op() },
    });
    await expect(vault.write({ ownerId: '', mnemonic: 'word' })).rejects.toThrow('valid ownerId and mnemonic');
    await expect(vault.write({ ownerId: 'owner1', mnemonic: '   ' })).rejects.toThrow('valid ownerId and mnemonic');
    await expect(vault.write({ ownerId: undefined, mnemonic: 'word' })).rejects.toThrow('valid ownerId and mnemonic');
  });

  it('cleans per-owner relay quota warning keys on disable', () => {
    expect(isSyncDisableCleanupKey('labcharts-relay-quota-warned')).toBe(true);
    expect(isSyncDisableCleanupKey('labcharts-owner123-relay-quota-warned')).toBe(true);
    localStorage.setItem('labcharts-owner123-relay-quota-warned', 'amber');
    clearSyncDisableStorage();
    expect(localStorage.getItem('labcharts-owner123-relay-quota-warned')).toBeNull();
  });
});

describe('Sync & Evolu Engine Audit — Concurrency, Lifecycle, Diagnostics & UI', () => {
  it('aborts reconcileLocalStorageWithEvolu when active profile switches during async decode', async () => {
    const fixture = makeEvolu();
    fixture.profileRows.push({
      id: 'row-a',
      profileId: 'prof-A',
      syncedAt: '2026-06-01T10:00:00.000Z',
      dataJson: JSON.stringify({ _v: 3, importedData: { entries: [] }, profile: { id: 'prof-A' } }),
    });
    const pushSpy = vi.fn();
    configureSyncReconcile({
      getEvolu: () => ({
        getQueryRows: ((query: unknown) => fixture.evolu.getQueryRows(query)) as never,
      }),
      getProfileQuery: () => PROFILE_QUERY,
      isSyncEnabled: () => true,
      getProfiles: () => [{ id: 'prof-A' }, { id: 'prof-B' }],
      pushProfile: pushSpy,
    });
    state.currentProfile = 'prof-A';
    (state as { importedData: unknown }).importedData = { entries: [], notes: [{ date: '2026-06-01', text: 'local' }] };

    const reconcilePromise = reconcileLocalStorageWithEvolu();
    // Switch profile immediately before async decode finishes
    state.currentProfile = 'prof-B';
    (state as { importedData: unknown }).importedData = { entries: [] };
    await reconcilePromise;
    expect(pushSpy).not.toHaveBeenCalled();
  });

  it('pushes fresh state.importedData (not stale event-time snapshot) in scheduleAISettingsPush', async () => {
    vi.useFakeTimers();
    const pushed: unknown[] = [];
    const hooks = createSyncSaveHooks({
      encryptedGetItem: async () => null,
      markChatDataLocal: () => {},
      markCustomPersonalityDataLocal: () => {},
      pushContextToGateway: () => {},
    });
    hooks.configureSyncSaveHooks({
      isSyncConfigured: () => true,
      isSyncEnabled: () => true,
      isEvoluReady: () => true,
      isSyncing: () => false,
      getProfiles: () => [{ id: 'p-ai' }],
      pushProfile: async (_id, data) => { pushed.push(data); return { ok: true }; },
    });
    hooks.bindSyncSaveHookEvents();

    state.currentProfile = 'p-ai';
    const staleData = { entries: [], diet: 'old' };
    const freshData = { entries: [], diet: 'fresh-after-pull' };
    (state as { importedData: unknown }).importedData = staleData;

    window.dispatchEvent(new CustomEvent('labcharts-ai-settings-local-changed'));
    // Simulate a pull updating state.importedData before the 250ms debounce fires
    (state as { importedData: unknown }).importedData = freshData;
    await vi.advanceTimersByTimeAsync(300);

    expect(pushed).toHaveLength(1);
    expect(pushed[0]).toBe(freshData);
    hooks.clearSyncSaveTimers();
    discardSyncProfileDirty('p-ai');
  });

  it('ignores stale relay probe completions after clearSyncSubscriptionTimers and tracks itemRow changes in poll', async () => {
    vi.useFakeTimers();
    let resolveProbe!: (ok: boolean) => void;
    const onSyncReceived = vi.fn();
    let itemRows: Array<{ id: string; profileId: string; syncedAt: string }> = [];
    const evolu = {
      subscribeQuery: () => () => () => {},
      subscribeError: () => () => {},
      getQueryRows: (q: unknown) => q === ITEM_ROW_QUERY ? itemRows : [],
    };
    configureSyncSubscriptions({
      isSyncEnabled: () => true,
      isSyncing: () => false,
      isPulling: () => false,
      isStartupSettling: () => false,
      onSyncReceived,
      checkRelayConnection: () => new Promise(resolve => { resolveProbe = resolve; }),
      updateSyncStatus,
    });
    bindSyncSubscriptions({ evolu, profileQuery: PROFILE_QUERY, tombstoneQuery: { q: 'tomb' }, itemRowQuery: ITEM_ROW_QUERY });
    startRelayProbe();
    // Pause/disable clears subscriptions and resets status while probe is still pending
    clearSyncSubscriptionTimers();
    resetSyncStatus();
    resolveProbe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(getSyncStatus().relay).toBe('unknown');

    // Rebind and verify 30s poll detects itemRowQuery changes
    bindSyncSubscriptions({ evolu, profileQuery: PROFILE_QUERY, tombstoneQuery: { q: 'tomb' }, itemRowQuery: ITEM_ROW_QUERY });
    itemRows = [{ id: 'ir1', profileId: 'p1', syncedAt: '2026-06-01T10:00:00.000Z' }];
    await vi.advanceTimersByTimeAsync(30_000);
    expect(onSyncReceived).toHaveBeenCalledOnce();
  });

  it('cancels queued rebroadcast timers and handles rejected pushProfile safely', async () => {
    vi.useFakeTimers();
    state.currentProfile = 'p-reb';
    (state as { importedData: unknown }).importedData = { entries: [] };
    const pushSpy = vi.fn(async () => { throw new Error('network error'); });

    expect(maybeScheduleRebroadcast({ profileId: 'p-reb', needsRebroadcast: true, pushProfile: pushSpy })).toBe(true);
    clearSyncRebroadcastTimers();
    await vi.advanceTimersByTimeAsync(200);
    expect(pushSpy).not.toHaveBeenCalled();

    expect(maybeScheduleRebroadcast({ profileId: 'p-reb', needsRebroadcast: true, pushProfile: pushSpy })).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(pushSpy).toHaveBeenCalledOnce();
  });

  it('scopes chat local freshness lock to the profile where the edit occurred', () => {
    state.currentProfile = 'prof-A';
    markChatDataLocal();
    expect(getChatDataLocalLockRemainingMs('prof-A')).toBeGreaterThan(0);

    state.currentProfile = 'prof-B';
    expect(getChatDataLocalLockRemainingMs('prof-B')).toBe(0);
  });

  it('guards Evolu 8 candidate against dispose during replaceRuntime/bindSubscriptions without leaking', async () => {
    let resolveLoad!: (rows: unknown[]) => void;
    const disposedActives: string[] = [];
    let activeCount = 0;
    const modern = {
      syncStateToOwnerSyncStatus: () => ({ type: 'NoRelays' as const }),
      Mnemonic: { orThrow: (v: string) => v },
      AppName: { orThrow: (v: string) => v },
      mnemonicToOwnerSecret: (v: string) => v,
      createAppOwner: (v: string) => ({ id: `owner:${v}`, mnemonic: v }),
      createQueryBuilder: () => () => 'q',
      createEvoluDeps: () => ({
        evoluError: { get: () => null, subscribe: () => () => {} },
        syncState: { get: () => null, subscribe: () => () => {} },
        [Symbol.dispose]: vi.fn(),
      }),
      createRun: () => ({ ok: async (t: unknown) => t, [Symbol.asyncDispose]: vi.fn(async () => {}) }),
      createEvolu: (_s: unknown, cfg: { appName: string; appOwner: { id: string; mnemonic?: string } }) => {
        const n = ++activeCount;
        return {
          name: cfg.appName,
          appOwner: cfg.appOwner,
          devicePersistence: Promise.resolve('Unknown' as const),
          insert: vi.fn(),
          update: vi.fn(),
          upsert: vi.fn(),
          loadQuery: vi.fn(() => n === 2 ? new Promise<unknown[]>(r => { resolveLoad = r; }) : Promise.resolve([])),
          loadQueries: vi.fn(),
          getQueryRows: vi.fn(() => []),
          exportDatabase: vi.fn(async () => new Uint8Array()),
          subscribeQuery: vi.fn(() => () => vi.fn()),
          [Symbol.asyncDispose]: vi.fn(async () => { disposedActives.push(cfg.appName); }),
        };
      },
    };
    const storage = new Map<string, string>();
    const evolu = await createEvolu8Candidate({
      legacyEvolu: {
        appOwner: Promise.resolve({ id: 'owner:alpha', mnemonic: 'alpha' }),
        restoreAppOwner: vi.fn(async () => {}),
        resetAppOwner: vi.fn(async () => {}),
      },
      modern: modern as never,
      schema: {} as never,
      relay: 'wss://relay.example',
      storage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) },
    });
    evolu.subscribeQuery('profiles')(() => {});

    const restorePromise = evolu.restoreAppOwner('beta', { reload: false });
    await vi.waitFor(() => expect(resolveLoad).toBeTypeOf('function'));
    await evolu[Symbol.asyncDispose]?.();
    resolveLoad([]);
    await restorePromise;
    expect(evolu.getQueryRows('profiles')).toEqual([]);
    expect(disposedActives).toContain('getbased8g2');
  });

  it('isolates throwing sync-status listeners and handles corrupted timestamps in diagnostics & popover', async () => {
    const goodListener = vi.fn();
    const unsubBad = subscribeSyncStatus(() => { throw new Error('boom'); });
    const unsubGood = subscribeSyncStatus(goodListener);
    expect(() => updateSyncStatus({ relay: 'connected' })).not.toThrow();
    expect(goodListener).toHaveBeenCalledOnce();
    unsubBad();
    unsubGood();

    // Corrupted timestamps in localStorage and telemetry must not throw RangeError
    localStorage.setItem('labcharts-corrupt-sync-ts', 'not-a-number');
    configureSyncDiagnostics({
      getEvolu: () => ({ getQueryRows: () => [{ profileId: 'p1', syncedAt: 'bad-date', dataJson: '{}' }] }),
      getProfileQuery: () => PROFILE_QUERY,
      getTombstoneQuery: () => null,
      getAppOwner: () => ({ id: 'owner1234567890', mnemonic: 'secret words' }),
      isSyncEnabled: () => true,
    });
    expect(() => _syncDiag()).not.toThrow();
    const diag = await getEvoluDiagnostics();
    expect(diag.rows[0]!.syncedAtMs).toBe(0);
    diag.deltaTelemetry = {
      pushes: [{ at: Number.NaN, blobBytes: 10, totalDeltaBytes: 5, totalOps: 1, perArray: {} }],
      pull: { perArray: { notes: { live: 1, tombstones: 0 } }, mergedAt: Number.NaN },
      summary: { count: 1, totalBlobBytes: 10, totalDeltaBytes: 5, totalOps: 1, ratio: 0.5 },
    };
    const text = _evoluDiagnosticsText(diag);
    expect(text).toContain('--------Z');
    expect(text).not.toContain('secret words');
    const projected = projectSyncDiagnose({
      diagnostics: diag,
      healthVerdict: { verdict: 'healthy', at: Number.NaN, reason: null },
      quota: null,
      isDebug: true,
      cutoverEnabled: false,
    });
    expect(projected.telemetry?.recentRows[0]!.when).toBe('—');
    expect(projected.telemetry?.pull?.mergedAt).toBe('—');

    // Out-of-range finite timestamps (beyond JS Date ±8.64e15 ms) must never throw RangeError
    localStorage.setItem('labcharts-overflow-sync-ts', '8640000000000001');
    const overflowDiag = _syncDiag();
    expect(overflowDiag.localTimestamps?.find(entry => entry.key === 'labcharts-overflow-sync-ts')).toEqual({
      key: 'labcharts-overflow-sync-ts',
      ts: 0,
      date: 'invalid',
    });
    diag.deltaTelemetry = {
      pushes: [{ at: 8_640_000_000_000_001, blobBytes: 10, totalDeltaBytes: 5, totalOps: 1, perArray: {} }],
      pull: { perArray: { notes: { live: 1, tombstones: 0 } }, mergedAt: 8_640_000_000_000_001 },
      summary: { count: 1, totalBlobBytes: 10, totalDeltaBytes: 5, totalOps: 1, ratio: 0.5 },
    };
    expect(_evoluDiagnosticsText(diag)).toContain('--------Z');
    expect(_evoluDiagnosticsText(diag)).toContain('latest merge -');
    const overflowProjected = projectSyncDiagnose({
      diagnostics: diag,
      healthVerdict: { verdict: 'healthy', at: 8_640_000_000_000_001, reason: null },
      quota: null,
      isDebug: true,
      cutoverEnabled: false,
    });
    expect(overflowProjected.telemetry?.recentRows[0]!.when).toBe('—');
    expect(overflowProjected.telemetry?.pull?.mergedAt).toBe('—');

    // Sync popover Escape dismissal and listener cleanup
    document.body.innerHTML = '<div id="sync-indicator-slot"></div>';
    configureSyncUI({ isSyncEnabled: () => true });
    renderSyncIndicator();
    vi.useFakeTimers();
    toggleSyncDetail();
    await vi.advanceTimersByTimeAsync(1);
    expect(document.getElementById('sync-popover')).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    expect(document.getElementById('sync-popover')).toBeNull();

    // copySyncEvents handles valid/invalid timestamps without crashing
    logSyncEvent('push', 'ok');
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn(async () => {}) } });
    await expect(copySyncEvents(null)).resolves.toBeUndefined();
  });

  it('re-syncs SyncSettings toggle checkbox DOM state when refresh keeps enabled=false after cancelled setup', () => {
    document.body.innerHTML = '<section id="sync-section"><div data-sync-settings-root></div></section>';
    const snap = { enabled: false, configured: false, paused: false, relay: 'wss://sync.getbased.health', selfServiceUrl: '', blocker: null, deletions: [] };
    const view = mountSyncSettings(document.querySelector('[data-sync-settings-root]')!, snap);
    const checkbox = document.querySelector<HTMLInputElement>('[data-sync-action="toggle-sync"]')!;
    // Simulate user flipping the switch on, then cancelling setup so enabled stays false
    checkbox.checked = true;
    view.refresh({ ...snap, enabled: false });
    expect(checkbox.checked).toBe(false);
  });

  it('retains pending-delete dirty token during compaction preflight', async () => {
    const profileId = 'p-quarantined';
    markSyncProfileDirty(profileId);
    localStorage.setItem(`labcharts-tombstone-pending-${profileId}`, JSON.stringify({ at: Date.now() }));
    const forcePull = vi.fn(async () => {});
    configureSyncActions({
      isSyncEnabled: () => true,
      isEvoluReady: () => true,
      isSyncing: () => false,
      getProfiles: () => [{ id: profileId, name: 'Quarantined' }],
      forcePull,
    });
    await prepareRelayCompaction();
    expect(forcePull).toHaveBeenCalledOnce();
    expect(getSyncDirtyToken(profileId)).toBeTruthy();
  });

  it('re-reads durable profiles under withProfileListLock in applyPendingTombstone so a concurrently added profile is kept', async () => {
    let persisted: Array<{ id: string; name?: unknown }> = [];
    const durable = [{ id: 'last-prof', name: 'Last' }];
    configureSyncTombstones({
      getProfiles: () => [{ id: 'last-prof', name: 'Last' }],
      withProfileListLock: async op => op({
        read: async () => [...durable, { id: 'newly-added', name: 'Concurrent New' }],
        persist: async next => { persisted = next; },
      }),
      loadProfile: vi.fn(),
    });
    state.currentProfile = 'last-prof';
    await applyPendingTombstone('last-prof');
    expect(persisted.map(p => p.id)).toEqual(['newly-added']);
  });
});
