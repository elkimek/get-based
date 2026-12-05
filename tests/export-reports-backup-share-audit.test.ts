// @vitest-environment jsdom
import { Blob as NodeBlob } from 'node:buffer';
import { IDBFactory, IDBKeyRange as TestKeyRange } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { showNotificationMock, showConfirmDialogMock } = vi.hoisted(() => ({
  showNotificationMock: vi.fn(),
  showConfirmDialogMock: vi.fn(async () => true),
}));

vi.mock('../js/utils.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../js/utils.js')>();
  return {
    ...actual,
    showNotification: showNotificationMock,
    showConfirmDialog: showConfirmDialogMock,
  };
});

function makeProfile(id: string, name: string) {
  return {
    id,
    name,
    sex: null,
    dob: null,
    location: { country: '', zip: '' },
    tags: [] as string[],
    notes: '',
    status: 'active',
    avatar: null,
    height: null,
    heightUnit: 'cm',
    pinned: false,
    createdAt: 1,
    lastUpdated: 1,
  };
}

function resetStorage() {
  localStorage.clear();
  sessionStorage.clear();
  globalThis.indexedDB = new IDBFactory();
  vi.stubGlobal('IDBKeyRange', TestKeyRange);
  vi.stubGlobal('Blob', NodeBlob);
}

