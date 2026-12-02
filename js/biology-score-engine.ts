// biology-score-engine.ts — shared primitives for the Biology Scores composite engine.

import { getBiologyProfileContext } from './profile-context.js';
import { getInputProfileModifier, getScoreProfileFlags } from './biology-score-profile-modifiers.js';
import { getMarkerHit, canonicalRange } from './biology-score-inputs.js';
import { BIOLOGY_SCORE_VERSION } from './biology-score-contract.js';
import { resolveScorePanel, panelAnchorWarning, applyPanelContext, selectCurrentCoreAlternatives } from './biology-score-panel-policy.js';
import { assessScoreRecency, getAgeDays, SCORE_DATE_SPAN_DAYS, SCORE_STALE_DAYS } from './biology-score-dates.js';
import type { DatedScoreInput } from './biology-score-dates.js';
import type { ScoringData, ScoreDefinition, ScoreDirection, ScoreInput, ScorePart, MissingScoreInput, ScoreRange, ScoreOptions, ScoreResult } from './biology-score-types.js';
export { getMarkerHit, canonicalMarkerValue, parsePath } from './biology-score-inputs.js';
export { getAgeDays, formatAge, assessScoreRecency, SCORE_STALE_DAYS, SCORE_DATE_SPAN_DAYS, DAY_MS } from './biology-score-dates.js';

export const TONE_LABELS = { excellent: 'Strong range fit', good: 'Good range fit', strained: 'Review pattern', poor: 'Low range fit', concerning: 'Low range fit', significant: 'Low range fit', severe: 'Far from range' };

// Canonical-unit clinical half-drop scales: excess outside the lab reference
// boundary at which fit halves from the reference-edge baseline.
const CLINICAL_HALF_DROP: Record<string, { low?: number; high?: number }> = {
  'biochemistry.egfr': { low: 0.20 },
  'biochemistry.gfrCystatin': { low: 0.20 },
  'biochemistry.egfrCombined': { low: 0.20 },
  'iron.ferritin': { low: 5, high: 150 },
  'hematology.hemoglobin': { low: 15, high: 15 },
  'thyroid.tsh': { low: 0.12, high: 2.5 },
  'thyroid.ft4': { low: 2.5, high: 4.0 },
  'thyroid.ft3': { low: 0.8, high: 1.5 },
  'biochemistry.glucose': { low: 0.6, high: 1.0 },
  'diabetes.hba1c': { high: 8 },
  'diabetes.homaIR': { high: 1.2 },
  'diabetes.insulin': { high: 10 },
  'calculatedRatios.tygIndex': { high: 0.7 },
  'calculatedRatios.tgHdlRatio': { high: 1.2 },
  'lipids.apoB': { high: 0.30 },
  'lipids.ldl': { high: 1.0 },
  'lipids.nonHdl': { high: 1.0 },
  'lipids.triglycerides': { high: 1.2 },
  'lipids.lpA': { high: 100 },
  'lipids.lpAMass': { high: 40 },
  'proteins.hsCRP': { high: 3.0 },
  'proteins.crp': { high: 3.0 },
  'proteins.esr': { high: 15 },
  'electrolytes.sodium': { low: 4, high: 4 },
  'electrolytes.potassium': { low: 0.4, high: 0.5 },
  'electrolytes.calciumTotal': { low: 0.15, high: 0.15 },
  'electrolytes.calciumIonized': { low: 0.08, high: 0.08 },
  'biochemistry.alt': { high: 0.50 },
  'biochemistry.ast': { high: 0.50 },
  'biochemistry.ggt': { high: 0.60 },
  'biochemistry.alp': { high: 0.80 },
  'calculatedRatios.fib4Index': { high: 1.0 },
  'coagulation.homocysteine': { high: 5.0 },
  'vitamins.vitaminD': { low: 25, high: 75 },
  'hematology.wbc': { low: 1.2, high: 3.0 },
  'hematology.platelets': { low: 50, high: 150 },
  'urinalysis.albuminCreatinineRatio': { high: 10 },
};

export function clamp(value: number, min: number, max: number) { return Math.max(min, Math.min(max, value)); }

export function lerp(value: number, inMin: number, inMax: number, outMin: number, outMax: number) {
  if (inMax === inMin) return outMax;
  return outMin + ((value - inMin) / (inMax - inMin)) * (outMax - outMin);
}

