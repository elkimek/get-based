// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { state } from '../js/state.js';
import { createDefaultProfileData, profileStorageKey } from '../js/profile.js';
import { saveImportedData } from '../js/data.js';
import * as storage from '../js/crypto.js';
import { clearSyncSaveTimers } from '../js/sync-save-hooks.js';
import { CONTEXT_SOURCE_IDS, setContextSourceEnabled } from '../js/context-source-registry.js';
import { setGroupInAIContext, setLightSunContextEnabled } from '../js/lab-context-settings.js';
import { MARKER_SCHEMA } from '../js/marker-schema.js';
import { applyAgentContextChanges } from '../js/agent-context-fields.js';
import { applyContextRecord, projectContextRecord } from '../js/agent-context-records.js';
import { commitLabSampleCommand } from '../js/lab-sample-record-store.js';
import { getDevices, getDeviceSessions } from '../js/light-devices-store.js';
import { readCurrentLightDeviceRecord, prepareReviewedLightDeviceRecord, commitReviewedLightDeviceRecord } from '../js/light-device-records.js';
import { readCurrentLightEnvironmentRecord, prepareReviewedLightEnvironmentRecord, commitReviewedLightEnvironmentRecord } from '../js/light-env-records.js';
import { readCurrentLightMeasurementRecord, prepareReviewedLightMeasurementRecord, commitReviewedLightMeasurementRecord } from '../js/light-measurement-records.js';
import { canDiscloseLabResult, canDiscloseLabResultReview, listCurrentLabResults, readCurrentLabResult } from '../js/lab-result-records.js';
import { canDiscloseLabSampleReview, listCurrentLabSamples, readCurrentLabSample } from '../js/lab-sample-records.js';
import { canDiscloseMarkerNote, listCurrentMarkerNotes, readCurrentMarkerNote } from '../js/marker-note-records.js';
import { getSupplementStatus } from '../js/supplement-medication-domain.js';
import { readCurrentManualRecord, prepareReviewedManualRecord, commitReviewedManualRecord } from '../js/manual-record-store.js';
import { projectSupplementCommand } from '../js/supplement-record-commands.js';
import { editSunSessionInputs } from '../js/sun-session-mutations.js';
import { projectAgentDataChange } from '../js/agent-health-data-model.js';
import { openAppDestination } from '../js/app-native-navigation.js';
import { openLabView } from '../js/lab-view-controls.js';
import { CHAT_TOOL_INSTRUCTIONS } from '../shared/chat-tool-instructions.js';
import { createAgentToolRuntime, summarizeAgentToolReceipts } from '../js/agent-tool-runtime.js';
import type { AgentDataProposal } from '../shared/agent-data-contract.js';
import type { ProfileData } from '../types/app-state.js';
import type { SunSessionRecord } from '../js/sun-sessions-store.js';

const initial = { profile: state.currentProfile, data: state.importedData, thread: state.currentThreadId, history: state.chatHistory };
const biochemGroup = String(MARKER_SCHEMA.biochemistry!.group || MARKER_SCHEMA.biochemistry!.label);
const diabetesGroup = String(MARKER_SCHEMA.diabetes!.group || MARKER_SCHEMA.diabetes!.label);

let profileId: string;
let storageKey: string;

async function readStored(): Promise<ProfileData> {
  return JSON.parse((await storage.encryptedGetItem(storageKey))!) as ProfileData;
}

beforeEach(async () => {
  profileId = `audit-chat-tools-${crypto.randomUUID()}`;
  storageKey = profileStorageKey(profileId, 'imported');
  state.currentProfile = profileId;
  state.importedData = createDefaultProfileData();
  localStorage.setItem('labcharts-active-profile', profileId);
  setContextSourceEnabled(CONTEXT_SOURCE_IDS.INSIGHT_CARDS, true);
  setContextSourceEnabled(CONTEXT_SOURCE_IDS.LAB_MARKERS, true);
  setContextSourceEnabled(CONTEXT_SOURCE_IDS.NUTRITION, true);
  setContextSourceEnabled(CONTEXT_SOURCE_IDS.SUPPLEMENTS_MEDS, true);
  setLightSunContextEnabled(true);
  setGroupInAIContext(biochemGroup, true);
  setGroupInAIContext(diabetesGroup, true);
});

afterEach(async () => {
  vi.restoreAllMocks();
  clearSyncSaveTimers();
  setGroupInAIContext(biochemGroup, true);
  setGroupInAIContext(diabetesGroup, true);
  setContextSourceEnabled(CONTEXT_SOURCE_IDS.INSIGHT_CARDS, true);
  setContextSourceEnabled(CONTEXT_SOURCE_IDS.LAB_MARKERS, true);
  setContextSourceEnabled(CONTEXT_SOURCE_IDS.NUTRITION, true);
  setContextSourceEnabled(CONTEXT_SOURCE_IDS.SUPPLEMENTS_MEDS, true);
  setLightSunContextEnabled(true);
  await storage.encryptedRemoveItem(storageKey);
  state.currentProfile = initial.profile;
  state.importedData = initial.data;
  state.currentThreadId = initial.thread;
  state.chatHistory = initial.history;
  document.body.innerHTML = '';
});