beforeEach(() => {
  resetStorage();
  showNotificationMock.mockReset();
  showConfirmDialogMock.mockReset();
  showConfirmDialogMock.mockResolvedValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('P1-1: export-report-data excludes section-owned fields from context.raw', () => {
  it('never leaks section-owned histories or raw EMF photos into reportData.context.raw', async () => {
    const { buildReportDataSnapshot } = await import('../js/export-report-data.js');
    const photoPayload = 'data:image/jpeg;base64,PRIVATE_RAW_EMF_ROOM_PHOTO_PAYLOAD';
    const importedData = {
      healthGoals: [{ severity: 'major', text: 'Keep energy steady' }],
      diagnoses: { conditions: [{ name: 'Tracked condition' }] },
      biometrics: { weight: [{ date: '2026-04-01', value: 72, unit: 'kg' }] },
      wearableSummary: { metrics: { rhr: { latest: 52, latestDate: '2026-04-01' } } },
      emfAssessment: {
        assessments: [{
          id: 'emf-1',
          date: '2026-04-01',
          label: 'Bedroom EMF',
          rooms: [{
            name: 'Bedroom',
            sleeping: true,
            measurements: { acElectric: { value: 3, unit: 'V/m' } },
            photos: [{ name: 'bed.jpg', base64: photoPayload, mediaType: 'image/jpeg' }],
          }],
        }],
      },
      sunSessions: [{ id: 'sun-1', startedAt: Date.parse('2026-04-01T10:00:00Z'), durationMin: 20 }],
      deviceSessions: [{ id: 'dev-1', startedAt: Date.parse('2026-04-01T11:00:00Z'), durationMin: 10 }],
      lightDevices: [{ id: 'ld-1', name: 'Red Panel' }],
      lightEnvironment: { rooms: [{ id: 'r1', name: 'Office', cct: 4000 }] },
      lightMeasurements: [{ id: 'm1', tool: 'lux', value: 300, capturedAt: Date.parse('2026-04-01T12:00:00Z') }],
      lightAudits: [{ id: 'a1', date: '2026-04-01', label: 'Spring audit', notes: 'Current note', rooms: [], screens: [], measurements: [] }],
      sunCorrelations: { score: 0.7 },
      lifelightProfile: { skinType: 3 },
    };

    const contextOnly = buildReportDataSnapshot({
      importedData,
      reportOptions: { preset: 'custom', sections: ['context'] },
      contextSections: [{ title: 'Health Goals', text: '[major] Keep energy steady' }],
    });
    const rawKeys = Object.keys(contextOnly.context!.raw);
    expect(rawKeys).toEqual(expect.arrayContaining(['healthGoals', 'diagnoses', 'biometrics']));
    for (const forbidden of [
      'wearableSummary', 'emfAssessment', 'sunSessions', 'deviceSessions',
      'lightDevices', 'lightEnvironment', 'lightMeasurements', 'lightAudits',
      'sunCorrelations', 'lifelightProfile',
    ]) {
      expect(contextOnly.context!.raw).not.toHaveProperty(forbidden);
    }
    expect(JSON.stringify(contextOnly)).not.toContain('PRIVATE_RAW_EMF_ROOM_PHOTO_PAYLOAD');

    const withEnv = buildReportDataSnapshot({
      importedData,
      reportOptions: { preset: 'custom', sections: ['context', 'environment'] },
      contextSections: [{ title: 'Health Goals', text: '[major] Keep energy steady' }],
    });
    expect(withEnv.context!.raw).not.toHaveProperty('emfAssessment');
    expect(JSON.stringify(withEnv)).not.toContain('PRIVATE_RAW_EMF_ROOM_PHOTO_PAYLOAD');
  });
});

describe('P1-2: lightAudits allowlisted formatter and describe() history exclusions', () => {
  it('excludes metadataHistory, readingHistory, todayOverride, and non-allowlisted fields from reports and AI context', async () => {
    const { buildExtraReportSections } = await import('../js/export-report-sections.js');
    const { buildReportDataSnapshot, formatReportDataForAgent } = await import('../js/export-report-data.js');
    const scope = { startDate: '2026-04-01', endDate: '2026-04-30', unitSystem: 'EU' };
    const importedData = {
      lightEnvironment: {
        rooms: [{
          id: 'room-1',
          name: 'Bedroom',
          primarySource: 'led-warm',
          cct: 2700,
          todayOverride: { date: '2026-04-02', active: false, secretFlag: 'LEAKED_TODAY_OVERRIDE' },
        }],
      },
      lightMeasurements: [{
        id: 'lm-1',
        roomId: 'room-1',
        tool: 'lux',
        value: 150,
        capturedAt: Date.parse('2026-04-02T09:00:00Z'),
        notes: 'Current measurement note',
        extra: {
          source: 'meter-entry',
          readingHistory: [{ at: 1, record: { notes: 'DELETED_EXTRA_READING_HISTORY' } }],
          todayOverride: { note: 'DELETED_EXTRA_TODAY_OVERRIDE' },
        },
        readingHistory: [{ at: 1, record: { notes: 'DELETED_MEASUREMENT_HISTORY_NOTE' } }],
      }],
      lightAudits: [{
        id: 'audit-1',
        date: '2026-04-02',
        createdAt: Date.parse('2026-04-02T10:00:00Z'),
        label: 'Evening Checkpoint',
        notes: 'Current audit note',
        rooms: [{
          id: 'room-1',
          name: 'Bedroom',
          primarySource: 'led-warm',
          cct: 2700,
          todayOverride: { secret: 'DELETED_ROOM_OVERRIDE' },
          privateRoomField: 'DELETED_ARBITRARY_ROOM_FIELD',
        }],
        screens: [{ device: 'phone', hoursPerDay: 2, blueBlockerEnabled: true, privateScreenField: 'DELETED_SCREEN_FIELD' }],
        measurements: [{
          id: 'lm-1',
          tool: 'lux',
          value: 150,
          readingHistory: [{ at: 1, record: { notes: 'DELETED_AUDIT_MEASUREMENT_HISTORY' } }],
        }],
        metadataHistory: [{ at: 1, record: { label: 'Old Label', notes: 'DELETED_AUDIT_METADATA_HISTORY_NOTE' } }],
        aiAnalysis: { text: 'DELETED_AUDIT_AI_ANALYSIS' },
        privateBlob: 'DELETED_UNLISTED_AUDIT_FIELD',
      }],
    };

    const [envSection] = buildExtraReportSections(importedData, ['environment'], scope);
    const snapshot = buildReportDataSnapshot({
      importedData,
      reportOptions: { sections: ['environment'], ...scope },
    });
    const agentText = formatReportDataForAgent(snapshot);
    const combined = JSON.stringify(envSection) + '\n' + agentText;

    expect(combined).toContain('Evening Checkpoint');
    expect(combined).toContain('Current audit note');
    expect(combined).toContain('Bedroom');
    expect(combined).toContain('Current measurement note');
    expect(combined).not.toContain('DELETED_AUDIT_METADATA_HISTORY_NOTE');
    expect(combined).not.toContain('DELETED_MEASUREMENT_HISTORY_NOTE');
    expect(combined).not.toContain('DELETED_EXTRA_READING_HISTORY');
    expect(combined).not.toContain('DELETED_EXTRA_TODAY_OVERRIDE');
    expect(combined).not.toContain('DELETED_ROOM_OVERRIDE');
    expect(combined).not.toContain('LEAKED_TODAY_OVERRIDE');
    expect(combined).not.toContain('DELETED_AUDIT_MEASUREMENT_HISTORY');
    expect(combined).not.toContain('DELETED_AUDIT_AI_ANALYSIS');
    expect(combined).not.toContain('DELETED_UNLISTED_AUDIT_FIELD');
    expect(combined).not.toContain('DELETED_ARBITRARY_ROOM_FIELD');
    expect(combined).not.toContain('DELETED_SCREEN_FIELD');
  });
});

describe('P1-3: chatSummaries stripping on includeChat=false and EMF photo stripping on profile share', () => {
  it('strips chatSummaries when includeChat is false and preserves them when includeChat is true', async () => {
    const { saveProfiles, profileStorageKey } = await import('../js/profile.js');
    const { encryptedSetItem } = await import('../js/crypto.js');
    const { buildClientExportObject } = await import('../js/export.js');

    await saveProfiles([makeProfile('p_chat', 'Chat Client')]);
    await encryptedSetItem(profileStorageKey('p_chat', 'imported'), JSON.stringify({
      entries: [{ date: '2026-04-01', markers: { 'biochemistry.glucose': 5.1 } }],
      chatSummaries: [{ id: 's1', threadId: 't1', summary: 'PRIVATE_CHAT_SUMMARY' }],
    }));

    const withoutChat = await buildClientExportObject('p_chat', false, false);
    expect(withoutChat.chatSummaries).toBeUndefined();
    expect(JSON.stringify(withoutChat)).not.toContain('PRIVATE_CHAT_SUMMARY');

    const withChat = await buildClientExportObject('p_chat', true, false);
    expect(withChat.chatSummaries).toEqual([{ id: 's1', threadId: 't1', summary: 'PRIVATE_CHAT_SUMMARY' }]);

    // A profile with ONLY chatSummaries should not export when includeChat is false.
    await saveProfiles([makeProfile('p_chat_only', 'Chat Only')]);
    await encryptedSetItem(profileStorageKey('p_chat_only', 'imported'), JSON.stringify({
      entries: [],
      chatSummaries: [{ id: 's2', threadId: 't2', summary: 'ONLY_CHAT' }],
    }));
    await expect(buildClientExportObject('p_chat_only', false, false)).rejects.toThrow('No data to export');
  });

  it('strips base64 EMF room photos and editHistory from relay-backed profile shares while preserving assessment IDs and readings', async () => {
    const { saveProfiles, profileStorageKey } = await import('../js/profile.js');
    const { encryptedSetItem } = await import('../js/crypto.js');
    const { createProfileShare, decryptProfileShareEnvelope } = await import('../js/profile-share.js');

    await saveProfiles([makeProfile('p_emf', 'EMF Client')]);
    await encryptedSetItem(profileStorageKey('p_emf', 'imported'), JSON.stringify({
      entries: [{ date: '2026-04-01', markers: { 'biochemistry.glucose': 5.0 } }],
      emfAssessment: {
        photos: [{ name: 'legacy-top.jpg', base64: 'SECRET_TOP_LEVEL_PHOTO' }],
        editHistory: [{ at: 0, snapshot: { rooms: [{ photos: [{ base64: 'SECRET_TOP_LEVEL_HISTORY_PHOTO' }] }] } }],
        assessments: [{
          id: 'emf_keep_id',
          date: '2026-04-01',
          label: 'Home Check',
          editHistory: [{ at: 1, snapshot: { rooms: [{ photos: [{ base64: 'SECRET_HISTORY_PHOTO' }] }] } }],
          rooms: [{
            name: 'Bedroom',
            sleeping: true,
            measurements: { acElectric: { value: 1.5, unit: 'V/m' } },
            photos: [{ name: 'room.jpg', base64: 'SECRET_BASE64_ROOM_PHOTO', mediaType: 'image/jpeg' }],
          }],
        }],
      },
    }));

    let uploadedBody: { id: string; envelope: unknown } | null = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      uploadedBody = JSON.parse(String(init?.body || '{}'));
      return new Response(JSON.stringify({ id: uploadedBody!.id }), { status: 201, headers: { 'Content-Type': 'application/json' } });
    });

    const password = 'strong-test-password-1234';
    const created = await createProfileShare({ profileId: 'p_emf', password, expiresDays: 3 });
    expect(uploadedBody).not.toBeNull();

    const decrypted = await decryptProfileShareEnvelope(uploadedBody!.envelope, password, created.id) as {
      emfAssessment?: { assessments?: Array<{ id?: string; editHistory?: unknown; rooms?: Array<{ name?: string; photos?: unknown; measurements?: Record<string, { value: number }> }> }> };
    };
    const serialized = JSON.stringify(decrypted);
    expect(serialized).not.toContain('SECRET_BASE64_ROOM_PHOTO');
    expect(serialized).not.toContain('SECRET_HISTORY_PHOTO');
    expect(serialized).not.toContain('SECRET_TOP_LEVEL_PHOTO');
    expect(serialized).not.toContain('SECRET_TOP_LEVEL_HISTORY_PHOTO');
    expect((decrypted.emfAssessment as Record<string, unknown>)?.photos).toBeUndefined();
    expect((decrypted.emfAssessment as Record<string, unknown>)?.editHistory).toBeUndefined();
    expect(decrypted.emfAssessment?.assessments?.[0]?.id).toBe('emf_keep_id');
    expect(decrypted.emfAssessment?.assessments?.[0]?.editHistory).toBeUndefined();
    expect(decrypted.emfAssessment?.assessments?.[0]?.rooms?.[0]?.photos).toBeUndefined();
    expect(decrypted.emfAssessment?.assessments?.[0]?.rooms?.[0]?.measurements?.acElectric?.value).toBe(1.5);
  });
});