export function resolveScoreTone(score: number | null | undefined) {
  if (!Number.isFinite(score)) return null;
  if (score! >= 85) return 'excellent';
  if (score! >= 70) return 'good';
  if (score! >= 50) return 'strained';
  if (score! >= 35) return 'poor';
  if (score! >= 15) return 'concerning';
  return 'severe';
}

export function resolveScoreSeverity(score: number | null | undefined) {
  if (!Number.isFinite(score)) return null;
  if (score! >= 50) return null;
  if (score! >= 35) return 'mild';
  if (score! >= 15) return 'moderate';
  return 'severe';
}

export function resolveCoverageLabel(coverage: number) {
  if (coverage >= 0.8) return 'high';
  if (coverage >= 0.45) return 'partial';
  return 'low';
}

export function contextOnlyNeedsMoreData(item: Pick<ScorePart, 'profileContextOnly' | 'contextLimited' | 'contextReason' | 'contextNote'> | null | undefined) {
  if (!item?.profileContextOnly && !item?.contextLimited) return false;
  const reason = String(item.contextReason || item.contextNote || '').toLowerCase();
  return /\bneeds?\b|missing|unknown|confirm collection|add .*context|before it can be scored|sample time|cycle day|cycle phase/.test(reason);
}

export function resolveScoreConfidence(result: ScoreResult) {
  if (!Number.isFinite(result?.score)) return { level: 'not-current', label: result?.available?.length ? 'Check inputs' : 'Needs markers', warning: result?.anchorWarning || result?.recencyMessage || 'Core markers or their interpretation context are not available.' };
  if (result.coverage! < 1) {
    const covered = new Set((result.available || []).filter(i => i.core && !i.profileContextOnly).map(i => i.coreGroup || i.key));
    const missing = [...new Set([...(result.missing || []), ...(result.available || []).filter(i => i.profileContextOnly)].filter(i => i.core && !covered.has(i.coreGroup || i.key)).map(i => i.coreGroupLabel || i.label))];
    return { level: 'low', label: result.contextLimited ? 'Needs context' : 'Core incomplete', warning: `Missing or unscored core markers: ${missing.join(', ') || 'some domains'}. This is a provisional pattern.` };
  }
  if (result.contextLimited) return { level: 'medium', label: 'Needs context', warning: result.available?.find(i => i.core && i.contextLimited)?.contextNote || 'Timing or profile context limits interpretation of this panel.' };
  return { level: 'high', label: 'Core complete', warning: '' };
}

export function applyScoreConfidence<Result extends ScoreResult>(result: Result) {
  const confidence = resolveScoreConfidence(result);
  return {
    ...result,
    scoreConfidence: confidence.level,
    scoreConfidenceLabel: confidence.label,
    scoreConfidenceWarning: confidence.warning,
    flags: [...new Set([...(result.flags || []), ...(confidence.warning ? [confidence.warning] : [])])],
  };
}

function fallbackHalfDrop(min: number | null, max: number | null, side: 'low' | 'high') {
  if (min != null && max != null && max > min) {
    const span = max - min;
    if (side === 'low' && min > 0) return Math.max(Math.min(span * 0.5, min * 0.35), Number.EPSILON);
    const bound = side === 'low' ? Math.abs(min) : Math.abs(max);
    return Math.max(bound > 0 ? Math.min(span * 0.5, bound * 0.5) : span * 0.5, Number.EPSILON);
  }
  const bound = side === 'low' ? min : max;
  return Math.max(bound != null && bound !== 0 ? Math.abs(bound) * 0.4 : 1, Number.EPSILON);
}

export interface ScoreRangeOptions {
  referenceRange?: ScoreRange | null | undefined;
  direction?: ScoreDirection | undefined;
  dotKey?: string | undefined;
}

