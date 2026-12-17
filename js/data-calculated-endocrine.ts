// data-calculated-endocrine.ts — reproductive/endocrine ratios, FAI, and WBV calculations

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

/**
 * Populate reproductive/endocrine calculated ratios, estimated whole blood viscosity,
 * and auto-calculated Free Androgen Index with sex, age, cycle, therapy, and timing context.
 */
export function populateEndocrineAndViscosityMarkers({
  data,
  sortedDates,
  profileContext,
  labCollections,
  getVals,
  sharesCollection,
  collectionContext,
  preferDirectReport,
  applyConventionSensitiveRatio,
  hasReferenceOverride,
}: EndocrineCalculatedContext) {
  const ratios = data.categories.calculatedRatios;
  if (!ratios) return;

  const testosteroneVals = getVals('hormones', 'testosterone');
  const estradiolVals = getVals('hormones', 'estradiol');
  const progesteroneVals = getVals('hormones', 'progesterone');
  const lhVals = getVals('hormones', 'lh');
  const fshVals = getVals('hormones', 'fsh');
  const shbgVals = getVals('hormones', 'shbg');
  const cortisolVals = getVals('hormones', 'cortisol');
  const dheaSVals = getVals('hormones', 'dheaS');
  const dhtVals = getVals('hormones', 'dht');
  const hematocritVals = getVals('hematology', 'hematocrit');
  const totalProteinVals = getVals('proteins', 'totalProtein');

  const directTE2Vals = getVals('calculatedRatios', 'testosteroneEstradiolRatio');
  const computedTE2Vals = sortedDates.map((_, i) => {
    const t = testosteroneVals?.[i], e2 = estradiolVals?.[i];
    if (!isFiniteNum(t) || !isFiniteNum(e2) || t < 0 || e2 <= 0 || !sharesCollection('testosteroneEstradiolRatio', i)) return null;
    // Canonical SI/ANZ molar ratio: T (pmol/L) / E2 (pmol/L) = (T_nmol/L × 1000) / E2_pmol/L.
    // US display converts × 0.105793 → T (ng/dL) ÷ E2 (pg/mL).
    return Math.round(((t * 1000) / e2) * 1000) / 1000;
  });
  applyConventionSensitiveRatio('testosteroneEstradiolRatio', computedTE2Vals, directTE2Vals, 'Reported T:E2 convention unverified');

  const directLhFshVals = getVals('calculatedRatios', 'lhFshRatio');
  const computedLhFshVals = sortedDates.map((_, i) => {
    const lh = lhVals?.[i], fsh = fshVals?.[i];
    if (!isFiniteNum(lh) || !isFiniteNum(fsh) || lh < 0 || fsh <= 0) return null;
    return Math.round((lh / fsh) * 1000) / 1000;
  });
  ratios.markers.lhFshRatio!.values = preferDirectReport('lhFshRatio', directLhFshVals, computedLhFshVals);

  const directP4E2Vals = getVals('calculatedRatios', 'progesteroneEstradiolRatio');
  const computedP4E2Vals = sortedDates.map((_, i) => {
    const p4 = progesteroneVals?.[i], e2 = estradiolVals?.[i];
    if (!isFiniteNum(p4) || !isFiniteNum(e2) || p4 < 0 || e2 <= 0 || !sharesCollection('progesteroneEstradiolRatio', i)) return null;
    // Canonical SI/ANZ molar ratio: P4 (pmol/L) / E2 (pmol/L) = (P4_nmol/L × 1000) / E2_pmol/L.
    // US display converts × 1.1546 → P4 (pg/mL) ÷ E2 (pg/mL).
    return Math.round(((p4 * 1000) / e2) * 1000) / 1000;
  });
  applyConventionSensitiveRatio('progesteroneEstradiolRatio', computedP4E2Vals, directP4E2Vals, 'Reported P4:E2 convention unverified');

  const directTLhVals = getVals('calculatedRatios', 'testosteroneLhRatio');
  const computedTLhVals = sortedDates.map((_, i) => {
    const t = testosteroneVals?.[i], lh = lhVals?.[i];
    if (!isFiniteNum(t) || !isFiniteNum(lh) || t < 0 || lh <= 0 || !sharesCollection('testosteroneLhRatio', i)) return null;
    // Canonical SI/ANZ: T (nmol/L) ÷ LH (U/L or IU/L).
    // US display converts × 28.818 → T (ng/dL) ÷ LH (mIU/mL).
    return Math.round((t / lh) * 1000) / 1000;
  });
  applyConventionSensitiveRatio('testosteroneLhRatio', computedTLhVals, directTLhVals, 'Reported T:LH convention unverified');

  const directTCVals = getVals('calculatedRatios', 'testosteroneCortisolRatio');
  const computedTCVals = sortedDates.map((_, i) => {
    const t = testosteroneVals?.[i], c = cortisolVals?.[i];
    if (!isFiniteNum(t) || !isFiniteNum(c) || t < 0 || c <= 0 || !sharesCollection('testosteroneCortisolRatio', i)) return null;
    // Canonical SI/ANZ molar ratio: T (nmol/L) ÷ Cortisol (nmol/L).
    // US display converts × 794.98 → T (ng/dL) ÷ Cortisol (µg/dL).
    return Math.round((t / c) * 10000) / 10000;
  });
  applyConventionSensitiveRatio('testosteroneCortisolRatio', computedTCVals, directTCVals, 'Reported T:C convention unverified');

  const directDheaSCVals = getVals('calculatedRatios', 'dheaSCortisolRatio');
  const computedDheaSCVals = sortedDates.map((_, i) => {
    const d = dheaSVals?.[i], c = cortisolVals?.[i];
    if (!isFiniteNum(d) || !isFiniteNum(c) || d < 0 || c <= 0 || !sharesCollection('dheaSCortisolRatio', i)) return null;
    // Canonical SI/ANZ molar ratio: (DHEA-S µmol/L × 1000) ÷ Cortisol nmol/L.
    // US display converts × 1.0171 → DHEA-S (µg/dL) ÷ Cortisol (µg/dL).
    return Math.round(((d * 1000) / c) * 100) / 100;
  });
  applyConventionSensitiveRatio('dheaSCortisolRatio', computedDheaSCVals, directDheaSCVals, 'Reported DHEA-S/Cortisol convention unverified');

  const directTDhtVals = getVals('calculatedRatios', 'testosteroneDhtRatio');
  const computedTDhtVals = sortedDates.map((_, i) => {
    const t = testosteroneVals?.[i], dht = dhtVals?.[i];
    if (!isFiniteNum(t) || !isFiniteNum(dht) || t < 0 || dht <= 0 || !sharesCollection('testosteroneDhtRatio', i)) return null;
    // Canonical SI/ANZ molar ratio: T (nmol/L) ÷ DHT (nmol/L).
    // US display converts × 0.9922 → T (ng/dL) ÷ DHT (ng/dL).
    return Math.round((t / dht) * 100) / 100;
  });
  applyConventionSensitiveRatio('testosteroneDhtRatio', computedTDhtVals, directTDhtVals, 'Reported T:DHT convention unverified');

  const directWbvVals = getVals('calculatedRatios', 'estimatedWholeBloodViscosity');
  const computedWbvVals = sortedDates.map((_, i) => {
    const hct = hematocritVals?.[i], tp = totalProteinVals?.[i];
    if (!isFiniteNum(hct) || !isFiniteNum(tp) || hct <= 0 || tp <= 0 || !sharesCollection('estimatedWholeBloodViscosity', i)) return null;
    // de Simone et al. (1990) high-shear (208 s^-1) WBV in cP:
    // (0.12 × Hct%) + (0.17 × Total Protein g/dL) − 2.07
    const wbv = (0.12 * hct) + (0.17 * (tp * 0.1)) - 2.07;
    return wbv > 0 ? Math.round(wbv * 100) / 100 : null;
  });
  applyConventionSensitiveRatio('estimatedWholeBloodViscosity', computedWbvVals, directWbvVals, 'Reported WBV shear rate unverified');

  // Context-dependent reference guidance for reproductive/endocrine ratios.
  const normalizeReproState = (value: unknown) => String(value || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const resolveNonCyclingFemaleLabel = (ctx: LabCollectionContext | undefined) => {
    const raw = normalizeReproState(ctx?.menopauseStatus || ctx?.cycleStatus || profileContext.menopauseStatus || profileContext.cycleStatus);
    if (['postmenopause', 'postmenopausal', 'menopause', 'menopausal'].includes(raw)) return 'Postmenopause context';
    if (['pregnant', 'pregnancy'].includes(raw)) return 'Pregnancy context';
    if (['breastfeeding', 'lactating', 'lactation', 'postpartum'].includes(raw)) return 'Postpartum / breastfeeding context';
    if (['absent', 'amenorrhea', 'amenorrheic', 'no_cycle', 'absent_cycle'].includes(raw)) return 'Absent-cycle context';
    if (['perimenopause', 'perimenopausal'].includes(raw)) return 'Perimenopause context';
    return null;
  };
  const isHormoneTherapyContext = (ctx: LabCollectionContext | undefined) =>
    !!profileContext.hormoneTherapy || ctx?.hormoneTherapy === true || isHormonalContraception(ctx?.contraception ?? ctx?.contraceptive);
  const resolveFemalePhaseInfo = (componentKeys: Array<[string, string]>, dateStr: string, i: number) => {
    for (const [catKey, mKey] of componentKeys) {
      const comp = data.categories[catKey]?.markers?.[mKey];
      const phaseLabel = comp?.phaseLabels?.[i];
      if (phaseLabel) {
        const phase = phaseLabel.toLowerCase() as CyclePhase;
        return {
          phase,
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
      const recorded = getRecordedDrawPhase(ctx);
      if (recorded) {
        return {
          phase: recorded.phase,
          phaseLabel: recorded.phaseName,
          phaseDisplayLabel: recorded.phaseDetailName,
          cycleDay: recorded.cycleDay,
          source: recorded.source,
        };
      }
    }
    return null;
  };
  const attachFemalePhaseMetadata = (markerKey: string, componentKeys: Array<[string, string]>) => {
    if (state.profileSex !== 'female') return;
    const marker = ratios.markers[markerKey];
    if (!marker) return;
    const resolved = sortedDates.map((dateStr, i) => {
      if (marker.values?.[i] == null) return null;
      const ctx = collectionContext(dateStr, `${componentKeys[0]![0]}.${componentKeys[0]![1]}`);
      if (isHormoneTherapyContext(ctx) || resolveNonCyclingFemaleLabel(ctx)) return null;
      return resolveFemalePhaseInfo(componentKeys, dateStr, i);
    });
    if (!resolved.some(Boolean)) return;
    marker.phaseLabels = resolved.map(p => p?.phaseLabel || null);
    marker.phaseDisplayLabels = resolved.map(p => p?.phaseDisplayLabel || null);
    marker.phaseCycleDays = resolved.map(p => p?.cycleDay ?? null);
    marker.phaseSources = resolved.map(p => p?.source || null);
  };
  const setReproductiveContextGuidance = (
    markerKey: string,
    respectImportOverride: boolean,
    resolveGuidance: (dateStr: string, index: number) => ContextGuidance,
  ) => {
    const marker = ratios.markers[markerKey];
    if (!marker) return;
    if (respectImportOverride ? hasReferenceOverride(`calculatedRatios.${markerKey}`) : marker.referenceRangeSource === 'manual') return;
    const guidance = sortedDates.map((dateStr, i) => (marker.values?.[i] == null ? null : resolveGuidance(dateStr, i)));
    if (!guidance.some(Boolean)) return;
    marker.contextRefRanges = guidance.map(item => item?.range || null);
    marker.contextRangeLabels = guidance.map(item => item?.label || null);
    const guidanceSources = guidance.map(item => item?.requiresSources ?? null);
    if (guidanceSources.some(Boolean)) marker.contextGuidanceSources = guidanceSources;
    else delete marker.contextGuidanceSources;
  };
  const resolveCommonReproGate = (dateStr: string, primaryKey: string): ContextGuidance => {
    const sex = state.profileSex === 'female' ? 'female' : state.profileSex === 'male' ? 'male' : null;
    if (!sex) return { range: { min: null, max: null }, label: 'Requires sex & age context' };
    const age = wholeAgeAtDate(state.profileDob, dateStr);
    if (age == null) return { range: { min: null, max: null }, label: 'Requires date of birth for age-adjusted guidance' };
    if (age < 18) return { range: { min: null, max: null }, label: 'Adult guidance only (18+)' };
    const ctx = collectionContext(dateStr, primaryKey);
    if (isHormoneTherapyContext(ctx)) {
      return {
        range: { min: null, max: null },
        label: sex === 'female' ? 'Hormone therapy / contraception context' : 'Hormone therapy / TRT context',
        requiresSources: HORMONE_THERAPY_SOURCES,
      };
    }
    if (sex === 'female') {
      const nonCyclingLabel = resolveNonCyclingFemaleLabel(ctx);
      if (nonCyclingLabel) return { range: { min: null, max: null }, label: nonCyclingLabel, requiresSources: INSIGHT_CARD_SOURCES };
    }
    return null;
  };
  const sampleHourFor = (dateStr: string, primaryKey: string) => {
    const ctx = collectionContext(dateStr, primaryKey);
    return parseSampleHour(ctx?.sampleTime || ctx?.drawTime || ctx?.collectionTime);
  };
  const isNonMorningMaleDraw = (dateStr: string, primaryKey: string) => {
    const hour = sampleHourFor(dateStr, primaryKey);
    return hour != null && (hour < 7 || hour > 10);
  };

  attachFemalePhaseMetadata('testosteroneEstradiolRatio', [['hormones', 'estradiol']]);
  setReproductiveContextGuidance('testosteroneEstradiolRatio', false, (dateStr, i) => {
    if (computedTE2Vals[i] == null && isFiniteNum(directTE2Vals?.[i])) {
      return { range: { min: null, max: null }, label: 'Reported T:E2 convention unverified' };
    }
    const gate = resolveCommonReproGate(dateStr, 'hormones.testosterone');
    if (gate) return gate;
    const age = wholeAgeAtDate(state.profileDob, dateStr);
    if (state.profileSex === 'male') {
      if (isNonMorningMaleDraw(dateStr, 'hormones.testosterone')) {
        return { range: { min: null, max: null }, label: 'Non-morning sample — T:E2 may read lower' };
      }
      if (age != null && age >= 70) {
        return { range: { min: null, max: null }, label: 'Older-adult male context (70+)' };
      }
      if (age != null && age >= 50) {
        return { range: { min: 75.6, max: 283.6 }, label: 'Age-adjusted male guidance (50–69)' };
      }
      return { range: { min: 94.5, max: 283.6 }, label: age != null ? 'Adult male guidance (18–49)' : 'Adult male guidance' };
    }
    const phaseInfo = resolveFemalePhaseInfo([['hormones', 'estradiol']], dateStr, i);
    if (phaseInfo) return { range: { min: null, max: null }, label: `${phaseInfo.phaseLabel} phase context`, requiresSources: INSIGHT_CARD_SOURCES };
    if (age != null && age >= 52 && !profileContext.cycleStatus && !collectionContext(dateStr, 'hormones.estradiol')?.cycleStatus) {
      return { range: { min: null, max: null }, label: 'Add cycle or menopause status', requiresSources: INSIGHT_CARD_SOURCES };
    }
    return { range: { min: null, max: null }, label: 'Requires cycle phase context' };
  });

  attachFemalePhaseMetadata('lhFshRatio', [['hormones', 'lh'], ['hormones', 'fsh']]);
  setReproductiveContextGuidance('lhFshRatio', true, (dateStr, i) => {
    const gate = resolveCommonReproGate(dateStr, 'hormones.lh');
    if (gate) return gate;
    const age = wholeAgeAtDate(state.profileDob, dateStr);
    if (state.profileSex === 'male') {
      return { range: { min: null, max: null }, label: 'Male gonadotropin context' };
    }
    const phaseInfo = resolveFemalePhaseInfo([['hormones', 'lh'], ['hormones', 'fsh']], dateStr, i);
    if (phaseInfo) {
      if (phaseInfo.phase === 'menstrual' || phaseInfo.phase === 'follicular') {
        return {
          range: { min: 0.5, max: 2.0 },
          label: phaseInfo.phase === 'menstrual' ? 'Early-cycle guidance' : 'Follicular phase guidance',
          requiresSources: INSIGHT_CARD_SOURCES,
        };
      }
      if (phaseInfo.phase === 'ovulatory') {
        return { range: { min: null, max: null }, label: 'Ovulatory surge — LH/FSH naturally elevated', requiresSources: INSIGHT_CARD_SOURCES };
      }
      return { range: { min: null, max: null }, label: 'Luteal phase context', requiresSources: INSIGHT_CARD_SOURCES };
    }
    if (age != null && age >= 52 && !profileContext.cycleStatus && !collectionContext(dateStr, 'hormones.lh')?.cycleStatus) {
      return { range: { min: null, max: null }, label: 'Add cycle or menopause status', requiresSources: INSIGHT_CARD_SOURCES };
    }
    return { range: { min: null, max: null }, label: 'Requires cycle phase context' };
  });

  attachFemalePhaseMetadata('progesteroneEstradiolRatio', [['hormones', 'progesterone'], ['hormones', 'estradiol']]);
  setReproductiveContextGuidance('progesteroneEstradiolRatio', false, (dateStr, i) => {
    if (computedP4E2Vals[i] == null && isFiniteNum(directP4E2Vals?.[i])) {
      return { range: { min: null, max: null }, label: 'Reported P4:E2 convention unverified' };
    }
    const gate = resolveCommonReproGate(dateStr, 'hormones.progesterone');
    if (gate) return gate;
    const age = wholeAgeAtDate(state.profileDob, dateStr);
    if (state.profileSex === 'male') {
      return { range: { min: null, max: null }, label: 'Luteal female metric — male context only' };
    }
    const phaseInfo = resolveFemalePhaseInfo([['hormones', 'progesterone'], ['hormones', 'estradiol']], dateStr, i);
    if (phaseInfo) {
      if (phaseInfo.phase === 'luteal') {
        return { range: { min: 86.6, max: 433.1 }, label: 'Luteal phase guidance', requiresSources: INSIGHT_CARD_SOURCES };
      }
      return { range: { min: null, max: null }, label: `${phaseInfo.phaseLabel} phase — luteal ratio not applicable`, requiresSources: INSIGHT_CARD_SOURCES };
    }
    if (age != null && age >= 52 && !profileContext.cycleStatus && !collectionContext(dateStr, 'hormones.progesterone')?.cycleStatus) {
      return { range: { min: null, max: null }, label: 'Add cycle or menopause status', requiresSources: INSIGHT_CARD_SOURCES };
    }
    return { range: { min: null, max: null }, label: 'Requires luteal cycle phase context' };
  });

  setReproductiveContextGuidance('testosteroneLhRatio', false, (dateStr, i) => {
    if (computedTLhVals[i] == null && isFiniteNum(directTLhVals?.[i])) {
      return { range: { min: null, max: null }, label: 'Reported T:LH convention unverified' };
    }
    const gate = resolveCommonReproGate(dateStr, 'hormones.testosterone');
    if (gate) return gate;
    const age = wholeAgeAtDate(state.profileDob, dateStr);
    if (state.profileSex === 'female') {
      return { range: { min: null, max: null }, label: 'Male Leydig-reserve metric — female context only' };
    }
    if (isNonMorningMaleDraw(dateStr, 'hormones.testosterone')) {
      return { range: { min: null, max: null }, label: 'Non-morning sample — T:LH may read lower' };
    }
    if (age != null && age >= 70) {
      return { range: { min: null, max: null }, label: 'Older-adult male context (70+)' };
    }
    if (age != null && age >= 50) {
      return { range: { min: 1.5, max: 12.0 }, label: 'Age-adjusted male context (50–69)' };
    }
    return { range: { min: 2.0, max: 12.0 }, label: age != null ? 'Adult male Leydig-reserve guidance (18–49)' : 'Adult male Leydig-reserve guidance' };
  });

  setReproductiveContextGuidance('testosteroneCortisolRatio', false, (dateStr, i) => {
    if (computedTCVals[i] == null && isFiniteNum(directTCVals?.[i])) {
      return { range: { min: null, max: null }, label: 'Reported T:C convention unverified' };
    }
    const gate = resolveCommonReproGate(dateStr, 'hormones.testosterone');
    if (gate) return gate;
    const hour = sampleHourFor(dateStr, 'hormones.cortisol') ?? sampleHourFor(dateStr, 'hormones.testosterone');
    if (hour == null) {
      return { range: { min: null, max: null }, label: 'Morning sample time required (07:00–10:00)' };
    }
    if (hour < 7 || hour > 10) {
      return { range: { min: null, max: null }, label: 'Non-morning sample — morning T:C guidance not applicable' };
    }
    const age = wholeAgeAtDate(state.profileDob, dateStr);
    if (state.profileSex === 'female') {
      return { range: { min: null, max: null }, label: 'Morning female anabolic-stress context' };
    }
    if (age != null && age >= 70) {
      return { range: { min: null, max: null }, label: 'Older-adult male context (70+)' };
    }
    if (age != null && age >= 50) {
      return { range: { min: 0.02, max: 0.12 }, label: 'Age-adjusted morning male context (50–69)' };
    }
    return { range: { min: 0.025, max: 0.12 }, label: age != null ? 'Morning adult male context (18–49)' : 'Morning adult male context' };
  });

  setReproductiveContextGuidance('dheaSCortisolRatio', false, (dateStr, i) => {
    if (computedDheaSCVals[i] == null && isFiniteNum(directDheaSCVals?.[i])) {
      return { range: { min: null, max: null }, label: 'Reported DHEA-S/Cortisol convention unverified' };
    }
    const gate = resolveCommonReproGate(dateStr, 'hormones.dheaS');
    if (gate) return gate;
    const hour = sampleHourFor(dateStr, 'hormones.cortisol') ?? sampleHourFor(dateStr, 'hormones.dheaS');
    if (hour == null) {
      return { range: { min: null, max: null }, label: 'Morning sample time required (07:00–10:00)' };
    }
    if (hour < 7 || hour > 10) {
      return { range: { min: null, max: null }, label: 'Non-morning sample — morning DHEA-S/Cortisol guidance not applicable' };
    }
    const age = wholeAgeAtDate(state.profileDob, dateStr);
    const sexLabel = state.profileSex === 'female' ? 'female' : 'male';
    const ageBand = age == null ? '' : age >= 70 ? ' (70+)' : age >= 50 ? ' (50–69)' : ' (18–49)';
    return { range: { min: null, max: null }, label: `Morning adult ${sexLabel} adrenal-balance context${ageBand}` };
  });

  setReproductiveContextGuidance('testosteroneDhtRatio', false, (dateStr, i) => {
    if (computedTDhtVals[i] == null && isFiniteNum(directTDhtVals?.[i])) {
      return { range: { min: null, max: null }, label: 'Reported T:DHT convention unverified' };
    }
    const gate = resolveCommonReproGate(dateStr, 'hormones.testosterone');
    if (gate) return gate;
    const age = wholeAgeAtDate(state.profileDob, dateStr);
    if (state.profileSex === 'female') {
      return { range: { min: null, max: null }, label: 'Female 5α-reductase context' };
    }
    if (isNonMorningMaleDraw(dateStr, 'hormones.testosterone')) {
      return { range: { min: null, max: null }, label: 'Non-morning sample — T:DHT may read lower' };
    }
    if (age != null && age >= 70) {
      return { range: { min: null, max: null }, label: 'Older-adult male context (70+)' };
    }
    return {
      range: { min: 7.0, max: 20.0 },
      label: age == null
        ? 'Adult male 5α-reductase context'
        : age >= 50
          ? 'Adult male 5α-reductase context (50–69)'
          : 'Adult male 5α-reductase context (18–49)',
    };
  });

  setReproductiveContextGuidance('estimatedWholeBloodViscosity', false, (dateStr, i) => {
    if (computedWbvVals[i] == null && isFiniteNum(directWbvVals?.[i])) {
      return { range: { min: null, max: null }, label: 'Reported WBV shear rate unverified' };
    }
    const age = wholeAgeAtDate(state.profileDob, dateStr);
    if (age == null) {
      return { range: { min: null, max: null }, label: 'Requires date of birth for adult WBV range' };
    }
    if (age < 18) {
      return { range: { min: null, max: null }, label: 'Adult equation only (18+)' };
    }
    const hct = hematocritVals?.[i], tp = totalProteinVals?.[i];
    if (!isFiniteNum(hct) || !isFiniteNum(tp) || hct < 32 || hct > 53 || tp < 54 || tp > 95) {
      return { range: { min: null, max: null }, label: 'Outside de Simone validated input range' };
    }
    if (state.profileSex === 'female') {
      return { range: { min: 3.2, max: 4.8 }, label: 'Estimated high-shear adult female range' };
    }
    if (state.profileSex === 'male') {
      return { range: { min: 3.6, max: 5.2 }, label: 'Estimated high-shear adult male range' };
    }
    return { range: { min: 3.2, max: 5.2 }, label: 'Estimated high-shear adult range' };
  });

  // Auto-calculate Free Androgen Index (hormones.fai = 100 × T_nmol/L ÷ SHBG_nmol/L)
  // whenever a lab report did not already provide FAI for that draw.
  const faiMarker = data.categories.hormones?.markers?.fai;
  if (faiMarker) {
    const directFaiVals = faiMarker.values?.slice() || [];
    const faiDeps = ['hormones.testosterone', 'hormones.shbg'];
    const computedFaiVals = sortedDates.map((_, i) => {
      const t = testosteroneVals?.[i], shbg = shbgVals?.[i];
      if (!isFiniteNum(t) || !isFiniteNum(shbg) || t < 0 || shbg <= 0) return null;
      return Math.round(((t / shbg) * 100) * 100) / 100;
    });
    faiMarker.values = computedFaiVals.map((value, i) =>
      (isFiniteNum(directFaiVals[i]) ? directFaiVals[i]! : null)
      ?? (value != null && sharesCollection('fai', i, faiDeps) ? value : null)
    );
    faiMarker.contextDependencies = sortedDates.map((_, i) =>
      faiMarker.values?.[i] != null && !isFiniteNum(directFaiVals[i]) ? faiDeps : []
    );
    for (const [i, deps] of faiMarker.contextDependencies.entries()) {
      if (!deps.length) continue;
      const day = labCollections?.[sortedDates[i]!];
      const collection = day?.[deps[0]!];
      if (day && collection && !day['hormones.fai']) day['hormones.fai'] = collection;
    }
    if (!hasReferenceOverride('hormones.fai')) {
      const faiGuidance: ContextGuidance[] = sortedDates.map((dateStr, i) => {
        if (faiMarker.values?.[i] == null) return null;
        const sex = state.profileSex === 'female' ? 'female' : state.profileSex === 'male' ? 'male' : null;
        if (!sex) return { range: { min: null, max: null }, label: 'Requires sex context' };
        const age = wholeAgeAtDate(state.profileDob, dateStr);
        if (age != null && age < 18) return { range: { min: null, max: null }, label: 'Adult reference only (18+)' };
        const ctx = collectionContext(dateStr, 'hormones.fai');
        if (isHormoneTherapyContext(ctx)) {
          return {
            range: { min: null, max: null },
            label: sex === 'female' ? 'Hormone therapy / contraception context' : 'Hormone therapy / TRT context',
            requiresSources: HORMONE_THERAPY_SOURCES,
          };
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