describe('P1-4 & P1-5: database bundle merge, single-profile biologyScoreContextSettings, and genetics lifecycle merging', () => {
  it('preserves all dropped profile fields, merges EMF/biometrics, runs migrations, and merges genetics lifecycle/tombstones on database bundle merge', async () => {
    const { saveProfiles, profileStorageKey } = await import('../js/profile.js');
    const { encryptedGetItem, encryptedSetItem } = await import('../js/crypto.js');
    const { state } = await import('../js/state.js');
    const { importDataJSON } = await import('../js/export-import.js');

    await saveProfiles([makeProfile('p_bundle', 'Bundle Person')]);
    state.currentProfile = 'p_bundle';
    await encryptedSetItem(profileStorageKey('p_bundle', 'imported'), JSON.stringify({
      entries: [{ date: '2026-01-01', markers: { 'biochemistry.glucose': 5.0 } }],
      markerNotes: { 'biochemistry.glucose': 'Existing marker note' },
      emfAssessment: {
        assessments: [{ id: 'emf-existing', date: '2026-01-01', label: 'Existing EMF', rooms: [] }],
      },
      biometrics: {
        weight: [{ date: '2026-01-01', value: 75, unit: 'kg' }],
        pulse: [{ date: '2026-01-01', value: 60 }],
        bp: [{ date: '2026-01-01', sys: 120, dia: 80 }],
      },
      geneticsLifecycle: { genome: { deletedAt: 100, restoredAt: 0, updatedAt: 100 } },
    }));

    const bundle = {
      version: 2,
      type: 'database',
      exportedAt: '2026-04-02T00:00:00.000Z',
      profiles: [{
        id: 'p_bundle',
        name: 'Bundle Person',
        data: {
          entries: [{ date: '2026-04-01', markers: { 'hematology.hematocrit': 0.45 } }],
          markerNotes: { 'biochemistry.glucose': 'Should keep existing', 'hematology.hematocrit': 'Incoming marker note' },
          markerValueNotes: { 'hematology.hematocrit:2026-04-01': 'Value note' },
          sunSessions: [{ id: 'sun-1', startedAt: 1000, durationMin: 15 }],
          deviceSessions: [{ id: 'dev-1', startedAt: 2000, durationMin: 10 }],
          lightDevices: [{ id: 'ld-1', name: 'NIR Panel' }],
          lightAudits: [{ id: 'la-1', date: '2026-04-01', label: 'Audit', notes: '', rooms: [], screens: [], measurements: [] }],
          lightMeasurements: [{ id: 'lm-1', tool: 'lux', value: 250, capturedAt: 3000 }],
          lightEnvironment: { rooms: [{ id: 'r1', name: 'Office' }], screens: [{ id: 's1', device: 'laptop' }], burdenAI: { dot: 'green' } },
          sunDefaults: { location: { lat: 50.08, lon: 14.43, label: 'Prague' } },
          sunCorrelations: { vitaminD: 0.6 },
          lifelightProfile: { chronotype: 'morning' },
          lightDailyVerdicts: { '2026-04-01': { dot: 'green' } },
          channelMixAI: { summary: 'Balanced light' },
          lightCircadian: { practices: ['morning sunlight'], timing: null, mealTiming: [], note: 'Outside early' },
          biologyScoreContextAI: { updatedAt: 500, summary: 'Context AI review' },
          biologyScoreAI: { 'optimal:all': { text: 'Score explanation', updatedAt: 500 } },
          biologyScoreContextSettings: { includeLightContext: false, includeBodyContext: true },
          wearableSummary: { sources: { oura: { label: 'Oura' } }, metrics: { rhr: { latest: 54, latestDate: '2026-04-01' } } },
          wearableCardOrder: ['rhr', 'hrv'],
          wearablePrimaryOverride: { rhr: 'oura', hrv: 'stale_vendor' },
          emfAssessment: {
            assessments: [{ id: 'emf-incoming', date: '2026-04-01', label: 'Incoming EMF', rooms: [] }],
          },
          biometrics: {
            weight: [{ date: '2026-04-01', value: 73, unit: 'kg' }],
            pulse: [{ date: '2026-04-01', value: 56 }],
            bp: [{ date: '2026-04-01', sys: 118, dia: 76 }],
          },
          genetics: {
            genomeGeneration: 200,
            updatedAt: 200,
            snps: {
              rs429358: { genotype: 'TT', genomeGeneration: 200, updatedAt: 200 },
              rs7412: { genotype: 'CC', genomeGeneration: 200, updatedAt: 200 },
            },
          },
          geneticsLifecycle: { genome: { deletedAt: 100, restoredAt: 200, updatedAt: 200 } },
          geneticsSnpTombstones: { rs7412: { deletedAt: 250, restoredAt: 0, updatedAt: 250 } },
        },
      }],
    };

    const file = new File([JSON.stringify(bundle)], 'bundle.json', { type: 'application/json' });
    await importDataJSON(file);

    const savedRaw = await encryptedGetItem(profileStorageKey('p_bundle', 'imported'));
    const saved = JSON.parse(savedRaw!);

    expect(saved.markerNotes).toEqual({
      'biochemistry.glucose': 'Existing marker note',
      'hematology.hematocrit': 'Incoming marker note',
    });
    expect(saved.markerValueNotes).toEqual({ 'hematology.hematocrit:2026-04-01': 'Value note' });
    expect(saved.sunSessions).toHaveLength(1);
    expect(saved.deviceSessions).toHaveLength(1);
    expect(saved.lightDevices).toHaveLength(1);
    expect(saved.lightAudits).toHaveLength(1);
    expect(saved.lightMeasurements).toHaveLength(1);
    expect(saved.lightEnvironment.rooms).toHaveLength(1);
    expect(saved.lightEnvironment.screens).toHaveLength(1);
    expect(saved.lightEnvironment.burdenAI).toEqual({ dot: 'green' });
    // migrateProfileData migrated sunDefaults.location -> sunDefaults.coords and hematocrit 0.45 -> 45
    expect(saved.sunDefaults.coords).toMatchObject({ lat: 50.08, lon: 14.43, label: 'Prague' });
    expect(saved.sunDefaults.location).toBeUndefined();
    expect(saved.entries.find((e: { date: string }) => e.date === '2026-04-01').markers['hematology.hematocrit']).toBe(45);
    expect(saved.sunCorrelations).toEqual({ vitaminD: 0.6 });
    expect(saved.lifelightProfile).toEqual({ chronotype: 'morning' });
    expect(saved.lightDailyVerdicts).toEqual({ '2026-04-01': { dot: 'green' } });
    expect(saved.channelMixAI).toEqual({ summary: 'Balanced light' });
    expect(saved.lightCircadian.note).toBe('Outside early');
    expect(saved.biologyScoreContextAI).toEqual({ updatedAt: 500, summary: 'Context AI review' });
    expect(saved.biologyScoreAI['optimal:all'].text).toBe('Score explanation');
    expect(saved.biologyScoreContextSettings).toEqual({ includeLightContext: false, includeBodyContext: true });
    expect(saved.wearableSummary.metrics.rhr.latest).toBe(54);
    expect(saved.wearableCardOrder).toEqual(['rhr', 'hrv']);
    expect(saved.wearablePrimaryOverride).toEqual({ rhr: 'oura' });
    expect(saved.emfAssessment.assessments.map((a: { id: string }) => a.id)).toEqual(['emf-existing', 'emf-incoming']);
    expect(saved.biometrics.weight.map((w: { date: string }) => w.date)).toEqual(['2026-01-01', '2026-04-01']);
    expect(saved.biometrics.pulse.map((p: { date: string }) => p.date)).toEqual(['2026-01-01', '2026-04-01']);
    expect(saved.biometrics.bp.map((b: { date: string }) => b.date)).toEqual(['2026-01-01', '2026-04-01']);
    // P1-5: Restored genome survived migrateProfileData and rs7412 was removed by incoming SNP tombstone
    expect(saved.geneticsLifecycle.genome).toEqual({ deletedAt: 100, restoredAt: 200, updatedAt: 200 });
    expect(saved.geneticsSnpTombstones.rs7412).toEqual({ deletedAt: 250, restoredAt: 0, updatedAt: 250 });
    expect(saved.genetics.snps.rs429358).toBeDefined();
    expect(saved.genetics.snps.rs7412).toBeUndefined();
  });

  it('merges geneticsLifecycle, geneticsSnpTombstones, and biologyScoreContextSettings on single-profile JSON import', async () => {
    const { saveProfiles, loadProfile, profileStorageKey } = await import('../js/profile.js');
    const { encryptedGetItem, encryptedSetItem } = await import('../js/crypto.js');
    const { importDataJSON } = await import('../js/export-import.js');

    await saveProfiles([makeProfile('p_single', 'Single Person')]);
    await encryptedSetItem(profileStorageKey('p_single', 'imported'), JSON.stringify({
      entries: [],
      geneticsLifecycle: { genome: { deletedAt: 100, restoredAt: 0, updatedAt: 100 } },
    }));
    await loadProfile('p_single');

    const payload = {
      version: 2,
      entries: [{ date: '2026-04-02', markers: { 'biochemistry.glucose': 5.2 } }],
      biologyScoreContextSettings: { includeLightContext: false, includeBodyContext: false },
      genetics: {
        genomeGeneration: 300,
        updatedAt: 300,
        snps: {
          rs429358: { genotype: 'TT', genomeGeneration: 300, updatedAt: 300 },
          rs7412: { genotype: 'CC', genomeGeneration: 300, updatedAt: 300 },
        },
      },
      geneticsLifecycle: { genome: { deletedAt: 100, restoredAt: 300, updatedAt: 300 } },
      geneticsSnpTombstones: { rs7412: { deletedAt: 350, restoredAt: 0, updatedAt: 350 } },
    };
    await importDataJSON(new File([JSON.stringify(payload)], 'single.json', { type: 'application/json' }));

    const saved = JSON.parse((await encryptedGetItem(profileStorageKey('p_single', 'imported')))!);
    expect(saved.biologyScoreContextSettings).toEqual({ includeLightContext: false, includeBodyContext: false });
    expect(saved.geneticsLifecycle.genome).toEqual({ deletedAt: 100, restoredAt: 300, updatedAt: 300 });
    expect(saved.geneticsSnpTombstones.rs7412).toEqual({ deletedAt: 350, restoredAt: 0, updatedAt: 350 });
    expect(saved.genetics.snps.rs429358).toBeDefined();
    expect(saved.genetics.snps.rs7412).toBeUndefined();
  });
});

