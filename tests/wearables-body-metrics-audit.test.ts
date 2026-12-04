// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { state } from '../js/state.js';
import { createDefaultProfileData } from '../js/profile.js';
import { refreshWearableConnection } from '../js/wearable-oauth-tokens.js';
import { DEFAULT_METRIC_ORDER, isoDay } from '../js/wearable-adapters.js';
import { computeWearableSummary } from '../js/wearables-summary-model.js';
import { parseAppleHealthXml } from '../js/wearables-apple-health-parser.js';
import {
  formatMobileWearableValue,
  getMobileWearableTiles,
} from '../js/mobile-dashboard.js';
import { createDashboardWidgetRenderers } from '../js/dashboard-widget-renderers.js';
import { buildLabContext } from '../js/lab-context-assembly.js';
import { buildWearableContext, buildWearableSeriesSection } from '../js/lab-context-wearables.js';
import { buildExtraReportSections } from '../js/export-report-sections.js';
import { summarizeWearables } from '../js/export-report-aggregates.js';
import { fetchWhoopDailyRange } from '../js/wearables-whoop.js';
import { fetchFitbitDailyRange } from '../js/wearables-fitbit.js';
import { fetchOuraDailyRange } from '../js/wearables-oura.js';
import {
  formatValue,
  hasPairedBloodPressure,
  wearableDisplayUnit,
  wearableDisplayValue,
} from '../js/wearables-formatters.js';
import { renderWearableStrip } from '../js/wearables.js';
import {
  chooseWearableSource,
  moveWearableCard,
} from '../js/wearables-strip-actions.js';
import {
  deleteManualMetric,
  logManualBP,
  logManualMetric,
} from '../js/wearables-manual.js';
import { deleteWearablesDB, getDaily, upsertDaily } from '../js/wearables-store.js';
import {
  MANUAL_HISTORY_END,
  MANUAL_HISTORY_START,
  mergePortableManualReadings,
} from '../js/manual-reading-fields.js';
import { openWearableDetail, _uninstallWearableModalFocusTrap } from '../js/wearables-detail-modal.js';
import { deleteManualEntryFromDetail } from '../js/wearables-manual-detail.js';
import { configureWearableDetailRuntimeDeps } from '../js/wearables-detail-runtime.js';
import { closeModalOverlay } from '../js/modal-lifecycle.js';

const savedState = {
  currentProfile: state.currentProfile,
  importedData: state.importedData,
  unitSystem: state.unitSystem,
  profileSex: state.profileSex,
  profileDob: state.profileDob,
};

const TEST_PROFILE = 'audit-wearables-profile';

function resetTestState() {
  _uninstallWearableModalFocusTrap();
  closeModalOverlay(document.getElementById('modal-overlay'));
  localStorage.clear();
  document.body.innerHTML = '';
  state.currentProfile = TEST_PROFILE;
  localStorage.setItem('labcharts-active-profile', TEST_PROFILE);
  localStorage.setItem('wearables-mock-off', '1');
  state.unitSystem = 'EU';
  state.profileSex = 'male';
  state.profileDob = '1990-01-01';
  state.importedData = createDefaultProfileData();
}

beforeEach(() => {
  vi.restoreAllMocks();
  resetTestState();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await deleteWearablesDB(TEST_PROFILE).catch(() => {});
  state.currentProfile = savedState.currentProfile;
  state.importedData = savedState.importedData;
  state.unitSystem = savedState.unitSystem;
  state.profileSex = savedState.profileSex;
  state.profileDob = savedState.profileDob;
  localStorage.clear();
  document.body.innerHTML = '';
});

describe('P0: OAuth 401 forced refresh & needsReauth recovery', () => {
  it('forces a token refresh when latest still holds the rejected access token with future expiresAt', async () => {
    const future = Date.now() + 3600_000;
    const stored = { accessToken: 'tok-rejected', refreshToken: 'ref-1', expiresAt: future };
    const refreshTokens = vi.fn().mockResolvedValue({
      accessToken: 'tok-fresh',
      refreshToken: 'ref-2',
      expiresAt: future + 3600_000,
      scope: 'daily',
      tokenType: 'Bearer',
    });
    const writes: unknown[] = [];
    const updated = await refreshWearableConnection(
      { ...stored, expiresAt: 0 },
      'client-1',
      (conn) => { writes.push(conn); },
      () => stored,
      { lockKey: 'test-force-refresh', refreshTokens },
      { forceRefresh: true, rejectedAccessToken: 'tok-rejected' },
    );
    expect(refreshTokens).toHaveBeenCalledOnce();
    expect(updated.accessToken).toBe('tok-fresh');
    expect(updated.refreshToken).toBe('ref-2');
    expect(writes).toHaveLength(1);
  });

  it('skips duplicate refresh inside lock when another caller already rotated to a different fresh token', async () => {
    const future = Date.now() + 3600_000;
    const rotated = { accessToken: 'tok-rotated', refreshToken: 'ref-2', expiresAt: future };
    const refreshTokens = vi.fn();
    const updated = await refreshWearableConnection(
      { accessToken: 'tok-rejected', refreshToken: 'ref-1', expiresAt: 0 },
      'client-1',
      vi.fn(),
      () => rotated,
      { lockKey: 'test-skip-rotated', refreshTokens },
      { forceRefresh: true, rejectedAccessToken: 'tok-rejected' },
    );
    expect(refreshTokens).not.toHaveBeenCalled();
    expect(updated.accessToken).toBe('tok-rotated');
  });

  it('throws needs-reauth on forced refresh when allowWithoutRefresh connection has no refreshToken', async () => {
    const conn = { accessToken: 'polar-revoked', refreshToken: null, expiresAt: Date.now() + 3600_000 };
    await expect(
      refreshWearableConnection(
        { ...conn, expiresAt: 0 },
        'client-1',
        vi.fn(),
        () => conn,
        { lockKey: 'test-polar-force', refreshTokens: vi.fn(), allowWithoutRefresh: true },
        { forceRefresh: true, rejectedAccessToken: 'polar-revoked' },
      ),
    ).rejects.toMatchObject({ code: 'needs-reauth' });
  });

  it('wraps the 401 retry in the same needs-reauth handler in wearables-connect.ts', () => {
    const src = readFileSync(path.join(process.cwd(), 'js/wearables-connect.ts'), 'utf8');
    expect(src).toContain('forceRefresh: true, rejectedAccessToken: conn.accessToken');
    expect(src).toMatch(/const refreshed = await refresh\(\{\s*\.\.\.conn,\s*expiresAt: 0\s*\},\s*\{\s*forceRefresh: true,\s*rejectedAccessToken: conn\.accessToken\s*\}\)/);
  });
});

