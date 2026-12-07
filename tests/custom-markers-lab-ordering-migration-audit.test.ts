// @vitest-environment jsdom

import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MigrationMemoryDirectory, memoryStorage } from './helpers/migration-memory.js';

import { buildMigrationArchive, inspectMigrationArchive, validateMigrationArchive } from '../js/migration-archive.js';
import { writeMigrationDatabase, readMigrationDatabase } from '../js/migration-database.js';
import { prepareMigrationDestination } from '../js/migration-portable.js';
import { requireEmptyMigrationDestination, restoreMigrationArchive } from '../js/migration-restore.js';
import { isAllowedHandoffSourceOrigin, parseHandoffFragment, startHandoffSession } from '../js/migration-handoff.js';
import { sealMigration } from '../js/migration-crypto.js';

import { getCustomMarkerId, resolveCustomMarkerDotKey } from '../js/custom-marker-identity.js';
import { removeCustomMarkerData } from '../js/custom-marker-core.js';
import { reconcileCustomMarkerLifecycle } from '../js/custom-marker-lifecycle.js';
import { reviewNativeCustomMarker } from '../js/custom-marker-store.js';
import { canDiscloseCustomMarkerReview } from '../js/custom-marker-records.js';
import { displayCustomMarker, projectCustomMarker } from '../js/custom-marker-proposals.js';
import { changeCategoryIcon } from '../js/category-customization.js';
import { openImportMarkerMapModal } from '../js/import-marker-map-modal.js';

import { projectNativeLabOrder } from '../js/lab-ordering-core.js';
import { bindLabOrderingControl, previewLabOrderingControl, readLabOrderingControl } from '../js/lab-ordering-controls.js';
import { labDisplayCommand } from '../js/lab-display-proposals.js';
import { mergeRestoredDisplayMetadata, mergeRestoredProfileExtras } from '../js/lab-display-import.js';

import { getAdapterByTestType, normalizeWithAdapter } from '../js/adapters.js';
import type { AdapterParsedMarker } from '../js/adapters.js';
import { projectPortableProfileData } from '../js/portable-profile-data.js';
import { importNewSharedProfile } from '../js/portable-profile-import.js';
import { autoImportFileName, AutoImportFeedError } from '../js/auto-import-feed.js';
import {
  configureAutoImportFeedRuntimeDeps,
  downloadAutoImportPdf,
  fetchAutoImportFeed,
} from '../js/auto-import-feed-runtime.js';

import { state } from '../js/state.js';
import { createDefaultProfileData, createProfile, getProfiles, profileStorageKey, saveProfiles } from '../js/profile.js';
import { saveImportedData, invalidateActiveDataCache } from '../js/data.js';
import * as storage from '../js/crypto.js';
import { clearSyncSaveTimers } from '../js/sync-save-hooks.js';
import { CONTEXT_SOURCE_IDS, setContextSourceEnabled } from '../js/context-source-registry.js';
import { setGroupInAIContext } from '../js/lab-context-settings.js';
import type { ProfileData } from '../types/app-state.js';
import type { ImportedDataOperations } from '../types/export-import.js';
import type { AgentDataProposal } from '../shared/agent-data-contract.js';