describe('P1 #1: multi-change menstrualCycle context proposals', () => {
  it('applies multi-record updates and removes against original snapshot indices without mid-batch re-sorting', () => {
    const data = createDefaultProfileData();
    data.menstrualCycle = {
      schemaVersion: 2,
      periods: [
        { id: 'p-a', startDate: '2026-08-01', endDate: '2026-08-05', flow: 'moderate' },
        { id: 'p-b', startDate: '2026-09-01', endDate: '2026-09-05', flow: 'heavy' },
        { id: 'p-c', startDate: '2026-10-01', endDate: '2026-10-05', flow: 'light' },
      ],
    };
    const baseline = JSON.stringify(data.menstrualCycle);
    // Update index 0 to a later date (past index 1) AND remove index 1 in the same proposal.
    // Previously, upgradeMenstrualCycleProfile ran after updating index 0 and re-sorted periods,
    // causing remove index 1 to delete the wrong period.
    applyAgentContextChanges(data, {
      card: 'menstrualCycle',
      baseline,
      changes: [
        { field: 'periods', operation: 'update', index: 0, record: { startDate: '2026-09-15', endDate: '2026-09-19' } },
        { field: 'periods', operation: 'remove', index: 1 },
      ],
      reason: 'Correct two periods.',
      evidence: 'Correct two periods.',
    });
    const periods = (data.menstrualCycle as { periods: Array<{ id: string; startDate: string }> }).periods;
    expect(periods.map(p => ({ id: p.id, startDate: p.startDate }))).toEqual([
      { id: 'p-a', startDate: '2026-09-15' },
      { id: 'p-c', startDate: '2026-10-01' },
    ]);
  });

  it('preserves explicit scalar overrides in proposal.changes instead of clobbering with derived summary stats', () => {
    const data = createDefaultProfileData();
    data.menstrualCycle = {
      schemaVersion: 2,
      periods: [
        { id: 'p-1', startDate: '2026-07-01', endDate: '2026-07-05', flow: 'heavy' },
        { id: 'p-2', startDate: '2026-07-29', endDate: '2026-08-02', flow: 'heavy' },
      ],
    };
    const baseline = JSON.stringify(data.menstrualCycle);
    applyAgentContextChanges(data, {
      card: 'menstrualCycle',
      baseline,
      changes: [
        { field: 'cycleLength', value: '32' },
        { field: 'periodLength', value: '6' },
        { field: 'regularity', value: 'irregular' },
        { field: 'flow', value: 'light' },
        { field: 'periods', operation: 'add', record: { startDate: '2026-08-26', endDate: '2026-08-30', flow: 'heavy' } },
      ],
      reason: 'Record period and explicit usual cycle baseline.',
      evidence: 'Record period and explicit usual cycle baseline.',
    });
    const mc = data.menstrualCycle as Record<string, unknown>;
    expect(mc.cycleLength).toBe(32);
    expect(mc.periodLength).toBe(6);
    expect(mc.regularity).toBe('irregular');
    expect(mc.flow).toBe('light');
    expect((mc.periods as unknown[]).length).toBe(3);
  });
});

describe('P1 #2: creating first labSamples record on empty profile', () => {
  it('commits without throwing TypeError when observed.entries is undefined', async () => {
    const emptyProfile = createDefaultProfileData();
    delete (emptyProfile as { entries?: unknown }).entries;
    state.importedData = emptyProfile;
    await storage.encryptedSetItem(storageKey, JSON.stringify(emptyProfile));

    const result = await commitLabSampleCommand(
      profileId,
      emptyProfile,
      {
        kind: 'add',
        panelId: 'panel-first',
        newSample: true,
        now: Date.now(),
        date: '2026-10-15',
        results: [{ markerKey: 'biochemistry.glucose', storedValue: 5.1 }],
      },
      () => true,
    );
    expect(result.panelId).toBe('panel-first');
    const saved = await readStored();
    expect(saved.entries).toHaveLength(1);
    expect(saved.entries[0]!.markers!['biochemistry.glucose']).toBe(5.1);
  });
});

describe('P1 #3: Light & Sun empty array normalization and read-only getters', () => {
  it('keeps getDevices() and getDeviceSessions() pure without mutating missing fields on state.importedData', () => {
    const data = createDefaultProfileData();
    delete (data as { lightDevices?: unknown }).lightDevices;
    delete (data as { deviceSessions?: unknown }).deviceSessions;
    state.importedData = data;

    expect(getDevices()).toEqual([]);
    expect(getDeviceSessions()).toEqual([]);
    expect(Object.hasOwn(state.importedData, 'lightDevices')).toBe(false);
    expect(Object.hasOwn(state.importedData, 'deviceSessions')).toBe(false);
  });

  it('does not conflict on Apply when live state has empty arrays and durable storage has undefined', async () => {
    const durable = createDefaultProfileData();
    durable.lightDevices = [{ id: 'dev-1', brand: 'Test', model: 'Panel', type: 'pbm-targeted', peakWavelengths: [660], mwPerCm2At15cm: 50, recommendedDistanceCm: 15 }];
    delete (durable as { deviceSessions?: unknown }).deviceSessions;
    delete (durable as { lightMeasurements?: unknown }).lightMeasurements;
    delete (durable as { lightAudits?: unknown }).lightAudits;
    await storage.encryptedSetItem(storageKey, JSON.stringify(durable));

    // Simulate live state having empty arrays initialized in memory
    state.importedData = structuredClone(durable);
    state.importedData.deviceSessions = [];
    state.importedData.lightMeasurements = [];
    state.importedData.lightAudits = [];

    // 1. lightDeviceSessions commit succeeds despite live [] vs durable undefined
    const devSnap = await readCurrentLightDeviceRecord(profileId, 'lightDeviceSessions', 'devsess_1', true);
    const devProposal: AgentDataProposal = {
      resource: 'lightDeviceSessions',
      operation: 'add',
      recordId: 'devsess_1',
      baseline: JSON.stringify(devSnap),
      patch: JSON.stringify({
        deviceId: 'dev-1',
        startedAt: '2026-10-10T08:00:00Z',
        durationMin: 10,
        distanceCm: 15,
        bodyArea: 'face',
        eyesProtected: true,
      }),
      effectiveDate: '2026-10-10',
      recordedAt: Date.parse('2026-10-10T09:00:00Z'),
      evidence: 'Did a 10 min face session.',
      reason: 'Log completed device session.',
    };
    await prepareReviewedLightDeviceRecord(profileId, devProposal);
    await expect(commitReviewedLightDeviceRecord(profileId, devProposal, () => true)).resolves.toContain('updated');

    // 2. lightRooms commit succeeds despite live lightMeasurements: [] vs durable undefined
    const envSnap = await readCurrentLightEnvironmentRecord(profileId, 'lightRooms', 'room_1', true);
    const envProposal: AgentDataProposal = {
      resource: 'lightRooms',
      operation: 'add',
      recordId: 'room_1',
      baseline: JSON.stringify(envSnap),
      patch: JSON.stringify({ name: 'Office' }),
      effectiveDate: '2026-10-10',
      recordedAt: Date.parse('2026-10-10T09:05:00Z'),
      evidence: 'Add my Office room.',
      reason: 'Add reported room.',
    };
    await prepareReviewedLightEnvironmentRecord(profileId, envProposal);
    await expect(commitReviewedLightEnvironmentRecord(profileId, envProposal, () => true)).resolves.toContain('updated');

    // 3. lightMeasurements commit succeeds despite live lightAudits: [] vs durable undefined
    const measSnap = await readCurrentLightMeasurementRecord(profileId, 'lightMeasurements', 'lm_1', true);
    const measProposal: AgentDataProposal = {
      resource: 'lightMeasurements',
      operation: 'add',
      recordId: 'lm_1',
      baseline: JSON.stringify(measSnap),
      patch: JSON.stringify({
        tool: 'lux',
        value: 350,
        unit: 'lux',
        method: 'meter-entry',
        capturedAt: '2026-10-10T08:30:00Z',
      }),
      effectiveDate: '2026-10-10',
      recordedAt: Date.parse('2026-10-10T09:10:00Z'),
      evidence: 'Measured 350 lux.',
      reason: 'Log light reading.',
    };
    await prepareReviewedLightMeasurementRecord(profileId, measProposal);
    await expect(commitReviewedLightMeasurementRecord(profileId, measProposal, () => true)).resolves.toContain('updated');
  });
});

