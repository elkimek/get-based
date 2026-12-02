// Deterministic Biology score definitions and calculation. UI, AI and event lifecycle live separately.
import { filterDatesByRange } from './data.js';
import { computeBiologicalCoherence, COHERENCE_DOMAIN_WEIGHTS } from './biology-score-coherence.js';
import { assessScoreRecency, DAY_MS, SCORE_DATE_SPAN_DAYS } from './biology-score-dates.js';
import { getScoreInputs } from './biology-score-contract.js';
import { addScoreInterpretation } from './biology-score-methodology.js';
import { getBiologyScoreCopy } from './biology-score-copy.js';
import { computeWeightedComposite, computeIronHandling, computeThyroidCoherence } from './biology-score-engine.js';
import { TIER1_BIOLOGY_SCORE_DEFINITIONS } from './biology-score-tier1-definitions.js';
import { TIER2_BIOLOGY_SCORE_DEFINITIONS } from './biology-score-tier2-definitions.js';
import { getBiologyProfileContext } from './profile-context.js';
import { state } from './state.js';
import type { BiologyData, BiologyDefinition, BiologyComputedDomain, BiologyInterpretedDomain, BiologyOverview, BiologyScore } from '../types/biology-scores.js';
import type { ScoreOptions, ScoreTrend } from './biology-score-types.js';
import type { ActiveCategory, ActiveData } from './data-view-types.js';

// Biology Scores always grade against Optimal targets with Lab Reference
// intervals as clinical guardrails, independent of chart display rangeMode.
export function computeBiologyScoreView(data: BiologyData, view: unknown, options: ScoreOptions = {}) {
  const previous = { rangeMode: state.rangeMode, dateRangeFilter: state.dateRangeFilter };
  const next = view && typeof view === 'object' ? view as { rangeMode?: typeof state.rangeMode; dateRangeFilter?: typeof state.dateRangeFilter } : null;
  try {
    state.rangeMode = 'optimal';
    if (next && 'dateRangeFilter' in next) state.dateRangeFilter = next.dateRangeFilter!;
    return computeBiologyScores((filterDatesByRange as (data: BiologyData, options: Parameters<typeof filterDatesByRange>[1]) => BiologyData)(data, { fallbackToAll: false }), options);
  } finally { Object.assign(state, previous); }
}

// These assays share schema suffixes; keep their ordered fallback paths together.
function fattyAcidPaths(marker: string, biostarksMarker = '') {
  const paths = ['fattyAcids', 'spadiaFA', 'omegaquantFA', 'zinzinoFA', 'metabolomixFA', 'fattyAcidsTest'].map(group => `${group}.${marker}`);
  if (biostarksMarker) paths.push(`biostarksFA.${biostarksMarker}`);
  return paths;
}