describe('Audit: Cross-Origin Migration & Recovery', () => {
  const password = 'AuditMigrationPassword123!';
  let savedIndexedDB: typeof indexedDB;
  let savedLocalStorage: Storage;
  let savedNavigator: Navigator;

  beforeEach(() => {
    savedIndexedDB = globalThis.indexedDB;
    savedLocalStorage = globalThis.localStorage;
    savedNavigator = globalThis.navigator;
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('localStorage', memoryStorage());
    const root = new MigrationMemoryDirectory();
    vi.stubGlobal('navigator', {
      storage: { getDirectory: async () => root },
      locks: { request: async (_name: string, _options: unknown, callback: () => Promise<unknown>) => callback() },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    if (savedIndexedDB) Object.defineProperty(globalThis, 'indexedDB', { value: savedIndexedDB, configurable: true });
    if (savedLocalStorage) Object.defineProperty(globalThis, 'localStorage', { value: savedLocalStorage, configurable: true });
    if (savedNavigator) Object.defineProperty(globalThis, 'navigator', { value: savedNavigator, configurable: true });
  });

  it('upgrades an existing lower-version empty destination DB cleanly during writeMigrationDatabase without ConstraintError', async () => {
    // Seed an older v1 labcharts-backups database that already contains a 'snapshots' store.
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open('labcharts-backups', 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('snapshots', { keyPath: 'id', autoIncrement: true });
      };
      req.onsuccess = () => { req.result.close(); resolve(); };
      req.onerror = () => reject(req.error);
    });

    await writeMigrationDatabase({
      name: 'labcharts-backups',
      version: 2,
      stores: [
        { name: 'snapshots', keyPath: 'id', autoIncrement: true, indexes: [], records: [{ key: 1, value: { id: 1, createdAt: '2026-01-01T00:00:00.000Z' } }] },
        { name: 'folder-handle', keyPath: null, autoIncrement: false, indexes: [], records: [] },
      ],
    });

    const restored = await readMigrationDatabase('labcharts-backups');
    expect(restored.version).toBe(2);
    expect(restored.stores.map(store => store.name)).toEqual(['folder-handle', 'snapshots']);
    expect(restored.stores.find(store => store.name === 'snapshots')!.records).toHaveLength(1);
  });

  it('refuses to silently drop credentials when labcharts-wearables-credential-vault is missing in prepareMigrationDestination', async () => {
    await expect(prepareMigrationDestination({
      local: {},
      databases: [],
      credentials: { 'labcharts-openrouter-key': 'sk-test-secret' },
      syncRecovery: null,
      inventory: { profiles: 1, meals: 0, wearableRows: 0, chatRecords: 0, textDrafts: 0, savedSnapshots: 0, walletRecovery: false },
    }, '')).rejects.toThrow('destination credential vault is missing');
  });

  it('rejects prototype/empty local keys, duplicate index names, and OPFS path prefix collisions in validateMigrationArchive', () => {
    const validBase = () => ({
      format: 'getbased-migration-content' as const,
      version: 1 as const,
      createdAt: '2026-01-01T00:00:00.000Z',
      sourceOrigin: 'https://app.getbased.health',
      local: {} as Record<string, string>,
      credentials: {},
      databases: [
        {
          name: 'labcharts-blobs',
          version: 1,
          stores: [
            { name: 'kv', keyPath: null, autoIncrement: false, indexes: [] as Array<{ name: string; keyPath: string; unique: boolean; multiEntry: boolean }>, records: [] },
          ],
        },
      ],
      files: [] as Array<{ path: string; bytes: string }>,
      syncRecovery: null,
      inventory: { profiles: 0, meals: 0, wearableRows: 0, chatRecords: 0, textDrafts: 0, savedSnapshots: 0, walletRecovery: false },
      reconnect: [],
    });

    for (const badKey of ['', '__proto__', 'constructor', 'prototype']) {
      const archive = validBase();
      Object.defineProperty(archive.local, badKey, { value: '1', enumerable: true, configurable: true, writable: true });
      expect(() => validateMigrationArchive(archive)).toThrow('invalid setting');
    }

    const dupIndex = validBase();
    dupIndex.databases[0]!.stores[0]!.indexes = [
      { name: 'idx', keyPath: 'a', unique: false, multiEntry: false },
      { name: 'idx', keyPath: 'b', unique: false, multiEntry: false },
    ];
    expect(() => validateMigrationArchive(dupIndex)).toThrow('Invalid migration index');

    const emptyIndex = validBase();
    emptyIndex.databases[0]!.stores[0]!.indexes = [
      { name: '', keyPath: 'a', unique: false, multiEntry: false },
    ];
    expect(() => validateMigrationArchive(emptyIndex)).toThrow('Invalid migration index');

    const pathCollision1 = validBase();
    pathCollision1.files = [
      { path: 'lens-local/folder', bytes: '' },
      { path: 'lens-local/folder/nested.txt', bytes: '' },
    ];
    expect(() => validateMigrationArchive(pathCollision1)).toThrow('Invalid migration file');

    const pathCollision2 = validBase();
    pathCollision2.files = [
      { path: 'lens-local/folder/nested.txt', bytes: '' },
      { path: 'lens-local/folder', bytes: '' },
    ];
    expect(() => validateMigrationArchive(pathCollision2)).toThrow('Invalid migration file');
  });

  it('rejects non-JSON migration blobs with a user-facing archive error instead of SyntaxError', async () => {
    const blob = new Blob(['not json at all'], { type: 'application/json' });
    await expect(inspectMigrationArchive(blob, password)).rejects.toThrow('Unsupported migration archive.');
  });

  it('rejects non-origin source URLs in handoff validation and preserves trailing-dot serialized origins', () => {
    const nonce = 'a'.repeat(32);
    expect(isAllowedHandoffSourceOrigin('https://app.getbased.health/path', 'https://my-fork.vercel.app')).toBe(false);
    expect(isAllowedHandoffSourceOrigin('https://app.getbased.health/', 'https://my-fork.vercel.app')).toBe(false);
    expect(isAllowedHandoffSourceOrigin('https://app.getbased.health?q=1', 'https://my-fork.vercel.app')).toBe(false);
    expect(isAllowedHandoffSourceOrigin('https://app.getbased.health#frag', 'https://my-fork.vercel.app')).toBe(false);
    expect(isAllowedHandoffSourceOrigin('https://user@app.getbased.health', 'https://my-fork.vercel.app')).toBe(false);
    expect(isAllowedHandoffSourceOrigin('file://host', 'https://my-fork.vercel.app')).toBe(false);
    expect(parseHandoffFragment(`#handoff=${nonce}&source=${encodeURIComponent('file://host')}`, 'https://my-fork.vercel.app')).toBeNull();
    expect(parseHandoffFragment(`#handoff=${nonce}&source=${encodeURIComponent('https://app.getbased.health/spoof')}`, 'https://my-fork.vercel.app')).toBeNull();
    expect(parseHandoffFragment(`#handoff=${nonce}&source=${encodeURIComponent('https://app.getbased.health.')}`, 'https://my-fork.vercel.app')).toEqual({
      nonce,
      sourceOrigin: 'https://app.getbased.health.',
    });
    expect(parseHandoffFragment(`#handoff=${nonce}&source=${encodeURIComponent('http://localhost.:3000')}`, 'http://127.0.0.1:4173')).toEqual({
      nonce,
      sourceOrigin: 'http://localhost.:3000',
    });
  });

  it('rejects deliver() immediately when cancelled or when the destination tab closes during ACK wait', async () => {
    const fakeWindow = {
      closed: false,
      close: vi.fn(() => { fakeWindow.closed = true; }),
      focus: vi.fn(),
      postMessage: vi.fn(),
    };
    const openSpy = vi.spyOn(globalThis, 'open').mockReturnValue(fakeWindow as unknown as Window);

    const session1 = startHandoffSession('https://my-fork.vercel.app', 'https://app.getbased.health');
    const pending1 = session1.deliver(new Blob(['{}']), 'EphemeralPass1234!');
    session1.cancel();
    await expect(pending1).rejects.toThrow(/cancelled/i);

    fakeWindow.closed = false;
    const session2 = startHandoffSession('https://my-fork.vercel.app', 'https://app.getbased.health');
    // Simulate destination ready before deliver() starts.
    window.dispatchEvent(new MessageEvent('message', {
      origin: 'https://my-fork.vercel.app',
      source: fakeWindow as unknown as Window,
      data: { type: 'getbased-migration-ready', nonce: session2.nonce },
    }));
    const pending2 = session2.deliver(new Blob(['{}']), 'EphemeralPass1234!');
    await vi.waitFor(() => expect(fakeWindow.postMessage).toHaveBeenCalledTimes(1));
    fakeWindow.closed = true;
    await expect(pending2).rejects.toThrow(/closed before transfer finished/);
    openSpy.mockRestore();
  });

  it('treats unreadable nutrition-summary:v1 as a destination conflict instead of throwing a raw encryption error', async () => {
    const device = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    await writeMigrationDatabase({
      name: 'getbased-nutrition-default',
      version: 3,
      stores: [
        { name: 'meals', keyPath: 'id', autoIncrement: false, indexes: [], records: [] },
        {
          name: 'meta',
          keyPath: 'k',
          autoIncrement: false,
          indexes: [],
          records: [
            { key: 'meal-device-key:v1', value: { k: 'meal-device-key:v1', value: device } },
            { key: 'nutrition-summary:v1', value: { k: 'nutrition-summary:v1', value: { corrupt: true } } },
          ],
        },
      ],
    });
    await expect(requireEmptyMigrationDestination()).rejects.toThrow('already contains records');
  });

  it('rejects archives with malformed labcharts-profiles JSON with a clean profile index error', async () => {
    const archive = {
      format: 'getbased-migration-content' as const,
      version: 1 as const,
      createdAt: '2026-01-01T00:00:00.000Z',
      sourceOrigin: 'https://app.getbased.health',
      local: { 'labcharts-profiles': '{not valid json' },
      credentials: {},
      databases: [],
      files: [],
      syncRecovery: null,
      inventory: { profiles: 0, meals: 0, wearableRows: 0, chatRecords: 0, textDrafts: 0, savedSnapshots: 0, walletRecovery: false },
      reconnect: [],
    };
    const envelope = await sealMigration(archive, password);
    const blob = new Blob([JSON.stringify(envelope)], { type: 'application/json' });
    await expect(restoreMigrationArchive(blob, password, '')).rejects.toThrow('The migration profile index is invalid.');
    // Ensure buildMigrationArchive import stays live and unused-import lint clean.
    expect(typeof buildMigrationArchive).toBe('function');
  });
});