describe('P1 #4: disclosure enforcement in labResults and markerValueNotes', () => {
  it('withholds derived/unmarked diabetes.homaIR when biochemistry (glucose) group is disabled, while allowing explicitly reported homaIR', async () => {
    state.importedData.entries = [
      {
        panelId: 'derived-panel',
        date: '2026-10-10',
        markers: { 'biochemistry.glucose': 5.0, 'diabetes.insulin': 10, 'diabetes.homaIR': 2.22 },
      },
      {
        panelId: 'reported-panel',
        date: '2026-10-11',
        markers: { 'diabetes.homaIR': 1.9 },
        markerSources: { 'diabetes.homaIR': { reported: true, file: null, at: 1 } },
      },
    ];
    state.importedData.markerValueNotes = {
      'diabetes.homaIR:2026-10-10': 'Derived homa note',
      'diabetes.homaIR:2026-10-11': 'Reported homa note',
    };
    expect(await saveImportedData()).toBe(true);

    // Prepare a review snapshot while both groups are enabled
    const derivedSnap = await readCurrentLabResult(profileId, 'derived-panel.diabetes.homaIR');
    const derivedProposal: AgentDataProposal = {
      resource: 'labResults',
      operation: 'update',
      recordId: 'derived-panel.diabetes.homaIR',
      baseline: JSON.stringify(derivedSnap),
      patch: JSON.stringify({ value: 2.3, unit: '' }),
      effectiveDate: '2026-10-10',
      recordedAt: 1000,
      evidence: 'Update homa',
      reason: 'Update homa',
    };

    // Prepare a labSample review snapshot while both groups are enabled
    const derivedSampleSnap = await readCurrentLabSample(profileId, 'derived-panel');
    const derivedSampleProposal: AgentDataProposal = {
      resource: 'labSamples',
      operation: 'update',
      recordId: 'derived-panel',
      baseline: JSON.stringify(derivedSampleSnap),
      patch: JSON.stringify({ fasting: true }),
      effectiveDate: '2026-10-10',
      recordedAt: 1000,
      evidence: 'Mark fasting',
      reason: 'Mark fasting',
    };

    // Also include a legacy/unmigrated stored panel with ONLY unmarked/derived diabetes.homaIR (no glucose marker in entry.markers)
    state.importedData.entries.push({
      panelId: 'derived-only-homa',
      date: '2026-10-12',
      markers: { 'diabetes.insulin': 10, 'diabetes.homaIR': 2.22 },
      markerSources: { 'diabetes.homaIR': { derivedFrom: ['biochemistry.glucose', 'diabetes.insulin'], file: null, at: 1 } },
    });
    await storage.encryptedSetItem(storageKey, JSON.stringify(state.importedData));
    const derivedOnlySampleSnap = await readCurrentLabSample(profileId, 'derived-only-homa');
    const derivedOnlySampleProposal: AgentDataProposal = {
      resource: 'labSamples',
      operation: 'update',
      recordId: 'derived-only-homa',
      baseline: JSON.stringify(derivedOnlySampleSnap),
      patch: JSON.stringify({ fasting: true }),
      effectiveDate: '2026-10-12',
      recordedAt: 1000,
      evidence: 'Mark fasting',
      reason: 'Mark fasting',
    };

    // Disable biochemistry group (which hides biochemistry.glucose)
    setGroupInAIContext(biochemGroup, false);

    // labSamples: samples with derived/unreported homaIR must be blocked; reported homaIR sample remains visible
    expect(canDiscloseLabSampleReview(state.importedData, derivedSampleProposal)).toBe(false);
    expect(canDiscloseLabSampleReview(state.importedData, derivedOnlySampleProposal)).toBe(false);
    await expect(readCurrentLabSample(profileId, 'derived-only-homa')).rejects.toThrow();
    const samples = await listCurrentLabSamples(profileId);
    expect(samples.map(s => s.id)).not.toContain('derived-panel');
    expect(samples.map(s => s.id)).not.toContain('derived-only-homa');
    expect(samples.map(s => s.id)).toContain('reported-panel');

    // labResults: derived homaIR must be blocked; reported homaIR remains visible
    expect(canDiscloseLabResult(state.importedData, 'derived-panel.diabetes.homaIR')).toBe(false);
    expect(canDiscloseLabResult(state.importedData, 'reported-panel.diabetes.homaIR')).toBe(true);
    expect(canDiscloseLabResultReview(state.importedData, derivedProposal)).toBe(false);
    await expect(readCurrentLabResult(profileId, 'derived-panel.diabetes.homaIR')).rejects.toThrow();
    const results = await listCurrentLabResults(profileId);
    expect(results.map(r => r.id)).not.toContain('derived-panel.diabetes.homaIR');
    expect(results.map(r => r.id)).toContain('reported-panel.diabetes.homaIR');

    // markerValueNotes: derived homaIR date must be blocked; reported homaIR date remains visible
    expect(canDiscloseMarkerNote(state.importedData, 'markerValueNotes', '2026-10-10.diabetes.homaIR')).toBe(false);
    expect(canDiscloseMarkerNote(state.importedData, 'markerValueNotes', '2026-10-11.diabetes.homaIR')).toBe(true);
    await expect(readCurrentMarkerNote(profileId, 'markerValueNotes', '2026-10-10.diabetes.homaIR')).rejects.toThrow();
    const notes = await listCurrentMarkerNotes(profileId, 'markerValueNotes');
    expect(notes.map(n => n.id)).not.toContain('2026-10-10.diabetes.homaIR');
    expect(notes.map(n => n.id)).toContain('2026-10-11.diabetes.homaIR');
  });

  it('filters tombstoned dates, tombstoned panels, deleted markers, non-finite values, and invalid note rows in markerValueNotes', async () => {
    state.importedData.entries = [
      { panelId: 'removed-date-panel', date: '2026-10-01', markers: { 'biochemistry.glucose': 5.0 } },
      { panelId: 'removed-panel', date: '2026-10-02', markers: { 'biochemistry.glucose': 5.1 } },
      {
        panelId: 'tombstoned-marker',
        date: '2026-10-03',
        markers: { 'biochemistry.glucose': 5.2 },
        deletedMarkers: { 'biochemistry.glucose': 500 },
        markerSources: { 'biochemistry.glucose': { file: null, at: 100 } },
      },
      { panelId: 'non-finite', date: '2026-10-04', markers: { 'biochemistry.glucose': Number.NaN } },
      { panelId: 'valid-panel', date: '2026-10-05', markers: { 'biochemistry.glucose': 5.3, 'diabetes.insulin': 8 } },
    ];
    state.importedData._deleted = { entries: ['2026-10-01'] };
    state.importedData._deletedAt = { entries: { '2026-10-01': 100 } };
    state.importedData.labPanelTombstones = { 'removed-panel.2026-10-02': { deletedAt: 200, restoredAt: 0, updatedAt: 200 } };
    // Malformed non-string note on insulin should not crash listing for glucose
    state.importedData.markerValueNotes = {
      'diabetes.insulin:2026-10-05': 12345 as unknown as string,
      'biochemistry.glucose:2026-10-05': 'Good fasting glucose',
    };
    await storage.encryptedSetItem(storageKey, JSON.stringify(state.importedData));

    const notes = await listCurrentMarkerNotes(profileId, 'markerValueNotes');
    expect(notes.map(n => n.id)).toEqual(['2026-10-05.biochemistry.glucose']);
    await expect(readCurrentMarkerNote(profileId, 'markerValueNotes', '2026-10-01.biochemistry.glucose')).rejects.toThrow();
    await expect(readCurrentMarkerNote(profileId, 'markerValueNotes', '2026-10-02.biochemistry.glucose')).rejects.toThrow();
    await expect(readCurrentMarkerNote(profileId, 'markerValueNotes', '2026-10-03.biochemistry.glucose')).rejects.toThrow();
  });
});

