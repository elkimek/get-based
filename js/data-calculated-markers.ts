// data-calculated-markers.js — derived ratios and biological-age calculations

import { state } from './state.js';
import { getBiologyProfileContext } from './profile-context.js';
import { fractionalAgeAtDate, parseSampleHour, wholeAgeAtDate } from './marker-context-ranges.js';
import { isHormonalContraception } from './cycle-summary.js';
import { getRecordedDrawPhase, isNonCyclingOrHormonalContext, type CyclePhase } from './cycle-draw-phases.js';
import { sameLabViewCollection, type LabViewCollections } from './lab-view-collections.js';
import { MARKER_SCHEMA, OPTIMAL_RANGES } from './schema.js';

import type { MarkerViewData, MarkerValues, MarkerViewRange } from './data-view-types.js';
import type { LabCollectionContext } from '../types/lab-data.js';
type MarkerValueGetter = () => MarkerValues | null | undefined;
type BortzFeature = [MarkerValueGetter | 'age' | 'crp', number, number, boolean, number | null, 'ceil' | 'floor' | null, (number | undefined)?];
interface CalculatedMarkerInput {
  data: MarkerViewData;
  sortedDates: string[];
  entryContextByDate: Record<string, LabCollectionContext>;
  refOverrides: Record<string, unknown>;
  labCollections?: LabViewCollections;
}
type ContextGuidance = {range: MarkerViewRange; label: string} | null;

const calculatedInputs: Record<string, string[]> = {
  tgHdlRatio: ['lipids.triglycerides', 'lipids.hdl'], ldlHdlRatio: ['lipids.ldl', 'lipids.hdl'],
  cholHdlRatio: ['lipids.cholesterol', 'lipids.hdl'], apoBapoAIRatio: ['lipids.apoB', 'lipids.apoAI'],
  nlr: ['differential.neutrophils', 'differential.lymphocytes'], plr: ['hematology.platelets', 'differential.lymphocytes'],
  mlr: ['differential.monocytes', 'differential.lymphocytes'], deRitisRatio: ['biochemistry.ast', 'biochemistry.alt'],
  cd4Cd8Ratio: ['lymphocyteSubsets.cd4', 'lymphocyteSubsets.cd8'],
  lmr: ['differential.lymphocytes', 'differential.monocytes'],
  testosteroneEstradiolRatio: ['hormones.testosterone', 'hormones.estradiol'],
  lhFshRatio: ['hormones.lh', 'hormones.fsh'],
  progesteroneEstradiolRatio: ['hormones.progesterone', 'hormones.estradiol'],
  testosteroneLhRatio: ['hormones.testosterone', 'hormones.lh'],
  testosteroneCortisolRatio: ['hormones.testosterone', 'hormones.cortisol'],
  dheaSCortisolRatio: ['hormones.dheaS', 'hormones.cortisol'],
  testosteroneDhtRatio: ['hormones.testosterone', 'hormones.dht'],
  estimatedWholeBloodViscosity: ['hematology.hematocrit', 'proteins.totalProtein'],
  copperZincRatio: ['electrolytes.copper', 'electrolytes.zinc'], ft3ft4Ratio: ['thyroid.ft3', 'thyroid.ft4'],
  bunCreatRatio: ['biochemistry.urea', 'biochemistry.creatinine'],
  freeWaterDeficit: ['electrolytes.sodium', '@wearables', '@insight-cards'],
  crpHdlRatio: ['proteins.hsCRP', 'lipids.hdl'], atherogenicIndexPlasma: ['lipids.triglycerides', 'lipids.hdl'],
  tygIndex: ['lipids.triglycerides', 'biochemistry.glucose'],
  albuminGlobulinRatio: ['proteins.albumin'], fib4Index: ['biochemistry.ast', 'biochemistry.alt', 'hematology.platelets', '@insight-cards'],
  systemicImmuneInflammationIndex: ['hematology.platelets', 'differential.neutrophils', 'differential.lymphocytes'],
  anionGap: ['electrolytes.sodium', 'electrolytes.chloride', 'biochemistry.bicarbonate'],
  phenoAge: ['proteins.albumin', 'biochemistry.creatinine', 'biochemistry.glucose', 'proteins.hsCRP', 'differential.lymphocytesPct', 'hematology.mcv', 'hematology.rdwcv', 'biochemistry.alp', 'hematology.wbc', '@insight-cards'],
  bortzAge: ['proteins.albumin', 'biochemistry.alp', 'biochemistry.urea', 'lipids.cholesterol', 'biochemistry.creatinine', 'biochemistry.cystatinC', 'diabetes.hba1c', 'proteins.hsCRP', 'biochemistry.ggt', 'hematology.rbc', 'hematology.mcv', 'hematology.rdwcv', 'differential.monocytes', 'differential.neutrophils', 'differential.lymphocytesPct', 'biochemistry.alt', 'hormones.shbg', 'vitamins.vitaminD', 'biochemistry.glucose', 'hematology.mch', 'lipids.apoAI', '@insight-cards'],
  biologicalAge: [],
};

/**
 * Populate calculated-marker values and date-specific guidance in-place.
 */
