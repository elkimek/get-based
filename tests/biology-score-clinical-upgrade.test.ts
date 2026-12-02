import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { computeBiologyScores } from '../js/biology-score-compute.js';
import { corePointImpacts, scoreAgainstRange } from '../js/biology-score-engine.js';
import { getBiologyProfileContext } from '../js/profile-context.js';
import { buildBiologyScoresAIContext } from '../js/biology-score-ai-context.js';
import { projectBiologyCoherence, projectBiologyDashboardCoherence } from '../js/biology-overview-presentation.js';
import { biologyScoreSentence } from '../js/biology-card-presentation.js';
import { projectBiologyMarkerSections } from '../js/biology-reading-presentation.js';
import { getScoreAIMaterialKey, getScoreAIRefreshReason } from '../js/biology-score-sections.js';
import { getActiveData, invalidateActiveDataCache } from '../js/data.js';
import { parseBatch } from '../js/biology-score-ai-protocol.js';
import type { BiologyRenderScore } from '../js/biology-score-render.js';
import { MARKER_SCHEMA } from '../js/schema.js';
import { state } from '../js/state.js';

interface FixtureMarker { values: number[]; name?: string; [key: string]: unknown }
interface FixtureData { dates: string[]; categories: Record<string, { markers: Record<string, FixtureMarker> }>; entryContextByDate?: Record<string, { fasting?: boolean; sampleTime?: string }> }

const profileContext = { sex: 'male' as const, ageYears: 42 };
const dataset = (): FixtureData => ({ dates: ['2026-09-01'], categories: {}, entryContextByDate: { '2026-09-01': { fasting: true, sampleTime: '08:00' } } });
function add(data: FixtureData, path: string, value: number, extras: Record<string, unknown> = {}) {
  const [cat, key] = path.split('.');
  data.categories[cat!] ||= { markers: {} };
  data.categories[cat!]!.markers[key!] = { ...MARKER_SCHEMA[cat!]?.markers?.[key!], values: [value], ...extras };
  return data;
}
const get = (data: FixtureData, id: string) =>
  (computeBiologyScores as (d: FixtureData, opts: { profileContext: typeof profileContext }) => ReturnType<typeof computeBiologyScores>)(data, { profileContext }).find(s => s.id === id)!;

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-09-15T12:00:00Z'));
  state.rangeMode = 'optimal';
  state.dateRangeFilter = 'all';
  state.profileSex = 'male';
  state.profileDob = '1984-05-01';
  state.currentProfile = 'clinical-upgrade';
  (state as { importedData: unknown }).importedData = { entries: [], diagnoses: { flags: {} } };
});
afterEach(() => vi.restoreAllMocks());