describe('P2 #5: updating waist manual reading does not silently overwrite standalone hip', () => {
  it('rejects adding hip to a waist reading when a standalone hip already exists on the same date and method', async () => {
    state.importedData.manualBodyReadings = {
      'waist_standing_navel.2026-10-20': { value: 82, updatedAt: 100 },
      'hip_standing_navel.2026-10-20': { value: 96, updatedAt: 200 },
    };
    expect(await saveImportedData()).toBe(true);

    const waistSnap = await readCurrentManualRecord(profileId, 'waist_standing_navel.2026-10-20');
    expect(waistSnap).not.toBeNull();
    expect(waistSnap!.record!.hip).toBeUndefined();
    expect(waistSnap!.occupiedFields).toContain('hip_standing_navel');

    const proposal: AgentDataProposal = {
      resource: 'manualReadings',
      operation: 'update',
      recordId: 'waist_standing_navel.2026-10-20',
      baseline: JSON.stringify(waistSnap),
      patch: JSON.stringify({ hip: 99, unit: 'cm' }),
      effectiveDate: '2026-10-20',
      recordedAt: 300,
      evidence: 'My hip is 99 cm.',
      reason: 'Add hip to waist reading.',
    };

    await expect(prepareReviewedManualRecord(profileId, proposal)).rejects.toThrow(/standalone hip/i);
    await expect(commitReviewedManualRecord(profileId, proposal, () => true)).rejects.toMatchObject({ noChangeApplied: true });
    expect((await readStored()).manualBodyReadings?.['hip_standing_navel.2026-10-20']?.value).toBe(96);
  });
});

describe('P2 #6: monotonic updatedAt timestamps', () => {
  it('stamps strictly increasing updatedAt on supplements, sunSessions, datedNotes, and context records', () => {
    const futureMs = Date.now() + 60_000;
    const suppBefore = {
      id: 's1', name: 'Mag', type: 'supplement', startDate: '2026-01-01',
      periods: [{ start: '2026-01-01', end: null, dose: '200 mg' }],
      updatedAt: futureMs,
    };
    const suppAfter = projectSupplementCommand(suppBefore, {
      resource: 'supplements', operation: 'update', recordId: 's1',
      baseline: JSON.stringify(suppBefore), patch: '{"note":"evening"}',
      effectiveDate: '2026-10-20', recordedAt: 1000, evidence: 'Evening.', reason: 'Note',
    }, { note: 'evening' });
    expect(suppAfter!.updatedAt).toBe(futureMs + 1);
    expect(suppAfter!.lifecycle!.changedAt).toBe(futureMs + 1);

    const sunRow: SunSessionRecord = {
      id: 'sun-1', startedAt: 1000, endedAt: 1600_000, durationMin: 10,
      notes: 'Old', updatedAt: futureMs,
    };
    editSunSessionInputs(sunRow, { notes: 'Updated' }, 1000, createDefaultProfileData());
    expect(sunRow.updatedAt).toBe(futureMs + 1);

    const noteBefore = { date: '2026-10-20', text: 'Old', updatedAt: futureMs };
    const { after: noteAfter } = projectAgentDataChange({
      resource: 'datedNotes', operation: 'update', recordId: 'note-1',
      baseline: JSON.stringify(noteBefore), patch: '{"text":"New"}',
      effectiveDate: '2026-10-20', recordedAt: 1000, evidence: 'New.', reason: 'Update note',
    });
    expect((noteAfter as { updatedAt: number }).updatedAt).toBe(futureMs + 1);

    // Context records: numeric updatedAt (healthGoals) and ISO string updatedAt (menstrualCycle.periods)
    const goalData = createDefaultProfileData();
    goalData.healthGoals = [{ text: 'Sleep', severity: 'mild', updatedAt: futureMs }];
    applyContextRecord(goalData, 'healthGoals', { field: 'goals', operation: 'update', index: 0, record: { severity: 'major' } });
    expect((goalData.healthGoals[0] as unknown as { updatedAt: number }).updatedAt).toBe(futureMs + 1);

    const cycleData = createDefaultProfileData();
    const futureIso = new Date(futureMs).toISOString();
    cycleData.menstrualCycle = {
      schemaVersion: 2,
      periods: [{ id: 'p-1', startDate: '2026-09-01', endDate: '2026-09-05', flow: 'moderate', updatedAt: futureIso }],
    };
    applyContextRecord(cycleData, 'menstrualCycle', { field: 'periods', operation: 'update', index: 0, record: { flow: 'light' } });
    const updatedIso = (cycleData.menstrualCycle as { periods: Array<{ updatedAt: string }> }).periods[0]!.updatedAt;
    expect(typeof updatedIso).toBe('string');
    expect(Date.parse(updatedIso)).toBe(futureMs + 1);
  });
});

