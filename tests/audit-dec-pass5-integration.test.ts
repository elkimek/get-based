// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { state } from '../js/state.js';
import { createDefaultProfileData } from '../js/profile.js';
import { DELTA_MAPS, DELTA_SCALARS } from '../js/sync-delta-surfaces.js';
import { DELTA_MAP_CONFIG } from '../js/sync-delta-surface-config.js';
import { _planKeyedMapDelta } from '../js/sync-delta-map-planner.js';
import { mergeMapRowsIntoImported } from '../js/sync-delta-map-merge.js';
import { getDeltaCutoverReadiness } from '../js/sync-delta-readiness.js';
import { configureSyncDelta } from '../js/sync-delta.js';
import { planProfileDeltas } from '../js/sync-push-deltas.js';
import { mergeRestoredDisplayMetadata } from '../js/lab-display-import.js';
import { GLOBAL_SETTINGS_KEYS, prepareBackupRestore } from '../js/backup-restore-plan.js';
import { AI_SETTINGS_KEYS, DISPLAY_PREF_SUFFIXES, collectDisplayPrefs } from '../js/sync-payload-collectors.js';
import { SYNC_PROFILE_FIELDS, selectSyncedProfile } from '../js/sync-profile-fields.js';
import { setInsightContextCardsEnabled, setLightSunContextEnabled } from '../js/lab-context-settings.js';
import { buildRoomContext, getRoomAIView, getRoomFingerprint } from '../js/light-env-ai-analysis.js';
import { buildBurdenContext, getBurdenFingerprint, getBurdenInterpretationView } from '../js/light-burden-ai-analysis.js';
import { buildChannelMixContext, getChannelMixFingerprint, renderChannelMixVerdict } from '../js/light-channels-ai-analysis.js';
import { buildScreenContext, getScreenAIView, getScreenFingerprint } from '../js/light-screen-ai-analysis.js';
import { buildMeasurementContext, getMeasurementAIView, getMeasurementFingerprint } from '../js/light-tools-ai-analysis.js';
import { buildAuditContext, getAuditAIView, getAuditDotView, getAuditFingerprint } from '../js/light-audit-ai-analysis.js';
import { buildSingleSessionContext, getSessionFingerprint, getSunSessionAIView } from '../js/sun-ai-analysis.js';
import { buildDeviceSessionContext, getDeviceSessionAIView, getDeviceSessionFingerprint } from '../js/light-device-ai-analysis.js';
import { buildOnboardingContext, getDefaultsFingerprint, getOnboardingAIView } from '../js/sun-onboarding-ai.js';
import { maybeShowChangelog } from '../js/changelog-impl.js';
import { applyDisplayPrefs } from '../js/sync-apply.js';
import { refreshActiveProfileAfterPull } from '../js/sync-pull-active-refresh.js';
import { ITEM_ROW_QUERY, PROFILE_ID, makeEvolu } from './helpers/sync-runtime-fixture.js';
import type { DeltaItemRow } from '../js/sync-delta-row-codec.js';
import type { ImportedDataOperations } from '../types/export-import.js';
import type { SunSessionRecord } from '../js/sun-sessions-store.js';
import type { DeviceSessionRecord } from '../js/light-devices-store.js';
import '../js/touch-tooltip.js';

const originalImportedData = state.importedData;
const originalProfile = state.currentProfile;
const originalAppVersion = (window as unknown as { APP_VERSION?: unknown }).APP_VERSION;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  document.body.innerHTML = '';
  state.currentProfile = PROFILE_ID;
  localStorage.setItem('labcharts-active-profile', PROFILE_ID);
  state.importedData = createDefaultProfileData();
  configureSyncDelta({ getEvolu: () => null, getItemRowQuery: () => null });
});

afterEach(() => {
  state.importedData = originalImportedData;
  state.currentProfile = originalProfile;
  (window as unknown as { APP_VERSION?: unknown }).APP_VERSION = originalAppVersion;
  configureSyncDelta({ getEvolu: () => null, getItemRowQuery: () => null });
  vi.restoreAllMocks();
});

