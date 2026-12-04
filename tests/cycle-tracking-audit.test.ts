// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { state } from '../js/state.js';
import { createDefaultProfileData } from '../js/profile.js';
import * as dataModule from '../js/data.js';
import {
  calculateCycleStats,
  formatCycleClinicalReportText,
  isHormonalContraception,
  mergeMenstrualCycleImport,
  stitchCyclePeriodsFromObservations,
} from '../js/cycle-summary.js';
import {
  computeCyclePhase,
  getRecordedDrawPhaseForDate,
  isNonCyclingOrHormonalContext,
} from '../js/cycle-draw-phases.js';
import {
  addPeriodEntry,
  detectCycleIronAlerts,
  detectPerimenopausePattern,
  getBloodDrawPhases,
  getNextBestDrawDate,
  openMenstrualCycleEditor,
  projectMenstrualCycleSection,
  saveMenstrualCycle,
} from '../js/cycle.js';
import { projectCycleEditorPresentation } from '../js/cycle-editor-presentation.js';
import { getInputProfileModifier } from '../js/biology-score-profile-modifiers.js';
import { buildBiologyProfileContext } from '../js/profile-context.js';
import { buildReportContextSections } from '../js/export-report.js';
import {
  looksLikeClueCycleJson,
  parseClueCycleJson,
  parseDripCycleCsv,
  parseNaturalCyclesCsv,
  resultImportId,
} from '../js/cycle-import-adapters.js';
import {
  handleCycleImportAction,
  handleCycleImportFile,
  parseAppleHealthCycleBlob,
  parseAppleHealthCycleXml,
  showCycleImportPreview,
} from '../js/cycle-import.js';
import { commitCycleImport } from '../js/cycle-import-mutations.js';
import { deleteCycleDB } from '../js/cycle-store.js';
import { applyContextRecord } from '../js/agent-context-records.js';
import { projectChartLayersDropdown } from '../js/data-view-controls.js';
import { validateLabSampleCyclePatch } from '../js/lab-sample-cycle.js';
import { configureCycleRuntimeDeps } from '../js/cycle-runtime.js';