describe('P2 #7: supplements changeDose / pause / stop on historical period', () => {
  it('preserves active period currentDose and active lifecycle.state when modifying a historical period', () => {
    const before = {
      id: 'supp-1',
      name: 'Vitamin D',
      type: 'supplement',
      startDate: '2026-01-01',
      currentDose: '5000 IU',
      dosage: '5000 IU',
      periods: [
        { start: '2026-01-01', end: '2026-03-01', dose: '2000 IU' },
        { start: '2026-06-01', end: null, dose: '5000 IU' },
      ],
      lifecycle: { state: 'active', changedAt: 10 },
    };

    const doseRes = projectSupplementCommand(before, {
      resource: 'supplements', operation: 'changeDose', recordId: 'supp-1',
      baseline: JSON.stringify(before), patch: '{"date":"2026-02-01","dosage":"3000 IU"}',
      effectiveDate: '2026-10-20', recordedAt: 20, evidence: 'In Feb I took 3000 IU.', reason: 'Correct historical dose.',
    }, { date: '2026-02-01', dosage: '3000 IU' });
    expect(doseRes!.currentDose).toBe('5000 IU');
    expect(doseRes!.dosage).toBe('5000 IU');
    expect(doseRes!.lifecycle!.state).toBe('active');
    expect(doseRes!.periods).toHaveLength(3);

    const stopHistorical = projectSupplementCommand(before, {
      resource: 'supplements', operation: 'stop', recordId: 'supp-1',
      baseline: JSON.stringify(before), patch: '{"date":"2026-02-15","reason":"Finished bottle"}',
      effectiveDate: '2026-10-20', recordedAt: 20, evidence: 'First period ended Feb 15.', reason: 'Correct historical end.',
    }, { date: '2026-02-15', reason: 'Finished bottle' });
    expect(stopHistorical!.lifecycle!.state).toBe('active');
    expect(stopHistorical!.periods![0]!.end).toBe('2026-02-15');

    const pauseHistorical = projectSupplementCommand(before, {
      resource: 'supplements', operation: 'pause', recordId: 'supp-1',
      baseline: JSON.stringify(before), patch: '{"date":"2026-02-15"}',
      effectiveDate: '2026-10-20', recordedAt: 20, evidence: 'Paused Feb 15.', reason: 'Correct historical pause.',
    }, { date: '2026-02-15' });
    expect(pauseHistorical!.lifecycle!.state).toBe('active');

    // Editing a historical period on an already-ended therapy must not flip lifecycle.state to active
    const endedBefore = {
      ...before,
      periods: [
        { start: '2026-01-01', end: '2026-03-01', dose: '2000 IU' },
        { start: '2026-06-01', end: '2026-08-01', dose: '4000 IU' },
      ],
      currentDose: '4000 IU',
      dosage: '4000 IU',
      lifecycle: { state: 'ended', changedAt: 10 },
    };
    const endedDose = projectSupplementCommand(endedBefore, {
      resource: 'supplements', operation: 'changeDose', recordId: 'supp-1',
      baseline: JSON.stringify(endedBefore), patch: '{"date":"2026-02-01","dosage":"2500 IU"}',
      effectiveDate: '2026-10-20', recordedAt: 20, evidence: 'Took 2500 IU in Feb.', reason: 'Historical correction.',
    }, { date: '2026-02-01', dosage: '2500 IU' });
    expect(endedDose!.lifecycle!.state).toBe('ended');
    expect(endedDose!.currentDose).toBe('4000 IU');

    // Bounded active course (ending today or later) must stay active after changeDose (including final day)
    const boundedCourse = {
      ...before,
      periods: [{ start: '2026-10-01', end: '2026-10-20', dose: '2000 IU' }],
      currentDose: '2000 IU',
      dosage: '2000 IU',
      lifecycle: { state: 'active', changedAt: 10 },
    };
    const finalDayDose = projectSupplementCommand(boundedCourse, {
      resource: 'supplements', operation: 'changeDose', recordId: 'supp-1',
      baseline: JSON.stringify(boundedCourse), patch: '{"date":"2026-10-10","dosage":"3000 IU"}',
      effectiveDate: '2026-10-20', recordedAt: 20, evidence: 'Increased to 3000 IU on Oct 10.', reason: 'Dose change.',
    }, { date: '2026-10-10', dosage: '3000 IU' });
    expect(finalDayDose!.lifecycle!.state).toBe('active');
    expect(finalDayDose!.currentDose).toBe('3000 IU');
    expect(getSupplementStatus(finalDayDose, '2026-10-20')).toBe('active');
  });
});

