// data-calculated-markers.js — derived ratios and biological-age calculations

import { state } from './state.js';
import { getBiologyProfileContext } from './profile-context.js';
import { fractionalAgeAtDate, parseSampleHour, wholeAgeAtDate } from './marker-context-ranges.js';
import { isHormonalContraception } from './cycle-summary.js';
import { getRecordedDrawPhase } from './cycle-draw-phases.js';
import { sameLabViewCollection, type LabViewCollections } from './lab-view-collections.js';
import { MARKER_SCHEMA, OPTIMAL_RANGES } from './schema.js';

import type { MarkerViewData, MarkerViewDefinition, MarkerValues, MarkerViewRange } from './data-view-types.js';
import type { LabCollectionContext, MarkerProvenance } from '../types/lab-data.js';
type MarkerValueGetter = () => MarkerValues | null | undefined;
type BortzFeature = [MarkerValueGetter | 'age' | 'crp', number, number, boolean, number | null, 'ceil' | 'floor' | null, (number | undefined)?];
interface CalculatedMarkerInput {
  data: MarkerViewData;
  sortedDates: string[];
  entryContextByDate: Record<string, LabCollectionContext>;
  entrySourcesByDate?: Record<string, Record<string, MarkerProvenance | null | undefined>>;
  refOverrides: Record<string, unknown>;
  labCollections?: LabViewCollections;
}
type ContextGuidance = {range: MarkerViewRange; label: string; optimal?: MarkerViewRange | null; optimalLabel?: string; requiresSources?: readonly string[]} | null;