export const SCORE_DEFINITIONS: BiologyDefinition[] = [
  {
    id: 'biologicalCoherence',
    title: 'Biological Coherence',
    kicker: 'System-level signal',
    evidence: 'contextual',
    panelTier: 'minimum',
    coherenceDomain: 'overview',
    summary: 'A unified read across your baseline physiological domains, showing where markers fit well and where follow-up or deeper context helps.',
    compute: (data: BiologyData, def: BiologyDefinition, options: ScoreOptions = {}) => (computeBiologicalCoherence as (data: BiologyData, def: BiologyDefinition, definitions: BiologyDefinition[], compute: (data: BiologyData, definitions: BiologyDefinition[]) => BiologyComputedDomain[]) => BiologyOverview)(data, def, SCORE_DEFINITIONS, (input, defs) => computeBiologyScoresInternal(input, defs, options)),
  },
  {
    id: 'metabolicFlexibility',
    title: 'Metabolic Health',
    kicker: 'Glucose-insulin regulation',
    evidence: 'production',
    panelTier: 'minimum',
    coherenceDomain: 'metabolic',
    coherenceWeight: 1.25,
    summary: 'Fasting glucose, insulin resistance (HOMA-IR, insulin, or TyG index), and triglyceride/HDL balance.',
    compute: computeWeightedComposite,
    inputs: [
      { key: 'homaIR', label: 'HOMA-IR', weight: 1.7, paths: 'diabetes.homaIR', core: true, coreGroup: 'insulinResistance', coreGroupLabel: 'Fasting insulin, HOMA-IR, or TyG index', evidenceGroup: 'glucoseInsulin', fastingRequired: true, direction: 'lower-better' },
      { key: 'insulin', label: 'Fasting insulin', weight: 1.45, paths: 'diabetes.insulin', core: true, coreGroup: 'insulinResistance', coreGroupLabel: 'Fasting insulin, HOMA-IR, or TyG index', evidenceGroup: 'glucoseInsulin', fastingRequired: true, direction: 'lower-better' },
      { key: 'tygIndex', label: 'TyG index', weight: 1.25, paths: 'calculatedRatios.tygIndex', core: true, coreGroup: 'insulinResistance', coreGroupLabel: 'Fasting insulin, HOMA-IR, or TyG index', evidenceGroup: 'glucoseInsulin', fastingRequired: true, direction: 'lower-better' },
      { key: 'glucose', label: 'Fasting glucose', weight: 0.95, paths: 'biochemistry.glucose', core: true, evidenceGroup: 'glucoseInsulin', fastingRequired: true, direction: 'band' },
      { key: 'tgHdlRatio', label: 'TG/HDL ratio', weight: 1.15, paths: 'calculatedRatios.tgHdlRatio', core: true, evidenceGroup: 'lipidHandling', fastingRequired: true, direction: 'lower-better' },
      { key: 'hba1c', label: 'HbA1c', weight: 0.9, paths: 'diabetes.hba1c', direction: 'lower-better' },
      { key: 'tag', label: 'Triglycerides', weight: 0.75, paths: 'lipids.triglycerides', evidenceGroup: 'lipidHandling', direction: 'lower-better' },
      { key: 'hdl', label: 'HDL', weight: 0.55, paths: 'lipids.hdl', evidenceGroup: 'lipidHandling', direction: 'higher-better' },
      { key: 'cPeptide', label: 'C-peptide', weight: 0.35, paths: 'diabetes.cPeptide', direction: 'band' },
      { key: 'fructosamine', label: 'Fructosamine', weight: 0.3, paths: 'diabetes.fructosamine', direction: 'band' },
      { key: 'visceralFatArea', label: 'DEXA visceral fat area', weight: 0.55, paths: 'bodyComposition.visceralFatArea', recencyRequired: false, plannerOptional: false, direction: 'lower-better' },
    ],
  },
  {
    id: 'thyroidCoherence',
    title: 'Thyroid Function',
    kicker: 'Pituitary + thyroid hormone axis',
    evidence: 'production',
    panelTier: 'minimum',
    coherenceDomain: 'endocrine',
    coherenceWeight: 1.0,
    summary: 'TSH and Free T4 core pattern with Free T3, thyroid antibody, and conversion context.',
    compute: computeThyroidCoherence,
  },
  {
    id: 'cardiovascularLipoprotein',
    title: 'Cardiovascular Lipids',
    kicker: 'ApoB & lipoprotein balance',
    evidence: 'production',
    panelTier: 'minimum',
    coherenceDomain: 'cardiovascular',
    coherenceWeight: 1.2,
    summary: 'ApoB (or Non-HDL / LDL on standard lipid panels) with Lp(a), AIP, and HDL-context markers; a lipoprotein summary, not an event-risk percentage.',
    compute: computeWeightedComposite,
    inputs: [
      { key: 'apoB', label: 'ApoB', weight: 2.0, paths: ['lipids.apoB', 'lipids.apoB_'], core: true, coreGroup: 'atherogenicParticles', coreGroupLabel: 'ApoB (or Non-HDL / LDL cholesterol)', evidenceGroup: 'atherogenicParticles', direction: 'lower-better' },
      { key: 'nonHdl', label: 'Non-HDL cholesterol', weight: 1.35, paths: 'lipids.nonHdl', core: true, coreGroup: 'atherogenicParticles', coreGroupLabel: 'ApoB (or Non-HDL / LDL cholesterol)', evidenceGroup: 'atherogenicParticles', direction: 'lower-better' },
      { key: 'ldl', label: 'LDL cholesterol', weight: 1.15, paths: ['lipids.ldl', 'lipids.ldlCholesterol', 'calculatedRatios.ldl'], core: true, coreGroup: 'atherogenicParticles', coreGroupLabel: 'ApoB (or Non-HDL / LDL cholesterol)', evidenceGroup: 'atherogenicParticles', direction: 'lower-better' },
      { key: 'apoBA1Ratio', label: 'ApoB/ApoA1 ratio', weight: 1.5, paths: ['calculatedRatios.apoBapoAIRatio', 'calculatedRatios.apoBA1Ratio'], evidenceGroup: 'atherogenicParticles', direction: 'lower-better' },
      { key: 'apoA1', label: 'ApoA1', weight: 1.0, paths: ['lipids.apoAI', 'lipids.apoA1'], evidenceGroup: 'hdlContext', direction: 'higher-better' },
      { key: 'lpA', label: 'Lp(a)', weight: 1.0, paths: ['lipids.lpA', 'lipids.lpAMass', 'lipids.lpa', 'lipids.lp_a'], recencyRequired: false, direction: 'lower-better' },
      { key: 'cholHdlRatio', label: 'Total cholesterol/HDL ratio', weight: 0.6, paths: ['calculatedRatios.cholHdlRatio', 'lipids.cholHdlRatio'], evidenceGroup: 'hdlContext', direction: 'lower-better' },
      { key: 'aip', label: 'AIP', weight: 0.65, paths: 'calculatedRatios.atherogenicIndexPlasma', evidenceGroup: 'hdlContext', direction: 'lower-better' },
      { key: 'crpHdlRatio', label: 'hs-CRP/HDL ratio', weight: 0.45, paths: 'calculatedRatios.crpHdlRatio', recencyRequired: false, direction: 'lower-better' },
      { key: 'homocysteine', label: 'Homocysteine', weight: 0.5, paths: 'coagulation.homocysteine', recencyRequired: false, direction: 'lower-better' },
      { key: 'hsCrp', label: 'hs-CRP', weight: 0.4, paths: 'proteins.hsCRP', recencyRequired: false, evidenceGroup: 'inflammation', direction: 'lower-better' },
      { key: 'triglycerides', label: 'Triglycerides', weight: 0.4, paths: 'lipids.triglycerides', recencyRequired: false, direction: 'lower-better' },
    ],
  },
  {
    id: 'redoxStress',
    title: 'Inflammatory Balance',
    kicker: 'Systemic inflammation context',
    evidence: 'production',
    panelTier: 'minimum',
    coherenceDomain: 'inflammation',
    coherenceWeight: 1.05,
    summary: 'hs-CRP or CRP anchors systemic inflammation alongside ESR, fibrinogen, immune ratios, and metabolic burden markers.',
    compute: computeWeightedComposite,
    inputs: [
      { key: 'hsCrp', label: 'hs-CRP', weight: 1.55, paths: 'proteins.hsCRP', core: true, coreGroup: 'inflammation', coreGroupLabel: 'hs-CRP or CRP', evidenceGroup: 'inflammation', direction: 'lower-better' },
      { key: 'crp', label: 'CRP', weight: 1.0, paths: 'proteins.crp', core: true, coreGroup: 'inflammation', coreGroupLabel: 'hs-CRP or CRP', evidenceGroup: 'inflammation', direction: 'lower-better' },
      { key: 'esr', label: 'ESR', weight: 0.65, paths: 'proteins.esr', direction: 'lower-better' },
      { key: 'fibrinogen', label: 'Fibrinogen', weight: 0.65, paths: 'coagulation.fibrinogen', direction: 'band' },
      { key: 'nlr', label: 'Neutrophil/lymphocyte ratio', weight: 0.55, paths: 'calculatedRatios.nlr', evidenceGroup: 'immuneInflammation', direction: 'band' },
      { key: 'sii', label: 'SII', weight: 0.5, paths: 'calculatedRatios.systemicImmuneInflammationIndex', evidenceGroup: 'immuneInflammation', direction: 'band' },
      { key: 'ggt', label: 'GGT', weight: 0.75, paths: 'biochemistry.ggt', direction: 'lower-better' },
      { key: 'uricAcid', label: 'Uric acid', weight: 0.55, paths: 'biochemistry.uricAcid', direction: 'lower-better' },
      { key: 'ferritin', label: 'Ferritin', weight: 0.45, paths: 'iron.ferritin', direction: 'band' },
      { key: 'homocysteine', label: 'Homocysteine', weight: 0.5, paths: 'coagulation.homocysteine', direction: 'lower-better' },
      { key: 'selenium', label: 'Selenium', weight: 0.3, paths: ['electrolytes.selenium', 'nutrientElements.selenium', 'biostarksMineral.selenium'], plannerOptional: false, direction: 'band' },
    ],
  },
  {
    id: 'ironHandling',
    title: 'Iron Status',
    kicker: 'Storage, transport & red cells',
    evidence: 'production',
    panelTier: 'minimum',
    coherenceDomain: 'blood',
    coherenceWeight: 1.1,
    summary: 'Iron storage (ferritin), transport saturation, red-cell indices, and inflammation cross-check.',
    compute: computeIronHandling,
  },
  ...TIER1_BIOLOGY_SCORE_DEFINITIONS.map(def => ({ ...def, compute: computeWeightedComposite })),
  ...TIER2_BIOLOGY_SCORE_DEFINITIONS.map(def => ({ ...def, compute: computeWeightedComposite })),
  {
    id: 'lipidMembrane',
    title: 'Omega-3 & Fatty Acids',
    kicker: 'Fatty-acid architecture',
    evidence: 'production',
    panelTier: 'extended',
    coherenceDomain: 'membrane',
    coherenceWeight: 1.0,
    summary: 'Assay-specific RBC Omega-3 Index and EPA/DHA fatty-acid balance.',
    compute: computeWeightedComposite,
    inputs: [
      { key: 'omega3Index', label: 'Omega-3 index', weight: 2.0, core: true, evidenceGroup: 'omega3', paths: fattyAcidPaths('omega3Index', 'omega3Index'), direction: 'higher-better' },
      { key: 'dha', label: 'DHA', weight: 1.15, evidenceGroup: 'omega3', paths: fattyAcidPaths('dhaC22_6', 'dha'), direction: 'higher-better' },
      { key: 'epa', label: 'EPA', weight: 0.9, evidenceGroup: 'omega3', paths: fattyAcidPaths('epaC20_5', 'epa'), direction: 'higher-better' },
      { key: 'aaEpa', label: 'AA/EPA ratio', weight: 0.55, evidenceGroup: 'fattyAcidBalance', paths: fattyAcidPaths('aaEpaRatio'), direction: 'lower-better' },
      { key: 'omega6to3', label: 'Omega-6/3 ratio', weight: 0.45, evidenceGroup: 'fattyAcidBalance', paths: fattyAcidPaths('omega6to3Ratio'), direction: 'lower-better' },
      { key: 'dpa', label: 'DPA', weight: 0.25, evidenceGroup: 'omega3', paths: fattyAcidPaths('dpaC22_5'), direction: 'higher-better' },
      { key: 'linoleic', label: 'Linoleic acid', weight: 0.25, evidenceGroup: 'fattyAcidBalance', paths: fattyAcidPaths('linoleicC18_2', 'linoleicAcid'), direction: 'band' },
      { key: 'arachidonic', label: 'Arachidonic acid', weight: 0.25, evidenceGroup: 'fattyAcidBalance', paths: fattyAcidPaths('arachidonicC20_4'), direction: 'band' },
    ],
  },
];

