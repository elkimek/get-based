// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getBlob, setBlob, closeBlobDB } from '../js/blob-storage.js';
import {
  _setTestSessionKey,
  decryptKeyCache,
  encryptedGetItem,
  encryptedSetItem,
  getCachedKey,
  isUnlocked,
  updateKeyCache,
} from '../js/crypto.js';
import {
  ENCRYPTION_MANIFEST_KEY,
  deriveKey,
  encryptAesGcmString,
  formatEncryptedStringEnvelope,
  parseEncryptedStringEnvelope,
  verifyStoredDataKey,
  wrapDataKey,
} from '../js/crypto-passphrase-key.js';
import {
  configureCryptoUi,
  maybeShowBackupNudge,
  showEnableEncryptionModal,
} from '../js/crypto-ui.js';
import { saveImportedDataForProfile } from '../js/data.js';
import {
  clearTombstone,
  localHasRowsRemoteLacks,
  mergeImportedData,
  recordTombstone,
} from '../js/data-merge.js';
import { mergeLabEntry } from '../js/data-merge-lab-entries.js';
import { eraseAllLocalAppData } from '../js/data-wipe.js';
import {
  disposePassphraseDialog,
  preparePassphrasePresentation,
} from '../js/passphrase-component.js';
import {
  configureProfileDeps,
  configureProfileRuntimeDeps,
  createDefaultProfileData,
  deleteProfile,
  getProfiles,
  initProfilesCache,
  loadProfile,
  saveProfiles,
  updateProfileMeta,
} from '../js/profile.js';
import type { ProfileRecord } from '../js/profile.js';
import { migrateProfileData } from '../js/profile-data-migrations.js';
import { mergeProfileMutation, queueProfileDataWrite } from '../js/profile-data-writes.js';
import { mutateProfiles } from '../js/profile-list-store.js';
import {
  clearProfileReadBlock,
  isProfileReadBlocked,
  readProfileForLoad,
  resetProfileReadBlocks,
  setProfileDataTransitionActive,
} from '../js/profile-load-safety.js';
import {
  clearProfileStorage,
  configureProfileStorageCleanupDeps,
} from '../js/profile-storage-cleanup.js';
import { projectClientListRow } from '../js/client-list-presentation.js';
import {
  configureClientListFormRuntime,
  handleClientFormChange,
  handleClientFormSubmit,
  openClientForm,
  resetClientListFormState,
} from '../js/client-list-form.js';
import { configureClientListRuntimeDeps } from '../js/client-list-runtime.js';
import { state } from '../js/state.js';

const testWindow = window as Window & { __WEARABLES_TEST?: unknown };
const originalIndexedDB = globalThis.indexedDB;

function makeProfile(id: string, overrides: Partial<ProfileRecord> = {}): ProfileRecord {
  return {
    id,
    name: id,
    sex: null,
    dob: null,
    location: { country: '', zip: '' },
    tags: [],
    notes: '',
    status: 'active',
    avatar: null,
    height: null,
    heightUnit: 'cm',
    createdAt: 1000,
    lastUpdated: 1000,
    pinned: false,
    ...overrides,
  };
}