describe('Pass 5.1: Phase 2 delta sync surfaces (biologyScoreContextSettings & customMarkerLifecycle)', () => {
  it('registers biologyScoreContextSettings in DELTA_SCALARS and customMarkerLifecycle in DELTA_MAPS + DELTA_MAP_CONFIG', () => {
    expect(DELTA_SCALARS).toContain('biologyScoreContextSettings');
    expect(DELTA_MAPS).toContain('customMarkerLifecycle');
    const keyIdFn = DELTA_MAP_CONFIG.customMarkerLifecycle?.keyIdFn;
    expect(typeof keyIdFn).toBe('function');
    const encoded = keyIdFn!('custom:iron_panel_1');
    expect(encoded).toMatch(/^cml_[0-9a-f]+$/);
    expect(keyIdFn!('')).toBeNull();
  });

  it('plans customMarkerLifecycle monotonically without emitting transport tombstones on absent local history', async () => {
    const id = 'custom:legacy_1';
    const itemId = DELTA_MAP_CONFIG.customMarkerLifecycle!.keyIdFn(id)!;
    const remoteEntry = { markerKey: 'custom.ferritinAlt', deletedAt: 2000, restoredAt: 0 };
    const fake = makeEvolu({
      itemRows: [{
        id: 'row-cml-1',
        profileId: PROFILE_ID,
        arrayName: 'customMarkerLifecycle',
        itemId,
        payload: JSON.stringify({ k: id, v: remoteEntry }),
        syncedAt: '2026-12-01T00:00:00.000Z',
        isDeleted: 0,
      }],
    });
    configureSyncDelta({ getEvolu: () => fake.evolu, getItemRowQuery: () => ITEM_ROW_QUERY });

    // Omitted local history must retain remote row and never tombstone it.
    const absentPlan = await _planKeyedMapDelta(PROFILE_ID, 'customMarkerLifecycle', undefined);
    expect(absentPlan.ops.some(op => op.kind === 'tombstone')).toBe(false);
    expect(absentPlan.next).toHaveProperty(itemId);

    // Local older clock merges monotonically with newer remote clock.
    const mergedPlan = await _planKeyedMapDelta(PROFILE_ID, 'customMarkerLifecycle', {
      [id]: { markerKey: 'custom.ferritinAlt', deletedAt: 1000, restoredAt: 500 },
    });
    expect(mergedPlan.ops).toHaveLength(1);
    const wire = JSON.parse(mergedPlan.ops[0]!.args.payload!) as { k: string; v: { markerKey: string; deletedAt: number; restoredAt: number } };
    expect(wire.k).toBe(id);
    expect(wire.v).toEqual({ markerKey: 'custom.ferritinAlt', deletedAt: 2000, restoredAt: 500 });
  });

  it('merges customMarkerLifecycle across transport tombstones and reconciles retired markers', async () => {
    const id = 'custom:retired_1';
    const markerKey = 'custom.retiredMarker';
    const itemId = DELTA_MAP_CONFIG.customMarkerLifecycle!.keyIdFn(id)!;
    const imported: Record<string, unknown> = {
      customMarkers: { [markerKey]: { markerId: id, name: 'Retired' } },
      customMarkerLifecycle: { [id]: { markerKey, deletedAt: 100, restoredAt: 0 } },
      entries: [],
    };
    const tombstonedRow: DeltaItemRow = {
      id: 'row-cml-tomb',
      profileId: PROFILE_ID,
      arrayName: 'customMarkerLifecycle',
      itemId,
      payload: JSON.stringify({ k: id, v: { markerKey, deletedAt: 500, restoredAt: 0 } }),
      syncedAt: '2026-12-02T00:00:00.000Z',
      isDeleted: 1,
    };

    await mergeMapRowsIntoImported(imported, 'customMarkerLifecycle', [tombstonedRow]);
    expect(imported.customMarkerLifecycle).toEqual({
      [id]: { markerKey, deletedAt: 500, restoredAt: 0 },
    });
    expect((imported.customMarkers as Record<string, unknown>)[markerKey]).toBeUndefined();
  });

  it('plans biologyScoreContextSettings as a delta scalar and tracks readiness for both surfaces', async () => {
    const fake = makeEvolu();
    configureSyncDelta({ getEvolu: () => fake.evolu, getItemRowQuery: () => ITEM_ROW_QUERY });
    const importedData = {
      biologyScoreContextSettings: { includeLightContext: false, includeBodyContext: true },
      customMarkerLifecycle: { 'custom:m1': { markerKey: 'custom.m1', deletedAt: 1000, restoredAt: 0 } },
    };

    const before = getDeltaCutoverReadiness(PROFILE_ID, importedData);
    expect(before.surfaces.biologyScoreContextSettings?.status).toBe('missing-rows');
    expect(before.surfaces.customMarkerLifecycle?.status).toBe('missing-rows');

    const { deltaPlans } = await planProfileDeltas(PROFILE_ID, importedData);
    const bioPlan = deltaPlans.find(p => p.arrayName === 'biologyScoreContextSettings');
    const cmlPlan = deltaPlans.find(p => p.arrayName === 'customMarkerLifecycle');
    expect(bioPlan?.plan.ops).toHaveLength(1);
    expect(JSON.parse(bioPlan!.plan.ops[0]!.args.payload!)).toEqual({
      v: { includeLightContext: false, includeBodyContext: true },
    });
    expect(cmlPlan?.plan.ops).toHaveLength(1);
  });
});