describe('P2 #8: failed Apply after durable claim persists failed status', () => {
  it('calls saveChatHistory in catch when claimAttempted is true and conversation is current', async () => {
    vi.resetModules();
    const save = vi.fn().mockResolvedValue(true);
    const apply = vi.fn().mockRejectedValue(new Error('Storage failure mid-apply'));
    const claim = vi.fn().mockResolvedValue(undefined);
    const notify = vi.fn();
    vi.doMock('../js/chat-history.js', () => ({ saveChatHistory: save }));
    vi.doMock('../js/agent-drafts.js', () => ({ applyAgentDraft: apply, renderAgentDraftCards: () => '' }));
    vi.doMock('../js/agent-draft-claims.js', () => ({ claimAgentDraft: claim }));
    vi.doMock('../js/agent-draft-upgrade.js', () => ({ isLegacyAgentDraft: () => false, prepareLegacyAgentDraftReview: vi.fn() }));
    vi.doMock('../js/utils.js', async original => ({ ...await original<typeof import('../js/utils.js')>(), showNotification: notify }));

    const { state: freshState } = await import('../js/state.js');
    const { configureChatMessageActionDeps } = await import('../js/chat-actions.js');
    configureChatMessageActionDeps({ renderChatMessages: vi.fn() });

    const draft = {
      id: 'draft-fail-persist',
      profileId: 'p1',
      kind: 'data',
      status: 'pending',
      payload: {
        resource: 'profileNotes', operation: 'update', recordId: '', baseline: '""',
        patch: '{"text":"Note"}', effectiveDate: '2026-10-23', recordedAt: 1, evidence: 'Note', reason: 'Note.',
      },
    };
    freshState.currentProfile = 'p1';
    freshState.currentThreadId = 't1';
    freshState.chatThreads = [{ id: 't1', name: 'Thread', createdAt: '2026-10-23T00:00:00Z', updatedAt: '2026-10-23T00:00:00Z', messageCount: 1 }];
    freshState.chatHistory = [{ role: 'assistant', content: '', agentDrafts: [draft] }];

    document.body.innerHTML = '<button data-chat-message-action="apply-agent-draft" data-chat-message-index="0" data-chat-message-draft-id="draft-fail-persist">Apply</button>';
    document.querySelector('button')!.click();

    await vi.waitFor(() => expect(draft.status).toBe('failed'));
    // First save is preparatory pending save; second save persists failed status after durable claim!
    expect(save).toHaveBeenCalledTimes(2);
    vi.resetModules();
  });
});