function computeBiologyScoresInternal(data: BiologyData, definitions: BiologyDefinition[], options: ScoreOptions = {}): BiologyInterpretedDomain[] {
  const profileContext = options.profileContext || getBiologyProfileContext(options);
  const computeOptions = { ...options, profileContext };
  return definitions.map((def) => {
    const result = addScoreInterpretation((def.compute as (data: BiologyData, definition: BiologyDefinition, options: ScoreOptions) => BiologyComputedDomain)(data, def, computeOptions));
    const rows = [...result.available, ...result.missing];
    const labels = (core: boolean) => [...new Set(rows.filter(i => !!i.core === core).map(i => i.coreGroupLabel || i.label))];
    return { ...getBiologyScoreCopy(def.id), ...result, basicInputs: labels(true), extendedInputs: labels(false) };
  });
}

export function computeBiologyScores(data: BiologyData, options: ScoreOptions = {}): BiologyScore[] {
  const components = computeBiologyScoresInternal(data, SCORE_DEFINITIONS.filter(d => d.id !== 'biologicalCoherence'), options);
  const overview = (computeBiologicalCoherence as (data: BiologyData, definition: BiologyDefinition, definitions: BiologyDefinition[], compute: (data: BiologyData, definitions: BiologyDefinition[]) => BiologyComputedDomain[]) => BiologyOverview)(data, SCORE_DEFINITIONS[0]!, SCORE_DEFINITIONS, (_data, defs) => components.filter(s => defs.some(d => d.id === s.id)));
  // Keep a separate historical overview when no current domain can be computed.
  // Current score/coverage remain unchanged for AI and other data consumers.
  if (!Number.isFinite(overview.rawScore) && overview.available.length === 0) {
    const historical = components.filter(s => Number.isFinite(s.rawScore) && ['stale', 'mixed-dates'].includes(s.recencyStatus));
    if (historical.length) {
      const snapshot = (computeBiologicalCoherence as (data: BiologyData, definition: BiologyDefinition, definitions: BiologyDefinition[], compute: (data: BiologyData, definitions: BiologyDefinition[]) => BiologyComputedDomain[]) => BiologyOverview)(data, SCORE_DEFINITIONS[0]!, SCORE_DEFINITIONS,
        (_data, defs) => components.filter(s => defs.some(d => d.id === s.id)).map(s => historical.includes(s) ? { ...s, score: s.rawScore } : s));
      const markers = historical.filter(s => s.panelTier !== 'extended').flatMap(s => s.available.filter(i => i.core && !i.profileContextOnly));
      const recency = assessScoreRecency(markers);
      if (Number.isFinite(snapshot.rawScore)) overview.historicalSnapshot = { ...snapshot, score: null, presentationDates: markers.map(i => i.date),
        recencyStatus: recency.status, recencyBadge: recency.badge, recencyMessage: recency.message };
    }
  }
  const displayed = overview.historicalSnapshot || overview;
  const contributorIds = new Set(displayed.available.flatMap(domain => domain.contributorIds || []));
  const historicalOverview = !Number.isFinite(displayed.score) && Number.isFinite(displayed.rawScore);
  for (const score of components) {
    const included = contributorIds.has(score.id);
    const optional = score.panelTier === 'extended';
    const reason = score.recencyStatus === 'stale' ? 'Older results' : score.recencyStatus === 'mixed-dates' ? 'Mixed dates' : score.recencyStatus === 'unknown-date' ? 'Check dates' : 'Needs inputs or context';
    score.overviewMembership = { included, optional, label: optional ? 'Optional · Outside overview' : included ? historicalOverview ? 'In historical overview' : Number.isFinite(displayed.rawScore) ? 'In overview' : 'Ready for overview' : `Excluded · ${reason}` };
  }
  overview.membership = components.filter(s => s.panelTier !== 'extended').map(s => ({ id: s.id, title: s.title, domain: s.coherenceDomain, ...s.overviewMembership! }));
  if (overview.historicalSnapshot) overview.historicalSnapshot.membership = overview.membership!;
  const results: BiologyScore[] = [{ ...getBiologyScoreCopy('biologicalCoherence'), ...overview }, ...components].map(score => ({ ...score, aiRangeMode: 'optimal' }));
  if (!options.skipTrend) attachScoreTrends(results, data, options);
  return results;
}