export function scoreAgainstRange(value: number, range: ScoreRange | null | undefined, options: ScoreRangeOptions = {}) {
  if (!Number.isFinite(value) || !range) return null;
  const direction = options.direction || 'band';
  const rawMin = Number.isFinite(range.min) ? Number(range.min) : null;
  const rawMax = Number.isFinite(range.max) ? Number(range.max) : null;
  const min = direction === 'lower-better' ? null : rawMin;
  const max = direction === 'higher-better' ? null : rawMax;
  if (min == null && max == null) return null;
  if (min != null && max != null && min > max) return null;

  const ref = options.referenceRange;
  const rawRefMin = ref && Number.isFinite(ref.min) ? Number(ref.min) : null;
  const rawRefMax = ref && Number.isFinite(ref.max) ? Number(ref.max) : null;
  const degenerateRef = rawRefMin === 0 && rawRefMax === 0;
  const refMin = degenerateRef || direction === 'lower-better' ? null : rawRefMin;
  const refMax = degenerateRef || direction === 'higher-better' ? null : rawRefMax;
  const clinical = options.dotKey ? CLINICAL_HALF_DROP[options.dotKey] : undefined;

  if ((min == null || value >= min) && (max == null || value <= max)) return 100;

  if (max != null && value > max) {
    // Clinical out-of-reference uses <= 48 whenever an upper reference bound exists
    // (including when optimal and reference ceilings coincide).
    if (refMax != null && value > refMax) {
      const excess = value - refMax;
      const halfDrop = clinical?.high ?? fallbackHalfDrop(refMin, refMax, 'high');
      return Math.round(clamp(48 * Math.exp(-Math.LN2 * (excess / halfDrop)), 0, 48));
    }
    // Optimal band inside a wider clinical reference range: smooth 88 -> 52 across the normal zone.
    if (refMax != null && refMax > max && value <= refMax) {
      return Math.round(clamp(lerp(value, max, refMax, 88, 52), 52, 88));
    }
    const excess = value - max;
    const halfDrop = clinical?.high ?? fallbackHalfDrop(min, max, 'high');
    return Math.round(clamp(76 * Math.exp(-Math.LN2 * (excess / halfDrop)), 0, 76));
  }

  if (min != null && value < min) {
    if (min > 0 && value <= 0) return 0;
    if (refMin != null && value < refMin) {
      const excess = refMin - value;
      const halfDrop = clinical?.low ?? fallbackHalfDrop(refMin, refMax, 'low');
      return Math.round(clamp(48 * Math.exp(-Math.LN2 * (excess / halfDrop)), 0, 48));
    }
    if (refMin != null && refMin < min && value >= refMin) {
      return Math.round(clamp(lerp(value, min, refMin, 88, 52), 52, 88));
    }
    const excess = min - value;
    const halfDrop = clinical?.low ?? fallbackHalfDrop(min, max, 'low');
    return Math.round(clamp(76 * Math.exp(-Math.LN2 * (excess / halfDrop)), 0, 76));
  }

  return 100;
}

export function applyScoreRecency<Result extends ScoreResult>(result: Result, recencyInputs: readonly DatedScoreInput[] = (result.available || []).filter(item => item.recencyRequired !== false)) {
  const recency = assessScoreRecency(recencyInputs);
  const flags = [...(result.flags || [])];
  if (recency.blocked && recency.message) flags.unshift(recency.message);
  return {
    ...result,
    rawScore: result.score,
    score: recency.blocked ? null : result.score,
    tone: recency.blocked ? null : result.tone,
    recencyStatus: recency.status,
    recencyBadge: recency.badge,
    recencyMessage: recency.message,
    flags,
  };
}

export function scoreHighOnly(value: number, threshold: number, highCeil: number) {
  if (!Number.isFinite(value)) return null;
  if (value <= threshold) return 100;
  const ceil = Math.max(highCeil, threshold + Number.EPSILON);
  return Math.round(clamp(lerp(clamp(value, threshold, ceil), threshold, ceil, 99, 0), 0, 99));
}

export function scoreLowOnly(value: number, threshold: number, lowFloor = 0) {
  if (!Number.isFinite(value)) return null;
  if (value >= threshold) return 100;
  return Math.round(clamp(lerp(clamp(value, lowFloor, threshold), lowFloor, threshold, 0, 99), 0, 99));
}