describe('P1: Canonical L2 metrics, Apple Health SpO2, BP pairing, vaulted sync, and manual flows', () => {
  it('includes hrv_sdnn, strain, spo2_avg, body_temp_delta, and glucose_avg in DEFAULT_METRIC_ORDER and L2 summary', () => {
    for (const id of ['hrv_sdnn', 'strain', 'spo2_avg', 'body_temp_delta', 'glucose_avg']) {
      expect(DEFAULT_METRIC_ORDER).toContain(id);
    }
    const summary = computeWearableSummary(
      {
        apple_health: [
          { source: 'apple_health', date: '2026-04-20', hrv_sdnn: 55, spo2_avg: 98 },
        ],
        whoop: [
          { source: 'whoop', date: '2026-04-20', strain: 14.5 },
        ],
        oura: [
          { source: 'oura', date: '2026-04-20', body_temp_delta: 0.25 },
        ],
        ultrahuman: [
          { source: 'ultrahuman', date: '2026-04-20', glucose_avg: 92 },
        ],
      },
      {},
      {},
      '2026-04-21',
    );
    expect(summary.metrics.hrv_sdnn?.latest).toBe(55);
    expect(summary.metrics.strain?.latest).toBe(14.5);
    expect(summary.metrics.spo2_avg?.latest).toBe(98);
    expect(summary.metrics.body_temp_delta?.latest).toBe(0.25);
    expect(summary.metrics.glucose_avg?.latest).toBe(92);
  });

  it('wires hrv_sdnn to hrv_day daytime companion in detail modal', async () => {
    document.body.innerHTML = '<div id="modal-overlay" class="modal-overlay"><div id="detail-modal" class="modal"></div></div>';
    await upsertDaily(TEST_PROFILE, { source: 'apple_health', date: '2026-04-20', hrv_sdnn: 58, hrv_day: 44 });
    state.importedData.wearableSummary = {
      summaryUpdatedAt: new Date().toISOString(),
      sources: { apple_health: { connectedSince: '2026-04-01', lastSyncAt: Date.now(), coverageDays: 10 } },
      metrics: {
        hrv_sdnn: {
          primarySource: 'apple_health', latest: 58, latestDate: '2026-04-20',
          baseline: 55, baselineP25: 50, baselineP75: 60,
          rolling: { d7: 58, d30: 56, d90: 55 }, trend30d: 'flat', weekly: [55, 58],
        },
        hrv_day: {
          primarySource: 'apple_health', latest: 44, latestDate: '2026-04-20',
          baseline: 42, baselineP25: 38, baselineP75: 46,
          rolling: { d7: 44, d30: 43, d90: 42 }, trend30d: 'flat', weekly: [42, 44],
        },
      },
    };
    await openWearableDetail('hrv_sdnn');
    expect(document.getElementById('detail-modal')?.textContent).toContain('Daytime HRV (latest)');
    expect(document.getElementById('detail-modal')?.textContent).toContain('44 ms');
  });

  it('normalizes Apple Health SpO2 fractions even when unit="%"', () => {
    const xml = `<HealthData>
      <Record type="HKQuantityTypeIdentifierOxygenSaturation" startDate="2026-04-20 08:00:00 +0200" value="0.98" unit="%"/>
      <Record type="HKQuantityTypeIdentifierOxygenSaturation" startDate="2026-04-21 08:00:00 +0200" value="96" unit="%"/>
      <Record type="HKQuantityTypeIdentifierOxygenSaturation" startDate="2026-04-22 08:00:00 +0200" value="1" unit="%"/>
    </HealthData>`;
    const rows = parseAppleHealthXml(xml);
    expect(rows.find(r => r.date === '2026-04-20')?.spo2_avg).toBe(98);
    expect(rows.find(r => r.date === '2026-04-21')?.spo2_avg).toBe(96);
    expect(rows.find(r => r.date === '2026-04-22')?.spo2_avg).toBe(100);
  });

  it('prevents mobile dashboard and Biometrics Overview from pairing BP across mismatched dates or sources', () => {
    const mismatched = {
      sources: { withings: { coverageDays: 5 }, manual: { coverageDays: 5 } },
      metrics: {
        bp_systolic: { primarySource: 'withings', latest: 128, latestDate: '2026-04-20', latestBpPaired: true },
        bp_diastolic: { primarySource: 'manual', latest: 76, latestDate: '2026-04-19', latestBpPaired: true },
      },
    };
    expect(formatMobileWearableValue('bp_systolic', mismatched.metrics.bp_systolic, mismatched)).toBe('128');

    state.importedData.wearableSummary = mismatched as unknown as typeof state.importedData.wearableSummary;
    const mobileTiles = getMobileWearableTiles();
    expect(mobileTiles.map(t => t.id)).toContain('bp_systolic');
    expect(mobileTiles.map(t => t.id)).toContain('bp_diastolic');

    const renderers = createDashboardWidgetRenderers({
      markerHasData: () => false,
      getMobileDashboardMarkers: () => [],
      getMobileDashboardInsights: () => [],
      getMobileWearableTiles,
      formatMobileWearableValue,
      formatMobileWearableDelta: () => '',
      rerenderDashboardFromWidgetChange: () => {},
      renderLightConditionsWidgetBody: () => '',
      renderLightSessionLogActions: () => '',
      renderDashboardLightChannelsWidget: () => '',
    });
    const unpairedTile = renderers.getDashboardBiometricTile('bp_systolic');
    expect(unpairedTile?.label).toBe('BP');
    expect(unpairedTile?.value).toBe('128');

    const paired = {
      sources: { withings: { coverageDays: 5 } },
      metrics: {
        bp_systolic: { primarySource: 'withings', latest: 122, latestDate: '2026-04-20', latestBpPaired: true },
        bp_diastolic: { primarySource: 'withings', latest: 78, latestDate: '2026-04-20', latestBpPaired: true },
      },
    };
    state.importedData.wearableSummary = paired as unknown as typeof state.importedData.wearableSummary;
    const pairedTile = renderers.getDashboardBiometricTile('bp_systolic');
    expect(pairedTile?.label).toBe('Blood pressure');
    expect(pairedTile?.value).toBe('122/78');
  });

  it('updates bp_diastolic override in lockstep when switching primary source on paired BP card and guards profile switches', async () => {
    state.importedData.wearableConnections = {
      withings: { source: 'withings', connectedAt: '2026-04-01', accessToken: 'test-tok' },
      manual: { source: 'manual', connectedAt: '2026-04-01' },
    };
    state.importedData.wearableSummary = {
      summaryUpdatedAt: new Date().toISOString(),
      sources: {
        withings: { connectedSince: '2026-04-01', lastSyncAt: Date.now(), coverageDays: 5 },
        manual: { connectedSince: '2026-04-01', lastSyncAt: Date.now(), coverageDays: 5 },
      },
      metrics: {
        bp_systolic: {
          primarySource: 'withings', latest: 122, latestDate: '2026-04-20', latestBpPaired: true,
          baseline: 120, baselineP25: 118, baselineP75: 124, rolling: { d7: 122, d30: 120, d90: 120 }, trend30d: 'flat', weekly: [120, 122],
        },
        bp_diastolic: {
          primarySource: 'withings', latest: 78, latestDate: '2026-04-20', latestBpPaired: true,
          baseline: 76, baselineP25: 74, baselineP75: 78, rolling: { d7: 78, d30: 76, d90: 76 }, trend30d: 'flat', weekly: [76, 78],
        },
      },
    };
    const anchor = document.createElement('button');
    anchor.getBoundingClientRect = () => ({ top: 10, bottom: 30, left: 100, right: 140, width: 40, height: 20, x: 100, y: 10, toJSON() { return {}; } });
    document.body.appendChild(anchor);

    await chooseWearableSource('bp_systolic', { target: anchor });
    const manualBtn = document.querySelector<HTMLElement>('.wearable-source-picker [data-source="manual"]');
    expect(manualBtn).not.toBeNull();
    manualBtn!.click();
    await vi.waitFor(() => expect(state.importedData.wearablePrimaryOverride?.bp_systolic).toBe('manual'));
    expect(state.importedData.wearablePrimaryOverride?.bp_diastolic).toBe('manual');

    // Now test profile switch before click aborts without mutating the new profile's importedData.
    await chooseWearableSource('bp_systolic', { target: anchor });
    const withingsBtn = document.querySelector<HTMLElement>('.wearable-source-picker [data-source="withings"]');
    expect(withingsBtn).not.toBeNull();
    const otherProfileData = createDefaultProfileData();
    state.currentProfile = 'other-profile';
    localStorage.setItem('labcharts-active-profile', 'other-profile');
    state.importedData = otherProfileData;
    withingsBtn!.click();
    await new Promise((r) => setTimeout(r, 10));
    expect(otherProfileData.wearablePrimaryOverride).toBeUndefined();
  });

  it('reads both systolic/diastolic and legacy sys/dia in AI context and clinical reports', () => {
    state.importedData.biometrics = {
      weight: [],
      pulse: [],
      bp: [
        { date: '2026-04-10', sys: 118, dia: 74 } as unknown as NonNullable<NonNullable<typeof state.importedData.biometrics>['bp']>[number],
        { date: '2026-04-20', systolic: 124, diastolic: 80 },
      ],
    };
    const ctx = buildLabContext({ ignoreContextToggles: true });
    expect(ctx).toContain('Blood Pressure (latest recorded 2026-04-20): 124/80 mmHg');

    const [section] = buildExtraReportSections(
      { biometrics: state.importedData.biometrics },
      ['wearables'],
      { startDate: '2026-04-01', endDate: '2026-04-30', unitSystem: 'EU' },
    );
    const values = section!.rows.map(r => `${r[0]}:${r[1]}:${r[2]}`);
    expect(values).toContain('2026-04-10:BP syst:118');
    expect(values).toContain('2026-04-10:BP dia:74');
    expect(values).toContain('2026-04-20:BP syst:124');
    expect(values).toContain('2026-04-20:BP dia:80');
  });

  it('surfaces Biometrics Overview sync status for vaulted OAuth wearables (hasStoredCredentials without accessToken)', () => {
    const staleTs = Date.now() - 14 * 3600_000;
    state.importedData.wearableConnections = {
      oura: { source: 'oura', connectedAt: '2026-04-01', hasStoredCredentials: true, lastSyncAt: staleTs, needsReauth: false },
      manual: { source: 'manual', connectedAt: '2026-04-01', lastSyncAt: Date.now() },
      apple_health: { source: 'apple_health', connectedAt: '2026-04-01', lastSyncAt: Date.now() },
    };
    const renderers = createDashboardWidgetRenderers({
      markerHasData: () => false,
      getMobileDashboardMarkers: () => [],
      getMobileDashboardInsights: () => [],
      getMobileWearableTiles: () => [],
      formatMobileWearableValue,
      formatMobileWearableDelta: () => '',
      rerenderDashboardFromWidgetChange: () => {},
      renderLightConditionsWidgetBody: () => '',
      renderLightSessionLogActions: () => '',
      renderDashboardLightChannelsWidget: () => '',
    });
    const view = renderers.projectDashboardWearableTilesWidget();
    expect(view.sync).not.toBeNull();
    expect(view.sync?.stale).toBe(true);
    expect(view.sync?.label).toContain('Updated');
  });

  it('scans full manual history and warns about waist/hip/SAD in Settings manual delete-all flow', () => {
    const src = readFileSync(path.join(process.cwd(), 'js/wearables-settings-panel.ts'), 'utf8');
    expect(src).toContain('MANUAL_HISTORY_START, MANUAL_HISTORY_END');
    expect(src).toContain('waist, hip, and abdominal depth');
    expect(MANUAL_HISTORY_START).toBe('1970-01-01');
    expect(MANUAL_HISTORY_END).toBe('9999-12-31');
  });
});

