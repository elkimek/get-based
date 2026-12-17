// data-calculated-endocrine.ts — endocrine/reproductive ratios, FAI, and WBV

import { state } from './state.js';
import { parseSampleHour, wholeAgeAtDate } from './marker-context-ranges.js';
import { isHormonalContraception } from './cycle-summary.js';
import { getRecordedDrawPhase, isNonCyclingOrHormonalContext, type CyclePhase } from './cycle-draw-phases.js';

import type { MarkerViewData, MarkerValues, MarkerViewRange } from './data-view-types.js';
import type { LabCollectionContext } from '../types/lab-data.js';
import type { LabViewCollections } from './lab-view-collections.js';
import type { getBiologyProfileContext } from './profile-context.js';

type ContextGuidance = { range: MarkerViewRange; label: string; requiresSources?: readonly string[] } | null;

const INSIGHT_CARD_SOURCES = Object.freeze(['insight-cards']);
const HORMONE_THERAPY_SOURCES = Object.freeze(['insight-cards', 'supplements-meds']);
const NON_CYCLING_LABELS: ReadonlyArray<[readonly string[], string]> = [
  [['postmenopause', 'postmenopausal', 'menopause', 'menopausal'], 'Postmenopause context'],
  [['pregnant', 'pregnancy'], 'Pregnancy context'],
  [['breastfeeding', 'lactating', 'lactation', 'postpartum'], 'Postpartum / breastfeeding context'],
  [['absent', 'amenorrhea', 'amenorrheic', 'no_cycle', 'absent_cycle'], 'Absent-cycle context'],
  [['perimenopause', 'perimenopausal'], 'Perimenopause context'],
];

export interface EndocrineCalculatedContext {
  data: MarkerViewData;
  sortedDates: string[];
  profileContext: ReturnType<typeof getBiologyProfileContext>;
  labCollections?: LabViewCollections | undefined;
  getVals: (catKey: string, markerKey: string) => MarkerValues | null | undefined;
  sharesCollection: (markerKey: string, i: number, dependencies?: string[]) => boolean;
  collectionContext: (date: string, key: string) => LabCollectionContext | undefined;
  preferDirectReport: (key: string, direct: MarkerValues | null | undefined, computed: MarkerValues) => MarkerValues;
  applyConventionSensitiveRatio: (
    markerKey: string,
    computedVals: MarkerValues,
    directVals: MarkerValues | null | undefined,
    unverifiedLabel: string,
    extraLabel?: (date: string, index: number) => string | null,
  ) => void;
  hasReferenceOverride: (dotKey: string) => boolean;
}

const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const unrated = (label: string, requiresSources?: readonly string[]): ContextGuidance =>
  ({ range: { min: null, max: null }, label, ...(requiresSources ? { requiresSources } : {}) });
const band = (min: number, max: number, label: string, requiresSources?: readonly string[]): ContextGuidance =>
  ({ range: { min, max }, label, ...(requiresSources ? { requiresSources } : {}) });