// Correlated inputs share one family weight; adding aliases or ratios cannot add votes.
// Uses RMS deficit (100 - sqrt(weighted avg of (100 - partial)^2)) so a clinically
// departing marker is not diluted away by normal siblings.
function weightedFit(items: ScorePart[], assignEffective = true) {
  const groups = new Map<string, ScorePart[]>();
  for (const item of items.filter(i => Number.isFinite(i.partial) && i.weight > 0)) {
    const key = item.evidenceGroup || item.coreGroup || item.key;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(item);
  }
  let sqDeficitSum = 0, weight = 0;
  for (const members of groups.values()) {
    const total = members.reduce((n, i) => n + i.weight, 0);
    const familyWeight = Math.max(...members.map(i => i.familyWeight ?? i.weight));
    for (const item of members) {
      const ew = familyWeight * item.weight / total;
      if (assignEffective) item.effectiveWeight = ew;
      const deficit = 100 - item.partial!;
      sqDeficitSum += deficit * deficit * ew;
    }
    weight += familyWeight;
  }
  return weight ? Math.round(clamp(100 - Math.sqrt(sqDeficitSum / weight), 0, 100)) : null;
}

function referenceAlert(hit: ScorePart) {
  if (hit.suppressReferenceAlert) {
    hit.referenceDirection = '';
    return '';
  }
  const range = hit.canonicalReferenceRange || hit.referenceRange;
  const value = hit.canonicalReferenceRange ? hit.canonicalValue : hit.value;
  if (!range) return '';
  const hasMin = Number.isFinite(range.min);
  const hasMax = Number.isFinite(range.max);
  // Ignore degenerate 0-0 ranges from unpopulated imports.
  if (hasMin && hasMax && range.min === 0 && range.max === 0) {
    hit.referenceDirection = '';
    return '';
  }
  const direction = hit.direction || 'band';
  // A directional marker already at 100% optimal fit (e.g. eGFR >= 90 mL/min or
  // ApoB <= 0.70 g/L) should not trigger a false out-of-reference alarm.
  if ((direction === 'higher-better' || direction === 'lower-better') && hit.partial === 100) {
    hit.referenceDirection = '';
    return '';
  }
  const below = direction !== 'lower-better' && hasMin && value! < range.min!;
  const above = direction !== 'higher-better' && hasMax && value! > range.max!;
  hit.referenceDirection = below ? 'below' : above ? 'above' : '';
  return (below || above) ? `${hit.label} is outside its reference range${hit.profileContextOnly ? ` (${hit.date || 'date unknown'}; context only)` : ''}; review this result even when the composite looks favorable.` : '';
}

export function finalizeCustomScore(def: ScoreDefinition, parts: Array<ScorePart | null | undefined>, missing: MissingScoreInput[], flags: string[] = [], options: ScoreOptions = {}) {
  const available = parts.filter(Boolean) as ScorePart[];
  const core = available.filter(i => i.core && !i.profileContextOnly);
  const coreKeys = new Set([...available, ...missing].filter(i => i.core).map(i => i.coreGroup || i.key));
  const covered = new Set(core.map(i => i.coreGroup || i.key));
  const coverage = coreKeys.size ? covered.size / coreKeys.size : 0;
  const refinedScore = weightedFit(available, false);
  let score = weightedFit(core, true);
  // A core result with marked departure cannot be averaged into a reassuring green headline.
  const discordant = core.filter(i => i.partial! < 35);
  const coreAlertEntries: Array<{ alert: string; partial: number }> = [];
  const otherAlerts: string[] = [];
  for (const item of available) {
    const alert = referenceAlert(item);
    if (!alert) continue;
    if (item.core && !item.profileContextOnly) coreAlertEntries.push({ alert, partial: Number.isFinite(item.partial) ? item.partial! : 0 });
    else otherAlerts.push(alert);
  }
  coreAlertEntries.sort((a, b) => a.partial - b.partial);
  const coreAlerts = coreAlertEntries.map(entry => entry.alert);
  // Clinical guardrail ceiling: any scored core marker outside its lab reference
  // range caps the headline below 70 so the number matches the amber review tone.
  if (score != null && coreAlerts.length) score = Math.min(score, 69);
  if (discordant.length) flags.unshift(`${discordant.map(i => i.label).join(', ')}: marked departure from the scoring range. The average cannot explain this pattern on its own.`);
  const anchorWarning = panelAnchorWarning(def, available, options.profileContext || {});
  if (anchorWarning) { score = null; flags.unshift(anchorWarning); }
  // Decouple data completeness from biological tone: only core reference alerts
  // or marked core departures turn a >=70 score amber.
  const tone = score == null ? null : score >= 70 && (discordant.length || coreAlerts.length) ? 'strained' : resolveScoreTone(score);
  const optional = available.filter(i => !i.core);
  for (const item of optional) {
    const related = core.filter(i => i.evidenceGroup === item.evidenceGroup);
    const coreFit = related.length ? related.reduce((n, i) => n + i.partial! * i.effectiveWeight!, 0) / related.reduce((n, i) => n + i.effectiveWeight!, 0) : null;
    item.evidenceRole = item.profileContextOnly ? 'Cannot assess' : coreFit == null ? 'Different dimension' : (item.partial! >= 70) === (coreFit >= 70) ? 'Supports core pattern' : 'Differs from core pattern';
  }
  return applyScoreConfidence(applyScoreRecency({
    ...def,
    algorithmVersion: BIOLOGY_SCORE_VERSION,
    profileContext: options.profileContext || getBiologyProfileContext(options),
    score,
    refinedScore,
    anchorWarning,
    tone,
    severity: resolveScoreSeverity(score),
    coverage,
    coreCovered: covered.size,
    coreTotal: coreKeys.size,
    optionalAvailable: optional.filter(i => !i.profileContextOnly).length,
    optionalTotal: optional.length + missing.filter(i => !i.core).length,
    coverageLabel: resolveCoverageLabel(coverage),
    available,
    missing,
    attention: coreAlerts[0] || (discordant.length ? flags[0] : ''),
    contextLimited: core.some(i => i.contextLimited) || available.some(i => i.core && i.profileContextOnly && !covered.has(i.coreGroup || i.key)),
    flags: [...new Set([...coreAlerts, ...otherAlerts, ...getScoreProfileFlags(def.id, options.profileContext || {}), ...flags])],
  }));
}