describe('Audit: Custom Markers, Category Customization & Import Marker Map', () => {
  const original = {
    profile: state.currentProfile,
    data: state.importedData,
    view: state.currentView,
  };

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
    state.currentProfile = original.profile;
    state.importedData = original.data;
    state.currentView = original.view;
  });

  it('never resolves prototype properties as custom marker definitions', () => {
    const empty: Record<string, unknown> = {};
    expect(resolveCustomMarkerDotKey(empty, '__proto__')).toBeNull();
    expect(resolveCustomMarkerDotKey(empty, 'constructor')).toBeNull();
    expect(resolveCustomMarkerDotKey(empty, 'toString')).toBeNull();
    expect(getCustomMarkerId(empty, '__proto__')).toBeNull();
    expect(getCustomMarkerId(empty, 'constructor')).toBeNull();
  });

  it('cleans manualValues, markerValueNotes, and legacy dotKey markerPlacements on removeCustomMarkerData even without entries', () => {
    const data = createDefaultProfileData();
    delete (data as Partial<ProfileData>).entries;
    const key = 'customCat.myMarker_abc';
    const id = 'custom:my-marker-abc';
    data.customMarkers = { [key]: { markerId: id, name: 'My Marker', unit: 'mg/L', categoryLabel: 'Custom' } };
    data.manualValues = { [`${key}:2026-01-01`]: true, 'biochemistry.glucose:2026-01-01': true };
    data.markerValueNotes = { [`${key}:2026-01-01`]: 'fasted', 'biochemistry.glucose:2026-01-01': 'keep' };
    data.markerPlacements = { [id]: { categoryKey: 'lipids' }, [key]: { categoryKey: 'lipids' } };

    removeCustomMarkerData(data, key, 1000);

    expect(data.customMarkers[key]).toBeUndefined();
    expect(data.manualValues[`${key}:2026-01-01`]).toBeNull();
    expect(data.manualValues['biochemistry.glucose:2026-01-01']).toBe(true);
    expect(data.markerValueNotes[`${key}:2026-01-01`]).toBeNull();
    expect(data.markerValueNotes['biochemistry.glucose:2026-01-01']).toBe('keep');
    expect(data.markerPlacements[id]).toBeUndefined();
    expect(data.markerPlacements[key]).toBeUndefined();
  });

  it('reconcileCustomMarkerLifecycle safely ignores null entries and removes legacy dot-key placements', () => {
    const key = 'customCat.removed_1';
    const id = 'custom:removed-1';
    const data = {
      customMarkers: { [key]: { markerId: id, name: 'Removed', unit: '' } },
      customMarkerLifecycle: { [id]: { markerKey: key, deletedAt: 500, restoredAt: 0 } },
      markerPlacements: { [id]: { categoryKey: 'lipids' }, [key]: { categoryKey: 'lipids' } },
      entries: [null as unknown as NonNullable<ProfileData['entries']>[number]],
    };
    reconcileCustomMarkerLifecycle(data);
    expect(data.customMarkers[key]).toBeUndefined();
    expect(data.markerPlacements[id]).toBeUndefined();
    expect(data.markerPlacements[key]).toBeUndefined();
  });

  it('sanitizes non-finite refMin/refMax in reviewNativeCustomMarker', async () => {
    const data = createDefaultProfileData();
    const key = 'customCat.nonFinite_1';
    data.customMarkers = {
      [key]: {
        markerId: 'custom:non-finite-1',
        name: 'NonFinite',
        unit: 'U/L',
        categoryLabel: 'Custom Cat',
        refMin: Number.NaN,
        refMax: Number.POSITIVE_INFINITY,
      },
    };
    const review = await reviewNativeCustomMarker(data, key);
    expect(review.definition).toEqual({ refMin: null, refMax: null });
  });

  it('rejects prototype category keys in canDiscloseCustomMarkerReview and validates optimal bounds/malformed previews', () => {
    const data = createDefaultProfileData();
    const craftedProposal: AgentDataProposal = {
      resource: 'customMarkers',
      operation: 'add',
      recordId: 'toString.test_1',
      baseline: JSON.stringify({
        version: 1,
        markerId: 'custom:test-1',
        categories: [{ key: 'toString', label: 'Fake', group: 'Biochemistry' }],
      }),
      patch: JSON.stringify({ name: 'Test', unit: 'mg/L', category: 'toString' }),
      evidence: 'test',
      reason: 'test',
      effectiveDate: '2026-01-01',
      recordedAt: 1,
    };
    expect(canDiscloseCustomMarkerReview(data, craftedProposal)).toBe(false);

    expect(() => displayCustomMarker({
      markerKey: 'customCat.m_1',
      markerName: 'M',
      unit: 'mg/L',
      category: { key: 'customCat', label: 'Custom', group: 'Custom' },
      refMin: 1,
      refMax: 10,
      optimalMin: 8,
      optimalMax: 2,
    })).toThrow(/minimum must not exceed/);

    expect(displayCustomMarker({
      markerKey: 'customCat.m_1',
      markerName: 'M',
      unit: 'mg/L',
      category: { key: 'customCat', label: 'Custom', group: 'Custom' },
      refMin: 1,
      refMax: 10,
      optimalMax: 5,
    })).toMatchObject({ optimalMin: null, optimalMax: 5 });

    const brokenPreviewProposal: AgentDataProposal = {
      resource: 'customMarkers',
      operation: 'add',
      recordId: 'biochemistry.x_1',
      baseline: JSON.stringify({
        version: 1,
        markerId: 'custom:test-1',
        categories: [{ key: 'biochemistry', label: 'Biochemistry', group: 'Biochemistry' }],
        preview: { plan: null, revision: 'a'.repeat(64) },
      }),
      patch: JSON.stringify({ name: 'X', unit: 'mg/L', category: 'biochemistry' }),
      evidence: 'test',
      reason: 'test',
      effectiveDate: '2026-01-01',
      recordedAt: 1,
    };
    expect(() => projectCustomMarker(brokenPreviewProposal)).toThrow('Prepare a fresh native marker creation preview.');
  });

  it('guards changeCategoryIcon against prototype keys and profile switches while the emoji picker is open', () => {
    state.currentProfile = 'profile-a';
    state.importedData = createDefaultProfileData();
    state.currentView = 'biochemistry';

    // Reserved keys must not open an emoji picker.
    changeCategoryIcon('constructor');
    changeCategoryIcon('__proto__');
    expect(document.querySelector('.emoji-picker')).toBeNull();

    // Open picker for a valid category, then switch profiles before clicking an emoji.
    changeCategoryIcon('biochemistry');
    const picker = document.querySelector('.emoji-picker');
    expect(picker).not.toBeNull();

    const profileBData = createDefaultProfileData();
    state.currentProfile = 'profile-b';
    state.importedData = profileBData;

    const emojiOption = picker!.querySelector<HTMLElement>('[data-emoji]');
    expect(emojiOption).not.toBeNull();
    emojiOption!.click();

    // Profile B must NOT have been mutated by profile A's stale picker.
    expect(profileBData.categoryIcons).toBeUndefined();
  });

  it('closes ImportMarkerMapModal cleanly and preserves a newly opened modal when onSelect re-opens it', () => {
    const selected: string[] = [];
    openImportMarkerMapModal({
      marker: { rawName: 'Glucose' } as never,
      refLookup: {
        'biochemistry.glucose': { name: 'Glucose', unit: 'mmol/L', refMin: 3.9, refMax: 5.5 },
        'constructor.test': { name: 'Test', unit: '' },
      },
      onSelect: (key) => {
        selected.push(key);
        openImportMarkerMapModal({
          marker: { rawName: 'Urea' } as never,
          refLookup: { 'biochemistry.urea': { name: 'Urea', unit: 'mmol/L', refMin: 2.5, refMax: 7.5 } },
          onSelect: (nextKey) => { selected.push(nextKey); },
        });
      },
    });
    const firstResult = document.querySelector<HTMLElement>('[data-import-map-key="biochemistry.glucose"]');
    expect(firstResult).not.toBeNull();
    firstResult!.click();
    // Second modal opened synchronously inside onSelect must remain open and usable.
    const secondResult = document.querySelector<HTMLElement>('[data-import-map-key="biochemistry.urea"]');
    expect(secondResult).not.toBeNull();
    secondResult!.click();
    expect(selected).toEqual(['biochemistry.glucose', 'biochemistry.urea']);
    expect(document.querySelector('[data-import-marker-map-view]')).toBeNull();
  });
});