function sliceDataBeforeDate(input: BiologyData, cutoffDate: string): ActiveData | null {
  const data = input as ActiveData | null | undefined;
  if (!data?.dates?.length || !data.categories) return null;
  const indices: number[] = [];
  for (let i = 0; i < data.dates.length; i++) {
    if (data.dates[i]! < cutoffDate) indices.push(i);
  }
  if (!indices.length) return null;
  const keptDates = new Set(indices.map(i => data.dates[i]));
  const sliced: ActiveData = {
    dates: indices.map(i => data.dates[i]!),
    dateLabels: indices.map(i => data.dateLabels?.[i] || data.dates[i] || ''),
    ...(data.phaseLabels && { phaseLabels: indices.map(i => data.phaseLabels![i]) }),
    ...(data.phaseDisplayLabels && { phaseDisplayLabels: indices.map(i => data.phaseDisplayLabels![i]) }),
    ...(data.phaseCycleDays && { phaseCycleDays: indices.map(i => data.phaseCycleDays![i]) }),
    ...(data.phaseSources && { phaseSources: indices.map(i => data.phaseSources![i]) }),
    ...(data.entryContextByDate && {
      entryContextByDate: Object.fromEntries(Object.entries(data.entryContextByDate).filter(([date]) => keptDates.has(date))),
    }),
    ...(data.labCollections && {
      labCollections: Object.fromEntries(Object.entries(data.labCollections).filter(([date]) => keptDates.has(date))),
    }),
    ...(data.contextExcludedMarkers && { contextExcludedMarkers: data.contextExcludedMarkers }),
    categories: {},
  };
  for (const [catKey, cat] of Object.entries(data.categories)) {
    const slicedCat: ActiveCategory = { ...cat, markers: {} };
    for (const [mKey, marker] of Object.entries(cat.markers)) {
      if (marker.singlePoint || cat.singlePoint) {
        const spDate = marker.singleDate || cat.singleDate;
        slicedCat.markers[mKey] = spDate && spDate >= cutoffDate ? { ...marker, values: [null], singleDate: null } : marker;
      } else {
        slicedCat.markers[mKey] = {
          ...marker,
          values: indices.map(i => marker.values[i] as number | null),
          ...(marker.contextDependencies && { contextDependencies: indices.map(i => marker.contextDependencies![i] || []) }),
          ...(marker.personalBaselines && { personalBaselines: indices.map(i => marker.personalBaselines![i] ?? null) }),
          ...(marker.phaseRefRanges && { phaseRefRanges: indices.map(i => marker.phaseRefRanges![i]) }),
          ...(marker.phaseLabels && { phaseLabels: indices.map(i => marker.phaseLabels![i]) }),
          ...(marker.phaseDisplayLabels && { phaseDisplayLabels: indices.map(i => marker.phaseDisplayLabels![i]) }),
          ...(marker.phaseCycleDays && { phaseCycleDays: indices.map(i => marker.phaseCycleDays![i]) }),
          ...(marker.phaseSources && { phaseSources: indices.map(i => marker.phaseSources![i]) }),
          ...(marker.contextRefRanges && { contextRefRanges: indices.map(i => marker.contextRefRanges![i]) }),
          ...(marker.contextRangeLabels && { contextRangeLabels: indices.map(i => marker.contextRangeLabels![i]) }),
          ...(marker.contextOptimalRanges && { contextOptimalRanges: indices.map(i => marker.contextOptimalRanges![i]) }),
          ...(marker.contextOptimalRangeLabels && { contextOptimalRangeLabels: indices.map(i => marker.contextOptimalRangeLabels![i]) }),
        };
      }
    }
    sliced.categories[catKey] = slicedCat;
  }
  return sliced;
}