export function computeWeightedComposite(data: ScoringData | null | undefined, def: ScoreDefinition, options: ScoreOptions = {}) {
  const profileContext = options.profileContext || getBiologyProfileContext(options);
  const available: ScorePart[] = [], missing: MissingScoreInput[] = [], flags: string[] = [];
  const panel = resolveScorePanel(data, def);
  def = { ...def, panelLabel: panel.panelLabel, panelRoute: panel.panelRoute };
  const eligibleCore = (input: ScoreInput) => input.core === true && (!input.coreSex?.length || !profileContext.sex || input.coreSex.includes(profileContext.sex as 'male' | 'female'));
  const budgets = new Map<string, number>();
  for (const input of panel.inputs) {
    const key = `${eligibleCore(input)}:${input.evidenceGroup}`;
    budgets.set(key, Math.max(budgets.get(key) || 0, input.weight * (input.sexWeightScale?.[profileContext.sex as 'male' | 'female'] ?? 1)));
  }
  for (const entry of [...panel.inputs.map(input => ({ input, hit: panel.hits.get(input.key) || getMarkerHit(data, input.paths) })), ...panel.extra]) {
    const { input, hit } = entry;
    const core = eligibleCore(input);
    const meta = { ...input, core, familyWeight: budgets.get(`${core}:${input.evidenceGroup}`), path: Array.isArray(input.paths) ? input.paths[0] : input.paths };
    if (!hit) { missing.push(meta); continue; }
    const modifier = getInputProfileModifier(hit, input, profileContext);
    const range = modifier.rangeOverride ?? hit.range;
    const referenceRange = modifier.referenceRangeOverride || (modifier.rangeOverride ? range : hit.referenceRange);
    const canonicalScoring = modifier.rangeOverride ? canonicalRange(hit, range) : hit.canonicalScoringRange || canonicalRange(hit, range);
    const canonicalRef = modifier.rangeOverride ? canonicalRange(hit, referenceRange) : hit.canonicalReferenceRange || canonicalRange(hit, referenceRange);
    const partial = scoreAgainstRange(hit.canonicalValue, canonicalScoring, {
      referenceRange: canonicalRef,
      direction: input.direction,
      dotKey: hit.dotKey,
    });
    let reason = input.contextOnly || hit.contextReason || (modifier.score === false ? modifier.flag : '');
    const hitAge = getAgeDays(hit.date);
    if (!core && (hitAge == null || hitAge < 0)) {
      reason = `${hit.label || input.label} has an unknown or future collection date.`;
    }
    if (partial == null && !reason) reason = 'No usable range for this assay; add its laboratory range before scoring.';
    if (modifier.flag) flags.push(modifier.flag);
    available.push({
      ...hit, ...meta, range,
      rangeLabel: modifier.rangeLabel || (modifier.rangeOverride ? hit.phaseLabel || 'Context range' : hit.rangeLabel),
      canonicalScoringRange: modifier.rangeOverride ? canonicalScoring : hit.canonicalScoringRange,
      ...(modifier.rangeOverride ? { referenceRange, canonicalReferenceRange: canonicalRef } : {}),
      partial: reason ? null : partial,
      weight: reason ? 0 : input.weight * (modifier.weightScale ?? 1),
      contextNote: modifier.flag || '',
      configuredWeight: input.weight,
      profileContextOnly: !!reason,
      suppressReferenceAlert: modifier.suppressReferenceAlert === true,
      contextReason: reason,
      recencyRequired: core && !reason,
      contextLimited: modifier.limited === true || /missing.*confidence|sample time missing/i.test(modifier.flag || ''),
    });
  }
  selectCurrentCoreAlternatives(available);
  // Optional inputs from a different sampling period (>90d from core) remain
  // inspectable as context without breaking same-day historical snapshots.
  const coreDates = available.filter(i => i.core && !i.profileContextOnly && i.date).map(i => i.date!).sort();
  const latestCore = coreDates.at(-1);
  const latestCoreAge = latestCore ? getAgeDays(latestCore) : null;
  for (const item of available) {
    if (!item.core && !item.profileContextOnly) {
      const itemAge = getAgeDays(item.date);
      const outsideCoreSpan = latestCoreAge != null && (itemAge == null || itemAge < 0 || Math.abs(itemAge - latestCoreAge) > SCORE_DATE_SPAN_DAYS);
      const staleWithoutCore = latestCoreAge == null && (itemAge == null || itemAge < 0 || itemAge > SCORE_STALE_DAYS);
      if (outsideCoreSpan || staleWithoutCore) {
        item.partial = null; item.weight = 0; item.profileContextOnly = true;
        item.contextReason = outsideCoreSpan
          ? 'Collected outside the core sampling period; retained as historical context.'
          : 'Collected over a year ago; retained as historical context.';
      }
    }
  }
  applyPanelContext(def, available, flags);
  return finalizeCustomScore(def, available, missing, flags, { ...options, profileContext });
}