describe('P2: Vendor fetchers, Apple Health parsing, AI context, reports, trend/sparkline, reorder, and partial delete', () => {
  it('WHOOP uses timezone_offset for local bucketing and skips naps', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}')) as { url: string };
      if (body.url.includes('/cycle')) {
        return new Response(JSON.stringify({
          records: [
            { id: 101, start: '2026-04-24T03:00:00.000Z', timezone_offset: '-05:00', score: { strain: 15.2, average_heart_rate: 74 } },
          ],
          next_token: null,
        }), { status: 200 });
      }
      if (body.url.includes('/recovery')) {
        return new Response(JSON.stringify({
          records: [
            { cycle_id: 101, sleep_id: 's1', created_at: '2026-04-24T12:00:00Z', score: { hrv_rmssd_milli: 62, resting_heart_rate: 51, recovery_score: 84 } },
          ],
          next_token: null,
        }), { status: 200 });
      }
      if (body.url.includes('/activity/sleep')) {
        return new Response(JSON.stringify({
          records: [
            { id: 's1', start: '2026-04-24T03:00:00.000Z', end: '2026-04-24T10:30:00.000Z', timezone_offset: '-05:00', nap: false, score: { sleep_performance_percentage: 89 } },
            { id: 's2-nap', start: '2026-04-23T19:00:00.000Z', end: '2026-04-23T20:00:00.000Z', timezone_offset: '-05:00', nap: true, score: { sleep_performance_percentage: 35 } },
          ],
          next_token: null,
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ records: [] }), { status: 200 });
    });

    const rows = await fetchWhoopDailyRange('tok', '2026-04-23', '2026-04-23');
    expect(fetchSpy).toHaveBeenCalled();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      date: '2026-04-23',
      strain: 15.2,
      hrv_rmssd: 62,
      sleep_score: 89,
    });
  });

  it('Fitbit never lets a longer non-main nap overwrite isMainSleep: true', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}')) as { url: string };
      if (body.url.includes('/sleep/date/')) {
        return new Response(JSON.stringify({
          sleep: [
            { dateOfSleep: '2026-04-23', isMainSleep: true, duration: 20_000_000, efficiency: 91 },
            { dateOfSleep: '2026-04-23', isMainSleep: false, duration: 30_000_000, efficiency: 60 },
          ],
        }), { status: 200 });
      }
      if (body.url.includes('/spo2/date/')) return new Response(JSON.stringify([]), { status: 200 });
      return new Response(JSON.stringify({}), { status: 200 });
    });

    const rows = await fetchFitbitDailyRange('tok', '2026-04-23', '2026-04-23');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.sleep_score).toBe(91);
  });

  it('Oura pads heartrate UTC query by ±1 day, buckets locally, and filters to [startDate, endDate]', async () => {
    const requestedUrls: string[] = [];
    const localMidday = new Date(2026, 3, 23, 12, 0, 0).toISOString();
    const prevLocalDay = new Date(2026, 3, 22, 12, 0, 0).toISOString();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}')) as { url: string };
      requestedUrls.push(body.url);
      if (body.url.includes('/heartrate?')) {
        return new Response(JSON.stringify({
          data: [
            { timestamp: localMidday, bpm: 78, source: 'awake' },
            { timestamp: prevLocalDay, bpm: 99, source: 'awake' },
          ],
          next_token: null,
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: [], next_token: null }), { status: 200 });
    });

    const rows = await fetchOuraDailyRange('tok', '2026-04-23', '2026-04-23');
    const hrUrl = requestedUrls.find(u => u.includes('/heartrate?')) || '';
    expect(hrUrl).toContain('start_datetime=2026-04-22T00%3A00%3A00Z');
    expect(hrUrl).toContain('end_datetime=2026-04-24T23%3A59%3A59Z');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.date).toBe('2026-04-23');
    expect(rows[0]!.hr_day).toBe(78);
  });

  it('Apple Health attributes 22:00-23:59 HRV to day+1 and pairs multi-reading cuff BP 1:1', () => {
    const xml = `<HealthData>
      <Record type="HKQuantityTypeIdentifierHeartRateVariabilitySDNN" startDate="2026-04-19 23:15:00 +0200" value="50" unit="ms"/>
      <Record type="HKQuantityTypeIdentifierHeartRateVariabilitySDNN" startDate="2026-04-20 02:30:00 +0200" value="70" unit="ms"/>
      <Record type="HKQuantityTypeIdentifierBloodPressureSystolic" sourceName="Cuff" startDate="2026-04-20 08:00:00 +0200" value="120" unit="mmHg"/>
      <Record type="HKQuantityTypeIdentifierBloodPressureDiastolic" sourceName="Cuff" startDate="2026-04-20 08:00:00 +0200" value="80" unit="mmHg"/>
      <Record type="HKQuantityTypeIdentifierBloodPressureSystolic" sourceName="Cuff" startDate="2026-04-20 20:00:00 +0200" value="124" unit="mmHg"/>
      <Record type="HKQuantityTypeIdentifierBloodPressureDiastolic" sourceName="Cuff" startDate="2026-04-20 20:00:00 +0200" value="82" unit="mmHg"/>
      <Record type="HKQuantityTypeIdentifierBloodPressureSystolic" sourceName="Cuff" startDate="2026-04-21 08:00:00 +0200" value="120" unit="mmHg"/>
      <Record type="HKQuantityTypeIdentifierBloodPressureDiastolic" sourceName="Cuff" startDate="2026-04-21 09:00:00 +0200" value="80" unit="mmHg"/>
    </HealthData>`;
    const rows = parseAppleHealthXml(xml);
    const apr20 = rows.find(r => r.date === '2026-04-20');
    const apr21 = rows.find(r => r.date === '2026-04-21');
    expect(rows.find(r => r.date === '2026-04-19')).toBeUndefined();
    expect(apr20?.hrv_sdnn).toBe(60);
    expect(apr20?.bpPaired).toBe(true);
    expect(apr20?.bp_systolic).toBe(122);
    expect(apr20?.bp_diastolic).toBe(81);
    expect(apr21?.bpPaired).toBeUndefined();
  });

  it('fixes height ft/in 5\' 12" rounding, merges wearable weight for BMI, and includes waist/hip/WHtR/SAD in AI context & reports', () => {
    localStorage.setItem('labcharts-profiles', JSON.stringify([
      { id: TEST_PROFILE, name: 'Test', height: 182, heightUnit: 'cm' },
    ]));
    state.unitSystem = 'US';
    state.importedData.wearableSummary = {
      summaryUpdatedAt: new Date().toISOString(),
      sources: { withings: { connectedSince: '2026-04-01', lastSyncAt: Date.now(), coverageDays: 10 } },
      metrics: {
        weight: {
          primarySource: 'withings', latest: 80, latestDate: '2026-04-20',
          baseline: 80, baselineP25: 79, baselineP75: 81, rolling: { d7: 80, d30: 80, d90: 80 }, trend30d: 'flat', weekly: [80],
        },
      },
    };
    state.importedData.manualBodyReadings = {
      'waist_standing_midpoint.2026-04-20': { value: 84, updatedAt: 1000 },
      'hip_standing_midpoint.2026-04-20': { value: 100, updatedAt: 1000 },
      'waist_seated_navel.2026-04-20': { value: 92, updatedAt: 900 },
      'sad_supine_iliac.2026-04-20': { value: 20, updatedAt: 1000 },
    };

    const ctx = buildLabContext({ ignoreContextToggles: true });
    expect(ctx).toContain(`Height (date not recorded): 6' 0"`);
    expect(ctx).not.toContain(`5' 12"`);
    expect(ctx).toContain('BMI (derived from 2026-04-20 weight): 24.2');
    expect(ctx).toContain('WHR 0.84');
    expect(ctx).toContain('WHtR 0.46');
    expect(ctx).toContain('Abdominal Depth / SAD');

    // Editing manualBodyReadings invalidates cached AI context via getLabContextFingerprint (without manual cache clear)
    state.importedData.manualBodyReadings['sad_supine_iliac.2026-04-20'] = { value: 25.4, updatedAt: 2000 };
    const ctxAfterEdit = buildLabContext({ ignoreContextToggles: true });
    expect(ctxAfterEdit).toContain('10.0 in');
    expect(ctxAfterEdit).not.toBe(ctx);

    const [section] = buildExtraReportSections(
      {
        wearableDaily: [
          { source: 'oura', date: '2026-04-20', rhr: 0, steps: 0, hrv_rmssd: 48 },
        ],
        manualBodyReadings: state.importedData.manualBodyReadings,
      },
      ['wearables'],
      { startDate: '2026-04-01', endDate: '2026-04-30', unitSystem: 'EU' },
    );
    // Zero sentinel rhr: 0 filtered out; zero-legitimate steps: 0 retained; displayName "Oura"/"Manual" used.
    // Distinct waist methods (standing midpoint vs seated navel) stay separate in both rows and summary.
    expect(section!.rows.some(r => r[1] === 'Resting HR')).toBe(false);
    expect(section!.rows.some(r => r[1] === 'Steps' && r[2] === '0')).toBe(true);
    expect(section!.rows.some(r => r[4] === 'Oura')).toBe(true);
    expect(section!.rows.some(r => r[1] === 'Waist (Standing, between lowest rib and hip bone)' && Number(r[2]) === 84 && r[4] === 'Manual')).toBe(true);
    expect(section!.rows.some(r => r[1] === 'Waist (Seated, at the navel)' && Number(r[2]) === 92 && r[4] === 'Manual')).toBe(true);
    expect(section!.rows.some(r => r[1] === 'Hips (Standing, between lowest rib and hip bone)' && r[4] === 'Manual')).toBe(true);
    expect(section!.rows.some(r => r[1] === 'Abdominal depth SAD' && r[4] === 'Manual')).toBe(true);
    const waistSummaryRows = (section!.summary?.rows || []).filter(r => String(r[0]).startsWith('Waist ('));
    expect(waistSummaryRows).toHaveLength(2);
    expect(waistSummaryRows.some(r => r[0] === 'Waist (Standing, between lowest rib and hip bone)' && String(r[4]).startsWith('84'))).toBe(true);
    expect(waistSummaryRows.some(r => r[0] === 'Waist (Seated, at the navel)' && String(r[4]).startsWith('92'))).toBe(true);
    const hipSummaryRows = (section!.summary?.rows || []).filter(r => String(r[0]).startsWith('Hips ('));
    expect(hipSummaryRows).toHaveLength(1);
    expect(hipSummaryRows[0]![0]).toBe('Hips (Standing, between lowest rib and hip bone)');
    expect(String(hipSummaryRows[0]![4])).toMatch(/^100/);

    const agg = summarizeWearables(
      [{ id: 'hrv_rmssd', value: 48, date: '2026-04-20', source: 'oura', kind: 'Local daily history' }],
      { unitSystem: 'EU' },
    );
    expect(agg.rows[0]![1]).toBe('Oura');
  });

  it('handles delta-metric trend stability, neutral trend pills, null/NaN sparklines, and delta AI context formatting', () => {
    const tempSummary = computeWearableSummary(
      {
        oura: [
          { source: 'oura', date: '2026-04-15', body_temp_delta: 0.01 },
          { source: 'oura', date: '2026-04-16', body_temp_delta: 0.012 },
          { source: 'oura', date: '2026-04-17', body_temp_delta: 0.014 },
          { source: 'oura', date: '2026-04-18', body_temp_delta: 0.016 },
        ],
      },
      {},
      {},
      '2026-04-19',
    );
    expect(tempSummary.metrics.body_temp_delta?.trend30d).toBe('flat');

    const aiCtx = buildWearableContext({
      wearableSummary: {
        sources: { oura: { coverageDays: 4 } },
        metrics: {
          body_temp_delta: { primarySource: 'oura', latest: 0.5, baseline: -0.05, trend30d: 'flat' },
          hrv_rmssd: { primarySource: 'oura', latest: 50, baseline: null, trend30d: 'insufficient' },
        },
      },
    });
    expect(aiCtx).toContain('↑0.55°C');
    expect(aiCtx).not.toContain('1100%');
    expect(aiCtx).not.toContain('baseline null');

    state.importedData.wearableSummary = {
      summaryUpdatedAt: new Date().toISOString(),
      sources: { oura: { connectedSince: '2026-04-01', lastSyncAt: Date.now(), coverageDays: 10 } },
      metrics: {
        hrv_rmssd: {
          primarySource: 'oura', latest: 50, latestDate: '2026-04-20',
          baseline: 48, baselineP25: 44, baselineP75: 52, rolling: { d7: 50, d30: 49, d90: 48 },
          trend30d: 'insufficient',
          weekly: [45, null as unknown as number, Number.NaN, 50],
        },
        body_temp_delta: {
          primarySource: 'oura', latest: 0.4, latestDate: '2026-04-20',
          baseline: 0.1, baselineP25: 0, baselineP75: 0.2, rolling: { d7: 0.4, d30: 0.2, d90: 0.1 },
          trend30d: 'rising',
          weekly: [0.1, 0.2, 0.4],
        },
      },
    };
    const html = renderWearableStrip();
    expect(html).not.toContain('wearable-trend-good');
    expect(html).not.toContain('NaN');
  });

  it('skips hidden companion metrics and vendor cards during moveWearableCard', async () => {
    state.importedData.wearableSummary = {
      summaryUpdatedAt: new Date().toISOString(),
      sources: {
        oura: { connectedSince: '2026-04-01', lastSyncAt: Date.now(), coverageDays: 10 },
        manual: { connectedSince: '2026-04-01', lastSyncAt: Date.now(), coverageDays: 5 },
      },
      metrics: {
        hrv_rmssd: { primarySource: 'oura', latest: 50, latestDate: '2026-04-20', baseline: 48, baselineP25: 45, baselineP75: 52, rolling: { d7: 50, d30: 48, d90: 48 }, trend30d: 'flat', weekly: [48, 50] },
        hrv_day: { primarySource: 'oura', latest: 40, latestDate: '2026-04-20', baseline: 40, baselineP25: 38, baselineP75: 42, rolling: { d7: 40, d30: 40, d90: 40 }, trend30d: 'flat', weekly: [40] },
        hr_day: { primarySource: 'oura', latest: 70, latestDate: '2026-04-20', baseline: 70, baselineP25: 68, baselineP75: 72, rolling: { d7: 70, d30: 70, d90: 70 }, trend30d: 'flat', weekly: [70] },
        weight: { primarySource: 'manual', latest: 75, latestDate: '2026-04-20', baseline: 75, baselineP25: 74, baselineP75: 76, rolling: { d7: 75, d30: 75, d90: 75 }, trend30d: 'flat', weekly: [75] },
      },
    };
    await moveWearableCard('hrv_rmssd', 1);
    expect(state.importedData.wearableCardOrder).not.toContain('hrv_day');
    expect(state.importedData.wearableCardOrder).not.toContain('hr_day');

    localStorage.setItem(`wearables-strip-hidden-${TEST_PROFILE}`, '1');
    state.importedData.wearableCardOrder = [];
    await moveWearableCard('weight', 1);
    expect(state.importedData.wearableCardOrder).not.toContain('hrv_rmssd');
  });

  it('clears bpPaired and rejects pairing on partial BP delete while preserving LWW sync clocks', async () => {
    const today = isoDay();
    await logManualBP(TEST_PROFILE, { date: today, systolic: 122, diastolic: 78 });
    const before = await getDaily(TEST_PROFILE, 'manual', today);
    expect(before).not.toBeNull();
    expect(hasPairedBloodPressure(before!)).toBe(true);

    await deleteManualMetric(TEST_PROFILE, 'bp_diastolic', today);
    const after = await getDaily(TEST_PROFILE, 'manual', today);
    expect(after?.bp_systolic).toBe(122);
    expect(after?.bp_diastolic).toBeUndefined();
    expect(after?.bpPaired).toBeUndefined();
    expect(typeof (after?._manualSyncAt as Record<string, unknown> | undefined)?.bp_diastolic).toBe('number');
    expect(hasPairedBloodPressure(after!)).toBe(false);
  });
});