const INSIGHT_SRC = Object.freeze(['insight-cards']);
const THERAPY_SRC = Object.freeze(['insight-cards', 'supplements-meds']);
const UNVERIFIED_RATIO = 'Reported ratio convention unverified';
const NON_CYCLING_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/perimenopaus/, 'Perimenopause'], [/menopaus/, 'Postmenopause'], [/pregnan/, 'Pregnancy'],
  [/breastfeed|lactat|postpartum/, 'Postpartum / breastfeeding'], [/absent|amenorrh|no_cycle/, 'Absent-cycle'],
];
const ENDOCRINE_RATIOS: ReadonlyArray<[string, number, number]> = [
  ['testosteroneEstradiolRatio', 1000, 1000], ['progesteroneEstradiolRatio', 1000, 1000],
  ['testosteroneLhRatio', 1, 1000], ['testosteroneCortisolRatio', 1, 10000],
  ['dheaSCortisolRatio', 1000, 100], ['testosteroneDhtRatio', 1, 100],
];
const MALE_ENDOCRINE_BANDS: ReadonlyArray<[string, string, boolean, number, number, number, number, number, number]> = [
  ['testosteroneLhRatio', 'testosterone', false, 2.0, 1.5, 12.0, 3.5, 2.5, 10.0],
  ['testosteroneCortisolRatio', 'cortisol', true, 0.025, 0.02, 0.12, 0.04, 0.03, 0.09],
  ['testosteroneDhtRatio', 'testosterone', false, 7.0, 7.0, 20.0, 10.0, 10.0, 16.0],
];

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
export function populateCalculatedMarkers({ data, sortedDates, entryContextByDate, entrySourcesByDate, refOverrides, labCollections }: CalculatedMarkerInput) {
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
    const isVerifiedDirectRatio = (markerKey: string, date: string) => {
      const src = entrySourcesByDate?.[date]?.[`calculatedRatios.${markerKey}`];
      return !!src && (src.manuallyEdited === true || src.ratioConventionVerified === true || (!src.snapshotId && !src.file));
    };
    const applyConventionSensitiveRatio = (
      markerKey: string,
      computedVals: MarkerValues,
      directVals: MarkerValues | null | undefined,
      unverifiedLabel: string,
      extraLabel?: (date: string, index: number) => string | null,
      allowVerifiedDirect = false,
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
      const unverifiedDates = sortedDates.map((date, i) =>
        computedVals[i] == null && isFiniteNum(directVals?.[i]) && !(allowVerifiedDirect && isVerifiedDirectRatio(markerKey, date)));
      if (unverifiedDates.some(Boolean)) marker.unverifiedConventionDates = unverifiedDates;
      else delete marker.unverifiedConventionDates;
      const labels = sortedDates.map((date, i) => {
        const extra = extraLabel?.(date, i);
        if (extra) return extra;
        if (unverifiedDates[i]) return unverifiedLabel;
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
    const applyMarkerGuidance = (marker: MarkerViewDefinition, guidance: ContextGuidance[], setRef = true, setOpt = true) => {
      if (!guidance.some(Boolean)) return;
      if (setRef) {
        marker.contextRefRanges = guidance.map(item => item?.range || null);
        marker.contextRangeLabels = guidance.map(item => item?.label || null);
      }
      if (setOpt && guidance.some(item => item?.optimal != null)) {
        marker.contextOptimalRanges = guidance.map(item => item?.optimal || null);
        marker.contextOptimalRangeLabels = guidance.map(item => item?.optimal ? (item.optimalLabel || item.label) : null);
      }
      const src = guidance.map(item => item?.requiresSources ?? null);
      if (src.some(Boolean)) marker.contextGuidanceSources = src;
      else delete marker.contextGuidanceSources;
    };
    const setContextGuidance = (markerKey: string, resolveGuidance: (dateStr: string, index: number) => ContextGuidance, respectImport = true) => {
      const marker = ratios.markers[markerKey];
      const dotKey = `calculatedRatios.${markerKey}`;
      const setRef = respectImport ? !hasReferenceOverride(dotKey) : marker?.referenceRangeSource !== 'manual';
      const setOpt = respectImport ? !hasOptimalOverride(dotKey) : marker?.optimalRangeSource !== 'manual';
      if (!marker || (!setRef && !setOpt)) return;
      applyMarkerGuidance(marker, sortedDates.map((dateStr, i) => {
        if (!respectImport && marker.values?.[i] == null) return null;
        if (!respectImport && marker.unverifiedConventionDates?.[i]) return { range: { min: null, max: null }, label: UNVERIFIED_RATIO, optimal: { min: null, max: null }, optimalLabel: UNVERIFIED_RATIO };
        return resolveGuidance(dateStr, i);
      }), setRef, setOpt);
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

    const immuneAgeBands: ReadonlyArray<[number, number, string]> = [[45, 55, '45–54'], [55, 65, '55–64'], [65, 75, '65–74'], [75, 85, '75–84'], [85, Infinity, '85+']];
    const immunePopulationGuidance: Record<string, ReadonlyArray<[number, number]>> = {
      nlr: [[0.8, 3.44], [0.79, 3.53], [0.86, 3.92], [0.96, 4.53], [0.89, 5.86]],
      plr: [[62, 211], [60, 226], [60, 239], [61, 268], [63, 282]],
      systemicImmuneInflammationIndex: [[189, 1063], [186, 1109], [186, 1131], [196, 1373], [205, 1798]],
    };
    const ages = sortedDates.map(d => wholeAgeAtDate(state.profileDob, d));
    for (const [markerKey, bands] of Object.entries(immunePopulationGuidance)) {
      setContextGuidance(markerKey, (_d, i) => {
        const age = ages[i];
        if (age == null || age < 45) return null;
        const idx = immuneAgeBands.findIndex(([minAge, maxAge]) => age >= minAge && age < maxAge);
        return idx < 0 ? null : { range: { min: bands[idx]![0], max: bands[idx]![1] }, label: `Population range (${immuneAgeBands[idx]![2]})` };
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

    // Endocrine/reproductive ratios, de Simone WBV, and auto-derived FAI
    const sex = state.profileSex === 'female' ? 'female' : state.profileSex === 'male' ? 'male' : null;
    const hVals = (k: string) => getVals('hormones', k);
    const hCtx = (d: string, k: string) => collectionContext(d, `hormones.${k}`);
    const unrated = (label: string, requiresSources?: readonly string[]): ContextGuidance =>
      ({ range: { min: null, max: null }, label, optimal: { min: null, max: null }, optimalLabel: label, ...(requiresSources ? { requiresSources } : {}) });
    const band = (min: number | null, max: number | null, label: string, opt?: [number | null, number | null, string?], requiresSources?: readonly string[]): ContextGuidance => ({
      range: { min, max }, label,
      ...(opt ? { optimal: { min: opt[0], max: opt[1] }, optimalLabel: opt[2] || label.replace(/\bguidance\b|\brange\b/i, 'optimal') } : {}),
      ...(requiresSources ? { requiresSources } : {}),
    });
    const sexRestricted = (key: string) =>
      (key === 'progesteroneEstradiolRatio' && sex === 'male') || (key === 'testosteroneLhRatio' && sex === 'female');
    for (const [key, scale, round] of ENDOCRINE_RATIOS) {
      const [nDot, dDot] = calculatedInputs[key]!;
      const num = hVals(nDot!.slice(9)), den = hVals(dDot!.slice(9)), direct = getVals('calculatedRatios', key);
      const restricted = sexRestricted(key);
      const computed = restricted ? sortedDates.map(() => null) : sortedDates.map((_, i) => {
        const n = num?.[i], d = den?.[i];
        return isFiniteNum(n) && isFiniteNum(d) && n >= 0 && d > 0 && sharesCollection(key, i) ? Math.round(((n * scale) / d) * round) / round : null;
      });
      applyConventionSensitiveRatio(key, computed, direct, UNVERIFIED_RATIO, undefined, true);
      if (restricted && !direct?.some(isFiniteNum)) ratios.markers[key]!.hidden = true;
    }
    const lhVals = hVals('lh'), fshVals = hVals('fsh');
    ratios.markers.lhFshRatio!.values = preferDirectReport('lhFshRatio', getVals('calculatedRatios', 'lhFshRatio'),
      sortedDates.map((_, i) => { const l = lhVals?.[i], f = fshVals?.[i]; return isFiniteNum(l) && isFiniteNum(f) && l >= 0 && f > 0 ? Math.round((l / f) * 1000) / 1000 : null; }));
    const hctVals = getVals('hematology', 'hematocrit'), directWbv = getVals('calculatedRatios', 'estimatedWholeBloodViscosity');
    const computedWbv = sortedDates.map((_, i) => {
      const h = hctVals?.[i], tp = totalProteinVals?.[i];
      if (!isFiniteNum(h) || !isFiniteNum(tp) || h <= 0 || tp <= 0 || !sharesCollection('estimatedWholeBloodViscosity', i)) return null;
      const wbv = (0.12 * h) + (0.17 * (tp * 0.1)) - 2.07;
      return wbv > 0 ? Math.round(wbv * 100) / 100 : null;
    });
    applyConventionSensitiveRatio('estimatedWholeBloodViscosity', computedWbv, directWbv, UNVERIFIED_RATIO);
    const nonCycling = (ctx: LabCollectionContext | undefined) => {
      const raw = String(ctx?.menopauseStatus || ctx?.cycleStatus || profileContext.menopauseStatus || profileContext.cycleStatus || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
      const hit = NON_CYCLING_PATTERNS.find(([re]) => re.test(raw));
      return hit ? `${hit[1]} context` : null;
    };
    const isTherapy = (ctx: LabCollectionContext | undefined) =>
      !!profileContext.hormoneTherapy || ctx?.hormoneTherapy === true || isHormonalContraception(ctx?.contraception ?? ctx?.contraceptive);
    const therapyLbl = (s: 'male' | 'female') => `Hormone therapy / ${s === 'female' ? 'contraception' : 'TRT'} context`;
    const isDirectRatio = (key: string, i: number) =>
      Object.prototype.hasOwnProperty.call(recomputedPreferred, key)
        ? recomputedPreferred[key]![i] == null && isFiniteNum(reportedValues[key]?.[i])
        : isFiniteNum(reportedValues[key]?.[i]);
    const ratioCtx = (key: string, d: string, i: number, compKey: string) =>
      collectionContext(d, isDirectRatio(key, i) ? `calculatedRatios.${key}` : `hormones.${compKey}`);
    const attachPhase = (key: string, keys: readonly string[]) => {
      const marker = sex === 'female' ? ratios.markers[key] : null;
      if (!marker) return null;
      const res = sortedDates.map((d, i) => {
        if (marker.values?.[i] == null) return null;
        const direct = isDirectRatio(key, i), ctx = ratioCtx(key, d, i, keys[0]!);
        if (isTherapy(ctx) || nonCycling(ctx)) return null;
        if (direct) {
          const rec = getRecordedDrawPhase(ctx);
          if (rec) return [rec.phase, rec.phaseName, rec.phaseDetailName, rec.cycleDay, rec.source] as const;
          if (labCollections?.[d] && data.phaseSources?.[i] === 'recorded') return null;
        } else {
          for (const m of keys) {
            const c = data.categories.hormones?.markers?.[m], lbl = c?.phaseLabels?.[i];
            if (lbl) return [lbl.toLowerCase(), lbl, c.phaseDisplayLabels?.[i] || lbl, c.phaseCycleDays?.[i] ?? null, c.phaseSources?.[i] ?? null] as const;
          }
        }
        const p = data.phaseLabels?.[i];
        return p ? [p, p[0]!.toUpperCase() + p.slice(1), data.phaseDisplayLabels?.[i] || p, data.phaseCycleDays?.[i] ?? null, data.phaseSources?.[i] ?? null] as const : null;
      });
      if (res.some(Boolean)) {
        marker.phaseLabels = res.map(p => p?.[1] || null);
        marker.phaseDisplayLabels = res.map(p => p?.[2] || null);
        marker.phaseCycleDays = res.map(p => p?.[3] ?? null);
        marker.phaseSources = res.map(p => p?.[4] || null);
      }
      return res;
    };
    const commonGate = (key: string, d: string, i: number, k: string, cycleOnly = true): ContextGuidance => {
      if (!sex) return unrated('Requires sex & age context');
      const age = ages[i];
      if (age == null) return unrated('Requires date of birth');
      if (age < 18) return unrated('Adult guidance only (18+)');
      const ctx = ratioCtx(key, d, i, k);
      if (isTherapy(ctx)) return unrated(therapyLbl(sex), THERAPY_SRC);
      const nc = sex === 'female' ? nonCycling(ctx) : null;
      return nc && (cycleOnly || /Pregnancy|Postpartum/.test(nc)) ? unrated(nc, INSIGHT_SRC) : null;
    };
    const sampleHour = (key: string, d: string, i: number, k1: string, k2: string) => {
      const c = isDirectRatio(key, i) ? collectionContext(d, `calculatedRatios.${key}`) : (hCtx(d, k1) ?? hCtx(d, k2));
      const c2 = isDirectRatio(key, i) ? undefined : hCtx(d, k2);
      return parseSampleHour(c?.sampleTime || c?.drawTime || c?.collectionTime) ?? parseSampleHour(c2?.sampleTime || c2?.drawTime || c2?.collectionTime);
    };
    const morningGate = (key: string, d: string, i: number, k1: string, k2: string) => {
      const h = sampleHour(key, d, i, k1, k2);
      return h != null && (h < 7 || h > 10) ? unrated('Non-morning sample') : null;
    };
    const ageBucket = (age: number) => (age >= 70 ? '70+' : age >= 50 ? '50–69' : '18–49');
    const maleBand = (age: number, l18: number, l50: number, hi: number, o18: number, o50: number, oHi: number, prefix = 'Adult male guidance') =>
      age >= 70 ? unrated('Older-adult male context (70+)') : band(age >= 50 ? l50 : l18, hi, `${prefix} (${ageBucket(age)})`, [age >= 50 ? o50 : o18, oHi, `${prefix.includes('assumed') ? 'Morning optimal' : 'Adult male optimal'} (${ageBucket(age)})`]);
    const missingPhase = (key: string, d: string, i: number, k: string, age: number) =>
      age >= 52 && !profileContext.cycleStatus && !ratioCtx(key, d, i, k)?.cycleStatus ? unrated('Add cycle or menopause status', INSIGHT_SRC) : unrated('Requires cycle phase context');
    const te2Phase = attachPhase('testosteroneEstradiolRatio', ['estradiol']);
    setContextGuidance('testosteroneEstradiolRatio', (d, i) => {
      const g = commonGate('testosteroneEstradiolRatio', d, i, 'testosterone');
      if (g) return g;
      if (sex === 'male') return morningGate('testosteroneEstradiolRatio', d, i, 'testosterone', 'testosterone') || maleBand(ages[i]!, 94.5, 75.6, 283.6, 113.4, 94.5, 236.3);
      const p = te2Phase?.[i];
      return p ? unrated(`${p[1]} phase context`, INSIGHT_SRC) : missingPhase('testosteroneEstradiolRatio', d, i, 'estradiol', ages[i]!);
    }, false);
    const lhPhase = attachPhase('lhFshRatio', ['lh', 'fsh']);
    setContextGuidance('lhFshRatio', (d, i) => {
      if (ratios.markers.lhFshRatio!.values?.[i] == null) return null;
      const g = commonGate('lhFshRatio', d, i, 'lh');
      if (g) return g;
      if (sex === 'male') return maleBand(ages[i]!, 0.5, 0.5, 2.0, 0.7, 0.7, 1.5);
      const p = lhPhase?.[i];
      if (!p) return missingPhase('lhFshRatio', d, i, 'lh', ages[i]!);
      return p[0] === 'menstrual' || p[0] === 'follicular' ? band(0.5, 2.0, `${p[1]} phase guidance`, [0.5, 1.5, `${p[1]} phase optimal`], INSIGHT_SRC) : unrated(p[0] === 'ovulatory' ? 'Ovulatory surge context' : 'Luteal phase context', INSIGHT_SRC);
    });
    const p4Phase = attachPhase('progesteroneEstradiolRatio', ['progesterone', 'estradiol']);
    setContextGuidance('progesteroneEstradiolRatio', (d, i) => {
      const g = commonGate('progesteroneEstradiolRatio', d, i, 'progesterone');
      if (g) return g;
      if (sex === 'male') return unrated('Female luteal metric');
      const p = p4Phase?.[i];
      if (!p) return missingPhase('progesteroneEstradiolRatio', d, i, 'progesterone', ages[i]!);
      return p[0] === 'luteal' ? band(86.6, 433.1, 'Luteal phase guidance', [129.9, 346.4, 'Luteal phase optimal'], INSIGHT_SRC) : unrated(`${p[1]} phase context`, INSIGHT_SRC);
    }, false);
    for (const [key, tKey, reqM, l18, l50, hi, o18, o50, oHi] of MALE_ENDOCRINE_BANDS) {
      setContextGuidance(key, (d, i) => {
        const g = commonGate(key, d, i, 'testosterone', key === 'testosteroneLhRatio') || morningGate(key, d, i, tKey, 'testosterone');
        if (g) return g;
        const age = ages[i]!, assumed = reqM && sampleHour(key, d, i, tKey, 'testosterone') == null;
        if (sex === 'female') {
          if (key === 'testosteroneLhRatio') return unrated('Male Leydig-reserve metric');
          if (age >= 70) return unrated('Older-adult context (70+)');
          const [rMin, rMax, oMin, oMax] = key === 'testosteroneCortisolRatio' ? [0.0012, 0.008, 0.002, 0.0055] : [1.5, 6.0, 2.0, 4.5];
          const lbl = assumed ? `Morning assumed (${ageBucket(age)})` : `Adult female guidance (${ageBucket(age)})`;
          return band(rMin!, rMax!, lbl, [oMin!, oMax!, `${assumed ? 'Morning' : 'Adult female'} optimal (${ageBucket(age)})`]);
        }
        return maleBand(age, l18, l50, hi, o18, o50, oHi, assumed ? 'Morning assumed' : 'Adult male guidance');
      }, false);
    }
    setContextGuidance('dheaSCortisolRatio', (d, i) => {
      const g = commonGate('dheaSCortisolRatio', d, i, 'dheaS', false) || morningGate('dheaSCortisolRatio', d, i, 'cortisol', 'dheaS');
      if (g) return g;
      const age = ages[i]!;
      if (age >= 70) return unrated('Older-adult context (70+)');
      const assumed = sampleHour('dheaSCortisolRatio', d, i, 'cortisol', 'dheaS') == null;
      const [rMin, rMax, oMin, oMax] = sex === 'male'
        ? (age >= 50 ? [6, 28, 10, 25] : [10, 40, 15, 35])
        : (age >= 50 ? [4, 20, 8, 18] : [7, 30, 12, 28]);
      return band(rMin!, rMax!, `${assumed ? 'Morning assumed' : 'Morning adult guidance'} (${ageBucket(age)})`, [oMin!, oMax!, `Morning adult optimal (${ageBucket(age)})`]);
    }, false);
    setContextGuidance('estimatedWholeBloodViscosity', (_d, i) => {
      const age = ages[i];
      if (age == null) return unrated('Requires date of birth');
      if (age < 18) return unrated('Adult guidance only (18+)');
      const h = hctVals?.[i], tp = totalProteinVals?.[i];
      if (!isFiniteNum(h) || !isFiniteNum(tp) || h < 32 || h > 53 || tp < 54 || tp > 95) return unrated('Outside validated input range');
      return band(sex === 'male' ? 3.6 : 3.2, sex === 'female' ? 4.8 : 5.2, `Adult${sex ? ` ${sex}` : ''} range`, sex === 'male' ? [3.8, 4.6] : sex === 'female' ? [3.4, 4.3] : [3.5, 4.6]);
    }, false);
    setContextGuidance('lmr', (_d, i) => {
      if (ratios.markers.lmr!.values?.[i] == null || !sex) return null;
      const age = ages[i];
      if (age == null || age < 18) return unrated(age == null ? 'Requires date of birth' : 'Adult guidance only (18+)');
      return sex === 'male'
        ? band(2.0, 7.1, 'Population range (male)', [3.5, 6.5, 'Optimal immune balance'])
        : band(2.1, 8.3, 'Population range (female)', [3.8, 7.5, 'Optimal immune balance']);
    });
    for (const [k, min, max, lbl] of [
      ['mlr', sex === 'female' ? 0.13 : 0.15, sex === 'female' ? 0.26 : 0.29, 'Optimal immune balance'],
      ['plr', 80, 150, 'Optimal immune balance'],
      ['ldlHdlRatio', 0, sex === 'female' ? 1.5 : 2.0, 'Optimal lipid balance'],
      ['albuminGlobulinRatio', 1.4, 2.2, 'Optimal protein balance'],
    ] as const) {
      const m = ratios.markers[k];
      if (!m || hasOptimalOverride(`calculatedRatios.${k}`) || (k === 'mlr' && !sex)) continue;
      const opts = sortedDates.map((_, i) => m.values?.[i] == null || ages[i] == null || ages[i]! < 18 ? null : { min, max });
      if (opts.some(Boolean)) { m.contextOptimalRanges = opts; m.contextOptimalRangeLabels = opts.map(r => r ? lbl : null); }
    }
    const faiMarker = data.categories.hormones?.markers?.fai;
    if (faiMarker) {
      const tVals = hVals('testosterone'), shbgVals = hVals('shbg'), directFai = faiMarker.values?.slice() || [], faiDeps = ['hormones.testosterone', 'hormones.shbg'];
      faiMarker.values = sortedDates.map((_, i) => {
        if (isFiniteNum(directFai[i])) return directFai[i]!;
        const t = tVals?.[i], s = shbgVals?.[i];
        return isFiniteNum(t) && isFiniteNum(s) && t >= 0 && s > 0 && sharesCollection('fai', i, faiDeps) ? Math.round(((t / s) * 100) * 100) / 100 : null;
      });
      faiMarker.contextDependencies = sortedDates.map((_, i) => (faiMarker.values?.[i] != null && !isFiniteNum(directFai[i]) ? faiDeps : []));
      for (const [i, deps] of faiMarker.contextDependencies.entries()) {
        const day = deps.length ? labCollections?.[sortedDates[i]!] : null, col = day?.[deps[0]!];
        if (day && col && !day['hormones.fai']) day['hormones.fai'] = col;
      }
      const faiRef = !hasReferenceOverride('hormones.fai'), faiOpt = !hasOptimalOverride('hormones.fai');
      if (faiRef || faiOpt) {
        applyMarkerGuidance(faiMarker, sortedDates.map((d, i) => {
          if (faiMarker.values?.[i] == null) return null;
          if (!sex) return unrated('Requires sex & age context');
          if (ages[i] != null && ages[i]! < 18) return unrated('Adult guidance only (18+)');
          return isTherapy(hCtx(d, 'fai')) ? unrated(therapyLbl(sex), THERAPY_SRC) : null;
        }), faiRef, faiOpt);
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
    for (const ageKey of ['phenoAge', 'bortzAge', 'biologicalAge'] as const) {
      setContextGuidance(ageKey, (d, i) => {
        if (ratios.markers[ageKey]?.values?.[i] == null) return null;
        const chrono = _ageAt(d);
        if (!isFiniteNum(chrono) || chrono <= 0) return null;
        const optMax = Math.round(chrono * 10) / 10;
        const refMax = Math.round((chrono + 2) * 10) / 10;
        return band(null, refMax, `Chronological pace (age ${Math.floor(chrono)})`, [null, optMax, `Chronological age (${optMax}y)`]);
      });
    }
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