describe('P2-6 & P2-10: split-day labCollections filtering, safe date formatting, and positive biometrics', () => {
  it('preserves labCollections filtered to selectedDates so split-day recorded cycle phases render accurately', async () => {
    const { state } = await import('../js/state.js');
    const { invalidateActiveDataCache } = await import('../js/data.js');
    const { buildPreparedReportPayload } = await import('../js/export-report.js');

    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-05-15T12:00:00Z'));
      state.currentProfile = 'p_cycle';
      state.profileSex = 'female';
      state.rangeMode = 'reference';
      Object.assign(state.importedData, {
        entries: [
          {
            date: '2026-04-10',
            panelId: 'morning',
            markers: { 'hormones.estradiol': 120 },
            context: { sampleTime: '08:00', cyclePhase: 'luteal', cyclePhaseSource: 'recorded', cycleDay: 21 },
          },
          {
            date: '2026-04-10',
            panelId: 'afternoon',
            markers: { 'biochemistry.glucose': 5.1 },
            context: { sampleTime: '15:00' },
          },
          {
            date: '2025-01-05',
            panelId: 'old-a',
            markers: { 'hormones.estradiol': 50 },
            context: { sampleTime: '08:00', cyclePhase: 'follicular', cyclePhaseSource: 'recorded', cycleDay: 5 },
          },
          {
            date: '2025-01-05',
            panelId: 'old-b',
            markers: { 'biochemistry.glucose': 4.8 },
            context: { sampleTime: '14:00' },
          },
        ],
        menstrualCycle: { regular: true, cycleLength: 28, periods: [{ startDate: '2026-03-20', endDate: '2026-03-25' }] },
      });
      invalidateActiveDataCache();

      const prepared = buildPreparedReportPayload({ preset: 'full', dateRange: '3m' });
      expect(prepared.data.labCollections).toBeDefined();
      expect(Object.keys(prepared.data.labCollections!)).toEqual(['2026-04-10']);
      const cycleSection = prepared.contextSections.find(section => section.title === 'Menstrual Cycle');
      expect(cycleSection).toBeDefined();
      expect(String(cycleSection!.text)).toMatch(/luteal/i);
      expect(String(cycleSection!.text)).not.toContain('2025-01-05');
    } finally {
      vi.useRealTimers();
    }
  });

  it('guards date formatting against Invalid Date and rejects null, empty, zero, and negative weight/pulse', async () => {
    const { state } = await import('../js/state.js');
    const { buildReportHeaderFacts, renderReportAISummarySection } = await import('../js/export-report.js');
    const { renderConciseReportBody } = await import('../js/export-report-summary-html.js');
    const { buildReportDataSnapshot } = await import('../js/export-report-data.js');

    state.currentProfile = 'p_bio';
    state.unitSystem = 'EU';
    state.profileDob = 'not-a-valid-date';
    Object.assign(state.importedData, {
      biometrics: {
        weight: [
          { date: '2026-04-05', value: null, unit: 'kg' },
          { date: '2026-04-04', value: '', unit: 'kg' },
          { date: '2026-04-03', value: 0, unit: 'kg' },
          { date: '2026-04-02', value: -70, unit: 'kg' },
          { date: '2026-04-01T14:30:00.000Z', value: 71.5, unit: 'kg' },
        ],
        pulse: [
          { date: '2026-04-05', value: null },
          { date: '2026-04-04', value: '   ' },
          { date: '2026-04-03', value: 0 },
          { date: '2026-04-02', value: -55 },
          { date: '2026-04-01T08:00:00.000Z', value: 58 },
        ],
      },
      wearableSummary: {
        metrics: {
          weight: { latest: 0, latestDate: '2026-04-06' },
          rhr: { latest: -1, latestDate: '2026-04-06' },
        },
      },
    });

    const facts = buildReportHeaderFacts({
      profile: { name: 'Bio Test', dob: '2026-02-30' },
      reportOptions: { presetLabel: 'Full', dateRange: 'all', rangeMode: 'optimal', sections: ['context', 'wearables'] },
      dateRange: 'All dates',
      sexLabel: 'Male',
      unitLabel: 'EU',
    });
    const serializedFacts = JSON.stringify(facts);
    expect(serializedFacts).not.toContain('Invalid Date');
    expect(facts.find(f => f.label === 'Weight')?.value).toContain('71.5 kg');
    expect(facts.find(f => f.label === 'Weight')?.value).toContain('Apr 1, 2026');
    expect(facts.find(f => f.label === 'Resting pulse')?.value).toContain('58 bpm');
    expect(facts.find(f => f.label === 'Resting pulse')?.value).toContain('Apr 1, 2026');

    const badAiHtml = renderReportAISummarySection({ text: 'Summary body', generatedAt: 'not-a-date', model: 'TestModel' });
    expect(badAiHtml).not.toContain('Invalid Date');
    expect(badAiHtml).toContain('TestModel');

    const goodIsoAiHtml = renderReportAISummarySection({ text: 'Summary body', generatedAt: '2026-04-01T12:00:00.000Z', model: 'TestModel' });
    expect(goodIsoAiHtml).toContain('Apr 1, 2026');

    const snapshot = buildReportDataSnapshot({ generatedAt: 'invalid-iso', reportOptions: { sections: [] } });
    const conciseHtml = renderConciseReportBody(snapshot, { sections: [], presetLabel: 'Test' }, []);
    expect(conciseHtml).not.toContain('Invalid Date');
  });
});

