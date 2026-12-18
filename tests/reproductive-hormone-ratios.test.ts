import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { state } from '../js/state.js';
import { getActiveData, invalidateActiveDataCache } from '../js/data.js';
import { getEffectiveRangeForDate, getEffectiveRangeLabelForDate } from '../js/marker-analysis.js';
import { OPTIMAL_RANGES } from '../js/schema.js';
import { reconcileImportMarkerMappings } from '../js/pdf-import-marker-mapping.js';
import { annotateImportedRatioUnitConventions } from '../js/pdf-import-ratio-units.js';
import { repairProfileMarkerData } from '../js/profile-marker-migrations.js';
import { createLabContextDisclosure } from '../js/lab-context-disclosure.js';
import { invalidateLabContextCache, setGroupInAIContext, setInsightContextCardsEnabled } from '../js/lab-context-settings.js';

function resetState() {
  (state as { importedData: unknown }).importedData = {
    entries: [],
    biometrics: {},
    customMarkers: {},
    refOverrides: {},
    markerNotes: {},
    markerValueNotes: {},
    diagnoses: { conditions: [], flags: {} },
    menstrualCycle: null,
    contextSourceSettings: {},
  };
  state.profileSex = 'male';
  state.profileDob = '1990-01-01';
  state.unitSystem = 'EU';
  state.dateRange = 'all';
  state.rangeMode = 'reference';
  invalidateActiveDataCache();
}