describe('Cycle Tracking Audit Regressions (P0–P3)', () => {
  let restoreCycleRuntime: ReturnType<typeof configureCycleRuntimeDeps> | null = null;

  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    localStorage.clear();
    sessionStorage.clear();
    state.currentProfile = 'cycle-audit-profile';
    state.profileSex = 'female';
    state.profileDob = '1982-05-15';
    state.unitSystem = 'EU';
    state.dateRangeFilter = 'all';
    (state as { importedData: unknown }).importedData = createDefaultProfileData();
    (state as { profiles: unknown }).profiles = [{ id: 'cycle-audit-profile', name: 'Audit', sex: 'female' }];
    localStorage.setItem('labcharts-active-profile', 'cycle-audit-profile');
    localStorage.setItem('labcharts-profiles', JSON.stringify(state.profiles));
    document.body.innerHTML = '';
    dataModule.invalidateActiveDataCache();
  });

  afterEach(() => {
    if (restoreCycleRuntime) {
      configureCycleRuntimeDeps(restoreCycleRuntime);
      restoreCycleRuntime = null;
    }
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('P0 — Critical', () => {
    it('P0.1: Cycle Editor leaves period dates blank by default, does not fabricate a phantom period on Save, validates endDate >= startDate, and guards corrupt periodLength', async () => {
      document.body.innerHTML = '<button class="nav-item active" data-category="body"></button><div id="modal-overlay" class="modal-overlay"><div id="detail-modal" class="modal"></div></div>';
      const saveSpy = vi.spyOn(dataModule, 'saveImportedData').mockResolvedValue(true);
      const navSpy = vi.fn();
      const closeSpy = vi.fn();
      restoreCycleRuntime = configureCycleRuntimeDeps({ navigate: navSpy, closeModal: closeSpy });

      // Corrupt periodLength must not crash openMenstrualCycleEditor
      (state.importedData as Record<string, unknown>).menstrualCycle = {
        cycleStatus: 'regular',
        periodLength: Number.NaN,
        periods: [],
      };
      expect(() => openMenstrualCycleEditor()).not.toThrow();

      const startInput = document.getElementById('mc-period-start') as HTMLInputElement;
      const endInput = document.getElementById('mc-period-end') as HTMLInputElement;
      expect(startInput.value).toBe('');
      expect(endInput.value).toBe('');

      // Saving without filling period dates must NOT fabricate a phantom 5-day period
      await saveMenstrualCycle();
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(state.importedData.menstrualCycle?.periods).toEqual([]);

      // Entering reversed dates (endDate < startDate) must reject and not persist
      saveSpy.mockClear();
      openMenstrualCycleEditor();
      (document.getElementById('mc-period-start') as HTMLInputElement).value = '2026-10-10';
      (document.getElementById('mc-period-end') as HTMLInputElement).value = '2026-10-05';
      await saveMenstrualCycle();
      expect(saveSpy).not.toHaveBeenCalled();
      expect(state.importedData.menstrualCycle?.periods).toEqual([]);
    });

    it('P0.2: Biology Scores gate pregnant, breastfeeding, postpartum, absent, and amenorrhea female profiles as contextOnly with suppressReferenceAlert', () => {
      const hormoneKeys = ['hormones.estradiol', 'hormones.progesterone', 'hormones.lh', 'hormones.fsh'];
      const states = [
        { cycleStatus: 'pregnant', expected: /pregnancy context only/i },
        { cycleStatus: 'breastfeeding', expected: /postpartum\/breastfeeding context only/i },
        { cycleStatus: 'postpartum', expected: /postpartum\/breastfeeding context only/i },
        { cycleStatus: 'absent', expected: /absent-cycle context only/i },
        { cycleStatus: 'amenorrhea', expected: /absent-cycle context only/i },
      ];
      for (const { cycleStatus, expected } of states) {
        for (const dotKey of hormoneKeys) {
          const mod = getInputProfileModifier(
            { dotKey, label: dotKey },
            { key: dotKey, label: dotKey, weight: 1, core: true, paths: [dotKey] } as unknown as Parameters<typeof getInputProfileModifier>[1],
            { sex: 'female', cycleStatus, menopauseStatus: cycleStatus } as Parameters<typeof getInputProfileModifier>[2],
          );
          expect(mod.score, `${cycleStatus}/${dotKey}`).toBe(false);
          expect(mod.contextOnly, `${cycleStatus}/${dotKey}`).toBe(true);
          expect(mod.suppressReferenceAlert, `${cycleStatus}/${dotKey}`).toBe(true);
          expect(mod.flag, `${cycleStatus}/${dotKey}`).toMatch(expected);
        }
      }
    });

    it('P0.3: Clinical export report reports cycleStatus, flags hormonal BC, gates predicted phases, and preserves recorded split-day phases', () => {
      (state.importedData as Record<string, unknown>).menstrualCycle = {
        cycleStatus: 'postmenopause',
        contraceptive: 'Kyleena',
        cycleLength: 28,
        periodLength: 5,
        regularity: 'regular',
        flow: 'moderate',
        periods: [{ startDate: '2026-09-01', endDate: '2026-09-05', flow: 'moderate' }],
      };
      const sections = buildReportContextSections({
        dates: ['2026-09-10', '2026-09-20'],
        entryContextByDate: { '2026-09-10': {}, '2026-09-20': {} },
        labCollections: {
          '2026-09-20': {
            'hormones.estradiol': { context: { cyclePhase: 'luteal', cycleDay: 20, cyclePhaseDetail: 'mid_luteal' } },
          },
        } as unknown as NonNullable<Parameters<typeof buildReportContextSections>[0]['labCollections']>,
      });
      const cycleSection = sections.find(s => s.title === 'Menstrual Cycle');
      expect(cycleSection).toBeDefined();
      expect(cycleSection!.text).toContain('Status: Postmenopause');
      expect(cycleSection!.text).toContain('Kyleena (hormonal');
      expect(cycleSection!.text).not.toContain('28-day cycle');
      // Predicted draw on 2026-09-10 must be suppressed; recorded split-day draw on 2026-09-20 must be preserved
      expect(cycleSection!.text).not.toContain('2026-09-10');
      expect(cycleSection!.text).toContain('2026-09-20: Day 20, Mid-luteal (recorded)');
    });

    it('P0.4: Consolidated isHormonalContraception matches all UI values & brands, rejects non-hormonal terms, and Cycle Editor emits single selected option for Mirena/Depo', () => {
      const hormonalValues = [
        'OCP', 'Combined Pill', 'Progestin-Only Pill', 'Hormonal IUD', 'Hormonal IUD (Mirena)',
        'Implant', 'Patch', 'Ring', 'Injection', 'Depo injection', 'Depo-Provera',
        'Mirena IUD', 'Kyleena', 'Skyla', 'Liletta', 'Nexplanon', 'Implanon',
        'minipill', 'mini-pill', 'progestin', 'Slynd', 'Slinda', 'NuvaRing', 'Annovera',
      ];
      for (const value of hormonalValues) {
        expect(isHormonalContraception(value), `expected hormonal: ${value}`).toBe(true);
      }
      for (const value of ['', null, undefined, 'Copper IUD', 'copper', 'non-hormonal ring', 'Barrier', 'FAM', 'natural during tracking']) {
        expect(isHormonalContraception(value), `expected non-hormonal: ${String(value)}`).toBe(false);
      }

      // profile-context and biology-score-profile-modifiers share the same matcher
      const profileCtx = buildBiologyProfileContext({
        profileSex: 'female',
        profileDob: '1992-01-01',
        importedData: { ...createDefaultProfileData(), menstrualCycle: { contraceptive: 'Slynd' } } as unknown as Parameters<typeof buildBiologyProfileContext>[0]['importedData'],
      });
      expect(profileCtx.hormoneTherapy).toBe(true);

      // Cycle Editor presentation must select ONLY ONE option for Mirena IUD / Depo-Provera
      for (const [input, expectedVal] of [['Mirena IUD', 'Hormonal IUD (Mirena)'], ['Depo-Provera', 'Depo injection']] as const) {
        const view = projectCycleEditorPresentation({
          profile: { contraceptive: input },
          stats: { cycleLength: null, periodLength: null, regularity: null, flow: null },
          activeCycle: true,
          periods: [],
          today: '2026-10-09',
          defaultEnd: '2026-10-13',
          symptoms: [],
          coverage: null,
          showClear: true,
        });
        const allOptions = [
          view.contraceptiveNone,
          ...view.contraceptiveGroups.flatMap(g => g.options),
          view.contraceptiveOther,
        ];
        const selected = allOptions.filter(opt => opt.selected);
        expect(selected).toHaveLength(1);
        expect(selected[0]!.value).toBe(expectedVal);
        expect(view.contraceptiveOther.selected).toBe(false);
      }
    });
  });

  describe('P1 — High', () => {
    it('P1.5: Historical phase attribution validates calendar dates, excludes predicted periods, uses bracketed cycle lengths, respects observed endDate, guards short cycles, and honors flags/draw overrides', () => {
      // Reject invalid calendar dates
      expect(computeCyclePhase('2026-02-30', { periods: [{ startDate: '2026-02-01', endDate: '2026-02-05' }] })).toBeNull();

      // Exclude predicted periods
      expect(computeCyclePhase('2026-03-03', {
        periods: [{ startDate: '2026-03-01', endDate: '2026-03-05', source: 'predicted' }],
      })).toBeNull();

      // Use actual bracketed cycle length (35d instead of global 28d): ovulationDay = 35-14 = 21 -> day 16 is follicular (not luteal)
      const bracketed = computeCyclePhase('2026-01-16', {
        cycleLength: 28,
        periodLength: 5,
        periods: [
          { startDate: '2026-01-01', endDate: '2026-01-05' },
          { startDate: '2026-02-05', endDate: '2026-02-09' },
        ],
      });
      expect(bracketed?.phase).toBe('follicular');

      // Respect observed endDate (7-day period -> day 6 is menstrual even when global periodLength=4)
      const longBleed = computeCyclePhase('2026-01-06', {
        cycleLength: 28,
        periodLength: 4,
        periods: [{ startDate: '2026-01-01', endDate: '2026-01-07' }],
      });
      expect(longBleed?.phase).toBe('menstrual');

      // Short cycle guard: 18-day cycle with 5-day period must never collapse ovulationDay <= 5
      const shortDay5 = computeCyclePhase('2026-01-05', { cycleLength: 18, periodLength: 5, periods: [{ startDate: '2026-01-01', endDate: '2026-01-05' }] });
      const shortDay6 = computeCyclePhase('2026-01-06', { cycleLength: 18, periodLength: 5, periods: [{ startDate: '2026-01-01', endDate: '2026-01-05' }] });
      expect(shortDay5?.phase).toBe('menstrual');
      expect(shortDay6?.phase).toBe('ovulatory');

      // data-core honors diagnoses.flags.postmenopause & preserves historical explicitly recorded draw phases unless draw context is non-cycling/hormonal
      state.importedData = {
        ...createDefaultProfileData(),
        diagnoses: { flags: { postmenopause: true } },
        menstrualCycle: {
          cycleStatus: 'regular',
          cycleLength: 28,
          periodLength: 5,
          regularity: 'regular',
          periods: [{ startDate: '2025-12-01', endDate: '2025-12-05' }],
        },
        entries: [
          { date: '2025-12-03', markers: { 'hormones.estradiol': 150 } },
          { date: '2025-12-10', context: { cyclePhase: 'follicular', cycleDay: 10 }, markers: { 'hormones.estradiol': 250 } },
          { date: '2025-12-20', context: { cyclePhase: 'luteal', hormoneTherapy: true }, markers: { 'hormones.estradiol': 300 } },
        ],
      } as unknown as typeof state.importedData;
      dataModule.invalidateActiveDataCache();
      const active = dataModule.getActiveData();
      // Predicted phase suppressed by postmenopause flag; historical recorded phase preserved; hormoneTherapy draw suppressed
      expect(active.phaseLabels).toEqual([null, 'follicular', null]);
      expect(isNonCyclingOrHormonalContext({ contraception: 'Kyleena' })).toBe(true);
    });

    it('P1.6: Split-day unanimous recorded cycle phases in labCollections are preserved in getBloodDrawPhases and Overview', () => {
      const labCollections = {
        '2026-09-15': {
          'hormones.estradiol': { context: { cyclePhase: 'luteal', cycleDay: 21, cyclePhaseDetail: 'mid_luteal' } },
          'hormones.progesterone': { context: { cyclePhase: 'luteal', cycleDay: 21, cyclePhaseDetail: 'mid_luteal' } },
        },
      };
      expect(getRecordedDrawPhaseForDate({}, labCollections['2026-09-15'])).toMatchObject({
        phase: 'luteal',
        cycleDay: 21,
        phaseDetailName: 'Mid-luteal',
        source: 'recorded',
      });
      const phases = getBloodDrawPhases(null, ['2026-09-15'], {}, labCollections);
      expect(phases['2026-09-15']).toMatchObject({ phase: 'luteal', cycleDay: 21, source: 'recorded' });

      (state.importedData as Record<string, unknown>).menstrualCycle = { cycleStatus: 'postmenopause', periods: [] };
      const overview = projectMenstrualCycleSection({
        dates: ['2026-09-15'],
        entryContextByDate: {},
        labCollections,
        categories: {},
      } as unknown as Parameters<typeof projectMenstrualCycleSection>[0]);
      expect(overview.phases).toHaveLength(1);
      expect(overview.phases[0]).toMatchObject({ phase: 'luteal', label: 'Mid-luteal', sourceLabel: 'Recorded' });
    });

    it('P1.7: handleCycleImportFile bounds Apple Health ZIP extraction via readBoundedCycleZipBytes instead of unbounded entry.async', async () => {
      const zipWin = window as Window & { JSZip?: { loadAsync(file: File): Promise<{ files: Record<string, unknown> }> } };
      const origZip = Object.getOwnPropertyDescriptor(window, 'JSZip');
      const asyncSpy = vi.fn();
      const pauseSpy = vi.fn();
      const entry = {
        name: 'apple_health_export/export.xml',
        dir: false,
        async: asyncSpy,
        internalStream: () => {
          const handlers: Record<string, ((arg?: unknown) => void)[]> = {};
          const stream = {
            on(event: string, fn: (arg?: unknown) => void) { (handlers[event] ||= []).push(fn); return stream; },
            pause: pauseSpy,
            resume() {
              // Simulate a single chunk claiming > 2.5 GiB via byteLength getter (zero memory allocation)
              const fakeOversizedChunk = { byteLength: 3 * 1024 * 1024 * 1024 };
              for (const fn of handlers.data || []) fn(fakeOversizedChunk);
              return stream;
            },
          };
          return stream;
        },
      };
      zipWin.JSZip = { loadAsync: async () => ({ files: { 'apple_health_export/export.xml': entry } }) };
      try {
        const result = await handleCycleImportFile(new File([], 'export.zip', { type: 'application/zip' }));
        expect(result).toBe(false);
        expect(asyncSpy).not.toHaveBeenCalled();
        expect(pauseSpy).toHaveBeenCalledTimes(1);
      } finally {
        if (origZip) Object.defineProperty(window, 'JSZip', origZip);
        else delete zipWin.JSZip;
      }

      // Raw oversized export.xml files and blobs also honor the 128 MiB cap before streaming
      const streamSpy = vi.fn();
      const oversizedBlob = { size: 200 * 1024 * 1024, stream: streamSpy } as unknown as Blob;
      await expect(parseAppleHealthCycleBlob(oversizedBlob, 'export.xml')).rejects.toThrow(/maximum supported size/i);
      expect(streamSpy).not.toHaveBeenCalled();
    });

    it('P1.8 & P1.19: Import adapters validate dates, infer CSV slash date order per column, handle boolean 0/1 period columns, narrow Clue detection, guard Clue notes/ovulation, and emit opaque importIds', () => {
      // Invalid calendar dates rejected across adapters
      expect(parseAppleHealthCycleXml('<HealthData><Record type="HKCategoryTypeIdentifierMenstrualFlow" value="HKCategoryValueMenstrualFlowMedium" startDate="2026-02-31 08:00:00 +0000" /></HealthData>')).toBeNull();
      expect(parseDripCycleCsv('date,bleeding\n2026-02-31,2\n2026-13-45,3', 'drip.csv')).toBeNull();

      // Column-level MM/DD/YYYY inference does not flip 01/05/2026 to May 1
      const mdyDrip = parseDripCycleCsv([
        'date,period',
        '01/15/2026,1',
        '01/05/2026,1',
      ].join('\n'), 'Patient_Jane_Doe.csv');
      expect(mdyDrip).not.toBeNull();
      expect(mdyDrip!.observations.map(o => o.date)).toEqual(['2026-01-05', '2026-01-15']);
      // Boolean 0/1 date,period column records bleeding (moderate), NOT spotting, so periods are derived
      expect(mdyDrip!.observations[0]!.bleeding!.flow).toBe('moderate');
      expect(mdyDrip!.periods).toHaveLength(2);
      // Opaque importId must NOT leak raw filename PII
      expect(mdyDrip!.importId.toLowerCase()).not.toContain('jane');
      expect(mdyDrip!.importId.toLowerCase()).not.toContain('doe');
      expect(resultImportId('clue', 'Jane_Doe_DOB_1988.json').toLowerCase()).not.toContain('jane');

      // Named-month dates parse cleanly without timezone off-by-one shift
      const namedNc = parseNaturalCyclesCsv([
        'Date,Period,LH Test,Cycle Day',
        '"Jan 15, 2026",true,not_taken,1',
      ].join('\n'), 'tracking_data.csv');
      expect(namedNc!.observations[0]!.date).toBe('2026-01-15');
      expect(namedNc!.observations[0]!.ovulationTest).toBeUndefined();

      // Generic non-cycle JSON is NOT hijacked as Clue
      expect(looksLikeClueCycleJson({ data: [{ date: '2026-01-01', sleep: 8, mood: 'good', note: 'hello' }] })).toBe(false);

      // Clue note.text, non-string note object safety, and falsy ovulation token filtering
      const clue = parseClueCycleJson({
        source: 'Clue',
        data: [
          { day: '2026-04-01', period: 'medium', note: { text: 'felt okay' }, ovulation_test: 'not_taken' },
          { day: '2026-04-02', period: 'light', note: { unexpected: 123 } as unknown as { value?: unknown }, ovulation_test: false },
        ],
      }, 'SecretNameBackup.json');
      expect(clue!.observations[0]!.note).toBe('felt okay');
      expect(clue!.observations[0]!.ovulationTest).toBeUndefined();
      expect(clue!.observations[1]!.note).toBeUndefined();
      expect(clue!.observations[1]!.ovulationTest).toBeUndefined();
      expect(clue!.importId.toLowerCase()).not.toContain('secretname');
    });

    it('P1.9: agent-context-records keeps menstrualCycle period.updatedAt as an ISO string', () => {
      const data = createDefaultProfileData();
      applyContextRecord(data, 'menstrualCycle', {
        field: 'periods',
        operation: 'add',
        record: { startDate: '2026-10-01', endDate: '2026-10-05', flow: 'moderate' },
      });
      const period = (data.menstrualCycle as { periods: Array<{ updatedAt: unknown }> }).periods[0]!;
      expect(typeof period.updatedAt).toBe('string');
      expect(String(period.updatedAt)).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    });

    it('P1.10: mergeMenstrualCycleImport preserves cycleStatus, note, and existing period history', () => {
      const existing = {
        cycleStatus: 'regular',
        note: 'Existing cycle note',
        periods: [{ startDate: '2026-07-01', endDate: '2026-07-05', flow: 'moderate' }],
      };
      const incoming = {
        cycleStatus: 'perimenopause',
        note: 'Updated note',
        periods: [{ startDate: '2026-08-05', endDate: '2026-08-10', flow: 'heavy' }],
      };
      const merged = mergeMenstrualCycleImport(existing, incoming) as { cycleStatus?: unknown; note?: unknown; periods: Array<{ startDate: string }> } | null;
      expect(merged!.cycleStatus).toBe('perimenopause');
      expect(merged!.note).toBe('Updated note');
      expect(merged!.periods.map(p => p.startDate)).toEqual(['2026-07-01', '2026-08-05']);
      // Non-object incoming leaves existing intact
      expect(mergeMenstrualCycleImport(existing, ['invalid'])).toBe(existing);
    });

    it('P1.11: calculateCycleStats and detectPerimenopausePattern filter hiatus gaps (>120d / <10d), guard NaN endDates, and gate on status/hormonal BC', () => {
      const stats = calculateCycleStats([
        { startDate: '2025-01-01', endDate: '2025-01-05', flow: 'moderate' },
        { startDate: '2025-01-29', endDate: 'not-a-date', flow: 'moderate' }, // corrupt endDate
        { startDate: '2025-09-01', endDate: '2025-09-05', flow: 'moderate' }, // 215-day hiatus
        { startDate: '2025-09-29', endDate: '2025-10-03', flow: 'moderate' }, // 28-day cycle
      ]);
      expect(stats.cycleLength).toBe(28);
      expect(stats.periodLength).toBe(5);
      expect(stats.regularity).toBe('regular');

      // Tracking hiatus must NOT trigger false perimenopause detection
      const hiatusPeri = detectPerimenopausePattern({
        periods: [
          { startDate: '2025-01-01', endDate: '2025-01-05', flow: 'moderate' },
          { startDate: '2025-01-29', endDate: '2025-02-02', flow: 'moderate' },
          { startDate: '2025-09-01', endDate: '2025-09-05', flow: 'moderate' },
          { startDate: '2025-09-29', endDate: '2025-10-03', flow: 'moderate' },
        ],
      }, '1979-01-01');
      expect(hiatusPeri).toBeNull();

      // Inactive status & hormonal BC suppress perimenopause pattern
      const qualifyingPeriods = [
        { startDate: '2026-01-01', endDate: '2026-01-06', flow: 'heavy', symptoms: ['Hot flashes'] },
        { startDate: '2026-02-12', endDate: '2026-02-17', flow: 'heavy', symptoms: ['Night sweats'] },
        { startDate: '2026-03-30', endDate: '2026-04-04', flow: 'heavy' },
        { startDate: '2026-05-20', endDate: '2026-05-25', flow: 'heavy' },
      ];
      expect(detectPerimenopausePattern({ cycleStatus: 'postmenopause', periods: qualifyingPeriods }, '1979-01-01')).toBeNull();
      expect(detectPerimenopausePattern({ cycleStatus: 'pregnant', periods: qualifyingPeriods }, '1979-01-01')).toBeNull();
      expect(detectPerimenopausePattern({ contraceptive: 'Mirena IUD', periods: qualifyingPeriods }, '1979-01-01')).toBeNull();
    });

    it('P1.12: getNextBestDrawDate handles corrupt startDate, rejects stale (>3 cycles) extrapolation, and gates on active natural regular cycles', () => {
      vi.useFakeTimers();
      vi.setSystemTime('2026-10-09T12:00:00Z');
      // Corrupt date does not throw
      expect(getNextBestDrawDate({ periods: [{ startDate: 'not-a-date' }] })).toBeNull();
      // Multi-year stale period returns null instead of looping O(N)
      expect(getNextBestDrawDate({ cycleLength: 28, periods: [{ startDate: '1995-01-01' }] })).toBeNull();
      // Gated on hormonal BC / very irregular / perimenopause
      expect(getNextBestDrawDate({ cycleLength: 28, contraceptive: 'NuvaRing', periods: [{ startDate: '2026-10-01' }] })).toBeNull();
      expect(getNextBestDrawDate({ cycleLength: 28, regularity: 'very_irregular', periods: [{ startDate: '2026-10-01' }] })).toBeNull();
      expect(getNextBestDrawDate({ cycleLength: 28, cycleStatus: 'perimenopause', periods: [{ startDate: '2026-10-01' }] })).toBeNull();
      // Valid recent natural regular cycle succeeds
      const rec = getNextBestDrawDate({ cycleLength: 28, cycleStatus: 'regular', regularity: 'regular', periods: [{ startDate: '2026-10-01' }] });
      expect(rec).not.toBeNull();
      expect(rec!.startDate).toBe('2026-10-31');
    });
  });

  describe('P2 & P3 — Medium / Low', () => {
    it('P2.13: Chart Layers dropdown gates predicted phases on active natural regular cycles while keeping recorded draw phases visible', () => {
      state.importedData = {
        ...createDefaultProfileData(),
        menstrualCycle: {
          cycleStatus: 'regular',
          contraceptive: 'Hormonal IUD',
          periods: [{ startDate: '2026-09-01', endDate: '2026-09-05' }],
        },
        entries: [{ date: '2026-09-10', markers: { 'biochemistry.glucose': 5 } }],
      } as unknown as typeof state.importedData;
      expect(projectChartLayersDropdown()).toBeNull();

      // Explicit recorded draw phase still enables the layer toggle
      state.importedData.entries = [{ date: '2026-09-10', context: { cyclePhase: 'follicular' }, markers: { 'biochemistry.glucose': 5 } }];
      expect(projectChartLayersDropdown()?.cycle).toBeTruthy();
    });

    it('P2.14: Explicit custom/manual refOverrides take precedence over built-in Roche PHASE_RANGES', () => {
      state.importedData = {
        ...createDefaultProfileData(),
        entries: [{ date: '2026-01-03', markers: { 'hormones.estradiol': 200 } }],
        menstrualCycle: {
          cycleStatus: 'regular',
          cycleLength: 28,
          periodLength: 5,
          regularity: 'regular',
          periods: [{ startDate: '2026-01-01', endDate: '2026-01-05' }],
        },
        refOverrides: {
          'hormones.estradiol': { refMin: 100, refMax: 300, refSource: 'manual' },
        },
      } as unknown as typeof state.importedData;
      dataModule.invalidateActiveDataCache();
      const customData = dataModule.getActiveData();
      expect(customData.categories.hormones?.markers?.estradiol?.phaseRefRanges).toBeUndefined();
      expect(customData.categories.hormones?.markers?.estradiol?.refMin).toBe(100);
      expect(customData.categories.hormones?.markers?.estradiol?.refMax).toBe(300);

      // Imported lab range still allows built-in phase ranges
      state.importedData.refOverrides = {
        'hormones.estradiol': { refMin: 50, refMax: 900, refSource: 'import' },
      };
      dataModule.invalidateActiveDataCache();
      const importedData = dataModule.getActiveData();
      expect(importedData.categories.hormones?.markers?.estradiol?.phaseRefRanges).toBeDefined();
    });

    it('P2.15: showCycleImportPreview settles on Escape/backdrop close and restores focus to selected conflict radio', async () => {
      document.body.innerHTML = '<div id="import-modal-overlay" class="modal-overlay"><div id="import-modal" class="modal"></div></div>';
      const existingLink = document.createElement('link');
      existingLink.rel = 'stylesheet';
      existingLink.dataset.cycleStylesheet = '';
      Object.defineProperty(existingLink, 'sheet', { value: {} });
      document.head.appendChild(existingLink);
      restoreCycleRuntime = configureCycleRuntimeDeps({ loadImportStylesheet: async () => {} });
      state.importedData.menstrualCycle = {
        periods: [{ startDate: '2026-05-01', endDate: '2026-05-05', flow: 'moderate' }],
      } as unknown as typeof state.importedData.menstrualCycle;

      const parsed = {
        source: 'drip',
        importId: 'preview-focus-test',
        sourceFile: 'drip.csv',
        observations: [{ source: 'drip', date: '2026-05-01', bleeding: { flow: 'heavy' as const } }],
        periods: [{ startDate: '2026-05-01', endDate: '2026-05-04', flow: 'heavy', source: 'drip' }],
      };
      try {
        const pending = showCycleImportPreview(parsed);
        await vi.waitFor(() => expect(document.querySelector('[data-cycle-import-action="conflict-mode"]')).not.toBeNull());

        // Switching conflict-mode radio restores focus to the newly rendered selected radio
        const replaceRadio = document.querySelector<HTMLInputElement>('input[data-cycle-import-action="conflict-mode"][value="replace-overlapping"]')!;
        await handleCycleImportAction({ target: replaceRadio, type: 'change' });
        expect((document.activeElement as HTMLInputElement | null)?.value).toBe('replace-overlapping');

        // Pressing Escape settles the pending Promise with null
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await expect(pending).resolves.toBeNull();

        // Backdrop click also settles the pending Promise with null
        const pending2 = showCycleImportPreview(parsed);
        const overlay = document.getElementById('import-modal-overlay')!;
        await vi.waitFor(() => expect(overlay.classList.contains('show')).toBe(true));
        overlay.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        await expect(pending2).resolves.toBeNull();
      } finally {
        existingLink.remove();
      }
    });

    it('P2.16: Re-importing overlapping cycle observations deduplicates L1 observationCount', async () => {
      const profileId = 'cycle-dedup-obs-test';
      state.currentProfile = profileId;
      (state as { profiles: unknown }).profiles = [{ id: profileId, name: 'Dedup', sex: 'female' }];
      localStorage.setItem('labcharts-active-profile', profileId);
      localStorage.setItem('labcharts-profiles', JSON.stringify(state.profiles));

      const batch = (importId: string) => ({
        source: 'drip',
        importId,
        sourceFile: `${importId}.csv`,
        observations: [
          { source: 'drip', date: '2026-06-01', bleeding: { flow: 'moderate' } },
          { source: 'drip', date: '2026-06-02', bleeding: { flow: 'heavy' } },
        ],
        periods: [{ startDate: '2026-06-01', endDate: '2026-06-02', flow: 'heavy', source: 'drip', importId }],
      });
      await commitCycleImport(batch('imp-1'));
      await commitCycleImport(batch('imp-2'));
      expect(state.importedData.menstrualCycle!.coverage.observationCount).toBe(2);
      expect(state.importedData.menstrualCycle!.coverage.sources.drip.observations).toBe(2);
      await deleteCycleDB(profileId).catch(() => {});
    });

    it('P2.17: Cycle Editor awaits saveImportedData failure and renders Spotting flow label without undefined', async () => {
      const view = projectCycleEditorPresentation({
        profile: {},
        stats: { cycleLength: null, periodLength: null, regularity: null, flow: 'spotting' },
        activeCycle: true,
        periods: [],
        today: '2026-10-09',
        defaultEnd: '2026-10-13',
        symptoms: [],
        coverage: null,
        showClear: true,
      });
      expect(view.autoFields.find(f => f.id === 'mc-flow-auto')?.label).toBe('Spotting');

      document.body.innerHTML = '<div id="modal-overlay" class="modal-overlay"><div id="detail-modal" class="modal"></div></div>';
      vi.spyOn(dataModule, 'saveImportedData').mockResolvedValue(false);
      const closeSpy = vi.fn();
      restoreCycleRuntime = configureCycleRuntimeDeps({ closeModal: closeSpy });
      openMenstrualCycleEditor();
      await saveMenstrualCycle();
      expect(closeSpy).not.toHaveBeenCalled();
    });

    it('P2.18: detectCycleIronAlerts gates on active cycling status, requires heavy flow within 180 days, and guards missing marker.unit', () => {
      vi.useFakeTimers();
      vi.setSystemTime('2026-10-09T12:00:00Z');
      const ironData = {
        categories: {
          iron: {
            label: 'Iron',
            icon: '',
            markers: {
              ferritin: { name: 'Ferritin', unit: undefined, values: [8], refMin: 15, refMax: 150 },
            },
          },
        },
      } as unknown as Parameters<typeof detectCycleIronAlerts>[1];

      // Stale heavy flow (>180 days ago) produces no alerts
      expect(detectCycleIronAlerts({ periods: [{ startDate: '2026-01-01', flow: 'heavy' }] }, ironData)).toEqual([]);
      // Postmenopause produces no alerts even with recent heavy entry
      expect(detectCycleIronAlerts({ cycleStatus: 'postmenopause', periods: [{ startDate: '2026-09-25', flow: 'heavy' }] }, ironData)).toEqual([]);
      // Recent heavy flow with undefined unit does not render "undefined"
      const alerts = detectCycleIronAlerts({ cycleStatus: 'regular', periods: [{ startDate: '2026-09-25', flow: 'heavy' }] }, ironData);
      expect(alerts).toHaveLength(1);
      expect(alerts[0]!.message).not.toContain('undefined');
      expect(alerts[0]!.message).toContain('(8)');
    });

    it('P3.20: stitchCyclePeriodsFromObservations validates strict dates & deduplicates same-date rows; lab-sample-cycle bounds cycleDay <= 120', () => {
      const periods = stitchCyclePeriodsFromObservations([
        { date: '2026-02-30', bleeding: { flow: 'heavy' } }, // invalid calendar date
        { date: '2026-03-01', bleeding: { flow: 'light' }, symptoms: ['Cramps'] },
        { date: '2026-03-01', bleeding: { flow: 'heavy' }, symptoms: ['Fatigue'] }, // same-date duplicate
      ], { source: 'drip' });
      expect(periods).toHaveLength(1);
      expect(periods[0]).toMatchObject({ startDate: '2026-03-01', endDate: '2026-03-01', flow: 'heavy', symptoms: ['Cramps', 'Fatigue'] });

      expect(() => validateLabSampleCyclePatch({ cycleDay: 121 })).toThrow(/1 to 120/);
      expect(() => validateLabSampleCyclePatch({ cycleDay: 120 })).not.toThrow();
    });

    it('P0.3 helper: formatCycleClinicalReportText handles irregular cycles without predicted phases', () => {
      const text = formatCycleClinicalReportText(
        {
          cycleStatus: 'regular',
          regularity: 'irregular',
          cycleLength: 34,
          flow: 'heavy',
          periods: [{ startDate: '2026-09-01', endDate: '2026-09-06', flow: 'heavy' }],
        },
        ['2026-09-10'],
        {},
        undefined,
        getBloodDrawPhases,
      );
      expect(text).toContain('34-day cycle, irregular, heavy flow');
      expect(text).not.toContain('Blood draw phases');
    });

    it('Greptile review fixes: editor save race, predicted draw gating, merge clear/timestamp safety, and custom range cycle facts', async () => {
      // 1. Blocked predictions: stored source:'predicted' must NOT bypass allowPredicted:false
      const gated = getBloodDrawPhases(
        { cycleStatus: 'regular', periods: [{ startDate: '2026-09-01', endDate: '2026-09-05' }] },
        ['2026-09-10'],
        { '2026-09-10': { cyclePhase: 'follicular', cycleDay: 10, cyclePhaseSource: 'predicted' } },
        undefined,
        { allowPredicted: false },
      );
      expect(gated['2026-09-10']).toBeUndefined();

      // 2. mergeMenstrualCycleImport allows clearing contraceptive/conditions/note and preserves newer local period details over timestamp-less old exports
      const existing = {
        cycleStatus: 'regular',
        contraceptive: 'Combined Pill',
        conditions: 'PCOS',
        note: 'Old note',
        periods: [{
          startDate: '2026-09-01',
          endDate: '2026-09-06',
          flow: 'heavy',
          symptoms: ['Cramps'],
          notes: 'Updated locally',
          updatedAt: '2026-09-10T10:00:00.000Z',
        }],
      };
      const merged = mergeMenstrualCycleImport(existing, {
        contraceptive: '',
        conditions: '',
        note: '',
        periods: [{ startDate: '2026-09-01', endDate: '2026-09-04', flow: 'light' }], // no updatedAt
      });
      expect(merged?.contraceptive).toBe('');
      expect(merged?.conditions).toBe('');
      expect(merged?.note).toBe('');
      expect((merged?.periods as Array<Record<string, unknown>>)?.[0]).toMatchObject({
        startDate: '2026-09-01',
        endDate: '2026-09-06',
        flow: 'heavy',
        notes: 'Updated locally',
      });

      // 3. Old save does not close a replacement editor opened while saveImportedData is pending,
      // and closing the overlay (.show removed) during an in-flight addPeriodEntry does not reopen it.
      document.body.innerHTML = '<div id="modal-overlay" class="modal-overlay"><div id="detail-modal" class="modal"></div></div>';
      let resolveSave!: (v: boolean) => void;
      vi.spyOn(dataModule, 'saveImportedData').mockImplementation(() => new Promise<boolean>(r => { resolveSave = r; }));
      const closeSpy = vi.fn();
      restoreCycleRuntime = configureCycleRuntimeDeps({ closeModal: closeSpy });
      openMenstrualCycleEditor();
      const pendingSave = saveMenstrualCycle();
      // User replaces #detail-modal with another editor before save completes
      document.getElementById('detail-modal')!.innerHTML = '<div id="other-editor">Other</div>';
      resolveSave(true);
      await pendingSave;
      expect(closeSpy).not.toHaveBeenCalled();

      openMenstrualCycleEditor();
      const overlay = document.getElementById('modal-overlay')!;
      expect(overlay.classList.contains('show')).toBe(true);
      (document.getElementById('mc-period-start') as HTMLInputElement).value = '2026-09-12';
      (document.getElementById('mc-period-end') as HTMLInputElement).value = '2026-09-16';
      const pendingAdd = addPeriodEntry();
      // User closes the modal (Escape/backdrop removes .show without clearing #detail-modal) while save is pending
      overlay.classList.remove('show');
      resolveSave(true);
      await pendingAdd;
      expect(overlay.classList.contains('show')).toBe(false);

      // 4. Custom hormone reference override preserves cycle timing facts and scores against custom range
      state.profileSex = 'female';
      state.importedData = {
        ...state.importedData,
        entries: [{ date: '2026-09-10', markers: { 'hormones.estradiol': 400 }, context: { cyclePhase: 'follicular', cycleDay: 10, cyclePhaseSource: 'recorded' } }],
        refOverrides: { 'hormones.estradiol': { refMin: 100, refMax: 500 } },
        menstrualCycle: { cycleStatus: 'regular', periods: [{ startDate: '2026-09-01', endDate: '2026-09-05' }] },
        notes: [], supplements: [], customMarkers: {},
      } as unknown as typeof state.importedData;
      const active = dataModule.getActiveData();
      const e2 = active.categories.hormones?.markers.estradiol;
      expect(e2?.phaseRefRanges).toBeUndefined();
      expect(e2?.phaseLabels?.[0]).toBe('Follicular');
      expect(e2?.phaseCycleDays?.[0]).toBe(10);
      expect(e2?.phaseSources?.[0]).toBe('recorded');
      const mod = getInputProfileModifier(
        {
          dotKey: 'hormones.estradiol',
          label: 'Estradiol',
          value: 400,
          phaseLabel: 'Follicular',
          phaseRange: null,
          referenceRangeSource: 'custom',
          referenceRange: { min: 100, max: 500 },
          entryContext: { cyclePhase: 'follicular', cycleDay: 10 },
        },
        { key: 'estradiol', label: 'Estradiol', weight: 1, paths: ['hormones.estradiol'] },
        { sex: 'female', cycleStatus: 'regular' },
      );
      expect(mod.score).toBe(true);
      expect(mod.rangeOverride).toEqual({ min: 100, max: 500 });
    });
  });
});