describe('P2-7: trends in concise summary report and builder HISTORY_SECTIONS', () => {
  it('renders concise notable trends when trends is selected and omits them when unselected', async () => {
    const { buildReportDataSnapshot } = await import('../js/export-report-data.js');
    const { renderConciseReportBody } = await import('../js/export-report-summary-html.js');

    const data = {
      dates: ['2026-01-01', '2026-04-01'],
      categories: {
        chemistry: {
          label: 'Chemistry',
          markers: {
            ferritin: { name: 'Ferritin', unit: 'ug/L', refMin: 30, refMax: 300, values: [40, 80] },
          },
        },
      },
    };
    const withTrends = buildReportDataSnapshot({ data, reportOptions: { sections: ['categories', 'trends'] } });
    const htmlWith = renderConciseReportBody(withTrends, { sections: ['categories', 'trends'], presetLabel: 'Summary' }, []);
    expect(htmlWith).toContain('id="report-trends"');
    expect(htmlWith).toContain('Ferritin');
    expect(htmlWith).toContain('increased 100%');

    const withoutTrends = buildReportDataSnapshot({ data, reportOptions: { sections: ['categories'] } });
    const htmlWithout = renderConciseReportBody(withoutTrends, { sections: ['categories'], presetLabel: 'Summary' }, []);
    expect(htmlWithout).not.toContain('id="report-trends"');
  });

  it('includes trends in appendixSections when detail=appendix in the report builder', async () => {
    const { state } = await import('../js/state.js');
    const { invalidateActiveDataCache } = await import('../js/data.js');
    const { openReportBuilder, closeReportBuilder } = await import('../js/export-report-builder.js');
    const htmlMod = await import('../js/export-report-html.js');

    state.currentProfile = 'p_builder_trends';
    Object.assign(state.importedData, {
      entries: [
        { date: '2026-01-01', markers: { 'biochemistry.glucose': 4.5 } },
        { date: '2026-04-01', markers: { 'biochemistry.glucose': 6.0 } },
      ],
    });
    invalidateActiveDataCache();

    const previewWindow = { document: document.implementation.createHTMLDocument('Preview'), closed: false, close: vi.fn() } as unknown as Window;
    vi.spyOn(htmlMod, 'openReportPreviewWindow').mockReturnValue(previewWindow);
    const exportSpy = vi.spyOn(htmlMod, 'exportPDFReport').mockReturnValue(true);

    openReportBuilder('full');
    try {
      const aiToggle = document.querySelector<HTMLInputElement>('#report-include-ai');
      if (aiToggle?.checked) aiToggle.click();
      document.querySelector<HTMLInputElement>('[name="report-detail"][value="appendix"]')!.click();
      document.querySelector<HTMLButtonElement>('[data-report-action="export"]')!.click();
      await vi.waitFor(() => expect(exportSpy).toHaveBeenCalledOnce());
      const passedOptions = exportSpy.mock.calls[0]![0]!;
      expect(passedOptions.appendixSections).toContain('trends');
    } finally {
      closeReportBuilder();
    }
  });
});