export function populateCalculatedMarkers({ data, sortedDates, entryContextByDate, refOverrides, labCollections }: CalculatedMarkerInput) {
  // Calculate ratios from component markers
  const ratios = data.categories.calculatedRatios;
  if (ratios) {
    const reportedValues = Object.fromEntries(Object.entries(ratios.markers).map(([key, marker]) => [key, marker.values?.slice() || []]));
    const getVals = (catKey: string, markerKey: string) => {
      const cat = data.categories[catKey];
      return cat && cat.markers[markerKey] ? cat.markers[markerKey]!.values : null;
    };
    const sharesCollection = (markerKey: string, i: number, dependencies = calculatedInputs[markerKey]!) => {
      const date = sortedDates[i]!;
      return !labCollections?.[date] || sameLabViewCollection(labCollections, date, dependencies.filter(key => !key.startsWith('@')));
    };
    const collectionContext = (date: string, key: string) =>
      labCollections?.[date]?.[key]?.context ?? entryContextByDate[date];
    const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
    const divide = (numVals: MarkerValues | null | undefined, denVals: MarkerValues | null | undefined) => {
      if (!numVals || !denVals) return sortedDates.map(() => null);
      return sortedDates.map((_, i) => {
        const n = numVals[i], d = denVals[i];
        if (!isFiniteNum(n) || !isFiniteNum(d) || d <= 0) return null;
        const ratio = Math.round((n / d) * 1000) / 1000;
        return Number.isFinite(ratio) ? ratio : null;
      });
    };
    // A value explicitly printed by the reporting lab is the canonical value
    // for that draw. Calculate the ratio only when the report did not provide
    // it, so rounding/formula differences never create a second visible value.
    const preferDirectReport = (key: string, direct: MarkerValues | null | undefined, computed: MarkerValues) =>
      computed.map((value, i) => (isFiniteNum(direct?.[i]) ? direct![i]! : null) ?? (value != null && sharesCollection(key, i) ? value : null));
    const hasReferenceOverride = (dotKey: string) => {
      const override = refOverrides[dotKey];
      return !!override && (Object.prototype.hasOwnProperty.call(override, 'refMin')
        || Object.prototype.hasOwnProperty.call(override, 'refMax'));
    };
    const hasOptimalOverride = (dotKey: string) => {
      const override = refOverrides[dotKey];
      return !!override && (Object.prototype.hasOwnProperty.call(override, 'optimalMin')
        || Object.prototype.hasOwnProperty.call(override, 'optimalMax'));
    };
    const recomputedPreferred: Record<string, MarkerValues> = {};
    const applyConventionSensitiveRatio = (
      markerKey: string,
      computedVals: MarkerValues,
      directVals: MarkerValues | null | undefined,
      unverifiedLabel: string,
      extraLabel?: (date: string, index: number) => string | null,
    ) => {
      const marker = ratios.markers[markerKey]!;
      if (marker.referenceRangeSource === 'import') {
        const defaults = MARKER_SCHEMA.calculatedRatios!.markers[markerKey]!;
        marker.refMin = state.profileSex === 'female' && defaults.refMin_f !== undefined ? defaults.refMin_f : defaults.refMin;
        marker.refMax = state.profileSex === 'female' && defaults.refMax_f !== undefined ? defaults.refMax_f : defaults.refMax;
        delete marker.referenceRangeSource;
      }
      if (marker.optimalRangeSource === 'import') {
        const defaults = OPTIMAL_RANGES[`calculatedRatios.${markerKey}`];
        if (defaults) {
          marker.optimalMin = state.profileSex === 'female' && defaults.optimalMin_f !== undefined ? defaults.optimalMin_f : defaults.optimalMin;
          marker.optimalMax = state.profileSex === 'female' && defaults.optimalMax_f !== undefined ? defaults.optimalMax_f : defaults.optimalMax;
        }
        delete marker.optimalRangeSource;
      }
      recomputedPreferred[markerKey] = computedVals;
      marker.values = computedVals.map((value, i) => value ?? (isFiniteNum(directVals?.[i]) ? directVals![i]! : null));
      const labels = sortedDates.map((date, i) => {
        const extra = extraLabel?.(date, i);
        if (extra) return extra;
        if (computedVals[i] == null && isFiniteNum(directVals?.[i])) return unverifiedLabel;
        return null;
      });
      if (labels.some(Boolean)) {
        const unavailable = labels.map(label => label ? { min: null, max: null } : null);
        if (marker.referenceRangeSource !== 'manual') {
          marker.contextRefRanges = unavailable;
          marker.contextRangeLabels = labels;
        }
        if (marker.optimalRangeSource !== 'manual') {
          marker.contextOptimalRanges = unavailable;
          marker.contextOptimalRangeLabels = labels;
        }
      }
    };
    const setContextGuidance = (markerKey: string, resolveGuidance: (dateStr: string, index: number) => ContextGuidance) => {
      if (hasReferenceOverride(`calculatedRatios.${markerKey}`)) return;
      const marker = ratios.markers[markerKey];
      if (!marker) return;
      const guidance = sortedDates.map((dateStr, i) => resolveGuidance(dateStr, i));
      if (!guidance.some(Boolean)) return;
      marker.contextRefRanges = guidance.map(item => item?.range || null);
      marker.contextRangeLabels = guidance.map(item => item?.label || null);
    };
    // Helper: chronological age at blood draw date
    const _ageAt = (dateStr: string) => fractionalAgeAtDate(state.profileDob, dateStr);
    const setReportedRatio = (markerKey: string, numeratorCategory: string, numeratorKey: string, denominatorCategory: string, denominatorKey: string) => {
      const direct = getVals('calculatedRatios', markerKey);
      ratios.markers[markerKey]!.values = preferDirectReport(markerKey, direct,
        divide(getVals(numeratorCategory, numeratorKey), getVals(denominatorCategory, denominatorKey)));
    };
    setReportedRatio('tgHdlRatio', 'lipids', 'triglycerides', 'lipids', 'hdl');
    setReportedRatio('ldlHdlRatio', 'lipids', 'ldl', 'lipids', 'hdl');
    const directCholHdlVals = getVals('calculatedRatios', 'cholHdlRatio');
    const computedCholHdlVals = divide(getVals('lipids', 'cholesterol'), getVals('lipids', 'hdl'));
    ratios.markers.cholHdlRatio!.values = preferDirectReport('cholHdlRatio', directCholHdlVals, computedCholHdlVals);
    setReportedRatio('apoBapoAIRatio', 'lipids', 'apoB', 'lipids', 'apoAI');
    setReportedRatio('nlr', 'differential', 'neutrophils', 'differential', 'lymphocytes');
    setReportedRatio('plr', 'hematology', 'platelets', 'differential', 'lymphocytes');
    setReportedRatio('mlr', 'differential', 'monocytes', 'differential', 'lymphocytes');
    // Count ratios use matching canonical units and one date column. Never
    // substitute percentages, borrow another date or invert a rounded MLR.
    const setCountRatio = (markerKey: string, category: string, numerator: string, denominator: string) => {
      const nValues = getVals(category, numerator);
      const dValues = getVals(category, denominator);
      const computed = sortedDates.map((_, i) => {
        const n = nValues?.[i], d = dValues?.[i];
        if (n == null || d == null || !Number.isFinite(n) || !Number.isFinite(d) || n < 0 || d <= 0) return null;
        const ratio = Math.round((n / d) * 1000) / 1000;
        return Number.isFinite(ratio) ? ratio : null;
      });
      ratios.markers[markerKey]!.values = preferDirectReport(markerKey, getVals('calculatedRatios', markerKey), computed);
    };
    setCountRatio('cd4Cd8Ratio', 'lymphocyteSubsets', 'cd4', 'cd8');
    setCountRatio('lmr', 'differential', 'lymphocytes', 'monocytes');
    setReportedRatio('deRitisRatio', 'biochemistry', 'ast', 'biochemistry', 'alt');
    setReportedRatio('copperZincRatio', 'electrolytes', 'copper', 'electrolytes', 'zinc');
    setReportedRatio('ft3ft4Ratio', 'thyroid', 'ft3', 'thyroid', 'ft4');

    // Reproductive hormone ratios — require same collection and sex/age/cycle/therapy context.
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

    // BUN/Creatinine Ratio — computed in US units: (urea×2.801) / (creatinine×0.01131)
    const ureaVals = getVals('biochemistry', 'urea');
    const creatVals = getVals('biochemistry', 'creatinine');
    const directBunCreatVals = getVals('calculatedRatios', 'bunCreatRatio');
    const computedBunCreatVals = sortedDates.map((_, i) => {
      const u = ureaVals?.[i], c = creatVals?.[i];
      if (!isFiniteNum(u) || !isFiniteNum(c) || u < 0 || c <= 0 || !sharesCollection('bunCreatRatio', i)) return null;
      return Math.round((u * 2.801) / (c * 0.01131) * 10) / 10;
    });
    applyConventionSensitiveRatio('bunCreatRatio', computedBunCreatVals, directBunCreatVals, 'Reported BUN/Creatinine convention unverified');

    // Free Water Deficit — TBW × (Na/140 − 1), uses latest weight or 70kg fallback.
    // Weight now lives in the wearables summary (single source of truth after
    // the Health Metrics unification; manual entries write kg-canonicalized).
    // Legacy importedData.biometrics.weight is kept as a backstop for old
    // profiles that somehow haven't seen the migration run yet.
    const sodiumVals = getVals('electrolytes', 'sodium');
    const summaryWeight = state.importedData?.wearableSummary?.metrics?.weight?.latest;
    const legacyWeightArr = state.importedData?.biometrics?.weight;
    const legacyWeightEntry = Array.isArray(legacyWeightArr) && legacyWeightArr.length > 0
      ? [...legacyWeightArr].sort((a, b) => String(b?.date || '').localeCompare(String(a?.date || '')))[0]
      : null;
    const legacyWeightRaw = Number(legacyWeightEntry?.value);
    const legacyWeight = Number.isFinite(legacyWeightRaw)
      ? (/^lb/i.test(legacyWeightEntry?.unit || '') ? legacyWeightRaw * 0.45359237 : legacyWeightRaw)
      : null;
    const latestWeight = (typeof summaryWeight === 'number' && isFinite(summaryWeight)) ? summaryWeight : legacyWeight;
    ratios.markers.freeWaterDeficit!.values = sortedDates.map((_, i) => {
      const na = sodiumVals ? sodiumVals[i] : null;
      if (!isFiniteNum(na) || na <= 0) return null;
      const tbwFactor = state.profileSex === 'female' ? 0.5 : 0.6;
      const tbw = (latestWeight || 70) * tbwFactor;
      const fwd = tbw * (na / 140 - 1);
      return Math.round(fwd * 100) / 100;
    });

    // hs-CRP/HDL Ratio — inflammation-lipid composite (hs-CRP only, no standard CRP fallback)
    const directCrpHdlVals = getVals('calculatedRatios', 'crpHdlRatio');
    const computedCrpHdlVals = sortedDates.map((_, i) => {
      const crp = getVals('proteins', 'hsCRP')?.[i] ?? null; // mg/L — requires hs-CRP
      const hdl = getVals('lipids', 'hdl')?.[i]; // mmol/L
      if (!isFiniteNum(crp) || !isFiniteNum(hdl) || crp < 0 || hdl <= 0 || !sharesCollection('crpHdlRatio', i)) return null;
      // App convention: CRP mg/L ÷ HDL mg/dL; published papers rescale this ratio differently.
      return Math.round((crp / (hdl * 38.67)) * 10000) / 10000;
    });
    applyConventionSensitiveRatio('crpHdlRatio', computedCrpHdlVals, directCrpHdlVals, 'Reported hs-CRP/HDL convention unverified');

    const triglycerideVals = getVals('lipids', 'triglycerides');
    const hdlVals = getVals('lipids', 'hdl');
    const glucoseVals = getVals('biochemistry', 'glucose');
    const albuminVals = getVals('proteins', 'albumin');
    const globulinVals = getVals('proteins', 'globulin');
    const totalProteinVals = getVals('proteins', 'totalProtein');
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
    const astVals = getVals('biochemistry', 'ast');
    const altVals = getVals('biochemistry', 'alt');
    const plateletVals = getVals('hematology', 'platelets');
    const neutrophilVals = getVals('differential', 'neutrophils');
    const lymphocyteVals = getVals('differential', 'lymphocytes');

    const directAipVals = getVals('calculatedRatios', 'atherogenicIndexPlasma');
    const computedAipVals = sortedDates.map((_, i) => {
      const triglycerides = triglycerideVals?.[i];
      const hdl = hdlVals?.[i];
      if (!isFiniteNum(triglycerides) || !isFiniteNum(hdl) || triglycerides <= 0 || hdl <= 0 || !sharesCollection('atherogenicIndexPlasma', i)) return null;
      return Math.round(Math.log10(triglycerides / hdl) * 1000) / 1000;
    });
    applyConventionSensitiveRatio('atherogenicIndexPlasma', computedAipVals, directAipVals, 'Reported AIP convention unverified');

    const directTygVals = getVals('calculatedRatios', 'tygIndex');
    const computedTygVals = sortedDates.map((_, i) => {
      const triglycerides = triglycerideVals?.[i];
      const glucose = glucoseVals?.[i];
      if (!isFiniteNum(triglycerides) || !isFiniteNum(glucose) || triglycerides <= 0 || glucose <= 0 || !sharesCollection('tygIndex', i)) return null;
      const triglyceridesMgDl = triglycerides * 88.57;
      const glucoseMgDl = glucose * 18.018;
      return Math.round(Math.log((triglyceridesMgDl * glucoseMgDl) / 2) * 1000) / 1000;
    });
    // Reports may use either ln(TG × glucose / 2) or ln(TG × glucose) / 2.
    // Use a known convention when the source inputs can be paired. The original
    // report value remains stored and can be shown without app guidance.
    applyConventionSensitiveRatio(
      'tygIndex',
      computedTygVals,
      directTygVals,
      'Reported TyG formula unverified',
      (date, i) => computedTygVals[i] != null && collectionContext(date, 'biochemistry.glucose')?.fasting === false ? 'Requires fasting sample' : null,
    );

    const directAlbuminGlobulinVals = getVals('calculatedRatios', 'albuminGlobulinRatio');
    const computedAlbuminGlobulinVals = sortedDates.map((_, i) => {
      const albumin = albuminVals?.[i];
      const measuredGlobulin = globulinVals?.[i];
      const calculatedGlobulin = isFiniteNum(albumin) && isFiniteNum(totalProteinVals?.[i])
        ? totalProteinVals![i]! - albumin
        : null;
      const globulin = isFiniteNum(measuredGlobulin) ? measuredGlobulin : calculatedGlobulin;
      const globulinKey = isFiniteNum(measuredGlobulin) ? 'proteins.globulin' : 'proteins.totalProtein';
      if (!isFiniteNum(albumin) || !isFiniteNum(globulin) || albumin < 0 || globulin <= 0 || !sharesCollection('albuminGlobulinRatio', i, ['proteins.albumin', globulinKey])) return null;
      return Math.round((albumin / globulin) * 1000) / 1000;
    });
    ratios.markers.albuminGlobulinRatio!.values = preferDirectReport('albuminGlobulinRatio', directAlbuminGlobulinVals, computedAlbuminGlobulinVals);

    const directFib4Vals = getVals('calculatedRatios', 'fib4Index');
    const computedFib4Vals = sortedDates.map((dateStr, i) => {
      const age = _ageAt(dateStr);
      const ast = astVals?.[i];
      const alt = altVals?.[i];
      const platelets = plateletVals?.[i];
      if (!isFiniteNum(age) || !isFiniteNum(ast) || !isFiniteNum(alt) || !isFiniteNum(platelets) || ast < 0 || alt <= 0 || platelets <= 0) return null;
      const astUnitsPerLitre = ast * 60;
      const altUnitsPerLitre = alt * 60;
      return Math.round((age * astUnitsPerLitre) / (platelets * Math.sqrt(altUnitsPerLitre)) * 100) / 100;
    });
    ratios.markers.fib4Index!.values = preferDirectReport('fib4Index', directFib4Vals, computedFib4Vals);

    const directSiiVals = getVals('calculatedRatios', 'systemicImmuneInflammationIndex');
    const computedSiiVals = sortedDates.map((_, i) => {
      const platelets = plateletVals?.[i];
      const neutrophils = neutrophilVals?.[i];
      const lymphocytes = lymphocyteVals?.[i];
      if (!isFiniteNum(platelets) || !isFiniteNum(neutrophils) || !isFiniteNum(lymphocytes) || platelets < 0 || neutrophils < 0 || lymphocytes <= 0) return null;
      return Math.round((platelets * neutrophils / lymphocytes) * 10) / 10;
    });
    ratios.markers.systemicImmuneInflammationIndex!.values = preferDirectReport('systemicImmuneInflammationIndex', directSiiVals, computedSiiVals);

    const directAnionGapVals = getVals('calculatedRatios', 'anionGap');
    const sodiumValsForGap = getVals('electrolytes', 'sodium');
    const chlorideVals = getVals('electrolytes', 'chloride');
    const bicarbonateVals = getVals('biochemistry', 'bicarbonate');
    const computedAnionGapVals = sortedDates.map((_, i) => {
      const sodium = sodiumValsForGap?.[i];
      const chloride = chlorideVals?.[i];
      const bicarbonate = bicarbonateVals?.[i];
      if (!isFiniteNum(sodium) || !isFiniteNum(chloride) || !isFiniteNum(bicarbonate)) return null;
      return Math.round((sodium - chloride - bicarbonate) * 10) / 10;
    });
    ratios.markers.anionGap!.values = preferDirectReport('anionGap', directAnionGapVals, computedAnionGapVals);

    // Date-specific guidance augments the broad schema defaults. A range from
    // the user's report or a manual edit takes priority and disables these
    // built-in contextual bands for that marker.

    const immunePopulationGuidance: Record<string, Array<[number, number, number, number, string]>> = {
      nlr: [
        [45, 55, 0.8, 3.44, 'Population range (45–54)'],
        [55, 65, 0.79, 3.53, 'Population range (55–64)'],
        [65, 75, 0.86, 3.92, 'Population range (65–74)'],
        [75, 85, 0.96, 4.53, 'Population range (75–84)'],
        [85, Infinity, 0.89, 5.86, 'Population range (85+)'],
      ],
      plr: [
        [45, 55, 62, 211, 'Population range (45–54)'],
        [55, 65, 60, 226, 'Population range (55–64)'],
        [65, 75, 60, 239, 'Population range (65–74)'],
        [75, 85, 61, 268, 'Population range (75–84)'],
        [85, Infinity, 63, 282, 'Population range (85+)'],
      ],
      systemicImmuneInflammationIndex: [
        [45, 55, 189, 1063, 'Population range (45–54)'],
        [55, 65, 186, 1109, 'Population range (55–64)'],
        [65, 75, 186, 1131, 'Population range (65–74)'],
        [75, 85, 196, 1373, 'Population range (75–84)'],
        [85, Infinity, 205, 1798, 'Population range (85+)'],
      ],
    };
    for (const [markerKey, bands] of Object.entries(immunePopulationGuidance)) {
      setContextGuidance(markerKey, (dateStr) => {
        const age = wholeAgeAtDate(state.profileDob, dateStr);
        if (age == null || age < 45) return null;
        const band = bands.find(([minAge, maxAge]) => age >= minAge && age < maxAge);
        return band ? { range: { min: band[2], max: band[3] }, label: band[4] } : null;
      });
    }

    setContextGuidance('fib4Index', (dateStr, i) => {
      const key = directFib4Vals?.[i] != null ? 'calculatedRatios.fib4Index' : 'biochemistry.ast';
      if (collectionContext(dateStr, key)?.acuteIllness === true) {
        return { range: { min: null, max: null }, label: 'Not validated in acute illness' };
      }
      const age = wholeAgeAtDate(state.profileDob, dateStr);
      if (age == null) return null;
      if (age < 35) return { range: { min: null, max: null }, label: 'Not validated under 35' };
      if (age >= 65) return { range: { min: 0, max: 2.0 }, label: 'AASLD threshold (65+)' };
      return { range: { min: 0, max: 1.3 }, label: 'AASLD threshold (35–64)' };
    });
    const fib4Marker = ratios.markers.fib4Index;
    if (fib4Marker?.contextRefRanges && !hasOptimalOverride('calculatedRatios.fib4Index')) {
      const suppressedLabels = fib4Marker.contextRefRanges.map((range, i) =>
        range && range.min == null && range.max == null ? (fib4Marker.contextRangeLabels?.[i] || null) : null
      );
      if (suppressedLabels.some(Boolean)) {
        const existingOptimalRanges = fib4Marker.contextOptimalRanges;
        const existingOptimalLabels = fib4Marker.contextOptimalRangeLabels;
        fib4Marker.contextOptimalRanges = suppressedLabels.map((label, i) =>
          label ? { min: null, max: null } : (existingOptimalRanges?.[i] ?? null)
        );
        fib4Marker.contextOptimalRangeLabels = suppressedLabels.map((label, i) =>
          label ?? existingOptimalLabels?.[i] ?? null
        );
      }
    }

    // hs-CRP only — standard CRP is a different assay (different sample,
    // different detection range, ~10× higher quantification floor) and
    // substituting silently would corrupt biological-age estimates the user
    // can't see is contaminated. The detail modal already explains the
    // hs-CRP requirement. Returns null when hs-CRP is missing → row drops.
    const _getCRP = (i: number) => getVals('proteins', 'hsCRP')?.[i] ?? null;
    const profileContext = getBiologyProfileContext();
    const creatinineContaminated = !!profileContext.lowMuscleMass;

    // Context-dependent reference guidance for reproductive hormone ratios.
    // Sex, age at draw date, cycle/menopause status, hormone therapy, and draw
    // timing determine whether a numeric guidance band applies or stays contextual.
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
    };
    const resolveCommonReproGate = (dateStr: string, primaryKey: string): ContextGuidance => {
      const sex = state.profileSex === 'female' ? 'female' : state.profileSex === 'male' ? 'male' : null;
      if (!sex) return { range: { min: null, max: null }, label: 'Requires sex & age context' };
      const age = wholeAgeAtDate(state.profileDob, dateStr);
      if (age != null && age < 18) return { range: { min: null, max: null }, label: 'Adult guidance only (18+)' };
      const ctx = collectionContext(dateStr, primaryKey);
      if (isHormoneTherapyContext(ctx)) {
        return { range: { min: null, max: null }, label: sex === 'female' ? 'Hormone therapy / contraception context' : 'Hormone therapy / TRT context' };
      }
      if (sex === 'female') {
        const nonCyclingLabel = resolveNonCyclingFemaleLabel(ctx);
        if (nonCyclingLabel) return { range: { min: null, max: null }, label: nonCyclingLabel };
      }
      return null;
    };
    const isNonMorningMaleDraw = (dateStr: string, primaryKey: string) => {
      const ctx = collectionContext(dateStr, primaryKey);
      const hour = parseSampleHour(ctx?.sampleTime || ctx?.drawTime || ctx?.collectionTime);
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
          // 75.6–283.6 SI molar ≈ 8.0–30.0 in US ng/dL ÷ pg/mL
          return { range: { min: 75.6, max: 283.6 }, label: 'Age-adjusted male guidance (50–69)' };
        }
        // 94.5–283.6 SI molar ≈ 10.0–30.0 in US ng/dL ÷ pg/mL (Pavlovich >= 10 floor)
        return { range: { min: 94.5, max: 283.6 }, label: age != null ? 'Adult male guidance (18–49)' : 'Adult male guidance' };
      }
      const phaseInfo = resolveFemalePhaseInfo([['hormones', 'estradiol']], dateStr, i);
      if (phaseInfo) return { range: { min: null, max: null }, label: `${phaseInfo.phaseLabel} phase context` };
      if (age != null && age >= 52 && !profileContext.cycleStatus && !collectionContext(dateStr, 'hormones.estradiol')?.cycleStatus) {
        return { range: { min: null, max: null }, label: 'Add cycle or menopause status' };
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
          };
        }
        if (phaseInfo.phase === 'ovulatory') {
          return { range: { min: null, max: null }, label: 'Ovulatory surge — LH/FSH naturally elevated' };
        }
        return { range: { min: null, max: null }, label: 'Luteal phase context' };
      }
      if (age != null && age >= 52 && !profileContext.cycleStatus && !collectionContext(dateStr, 'hormones.lh')?.cycleStatus) {
        return { range: { min: null, max: null }, label: 'Add cycle or menopause status' };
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
          // 86.6–433.1 SI molar ≈ 100–500 in US pg/mL ÷ pg/mL
          return { range: { min: 86.6, max: 433.1 }, label: 'Luteal phase guidance' };
        }
        return { range: { min: null, max: null }, label: `${phaseInfo.phaseLabel} phase — luteal ratio not applicable` };
      }
      if (age != null && age >= 52 && !profileContext.cycleStatus && !collectionContext(dateStr, 'hormones.progesterone')?.cycleStatus) {
        return { range: { min: null, max: null }, label: 'Add cycle or menopause status' };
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
        // 1.5–12.0 nmol/U ≈ 43.2–345.8 in US ng/dL ÷ mIU/mL
        return { range: { min: 1.5, max: 12.0 }, label: 'Age-adjusted male context (50–69)' };
      }
      // 2.0–12.0 nmol/U ≈ 57.6–345.8 in US ng/dL ÷ mIU/mL (Andersson et al. 2004)
      return { range: { min: 2.0, max: 12.0 }, label: age != null ? 'Adult male Leydig-reserve guidance (18–49)' : 'Adult male Leydig-reserve guidance' };
    });

    const sampleHourFor = (dateStr: string, primaryKey: string) => {
      const ctx = collectionContext(dateStr, primaryKey);
      return parseSampleHour(ctx?.sampleTime || ctx?.drawTime || ctx?.collectionTime);
    };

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
        // 0.02–0.12 SI molar ≈ 15.9–95.4 in US ng/dL ÷ µg/dL
        return { range: { min: 0.02, max: 0.12 }, label: 'Age-adjusted morning male context (50–69)' };
      }
      // 0.025–0.12 SI molar ≈ 19.9–95.4 in US ng/dL ÷ µg/dL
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
      if (age != null && age < 18) {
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
        const faiGuidance = sortedDates.map((dateStr, i) => {
          if (faiMarker.values?.[i] == null) return null;
          const sex = state.profileSex === 'female' ? 'female' : state.profileSex === 'male' ? 'male' : null;
          if (!sex) return { range: { min: null, max: null }, label: 'Requires sex context' };
          const age = wholeAgeAtDate(state.profileDob, dateStr);
          if (age != null && age < 18) return { range: { min: null, max: null }, label: 'Adult reference only (18+)' };
          const ctx = collectionContext(dateStr, 'hormones.fai');
          if (isHormoneTherapyContext(ctx)) {
            return { range: { min: null, max: null }, label: sex === 'female' ? 'Hormone therapy / contraception context' : 'Hormone therapy / TRT context' };
          }
          return null;
        });
        if (faiGuidance.some(Boolean)) {
          faiMarker.contextRefRanges = faiGuidance.map(item => item?.range || null);
          faiMarker.contextRangeLabels = faiGuidance.map(item => item?.label || null);
        }
      }
    }

    // PhenoAge (Levine 2018) — biological age from 9 biomarkers + chronological age
    ratios.markers.phenoAge!.values = sortedDates.map((dateStr, i) => {
      if (creatinineContaminated || !sharesCollection('phenoAge', i)) return null;
      const age = _ageAt(dateStr);
      if (age == null) return null;
      const albumin_si   = getVals('proteins', 'albumin')?.[i];        // g/L
      const creatinine_si = getVals('biochemistry', 'creatinine')?.[i]; // µmol/L
      const glucose_si   = getVals('biochemistry', 'glucose')?.[i];    // mmol/L
      const crp_si       = _getCRP(i);                                  // mg/L
      const lymphPct_si  = getVals('differential', 'lymphocytesPct')?.[i]; // fraction 0–1
      const mcv          = getVals('hematology', 'mcv')?.[i];          // fL
      const rdw          = getVals('hematology', 'rdwcv')?.[i];        // %
      const alp_si       = getVals('biochemistry', 'alp')?.[i];        // µkat/L
      const wbc          = getVals('hematology', 'wbc')?.[i];          // 10^9/L
      if ([albumin_si, creatinine_si, glucose_si, crp_si, lymphPct_si, mcv, rdw, alp_si, wbc].some(v => !isFiniteNum(v))) return null;
      const crp_mgdl = crp_si! / 10;
      const lymphPct = lymphPct_si! * 100;
      const alp_ul = alp_si! * 60;
      if (crp_mgdl <= 0) return null; // ln(CRP) undefined for non-positive

      // Levine 2018 coefficients use a mixed clinical-unit formula. Albumin,
      // creatinine, and glucose already match; convert hs-CRP mg/L→mg/dL,
      // lymphocyte fraction→percent, and ALP µkat/L→U/L.
      const xb = -19.907
        - 0.0336  * albumin_si!
        + 0.0095  * creatinine_si!
        + 0.1953  * glucose_si!
        + 0.0954  * Math.log(crp_mgdl)
        - 0.0120  * lymphPct
        + 0.0268  * mcv!
        + 0.3306  * rdw!
        + 0.00188 * alp_ul
        + 0.0554  * wbc!
        + 0.0804  * age;

      const mortalityScore = 1 - Math.exp(-Math.exp(xb) * (Math.exp(120 * 0.0076927) - 1) / 0.0076927);
      if (mortalityScore <= 0 || mortalityScore >= 1) return null;
      const phenoAge = 141.50225 + Math.log(-0.00553 * Math.log(1 - mortalityScore)) / 0.090165;
      return Math.round(phenoAge * 10) / 10;
    });

    // Bortz Age (Bortz et al. 2023, Nature Communications)
    // BAA = 10 × sum((centered - mean) × coeff), biological age = chronological age + BAA
    // Coefficients and means from longevityworldcup.com (inspired by their open implementation)
    // Units: all SI as stored in schema, except ALP/GGT/ALT which need µkat/L→U/L (×60)
    // and lymphocytesPct which needs fraction→% (×100)
    const _bortzFeatures: BortzFeature[] = ([
      // [getValue fn,                                    mean,     coeff,   log, capVal, capMode]
      ['age',                                             56.049,  -0.026,  false, null,  null],
      [() => getVals('proteins', 'albumin'),              45.124,  -0.011,  false, 54,    'ceil'],
      [() => getVals('biochemistry', 'alp'),              82.685,   0.0016, false, null,  null,  60],  // µkat/L→U/L
      [() => getVals('biochemistry', 'urea'),              5.355,  -0.030,  false, 9.3,   'ceil'],
      [() => getVals('lipids', 'cholesterol'),              5.618, -0.0806, false, 7.58,  'ceil'],
      [() => getVals('biochemistry', 'creatinine'),        71.566, -0.0110, false, null,  null],
      [() => getVals('biochemistry', 'cystatinC'),          0.901,  1.860,  false, 0.38,  'floor'],
      [() => getVals('diabetes', 'hba1c'),                 35.479,  0.0181, false, 26,    'floor'],
      ['crp',                                               0.300,  0.0791, true,  null,  null],       // log-transformed
      [() => getVals('biochemistry', 'ggt'),                3.380,  0.2656, true,  null,  null,  60],  // µkat/L→U/L, log
      [() => getVals('hematology', 'rbc'),                  4.499, -0.2044, false, 5.77,  'ceil'],
      [() => getVals('hematology', 'mcv'),                 91.925,  0.0172, false, null,  null],
      [() => getVals('hematology', 'rdwcv'),               13.434,  0.2020, false, 11.4,  'floor'],
      [() => getVals('differential', 'monocytes'),          0.475,  0.369,  false, 0.3,   'floor'],
      [() => getVals('differential', 'neutrophils'),        4.185,  0.0668, false, 2,     'floor'],
      [() => getVals('differential', 'lymphocytesPct'),    28.582, -0.0108, false, 60,    'ceil', 100], // fraction→%
      [() => getVals('biochemistry', 'alt'),                3.078, -0.312,  true,  29,    'ceil', 60],  // µkat/L→U/L, log
      [() => getVals('hormones', 'shbg'),                   3.820,  0.292,  true,  null,  null],        // log
      [() => getVals('vitamins', 'vitaminD'),               3.605, -0.265,  true,  112.6, 'ceil'], // UK Biobank field 30890, nmol/L before log
      [() => getVals('biochemistry', 'glucose'),            4.956,  0.0322, false, 4.44,  'floor'],
      [() => getVals('hematology', 'mch'),                 31.840,  0.0275, false, 25.7,  'floor'],
      [() => getVals('lipids', 'apoAI'),                    1.524, -0.185,  false, 1.82,  'ceil'],
    ]);

    ratios.markers.bortzAge!.values = sortedDates.map((dateStr, i) => {
      if (creatinineContaminated || !sharesCollection('bortzAge', i)) return null;
      const age = _ageAt(dateStr);
      if (age == null) return null;
      const crp = _getCRP(i);

      let baa = 0;
      for (const feat of _bortzFeatures) {
        const [src, mean, coeff, useLog, capVal, capMode, scaleFactor] = feat;
        let val;
        if (src === 'age') val = age;
        else if (src === 'crp') val = crp;
        else val = src()?.[i] ?? null;
        if (!isFiniteNum(val)) return null; // all inputs required
        if (scaleFactor) val *= scaleFactor; // unit conversion (µkat/L→U/L, fraction→%)
        if (capVal != null) {
          if (capMode === 'ceil') val = Math.min(val, capVal);
          else if (capMode === 'floor') val = Math.max(val, capVal);
        }
        if (useLog) {
          if (val <= 0) return null;
          val = Math.log(val);
        }
        baa += (val - mean) * coeff;
      }
      const bortzAge = age + 10 * baa;
      return Math.round(bortzAge * 10) / 10;
    });

    // Biological Age — combined estimate from PhenoAge and Bortz Age
    ratios.markers.biologicalAge!.values = sortedDates.map((_, i) => {
      const pheno = ratios.markers.phenoAge!.values![i];
      const bortz = ratios.markers.bortzAge!.values![i];
      return isFiniteNum(pheno) && isFiniteNum(bortz) ? Math.round(((pheno + bortz) / 2) * 10) / 10 : null;
    });
    // Record the actual automatic-value boundary, separately from formulae and
    // report values. Context projections must not disclose a hidden input via
    // a ratio or age estimate. Explicit report ratios have no inferred inputs.
    const alwaysAutomatic = new Set(['freeWaterDeficit', 'phenoAge', 'bortzAge', 'biologicalAge']);
    for (const [key, dependencies] of Object.entries(calculatedInputs)) {
      const marker = ratios.markers[key];
      if (!marker) continue;
      marker.contextDependencies = sortedDates.map((_, i) => {
        if (marker.values?.[i] == null || (Object.prototype.hasOwnProperty.call(recomputedPreferred, key)
          ? recomputedPreferred[key]![i] == null
          : !alwaysAutomatic.has(key) && reportedValues[key]?.[i] != null)) return [];
        if (key === 'albuminGlobulinRatio') return [...dependencies, ...(globulinVals?.[i] != null ? ['proteins.globulin'] : ['proteins.totalProtein'])];
        if (key === 'biologicalAge') return [
          ...(ratios.markers.phenoAge?.values?.[i] != null ? ['calculatedRatios.phenoAge'] : []),
          ...(ratios.markers.bortzAge?.values?.[i] != null ? ['calculatedRatios.bortzAge'] : []),
        ];
        return dependencies;
      });
      for (const [i, dependencies] of marker.contextDependencies.entries()) {
        if (!dependencies.length) continue;
        const day = labCollections?.[sortedDates[i]!];
        const collection = day?.[dependencies[0]!];
        if (day && collection) day[`calculatedRatios.${key}`] = collection;
      }
    }
  }

}