// Exact proportional RMS point-loss attribution per core marker, summing to the
// total RMS deficit from 100 before any clinical out-of-reference ceiling cap.
export function corePointImpacts(score: Pick<ScoreResult, 'available'>): Map<string, number> {
  const core = (score.available || []).filter(i => i.core && !i.profileContextOnly && Number.isFinite(i.partial));
  const totalWeight = core.reduce((sum, item) => sum + (item.effectiveWeight ?? item.weight ?? 0), 0);
  const impacts = new Map<string, number>();
  if (!totalWeight) return impacts;
  let sqDeficitSum = 0;
  for (const item of core) {
    const w = item.effectiveWeight ?? item.weight ?? 0;
    const d = 100 - item.partial!;
    sqDeficitSum += d * d * w;
  }
  const totalLoss = sqDeficitSum > 0 ? Math.sqrt(sqDeficitSum / totalWeight) : 0;
  for (const item of core) {
    const w = item.effectiveWeight ?? item.weight ?? 0;
    const d = 100 - item.partial!;
    const shareSq = sqDeficitSum > 0 ? (d * d * w) / sqDeficitSum : 0;
    impacts.set(item.key, totalLoss * shareSq);
  }
  return impacts;
}

// Attribution follows the same RMS deficit weights as the headline.
export function coreScoreDrivers(score: Pick<ScoreResult, 'available'>) {
  const impacts = corePointImpacts(score);
  return ((score.available || []).filter(i => i.core && !i.profileContextOnly && Number.isFinite(i.partial)) as Array<ScorePart & { partial: number }>)
    .map(item => ({ item, impact: impacts.get(item.key) ?? 0 }))
    .sort((a, b) => b.impact - a.impact);
}

export function computeIronHandling(data: ScoringData | null | undefined, def: ScoreDefinition, options: ScoreOptions = {}) {
  return computeWeightedComposite(data, def, options);
}

export function computeThyroidCoherence(data: ScoringData | null | undefined, def: ScoreDefinition, options: ScoreOptions = {}) {
  return computeWeightedComposite(data, def, options);
}