describe('Biology Scores clinical & wellness calibration', () => {
  it('avoids false-alarm 0/100 cliffs for clinically normal values in Optimal mode while keeping suboptimal values meaningful', () => {
    const crp = scoreAgainstRange(1.0, { min: 0, max: 0.5 }, { referenceRange: { min: 0, max: 3 }, direction: 'lower-better', dotKey: 'proteins.hsCRP' });
    expect(crp).toBeGreaterThanOrEqual(75);
    expect(crp).toBeLessThanOrEqual(88);
    expect(scoreAgainstRange(136, { min: 139, max: 142 }, { referenceRange: { min: 136, max: 145 }, direction: 'band', dotKey: 'electrolytes.sodium' })).toBeGreaterThanOrEqual(52);
    expect(scoreAgainstRange(20.0, { min: 14.0, max: 17.0 }, { referenceRange: { min: 11.9, max: 21.6 }, direction: 'band', dotKey: 'thyroid.ft4' })).toBeGreaterThanOrEqual(58);
    expect(scoreAgainstRange(4.0, { min: 0.5, max: 2.0 }, { referenceRange: { min: 0.27, max: 4.2 }, direction: 'band', dotKey: 'thyroid.tsh' })).toBeGreaterThanOrEqual(52);
  });

  it('never rewards clinical pathology (CKD Stage 3a, iron deficiency, hyperthyroidism) with reassuring scores', () => {
    expect(scoreAgainstRange(0.90, { min: 1.0, max: 2.3 }, { referenceRange: { min: 1.0, max: 2.3 }, direction: 'higher-better', dotKey: 'biochemistry.egfr' })).toBeLessThan(65);
    expect(scoreAgainstRange(0.50, { min: 1.0, max: 2.3 }, { referenceRange: { min: 1.0, max: 2.3 }, direction: 'higher-better', dotKey: 'biochemistry.egfr' })).toBeLessThan(20);
    expect(scoreAgainstRange(10, { min: 13, max: 150 }, { referenceRange: { min: 13, max: 150 }, direction: 'band', dotKey: 'iron.ferritin' })).toBeLessThan(60);
    expect(scoreAgainstRange(0.15, { min: 0.27, max: 4.2 }, { referenceRange: { min: 0.27, max: 4.2 }, direction: 'band', dotKey: 'thyroid.tsh' })).toBeLessThan(50);
  });

  it('does not penalize cardioprotective or clean low values on lower-is-better markers', () => {
    expect(scoreAgainstRange(0.35, { min: 0.4, max: 0.7 }, { referenceRange: { min: 0.5, max: 1.0 }, direction: 'lower-better', dotKey: 'lipids.apoB' })).toBe(100);
    expect(scoreAgainstRange(2.0, { min: 2.6, max: 10 }, { referenceRange: { min: 2.6, max: 24.9 }, direction: 'lower-better', dotKey: 'diabetes.insulin' })).toBe(100);
    expect(scoreAgainstRange(0.14, { min: 0.17, max: 0.42 }, { referenceRange: { min: 0.17, max: 0.83 }, direction: 'lower-better', dotKey: 'biochemistry.alt' })).toBe(100);
  });

  it('supports TyG fallback on Metabolic Health and standard lipid fallback on Cardiovascular Lipids', () => {
    const metabolic = add(dataset(), 'biochemistry.glucose', 4.7);
    add(metabolic, 'lipids.triglycerides', 0.8);
    add(metabolic, 'lipids.hdl', 1.6);
    const m = get(metabolic, 'metabolicFlexibility');
    expect(m.score).toBeGreaterThanOrEqual(90);
    expect(m.panelRoute).toBe('tygFallback');

    const lipids = add(dataset(), 'lipids.cholesterol', 4.5);
    add(lipids, 'lipids.hdl', 1.6);
    const cv = get(lipids, 'cardiovascularLipoprotein');
    expect(cv.score).not.toBeNull();
    expect(cv.panelRoute).toBe('standardLipids');
    expect(cv.title).toBe('Cardiovascular Lipids');
  });

  it('flags same-draw hs-CRP confounding ferritin on Iron Status and clinical patterns for Lp(a), FIB-4, UACR', () => {
    const iron = add(dataset(), 'iron.ferritin', 180);
    add(iron, 'iron.transferrinSat', 30); add(iron, 'hematology.hemoglobin', 150); add(iron, 'proteins.hsCRP', 6.5);
    expect(get(iron, 'ironHandling').flags.join(' ')).toMatch(/CRP\/hs-CRP > 3/);

    const cv = add(dataset(), 'lipids.apoB', 0.65); add(cv, 'lipids.lpA', 180);
    expect(get(cv, 'cardiovascularLipoprotein').attention).toMatch(/Lp\(a\)/);

    const liver = add(dataset(), 'biochemistry.alt', 0.4); add(liver, 'biochemistry.ast', 0.4); add(liver, 'biochemistry.ggt', 0.4); add(liver, 'biochemistry.alp', 1.2);
    add(liver, 'calculatedRatios.fib4Index', 2.8);
    expect(get(liver, 'liverBileSignal').attention).toMatch(/FIB-4/);

    const kidney = add(dataset(), 'biochemistry.egfr', 1.7); add(kidney, 'electrolytes.sodium', 140); add(kidney, 'electrolytes.potassium', 4.2);
    add(kidney, 'urinalysis.albuminCreatinineRatio', 8.5);
    expect(get(kidney, 'fluidFiltrationCoherence').attention).toMatch(/UACR/);
  });

  it('does not falsely downgrade healthy scores to strained solely because optional domains or markers are missing', () => {
    const d = add(dataset(), 'lipids.apoB', 0.6);
    add(d, 'proteins.hsCRP', 0.4);
    add(d, 'thyroid.tsh', 1.5); add(d, 'thyroid.ft4', 15.5);
    add(d, 'iron.ferritin', 100); add(d, 'iron.transferrinSat', 30); add(d, 'hematology.hemoglobin', 150);
    const all = (computeBiologyScores as (d: FixtureData, opts: { profileContext: typeof profileContext }) => ReturnType<typeof computeBiologyScores>)(d, { profileContext });
    const overview = all[0]!;
    expect(overview.score).toBe(100);
    expect(overview.tone).toBe('excellent');
  });

  it('prevents cold-plunge / Oura-ring / normal-albumin false positives and honors explicit hormoneTherapy=false', () => {
    state.profileSex = 'female';
    (state as { importedData: unknown }).importedData = {
      entries: [],
      diagnoses: { flags: { hormoneTherapy: false } },
      lightCircadian: { cold: 'Daily cold plunge and cold shower' },
      environment: { climate: 'Cold winter climate' },
      exercise: { types: ['strength'], notes: 'Regular strength workout 3x/week' },
      menstrualCycle: { contraceptive: 'Oura ring tracking during natural cycle' },
      contextNotes: 'Stopped TRT years ago.',
    };
    const ctx = getBiologyProfileContext();
    expect(ctx.acuteInflammationContext).toBe(false);
    expect(ctx.recentHardTraining).toBe(false);
    expect(ctx.hormoneTherapy).toBe(false);

    // Normal albumin (40 g/L inside 35-52 ref) must not falsely mark total calcium context-limited in Optimal mode.
    const bone = add(dataset(), 'vitamins.vitaminD', 120);
    add(bone, 'electrolytes.calciumTotal', 2.3);
    add(bone, 'proteins.albumin', 40);
    const boneScore = get(bone, 'boneMineralSignal');
    expect(boneScore.contextLimited).toBe(false);
    expect(boneScore.scoreConfidenceLabel).toBe('Core complete');
  });

  it('emits biologicalCoherence and prioritizes live scores in chat AI context', () => {
    const d = add(dataset(), 'lipids.apoB', 0.65);
    add(d, 'proteins.hsCRP', 0.4);
    add(d, 'thyroid.tsh', 1.5); add(d, 'thyroid.ft4', 15.5);
    const ctx = buildBiologyScoresAIContext(d as Parameters<typeof buildBiologyScoresAIContext>[0], { profileContext });
    expect(ctx.match(/\[section:biologicalCoherence\]/g)).toHaveLength(1);
    expect(ctx.match(/\[section:biologyCoherence\]/g)).toHaveLength(1);
    expect(ctx).toContain('- Cardiovascular Lipids:');
    expect(ctx).toContain('- Inflammatory Balance:');
  });

  it('caps domains with core out-of-reference markers at 69 and colors Biological Coherence bars amber for any strained domain', () => {
    // Metabolic with HOMA-IR above reference range → capped <= 69 and amber ('strained').
    const d = add(dataset(), 'biochemistry.glucose', 4.9);
    add(d, 'diabetes.insulin', 12);
    add(d, 'diabetes.homaIR', 2.84);
    add(d, 'lipids.triglycerides', 0.9);
    add(d, 'lipids.hdl', 1.4);
    // Cardiovascular with optimal ApoB (100/100) but elevated Lp(a) pattern alert → >= 70 yet strained (amber bar!).
    add(d, 'lipids.apoB', 0.65);
    add(d, 'lipids.lpA', 180);
    // Clean thyroid domain → green ('excellent').
    add(d, 'thyroid.tsh', 1.5);
    add(d, 'thyroid.ft4', 15.5);

    const all = computeBiologyScores(d as Parameters<typeof computeBiologyScores>[0], { profileContext });
    const metabolic = all.find(s => s.id === 'metabolicFlexibility')!;
    const cv = all.find(s => s.id === 'cardiovascularLipoprotein')!;
    const coherence = all.find(s => s.id === 'biologicalCoherence')!;
    expect(metabolic.score).toBeLessThanOrEqual(69);
    expect(metabolic.tone).toBe('strained');
    expect(cv.score).toBeGreaterThanOrEqual(70);
    expect(cv.tone).toBe('strained');

    const lensView = projectBiologyCoherence(coherence as unknown as BiologyRenderScore, { record: null, processing: false, refreshReason: '', retry: false, error: '', encryption: false }, null);
    const dashView = projectBiologyDashboardCoherence(coherence as unknown as BiologyRenderScore);
    expect(lensView.domains.find(row => row.id === 'metabolicFlexibility')?.color).toBe('var(--yellow, #f59e0b)');
    expect(lensView.domains.find(row => row.id === 'cardiovascularLipoprotein')?.color).toBe('var(--yellow, #f59e0b)');
    expect(lensView.domains.find(row => row.id === 'thyroidCoherence')?.color).toBe('var(--green, #22c55e)');
    expect(dashView.domains.find(row => row.id === 'metabolicFlexibility')?.tone).toBe('fair');
    expect(dashView.domains.find(row => row.id === 'cardiovascularLipoprotein')?.tone).toBe('fair');
    expect(dashView.domains.find(row => row.id === 'thyroidCoherence')?.tone).toBe('good');
  });

  it('always scores against Optimal targets independent of chart rangeMode, ignores 0-0 lab ranges, and computes multi-draw trends', () => {
    const multi: FixtureData = {
      dates: ['2026-04-01', '2026-09-01'],
      categories: {},
      entryContextByDate: {
        '2026-04-01': { fasting: true, sampleTime: '08:00' },
        '2026-09-01': { fasting: true, sampleTime: '08:00' },
      },
    };
    const putMulti = (path: string, values: number[], extras: Record<string, unknown> = {}) => {
      const [cat, key] = path.split('.');
      multi.categories[cat!] ||= { markers: {} };
      multi.categories[cat!]!.markers[key!] = { ...MARKER_SCHEMA[cat!]?.markers?.[key!], values, ...extras };
    };
    // Degenerate 0-0 ref range on cystatin-C eGFR must not fire a false out-of-reference alert
    putMulti('biochemistry.gfrCystatin', [1.55, 1.69], { refMin: 0, refMax: 0 });
    putMulti('electrolytes.sodium', [140, 140]);
    putMulti('electrolytes.potassium', [4.3, 4.3]);
    // Metabolic improved from prior draw (HOMA-IR 2.9 -> 1.0, insulin 14 -> 5)
    putMulti('biochemistry.glucose', [5.1, 4.7]);
    putMulti('diabetes.insulin', [14, 5]);
    putMulti('diabetes.homaIR', [2.9, 1.0]);
    putMulti('lipids.triglycerides', [1.2, 0.8]);
    putMulti('lipids.hdl', [1.4, 1.5]);
    // Clean lipids & thyroid across both draws
    putMulti('lipids.apoB', [0.85, 0.65]);
    putMulti('thyroid.tsh', [1.8, 1.5]);
    putMulti('thyroid.ft4', [15.5, 15.5]);

    state.rangeMode = 'reference';
    const refModeScores = computeBiologyScores(multi as Parameters<typeof computeBiologyScores>[0], { profileContext });
    state.rangeMode = 'optimal';
    const optModeScores = computeBiologyScores(multi as Parameters<typeof computeBiologyScores>[0], { profileContext });
    expect(refModeScores.map(s => s.score)).toEqual(optModeScores.map(s => s.score));

    const kidney = refModeScores.find(s => s.id === 'fluidFiltrationCoherence')!;
    expect(kidney.attention).toBe('');
    expect(kidney.score).toBe(100);

    const metabolic = refModeScores.find(s => s.id === 'metabolicFlexibility')!;
    expect(metabolic.score).toBe(100);
    expect(metabolic.scoreTrend).toBeTruthy();
    expect(metabolic.scoreTrend!.delta).toBeGreaterThan(20);
    expect(metabolic.scoreTrend!.previousDate).toBe('2026-04-01');

    const coherence = refModeScores.find(s => s.id === 'biologicalCoherence')!;
    expect(coherence.scoreTrend).toBeTruthy();
    expect(coherence.scoreTrend!.delta).toBeGreaterThan(0);
  });

  it('recovers wrapped objects, arrays, and unclosed fences in parseBatch', () => {
    const entry = { summary: 'Clear summary sentence.', explanation: '## Main signal\nDetails.' };
    expect(parseBatch(JSON.stringify({ scores: { metabolicFlexibility: entry } }))).toEqual({ metabolicFlexibility: entry });
    expect(parseBatch(JSON.stringify([{ id: 'thyroidCoherence', ...entry }]))).toMatchObject({ thyroidCoherence: entry });
    expect(parseBatch('```json\n{"metabolicFlexibility":' + JSON.stringify(entry) + ',"kidney":{"summary":"cut')).toMatchObject({ metabolicFlexibility: entry });
  });

  it('applies age-adjusted optimal ranges (TSH, eGFR, Cystatin-C eGFR, Total/Free T, FIB-4) across EU/US/ANZ identically', () => {
    const markers = {
      'thyroid.tsh': 2.6, 'thyroid.ft4': 15.5,
      'biochemistry.egfr': 1.35, 'biochemistry.gfrCystatin': 1.35, 'electrolytes.sodium': 140, 'electrolytes.potassium': 4.2,
      'hormones.testosterone': 13.5, 'hormones.freeTestosterone': 60, 'hormones.shbg': 32, 'hormones.lh': 4.5, 'hormones.fsh': 5.0,
      'biochemistry.alt': 0.35, 'biochemistry.ast': 0.35, 'biochemistry.ggt': 0.35, 'biochemistry.alp': 1.2,
      'calculatedRatios.fib4Index': 1.65,
    };
    const snapshots: string[] = [];
    for (const unit of ['EU', 'US', 'ANZ'] as const) {
      state.unitSystem = unit;
      state.profileSex = 'male';
      state.profileDob = '1958-05-01'; // 68y on 2026-09-15
      (state as { importedData: unknown }).importedData = {
        entries: [{ date: '2026-09-01', fasting: true, sampleTime: '08:00', markers }],
        diagnoses: { flags: {} },
      };
      invalidateActiveDataCache();
      const all = computeBiologyScores(getActiveData());
      expect(all.find(s => s.id === 'thyroidCoherence')!.score).toBe(100);
      expect(all.find(s => s.id === 'fluidFiltrationCoherence')!.score).toBe(100);
      expect(all.find(s => s.id === 'hormoneAxis')!.score).toBe(100);
      const liver = all.find(s => s.id === 'liverBileSignal')!;
      expect(liver.score).toBe(100);
      expect(liver.patternLabel).toBe('');
      snapshots.push(JSON.stringify(all.map(s => [s.id, s.score, s.tone, s.attention])));
    }
    expect(snapshots[0]).toBe(snapshots[1]);
    expect(snapshots[0]).toBe(snapshots[2]);

    // Same 1.65 FIB-4 at age 45 IS flagged, whereas under age 35 is not flagged as validated fibrosis screen.
    state.unitSystem = 'EU';
    state.profileDob = '1981-05-01'; // 45y
    invalidateActiveDataCache();
    expect(computeBiologyScores(getActiveData()).find(s => s.id === 'liverBileSignal')!.patternLabel).toBe('Elevated FIB-4 screen');

    state.profileDob = '1996-05-01'; // 30y (<35)
    invalidateActiveDataCache();
    expect(computeBiologyScores(getActiveData()).find(s => s.id === 'liverBileSignal')!.patternLabel).toBe('');
  });

  it('suppresses false reference alerts on inapplicable postmenopause/TRT/low-muscle context-only markers', () => {
    // Postmenopausal female with normal postmenopausal estradiol/FSH/LH
    state.profileSex = 'female';
    state.profileDob = '1968-05-01';
    (state as { importedData: unknown }).importedData = {
      entries: [{
        date: '2026-09-01', fasting: true, sampleTime: '08:00',
        markers: { 'hormones.estradiol': 40, 'hormones.lh': 38, 'hormones.fsh': 72, 'hormones.shbg': 60 },
      }],
      menstrualCycle: { menopauseStatus: 'postmenopause', cycleStatus: 'postmenopause' },
      diagnoses: { flags: { postmenopause: true } },
    };
    invalidateActiveDataCache();
    const postMeno = computeBiologyScores(getActiveData()).find(s => s.id === 'hormoneAxis')!;
    expect(postMeno.flags.some(f => /Estradiol is outside its reference|LH is outside its reference|FSH is outside its reference/.test(f))).toBe(false);

    // Male on TRT with expected suppressed LH/FSH
    state.profileSex = 'male';
    state.profileDob = '1986-05-01';
    (state as { importedData: unknown }).importedData = {
      entries: [{
        date: '2026-09-01', fasting: true, sampleTime: '08:00',
        markers: { 'hormones.testosterone': 20, 'hormones.freeTestosterone': 95, 'hormones.shbg': 30, 'hormones.lh': 0.2, 'hormones.fsh': 0.2 },
      }],
      diagnoses: { flags: { hormoneTherapy: true } },
    };
    invalidateActiveDataCache();
    const trt = computeBiologyScores(getActiveData()).find(s => s.id === 'hormoneAxis')!;
    expect(trt.flags.some(f => /LH is outside its reference|FSH is outside its reference/.test(f))).toBe(false);
  });

  it('attributes RMS point losses accurately and avoids duplicate score suffixes on Biological Coherence sentences', () => {
    const d = add(dataset(), 'biochemistry.glucose', 4.7);
    add(d, 'diabetes.insulin', 5.0);
    add(d, 'diabetes.homaIR', 1.9); // suboptimal normal
    add(d, 'lipids.triglycerides', 0.8);
    add(d, 'lipids.hdl', 1.5);
    add(d, 'thyroid.tsh', 1.5); add(d, 'thyroid.ft4', 15.5);
    add(d, 'lipids.apoB', 0.65);

    const all = computeBiologyScores(d as Parameters<typeof computeBiologyScores>[0], { profileContext });
    const metabolic = all.find(s => s.id === 'metabolicFlexibility')!;
    const impacts = corePointImpacts(metabolic);
    const totalAttributed = [...impacts.values()].reduce((sum, v) => sum + v, 0);
    expect(Math.round(100 - totalAttributed)).toBe(metabolic.score);

    const sections = projectBiologyMarkerSections(metabolic as unknown as BiologyRenderScore);
    const homaRow = sections[0]!.rows.find(r => r.label === 'HOMA-IR')!;
    expect(homaRow.contribution).toBe(`−${impacts.get('homaIR')!.toFixed(1)} core points`);

    const coherence = all.find(s => s.id === 'biologicalCoherence')!;
    const sentence = biologyScoreSentence(coherence as unknown as BiologyRenderScore);
    expect(sentence).not.toMatch(/\/100 \(\d+\/100\)/);
  });

  it('uses the <=48 clinical out-of-reference curve even when optimal and reference bounds coincide', () => {
    // Age 75+ eGFR has optimalMin === refMin === 1.00; 0.99 must grade <= 48, not ~73.
    const egfr75 = scoreAgainstRange(0.99, { min: 1.0, max: 2.3 }, { referenceRange: { min: 1.0, max: 2.3 }, direction: 'higher-better', dotKey: 'biochemistry.egfr' });
    expect(egfr75).not.toBeNull();
    expect(egfr75!).toBeLessThanOrEqual(48);
    // Equal upper bounds (e.g. FIB-4 optimalMax === refMax === 1.3) also use <= 48 above reference.
    const fib4High = scoreAgainstRange(1.35, { min: 0, max: 1.3 }, { referenceRange: { min: 0, max: 1.3 }, direction: 'lower-better', dotKey: 'calculatedRatios.fib4Index' });
    expect(fib4High).not.toBeNull();
    expect(fib4High!).toBeLessThanOrEqual(48);
  });

  it('prefers a complete same-draw fasting glucose + TyG panel over an older insulin draw', () => {
    state.profileSex = 'male';
    state.profileDob = '1984-05-01';
    (state as { importedData: unknown }).importedData = {
      entries: [
        { date: '2026-08-01', fasting: true, sampleTime: '08:00', markers: { 'diabetes.insulin': 6.0 } },
        { date: '2026-09-01', fasting: true, sampleTime: '08:00', markers: { 'biochemistry.glucose': 4.8, 'lipids.triglycerides': 0.85, 'lipids.hdl': 1.55 } },
      ],
      diagnoses: { flags: {} },
    };
    invalidateActiveDataCache();
    const metabolic = computeBiologyScores(getActiveData()).find(s => s.id === 'metabolicFlexibility')!;
    expect(metabolic.score).not.toBeNull();
    expect(metabolic.panelRoute).toBe('tygFallback');
    expect(metabolic.anchorWarning).toBe('');
  });

  it('invalidates saved AI explanations when scoreTrend changes after editing an older draw', () => {
    state.profileSex = 'male';
    state.profileDob = '1984-05-01';
    (state as { importedData: unknown }).importedData = {
      entries: [
        { date: '2026-04-01', fasting: true, sampleTime: '08:00', markers: { 'lipids.apoB': 0.95 } },
        { date: '2026-09-01', fasting: true, sampleTime: '08:00', markers: { 'lipids.apoB': 0.65 } },
      ],
      diagnoses: { flags: {} },
    };
    invalidateActiveDataCache();
    const before = computeBiologyScores(getActiveData()).find(s => s.id === 'cardiovascularLipoprotein')!;
    expect(before.scoreTrend).toBeTruthy();
    const savedKey = getScoreAIMaterialKey(before);
    state.importedData.biologyScoreAI = {
      [before.id]: { summary: 'Saved summary.', text: 'Saved details.', materialFingerprint: savedKey },
    };
    expect(getScoreAIRefreshReason(before)).toBe('');

    // Edit only the earlier draw so the latest score/markers stay identical but trend changes.
    state.importedData.entries![0]!.markers!['lipids.apoB'] = 0.65;
    invalidateActiveDataCache();
    const after = computeBiologyScores(getActiveData()).find(s => s.id === 'cardiovascularLipoprotein')!;
    expect(after.score).toBe(before.score);
    expect(after.scoreTrend!.delta).not.toBe(before.scoreTrend!.delta);
    expect(getScoreAIMaterialKey(after)).not.toBe(savedKey);
    expect(getScoreAIRefreshReason(after)).toContain('score trend');
  });
});