describe('Audit: Lab Ordering & Lab Display', () => {
  const original = {
    profile: state.currentProfile,
    data: state.importedData,
    thread: state.currentThreadId,
    history: state.chatHistory,
    view: state.currentView,
  };
  let profile = '';
  let key = '';

  beforeEach(async () => {
    profile = await createProfile('Audit Ordering Profile', { skipInitialSync: true });
    key = profileStorageKey(profile, 'imported');
    state.currentProfile = profile;
    state.importedData = createDefaultProfileData();
    state.currentThreadId = 'audit-thread';
    state.chatHistory = [];
    state.currentView = 'dashboard';
    localStorage.setItem('labcharts-active-profile', profile);
    setContextSourceEnabled(CONTEXT_SOURCE_IDS.LAB_MARKERS, true);
    setGroupInAIContext('Biochemistry', true);
    expect(await saveImportedData()).toBe(true);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    clearSyncSaveTimers();
    await storage.encryptedRemoveItem(key);
    await saveProfiles(getProfiles().filter(row => row.id !== profile));
    state.currentProfile = original.profile;
    state.importedData = original.data;
    state.currentThreadId = original.thread;
    state.chatHistory = original.history;
    state.currentView = original.view;
    invalidateActiveDataCache();
  });

  it('clamps invalid offset/limit in readLabOrderingControl and forbids re-previewing a bound lease', async () => {
    const dir = await readLabOrderingControl(profile, { offset: -10, limit: -5 });
    expect(dir.result.scopes).toHaveLength(1);
    expect(dir.result.nextOffset).toBe(1);

    const nanDir = await readLabOrderingControl(profile, { offset: Number.NaN, limit: Number.POSITIVE_INFINITY });
    expect(nanDir.result.scopes!.length).toBeGreaterThan(0);

    const read = await readLabOrderingControl(profile, { scopeId: 'markers.biochemistry', offset: -2, limit: 0 });
    expect('items' in read.result && read.result.items).toHaveLength(1);

    const patch1 = { scopeId: 'markers.biochemistry', move: { item: 'biochemistry.urea', before: 'biochemistry.glucose' } };
    const preview = await previewLabOrderingControl(read.leaseId!, patch1);
    bindLabOrderingControl({
      id: 'ctrl-1',
      action: 'labs.ordering',
      profileId: profile,
      threadId: 'audit-thread',
      leaseId: read.leaseId!,
      parameters: preview.patch,
      baseline: preview.review,
      reason: 'Audit bind check',
      evidence: 'Audit bind check',
    });
    // Attempting to overwrite a bound lease with a different move must fail.
    const patch2 = { scopeId: 'markers.biochemistry', move: { item: 'biochemistry.glucose', after: 'biochemistry.urea' } };
    await expect(previewLabOrderingControl(read.leaseId!, patch2)).rejects.toThrow(/Read this exact ordering scope again/);
  });

  it('ignores prototype scope names in projectNativeLabOrder and rejects prototype categories in labDisplayCommand', () => {
    const list = ['a', 'b'];
    expect(projectNativeLabOrder(list, x => x, {}, 'constructor')).toEqual(['a', 'b']);
    expect(projectNativeLabOrder(list, x => x, {}, 'toString')).toEqual(['a', 'b']);

    for (const bad of ['__proto__', 'constructor', 'prototype']) {
      expect(() => labDisplayCommand('markerDisplay', 'update', { category: bad })).toThrow('exact compatible category key');
    }
  });

  it('sanitizes labOrdering in mergeRestoredDisplayMetadata and recovers from NaN updatedAt in mergeRestoredProfileExtras', () => {
    const current: ImportedDataOperations = {};
    const poisoned = JSON.parse('{"__proto__":{"polluted":true},"sidebar":{"version":1}}') as Record<string, unknown>;
    mergeRestoredDisplayMetadata(current, { labOrdering: poisoned });
    expect(Object.hasOwn(current.labOrdering as Record<string, unknown>, '__proto__')).toBe(false);
    expect(Object.hasOwn(current.labOrdering as Record<string, unknown>, 'sidebar')).toBe(true);

    const currentInvalid: ImportedDataOperations = { labOrdering: { sidebar: { version: 1 } } };
    mergeRestoredDisplayMetadata(currentInvalid, { labOrdering: ['not-an-object'] as unknown as Record<string, unknown> });
    expect(currentInvalid.labOrdering).toEqual({ sidebar: { version: 1 } });

    const target: ImportedDataOperations = {
      biologyScoreContextAI: { summary: 'Old', updatedAt: 'corrupt-nan' as unknown as number },
    };
    mergeRestoredProfileExtras(target, {
      biologyScoreContextAI: { summary: 'Fresh', updatedAt: 1000 },
    });
    expect(target.biologyScoreContextAI).toEqual({ summary: 'Fresh', updatedAt: 1000 });
  });
});