describe('P2-8 & P3-12: backup size cap, orphan profile cleanup, showAltUnits, and folder reauth listeners', () => {
  it('enforces the file-size cap in importEncryptedBackup before calling FileReader.readAsText', async () => {
    const { importEncryptedBackup } = await import('../js/backup.js');
    const readSpy = vi.spyOn(FileReader.prototype, 'readAsText');
    const oversized = { size: 512 * 1024 * 1024 + 1 } as unknown as Blob;
    await importEncryptedBackup(oversized);
    expect(readSpy).not.toHaveBeenCalled();
    expect(showNotificationMock).toHaveBeenCalledWith(expect.stringContaining('too large'), 'error');
  });

  it('cleans up storage for pre-existing profiles absent from backup.profiles and round-trips showAltUnits', async () => {
    const backup = await import('../js/backup.js');
    const { PER_PROFILE_PREF_SUFFIXES, prepareBackupRestore } = await import('../js/backup-restore-plan.js');
    const { setBlob, getBlob } = await import('../js/blob-storage.js');
    const wear = await import('../js/wearables-store.js');
    const cycle = await import('../js/cycle-store.js');

    expect(PER_PROFILE_PREF_SUFFIXES).toContain('showAltUnits');

    // Pre-existing state has two profiles: keep-me and orphan-old
    localStorage.setItem('labcharts-profiles', JSON.stringify([
      { id: 'keep-me', name: 'Keep' },
      { id: 'orphan-old', name: 'Orphan' },
    ]));
    localStorage.setItem('labcharts-keep-me-showAltUnits', 'on');
    localStorage.setItem('labcharts-orphan-old-units', 'US');
    localStorage.setItem('labcharts-orphan-old-showAltUnits', 'on');
    await setBlob('labcharts-orphan-old-imported', JSON.stringify({ entries: [{ date: '2026-01-01', markers: { 'biochemistry.glucose': 5 } }] }));
    await wear.upsertDailyBatchRaw('orphan-old', [{ source: 'manual', date: '2026-01-01', rhr: 62 }]);
    await cycle.upsertCycleObservationBatchRaw('orphan-old', [{ source: 'manual', date: '2026-01-01' }]);

    const snap = backup.buildBackupSnapshot();
    expect(snap?.profiles.find(p => p.profileId === 'keep-me')?.keys.showAltUnits).toBe('on');

    const restoredList = JSON.stringify([{ id: 'keep-me', name: 'Keep' }]);
    const restoreSnapshot = {
      format: 'labcharts-backup',
      version: 1,
      createdAt: '2026-04-01T00:00:00.000Z',
      encrypted: false,
      encryptionSalt: null,
      settings: {},
      profileList: restoredList,
      profiles: [{ profileId: 'keep-me', keys: { showAltUnits: 'on' } }],
      wearableIDB: {},
      cycleIDB: {},
      cycleImportMeta: {},
    };
    const plan = prepareBackupRestore(restoreSnapshot, () => false);
    expect(plan.values['labcharts-keep-me-showAltUnits']).toBe('on');

    const db = await backup.openBackupDB();
    const id = await new Promise<IDBValidKey>((resolve, reject) => {
      const tx = db.transaction('snapshots', 'readwrite');
      const req = tx.objectStore('snapshots').add({ snapshot: restoreSnapshot });
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => reject(tx.error);
    });

    await backup.restoreAutoBackup(id);
    expect(localStorage.getItem('labcharts-keep-me-showAltUnits')).toBe('on');
    expect(localStorage.getItem('labcharts-orphan-old-units')).toBeNull();
    expect(localStorage.getItem('labcharts-orphan-old-showAltUnits')).toBeNull();
    expect(await getBlob('labcharts-orphan-old-imported')).toBeNull();
    expect(await wear.getAllDailyRaw('orphan-old')).toEqual([]);
    expect(await cycle.getAllCycleObservationsRaw('orphan-old')).toEqual([]);
  });

  it('detaches stale folder reauth listeners on removeFolderBackup / pickFolderForBackup and guards handle identity', async () => {
    const backup = await import('../js/backup.js');
    const oldRequestPermission = vi.fn(async () => 'granted' as PermissionState);
    const oldHandle = {
      name: 'OldFolder',
      queryPermission: vi.fn(async () => 'prompt' as PermissionState),
      requestPermission: oldRequestPermission,
      getFileHandle: vi.fn(),
      removeEntry: vi.fn(),
      async *[Symbol.asyncIterator]() {},
    };
    (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker = vi.fn();

    // fake-indexeddb cannot structured-clone mock functions inside FileSystemDirectoryHandle;
    // stub IDBObjectStore.get for 'folder-handle' to return the mock handle directly.
    const origGet = IDBObjectStore.prototype.get;
    const getSpy = vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function (this: IDBObjectStore, key: IDBValidKey | IDBKeyRange) {
      if (this.name === 'folder-handle' && key === 'handle') {
        const req = { result: oldHandle, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
        queueMicrotask(() => req.onsuccess?.());
        return req as unknown as IDBRequest;
      }
      return origGet.call(this, key);
    });

    try {
      await backup.initFolderBackup();
      expect(backup.getFolderBackupState()).toMatchObject({ folderName: 'OldFolder', permissionLost: true });

      await backup.removeFolderBackup();
      expect(backup.getFolderBackupState()).toMatchObject({ folderName: null, permissionLost: false });

      // Firing click/keydown after removal must NOT invoke requestPermission on the detached old handle.
      document.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true }));
      await Promise.resolve();
      expect(oldRequestPermission).not.toHaveBeenCalled();

      // Also test stale async requestPermission resolution when handle was replaced by pickFolderForBackup.
      let resolveOldPerm!: (state: PermissionState) => void;
      oldRequestPermission.mockImplementation(() => new Promise<PermissionState>(resolve => { resolveOldPerm = resolve; }));
      await backup.initFolderBackup();
      document.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await vi.waitFor(() => expect(resolveOldPerm).toBeTypeOf('function'));
      await backup.removeFolderBackup();
      resolveOldPerm('granted');
      await Promise.resolve();
      expect(backup.getFolderBackupState()).toMatchObject({ folderName: null, permissionLost: false });
    } finally {
      getSpy.mockRestore();
      delete (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker;
    }
  });
});

describe('P2-9: single-profile v2 JSON import validates content before creating profile, preserves metadata, and cleans up on error', () => {
  it('does not create an empty profile when v2 JSON has no valid entries or portable content', async () => {
    const { saveProfiles, getProfiles, loadProfile } = await import('../js/profile.js');
    const { state } = await import('../js/state.js');
    const { importDataJSON } = await import('../js/export-import.js');

    await saveProfiles([makeProfile('p_orig', 'Original')]);
    await loadProfile('p_orig');

    const emptyV2 = { version: 2, profile: { name: 'Empty Ghost' }, entries: [] };
    await importDataJSON(new File([JSON.stringify(emptyV2)], 'empty.json', { type: 'application/json' }));

    expect(getProfiles().map(p => p.name)).toEqual(['Original']);
    expect(state.currentProfile).toBe('p_orig');
    expect(showNotificationMock).toHaveBeenCalledWith('No valid entries found in JSON', 'error');
  });

  it('passes notes, status, pinned to createProfile and discards empty created profile if persistence fails', async () => {
    const { saveProfiles, getProfiles, loadProfile } = await import('../js/profile.js');
    const { state } = await import('../js/state.js');
    const { importDataJSON } = await import('../js/export-import.js');
    const dataMod = await import('../js/data.js');

    await saveProfiles([makeProfile('p_base', 'Base')]);
    await loadProfile('p_base');

    const validV2 = {
      version: 2,
      profile: { name: 'Imported VIP', notes: 'VIP notes', status: 'archived', pinned: true },
      entries: [{ date: '2026-04-01', markers: { 'biochemistry.glucose': 5.1 } }],
    };
    await importDataJSON(new File([JSON.stringify(validV2)], 'vip.json', { type: 'application/json' }));

    const vip = getProfiles().find(p => p.name === 'Imported VIP');
    expect(vip).toBeDefined();
    expect(vip!.notes).toBe('VIP notes');
    expect(vip!.status).toBe('archived');
    expect(vip!.pinned).toBe(true);

    // Now simulate saveImportedData failing after creating a new profile — must discard the empty profile and restore previous.
    await loadProfile('p_base');
    const saveSpy = vi.spyOn(dataMod, 'saveImportedData').mockResolvedValue(false);
    try {
      const failingV2 = {
        version: 2,
        profile: { name: 'Should Be Discarded', notes: 'temp' },
        entries: [{ date: '2026-04-02', markers: { 'biochemistry.glucose': 5.3 } }],
      };
      await importDataJSON(new File([JSON.stringify(failingV2)], 'fail.json', { type: 'application/json' }));
    } finally {
      saveSpy.mockRestore();
    }
    expect(getProfiles().find(p => p.name === 'Should Be Discarded')).toBeUndefined();
    expect(state.currentProfile).toBe('p_base');
  });
});