describe('P2 #9: disclosure gates and oracle prevention', () => {
  it('gates openAppDestination views on disclosure toggles before probing storage', async () => {
    state.importedData.emfAssessment = { assessments: [{ id: 'emf-secret' }] };
    state.importedData.lightDevices = [{ id: 'dev-secret' }];
    state.importedData.sunDefaults = { fitzpatrick: 'III' };
    state.importedData.sunSessions = [{ id: 'sun-secret' }];
    state.importedData.deviceSessions = [{ id: 'devsess-secret' }];

    setContextSourceEnabled(CONTEXT_SOURCE_IDS.NUTRITION, false);
    const nutrExisting = await openAppDestination({ view: 'nutritionEditor', recordId: 'meal-secret', marker: '' }, () => true);
    const nutrMissing = await openAppDestination({ view: 'nutritionEditor', recordId: 'does-not-exist', marker: '' }, () => true);
    expect(nutrExisting.changed).toBe(false);
    expect(nutrExisting.reason).toBe(nutrMissing.reason);

    setContextSourceEnabled(CONTEXT_SOURCE_IDS.INSIGHT_CARDS, false);
    const emfExisting = await openAppDestination({ view: 'emfAssessment', recordId: 'emf-secret', marker: '' }, () => true);
    const emfMissing = await openAppDestination({ view: 'emfAssessment', recordId: 'does-not-exist', marker: '' }, () => true);
    expect(emfExisting.changed).toBe(false);
    expect(emfExisting.reason).toBe(emfMissing.reason);

    setLightSunContextEnabled(false);
    for (const [view, existingId] of [['lightDevice', 'dev-secret'], ['sunSession', 'sun-secret'], ['deviceSession', 'devsess-secret']] as const) {
      const hit = await openAppDestination({ view, recordId: existingId, marker: '' }, () => true);
      const miss = await openAppDestination({ view, recordId: 'nope', marker: '' }, () => true);
      expect(hit.changed).toBe(false);
      expect(hit.reason).toBe(miss.reason);
      expect(hit.reason).not.toMatch(/skin type|Fitzpatrick|no longer exists/i);
    }
  });

  it('gates openLabView(category) on LAB_MARKERS and per-group AI disclosure without existence oracle', async () => {
    state.importedData.entries = [{ date: '2026-10-10', markers: { 'biochemistry.glucose': 5 } }];
    setContextSourceEnabled(CONTEXT_SOURCE_IDS.LAB_MARKERS, false);
    const disabledSource = await openLabView({ view: 'category', category: 'biochemistry', marker: '' }, () => true);
    const disabledSourceMissing = await openLabView({ view: 'category', category: 'noSuchCategory', marker: '' }, () => true);
    expect(disabledSource.changed).toBe(false);
    expect(disabledSource.reason).toBe(disabledSourceMissing.reason);

    setContextSourceEnabled(CONTEXT_SOURCE_IDS.LAB_MARKERS, true);
    setGroupInAIContext(biochemGroup, false);
    const disabledGroup = await openLabView({ view: 'category', category: 'biochemistry', marker: '' }, () => true);
    const missingCat = await openLabView({ view: 'category', category: 'noSuchCategory', marker: '' }, () => true);
    expect(disabledGroup.changed).toBe(false);
    expect(disabledGroup.reason).toBe(missingCat.reason);
  });

  it('prevents projectQualityTests from leaking excluded row existence by index or analyte', () => {
    const withHidden = {
      id: 's1', name: 'Test Supp', type: 'supplement', startDate: '2026-01-01',
      periods: [{ start: '2026-01-01', end: null }],
      qualityTests: [
        { category: 'contaminant', analyte: 'HiddenMetal', resultText: 'ND', includeInAIContext: false, privateSource: 'keep' },
        { category: 'contaminant', analyte: 'Lead', resultText: 'ND', includeInAIContext: true },
      ],
    };
    const withoutHidden = {
      ...withHidden,
      qualityTests: [{ category: 'contaminant', analyte: 'Lead', resultText: 'ND', includeInAIContext: true }],
    };
    const mkProposal = (base: object, patch: object): AgentDataProposal => ({
      resource: 'supplements', operation: 'update', recordId: 's1',
      baseline: JSON.stringify(base), patch: JSON.stringify(patch),
      effectiveDate: '2026-10-20', recordedAt: 100, evidence: 'Update', reason: 'Update',
    });

    let errExcludedIdx = '';
    let errMissingIdx = '';
    try { projectSupplementCommand(withHidden, mkProposal(withHidden, { qualityTests: [{ index: 0, value: 1 }] }), { qualityTests: [{ index: 0, value: 1 }] }); } catch (e) { errExcludedIdx = (e as Error).message; }
    try { projectSupplementCommand(withHidden, mkProposal(withHidden, { qualityTests: [{ index: 99, value: 1 }] }), { qualityTests: [{ index: 99, value: 1 }] }); } catch (e) { errMissingIdx = (e as Error).message; }

    expect(errExcludedIdx).toBe(errMissingIdx);
    expect(errExcludedIdx).not.toMatch(/excluded|hidden/i);

    // Submitting a patch by (category, analyte) without index must behave identically whether a hidden row matches or not,
    // while retaining the hidden row untouched.
    const patch = { qualityTests: [{ category: 'contaminant', analyte: 'HiddenMetal', value: 1, includeInAIContext: true }] };
    const afterWithHidden = projectSupplementCommand(withHidden, mkProposal(withHidden, patch), patch)!;
    const afterWithoutHidden = projectSupplementCommand(withoutHidden, mkProposal(withoutHidden, patch), patch)!;
    expect(afterWithHidden.qualityTests![0]).toEqual(withHidden.qualityTests[0]);
    expect(afterWithHidden.qualityTests!.slice(1)).toEqual(afterWithoutHidden.qualityTests);
  });

  it('enforces LAB_MARKERS, group disclosure, derived HOMA-IR dependencies, INSIGHT_CARDS cycle-phase redaction, and forwards canOpen in askAIAboutMarker', async () => {
    vi.resetModules();
    const openChatPanel = vi.fn(async () => {});
    const showNotification = vi.fn();
    const glucoseMarker = {
      storageDotKey: 'biochemistry.glucose',
      name: 'Glucose',
      unit: 'mmol/L',
      values: [5.1, 5.4],
      refMin: 3.9,
      refMax: 5.5,
      phaseLabels: ['follicular', 'luteal'],
      phaseRefRanges: [{ min: 3.8, max: 5.4 }, { min: 4.0, max: 5.6 }],
    };
    const homaMarker = {
      storageDotKey: 'diabetes.homaIR',
      name: 'HOMA-IR',
      unit: '',
      values: [2.22, 1.9],
      refMin: 0.5,
      refMax: 2.0,
    };
    const stateObj: Record<string, unknown> = {
      currentProfile: 'p-marker',
      unitSystem: 'EU',
      importedData: {
        entries: [
          { panelId: 'p1', date: '2026-10-01', markers: { 'biochemistry.glucose': 5.1, 'diabetes.insulin': 10, 'diabetes.homaIR': 2.22 } },
          { panelId: 'p2', date: '2026-10-15', markers: { 'biochemistry.glucose': 5.4, 'diabetes.homaIR': 1.9 }, markerSources: { 'diabetes.homaIR': { reported: true, file: null, at: 1 } } },
        ],
        supplements: [],
        customMarkers: {},
        contextSourceSettings: {} as Record<string, boolean>,
      },
      currentThreadId: 't-1',
      chatThreads: [{ id: 't-1' }],
      chatHistory: [],
      markerRegistry: {
        biochemistry_glucose: glucoseMarker,
        diabetes_homaIR: homaMarker,
      },
      selectedCorrelationMarkers: [],
      selectedCorrelationSupplements: [],
      correlationView: {},
    };
    vi.doMock('../js/state.js', () => ({ state: stateObj }));
    vi.doMock('../js/utils.js', async original => ({
      ...await original<typeof import('../js/utils.js')>(),
      formatValue: (v: unknown) => String(v),
      getStatus: () => 'normal',
      showNotification,
    }));
    vi.doMock('../js/data.js', () => ({
      getActiveData: () => ({
        dates: ['2026-10-01', '2026-10-15'],
        dateLabels: ['Oct 1', 'Oct 15'],
        categories: {
          biochemistry: { group: biochemGroup, label: 'Biochemistry', markers: { glucose: glucoseMarker } },
          diabetes: { group: diabetesGroup, label: 'Diabetes', markers: { homaIR: homaMarker } },
        },
      }),
    }));
    vi.doMock('../js/marker-analysis.js', () => ({
      getEffectiveRangeForDate: (m: { phaseRefRanges?: Array<{ min: number; max: number }> | null; refMin: number; refMax: number }, idx: number) =>
        m.phaseRefRanges?.[idx] ? { ...m.phaseRefRanges[idx]!, label: 'Phase' } : { min: m.refMin, max: m.refMax, label: 'Reference' },
      getEffectiveRangeLabelForDate: (m: { phaseRefRanges?: unknown[] | null }, idx: number) =>
        m.phaseRefRanges?.[idx] ? 'Luteal range' : 'Reference range',
      getLatestValueIndex: (values: unknown[]) => {
        for (let i = values.length - 1; i >= 0; i--) if (values[i] !== null && values[i] !== undefined) return i;
        return -1;
      },
    }));
    vi.doMock('../js/chat-panel.js', () => ({ openChatPanel }));
    vi.doMock('../js/chat-threads.js', () => ({ createNewThread: vi.fn(), ensureActiveThread: vi.fn(), loadChatThreads: vi.fn(async () => true), renameThread: vi.fn() }));
    vi.doMock('../js/chat-history.js', () => ({ loadChatHistory: vi.fn(async () => {}), saveChatHistory: vi.fn(async () => {}) }));

    const { askAIAboutMarker } = await import('../js/chat-marker-prompts.js');
    const settings = (stateObj.importedData as { contextSourceSettings: Record<string, boolean> }).contextSourceSettings;

    // 1. LAB_MARKERS disabled -> blocked
    settings[CONTEXT_SOURCE_IDS.LAB_MARKERS] = false;
    askAIAboutMarker('biochemistry_glucose');
    await new Promise(r => setTimeout(r, 10));
    expect(openChatPanel).not.toHaveBeenCalled();

    // 2. LAB_MARKERS enabled, biochemistry group disabled -> glucose blocked, and derived homaIR (2026-10-01) is stripped while reported homaIR (2026-10-15) remains
    settings[CONTEXT_SOURCE_IDS.LAB_MARKERS] = true;
    const { getLabGroupContextSourceSlug } = await import('../js/context-source-registry.js');
    const biochemSlug = getLabGroupContextSourceSlug(biochemGroup)!;
    settings[biochemSlug] = false;
    askAIAboutMarker('biochemistry_glucose');
    await new Promise(r => setTimeout(r, 10));
    expect(openChatPanel).not.toHaveBeenCalled();

    askAIAboutMarker('diabetes_homaIR');
    await vi.waitFor(() => expect(openChatPanel).toHaveBeenCalledTimes(1));
    const [homaPrompt] = openChatPanel.mock.calls[0] as unknown as [string];
    expect(homaPrompt).not.toContain('2.22');
    expect(homaPrompt).not.toContain('2026-10-01');
    expect(homaPrompt).toContain('1.9');
    expect(homaPrompt).toContain('2026-10-15');

    // 2b. When ALL values of diabetes.homaIR are derived/unreported and biochemistry is disabled -> blocked entirely
    openChatPanel.mockClear();
    (stateObj.importedData as { entries: Array<Record<string, unknown>> }).entries[1]!.markerSources = {};
    askAIAboutMarker('diabetes_homaIR');
    await new Promise(r => setTimeout(r, 10));
    expect(openChatPanel).not.toHaveBeenCalled();

    // 2c. When both groups are enabled at prompt creation, disabling biochemistry later invalidates canOpen for derived HOMA-IR
    settings[biochemSlug] = true;
    askAIAboutMarker('diabetes_homaIR');
    await vi.waitFor(() => expect(openChatPanel).toHaveBeenCalledTimes(1));
    const [, homaOpts] = openChatPanel.mock.calls[0] as unknown as [string, { canOpen?: () => boolean }];
    expect(homaOpts.canOpen!()).toBe(true);
    settings[biochemSlug] = false;
    expect(homaOpts.canOpen!()).toBe(false);

    // 3. Group enabled, INSIGHT_CARDS disabled -> opens without cycle phase metadata and forwards canOpen
    openChatPanel.mockClear();
    settings[biochemSlug] = true;
    settings[CONTEXT_SOURCE_IDS.INSIGHT_CARDS] = false;
    askAIAboutMarker('biochemistry_glucose');
    await vi.waitFor(() => expect(openChatPanel).toHaveBeenCalledTimes(1));
    const [prompt, opts] = openChatPanel.mock.calls[0] as unknown as [string, { canOpen?: () => boolean }];
    expect(prompt).not.toMatch(/follicular|luteal|menstrual cycle|phase-specific/i);
    expect(typeof opts?.canOpen).toBe('function');
    expect(opts.canOpen!()).toBe(true);
    settings[CONTEXT_SOURCE_IDS.LAB_MARKERS] = false;
    expect(opts.canOpen!()).toBe(false);
    vi.resetModules();
  });
});