describe('Pass 5.2-5.4: Restore metadata, settings allowlists, and profile sync fields', () => {
  it('excludes manualBodyReadings from mergeRestoredDisplayMetadata so tombstone merger owns it', () => {
    const current: ImportedDataOperations = {
      manualBodyReadings: { 'weight:2026-12-01': { value: 75, updatedAt: 200 } },
      markerLabels: { 'biochemistry.glucose': 'Local label' },
    };
    const incoming: ImportedDataOperations = {
      manualBodyReadings: { 'weight:2026-12-02': { value: 76, updatedAt: 100 } },
      markerLabels: { 'lipids.apoB': 'Restored label' },
    };

    mergeRestoredDisplayMetadata(current, incoming);
    expect(current.manualBodyReadings).toEqual({ 'weight:2026-12-01': { value: 75, updatedAt: 200 } });
    expect(current.markerLabels).toEqual({
      'biochemistry.glucose': 'Local label',
      'lipids.apoB': 'Restored label',
    });
  });

  it('includes websearch, AI paused, accent override, and showAltUnits in backup and sync allowlists', () => {
    expect(GLOBAL_SETTINGS_KEYS).toContain('labcharts-chat-websearch');
    expect(GLOBAL_SETTINGS_KEYS).toContain('labcharts-ai-paused');
    expect(GLOBAL_SETTINGS_KEYS).toContain('labcharts-accent-override');
    expect(AI_SETTINGS_KEYS).toContain('labcharts-chat-websearch');
    expect(DISPLAY_PREF_SUFFIXES).toContain('showAltUnits');

    const plan = prepareBackupRestore({
      profileList: JSON.stringify([{ id: PROFILE_ID, name: 'Test' }]),
      profiles: [{ profileId: PROFILE_ID, keys: {} }],
      settings: {
        'labcharts-chat-websearch': 'true',
        'labcharts-ai-paused': '1',
        'labcharts-accent-override': '#22c55e',
      },
    }, () => false);
    expect(plan.values['labcharts-chat-websearch']).toBe('true');
    expect(plan.values['labcharts-ai-paused']).toBe('1');
    expect(plan.values['labcharts-accent-override']).toBe('#22c55e');

    localStorage.setItem(`labcharts-${PROFILE_ID}-showAltUnits`, 'true');
    expect(collectDisplayPrefs(PROFILE_ID)).toMatchObject({ showAltUnits: 'true' });
  });

  it('includes height and heightUnit in SYNC_PROFILE_FIELDS while keeping notes and status local-only', () => {
    for (const field of ['height', 'heightUnit']) {
      expect(SYNC_PROFILE_FIELDS).toContain(field);
    }
    expect(SYNC_PROFILE_FIELDS).not.toContain('notes');
    expect(SYNC_PROFILE_FIELDS).not.toContain('status');
    const selected = selectSyncedProfile({
      id: PROFILE_ID,
      name: 'Alice',
      height: 172,
      heightUnit: 'cm',
      notes: 'Baseline notes',
      status: 'active',
      localOnlySecret: 'dropped',
    });
    expect(selected).toEqual({
      id: PROFILE_ID,
      name: 'Alice',
      height: 172,
      heightUnit: 'cm',
    });
    expect(selected).not.toHaveProperty('notes');
    expect(selected).not.toHaveProperty('status');
    expect(selected).not.toHaveProperty('localOnlySecret');
  });
});