export function populateEndocrineAndViscosityMarkers({
  data, sortedDates, profileContext, labCollections, getVals, sharesCollection,
  collectionContext, preferDirectReport, applyConventionSensitiveRatio, hasReferenceOverride,
}: EndocrineCalculatedContext) {
  const ratios = data.categories.calculatedRatios;
  if (!ratios) return;

  const tVals = getVals('hormones', 'testosterone');
  const e2Vals = getVals('hormones', 'estradiol');
  const p4Vals = getVals('hormones', 'progesterone');
  const lhVals = getVals('hormones', 'lh');
  const fshVals = getVals('hormones', 'fsh');
  const shbgVals = getVals('hormones', 'shbg');
  const cortVals = getVals('hormones', 'cortisol');
  const dheasVals = getVals('hormones', 'dheaS');
  const dhtVals = getVals('hormones', 'dht');
  const hctVals = getVals('hematology', 'hematocrit');
  const tpVals = getVals('proteins', 'totalProtein');

  const computeConventionRatio = (
    key: string,
    numVals: MarkerValues | null | undefined,
    denVals: MarkerValues | null | undefined,
    scale: number,
    roundFactor: number,
    unverifiedLabel: string,
  ) => {
    const direct = getVals('calculatedRatios', key);
    const computed = sortedDates.map((_, i) => {
      const n = numVals?.[i], d = denVals?.[i];
      if (!isFiniteNum(n) || !isFiniteNum(d) || n < 0 || d <= 0 || !sharesCollection(key, i)) return null;
      return Math.round(((n * scale) / d) * roundFactor) / roundFactor;
    });
    applyConventionSensitiveRatio(key, computed, direct, unverifiedLabel);
    return { direct, computed, unverifiedLabel };
  };

  const te2 = computeConventionRatio('testosteroneEstradiolRatio', tVals, e2Vals, 1000, 1000, 'Reported T:E2 convention unverified');
  const p4e2 = computeConventionRatio('progesteroneEstradiolRatio', p4Vals, e2Vals, 1000, 1000, 'Reported P4:E2 convention unverified');
  const tLh = computeConventionRatio('testosteroneLhRatio', tVals, lhVals, 1, 1000, 'Reported T:LH convention unverified');
  const tC = computeConventionRatio('testosteroneCortisolRatio', tVals, cortVals, 1, 10000, 'Reported T:C convention unverified');
  const dheasC = computeConventionRatio('dheaSCortisolRatio', dheasVals, cortVals, 1000, 100, 'Reported DHEA-S/Cortisol convention unverified');
  const tDht = computeConventionRatio('testosteroneDhtRatio', tVals, dhtVals, 1, 100, 'Reported T:DHT convention unverified');

  const computedLhFsh = sortedDates.map((_, i) => {
    const lh = lhVals?.[i], fsh = fshVals?.[i];
    return isFiniteNum(lh) && isFiniteNum(fsh) && lh >= 0 && fsh > 0 ? Math.round((lh / fsh) * 1000) / 1000 : null;
  });
  ratios.markers.lhFshRatio!.values = preferDirectReport('lhFshRatio', getVals('calculatedRatios', 'lhFshRatio'), computedLhFsh);

  const directWbv = getVals('calculatedRatios', 'estimatedWholeBloodViscosity');
  const computedWbv = sortedDates.map((_, i) => {
    const hct = hctVals?.[i], tp = tpVals?.[i];
    if (!isFiniteNum(hct) || !isFiniteNum(tp) || hct <= 0 || tp <= 0 || !sharesCollection('estimatedWholeBloodViscosity', i)) return null;
    const wbv = (0.12 * hct) + (0.17 * (tp * 0.1)) - 2.07;
    return wbv > 0 ? Math.round(wbv * 100) / 100 : null;
  });
  applyConventionSensitiveRatio('estimatedWholeBloodViscosity', computedWbv, directWbv, 'Reported WBV shear rate unverified');

  const nonCyclingLabel = (ctx: LabCollectionContext | undefined) => {
    const raw = String(ctx?.menopauseStatus || ctx?.cycleStatus || profileContext.menopauseStatus || profileContext.cycleStatus || '')
      .trim().toLowerCase().replace(/[\s-]+/g, '_');
    return NON_CYCLING_LABELS.find(([keys]) => keys.includes(raw))?.[1] ?? null;
  };
  const isHormoneTherapy = (ctx: LabCollectionContext | undefined) =>
    !!profileContext.hormoneTherapy || ctx?.hormoneTherapy === true || isHormonalContraception(ctx?.contraception ?? ctx?.contraceptive);

  const resolvePhase = (componentKeys: Array<[string, string]>, dateStr: string, i: number) => {
    for (const [catKey, mKey] of componentKeys) {
      const comp = data.categories[catKey]?.markers?.[mKey];
      const phaseLabel = comp?.phaseLabels?.[i];
      if (phaseLabel) {
        return {
          phase: phaseLabel.toLowerCase() as CyclePhase,
          phaseLabel,
          phaseDisplayLabel: comp.phaseDisplayLabels?.[i] || phaseLabel,
          cycleDay: comp.phaseCycleDays?.[i] ?? null,
          source: comp.phaseSources?.[i] ?? null,
        };
      }
    }
    for (const [catKey, mKey] of componentKeys) {
      const ctx = collectionContext(dateStr, `${catKey}.${mKey}`);
      if (isNonCyclingOrHormonalContext(ctx)) continue;
      const rec = getRecordedDrawPhase(ctx);
      if (rec) return { phase: rec.phase, phaseLabel: rec.phaseName, phaseDisplayLabel: rec.phaseDetailName, cycleDay: rec.cycleDay, source: rec.source };
    }
    return null;
  };

  const attachPhase = (markerKey: string, componentKeys: Array<[string, string]>) => {
    if (state.profileSex !== 'female') return;
    const marker = ratios.markers[markerKey];
    if (!marker) return;
    const resolved = sortedDates.map((dateStr, i) => {
      if (marker.values?.[i] == null) return null;
      const ctx = collectionContext(dateStr, `${componentKeys[0]![0]}.${componentKeys[0]![1]}`);
      return isHormoneTherapy(ctx) || nonCyclingLabel(ctx) ? null : resolvePhase(componentKeys, dateStr, i);
    });
    if (!resolved.some(Boolean)) return;
    marker.phaseLabels = resolved.map(p => p?.phaseLabel || null);
    marker.phaseDisplayLabels = resolved.map(p => p?.phaseDisplayLabel || null);
    marker.phaseCycleDays = resolved.map(p => p?.cycleDay ?? null);
    marker.phaseSources = resolved.map(p => p?.source || null);
  };

  const applyGuidance = (
    markerKey: string,
    respectImportOverride: boolean,
    resolve: (dateStr: string, index: number) => ContextGuidance,
  ) => {
    const marker = ratios.markers[markerKey];
    if (!marker) return;
    if (respectImportOverride ? hasReferenceOverride(`calculatedRatios.${markerKey}`) : marker.referenceRangeSource === 'manual') return;
    const guidance = sortedDates.map((dateStr, i) => (marker.values?.[i] == null ? null : resolve(dateStr, i)));
    if (!guidance.some(Boolean)) return;
    marker.contextRefRanges = guidance.map(item => item?.range || null);
    marker.contextRangeLabels = guidance.map(item => item?.label || null);
    const sources = guidance.map(item => item?.requiresSources ?? null);
    if (sources.some(Boolean)) marker.contextGuidanceSources = sources;
    else delete marker.contextGuidanceSources;
  };

  const commonGate = (dateStr: string, primaryKey: string): ContextGuidance => {
    const sex = state.profileSex === 'female' ? 'female' : state.profileSex === 'male' ? 'male' : null;
    if (!sex) return unrated('Requires sex & age context');
    const age = wholeAgeAtDate(state.profileDob, dateStr);
    if (age == null) return unrated('Requires date of birth for age-adjusted guidance');
    if (age < 18) return unrated('Adult guidance only (18+)');
    const ctx = collectionContext(dateStr, primaryKey);
    if (isHormoneTherapy(ctx)) {
      return unrated(sex === 'female' ? 'Hormone therapy / contraception context' : 'Hormone therapy / TRT context', HORMONE_THERAPY_SOURCES);
    }
    if (sex === 'female') {
      const nc = nonCyclingLabel(ctx);
      if (nc) return unrated(nc, INSIGHT_CARD_SOURCES);
    }
    return null;
  };

  const sampleHour = (dateStr: string, key: string) => {
    const ctx = collectionContext(dateStr, key);
    return parseSampleHour(ctx?.sampleTime || ctx?.drawTime || ctx?.collectionTime);
  };
  const isNonMorning = (dateStr: string, key: string) => {
    const h = sampleHour(dateStr, key);
    return h != null && (h < 7 || h > 10);
  };
  const missingPhase = (dateStr: string, key: string, age: number, fallback: string) =>
    age >= 52 && !profileContext.cycleStatus && !collectionContext(dateStr, key)?.cycleStatus
      ? unrated('Add cycle or menopause status', INSIGHT_CARD_SOURCES)
      : unrated(fallback);

  const reportOnly = (pair: { computed: MarkerValues; direct: MarkerValues | null | undefined; unverifiedLabel: string }, i: number) =>
    pair.computed[i] == null && isFiniteNum(pair.direct?.[i]) ? unrated(pair.unverifiedLabel) : null;

  attachPhase('testosteroneEstradiolRatio', [['hormones', 'estradiol']]);
  applyGuidance('testosteroneEstradiolRatio', false, (dateStr, i) => {
    const u = reportOnly(te2, i) || commonGate(dateStr, 'hormones.testosterone');
    if (u) return u;
    const age = wholeAgeAtDate(state.profileDob, dateStr)!;
    if (state.profileSex === 'male') {
      if (isNonMorning(dateStr, 'hormones.testosterone')) return unrated('Non-morning sample — T:E2 may read lower');
      if (age >= 70) return unrated('Older-adult male context (70+)');
      return age >= 50 ? band(75.6, 283.6, 'Age-adjusted male guidance (50–69)') : band(94.5, 283.6, 'Adult male guidance (18–49)');
    }
    const p = resolvePhase([['hormones', 'estradiol']], dateStr, i);
    return p ? unrated(`${p.phaseLabel} phase context`, INSIGHT_CARD_SOURCES) : missingPhase(dateStr, 'hormones.estradiol', age, 'Requires cycle phase context');
  });

  attachPhase('lhFshRatio', [['hormones', 'lh'], ['hormones', 'fsh']]);
  applyGuidance('lhFshRatio', true, (dateStr, i) => {
    const gate = commonGate(dateStr, 'hormones.lh');
    if (gate) return gate;
    const age = wholeAgeAtDate(state.profileDob, dateStr)!;
    if (state.profileSex === 'male') return unrated('Male gonadotropin context');
    const p = resolvePhase([['hormones', 'lh'], ['hormones', 'fsh']], dateStr, i);
    if (!p) return missingPhase(dateStr, 'hormones.lh', age, 'Requires cycle phase context');
    if (p.phase === 'menstrual' || p.phase === 'follicular') {
      return band(0.5, 2.0, p.phase === 'menstrual' ? 'Early-cycle guidance' : 'Follicular phase guidance', INSIGHT_CARD_SOURCES);
    }
    return unrated(p.phase === 'ovulatory' ? 'Ovulatory surge — LH/FSH naturally elevated' : 'Luteal phase context', INSIGHT_CARD_SOURCES);
  });

  attachPhase('progesteroneEstradiolRatio', [['hormones', 'progesterone'], ['hormones', 'estradiol']]);
  applyGuidance('progesteroneEstradiolRatio', false, (dateStr, i) => {
    const u = reportOnly(p4e2, i) || commonGate(dateStr, 'hormones.progesterone');
    if (u) return u;
    const age = wholeAgeAtDate(state.profileDob, dateStr)!;
    if (state.profileSex === 'male') return unrated('Luteal female metric — male context only');
    const p = resolvePhase([['hormones', 'progesterone'], ['hormones', 'estradiol']], dateStr, i);
    if (!p) return missingPhase(dateStr, 'hormones.progesterone', age, 'Requires luteal cycle phase context');
    return p.phase === 'luteal'
      ? band(86.6, 433.1, 'Luteal phase guidance', INSIGHT_CARD_SOURCES)
      : unrated(`${p.phaseLabel} phase — luteal ratio not applicable`, INSIGHT_CARD_SOURCES);
  });

  applyGuidance('testosteroneLhRatio', false, (dateStr, i) => {
    const u = reportOnly(tLh, i) || commonGate(dateStr, 'hormones.testosterone');
    if (u) return u;
    const age = wholeAgeAtDate(state.profileDob, dateStr)!;
    if (state.profileSex === 'female') return unrated('Male Leydig-reserve metric — female context only');
    if (isNonMorning(dateStr, 'hormones.testosterone')) return unrated('Non-morning sample — T:LH may read lower');
    if (age >= 70) return unrated('Older-adult male context (70+)');
    return age >= 50 ? band(1.5, 12.0, 'Age-adjusted male context (50–69)') : band(2.0, 12.0, 'Adult male Leydig-reserve guidance (18–49)');
  });

  const requireMorning = (dateStr: string, k1: string, k2: string, name: string) => {
    const h = sampleHour(dateStr, k1) ?? sampleHour(dateStr, k2);
    if (h == null) return unrated('Morning sample time required (07:00–10:00)');
    return h < 7 || h > 10 ? unrated(`Non-morning sample — morning ${name} guidance not applicable`) : null;
  };

  applyGuidance('testosteroneCortisolRatio', false, (dateStr, i) => {
    const u = reportOnly(tC, i) || commonGate(dateStr, 'hormones.testosterone') || requireMorning(dateStr, 'hormones.cortisol', 'hormones.testosterone', 'T:C');
    if (u) return u;
    const age = wholeAgeAtDate(state.profileDob, dateStr)!;
    if (state.profileSex === 'female') return unrated('Morning female anabolic-stress context');
    if (age >= 70) return unrated('Older-adult male context (70+)');
    return age >= 50 ? band(0.02, 0.12, 'Age-adjusted morning male context (50–69)') : band(0.025, 0.12, 'Morning adult male context (18–49)');
  });

  applyGuidance('dheaSCortisolRatio', false, (dateStr, i) => {
    const u = reportOnly(dheasC, i) || commonGate(dateStr, 'hormones.dheaS') || requireMorning(dateStr, 'hormones.cortisol', 'hormones.dheaS', 'DHEA-S/Cortisol');
    if (u) return u;
    const age = wholeAgeAtDate(state.profileDob, dateStr)!;
    const sexLabel = state.profileSex === 'female' ? 'female' : 'male';
    const ageBand = age >= 70 ? ' (70+)' : age >= 50 ? ' (50–69)' : ' (18–49)';
    return unrated(`Morning adult ${sexLabel} adrenal-balance context${ageBand}`);
  });

  applyGuidance('testosteroneDhtRatio', false, (dateStr, i) => {
    const u = reportOnly(tDht, i) || commonGate(dateStr, 'hormones.testosterone');
    if (u) return u;
    const age = wholeAgeAtDate(state.profileDob, dateStr)!;
    if (state.profileSex === 'female') return unrated('Female 5α-reductase context');
    if (isNonMorning(dateStr, 'hormones.testosterone')) return unrated('Non-morning sample — T:DHT may read lower');
    if (age >= 70) return unrated('Older-adult male context (70+)');
    return band(7.0, 20.0, age >= 50 ? 'Adult male 5α-reductase context (50–69)' : 'Adult male 5α-reductase context (18–49)');
  });

  applyGuidance('estimatedWholeBloodViscosity', false, (dateStr, i) => {
    if (computedWbv[i] == null && isFiniteNum(directWbv?.[i])) return unrated('Reported WBV shear rate unverified');
    const age = wholeAgeAtDate(state.profileDob, dateStr);
    if (age == null) return unrated('Requires date of birth for adult WBV range');
    if (age < 18) return unrated('Adult equation only (18+)');
    const hct = hctVals?.[i], tp = tpVals?.[i];
    if (!isFiniteNum(hct) || !isFiniteNum(tp) || hct < 32 || hct > 53 || tp < 54 || tp > 95) {
      return unrated('Outside de Simone validated input range');
    }
    if (state.profileSex === 'female') return band(3.2, 4.8, 'Estimated high-shear adult female range');
    if (state.profileSex === 'male') return band(3.6, 5.2, 'Estimated high-shear adult male range');
    return band(3.2, 5.2, 'Estimated high-shear adult range');
  });

  // Auto-calculate Free Androgen Index (hormones.fai = 100 × T_nmol/L ÷ SHBG_nmol/L).
  const faiMarker = data.categories.hormones?.markers?.fai;
  if (faiMarker) {
    const directFai = faiMarker.values?.slice() || [];
    const faiDeps = ['hormones.testosterone', 'hormones.shbg'];
    const computedFai = sortedDates.map((_, i) => {
      const t = tVals?.[i], shbg = shbgVals?.[i];
      return isFiniteNum(t) && isFiniteNum(shbg) && t >= 0 && shbg > 0 ? Math.round(((t / shbg) * 100) * 100) / 100 : null;
    });
    faiMarker.values = computedFai.map((v, i) => (isFiniteNum(directFai[i]) ? directFai[i]! : null) ?? (v != null && sharesCollection('fai', i, faiDeps) ? v : null));
    faiMarker.contextDependencies = sortedDates.map((_, i) => (faiMarker.values?.[i] != null && !isFiniteNum(directFai[i]) ? faiDeps : []));
    for (const [i, deps] of faiMarker.contextDependencies.entries()) {
      if (!deps.length) continue;
      const day = labCollections?.[sortedDates[i]!];
      const col = day?.[deps[0]!];
      if (day && col && !day['hormones.fai']) day['hormones.fai'] = col;
    }
    if (!hasReferenceOverride('hormones.fai')) {
      const faiGuidance: ContextGuidance[] = sortedDates.map((dateStr, i) => {
        if (faiMarker.values?.[i] == null) return null;
        const sex = state.profileSex === 'female' ? 'female' : state.profileSex === 'male' ? 'male' : null;
        if (!sex) return unrated('Requires sex context');
        const age = wholeAgeAtDate(state.profileDob, dateStr);
        if (age != null && age < 18) return unrated('Adult reference only (18+)');
        if (isHormoneTherapy(collectionContext(dateStr, 'hormones.fai'))) {
          return unrated(sex === 'female' ? 'Hormone therapy / contraception context' : 'Hormone therapy / TRT context', HORMONE_THERAPY_SOURCES);
        }
        return null;
      });
      if (faiGuidance.some(Boolean)) {
        faiMarker.contextRefRanges = faiGuidance.map(item => item?.range || null);
        faiMarker.contextRangeLabels = faiGuidance.map(item => item?.label || null);
        const faiSources = faiGuidance.map(item => item?.requiresSources ?? null);
        if (faiSources.some(Boolean)) faiMarker.contextGuidanceSources = faiSources;
        else delete faiMarker.contextGuidanceSources;
      }
    }
  }
}