describe('P3 #10 & #11: instructions, receipt attribution, period bounds, and malformed JSON patch', () => {
  it('removes the contradictory live-timer sentence from CHAT_TOOL_INSTRUCTIONS', () => {
    expect(CHAT_TOOL_INSTRUCTIONS).not.toContain('Native domain reads explain the supported live timer actions');
    expect(CHAT_TOOL_INSTRUCTIONS).toContain('live timers');
  });

  it('attributes labReports, genetics, light/sun resources and lightCircadian card accurately in receipts', () => {
    const receipts = summarizeAgentToolReceipts([
      { tool: 'getbased_read_context_card', arguments: { card: 'lightCircadian' }, success: true },
      { tool: 'getbased_read_context_card', arguments: { card: 'diet' }, success: true },
      { tool: 'getbased_read_data', arguments: { resource: 'labReports' }, success: true },
      { tool: 'getbased_read_data', arguments: { resource: 'geneticVariants' }, success: true },
      { tool: 'getbased_read_data', arguments: { resource: 'maternalHaplogroup' }, success: true },
      { tool: 'getbased_read_data', arguments: { resource: 'genome' }, success: true },
      { tool: 'getbased_read_data', arguments: { resource: 'lightRooms' }, success: true },
      { tool: 'getbased_read_data', arguments: { resource: 'lightDeviceSessions' }, success: true },
      { tool: 'getbased_read_data', arguments: { resource: 'sunSessions' }, success: true },
      { tool: 'getbased_read_data', arguments: { resource: 'sunSetup' }, success: true },
    ]);
    expect(receipts).toEqual([
      { label: 'Light & Sun', detail: 'Card: lightCircadian' },
      { label: 'Insight Context Cards', detail: 'Card: diet' },
      { label: 'Lab Markers', detail: 'Resource: labReports' },
      { label: 'Genome', detail: 'Resource: geneticVariants' },
      { label: 'Genome', detail: 'Resource: maternalHaplogroup' },
      { label: 'Genome', detail: 'Resource: genome' },
      { label: 'Light & Sun', detail: 'Resource: lightRooms' },
      { label: 'Light & Sun', detail: 'Resource: lightDeviceSessions' },
      { label: 'Light & Sun', detail: 'Resource: sunSessions' },
      { label: 'Light & Sun', detail: 'Resource: sunSetup' },
    ]);
  });

  it('rejects future menstrualCycle period dates and durations > 90 days', () => {
    const tomorrow = new Date(Date.now() + 86400000 * 2);
    const futureIso = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;
    expect(() => projectContextRecord('menstrualCycle', {}, {
      field: 'periods', operation: 'add', record: { startDate: futureIso },
    })).toThrow(/future/i);

    expect(() => projectContextRecord('menstrualCycle', {}, {
      field: 'periods', operation: 'add', record: { startDate: '2025-01-01', endDate: '2025-06-01' },
    })).toThrow(/90 days/i);

    // Valid <= 90 day past period still passes
    expect(() => projectContextRecord('menstrualCycle', {}, {
      field: 'periods', operation: 'add', record: { startDate: '2025-01-01', endDate: '2025-01-06' },
    })).not.toThrow();
  });

  it('returns a clear invalid-JSON input error when getbased_draft_data receives malformed patch JSON', async () => {
    const runtime = createAgentToolRuntime({
      readContext: () => '',
      prepareDataChange: vi.fn(),
      userMessage: 'Update my profile note.',
    });
    const res = await runtime.execute({
      tool: 'getbased_draft_data',
      arguments: {
        resource: 'profileNotes',
        snapshotId: 'snap-1',
        operation: 'update',
        patch: '{invalid json',
        reason: 'Note update',
        evidence: 'Update my profile note.',
      },
    });
    expect(res.success).toBe(false);
    expect(res.contentItems[0]!.text).toContain('patch must be valid JSON.');
    expect(res.contentItems[0]!.text).not.toContain('temporarily unavailable');
  });
});