describe('Pass 5.5: Light & Sun AI Context Hub disclosure and canonical SleepContext mapping', () => {
  function seedLightData() {
    const now = Date.now();
    const room = { id: 'room-1', name: 'Office', primarySource: 'led-cool' as const, hoursOccupiedPerDay: 6, eveningHoursAfterSunset: 1 };
    const screen = { id: 'scr-1', device: 'laptop' as const, roomId: 'room-1', hoursPerDay: 5, eveningUseAfterSunset: 2, blueBlockerEnabled: false };
    const measurement = { id: 'meas-1', tool: 'lux', value: 180, roomId: 'room-1', capturedAt: now - 1000 };
    const audit = { id: 'aud-1', date: '2026-12-01', label: 'Winter', createdAt: now - 1000, rooms: [room], screens: [screen], measurements: [measurement], aiAnalysis: { status: 'ok' as const, dot: 'yellow', tip: 'Warm evening', detail: 'Details' } };
    const sunSession: SunSessionRecord = {
      id: 'sun-1',
      startedAt: now - 1800000,
      endedAt: now - 600000,
      durationMin: 20,
      doses: { vitamin_d: 100 },
      safety: { fitzpatrick: 'III', medFraction: 0.2 },
    } as SunSessionRecord;
    const deviceSession: DeviceSessionRecord = {
      id: 'dev-1',
      deviceId: 'panel-1',
      startedAt: now - 1200000,
      endedAt: now - 600000,
      durationMin: 10,
      distanceCm: 20,
      bodyArea: 'torso',
      eyesProtected: true,
      doses: { pbm_red: 12 },
      safety: { hasUV: false },
    } as unknown as DeviceSessionRecord;

    state.importedData.lightEnvironment = { rooms: [room], screens: [screen] };
    state.importedData.lightMeasurements = [measurement];
    state.importedData.lightAudits = [audit];
    state.importedData.sunSessions = [sunSession];
    state.importedData.deviceSessions = [deviceSession];
    state.importedData.sunDefaults = { fitzpatrick: 'III', completedAt: now } as never;
    state.importedData.healthGoals = [{ severity: 'major', text: 'Improve sleep latency' }];
    state.importedData.sleepRest = {
      duration: '7-8h',
      quality: 'fair',
      schedule: '23:00-07:00',
      issues: ['night waking', 'late screens'],
    };
    return { room, screen, measurement, audit, sunSession, deviceSession };
  }

  it('gates all 9 Light & Sun analyzers on isLightSunContextEnabled()', () => {
    const { room, screen, measurement, audit, sunSession, deviceSession } = seedLightData();
    setLightSunContextEnabled(false);

    expect(buildRoomContext(room)).toBe('');
    expect(buildBurdenContext()).toBe('');
    expect(buildChannelMixContext()).toBe('');
    expect(buildScreenContext(screen)).toBe('');
    expect(buildMeasurementContext(measurement)).toBe('');
    expect(buildAuditContext(audit)).toBe('');
    expect(buildSingleSessionContext(sunSession)).toBe('');
    expect(buildDeviceSessionContext(deviceSession)).toBe('');
    expect(buildOnboardingContext()).toBe('');

    expect(getRoomFingerprint(room)).toBe('');
    expect(getBurdenFingerprint()).toBe('');
    expect(getChannelMixFingerprint()).toBe('');
    expect(getScreenFingerprint(screen)).toBe('');
    expect(getMeasurementFingerprint(measurement)).toBe('');
    expect(getAuditFingerprint(audit)).toBe('');
    expect(getSessionFingerprint(sunSession)).toBe('');
    expect(getDeviceSessionFingerprint(deviceSession)).toBe('');
    expect(getDefaultsFingerprint()).toBe('');

    expect(getRoomAIView(room)).toBeNull();
    expect(getScreenAIView(screen)).toBeNull();
    expect(getMeasurementAIView(measurement)).toBeNull();
    expect(getAuditAIView(audit)).toBeNull();
    expect(getAuditDotView(audit)).toBeNull();
    expect(getSunSessionAIView(sunSession, 'inline')).toBeNull();
    expect(getDeviceSessionAIView(deviceSession, 'inline')).toBeNull();
    expect(getOnboardingAIView()).toBeNull();
    expect(getBurdenInterpretationView({ interp: 'Heuristic summary' }).variant).toBe('heuristic');
    expect(renderChannelMixVerdict('<p>Static fallback</p>')).toBe('<p>Static fallback</p>');
  });

  it('emits canonical SleepContext fields, gates on Insight Cards, invalidates fingerprints, and suppresses empty User context', () => {
    const { room, screen, measurement, audit, sunSession, deviceSession } = seedLightData();
    setLightSunContextEnabled(true);
    setInsightContextCardsEnabled(true);

    const fpOn = [
      getRoomFingerprint(room),
      getBurdenFingerprint(),
      getChannelMixFingerprint(),
      getScreenFingerprint(screen),
      getMeasurementFingerprint(measurement),
      getAuditFingerprint(audit),
      getSessionFingerprint(sunSession),
      getDeviceSessionFingerprint(deviceSession),
      getDefaultsFingerprint(),
    ];

    for (const ctx of [
      buildRoomContext(room),
      buildBurdenContext(),
      buildScreenContext(screen),
      buildMeasurementContext(measurement),
      buildAuditContext(audit),
      buildOnboardingContext(),
    ]) {
      expect(ctx).toContain('### User context');
      expect(ctx).toContain('Improve sleep latency');
      expect(ctx).toContain('Sleep duration: 7-8h');
      expect(ctx).toContain('Sleep quality: fair');
      expect(ctx).toContain('Sleep schedule: 23:00-07:00');
      expect(ctx).toContain('Sleep issues: night waking, late screens');
    }
    expect(buildChannelMixContext()).toContain('Improve sleep latency');

    setInsightContextCardsEnabled(false);
    const fpOff = [
      getRoomFingerprint(room),
      getBurdenFingerprint(),
      getChannelMixFingerprint(),
      getScreenFingerprint(screen),
      getMeasurementFingerprint(measurement),
      getAuditFingerprint(audit),
      getSessionFingerprint(sunSession),
      getDeviceSessionFingerprint(deviceSession),
      getDefaultsFingerprint(),
    ];
    for (let i = 0; i < fpOn.length; i++) {
      expect(fpOff[i]).not.toBe(fpOn[i]);
    }
    for (const ctx of [
      buildRoomContext(room),
      buildBurdenContext(),
      buildChannelMixContext(),
      buildScreenContext(screen),
      buildMeasurementContext(measurement),
      buildAuditContext(audit),
      buildOnboardingContext(),
    ]) {
      expect(ctx).not.toContain('Improve sleep latency');
      expect(ctx).not.toContain('Sleep duration');
      expect(ctx).not.toContain('### User context');
    }

    // Empty sleepRest + no goals must not emit an empty "### User context" heading.
    setInsightContextCardsEnabled(true);
    state.importedData.healthGoals = [];
    state.importedData.sleepRest = {};
    for (const ctx of [
      buildRoomContext(room),
      buildBurdenContext(),
      buildScreenContext(screen),
      buildMeasurementContext(measurement),
      buildAuditContext(audit),
      buildOnboardingContext(),
    ]) {
      expect(ctx).not.toContain('### User context');
    }
  });
});