describe('Wave 1A audit regressions: profiles, data persistence, crypto, wipe & client list', () => {
  let savedState: typeof state;
  let prevProfileDeps: ReturnType<typeof configureProfileDeps>;
  let prevRuntimeDeps: ReturnType<typeof configureProfileRuntimeDeps>;
  let prevCleanupDeps: ReturnType<typeof configureProfileStorageCleanupDeps>;
  let prevCryptoUiDeps: ReturnType<typeof configureCryptoUi>;
  let prevClientListRuntimeDeps: ReturnType<typeof configureClientListRuntimeDeps>;
  let prevFormRuntime: ReturnType<typeof configureClientListFormRuntime>;

  beforeEach(async () => {
    savedState = { ...state };
    localStorage.clear();
    sessionStorage.clear();
    await closeBlobDB();
    globalThis.indexedDB = new IDBFactory();
    vi.stubGlobal('crypto', webcrypto);
    testWindow.__WEARABLES_TEST = true;
    await _setTestSessionKey(null);
    resetProfileReadBlocks();
    resetClientListFormState();
    prevProfileDeps = configureProfileDeps({
      showNotification: vi.fn(),
      showConfirmDialog: vi.fn(async () => true),
      deleteProfileFromRelay: vi.fn(async () => {}),
    });
    prevRuntimeDeps = configureProfileRuntimeDeps({
      invalidateProfileContextCache: vi.fn(),
      reloadProfileRuntimeShell: vi.fn(),
      refreshProfileWearables: vi.fn(),
      refreshProfileButton: vi.fn(),
      dispatchProfileSwitched: vi.fn(),
    });
    prevCleanupDeps = configureProfileStorageCleanupDeps({});
    prevCryptoUiDeps = configureCryptoUi({});
    prevClientListRuntimeDeps = configureClientListRuntimeDeps({
      renderProfileButton: vi.fn(),
      showNotification: vi.fn(),
      navigate: vi.fn(),
    });
    prevFormRuntime = configureClientListFormRuntime({
      closeClientList: vi.fn(),
      renderClientList: vi.fn(),
    });
  });

  afterEach(async () => {
    disposePassphraseDialog();
    resetClientListFormState();
    resetProfileReadBlocks();
    await _setTestSessionKey(null);
    delete testWindow.__WEARABLES_TEST;
    await closeBlobDB();
    globalThis.indexedDB = originalIndexedDB;
    configureProfileDeps(prevProfileDeps);
    configureProfileRuntimeDeps(prevRuntimeDeps);
    configureProfileStorageCleanupDeps(prevCleanupDeps);
    configureCryptoUi(prevCryptoUiDeps);
    configureClientListRuntimeDeps(prevClientListRuntimeDeps);
    configureClientListFormRuntime(prevFormRuntime);
    Object.assign(state, savedState);
    localStorage.clear();
    sessionStorage.clear();
    document.body.innerHTML = '';
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  // ═══════════════════════════════════════════════
  // 1. Storage, Data Wipe & Prefix Isolation
  // ═══════════════════════════════════════════════
  describe('data wipe and profile storage cleanup', () => {
    it('closes open labcharts-blobs connection before eraseAllLocalAppData deletes IndexedDB', async () => {
      await setBlob('labcharts-default-imported', JSON.stringify(createDefaultProfileData()));
      expect(await getBlob('labcharts-default-imported')).not.toBeNull();

      localStorage.setItem('labcharts-encryption-enabled', 'true');
      await _setTestSessionKey('WipeSession1!');
      updateKeyCache('labcharts-api-key', 'secret-in-memory');
      await expect(readProfileForLoad('blocked-prof', () => Promise.reject(new Error('fail')), () => {})).rejects.toThrow('fail');
      localStorage.setItem('wearables-mock-off', 'true');
      localStorage.setItem('wearables-strip-collapsed', '1');

      await expect(eraseAllLocalAppData()).resolves.toBeUndefined();

      expect(isUnlocked()).toBe(false);
      expect(getCachedKey('labcharts-api-key')).toBeNull();
      expect(isProfileReadBlocked('blocked-prof')).toBe(false);
      expect(localStorage.getItem('wearables-mock-off')).toBeNull();
      expect(localStorage.getItem('wearables-strip-collapsed')).toBeNull();
      const remaining = (await indexedDB.databases()).map(d => d.name);
      expect(remaining).not.toContain('labcharts-blobs');
    });

    it('discovers fallback profile databases from localStorage keys when profile list is encrypted and databases() is absent', async () => {
      localStorage.setItem('labcharts-profiles', 'v1:encrypted');
      localStorage.setItem('labcharts-extra_prof-imported', 'v1:blob');
      const deleted: string[] = [];
      globalThis.indexedDB = ({
        deleteDatabase: vi.fn((name: string) => {
          deleted.push(name);
          const req: { onsuccess?: () => void } = {};
          queueMicrotask(() => req.onsuccess?.());
          return req;
        }),
      } as unknown as IDBFactory);

      await eraseAllLocalAppData();

      expect(deleted).toContain('labcharts-wearables-extra_prof');
      expect(deleted).toContain('labcharts-cycle-extra_prof');
      expect(deleted).toContain('getbased-nutrition-extra_prof');
    });

    it('does not delete sibling profile keys when profile IDs share a hyphenated prefix and clears read blocks', async () => {
      state.profiles = [makeProfile('alpha'), makeProfile('alpha-2')];
      localStorage.setItem('labcharts-alpha-units', 'US');
      localStorage.setItem('labcharts-alpha-chat-threads', '[]');
      localStorage.setItem('labcharts-alpha-2-units', 'EU');
      localStorage.setItem('labcharts-alpha-2-imported', '{"entries":[]}');
      localStorage.setItem('labcharts-alpha-2-chat-threads', '[{"id":"t1"}]');

      await expect(readProfileForLoad('alpha', () => Promise.reject(new Error('read err')), () => {})).rejects.toThrow();
      expect(isProfileReadBlocked('alpha')).toBe(true);

      await clearProfileStorage('alpha');

      expect(localStorage.getItem('labcharts-alpha-units')).toBeNull();
      expect(localStorage.getItem('labcharts-alpha-chat-threads')).toBeNull();
      expect(localStorage.getItem('labcharts-alpha-2-units')).toBe('EU');
      expect(localStorage.getItem('labcharts-alpha-2-imported')).toBe('{"entries":[]}');
      expect(localStorage.getItem('labcharts-alpha-2-chat-threads')).toBe('[{"id":"t1"}]');
      expect(isProfileReadBlocked('alpha')).toBe(false);
    });
  });

  // ═══════════════════════════════════════════════
  // 2. Profile Persistence, Concurrency & Write Safety
  // ═══════════════════════════════════════════════
  describe('profile write concurrency and persistence safety', () => {
    it('enforces expectedLabPanelRecords even when baseData and other expected* options are omitted', async () => {
      const profileId = 'panel-expect-only';
      const existingData = {
        ...createDefaultProfileData(),
        entries: [{ date: '2026-05-01', panelId: 'panel-1', markers: { 'biochemistry.glucose': 5.1 } }],
      };
      await encryptedSetItem(`labcharts-${profileId}-imported`, JSON.stringify(existingData));

      const onConflict = vi.fn();
      const staleOk = await saveImportedDataForProfile(profileId, {
        ...existingData,
        contextNotes: 'attempted overwrite',
      }, {
        forceProfileScope: true,
        expectedLabPanelRecords: [{ panelId: 'panel-1', value: [] }],
        onContextFieldConflict: onConflict,
      });

      expect(staleOk).toBe(false);
      expect(onConflict).toHaveBeenCalledOnce();
      const stored = JSON.parse((await encryptedGetItem(`labcharts-${profileId}-imported`))!) as { contextNotes: string };
      expect(stored.contextNotes).toBe('');
    });

    it('preserves labPanelTombstones monotonically when a stale writer omits the field', () => {
      const base = {
        labPanelTombstones: { 'lp_panelA.2026-05-01': { deletedAt: 100, restoredAt: 0, updatedAt: 100 } },
        contextNotes: 'before',
      };
      const next = { contextNotes: 'after' };
      const latest = {
        labPanelTombstones: {
          'lp_panelA.2026-05-01': { deletedAt: 100, restoredAt: 0, updatedAt: 100 },
          'lp_panelB.2026-05-02': { deletedAt: 200, restoredAt: 0, updatedAt: 200 },
        },
        contextNotes: 'before',
      };

      const merged = mergeProfileMutation(base, next, latest) as Record<string, unknown>;
      expect(merged.contextNotes).toBe('after');
      expect(merged.labPanelTombstones).toEqual({
        'lp_panelA.2026-05-01': { deletedAt: 100, restoredAt: 0, updatedAt: 100 },
        'lp_panelB.2026-05-02': { deletedAt: 200, restoredAt: 0, updatedAt: 200 },
      });
    });

    it('does not resurrect a concurrently deleted profile during saveProfiles rebase', async () => {
      let durable = [makeProfile('keep'), makeProfile('victim')];
      configureProfileDeps({
        encryptedGetItem: async () => JSON.stringify(durable),
        encryptedSetItem: async (_key, value) => { durable = JSON.parse(value); },
      });
      state.profiles = structuredClone(durable);

      const staleSnapshot = getProfiles();
      // Another tab deletes 'victim'
      durable = [makeProfile('keep')];
      // Stale snapshot modifies 'victim' and saves
      staleSnapshot.find(p => p.id === 'victim')!.notes = 'stale edit after delete';
      staleSnapshot.find(p => p.id === 'keep')!.notes = 'keep edit';

      await saveProfiles(staleSnapshot);

      expect(durable.map(p => p.id)).toEqual(['keep']);
      expect(durable[0]!.notes).toBe('keep edit');
    });

    it('migrates and persists profiles missing tags during initProfilesCache and clones state.profiles on persist', async () => {
      const writes: string[] = [];
      const rawProfile = {
        id: 'legacy-no-tags',
        name: 'Legacy',
        notes: '',
        status: 'active',
        createdAt: 100,
        lastUpdated: 100,
        pinned: false,
        height: null,
        heightUnit: 'cm',
      };
      let stored = JSON.stringify([rawProfile]);
      configureProfileDeps({
        encryptedGetItem: async () => stored,
        encryptedSetItem: async (_key, value) => { writes.push(value); stored = value; },
      });

      await initProfilesCache();

      expect(writes).toHaveLength(1);
      expect((JSON.parse(writes[0]!) as ProfileRecord[])[0]!.tags).toEqual([]);

      // Mutating object returned from mutateProfiles must not mutate state.profiles
      const leaked = await mutateProfiles(profiles => {
        profiles[0]!.name = 'Updated';
        return { changed: true, value: profiles[0]! };
      });
      leaked.name = 'Mutated After Persist';
      expect(getProfiles()[0]!.name).toBe('Updated');
    });

    it('routes non-object JSON arrays in loadProfile into corrupt recovery instead of installing an Array', async () => {
      const notify = vi.fn();
      configureProfileDeps({ showNotification: notify });
      await encryptedSetItem('labcharts-arr-corrupt-imported', '[]');

      await loadProfile('arr-corrupt');

      expect(Array.isArray(state.importedData)).toBe(false);
      expect(state.importedData.entries).toEqual([]);
      expect(await getBlob('labcharts-arr-corrupt-imported-corrupt')).toBe('[]');
      expect(notify).toHaveBeenCalledWith(expect.stringContaining('corrupted'), 'error', 12000);
    });

    it('updateProfileMeta blocks prototype pollution and _syncMetadataAt and invalidates active context cache', async () => {
      let durable = [makeProfile('active-1')];
      const invalidate = vi.fn();
      configureProfileDeps({
        encryptedGetItem: async () => JSON.stringify(durable),
        encryptedSetItem: async (_key, value) => { durable = JSON.parse(value); },
      });
      configureProfileRuntimeDeps({ invalidateProfileContextCache: invalidate });
      state.currentProfile = 'active-1';
      state.profiles = structuredClone(durable);

      const hostile = JSON.parse('{"name":"Safe","__proto__":{"polluted":true},"_syncMetadataAt":9999999999999}');
      await updateProfileMeta('active-1', hostile);

      expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
      expect(durable[0]!.name).toBe('Safe');
      expect(durable[0]!._syncMetadataAt).not.toBe(9999999999999);
      expect(invalidate).toHaveBeenCalledOnce();
    });

    it('deleteProfile re-checks durable list after confirmation, handles corrupt JSON, serializes with writes, and emits one delete event + switch event', async () => {
      let durable = [makeProfile('p1'), makeProfile('p2')];
      const dispatchSwitched = vi.fn();
      let resolveConfirm!: (value: boolean) => void;
      configureProfileDeps({
        encryptedGetItem: async key => key === 'labcharts-profiles' ? JSON.stringify(durable) : encryptedGetItem(key, { throwOnDecryptError: true }),
        encryptedSetItem: async (key, value) => {
          if (key === 'labcharts-profiles') durable = JSON.parse(value);
          else await encryptedSetItem(key, value);
        },
        showConfirmDialog: () => new Promise<boolean>(resolve => { resolveConfirm = resolve; }),
      });
      configureProfileRuntimeDeps({ dispatchProfileSwitched: dispatchSwitched });
      state.profiles = structuredClone(durable);
      state.currentProfile = 'p1';

      // Case 1: Sibling profile disappears before user confirms -> cannot delete last remaining profile
      const blockedDelete = deleteProfile('p1');
      durable = [makeProfile('p1')];
      resolveConfirm(true);
      await blockedDelete;
      expect(durable.map(p => p.id)).toEqual(['p1']);

      // Case 2: Corrupt JSON profile can still be deleted, serialized after in-flight write, single delete event, and switch event
      durable = [makeProfile('p1'), makeProfile('p2')];
      state.profiles = structuredClone(durable);
      await encryptedSetItem('labcharts-p1-imported', '{corrupt-json');

      const deleteEvents: string[] = [];
      const onDeleted = (ev: Event) => deleteEvents.push((ev as CustomEvent<{ profileId: string }>).detail.profileId);
      globalThis.addEventListener('labcharts-profile-deleted', onDeleted);

      let releaseInFlightWrite!: () => void;
      const inFlight = queueProfileDataWrite('p1', async () => {
        await new Promise<void>(resolve => { releaseInFlightWrite = resolve; });
        await encryptedSetItem('labcharts-p1-imported', '{corrupt-json-still');
      });

      const deleting = deleteProfile('p1');
      resolveConfirm(true);
      await Promise.resolve();
      releaseInFlightWrite();
      await Promise.all([inFlight, deleting]);

      globalThis.removeEventListener('labcharts-profile-deleted', onDeleted);

      expect(await encryptedGetItem('labcharts-p1-imported')).toBeNull();
      expect(durable.map(p => p.id)).toEqual(['p2']);
      expect(deleteEvents).toEqual(['p1']);
      expect(state.currentProfile).toBe('p2');
      expect(dispatchSwitched).toHaveBeenCalledWith('p2');
    });
  });

  // ═══════════════════════════════════════════════
  // 3. Data Merge & Migrations
  // ═══════════════════════════════════════════════
  describe('data merge and migration safety', () => {
    it('does not mutate remote.lightEnvironment so localHasRowsRemoteLacks detects local-only rooms/screens after merge', () => {
      const local = {
        lightEnvironment: {
          rooms: [{ id: 'room-local', name: 'Office', updatedAt: 200 }],
          screens: [{ id: 'screen-local', name: 'Monitor', updatedAt: 200 }],
        },
      };
      const remote = {
        lightEnvironment: {
          homeType: 'apartment',
          rooms: [{ id: 'room-remote', name: 'Bedroom', updatedAt: 100 }],
          screens: [],
        },
      };
      const remoteSnapshot = structuredClone(remote);

      const merged = mergeImportedData(local, remote);

      expect(remote).toEqual(remoteSnapshot);
      expect(merged.lightEnvironment).not.toBe(remote.lightEnvironment);
      expect((merged.lightEnvironment as { rooms: unknown[] }).rooms).toHaveLength(2);
      expect(localHasRowsRemoteLacks(local, remote)).toBe(true);
    });

    it('blocks prototype pollution across mergeImportedData, tombstones, and mergeLabEntry', () => {
      const hostileLocal = JSON.parse('{"markerNotes":{"__proto__":{"polluted":1},"safe":"ok"}}');
      const hostileRemote = JSON.parse('{"markerNotes":{"__proto__":{"polluted":2},"other":"yes"}}');
      const merged = mergeImportedData(hostileLocal, hostileRemote);

      expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
      expect(Object.prototype.hasOwnProperty.call(merged.markerNotes, '__proto__')).toBe(false);

      const doc: Record<string, unknown> = {};
      recordTombstone(doc, '__proto__', 'evil');
      recordTombstone(doc, 'sunSessions', '__proto__');
      clearTombstone(doc, '__proto__', 'evil');
      expect(doc._deleted).toBeUndefined();

      const mergedEntry = mergeLabEntry(
        JSON.parse('{"date":"2026-05-01","markers":{"__proto__":99,"biochemistry.glucose":5.2}}'),
        JSON.parse('{"date":"2026-05-01","markers":{"constructor":88,"biochemistry.glucose":5.4}}'),
      );
      expect(Object.prototype.hasOwnProperty.call(mergedEntry.markers, '__proto__')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(mergedEntry.markers, 'constructor')).toBe(false);
      expect(mergedEntry.markers!['biochemistry.glucose']).toBe(5.4);
    });

    it('migrateProfileData survives malformed legacy fields and keeps hematocrit 0/NaN untouched while converting fractions idempotently', () => {
      const malformed: Record<string, unknown> = {
        sleepCircadian: { issues: 'not-an-array', note: 'legacy' },
        circadian: 123,
        sleep: null,
        fieldExperts: { bad: true },
        fieldLens: '  functional  ',
        customMarkers: { broken: null, validFA: { name: 'EPA', unit: '%', group: 'Fatty Acids', singlePoint: true } },
        entries: [
          null,
          { date: '2026-01-01', markers: { 'hematology.hematocrit': 0.45 } },
          { date: '2026-02-01', markers: { 'hematology.hematocrit': 0 } },
          { date: '2026-03-01', markers: { 'hematology.hematocrit': Number.NaN } },
        ],
        refOverrides: { 'hematology.hematocrit': { refMin: 0.36, refMax: 0.48, optimalMin: 0 } },
      };

      const once = migrateProfileData(malformed);
      const twice = migrateProfileData(structuredClone(once));

      expect(once.interpretiveLens).toBe('  functional  ');
      expect(once.entries).toHaveLength(3);
      expect((once.entries![0] as { markers: Record<string, number> }).markers['hematology.hematocrit']).toBe(45);
      expect((once.entries![1] as { markers: Record<string, number> }).markers['hematology.hematocrit']).toBe(0);
      expect(Number.isNaN((once.entries![2] as { markers: Record<string, number> }).markers['hematology.hematocrit']!)).toBe(true);
      expect(once.refOverrides!['hematology.hematocrit']).toEqual({ refMin: 36, refMax: 48, optimalMin: 0 });
      expect((twice.entries![0] as { markers: Record<string, number> }).markers['hematology.hematocrit']).toBe(45);
    });
  });

  // ═══════════════════════════════════════════════
  // 4. Crypto, Passphrase & Backup Nudge
  // ═══════════════════════════════════════════════
  describe('crypto, passphrase safety and backup nudge', () => {
    it('parseEncryptedStringEnvelope returns null on corrupt base64 and decryptKeyCache still loads valid keys', async () => {
      expect(parseEncryptedStringEnvelope('v1:aad:!!!:@@@')).toBeNull();
      expect(parseEncryptedStringEnvelope('v1:!!!:@@@')).toBeNull();

      localStorage.setItem('labcharts-encryption-enabled', 'true');
      await _setTestSessionKey('KeyCachePass1!');
      localStorage.setItem('labcharts-api-key', 'v1:aad:!!!invalid-base64!!!:@@@');
      await encryptedSetItem('labcharts-venice-key', 'valid-venice-secret');

      await expect(decryptKeyCache()).resolves.toBeUndefined();
      expect(getCachedKey('labcharts-venice-key')).toBe('valid-venice-secret');
      expect(getCachedKey('labcharts-api-key')).toBeNull();
    });

    it('rejects prepareEncryption when encryption is already enabled or a manifest exists', async () => {
      await preparePassphrasePresentation();
      localStorage.setItem('labcharts-encryption-enabled', 'true');
      localStorage.setItem(ENCRYPTION_MANIFEST_KEY, 'v2:existing-manifest');

      // Use real crypto-wired prepareEncryption via showEnableEncryptionModal
      showEnableEncryptionModal();
      const input1 = document.getElementById('passphrase-set-input') as HTMLInputElement;
      const input2 = document.getElementById('passphrase-confirm-input') as HTMLInputElement;
      input1.value = 'StrongPass1!';
      input1.dispatchEvent(new Event('input', { bubbles: true }));
      input2.value = 'StrongPass1!';
      input2.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('passphrase-set-btn')!.click();

      await vi.waitFor(() => {
        expect(document.getElementById('passphrase-set-error')?.textContent).toContain('already enabled');
      });
      expect(localStorage.getItem(ENCRYPTION_MANIFEST_KEY)).toBe('v2:existing-manifest');
    });

    it('legacy v1 manifest unlock verifies against other encrypted sensitive keys when labcharts-profiles is absent', async () => {
      await preparePassphrasePresentation();
      const salt = webcrypto.getRandomValues(new Uint8Array(16));
      const saltB64 = Buffer.from(salt).toString('base64');
      localStorage.setItem(ENCRYPTION_MANIFEST_KEY, saltB64);
      localStorage.setItem('labcharts-encryption-enabled', 'true');

      const realKey = await deriveKey('CorrectLegacy1!', salt);
      const { iv, ciphertext } = await encryptAesGcmString(realKey, 'secret-key', 'labcharts-api-key');
      localStorage.setItem('labcharts-api-key', formatEncryptedStringEnvelope(iv, ciphertext, true));

      const unlocked = vi.fn();
      const { showPassphraseModal } = await import('../js/crypto-ui.js');
      showPassphraseModal(unlocked);
      const input = document.getElementById('passphrase-unlock-input') as HTMLInputElement;
      input.value = 'WrongLegacy1!';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('passphrase-unlock-btn')!.click();

      await vi.waitFor(() => {
        expect(document.getElementById('passphrase-error')?.textContent).toContain('Wrong passphrase');
      });
      expect(unlocked).not.toHaveBeenCalled();
      expect(isUnlocked()).toBe(false);
    });

    it('maybeShowBackupNudge triggers for IDB/encrypted profiles using in-memory importedData', async () => {
      await preparePassphrasePresentation();
      vi.useFakeTimers();
      localStorage.setItem('labcharts-profiles', 'v1:encrypted-profiles-list');
      state.importedData = { ...createDefaultProfileData(), entries: [{ date: '2026-05-01', markers: { 'biochemistry.glucose': 5 } }] };

      maybeShowBackupNudge();
      vi.advanceTimersByTime(600);

      expect(document.getElementById('backup-nudge-download')).not.toBeNull();
    });

    it('ignores cross-tab data-changed broadcasts while a profile data transition is active', async () => {
      let broadcastListener: ((ev: { data: unknown }) => Promise<void>) | null = null;
      const closeSpy = vi.fn();
      class FakeBroadcastChannel {
        close = closeSpy;
        postMessage = vi.fn();
        set onmessage(fn: ((ev: { data: unknown }) => Promise<void>) | null) { broadcastListener = fn; }
      }
      vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);

      const { initBroadcastChannel } = await import('../js/crypto.js');
      initBroadcastChannel();
      initBroadcastChannel();
      expect(closeSpy).toHaveBeenCalledOnce();

      state.currentProfile = 'target-b';
      const oldData = { ...createDefaultProfileData(), contextNotes: 'Profile A live data' };
      state.importedData = oldData;
      await encryptedSetItem('labcharts-target-b-imported', JSON.stringify({ ...createDefaultProfileData(), contextNotes: 'Profile B remote data' }));

      setProfileDataTransitionActive(true);
      const listener = broadcastListener as ((ev: { data: unknown }) => Promise<void>) | null;
      await listener?.({ data: { type: 'data-changed', profileId: 'target-b' } });
      expect(state.importedData.contextNotes).toBe('Profile A live data');
    });
  });

  // ═══════════════════════════════════════════════
  // 5. Client List & Profile Form Isolation & Validation
  // ═══════════════════════════════════════════════
  describe('client list and profile form safety', () => {
    it('isolates mtDNA haplogroup and BMI weight to the active profile when editing another client', async () => {
      document.body.innerHTML = '<div id="client-list-modal"></div>';
      const notify = vi.fn();
      configureClientListRuntimeDeps({ showNotification: notify });
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 1; });

      state.currentProfile = 'profile-a';
      state.profiles = [
        makeProfile('profile-a', { name: 'Alice', height: 170 }),
        makeProfile('profile-b', { name: 'Bob', height: 180 }),
      ];
      state.importedData = {
        ...createDefaultProfileData(),
        genetics: { mtdna: { haplogroup: 'H1', coupling: { shortLabel: 'Coupled' } } },
        wearableSummary: { metrics: { weight: { latest: 70 } } },
      } as typeof state.importedData;

      openClientForm('profile-b');

      // Bob's form must not display Alice's coupling label or compute BMI from Alice's weight
      expect(document.getElementById('cl-hg-coupling')?.textContent).toBe('');
      expect(document.getElementById('cl-bmi-display')?.textContent).toBe('add weight');

      // Attempting to change haplogroup while editing Bob must not mutate Alice's genetics
      const select = document.getElementById('cl-haplogroup') as HTMLSelectElement;
      const opt = document.createElement('option');
      opt.value = 'J1';
      opt.textContent = 'J1';
      select.appendChild(opt);
      select.value = 'J1';
      handleClientFormChange('haplogroup-changed', select);
      await Promise.resolve();

      expect(select.value).toBe('');
      expect(state.importedData.genetics?.mtdna?.haplogroup).toBe('H1');
      expect(notify).toHaveBeenCalledWith(expect.stringContaining('Switch to this profile first'), 'info');
    });

    it('validates future DOB and negative/out-of-range height and guards against double-submit', async () => {
      document.body.innerHTML = '<div id="client-list-modal"></div>';
      const notify = vi.fn();
      let writes = 0;
      let finishWrite!: () => void;
      let durable = [makeProfile('default')];
      configureClientListRuntimeDeps({ showNotification: notify });
      configureProfileDeps({
        encryptedGetItem: async () => JSON.stringify(durable),
        encryptedSetItem: async (_key, value) => {
          writes++;
          await new Promise<void>(resolve => { finishWrite = resolve; });
          durable = JSON.parse(value);
        },
      });
      state.profiles = structuredClone(durable);
      state.currentProfile = 'default';
      vi.stubGlobal('requestAnimationFrame', () => 0);

      openClientForm();
      const nameInput = document.getElementById('cl-name') as HTMLInputElement;
      const dobInput = document.getElementById('cl-dob') as HTMLInputElement;
      const heightInput = document.getElementById('cl-height') as HTMLInputElement;

      // Future DOB rejected
      nameInput.value = 'New Client';
      dobInput.value = '2099-05-01';
      handleClientFormSubmit('save-form', new Event('submit', { cancelable: true }));
      expect(writes).toBe(0);
      expect(notify).toHaveBeenCalledWith(expect.stringContaining('date of birth'), 'error');

      // Negative height rejected
      notify.mockClear();
      dobInput.value = '1990-05-01';
      heightInput.value = '-170';
      handleClientFormSubmit('save-form', new Event('submit', { cancelable: true }));
      expect(writes).toBe(0);
      expect(notify).toHaveBeenCalledWith(expect.stringContaining('positive height'), 'error');

      // Valid submission: rapid double-submit creates only one profile
      notify.mockClear();
      heightInput.value = '175';
      handleClientFormSubmit('save-form', new Event('submit', { cancelable: true }));
      handleClientFormSubmit('save-form', new Event('submit', { cancelable: true }));
      await vi.waitFor(() => expect(writes).toBe(1));
      finishWrite();
      await vi.waitFor(() => expect(durable).toHaveLength(2));
      expect(writes).toBe(1);
    });

    it('rejects data:image/svg+xml avatars in client-list presentation and form preview', () => {
      const svgAvatar = 'data:image/svg+xml;base64,PHN2Zy8+';
      const row = projectClientListRow(makeProfile('svg', { name: 'Sam', avatar: svgAvatar }), null, () => '', () => '#123456');
      expect(row.avatar).toEqual({ kind: 'initial', color: '#123456', initial: 'S' });

      const validAvatar = 'data:image/png;base64,iVBORw0KGgo=';
      const okRow = projectClientListRow(makeProfile('png', { name: 'Pat', avatar: validAvatar }), null, () => '', () => '#123456');
      expect(okRow.avatar).toEqual({ kind: 'image', source: validAvatar });
    });

    it('clears stale tag filter when the last profile with that tag is untagged', async () => {
      document.body.innerHTML = '<div id="client-list-overlay"><div id="client-list-modal"></div></div>';
      const clientListImpl = await import('../js/client-list-impl.js');
      let durable = [makeProfile('a', { name: 'Alice', tags: ['vip'] }), makeProfile('b', { name: 'Bob', tags: [] })];
      configureProfileDeps({
        encryptedGetItem: async () => JSON.stringify(durable),
        encryptedSetItem: async (_key, value) => { durable = JSON.parse(value); },
      });
      state.profiles = structuredClone(durable);
      localStorage.setItem('labcharts-active-profile', 'a');

      // Render directly via tag filter click after seeding the list
      await updateProfileMeta('a', { tags: ['vip'] });
      const modal = document.getElementById('client-list-modal')!;
      // Trigger openClientList without stylesheet hang by stubbing document.createElement link onload
      const origCreate = document.createElement.bind(document);
      vi.spyOn(document, 'createElement').mockImplementation(((tag: string, options?: ElementCreationOptions) => {
        const el = origCreate(tag, options);
        if (tag.toLowerCase() === 'link') queueMicrotask(() => el.dispatchEvent(new Event('load')));
        return el;
      }) as typeof document.createElement);

      await clientListImpl.openClientList();
      const vipChip = modal.querySelector<HTMLButtonElement>('[data-cl-action="tag-filter"][data-cl-tag="vip"]');
      expect(vipChip).not.toBeNull();
      vipChip!.click();
      expect(modal.querySelectorAll('.cl-row')).toHaveLength(1);

      // Remove tag from Alice -> list must auto-clear the dead tag filter and show both rows
      await updateProfileMeta('a', { tags: [] });
      const pinBtn = modal.querySelector<HTMLButtonElement>('[data-cl-action="toggle-menu"]');
      expect(pinBtn).not.toBeNull();
      // Re-render by toggling sort
      const sort = modal.querySelector<HTMLSelectElement>('.cl-sort')!;
      sort.value = 'az';
      sort.dispatchEvent(new Event('change', { bubbles: true }));

      expect(modal.querySelectorAll('.cl-row')).toHaveLength(2);
      expect(modal.querySelector('.cl-empty')).toBeNull();
    });
  });

  it('clears individual profile read blocks cleanly', async () => {
    await expect(readProfileForLoad('one', () => Promise.reject(new Error('boom')), () => {})).rejects.toThrow();
    expect(isProfileReadBlocked('one')).toBe(true);
    clearProfileReadBlock('one');
    expect(isProfileReadBlocked('one')).toBe(false);
  });

  // ═══════════════════════════════════════════════
  // 6. Greptile Review Follow-up Regressions
  // ═══════════════════════════════════════════════
  describe('review follow-up regressions', () => {
    it('serializes concurrent deletions of the last two profiles so one survivor always remains', async () => {
      let durable = [makeProfile('a'), makeProfile('b')];
      const notify = vi.fn();
      configureProfileDeps({
        showConfirmDialog: async () => true,
        showNotification: notify,
        deleteProfileFromRelay: () => {},
        encryptedGetItem: async () => JSON.stringify(durable),
        encryptedSetItem: async (_key, value) => { durable = JSON.parse(value); },
      });
      let releaseFirstCleanup!: () => void;
      const firstCleanupBlocked = new Promise<void>(resolve => { releaseFirstCleanup = resolve; });
      let calls = 0;
      configureProfileStorageCleanupDeps({
        deleteWearablesDB: async () => {
          if (++calls === 1) await firstCleanupBlocked;
        },
        deleteCycleDB: async () => {},
        deleteNutritionDB: async () => {},
        encryptedRemoveItem: async () => {},
        getBlobKeys: async () => [],
        getDatabaseNames: async () => [],
      });
      state.profiles = structuredClone(durable);
      state.currentProfile = 'a';

      const deleteA = deleteProfile('a');
      const deleteB = deleteProfile('b');
      await new Promise<void>(resolve => setTimeout(resolve, 10));
      releaseFirstCleanup();
      await Promise.all([deleteA, deleteB]);

      expect(durable.map(p => p.id)).toEqual(['b']);
      expect(notify).toHaveBeenCalledWith('Cannot delete the last profile', 'error');
    });

    it('eraseAllLocalAppData discovers inactive IDB blob profiles when indexedDB.databases() is unavailable', async () => {
      await setBlob('labcharts-second-client-imported', 'v1:encrypted-blob');
      localStorage.setItem('labcharts-active-profile', 'default');
      localStorage.setItem('labcharts-profiles', 'v1:encrypted-profiles');
      state.profiles = null;
      state.currentProfile = 'default';

      const realIdb = globalThis.indexedDB;
      const deletedNames: string[] = [];
      globalThis.indexedDB = {
        open: realIdb.open.bind(realIdb),
        deleteDatabase: (name: string) => {
          deletedNames.push(name);
          return realIdb.deleteDatabase(name);
        },
      } as unknown as IDBFactory;

      await eraseAllLocalAppData();

      expect(deletedNames).toContain('labcharts-wearables-second-client');
      expect(deletedNames).toContain('labcharts-cycle-second-client');
      expect(deletedNames).toContain('getbased-nutrition-second-client');
      expect(deletedNames).toContain('labcharts-blobs');
    });

    it('clearProfileStorage preserves hyphenated sibling keys discovered from encrypted profiles/blobs when state.profiles is stale', async () => {
      localStorage.setItem('labcharts-encryption-enabled', 'true');
      await _setTestSessionKey('SiblingPass1!');
      await encryptedSetItem('labcharts-profiles', JSON.stringify([makeProfile('alpha'), makeProfile('alpha-2')]));
      await setBlob('labcharts-alpha-2-imported', 'v1:sibling-blob');
      localStorage.setItem('labcharts-alpha-units', 'SI');
      localStorage.setItem('labcharts-alpha-2-units', 'US');
      // Simulate a stale tab whose state.profiles predates alpha-2
      state.profiles = [makeProfile('alpha')];

      configureProfileStorageCleanupDeps({
        encryptedGetItem,
        deleteWearablesDB: async () => {},
        deleteCycleDB: async () => {},
        deleteNutritionDB: async () => {},
        encryptedRemoveItem: async () => {},
        getBlobKeys: async () => ['labcharts-alpha-2-imported'],
        getDatabaseNames: async () => [],
      });

      await clearProfileStorage('alpha');

      expect(localStorage.getItem('labcharts-alpha-units')).toBeNull();
      expect(localStorage.getItem('labcharts-alpha-2-units')).toBe('US');
    });

    it('v2 unlock trusts authenticated key unwrap and legacy verifyStoredDataKey skips malformed candidates', async () => {
      await preparePassphrasePresentation();
      const dek = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
      const v2Manifest = await wrapDataKey('ValidV2Pass1!', dek);
      localStorage.setItem(ENCRYPTION_MANIFEST_KEY, v2Manifest);
      localStorage.setItem('labcharts-encryption-enabled', 'true');
      localStorage.setItem('labcharts-api-key', 'v1:aad:!!!corrupt-base64!!!:@@@');

      const unlocked = vi.fn();
      const { showPassphraseModal } = await import('../js/crypto-ui.js');
      showPassphraseModal(unlocked);
      const input = document.getElementById('passphrase-unlock-input') as HTMLInputElement;
      input.value = 'ValidV2Pass1!';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('passphrase-unlock-btn')!.click();

      await vi.waitFor(() => {
        expect(unlocked).toHaveBeenCalledOnce();
      });
      expect(isUnlocked()).toBe(true);

      // Legacy verifyStoredDataKey: skip malformed api-key and verify against valid venice-key
      const salt = webcrypto.getRandomValues(new Uint8Array(16));
      const goodKey = await deriveKey('LegacyPass1!', salt);
      const badKey = await deriveKey('WrongLegacyPass1!', salt);
      const { iv, ciphertext } = await encryptAesGcmString(goodKey, 'secret-venice', 'labcharts-venice-key');
      localStorage.clear();
      localStorage.setItem('labcharts-api-key', 'v1:aad:!!!corrupt!!!:@@@');
      localStorage.setItem('labcharts-venice-key', formatEncryptedStringEnvelope(iv, ciphertext, true));

      const deps = {
        isSensitiveKey: (k: string) => k.endsWith('-key'),
        getBlobKeys: async () => [],
        getBlob: async () => null,
      };
      await expect(verifyStoredDataKey(goodKey, deps)).resolves.toBeUndefined();
      await expect(verifyStoredDataKey(badKey, deps)).rejects.toThrow();

      // Fail closed when only malformed v1: envelopes or plaintext remain (no verifiable ciphertext)
      localStorage.removeItem('labcharts-venice-key');
      await expect(verifyStoredDataKey(goodKey, deps)).rejects.toThrow('Could not verify passphrase');
      localStorage.removeItem('labcharts-api-key');
      await expect(verifyStoredDataKey(goodKey, deps)).rejects.toThrow('Could not verify passphrase');
    });

    it('maybeShowBackupNudge detects encrypted/IDB-backed entries in inactive profiles when active profile is empty', async () => {
      await preparePassphrasePresentation();
      localStorage.setItem('labcharts-encryption-enabled', 'true');
      await _setTestSessionKey('BackupNudgePass1!');
      await encryptedSetItem('labcharts-profiles', JSON.stringify([makeProfile('empty-active'), makeProfile('other-client')]));
      await encryptedSetItem('labcharts-other-client-imported', JSON.stringify({
        ...createDefaultProfileData(),
        entries: [{ date: '2026-06-01', markers: { 'biochemistry.glucose': 5.1 } }],
      }));
      state.currentProfile = 'empty-active';
      state.profiles = [makeProfile('empty-active'), makeProfile('other-client')];
      state.importedData = createDefaultProfileData();

      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      await maybeShowBackupNudge();
      vi.advanceTimersByTime(600);

      expect(document.getElementById('backup-nudge-download')).not.toBeNull();
    });

    it('maybeShowBackupNudge defers behind an open foreground modal and retries once it closes', async () => {
      await preparePassphrasePresentation();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      state.importedData = { ...createDefaultProfileData(), entries: [{ date: '2026-06-01', markers: { 'biochemistry.glucose': 5.1 } }] };
      const openModal = document.createElement('div');
      openModal.id = 'modal-overlay';
      openModal.className = 'modal-overlay show';
      document.body.appendChild(openModal);

      maybeShowBackupNudge();
      vi.advanceTimersByTime(600);
      expect(document.getElementById('backup-nudge-download')).toBeNull();

      openModal.classList.remove('show');
      await Promise.resolve();
      vi.advanceTimersByTime(600);
      expect(document.getElementById('backup-nudge-download')).not.toBeNull();
    });

    it('maybeShowBackupNudge re-checks backup dates when a deferred foreground modal closes', async () => {
      await preparePassphrasePresentation();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      state.importedData = { ...createDefaultProfileData(), entries: [{ date: '2026-06-01', markers: { 'biochemistry.glucose': 5.1 } }] };
      const openModal = document.createElement('div');
      openModal.id = 'modal-overlay';
      openModal.className = 'modal-overlay show';
      document.body.appendChild(openModal);

      maybeShowBackupNudge();
      vi.advanceTimersByTime(600);
      expect(document.getElementById('backup-nudge-download')).toBeNull();

      localStorage.setItem('labcharts-last-manual-backup', new Date().toISOString());
      openModal.classList.remove('show');
      await Promise.resolve();
      vi.advanceTimersByTime(600);
      expect(document.getElementById('backup-nudge-download')).toBeNull();
    });

    it('deleteProfile and concurrent saveImportedDataForProfile share data->list lock order without deadlocking', async () => {
      let durable = [makeProfile('a'), makeProfile('b')];
      configureProfileDeps({
        showConfirmDialog: async () => true,
        showNotification: () => {},
        deleteProfileFromRelay: () => {},
        encryptedGetItem: async () => JSON.stringify(durable),
        encryptedSetItem: async (_key, value) => { durable = JSON.parse(value); },
      });
      configureProfileStorageCleanupDeps({
        deleteWearablesDB: async () => {},
        deleteCycleDB: async () => {},
        deleteNutritionDB: async () => {},
        encryptedRemoveItem: async () => {},
        getBlobKeys: async () => [],
        getDatabaseNames: async () => [],
      });
      state.profiles = structuredClone(durable);
      state.currentProfile = 'b';
      const dataA = createDefaultProfileData();
      await encryptedSetItem('labcharts-a-imported', JSON.stringify(dataA));

      // Run save (holds data queue -> touches profile list) and delete (acquires
      // data queue -> profile list) concurrently; both must settle cleanly.
      const savePromise = saveImportedDataForProfile('a', { ...dataA, contextNotes: 'in-flight' });
      const deletePromise = deleteProfile('a');
      await Promise.all([savePromise, deletePromise]);

      expect(durable.map(p => p.id)).toEqual(['b']);
    });

    it('initProfilesCache migration preserves profiles added concurrently before migration writes', async () => {
      let readCount = 0;
      let durable: Record<string, unknown>[] = [{ id: 'legacy', name: 'Legacy' }];
      configureProfileDeps({
        encryptedGetItem: async () => {
          readCount++;
          if (readCount === 2) {
            // Simulate another tab adding a profile after initial read, before migration lock
            durable = [
              { id: 'legacy', name: 'Legacy' },
              makeProfile('concurrent-tab', { name: 'Added In Other Tab' }),
            ];
          }
          return JSON.stringify(durable);
        },
        encryptedSetItem: async (_key, value) => {
          durable = JSON.parse(value);
        },
      });

      await initProfilesCache();

      expect(durable.map(p => p.id)).toEqual(['legacy', 'concurrent-tab']);
      expect(Array.isArray(durable[0]?.tags)).toBe(true);
    });
  });
});