describe('reproductive hormone calculated ratios and auto-calculated FAI', () => {
  const originalData = state.importedData;
  const originalSex = state.profileSex;
  const originalDob = state.profileDob;
  const originalUnits = state.unitSystem;
  const originalDateRange = state.dateRange;
  const originalRangeMode = state.rangeMode;

  beforeEach(() => {
    resetState();
  });

  afterEach(() => {
    setGroupInAIContext('Hormones', true);
    setInsightContextCardsEnabled(true);
    invalidateLabContextCache();
    state.importedData = originalData;
    state.profileSex = originalSex;
    state.profileDob = originalDob;
    state.unitSystem = originalUnits;
    state.dateRange = originalDateRange;
    state.rangeMode = originalRangeMode;
    invalidateActiveDataCache();
  });

  it('keeps all four new reproductive ratios contextual with no static optimal override', () => {
    for (const key of [
      'calculatedRatios.testosteroneEstradiolRatio',
      'calculatedRatios.lhFshRatio',
      'calculatedRatios.progesteroneEstradiolRatio',
      'calculatedRatios.testosteroneLhRatio',
    ]) {
      expect(OPTIMAL_RANGES[key]).toBeUndefined();
    }
  });

  it('computes T:E2, LH/FSH, P4:E2, T:LH, and FAI consistently across EU, ANZ, and US unit profiles', () => {
    state.profileSex = 'male';
    state.profileDob = '1990-01-01'; // age 36 on 2026-06-01
    state.importedData.entries = [
      {
        date: '2026-06-01',
        context: { sampleTime: '08:30' },
        markers: {
          'hormones.testosterone': 20, // nmol/L (576.36 ng/dL)
          'hormones.estradiol': 110, // pmol/L (29.964 pg/mL)
          'hormones.progesterone': 0.3, // nmol/L
          'hormones.lh': 4.0, // U/L (4.0 IU/L ANZ, 4.0 mIU/mL US)
          'hormones.fsh': 5.0, // U/L
          'hormones.shbg': 40, // nmol/L
        },
      },
    ];

    // EU (SI)
    state.unitSystem = 'EU';
    invalidateActiveDataCache();
    const euData = getActiveData();
    const euRatios = euData.categories.calculatedRatios!.markers;
    expect(euRatios.testosteroneEstradiolRatio!.values[0]).toBeCloseTo(181.818, 2);
    expect(euRatios.lhFshRatio!.values[0]).toBe(0.8);
    // Male profiles do not auto-calculate or display the female luteal P4:E2 ratio
    expect(euRatios.progesteroneEstradiolRatio!.values[0]).toBeNull();
    expect(euRatios.progesteroneEstradiolRatio!.hidden).toBe(true);
    expect(euRatios.testosteroneLhRatio!.values[0]).toBe(5);
    expect(euData.categories.hormones!.markers.fai!.values[0]).toBe(50);
    expect(getEffectiveRangeForDate(euRatios.testosteroneEstradiolRatio!, 0, 'reference')).toEqual({ min: 94.5, max: 283.6 });
    expect(getEffectiveRangeForDate(euRatios.testosteroneEstradiolRatio!, 0, 'optimal')).toEqual({ min: 113.4, max: 236.3 });
    expect(getEffectiveRangeForDate(euRatios.lhFshRatio!, 0, 'reference')).toEqual({ min: 0.5, max: 2.0 });
    expect(getEffectiveRangeForDate(euRatios.lhFshRatio!, 0, 'optimal')).toEqual({ min: 0.7, max: 1.5 });
    expect(getEffectiveRangeForDate(euRatios.testosteroneLhRatio!, 0, 'reference')).toEqual({ min: 2, max: 12 });
    expect(getEffectiveRangeForDate(euRatios.testosteroneLhRatio!, 0, 'optimal')).toEqual({ min: 3.5, max: 10 });

    // ANZ (RCPA SI — numerically matches EU)
    state.unitSystem = 'ANZ';
    invalidateActiveDataCache();
    const anzData = getActiveData();
    const anzRatios = anzData.categories.calculatedRatios!.markers;
    expect(anzRatios.testosteroneEstradiolRatio!.values[0]).toBeCloseTo(181.818, 2);
    expect(anzRatios.lhFshRatio!.values[0]).toBe(0.8);
    expect(anzRatios.progesteroneEstradiolRatio!.values[0]).toBeNull();
    expect(anzRatios.progesteroneEstradiolRatio!.hidden).toBe(true);
    expect(anzRatios.testosteroneLhRatio!.values[0]).toBe(5);
    expect(anzData.categories.hormones!.markers.fai!.values[0]).toBe(50);
    expect(getEffectiveRangeForDate(anzRatios.testosteroneEstradiolRatio!, 0, 'reference')).toEqual({ min: 94.5, max: 283.6 });

    // US (conventional)
    state.unitSystem = 'US';
    invalidateActiveDataCache();
    const usData = getActiveData();
    const usRatios = usData.categories.calculatedRatios!.markers;
    // 576.36 ng/dL / 29.964 pg/mL ≈ 19.235
    expect(usRatios.testosteroneEstradiolRatio!.values[0]).toBeCloseTo(19.235, 2);
    expect(usRatios.lhFshRatio!.values[0]).toBe(0.8);
    // 576.36 ng/dL / 4.0 mIU/mL = 144.09
    expect(usRatios.testosteroneLhRatio!.values[0]).toBeCloseTo(144.09, 2);
    expect(usData.categories.hormones!.markers.fai!.values[0]).toBe(50);
    // Ranges convert automatically to US conventional
    const usTE2Range = getEffectiveRangeForDate(usRatios.testosteroneEstradiolRatio!, 0, 'reference');
    expect(usTE2Range.min).toBeCloseTo(10, 1);
    expect(usTE2Range.max).toBeCloseTo(30, 1);
    const usTLhRange = getEffectiveRangeForDate(usRatios.testosteroneLhRatio!, 0, 'reference');
    expect(usTLhRange.min).toBeCloseTo(57.64, 1);
    expect(usTLhRange.max).toBeCloseTo(345.82, 1);
  });

  it('applies male age bands (under 18, 18–49, 50–69, 70+), morning draw timing, and TRT context', () => {
    state.profileSex = 'male';
    const baseMarkers = {
      'hormones.testosterone': 18,
      'hormones.estradiol': 100,
      'hormones.lh': 4.5,
      'hormones.fsh': 5.0,
      'hormones.progesterone': 0.3,
      'hormones.shbg': 36,
    };

    // Under 18 → suppressed
    state.profileDob = '2012-01-01';
    state.importedData.entries = [{ date: '2026-06-01', context: { sampleTime: '08:00' }, markers: baseMarkers }];
    invalidateActiveDataCache();
    let cr = getActiveData().categories.calculatedRatios!.markers;
    expect(getEffectiveRangeForDate(cr.testosteroneEstradiolRatio!, 0, 'reference')).toEqual({ min: null, max: null });
    expect(getEffectiveRangeLabelForDate(cr.testosteroneEstradiolRatio!, 0, 'reference')).toContain('18+');
    expect(getEffectiveRangeForDate(getActiveData().categories.hormones!.markers.fai!, 0, 'reference')).toEqual({ min: null, max: null });

    // Age 55 (50–69) → shifted age-adjusted floor
    state.profileDob = '1971-01-01';
    invalidateActiveDataCache();
    cr = getActiveData().categories.calculatedRatios!.markers;
    expect(getEffectiveRangeForDate(cr.testosteroneEstradiolRatio!, 0, 'reference')).toEqual({ min: 75.6, max: 283.6 });
    expect(getEffectiveRangeLabelForDate(cr.testosteroneEstradiolRatio!, 0, 'reference')).toContain('50–69');
    expect(getEffectiveRangeForDate(cr.testosteroneLhRatio!, 0, 'reference')).toEqual({ min: 1.5, max: 12 });

    // Age 74 (70+) → contextual
    state.profileDob = '1952-01-01';
    invalidateActiveDataCache();
    cr = getActiveData().categories.calculatedRatios!.markers;
    expect(getEffectiveRangeForDate(cr.testosteroneEstradiolRatio!, 0, 'reference')).toEqual({ min: null, max: null });
    expect(getEffectiveRangeLabelForDate(cr.testosteroneEstradiolRatio!, 0, 'reference')).toContain('70+');
    expect(getEffectiveRangeForDate(cr.testosteroneLhRatio!, 0, 'reference')).toEqual({ min: null, max: null });

    // Non-morning draw (14:30) in adult male → suppressed with timing note
    state.profileDob = '1990-01-01';
    state.importedData.entries = [{ date: '2026-06-01', context: { sampleTime: '14:30' }, markers: baseMarkers }];
    invalidateActiveDataCache();
    cr = getActiveData().categories.calculatedRatios!.markers;
    expect(getEffectiveRangeForDate(cr.testosteroneEstradiolRatio!, 0, 'reference')).toEqual({ min: null, max: null });
    expect(getEffectiveRangeLabelForDate(cr.testosteroneEstradiolRatio!, 0, 'reference')).toContain('Non-morning');
    expect(getEffectiveRangeForDate(cr.testosteroneLhRatio!, 0, 'reference')).toEqual({ min: null, max: null });
    // Male P4:E2 is suppressed/hidden; adult male LH/FSH has non-circadian adult guidance
    expect(cr.progesteroneEstradiolRatio!.values[0]).toBeNull();
    expect(cr.progesteroneEstradiolRatio!.hidden).toBe(true);
    expect(getEffectiveRangeForDate(cr.lhFshRatio!, 0, 'reference')).toEqual({ min: 0.5, max: 2.0 });
    expect(getEffectiveRangeForDate(cr.lhFshRatio!, 0, 'optimal')).toEqual({ min: 0.7, max: 1.5 });

    // Active TRT / hormoneTherapy suppresses endogenous guidance
    state.importedData.entries = [{ date: '2026-06-01', context: { sampleTime: '08:30', hormoneTherapy: true }, markers: baseMarkers }];
    invalidateActiveDataCache();
    cr = getActiveData().categories.calculatedRatios!.markers;
    expect(getEffectiveRangeForDate(cr.testosteroneEstradiolRatio!, 0, 'reference')).toEqual({ min: null, max: null });
    expect(getEffectiveRangeLabelForDate(cr.testosteroneEstradiolRatio!, 0, 'reference')).toContain('TRT');
    expect(getEffectiveRangeForDate(getActiveData().categories.hormones!.markers.fai!, 0, 'reference')).toEqual({ min: null, max: null });
  });

  it('applies female cycle-phase, postmenopause, contraception, and age rules accurately', () => {
    state.profileSex = 'female';
    state.profileDob = '1992-05-10';
    state.importedData.menstrualCycle = { cycleStatus: 'regular', cycleLength: 28, periodLength: 5, periods: [] };
    state.importedData.entries = [
      {
        date: '2026-03-04',
        context: { cyclePhase: 'follicular', cycleDay: 4 },
        markers: {
          'hormones.testosterone': 1.0,
          'hormones.estradiol': 200,
          'hormones.progesterone': 1.2,
          'hormones.lh': 6.0,
          'hormones.fsh': 5.0,
          'hormones.shbg': 50,
        },
      },
      {
        date: '2026-03-14',
        context: { cyclePhase: 'ovulatory', cycleDay: 14 },
        markers: {
          'hormones.testosterone': 1.2,
          'hormones.estradiol': 1000,
          'hormones.progesterone': 3.0,
          'hormones.lh': 36.0,
          'hormones.fsh': 10.0,
          'hormones.shbg': 50,
        },
      },
      {
        date: '2026-03-21',
        context: { cyclePhase: 'luteal', cycleDay: 21 },
        markers: {
          'hormones.testosterone': 1.0,
          'hormones.estradiol': 400,
          'hormones.progesterone': 40,
          'hormones.lh': 4.0,
          'hormones.fsh': 4.0,
          'hormones.shbg': 50,
        },
      },
    ];

    // Check SI / EU
    state.unitSystem = 'EU';
    invalidateActiveDataCache();
    let data = getActiveData();
    let cr = data.categories.calculatedRatios!.markers;

    // Draw 0 (follicular): LH/FSH gets 0.5–2.0 guidance and 0.5–1.5 optimal; P4:E2 and T:E2 stay contextual; T:LH hidden on female profiles
    expect(cr.lhFshRatio!.values[0]).toBe(1.2);
    expect(getEffectiveRangeForDate(cr.lhFshRatio!, 0, 'reference')).toEqual({ min: 0.5, max: 2.0 });
    expect(getEffectiveRangeForDate(cr.lhFshRatio!, 0, 'optimal')).toEqual({ min: 0.5, max: 1.5 });
    expect(cr.lhFshRatio!.phaseLabels?.[0]).toBe('Follicular');
    expect(getEffectiveRangeForDate(cr.progesteroneEstradiolRatio!, 0, 'reference')).toEqual({ min: null, max: null });
    expect(getEffectiveRangeLabelForDate(cr.progesteroneEstradiolRatio!, 0, 'reference')).toBe('Follicular phase context');
    expect(getEffectiveRangeForDate(cr.testosteroneEstradiolRatio!, 0, 'reference')).toEqual({ min: null, max: null });
    expect(cr.testosteroneEstradiolRatio!.phaseLabels?.[0]).toBe('Follicular');
    expect(cr.testosteroneLhRatio!.values[0]).toBeNull();
    expect(cr.testosteroneLhRatio!.hidden).toBe(true);
    // Female FAI auto-calculated = 100 * 1.0 / 50 = 2.0%
    expect(data.categories.hormones!.markers.fai!.values[0]).toBe(2);
    expect(getEffectiveRangeForDate(data.categories.hormones!.markers.fai!, 0, 'reference')).toEqual({ min: 0.5, max: 6.9 });

    // Draw 1 (ovulatory): LH/FSH surge suppresses follicular guidance
    expect(cr.lhFshRatio!.values[1]).toBe(3.6);
    expect(getEffectiveRangeForDate(cr.lhFshRatio!, 1, 'reference')).toEqual({ min: null, max: null });
    expect(getEffectiveRangeLabelForDate(cr.lhFshRatio!, 1, 'reference')).toContain('Ovulatory');

    // Draw 2 (luteal): P4:E2 = 40000/400 = 100 SI molar, gets 86.6–433.1 guidance and 129.9–346.4 optimal
    expect(cr.progesteroneEstradiolRatio!.values[2]).toBe(100);
    expect(getEffectiveRangeForDate(cr.progesteroneEstradiolRatio!, 2, 'reference')).toEqual({ min: 86.6, max: 433.1 });
    expect(getEffectiveRangeForDate(cr.progesteroneEstradiolRatio!, 2, 'optimal')).toEqual({ min: 129.9, max: 346.4 });
    expect(cr.progesteroneEstradiolRatio!.phaseLabels?.[2]).toBe('Luteal');

    // Check US conversion of luteal P4:E2 value and guidance (100 * 1.1546 ≈ 115.46; ref ≈ 100–500; opt ≈ 150–400)
    state.unitSystem = 'US';
    invalidateActiveDataCache();
    cr = getActiveData().categories.calculatedRatios!.markers;
    expect(cr.progesteroneEstradiolRatio!.values[2]).toBeCloseTo(115.46, 1);
    const usP4E2Range = getEffectiveRangeForDate(cr.progesteroneEstradiolRatio!, 2, 'reference');
    expect(usP4E2Range.min).toBeCloseTo(100, 0);
    expect(usP4E2Range.max).toBeCloseTo(500, 0);
    const usP4E2Opt = getEffectiveRangeForDate(cr.progesteroneEstradiolRatio!, 2, 'optimal');
    expect(usP4E2Opt.min).toBeCloseTo(150, 0);
    expect(usP4E2Opt.max).toBeCloseTo(400, 0);

    // Postmenopause suppresses cycling ranges
    state.unitSystem = 'EU';
    state.importedData.menstrualCycle = { cycleStatus: 'postmenopause', periods: [] };
    state.importedData.entries = [
      {
        date: '2026-04-01',
        markers: {
          'hormones.testosterone': 0.8,
          'hormones.estradiol': 40,
          'hormones.progesterone': 0.5,
          'hormones.lh': 32,
          'hormones.fsh': 68,
        },
      },
    ];
    invalidateActiveDataCache();
    cr = getActiveData().categories.calculatedRatios!.markers;
    expect(getEffectiveRangeForDate(cr.testosteroneEstradiolRatio!, 0, 'reference')).toEqual({ min: null, max: null });
    expect(getEffectiveRangeLabelForDate(cr.testosteroneEstradiolRatio!, 0, 'reference')).toBe('Postmenopause context');
    expect(getEffectiveRangeLabelForDate(cr.lhFshRatio!, 0, 'reference')).toBe('Postmenopause context');
    expect(getEffectiveRangeLabelForDate(cr.progesteroneEstradiolRatio!, 0, 'reference')).toBe('Postmenopause context');
  });

  it('suppresses guidance when sex is unset, prefers lab-reported FAI/LH:FSH, guards split collections, and respects AI disclosure', () => {
    state.profileSex = null;
    state.importedData.entries = [
      {
        date: '2026-05-01',
        markers: {
          'hormones.testosterone': 20,
          'hormones.estradiol': 100,
          'hormones.shbg': 40,
          'hormones.fai': 48.5, // lab-reported FAI wins over derived 50
          'hormones.lh': 4.0,
          'hormones.fsh': 2.0,
          'calculatedRatios.lhFshRatio': 1.98, // lab-reported unit-invariant LH/FSH wins
        },
      },
      {
        // Report-only T:E2 without components → visible, unverified convention suppresses guidance
        date: '2026-05-10',
        markers: {
          'calculatedRatios.testosteroneEstradiolRatio': 18.5,
        },
      },
      // Split-date separate collections must NOT combine across collections
      {
        date: '2026-05-20',
        panelId: 'panel-a',
        markers: { 'hormones.testosterone': 20 },
      },
      {
        date: '2026-05-20',
        panelId: 'panel-b',
        markers: { 'hormones.estradiol': 100, 'hormones.shbg': 40 },
      },
    ];
    invalidateActiveDataCache();
    const data = getActiveData();
    const cr = data.categories.calculatedRatios!.markers;

    expect(data.categories.hormones!.markers.fai!.values[0]).toBe(48.5);
    expect(cr.lhFshRatio!.values[0]).toBe(1.98);
    expect(getEffectiveRangeForDate(cr.testosteroneEstradiolRatio!, 0, 'reference')).toEqual({ min: null, max: null });
    expect(getEffectiveRangeLabelForDate(cr.testosteroneEstradiolRatio!, 0, 'reference')).toBe('Requires sex & age context');
    expect(getEffectiveRangeForDate(data.categories.hormones!.markers.fai!, 0, 'reference')).toEqual({ min: null, max: null });

    // Report-only T:E2 on draw 1
    expect(cr.testosteroneEstradiolRatio!.values[1]).toBe(18.5);
    expect(getEffectiveRangeLabelForDate(cr.testosteroneEstradiolRatio!, 1, 'reference')).toBe('Reported ratio convention unverified');

    // Split-date different collections on draw 2 → neither T:E2 nor FAI computed
    expect(cr.testosteroneEstradiolRatio!.values[2]).toBeNull();
    expect(data.categories.hormones!.markers.fai!.values[2]).toBeNull();

    // AI context disclosure: hiding hormones group withholds derived T:E2 and derived FAI
    state.profileSex = 'male';
    state.importedData.entries = [
      {
        date: '2026-06-01',
        markers: {
          'hormones.testosterone': 20,
          'hormones.estradiol': 100,
          'hormones.shbg': 40,
        },
      },
    ];
    setGroupInAIContext('Hormones', false);
    invalidateLabContextCache();
    invalidateActiveDataCache();
    const full = getActiveData();
    expect(full.categories.calculatedRatios!.markers.testosteroneEstradiolRatio!.values[0]).toBe(200);
    expect(full.categories.hormones!.markers.fai!.values[0]).toBe(50);
    const disclosed = createLabContextDisclosure().project(full);
    expect(disclosed.categories.calculatedRatios?.markers?.testosteroneEstradiolRatio?.values?.[0] ?? null).toBeNull();
    expect(disclosed.categories.hormones?.markers?.fai?.values?.[0] ?? null).toBeNull();
  });

  it('reconciles imported labels, annotates ratio unit conventions, and migrates legacy custom keys', () => {
    const imported = [
      { rawName: 'Testosterone/Estradiol Ratio', value: 18.5, unit: '', matched: false, mappedKey: null, suggestedKey: 'custom.te2' },
      { rawName: 'LH/FSH Ratio', value: 1.4, unit: '', matched: false, mappedKey: null, suggestedKey: 'custom.lhFsh' },
      { rawName: 'P4/E2 Ratio', value: 180, unit: '', matched: false, mappedKey: null, suggestedKey: 'custom.p4e2' },
      { rawName: 'T/LH Ratio', value: 5.2, unit: '', matched: false, mappedKey: null, suggestedKey: 'custom.tlh' },
    ];
    reconcileImportMarkerMappings(imported, { testType: 'blood' });
    expect(imported.map(m => m.mappedKey)).toEqual([
      'calculatedRatios.testosteroneEstradiolRatio',
      'calculatedRatios.lhFshRatio',
      'calculatedRatios.progesteroneEstradiolRatio',
      'calculatedRatios.testosteroneLhRatio',
    ]);

    const usPanel: Array<{ mappedKey: string; unit: string; ratioUnitConvention?: 'si' | 'conventional' | 'molar' | 'whole-urea' }> = [
      { mappedKey: 'hormones.testosterone', unit: 'ng/dL' },
      { mappedKey: 'hormones.estradiol', unit: 'pg/mL' },
      { mappedKey: 'hormones.lh', unit: 'mIU/mL' },
      { mappedKey: 'calculatedRatios.testosteroneEstradiolRatio', unit: '' },
      { mappedKey: 'calculatedRatios.testosteroneLhRatio', unit: '' },
    ];
    annotateImportedRatioUnitConventions(usPanel);
    expect(usPanel[3]!.ratioUnitConvention).toBe('conventional');
    expect(usPanel[4]!.ratioUnitConvention).toBe('conventional');

    // Ambiguous SI nmol/L + pmol/L T:E2 stays unannotated (not guessed)
    const siPanel: Array<{ mappedKey: string; unit: string; ratioUnitConvention?: 'si' | 'conventional' | 'molar' | 'whole-urea' }> = [
      { mappedKey: 'hormones.testosterone', unit: 'nmol/L' },
      { mappedKey: 'hormones.estradiol', unit: 'pmol/L' },
      { mappedKey: 'hormones.lh', unit: 'IU/L' },
      { mappedKey: 'calculatedRatios.testosteroneEstradiolRatio', unit: '' },
      { mappedKey: 'calculatedRatios.testosteroneLhRatio', unit: '' },
    ];
    annotateImportedRatioUnitConventions(siPanel);
    expect(siPanel[3]!.ratioUnitConvention).toBeUndefined();
    expect(siPanel[4]!.ratioUnitConvention).toBe('si');

    // Legacy custom ratio migration: unit-invariant LH/FSH migrates cleanly,
    // while unit-ambiguous saved T:E2 stays custom so its saved value is not rescaled.
    const legacyProfile: {
      entries: Array<{ date: string; markers: Record<string, number> }>;
      customMarkers: Record<string, { name: string; unit: string }>;
      refOverrides: Record<string, unknown>;
      markerNotes: Record<string, unknown>;
      markerValueNotes: Record<string, unknown>;
    } = {
      entries: [{ date: '2026-01-15', markers: { 'custom.lhFshRatio': 1.5, 'custom.te2Ratio': 18 } }],
      customMarkers: {
        'custom.lhFshRatio': { name: 'LH/FSH Ratio', unit: '' },
        'custom.te2Ratio': { name: 'T/E2 Ratio', unit: '' },
      },
      refOverrides: {},
      markerNotes: {},
      markerValueNotes: {},
    };
    repairProfileMarkerData(legacyProfile as never);
    expect(legacyProfile.entries[0]!.markers['calculatedRatios.lhFshRatio']).toBe(1.5);
    expect(legacyProfile.entries[0]!.markers['custom.te2Ratio']).toBe(18);
    expect(legacyProfile.entries[0]!.markers['calculatedRatios.testosteroneEstradiolRatio']).toBeUndefined();
    expect(legacyProfile.customMarkers['custom.te2Ratio']).toEqual({ name: 'T/E2 Ratio', unit: '' });
  });

  it('preserves unverified report-only ratios across US mode, requires DOB before adult ranges, and withholds cycle-derived guidance from AI when Insight Context Cards are disabled', () => {
    // 1. Report-only T:E2 (unknown convention) must NOT be rescaled in US mode,
    //    while component-computed draw on the same marker converts normally.
    state.profileSex = 'male';
    state.profileDob = '1990-01-01';
    state.importedData.entries = [
      {
        date: '2026-05-01',
        context: { sampleTime: '08:30' },
        markers: { 'hormones.testosterone': 20, 'hormones.estradiol': 110 },
      },
      {
        date: '2026-05-15',
        markers: { 'calculatedRatios.testosteroneEstradiolRatio': 18.5 },
      },
      {
        // Manually entered T:LH (144.09 US → stored as 5 SI) must convert back to 144.09 in US mode
        date: '2026-05-20',
        markers: { 'calculatedRatios.testosteroneLhRatio': 5 },
        markerSources: { 'calculatedRatios.testosteroneLhRatio': { file: null, at: 1700000000000 } },
      },
      {
        // Manually edited imported T:E2 (stored canonical SI) must also convert normally in US mode
        date: '2026-05-25',
        markers: { 'calculatedRatios.testosteroneEstradiolRatio': 180 },
        markerSources: {
          'calculatedRatios.testosteroneEstradiolRatio': {
            file: 'report.pdf',
            snapshotId: 'snap_1',
            at: 1700000000001,
            manuallyEdited: true,
          },
        },
      },
      {
        // Imported report-only T:LH with verified convention (converted to canonical SI on import)
        date: '2026-05-28',
        markers: { 'calculatedRatios.testosteroneLhRatio': 5 },
        markerSources: {
          'calculatedRatios.testosteroneLhRatio': {
            file: 'report.pdf',
            snapshotId: 'snap_2',
            at: 1700000000002,
            ratioConventionVerified: true,
          },
        },
      },
    ];
    state.unitSystem = 'US';
    invalidateActiveDataCache();
    let cr = getActiveData().categories.calculatedRatios!.markers;
    expect(cr.testosteroneEstradiolRatio!.values[0]).toBeCloseTo(19.235, 2);
    expect(cr.testosteroneEstradiolRatio!.values[1]).toBe(18.5);
    expect(getEffectiveRangeForDate(cr.testosteroneEstradiolRatio!, 1, 'reference')).toEqual({ min: null, max: null });
    expect(getEffectiveRangeLabelForDate(cr.testosteroneEstradiolRatio!, 1, 'reference')).toBe('Reported ratio convention unverified');
    expect(cr.testosteroneLhRatio!.values[2]).toBeCloseTo(144.09, 2);
    expect(getEffectiveRangeForDate(cr.testosteroneLhRatio!, 2, 'reference').min).toBeCloseTo(57.64, 1);
    expect(cr.testosteroneEstradiolRatio!.values[3]).toBeCloseTo(19.04, 1);
    expect(cr.testosteroneLhRatio!.values[4]).toBeCloseTo(144.09, 2);

    // 1b. Split-panel date: direct manual ratio uses its own panel's timing / therapy / cycle context
    //     rather than borrowing another panel's component hormone context.
    state.unitSystem = 'EU';
    state.profileSex = 'male';
    state.profileDob = '1990-01-01';
    state.importedData.entries = [
      {
        date: '2026-05-29',
        panelId: 'morning-t',
        context: { sampleTime: '08:30' },
        markers: { 'hormones.testosterone': 20 },
      },
      {
        date: '2026-05-29',
        panelId: 'afternoon-te2',
        context: { sampleTime: '14:30' },
        markers: { 'calculatedRatios.testosteroneEstradiolRatio': 180 },
        markerSources: { 'calculatedRatios.testosteroneEstradiolRatio': { file: null, at: 1700000000003 } },
      },
      {
        date: '2026-05-30',
        panelId: 'baseline-t',
        context: { sampleTime: '08:30' },
        markers: { 'hormones.testosterone': 20 },
      },
      {
        date: '2026-05-30',
        panelId: 'trt-te2',
        context: { sampleTime: '08:30', hormoneTherapy: true },
        markers: { 'calculatedRatios.testosteroneEstradiolRatio': 180 },
        markerSources: { 'calculatedRatios.testosteroneEstradiolRatio': { file: null, at: 1700000000004 } },
      },
    ];
    invalidateActiveDataCache();
    cr = getActiveData().categories.calculatedRatios!.markers;
    expect(getEffectiveRangeForDate(cr.testosteroneEstradiolRatio!, 0, 'reference')).toEqual({ min: null, max: null });
    expect(getEffectiveRangeLabelForDate(cr.testosteroneEstradiolRatio!, 0, 'reference')).toBe('Non-morning sample');
    expect(getEffectiveRangeForDate(cr.testosteroneEstradiolRatio!, 1, 'reference')).toEqual({ min: null, max: null });
    expect(getEffectiveRangeLabelForDate(cr.testosteroneEstradiolRatio!, 1, 'reference')).toBe('Hormone therapy / TRT context');

    state.profileSex = 'female';
    state.profileDob = '1992-05-10';
    state.importedData.menstrualCycle = { cycleStatus: 'regular', periods: [] };
    state.importedData.entries = [
      {
        date: '2026-05-31',
        panelId: 'follicular-panel',
        context: { cyclePhase: 'follicular', cycleDay: 4 },
        markers: { 'hormones.lh': 5, 'hormones.fsh': 5 },
      },
      {
        date: '2026-05-31',
        panelId: 'ovulatory-lhfsh',
        context: { cyclePhase: 'ovulatory', cycleDay: 14 },
        markers: { 'calculatedRatios.lhFshRatio': 3.5 },
        markerSources: { 'calculatedRatios.lhFshRatio': { file: null, at: 1700000000005 } },
      },
    ];
    invalidateActiveDataCache();
    cr = getActiveData().categories.calculatedRatios!.markers;
    expect(getEffectiveRangeForDate(cr.lhFshRatio!, 0, 'reference')).toEqual({ min: null, max: null });
    expect(getEffectiveRangeLabelForDate(cr.lhFshRatio!, 0, 'reference')).toBe('Ovulatory surge context');

    // 2. Missing DOB must remain unrated (never fall through into 18–49 adult bands).
    state.unitSystem = 'EU';
    state.profileSex = 'male';
    state.profileDob = null;
    state.importedData.entries = [
      {
        date: '2026-06-01',
        context: { sampleTime: '08:30' },
        markers: {
          'hormones.testosterone': 20,
          'hormones.estradiol': 110,
          'hormones.lh': 4.0,
          'hormones.cortisol': 400,
          'hormones.dht': 2.0,
          'hematology.hematocrit': 45,
          'proteins.totalProtein': 72,
        },
      },
    ];
    invalidateActiveDataCache();
    cr = getActiveData().categories.calculatedRatios!.markers;
    for (const key of ['testosteroneEstradiolRatio', 'testosteroneLhRatio', 'testosteroneCortisolRatio', 'testosteroneDhtRatio', 'estimatedWholeBloodViscosity'] as const) {
      expect(getEffectiveRangeForDate(cr[key]!, 0, 'reference')).toEqual({ min: null, max: null });
      expect(getEffectiveRangeLabelForDate(cr[key]!, 0, 'reference')).toContain('date of birth');
    }

    // 3. Turning off Insight Context Cards strips cycle-derived contextRefRanges/contextRangeLabels
    //    (including canonicalScoring) from AI projections even on single-collection dates.
    state.profileSex = 'female';
    state.profileDob = '1992-05-10';
    state.importedData.menstrualCycle = {
      cycleStatus: 'regular',
      cycleLength: 28,
      periodLength: 5,
      periods: [{ startDate: '2026-03-01', endDate: '2026-03-05' }],
    };
    state.importedData.entries = [
      {
        date: '2026-03-21', // cycle day 21 → predicted luteal
        markers: {
          'hormones.testosterone': 1.0,
          'hormones.estradiol': 400,
          'hormones.progesterone': 40,
          'hormones.lh': 4.0,
          'hormones.fsh': 4.0,
        },
      },
    ];
    state.unitSystem = 'US';
    invalidateActiveDataCache();
    const uiData = getActiveData();
    expect(uiData.categories.calculatedRatios!.markers.progesteroneEstradiolRatio!.contextRangeLabels?.[0]).toBe('Luteal phase guidance');
    expect(uiData.categories.calculatedRatios!.markers.testosteroneEstradiolRatio!.contextRangeLabels?.[0]).toBe('Luteal phase context');

    setInsightContextCardsEnabled(false);
    invalidateLabContextCache();
    const aiData = createLabContextDisclosure().project(uiData);
    for (const key of ['progesteroneEstradiolRatio', 'testosteroneEstradiolRatio', 'lhFshRatio'] as const) {
      const aiMarker = aiData.categories.calculatedRatios!.markers[key]!;
      expect(aiMarker.values[0]).not.toBeNull();
      expect(aiMarker.phaseLabels?.[0] ?? null).toBeNull();
      expect(aiMarker.contextRefRanges?.[0] ?? null).toBeNull();
      expect(aiMarker.contextRangeLabels?.[0] ?? null).toBeNull();
      const canonical = aiMarker.canonicalScoring as { contextRefRanges?: unknown[]; contextRangeLabels?: unknown[] } | undefined;
      if (canonical?.contextRefRanges) expect(canonical.contextRefRanges[0]).toBeNull();
      if (canonical?.contextRangeLabels) expect(canonical.contextRangeLabels[0]).toBeNull();
    }

    // 4. Turning off Insight Context Cards also withholds hormone-therapy / contraception
    //    labels from BOTH male TRT ratios (diagnoses flag) AND female FAI (cycle contraceptive).
    setInsightContextCardsEnabled(true);
    invalidateLabContextCache();
    state.profileSex = 'male';
    state.profileDob = '1990-01-01';
    state.unitSystem = 'EU';
    state.importedData.diagnoses = { conditions: [], flags: { hormoneTherapy: true } };
    state.importedData.menstrualCycle = null;
    state.importedData.entries = [
      {
        date: '2026-06-01',
        context: { sampleTime: '08:30' },
        markers: {
          'hormones.testosterone': 24,
          'hormones.estradiol': 120,
          'hormones.lh': 0.5,
          'hormones.cortisol': 380,
          'hormones.dheaS': 6.0,
          'hormones.dht': 2.0,
          'hormones.shbg': 30,
        },
      },
    ];
    invalidateActiveDataCache();
    const trtUi = getActiveData();
    expect(trtUi.categories.calculatedRatios!.markers.testosteroneEstradiolRatio!.contextRangeLabels?.[0]).toBe('Hormone therapy / TRT context');
    expect(trtUi.categories.hormones!.markers.fai!.contextRangeLabels?.[0]).toBe('Hormone therapy / TRT context');

    setInsightContextCardsEnabled(false);
    invalidateLabContextCache();
    const trtAi = createLabContextDisclosure().project(trtUi);
    for (const key of ['testosteroneEstradiolRatio', 'testosteroneLhRatio', 'testosteroneCortisolRatio', 'dheaSCortisolRatio', 'testosteroneDhtRatio'] as const) {
      expect(trtAi.categories.calculatedRatios!.markers[key]!.contextRangeLabels?.[0] ?? null).toBeNull();
      expect(trtAi.categories.calculatedRatios!.markers[key]!.contextRefRanges?.[0] ?? null).toBeNull();
    }
    expect(trtAi.categories.hormones!.markers.fai!.contextRangeLabels?.[0] ?? null).toBeNull();
    expect(trtAi.categories.hormones!.markers.fai!.contextRefRanges?.[0] ?? null).toBeNull();

    // Female cycle-card contraceptive on FAI
    setInsightContextCardsEnabled(true);
    invalidateLabContextCache();
    state.profileSex = 'female';
    state.importedData.diagnoses = { conditions: [], flags: {} };
    state.importedData.menstrualCycle = { cycleStatus: 'regular', contraceptive: 'combined pill', periods: [] };
    state.importedData.entries = [
      {
        date: '2026-06-01',
        markers: { 'hormones.testosterone': 1.0, 'hormones.shbg': 80, 'hormones.estradiol': 150 },
      },
    ];
    invalidateActiveDataCache();
    const contraUi = getActiveData();
    expect(contraUi.categories.hormones!.markers.fai!.contextRangeLabels?.[0]).toBe('Hormone therapy / contraception context');
    setInsightContextCardsEnabled(false);
    invalidateLabContextCache();
    const contraAi = createLabContextDisclosure().project(contraUi);
    expect(contraAi.categories.hormones!.markers.fai!.contextRangeLabels?.[0] ?? null).toBeNull();
    expect(contraAi.categories.hormones!.markers.fai!.contextRefRanges?.[0] ?? null).toBeNull();
    expect(contraAi.categories.calculatedRatios!.markers.testosteroneEstradiolRatio!.contextRangeLabels?.[0] ?? null).toBeNull();
  });

  it('computes T:C, DHEA-S/Cortisol, T:DHT, and de Simone WBV with morning/age/sex/domain context across EU, ANZ, and US', () => {
    state.profileSex = 'male';
    state.profileDob = '1990-01-01'; // age 36 on 2026-06-01
    state.importedData.entries = [
      {
        date: '2026-06-01',
        context: { sampleTime: '08:30' },
        markers: {
          'hormones.testosterone': 20, // nmol/L (576.36 ng/dL)
          'hormones.cortisol': 400, // nmol/L (14.50 µg/dL)
          'hormones.dheaS': 6.0, // µmol/L (221.22 µg/dL)
          'hormones.dht': 2.0, // nmol/L (58.088 ng/dL)
          'hormones.pregnenolone': 3.0, // nmol/L (94.944 ng/dL)
          'hormones.inhibinB': 180, // ng/L (= 180 pg/mL)
          'proteins.lbp': 6.5, // mg/L (= 6.5 µg/mL)
          'hematology.hematocrit': 45, // %
          'proteins.totalProtein': 72, // g/L (7.2 g/dL)
        },
      },
      {
        // Missing sampleTime on draw 1 → T:C and DHEA-S/Cortisol require morning time; WBV outside validated Hct domain
        date: '2026-06-15',
        markers: {
          'hormones.testosterone': 18,
          'hormones.cortisol': 350,
          'hormones.dheaS': 5.5,
          'hematology.hematocrit': 56, // > 53% validated upper bound
          'proteins.totalProtein': 72,
        },
      },
      {
        // Report-only WBV without components → unverified shear rate
        date: '2026-06-20',
        markers: {
          'calculatedRatios.estimatedWholeBloodViscosity': 16.5,
        },
      },
    ];

    // EU (SI)
    state.unitSystem = 'EU';
    invalidateActiveDataCache();
    const euData = getActiveData();
    const euCr = euData.categories.calculatedRatios!.markers;
    expect(euCr.testosteroneCortisolRatio!.values[0]).toBe(0.05);
    expect(euCr.dheaSCortisolRatio!.values[0]).toBe(15);
    expect(euCr.testosteroneDhtRatio!.values[0]).toBe(10);
    // WBV = (0.12 * 45) + (0.17 * 7.2) - 2.07 = 5.4 + 1.224 - 2.07 = 4.554 → 4.55 cP
    expect(euCr.estimatedWholeBloodViscosity!.values[0]).toBe(4.55);
    expect(getEffectiveRangeForDate(euCr.testosteroneCortisolRatio!, 0, 'reference')).toEqual({ min: 0.025, max: 0.12 });
    expect(getEffectiveRangeForDate(euCr.testosteroneDhtRatio!, 0, 'reference')).toEqual({ min: 7, max: 20 });
    expect(getEffectiveRangeForDate(euCr.estimatedWholeBloodViscosity!, 0, 'reference')).toEqual({ min: 3.6, max: 5.2 });
    // Draw 1 missing sampleTime still provides morning-assumed wellness bands; Hct 56 suppresses WBV guidance
    expect(getEffectiveRangeForDate(euCr.testosteroneCortisolRatio!, 1, 'reference')).toEqual({ min: 0.025, max: 0.12 });
    expect(getEffectiveRangeLabelForDate(euCr.testosteroneCortisolRatio!, 1, 'reference')).toContain('Morning assumed');
    expect(getEffectiveRangeForDate(euCr.dheaSCortisolRatio!, 1, 'reference')).toEqual({ min: 10, max: 40 });
    expect(getEffectiveRangeLabelForDate(euCr.dheaSCortisolRatio!, 1, 'reference')).toContain('Morning assumed');
    expect(getEffectiveRangeForDate(euCr.estimatedWholeBloodViscosity!, 1, 'reference')).toEqual({ min: null, max: null });
    expect(getEffectiveRangeLabelForDate(euCr.estimatedWholeBloodViscosity!, 1, 'reference')).toBe('Outside validated input range');
    // Draw 2 report-only WBV
    expect(euCr.estimatedWholeBloodViscosity!.values[2]).toBe(16.5);
    expect(getEffectiveRangeLabelForDate(euCr.estimatedWholeBloodViscosity!, 2, 'reference')).toBe('Reported ratio convention unverified');

    // ANZ (RCPA SI)
    state.unitSystem = 'ANZ';
    invalidateActiveDataCache();
    const anzData = getActiveData();
    expect(anzData.categories.hormones!.markers.pregnenolone!.unit).toBe('nmol/L');
    expect(anzData.categories.hormones!.markers.inhibinB!.unit).toBe('ng/L');
    expect(anzData.categories.proteins!.markers.lbp!.unit).toBe('mg/L');
    expect(anzData.categories.calculatedRatios!.markers.testosteroneCortisolRatio!.values[0]).toBe(0.05);
    expect(anzData.categories.calculatedRatios!.markers.estimatedWholeBloodViscosity!.values[0]).toBe(4.55);

    // US (conventional)
    state.unitSystem = 'US';
    invalidateActiveDataCache();
    const usData = getActiveData();
    const usCr = usData.categories.calculatedRatios!.markers;
    expect(usData.categories.hormones!.markers.pregnenolone!.values[0]).toBeCloseTo(94.944, 1);
    expect(usData.categories.hormones!.markers.inhibinB!.unit).toBe('pg/ml');
    expect(usData.categories.proteins!.markers.lbp!.unit).toBe('µg/ml');
    // T:C = 576.36 / 14.50 ≈ 39.75
    expect(usCr.testosteroneCortisolRatio!.values[0]).toBeCloseTo(39.75, 1);
    // DHEA-S/Cortisol = 221.22 / 14.50 ≈ 15.26
    expect(usCr.dheaSCortisolRatio!.values[0]).toBeCloseTo(15.26, 1);
    // T:DHT = 576.36 / 58.088 ≈ 9.92
    expect(usCr.testosteroneDhtRatio!.values[0]).toBeCloseTo(9.92, 1);
    // WBV stays in cP
    expect(usCr.estimatedWholeBloodViscosity!.values[0]).toBe(4.55);

    // Import reconciliation for new markers and ratios
    const batch = [
      { rawName: 'Pregnenolone', value: 95, unit: 'ng/dL', matched: false, mappedKey: null, suggestedKey: 'custom.preg' },
      { rawName: 'Inhibin B', value: 180, unit: 'pg/mL', matched: false, mappedKey: null, suggestedKey: 'custom.inhb' },
      { rawName: 'Lipopolysaccharide-Binding Protein', value: 7.2, unit: 'µg/mL', matched: false, mappedKey: null, suggestedKey: 'custom.lbp' },
      { rawName: 'Testosterone/Cortisol Ratio', value: 39, unit: '', matched: false, mappedKey: null, suggestedKey: 'custom.tc' },
      { rawName: 'DHEA-S/Cortisol Ratio', value: 15, unit: '', matched: false, mappedKey: null, suggestedKey: 'custom.dc' },
      { rawName: 'Testosterone/DHT Ratio', value: 10, unit: '', matched: false, mappedKey: null, suggestedKey: 'custom.tdht' },
      { rawName: 'Whole Blood Viscosity', value: 4.5, unit: 'cP', matched: false, mappedKey: null, suggestedKey: 'custom.wbv' },
    ];
    reconcileImportMarkerMappings(batch, { testType: 'blood' });
    expect(batch.map(m => m.mappedKey)).toEqual([
      'hormones.pregnenolone',
      'hormones.inhibinB',
      'proteins.lbp',
      'calculatedRatios.testosteroneCortisolRatio',
      'calculatedRatios.dheaSCortisolRatio',
      'calculatedRatios.testosteroneDhtRatio',
      'calculatedRatios.estimatedWholeBloodViscosity',
    ]);
  });

  it('provides contextual reference and optimal ranges for DHEA-S:Cortisol, LMR, Biological Age, and preserves direct sex-restricted reports', () => {
    // Adult male 18–49 with morning draw, LMR inputs, Biological Age inputs, and a directly reported P4:E2
    state.profileSex = 'male';
    state.profileDob = '1980-06-15'; // age 45.0 on 2025-06-15
    state.unitSystem = 'EU';
    state.importedData.entries = [
      {
        date: '2025-06-15',
        context: { sampleTime: '08:15' },
        markers: {
          'hormones.dheaS': 8.0,
          'hormones.cortisol': 400,
          'hormones.testosterone': 20,
          'hormones.dht': 2.0,
          'hormones.lh': 4.0,
          'hormones.fsh': 4.0,
          'hematology.hematocrit': 45,
          'proteins.totalProtein': 72,
          'differential.lymphocytes': 2.0,
          'differential.monocytes': 0.5,
          'hematology.platelets': 230,
          'proteins.albumin': 45, 'biochemistry.creatinine': 80, 'biochemistry.glucose': 5.5,
          'proteins.hsCRP': 1.5, 'differential.lymphocytesPct': 0.30, 'hematology.mcv': 90,
          'hematology.rdwcv': 13.0, 'biochemistry.alp': 1.2, 'hematology.wbc': 6.5,
          'biochemistry.urea': 5.5, 'lipids.cholesterol': 5.2, 'biochemistry.cystatinC': 0.9,
          'diabetes.hba1c': 36, 'biochemistry.ggt': 0.5, 'hematology.rbc': 4.8,
          'differential.neutrophils': 4.0, 'biochemistry.alt': 0.4, 'hormones.shbg': 40,
          'vitamins.vitaminD': 60, 'hematology.mch': 31.0, 'lipids.apoAI': 1.5,
          'calculatedRatios.progesteroneEstradiolRatio': 12.5,
        },
        markerSources: {
          'calculatedRatios.progesteroneEstradiolRatio': { file: 'lab.pdf', at: 1700000000000, snapshotId: 's1', ratioConventionVerified: true },
        },
      },
    ];
    invalidateActiveDataCache();
    let cr = getActiveData().categories.calculatedRatios!.markers;

    // Directly reported P4:E2 on male profile is preserved (not hidden) and unrated
    expect(cr.progesteroneEstradiolRatio!.values[0]).toBe(12.5);
    expect(cr.progesteroneEstradiolRatio!.hidden).toBeUndefined();
    expect(getEffectiveRangeForDate(cr.progesteroneEstradiolRatio!, 0, 'reference')).toEqual({ min: null, max: null });
    expect(getEffectiveRangeLabelForDate(cr.progesteroneEstradiolRatio!, 0, 'reference')).toBe('Female luteal metric');

    // DHEA-S:Cortisol morning adult male 18–49 bands
    expect(cr.dheaSCortisolRatio!.values[0]).toBe(20);
    expect(getEffectiveRangeForDate(cr.dheaSCortisolRatio!, 0, 'reference')).toEqual({ min: 10, max: 40 });
    expect(getEffectiveRangeForDate(cr.dheaSCortisolRatio!, 0, 'optimal')).toEqual({ min: 15, max: 35 });

    // T:C, T:DHT, WBV optimal bands
    expect(getEffectiveRangeForDate(cr.testosteroneCortisolRatio!, 0, 'optimal')).toEqual({ min: 0.04, max: 0.09 });
    expect(getEffectiveRangeForDate(cr.testosteroneDhtRatio!, 0, 'optimal')).toEqual({ min: 10, max: 16 });
    expect(getEffectiveRangeForDate(cr.estimatedWholeBloodViscosity!, 0, 'optimal')).toEqual({ min: 3.8, max: 4.6 });

    // LMR sex-aware population & optimal bands
    expect(cr.lmr!.values[0]).toBe(4);
    expect(getEffectiveRangeForDate(cr.lmr!, 0, 'reference')).toEqual({ min: 2.0, max: 7.1 });
    expect(getEffectiveRangeForDate(cr.lmr!, 0, 'optimal')).toEqual({ min: 3.5, max: 6.5 });

    // Biological Age anchored to chronological age (45.0y on 2025-06-15)
    expect(cr.biologicalAge!.values[0]).toBe(41.3);
    expect(getEffectiveRangeForDate(cr.biologicalAge!, 0, 'reference')).toEqual({ min: null, max: 47 });
    expect(getEffectiveRangeForDate(cr.biologicalAge!, 0, 'optimal')).toEqual({ min: null, max: 45 });

    // Postmenopausal female 50–69 gets female adrenal DHEA-S:Cortisol, T:C, T:DHT, and LMR/MLR/PLR/LDL:HDL/A:G optimal bands
    state.profileSex = 'female';
    state.profileDob = '1965-06-15'; // age 60 on 2025-06-15
    state.importedData.menstrualCycle = { cycleStatus: 'postmenopause', periods: [] };
    state.importedData.entries[0]!.markers['lipids.ldl'] = 2.4;
    state.importedData.entries[0]!.markers['lipids.hdl'] = 1.6;
    invalidateActiveDataCache();
    cr = getActiveData().categories.calculatedRatios!.markers;
    expect(getEffectiveRangeForDate(cr.dheaSCortisolRatio!, 0, 'reference')).toEqual({ min: 4, max: 20 });
    expect(getEffectiveRangeForDate(cr.dheaSCortisolRatio!, 0, 'optimal')).toEqual({ min: 8, max: 18 });
    expect(getEffectiveRangeForDate(cr.testosteroneCortisolRatio!, 0, 'reference')).toEqual({ min: 0.0012, max: 0.008 });
    expect(getEffectiveRangeForDate(cr.testosteroneCortisolRatio!, 0, 'optimal')).toEqual({ min: 0.002, max: 0.0055 });
    expect(getEffectiveRangeForDate(cr.testosteroneDhtRatio!, 0, 'reference')).toEqual({ min: 1.5, max: 6.0 });
    expect(getEffectiveRangeForDate(cr.testosteroneDhtRatio!, 0, 'optimal')).toEqual({ min: 2.0, max: 4.5 });
    expect(getEffectiveRangeForDate(cr.lmr!, 0, 'reference')).toEqual({ min: 2.1, max: 8.3 });
    expect(getEffectiveRangeForDate(cr.lmr!, 0, 'optimal')).toEqual({ min: 3.8, max: 7.5 });
    expect(getEffectiveRangeForDate(cr.mlr!, 0, 'optimal')).toEqual({ min: 0.13, max: 0.26 });
    expect(getEffectiveRangeForDate(cr.plr!, 0, 'optimal')).toEqual({ min: 80, max: 150 });
    expect(getEffectiveRangeForDate(cr.ldlHdlRatio!, 0, 'optimal')).toEqual({ min: 0, max: 1.5 });
    expect(getEffectiveRangeForDate(cr.albuminGlobulinRatio!, 0, 'optimal')).toEqual({ min: 1.4, max: 2.2 });

    // Explicit non-morning sample still suppresses T:C and DHEA-S:Cortisol
    state.importedData.entries[0]!.context = { sampleTime: '15:00' };
    invalidateActiveDataCache();
    cr = getActiveData().categories.calculatedRatios!.markers;
    expect(getEffectiveRangeForDate(cr.dheaSCortisolRatio!, 0, 'optimal')).toEqual({ min: null, max: null });
    expect(getEffectiveRangeLabelForDate(cr.dheaSCortisolRatio!, 0, 'reference')).toBe('Non-morning sample');
    expect(getEffectiveRangeLabelForDate(cr.testosteroneCortisolRatio!, 0, 'reference')).toBe('Non-morning sample');
    state.importedData.entries[0]!.context = { sampleTime: '08:15' };

    // Missing DOB withholds adult LMR ranges and adult optimal targets for MLR, PLR, LDL/HDL, and A/G
    state.profileDob = null;
    invalidateActiveDataCache();
    cr = getActiveData().categories.calculatedRatios!.markers;
    expect(getEffectiveRangeForDate(cr.lmr!, 0, 'reference')).toEqual({ min: null, max: null });
    expect(getEffectiveRangeForDate(cr.lmr!, 0, 'optimal')).toEqual({ min: null, max: null });
    expect(getEffectiveRangeLabelForDate(cr.lmr!, 0, 'reference')).toBe('Requires date of birth');
    expect(cr.mlr!.contextOptimalRanges).toBeUndefined();
    expect(cr.plr!.contextOptimalRanges).toBeUndefined();
    expect(cr.ldlHdlRatio!.contextOptimalRanges).toBeUndefined();
    expect(cr.albuminGlobulinRatio!.contextOptimalRanges).toBeUndefined();
    state.profileDob = '1965-06-15';

    // US mode converts DHEA-S:Cortisol optimal range automatically
    state.unitSystem = 'US';
    invalidateActiveDataCache();
    cr = getActiveData().categories.calculatedRatios!.markers;
    const usDheaOpt = getEffectiveRangeForDate(cr.dheaSCortisolRatio!, 0, 'optimal');
    expect(usDheaOpt.min).toBeCloseTo(8 * 1.0171, 1);
    expect(usDheaOpt.max).toBeCloseTo(18 * 1.0171, 1);
  });
});