describe('Pass 5.7, 5.9, 5.10: Touch tooltip aria-describedby, grouped draft Remove labels, and changelog downgrade guard', () => {
  it('preserves pre-existing aria-describedby tokens, cleans up on target switch, and avoids child-hover flicker', () => {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { cb(0); return 1; });
    const btnA = document.createElement('button');
    btnA.setAttribute('data-app-tooltip', 'First tip');
    btnA.setAttribute('aria-describedby', 'hint-a');
    const childSpan = document.createElement('span');
    childSpan.textContent = 'Inner';
    btnA.appendChild(childSpan);

    const btnB = document.createElement('button');
    btnB.setAttribute('data-app-tooltip', 'Second tip');
    btnB.setAttribute('aria-describedby', 'hint-b');
    document.body.append(btnA, btnB);

    btnA.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    const tip = document.getElementById('app-tooltip');
    expect(tip?.classList.contains('is-visible')).toBe(true);
    expect(btnA.getAttribute('aria-describedby')).toBe('hint-a app-tooltip');

    // Moving across a child element inside the active button must not flicker (early return keeps is-visible).
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 2);
    childSpan.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(tip?.classList.contains('is-visible')).toBe(true);

    // Switching directly to btnB strips app-tooltip from btnA while preserving hint-a.
    btnB.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(btnA.getAttribute('aria-describedby')).toBe('hint-a');
    expect(btnB.getAttribute('aria-describedby')).toBe('hint-b app-tooltip');

    // Escape hides tooltip and strips app-tooltip while preserving hint-b.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(btnB.getAttribute('aria-describedby')).toBe('hint-b');
  });

  it('gives grouped Remove buttons in ChatAgentDraftCards.svelte a distinct accessible label', () => {
    const src = readFileSync('js/components/ChatAgentDraftCards.svelte', 'utf8');
    expect(src).toContain('aria-label="Remove {row.value} from {group.label}"');
  });

  it('blocks maybeShowChangelog in changelog-impl.ts on version downgrades while allowing real upgrades', () => {
    const overlay = document.createElement('div');
    overlay.id = 'changelog-modal-overlay';
    const modal = document.createElement('div');
    modal.id = 'changelog-modal';
    document.body.append(overlay, modal);

    // Downgrade (seen > appVersion) must not open even across minor/major bump or forceShow versions.
    (window as unknown as { APP_VERSION?: string }).APP_VERSION = '1.27.0';
    localStorage.setItem('labcharts-changelog-seen', '1.28.0');
    maybeShowChangelog();
    expect(modal.innerHTML).toBe('');

    // Force-show entry ahead of current appVersion must not trigger.
    (window as unknown as { APP_VERSION?: string }).APP_VERSION = '1.13.0';
    localStorage.setItem('labcharts-changelog-seen', '1.13.0');
    maybeShowChangelog();
    expect(modal.innerHTML).toBe('');

    // Real minor upgrade (appVersion > seen) opens changelog.
    (window as unknown as { APP_VERSION?: string }).APP_VERSION = '1.28.0';
    localStorage.setItem('labcharts-changelog-seen', '1.27.0');
    maybeShowChangelog();
    expect(modal.innerHTML.length).toBeGreaterThan(0);
  });

  it('syncs showAltUnits into active state.showAltUnits immediately on pull refresh', () => {
    state.currentProfile = PROFILE_ID;
    state.showAltUnits = false;
    const changed = applyDisplayPrefs(PROFILE_ID, { showAltUnits: 'on' });
    expect(changed).toBe(true);
    refreshActiveProfileAfterPull({
      profileId: PROFILE_ID,
      merged: state.importedData,
      displayPrefsChanged: changed,
      dataAlreadyApplied: true,
      localDataChanged: false,
    });
    expect(state.showAltUnits).toBe(true);
    expect(applyDisplayPrefs(PROFILE_ID, { showAltUnits: 'on' })).toBe(false);
  });
});