describe('P3-11: fail-closed non-finite expiresAt in share service and disconnected overlay guard in profile-share', () => {
  it('fails closed with 410 and deletes corrupt record when expiresAt is missing or unparseable in handleGet', async () => {
    const { handleProfileShareRequest } = await import('../lib/profile-share-service.js');
    const shareId = 'vps1_ABCDEFGHIJKLMNOPQRSTUVWX';
    const blobs = new Map<string, string>([
      [`profile-shares/v2/${shareId}.json`, JSON.stringify({
        id: shareId,
        expiresAt: 'not-a-timestamp',
        envelope: { schema: 'getbased-profile-share', version: 1, ciphertext: 'cipher' },
      })],
    ]);
    const deleted: string[] = [];
    const store = {
      async get(pathname: string) { return blobs.get(pathname) ?? null; },
      async put(pathname: string, body: string) { blobs.set(pathname, body); },
      async list() { return { blobs: [], hasMore: false }; },
      async delete(pathnames: string[]) { for (const p of pathnames) { deleted.push(p); blobs.delete(p); } },
      isPreconditionFailure: () => false,
    };

    const response = await handleProfileShareRequest(new Request(`https://shares.getbased.health/api/share?id=${shareId}`), store);
    expect(response.status).toBe(410);
    expect(deleted).toEqual([`profile-shares/v2/${shareId}.json`]);
    expect(blobs.has(`profile-share-tombstone/v1/${shareId}.json`)).toBe(true);
  });

  it('guards overlay.isConnected in handleCreateSubmit so closing the modal mid-request does not mutate detached or replacement DOM', async () => {
    const { saveProfiles, profileStorageKey } = await import('../js/profile.js');
    const { encryptedSetItem } = await import('../js/crypto.js');
    const { openProfileShareModal, closeProfileShareModal } = await import('../js/profile-share.js');

    await saveProfiles([makeProfile('p_modal', 'Modal Client')]);
    await encryptedSetItem(profileStorageKey('p_modal', 'imported'), JSON.stringify({
      entries: [{ date: '2026-04-01', markers: { 'biochemistry.glucose': 5.0 } }],
    }));

    let resolveFetch!: (res: Response) => void;
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise<Response>(resolve => { resolveFetch = resolve; }));

    openProfileShareModal('p_modal');
    const firstOverlay = document.getElementById('profile-share-overlay')!;
    const form = firstOverlay.querySelector<HTMLFormElement>('[data-profile-share-form="create"]')!;
    const consent = form.querySelector<HTMLInputElement>('#profile-share-consent');
    if (consent) consent.checked = true;
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

    // Wait until fetch is in flight, then close and reopen a fresh modal.
    await vi.waitFor(() => expect(resolveFetch).toBeTypeOf('function'));
    closeProfileShareModal();
    expect(firstOverlay.isConnected).toBe(false);

    openProfileShareModal('p_modal');
    const secondOverlay = document.getElementById('profile-share-overlay')!;
    const secondStatus = secondOverlay.querySelector<HTMLElement>('#profile-share-status')!;
    secondStatus.textContent = 'Fresh modal intact';

    // Resolve the first request with an error — must NOT clobber secondOverlay's status!
    resolveFetch(new Response(JSON.stringify({ error: 'Old request failed' }), { status: 500, headers: { 'Content-Type': 'application/json' } }));
    await new Promise(resolve => setTimeout(resolve, 25));

    expect(secondStatus.textContent).toBe('Fresh modal intact');
    closeProfileShareModal();
  });
});

describe('Security follow-ups: orphan key prefix isolation and linear biometrics merge', () => {
  it('never deletes global encryption keys or sibling-prefix profiles during clearOrphanedProfileLocalKeys', async () => {
    const { clearOrphanedProfileLocalKeys } = await import('../js/backup-restore-plan.js');
    localStorage.setItem('labcharts-encryption-enabled', 'true');
    localStorage.setItem('labcharts-encryption-salt', 'v2:salt:iv:wrapped');
    localStorage.setItem('labcharts-encryption-imported', 'orphan-data');
    localStorage.setItem('labcharts-encryption-chat-t_1', 'orphan-thread');
    localStorage.setItem('labcharts-p1-imported', 'orphan-p1');
    localStorage.setItem('labcharts-p1-suppImpact', '{"summary":"ai"}');
    localStorage.setItem('labcharts-p1-autoImportFeedV1', '{"url":"https://feed.example"}');
    localStorage.setItem('labcharts-p1-focusCard', '{"text":"focus"}');
    localStorage.setItem('labcharts-p1-contextHealth', '{"diet":{}}');
    localStorage.setItem('labcharts-p1-ai-ctx-sun', 'off');
    localStorage.setItem('labcharts-p1-dashboardWidgetsV2', '[]');
    localStorage.setItem('labcharts-p1-delta-entries', '123');
    localStorage.setItem('labcharts-p1-sync-ts', '999');
    localStorage.setItem('labcharts-p1-2-imported', 'keep-sibling');
    localStorage.setItem('labcharts-p1-2-suppImpact', 'keep-sibling-impact');

    clearOrphanedProfileLocalKeys('encryption');
    clearOrphanedProfileLocalKeys('p1');

    expect(localStorage.getItem('labcharts-encryption-enabled')).toBe('true');
    expect(localStorage.getItem('labcharts-encryption-salt')).toBe('v2:salt:iv:wrapped');
    expect(localStorage.getItem('labcharts-encryption-imported')).toBeNull();
    expect(localStorage.getItem('labcharts-encryption-chat-t_1')).toBeNull();
    expect(localStorage.getItem('labcharts-p1-imported')).toBeNull();
    expect(localStorage.getItem('labcharts-p1-suppImpact')).toBeNull();
    expect(localStorage.getItem('labcharts-p1-autoImportFeedV1')).toBeNull();
    expect(localStorage.getItem('labcharts-p1-focusCard')).toBeNull();
    expect(localStorage.getItem('labcharts-p1-contextHealth')).toBeNull();
    expect(localStorage.getItem('labcharts-p1-ai-ctx-sun')).toBeNull();
    expect(localStorage.getItem('labcharts-p1-dashboardWidgetsV2')).toBeNull();
    expect(localStorage.getItem('labcharts-p1-delta-entries')).toBeNull();
    expect(localStorage.getItem('labcharts-p1-sync-ts')).toBeNull();
    expect(localStorage.getItem('labcharts-p1-2-imported')).toBe('keep-sibling');
    expect(localStorage.getItem('labcharts-p1-2-suppImpact')).toBe('keep-sibling-impact');
  });

  it('deduplicates large same-date biometrics arrays in linear time via Set', async () => {
    const { mergeRestoredBiometrics } = await import('../js/lab-display-import.js');
    const current: { biometrics?: { weight?: Array<{ date: string; value: number }> } } = {
      biometrics: { weight: [{ date: '2026-01-01', value: 70 }] },
    };
    const duplicateBurst = Array.from({ length: 20_000 }, (_, i) => ({ date: i % 2 === 0 ? '2026-01-01' : '2026-01-02', value: 71 }));
    mergeRestoredBiometrics(current as never, { weight: duplicateBurst } as never);
    expect(current.biometrics!.weight).toEqual([
      { date: '2026-01-01', value: 70 },
      { date: '2026-01-02', value: 71 },
    ]);
  });
});