function latestCoreDate(score: BiologyScore | BiologyOverview): string {
  const dates = score.id === 'biologicalCoherence'
    ? (('presentationDates' in score && score.presentationDates) || score.available.map(i => i.date)).filter(Boolean)
    : score.available.filter(i => i.core && !i.profileContextOnly && i.date).map(i => i.date);
  return dates.length ? [...dates].sort().at(-1) || '' : '';
}

function attachScoreTrends(scores: BiologyScore[], data: BiologyData, options: ScoreOptions) {
  const dates = data?.dates;
  if (!Array.isArray(dates) || dates.length < 2) return;
  const priorByCutoff = new Map<string, Map<string, BiologyScore>>();
  for (const score of scores) {
    if (!Number.isFinite(score.score)) continue;
    const cutoff = latestCoreDate(score);
    if (!cutoff || !dates.some(d => d < cutoff)) continue;
    let priorMap = priorByCutoff.get(cutoff);
    if (!priorMap) {
      const sliced = sliceDataBeforeDate(data, cutoff);
      const priorScores = sliced ? computeBiologyScores(sliced, { ...options, skipTrend: true }) : [];
      priorMap = new Map(priorScores.map(item => [item.id, item]));
      priorByCutoff.set(cutoff, priorMap);
    }
    const prior = priorMap.get(score.id);
    if (!prior) continue;
    let previousScore: number | null = null;
    let previousDate = '';
    if (score.id === 'biologicalCoherence') {
      if (Number.isFinite(prior.score)) {
        previousScore = prior.score!;
        previousDate = latestCoreDate(prior);
      } else {
        const candidates = [...priorMap.values()]
          .filter(item => item.id !== 'biologicalCoherence' && item.panelTier !== 'extended'
            && (Number.isFinite(item.score) || (item.recencyStatus === 'stale' && Number.isFinite(item.rawScore))))
          .map(item => ({
            score: Number.isFinite(item.score) ? item.score! : item.rawScore!,
            weight: COHERENCE_DOMAIN_WEIGHTS[item.coherenceDomain as keyof typeof COHERENCE_DOMAIN_WEIGHTS] || 1,
            date: latestCoreDate(item),
          }))
          .filter(item => item.date && item.date < cutoff);
        const anchorDate = candidates.map(c => c.date).sort().at(-1) || '';
        const anchorTs = anchorDate ? new Date(`${anchorDate}T00:00:00Z`).getTime() : NaN;
        const aligned = Number.isFinite(anchorTs)
          ? candidates.filter(c => {
            const ts = new Date(`${c.date}T00:00:00Z`).getTime();
            return Number.isFinite(ts) && Math.round((anchorTs - ts) / DAY_MS) <= SCORE_DATE_SPAN_DAYS;
          })
          : [];
        if (aligned.length >= 3) {
          const totalW = aligned.reduce((sum, item) => sum + item.weight, 0);
          const sqDeficit = aligned.reduce((sum, item) => sum + (100 - item.score) ** 2 * item.weight, 0);
          if (totalW > 0) {
            previousScore = Math.round(Math.max(0, Math.min(100, 100 - Math.sqrt(sqDeficit / totalW))));
            previousDate = anchorDate;
          }
        }
      }
    } else if ((Number.isFinite(prior.score) || (prior.recencyStatus === 'stale' && Number.isFinite(prior.rawScore))) && (prior.coverage || 0) >= 0.5) {
      previousScore = Number.isFinite(prior.score) ? prior.score! : prior.rawScore!;
      previousDate = latestCoreDate(prior);
    }
    if (previousScore == null || !previousDate || previousDate >= cutoff) continue;
    const trend: ScoreTrend = {
      delta: Math.round(score.score! - previousScore),
      previousScore: Math.round(previousScore),
      previousDate,
    };
    score.scoreTrend = trend;
  }
}