describe('P3: Validation and polish fixes', () => {
  it('rejects future dates, non-positive values, and pulse > 250 in manual logging', async () => {
    const tomorrow = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    await expect(logManualMetric(TEST_PROFILE, 'weight', { date: tomorrow, value: 75 })).rejects.toThrow();
    await expect(logManualMetric(TEST_PROFILE, 'weight', { date: isoDay(), value: 0 })).rejects.toThrow();
    await expect(logManualMetric(TEST_PROFILE, 'weight', { date: isoDay(), value: -10 })).rejects.toThrow();
    await expect(logManualBP(TEST_PROFILE, { date: tomorrow, systolic: 120, diastolic: 80 })).rejects.toThrow();
    await expect(logManualBP(TEST_PROFILE, { date: isoDay(), systolic: 120, diastolic: 80, pulse: 300 })).rejects.toThrow();
  });

  it('preserves decimal WHOOP strain, uses US inches on empty waist/SAD tiles, and merges portable manual readings by clock & tombstones', () => {
    expect(formatValue(14.5, '')).toBe('14.5');
    expect(formatValue(82, '')).toBe('82');
    expect(wearableDisplayUnit('waist', 'cm', 'US')).toBe('in');
    expect(wearableDisplayValue('waist', 25.4, 'US')).toBeCloseTo(10, 5);

    state.unitSystem = 'US';
    const renderers = createDashboardWidgetRenderers({
      markerHasData: () => false,
      getMobileDashboardMarkers: () => [],
      getMobileDashboardInsights: () => [],
      getMobileWearableTiles: () => [],
      formatMobileWearableValue,
      formatMobileWearableDelta: () => '',
      rerenderDashboardFromWidgetChange: () => {},
      renderLightConditionsWidgetBody: () => '',
      renderLightSessionLogActions: () => '',
      renderDashboardLightChannelsWidget: () => '',
    });
    expect(renderers.getDashboardBiometricTile('waist', { allowEmptyManual: true })?.unit).toBe('in');
    expect(renderers.getDashboardBiometricTile('abdominal_depth', { allowEmptyManual: true })?.unit).toBe('in');

    const target: { manualBodyReadings?: Record<string, { value: number | string | string[] | null; updatedAt: number }>; manualMetricTombstones?: Record<string, number> } = {
      manualBodyReadings: {
        'weight.2026-04-20': { value: 80, updatedAt: 1000 },
        'waist_standing_midpoint.2026-04-20': { value: 85, updatedAt: 3000 },
      },
      manualMetricTombstones: {
        'rhr.2026-04-20': 5000,
        'waist_seated_navel.2026-04-18': 1000,
      },
    };
    mergePortableManualReadings(
      target,
      {
        'weight.2026-04-20': { value: 79.2, updatedAt: 2000 }, // newer wins
        'waist_standing_midpoint.2026-04-20': { value: 88, updatedAt: 2000 }, // older ignored
        'rhr.2026-04-20': { value: 60, updatedAt: 4000 }, // tombstoned at 5000 -> blocked
        'waist_seated_navel.2026-04-18': { value: 91, updatedAt: 2000 }, // re-added after deletion at 1000 -> restores zero marker
      },
      { 'bp_systolic.2026-04-19': 6000, 'waist_seated_navel.2026-04-18': 0 },
    );
    expect(target.manualBodyReadings?.['weight.2026-04-20']).toEqual({ value: 79.2, updatedAt: 2000 });
    expect(target.manualBodyReadings?.['waist_standing_midpoint.2026-04-20']).toEqual({ value: 85, updatedAt: 3000 });
    expect(target.manualBodyReadings?.['rhr.2026-04-20']).toBeUndefined();
    expect(target.manualMetricTombstones?.['bp_systolic.2026-04-19']).toBe(6000);
    expect(target.manualBodyReadings?.['waist_seated_navel.2026-04-18']).toEqual({ value: 91, updatedAt: 2000 });
    expect(target.manualMetricTombstones?.['waist_seated_navel.2026-04-18']).toBe(0);

    // Importing an older backup whose deletion (exact or .all) predates a newer local re-added reading must NOT hide it
    mergePortableManualReadings(
      target,
      { 'waist_seated_navel.2026-04-18': { value: null, updatedAt: 1000 } },
      { 'waist_seated_navel.2026-04-18': 1000, 'waist_standing_midpoint.all': 1500, 'weight.2026-04-20': 2500 },
    );
    expect(target.manualBodyReadings?.['waist_seated_navel.2026-04-18']).toEqual({ value: 91, updatedAt: 2000 });
    expect(target.manualMetricTombstones?.['waist_seated_navel.2026-04-18']).toBe(0);
    expect(target.manualMetricTombstones?.['waist_standing_midpoint.all']).toBe(1500);
    expect(target.manualMetricTombstones?.['waist_standing_midpoint.2026-04-20']).toBe(0);
    // Newer deletion (2500 > 2000) still wins and hides weight.2026-04-20
    expect(target.manualMetricTombstones?.['weight.2026-04-20']).toBe(2500);
  });

  it('guards BodyMeasurement.svelte hip hint and ratio against null/non-positive values', () => {
    const src = readFileSync(path.join(process.cwd(), 'js/components/BodyMeasurement.svelte'), 'utf8');
    expect(src).toContain('valueCm !== undefined && hipCm !== undefined && valueCm > 0 && hipCm > 0');
    expect(src).toContain('{#if hipCm !== undefined}');
  });

  it('aborts deleteManualEntryFromDetail without mutating if profile switches during confirmation', async () => {
    const today = isoDay();
    await logManualMetric(TEST_PROFILE, 'weight', { date: today, value: 80 });
    const navCalls: string[] = [];
    let resolveConfirm!: (ok: boolean) => void;
    const prevRuntime = configureWearableDetailRuntimeDeps({
      showConfirmDialog: () => new Promise<boolean>((resolve) => { resolveConfirm = resolve; }),
      navigate: (route: string) => { navCalls.push(route); },
    });
    try {
      const pending = deleteManualEntryFromDetail('weight', today);
      state.currentProfile = 'switched-profile';
      localStorage.setItem('labcharts-active-profile', 'switched-profile');
      state.importedData = createDefaultProfileData();
      resolveConfirm(true);
      await pending;
      const stillThere = await getDaily(TEST_PROFILE, 'manual', today);
      expect(stillThere?.weight).toBe(80);
      expect(navCalls).toEqual([]);
    } finally {
      configureWearableDetailRuntimeDeps(prevRuntime);
    }
  });

  it('uses local isoDay() in buildWearableSeriesSection and guards renderWearableChart canvas token', async () => {
    const today = isoDay();
    await upsertDaily(TEST_PROFILE, { source: 'oura', date: today, hrv_rmssd: 54 });
    state.importedData.wearableSummary = {
      summaryUpdatedAt: new Date().toISOString(),
      sources: { oura: { connectedSince: '2026-04-01', lastSyncAt: Date.now(), coverageDays: 1 } },
      metrics: {
        hrv_rmssd: {
          primarySource: 'oura', latest: 54, latestDate: today,
          baseline: 54, baselineP25: 54, baselineP75: 54,
          rolling: { d7: 54, d30: 54, d90: 54 }, trend30d: 'insufficient', weekly: [54],
        },
      },
    };
    const section = await buildWearableSeriesSection(7, { ignoreContextToggles: true });
    expect(section).toContain('HRV (🌙) ms (oura)');
    expect(section).toContain('54');

    const modalSrc = readFileSync(path.join(process.cwd(), 'js/wearables-detail-modal.ts'), 'utf8');
    expect(modalSrc).toContain('_wearableRenderTokens.set(canvas, retryToken)');
    expect(modalSrc).toContain('currentCanvas === canvas && canvas.isConnected && _wearableRenderTokens.get(canvas) === retryToken');
  });
});