describe('Review follow-ups: light/sun tombstone clearing on restore and deferred orphan cleanup retry', () => {
  it('clears tombstones when restoring deleted sun/light records via database bundle and single-profile JSON import', async () => {
    const { mergeRestoredProfileExtras } = await import('../js/lab-display-import.js');
    const { recordTombstone } = await import('../js/data-merge.js');
    const { saveProfiles, loadProfile } = await import('../js/profile.js');
    const { state } = await import('../js/state.js');
    const { importDataJSON } = await import('../js/export-import.js');

    // 1. Database bundle restore path (mergeRestoredProfileExtras)
    const current: Record<string, unknown> = {
      sunSessions: [],
      lightEnvironment: { rooms: [], screens: [] },
    };
    recordTombstone(current as never, 'sunSessions', 'sun_1');
    recordTombstone(current as never, 'lightEnvironment.rooms', 'room_1');
    recordTombstone(current as never, 'lightEnvironment.screens', 'screen_1');

    mergeRestoredProfileExtras(current as never, {
      sunSessions: [{ id: 'sun_1', date: '2026-04-01' }],
      lightEnvironment: {
        rooms: [{ id: 'room_1', name: 'Office' }],
        screens: [{ id: 'screen_1', name: 'Monitor' }],
      },
    } as never);

    expect((current.sunSessions as Array<{ id: string }>).map(s => s.id)).toEqual(['sun_1']);
    expect((current._deleted as Record<string, string[]> | undefined)?.sunSessions).toBeUndefined();
    expect((current._deleted as Record<string, string[]> | undefined)?.['lightEnvironment.rooms']).toBeUndefined();
    expect((current._deleted as Record<string, string[]> | undefined)?.['lightEnvironment.screens']).toBeUndefined();
    expect((current._deletedClearedAt as Record<string, Record<string, number>> | undefined)?.sunSessions?.sun_1).toBeTypeOf('number');
    expect((current._deletedClearedAt as Record<string, Record<string, number>> | undefined)?.['lightEnvironment.rooms']?.room_1).toBeTypeOf('number');

    // 2. Single-profile JSON import merge path (importDataJSON)
    await saveProfiles([makeProfile('p_tomb', 'Tombstone Profile')]);
    await loadProfile('p_tomb');
    recordTombstone(state.importedData as never, 'sunSessions', 'sun_2');
    recordTombstone(state.importedData as never, 'lightEnvironment.rooms', 'room_2');

    const payload = {
      version: 1,
      entries: [{ date: '2026-04-02', markers: { 'biochemistry.glucose': 5.0 } }],
      sunSessions: [{ id: 'sun_2', date: '2026-04-02' }],
      lightEnvironment: { rooms: [{ id: 'room_2', name: 'Bedroom' }] },
    };
    await importDataJSON(new File([JSON.stringify(payload)], 'light-restore.json', { type: 'application/json' }));

    expect((state.importedData._deleted as Record<string, string[]> | undefined)?.sunSessions).toBeUndefined();
    expect((state.importedData._deleted as Record<string, string[]> | undefined)?.['lightEnvironment.rooms']).toBeUndefined();
    expect((state.importedData._deletedClearedAt as Record<string, Record<string, number>> | undefined)?.sunSessions?.sun_2).toBeTypeOf('number');
    expect((state.importedData._deletedClearedAt as Record<string, Record<string, number>> | undefined)?.['lightEnvironment.rooms']?.room_2).toBeTypeOf('number');
  });

  it('persists failed orphan IDB cleanup for retry on startup and warns the user during restore', async () => {
    const {
      PENDING_ORPHAN_CLEANUP_KEY,
      cleanupOrphanedProfileStorage,
      collectOrphanedProfileIds,
      readPendingOrphanCleanupIds,
    } = await import('../js/backup-restore-plan.js');
    const backup = await import('../js/backup.js');
    const wear = await import('../js/wearables-store.js');

    // Unit check: failed delete persists PENDING_ORPHAN_CLEANUP_KEY
    const first = await cleanupOrphanedProfileStorage(['orphan-busy', 'orphan-ok'], {
      deleteBlob: async () => {},
      deleteWearablesDB: async id => { if (id === 'orphan-busy') throw new Error('blocked'); },
      deleteCycleDB: async () => {},
    });
    expect(first.failedProfileIds).toEqual(['orphan-busy']);
    expect(readPendingOrphanCleanupIds()).toEqual(['orphan-busy']);
    expect(collectOrphanedProfileIds(['keep-me'], JSON.stringify([{ id: 'keep-me' }]), [], [])).toEqual(['orphan-busy']);
    // If orphan-busy is restored/active again, readPendingOrphanCleanupIds filters it out.
    localStorage.setItem('labcharts-profiles', JSON.stringify([{ id: 'orphan-busy', name: 'Restored' }]));
    expect(readPendingOrphanCleanupIds()).toEqual([]);

    // Fail closed when labcharts-profiles is encrypted or unreadable (e.g. locked vault on startup).
    localStorage.setItem('labcharts-profiles', 'v1:encrypted-ciphertext-payload');
    expect(readPendingOrphanCleanupIds()).toEqual([]);
    expect(readPendingOrphanCleanupIds(null)).toEqual([]);
    expect(readPendingOrphanCleanupIds('v1:still-encrypted')).toEqual([]);
    expect(readPendingOrphanCleanupIds('not-valid-json')).toEqual([]);
    // When decrypted profile list IS provided and does not contain orphan-busy, it is eligible again.
    expect(readPendingOrphanCleanupIds(JSON.stringify([{ id: 'keep-me', name: 'Keep' }]))).toEqual(['orphan-busy']);
    // When decrypted profile list contains orphan-busy (re-imported), it is skipped!
    expect(readPendingOrphanCleanupIds(JSON.stringify([{ id: 'orphan-busy', name: 'Re-imported' }]))).toEqual([]);
    // recoverPendingBackupRestore fails closed while labcharts-profiles is locked and leaves profile data intact.
    localStorage.setItem('labcharts-orphan-busy-imported', 'active-encrypted-profile-data');
    await backup.recoverPendingBackupRestore();
    expect(localStorage.getItem('labcharts-orphan-busy-imported')).toBe('active-encrypted-profile-data');
    expect(localStorage.getItem(PENDING_ORPHAN_CLEANUP_KEY)).toBe(JSON.stringify(['orphan-busy']));

    // Restore path: blocked deleteWearablesDB warns user and leaves pending retry marker;
    // recoverPendingBackupRestore retries and clears marker once unblocked.
    localStorage.setItem('labcharts-profiles', JSON.stringify([
      { id: 'keep-me', name: 'Keep' },
      { id: 'orphan-busy', name: 'Busy' },
    ]));
    localStorage.removeItem(PENDING_ORPHAN_CLEANUP_KEY);

    const restoreSnapshot = {
      format: 'labcharts-backup',
      version: 1,
      createdAt: '2026-04-01T00:00:00.000Z',
      encrypted: false,
      encryptionSalt: null,
      settings: {},
      profileList: JSON.stringify([{ id: 'keep-me', name: 'Keep' }]),
      profiles: [{ profileId: 'keep-me', keys: {} }],
      wearableIDB: {},
      cycleIDB: {},
      cycleImportMeta: {},
    };
    const db = await backup.openBackupDB();
    const id = await new Promise<IDBValidKey>((resolve, reject) => {
      const tx = db.transaction('snapshots', 'readwrite');
      const req = tx.objectStore('snapshots').add({ snapshot: restoreSnapshot });
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => reject(tx.error);
    });

    const delSpy = vi.spyOn(wear, 'deleteWearablesDB').mockRejectedValueOnce(new Error('blocked'));
    showConfirmDialogMock.mockClear();
    try {
      await backup.restoreAutoBackup(id);
      expect(showConfirmDialogMock).toHaveBeenCalledWith(expect.stringContaining('Profiles not in this backup will be permanently deleted: Busy.'));
      expect(showNotificationMock).toHaveBeenCalledWith(expect.stringContaining('busy in another tab'), 'warning', 8000);
      expect(readPendingOrphanCleanupIds()).toEqual(['orphan-busy']);
      expect(localStorage.getItem('labcharts-backup-restore-pending')).toBeNull();
    } finally {
      delSpy.mockRestore();
    }

    // Startup foundation retries pending orphan cleanup on reload even when restore fence is gone.
    const { initializeStartupFoundation } = await import('../js/startup-foundation.js');
    await initializeStartupFoundation();
    expect(localStorage.getItem(PENDING_ORPHAN_CLEANUP_KEY)).toBeNull();
    expect(readPendingOrphanCleanupIds()).toEqual([]);
  });
});