export function getBiologyScoreMapping() {
  return SCORE_DEFINITIONS.map((def) => ({
    id: def.id,
    title: def.title,
    evidence: def.evidence || 'contextual',
    panelTier: def.panelTier || 'minimum',
    coherenceDomain: def.coherenceDomain || null,
    coherenceWeight: def.coherenceWeight || 1,
    inputs: getScoreInputs(def).map((input) => ({
      key: input.key,
      label: input.label,
      weight: input.weight,
      paths: Array.isArray(input.paths) ? input.paths : [input.paths],
      recencyRequired: input.recencyRequired !== false,
      core: input.core === true,
      coreGroup: input.coreGroup || '',
      coreGroupLabel: input.coreGroupLabel || '',
      evidenceGroup: input.evidenceGroup,
      contextOnly: input.contextOnly || '',
      coreSex: Array.isArray(input.coreSex) ? input.coreSex : [],
      direction: input.direction || 'band',
    })),
    formula: def.id === 'biologicalCoherence' ? 'fixed-domain-core-composite' : 'grouped-core-range-fit',
  }));
}

export function getBiologyScoreWidgetDefinitions() {
  return SCORE_DEFINITIONS.map((def) => ({
    id: `biology-score-${def.id}`,
    scoreId: def.id,
    source: 'Biology Scores',
    title: def.title,
    description: def.summary,
    size: def.id === 'biologicalCoherence' ? 'full' : 'half',
  }));
}