describe('Audit: Adapters, Portable Profile Import & Auto-Import Feed', () => {
  let previousDeps: ReturnType<typeof configureAutoImportFeedRuntimeDeps> | undefined;

  afterEach(() => {
    if (previousDeps) {
      configureAutoImportFeedRuntimeDeps(previousDeps);
      previousDeps = undefined;
    }
    vi.restoreAllMocks();
  });

  it('handles malformed markers and prototype keys safely in Fatty Acids and BioStarks adapters', () => {
    const fa = getAdapterByTestType('fattyAcids');
    const faMarkers: AdapterParsedMarker[] = [
      { rawName: undefined as unknown as string, suggestedKey: 'x.__proto__' },
      { rawName: undefined as unknown as string, suggestedKey: 'x.constructor' },
      { rawName: undefined as unknown as string },
      { rawName: 'Omega-3 Index!', suggestedKey: 'fattyAcids.omega 3!' },
      { rawName: 'Omega-3 Index' },
    ];
    expect(() => normalizeWithAdapter(fa, faMarkers, 'zinzino.pdf', '', null)).not.toThrow();
    expect(faMarkers[0]!.suggestedKey).toBe('x.__proto__');
    expect(faMarkers[1]!.suggestedKey).toBe('x.constructor');
    expect(faMarkers[2]!.suggestedKey).toBeUndefined();
    expect(faMarkers[3]!.suggestedKey).toBe('zinzinoFA.omega3');
    expect(faMarkers[4]!.suggestedKey).toBe('zinzinoFA.Omega3Index');

    const bs = getAdapterByTestType('biostarks');
    const bsMarkers: AdapterParsedMarker[] = [
      { rawName: 123 as unknown as string, unit: 456 as unknown as string, mappedKey: 'electrolytes.toString' },
      { rawName: 'Magnesium', unit: 'µg/gHb', mappedKey: 'electrolytes.magnesium' },
    ];
    expect(() => normalizeWithAdapter(bs, bsMarkers, 'biostarks.pdf', '', null)).not.toThrow();
    expect(bsMarkers[1]!.suggestedKey).toBe('biostarksMineral.magnesium');
  });

  it('strips prototype keys in projectPortableProfileData and rejects malformed shared profiles in importNewSharedProfile', async () => {
    const raw = JSON.parse('{"customMarkers":{"__proto__":{"evil":1},"custom.ok":{"name":"OK"}},"categoryLabels":{"constructor":"bad","lipids":"Lipids"}}');
    const projected = projectPortableProfileData(raw);
    expect(Object.hasOwn(projected.customMarkers as Record<string, unknown>, '__proto__')).toBe(false);
    expect(Object.hasOwn(projected.customMarkers as Record<string, unknown>, 'custom.ok')).toBe(true);
    expect(Object.hasOwn(projected.categoryLabels as Record<string, unknown>, 'constructor')).toBe(false);
    expect((projected.categoryLabels as Record<string, unknown>).lipids).toBe('Lipids');

    await expect(importNewSharedProfile([])).rejects.toThrow('single portable profile');
    await expect(importNewSharedProfile({ version: 2, profile: ['bad'], entries: [] })).rejects.toThrow('single portable profile');
    await expect(importNewSharedProfile({ version: 2, profile: { name: 'Alice' }, entries: [null] })).rejects.toThrow('single portable profile');
  });

  it('blocks disallowed initial URLs before fetch in fetchAutoImportFeed and downloadAutoImportPdf', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    previousDeps = configureAutoImportFeedRuntimeDeps({ fetch: fetchMock as unknown as typeof fetch });

    await expect(fetchAutoImportFeed('http://192.168.1.20/feed.json')).rejects.toThrow(AutoImportFeedError);
    await expect(fetchAutoImportFeed('file:///etc/passwd')).rejects.toThrow(AutoImportFeedError);
    await expect(fetchAutoImportFeed('https://user:pass@docs.example.test/feed.json')).rejects.toThrow(AutoImportFeedError);

    await expect(downloadAutoImportPdf({ id: '1', title: 'R', url: 'http://192.168.1.20/1.pdf', created: null })).rejects.toThrow(AutoImportFeedError);
    await expect(downloadAutoImportPdf({ id: '1', title: 'R', url: 'file:///tmp/1.pdf', created: null }, 'https://docs.example.test/feed.json')).rejects.toThrow(AutoImportFeedError);
    await expect(downloadAutoImportPdf({ id: '1', title: 'R', url: 'https://user:pass@docs.example.test/1.pdf', created: null }, 'https://docs.example.test/feed.json')).rejects.toThrow(AutoImportFeedError);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sanitizes path traversal and control characters in both title and fallback id in autoImportFileName', () => {
    expect(autoImportFileName({ id: '../../etc/passwd', title: '///' })).toBe('report-etc passwd.pdf');
    expect(autoImportFileName({ id: '42', title: '..' })).toBe('report-42.pdf');
    expect(autoImportFileName({ id: '42', title: '.' })).toBe('report-42.pdf');
    expect(autoImportFileName({ id: 'a\u007fb/c', title: '   ' })).toBe('report-a b c.pdf');
    expect(autoImportFileName({ id: '1', title: 'Dr. Smith Lab Report' })).toBe('Dr. Smith Lab Report.pdf');
  });
});
