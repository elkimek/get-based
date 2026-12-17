// data-calculated-markers.js — derived ratios and biological-age calculations

import { state } from './state.js';
import { getBiologyProfileContext } from './profile-context.js';
import { fractionalAgeAtDate, wholeAgeAtDate } from './marker-context-ranges.js';
import { sameLabViewCollection, type LabViewCollections } from './lab-view-collections.js';
import { MARKER_SCHEMA, OPTIMAL_RANGES } from './schema.js';
import { populateEndocrineAndViscosityMarkers } from './data-calculated-endocrine.js';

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
      const unverifiedDates = sortedDates.map((_, i) => computedVals[i] == null && isFiniteNum(directVals?.[i]));
      if (unverifiedDates.some(Boolean)) marker.unverifiedConventionDates = unverifiedDates;
      else delete marker.unverifiedConventionDates;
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

    populateEndocrineAndViscosityMarkers({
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
    });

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
