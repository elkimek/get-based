import type { ScoringData, ScorePart, ScoreResult } from './biology-score-types.js';

interface CoherenceComponent extends ScoreResult {
  id: string; title?: string; available: ScorePart[]; coherenceDomain?: string; coherenceWeight?: number;
  rawScore?: number | null | undefined; recencyStatus?: string; attention?: string | undefined;
  scoreConfidence?: string; scoreConfidenceWarning?: string;
}

// biology-score-coherence.ts — Biological Coherence aggregator across 11 clean baseline domains.

import { applyScoreConfidence, applyScoreRecency, resolveCoverageLabel, resolveScoreTone } from './biology-score-engine.js';
import { BIOLOGY_SCORE_VERSION } from './biology-score-contract.js';

const COHERENCE_DOMAIN_LABELS = {
  metabolic: 'Metabolic health',
  endocrine: 'Thyroid function',
  cardiovascular: 'Cardiovascular lipids',
  inflammation: 'Inflammatory balance',
  blood: 'Iron status',
  methylation: 'Methylation & B-vitamins',
  kidney: 'Kidney & filtration',
  liver: 'Liver & bile flow',
  mineral: 'Bone & mineral health',
  immune: 'Immune & blood counts',
  hormones: 'Hormone axis',
};

export const COHERENCE_DOMAIN_WEIGHTS = {
  metabolic: 1.25,
  cardiovascular: 1.2,
  inflammation: 1.05,
  blood: 1.1,
  endocrine: 1.0,
  kidney: 1.0,
  liver: 1.0,
  hormones: 0.95,
  methylation: 0.9,
  mineral: 0.9,
  immune: 0.9,
};

interface CoherenceDomain extends ScorePart { domainCoverage: number; primaryScoreId: string; contributorIds: string[] }
interface MissingCoherenceDomain { key: string; label: string; weight: number; core: boolean; primaryScoreId: string; unavailableReason: string }
interface OverviewMembership { id: string; title: string; domain: string; included: boolean; optional: boolean; label: string }
type RecencyAwareScore = ReturnType<typeof applyScoreRecency<ScoreResult>>;
type CoherenceOverview<Definition> = Definition & Omit<ReturnType<typeof applyScoreConfidence<RecencyAwareScore>>, 'available' | 'missing'> & {
  contextLimited: boolean; attention: string; algorithmVersion: string; methodology: string;
  score: number | null; anchorWarning: string; tone: string | null;
  coverage: number; coverageLabel: string; presentationDates: Array<string | undefined>;
  available: CoherenceDomain[]; missing: MissingCoherenceDomain[]; flags: string[];
  historicalSnapshot?: CoherenceOverview<Definition>; membership?: OverviewMembership[];
};

export function computeBiologicalCoherence<Definition extends { id: string; panelTier?: string }, Component extends CoherenceComponent>(
  data: ScoringData | null | undefined,
  def: Definition,
  scoreDefinitions: Definition[],
  computeComponents: (data: ScoringData | null | undefined, defs: Definition[]) => Component[],
): CoherenceOverview<Definition> {
  const componentDefs = scoreDefinitions.filter((scoreDef) =>
    scoreDef.id !== def.id && scoreDef.panelTier !== 'extended'
  );
  const componentScores = computeComponents(data, componentDefs);
  const domainBuckets = new Map<string, Array<{ score: Component; weight: number }>>();
  for (const score of componentScores) {
    const domain = score.coherenceDomain || 'metabolic';
    const weight = score.coherenceWeight || 1;
    if (!domainBuckets.has(domain)) domainBuckets.set(domain, []);
    domainBuckets.get(domain)!.push({ score, weight });
  }

  const available: CoherenceDomain[] = [];
  const missing: MissingCoherenceDomain[] = [];
  const collectionInputs: ScorePart[] = [];
  let totalDomainWeight = 0;
  let availableDomainWeight = 0;
  let sqDeficitSum = 0;
  for (const [domain, items] of domainBuckets.entries()) {
    const domainWeight = COHERENCE_DOMAIN_WEIGHTS[domain as keyof typeof COHERENCE_DOMAIN_WEIGHTS] || 1;
    const label = COHERENCE_DOMAIN_LABELS[domain as keyof typeof COHERENCE_DOMAIN_LABELS] || domain;
    totalDomainWeight += domainWeight;
    const live = items.filter(({ score }) => Number.isFinite(score.score));
    if (!live.length) {
      const source = items[0]!.score;
      const historical = items.some(({ score }) => Number.isFinite(score.rawScore) && ['stale', 'mixed-dates'].includes(score.recencyStatus!));
      missing.push({
        key: domain, label, weight: domainWeight, core: true,
        primaryScoreId: source.id,
        unavailableReason: historical ? 'Older results' : 'Needs inputs',
      });
      continue;
    }
    collectionInputs.push(...live.flatMap(i => i.score.available.filter(marker => marker.core && !marker.profileContextOnly)));
    const liveWeight = live.reduce((sum, item) => sum + item.weight, 0) || 1;
    const domainScore = Math.round(live.reduce((sum, item) => sum + item.score.score! * item.weight, 0) / liveWeight);
    const domainCoverage = live.reduce((sum, item) => sum + (item.score.coverage || 0) * item.weight, 0) / items.reduce((sum, item) => sum + item.weight, 0);
    const weakest = live.slice().sort((a, b) => a.score.score! - b.score.score!)[0];
    const domainTone = live.some(i => ['poor', 'concerning', 'severe'].includes(i.score.tone || ''))
      ? 'poor'
      : live.some(i => i.score.tone === 'strained')
        ? 'strained'
        : resolveScoreTone(domainScore);
    availableDomainWeight += domainWeight;
    const deficit = 100 - domainScore;
    sqDeficitSum += deficit * deficit * domainWeight;
    available.push({
      key: domain,
      label,
      displayValue: `${domainScore}/100`,
      unit: '',
      date: live.flatMap(i => i.score.available.filter(marker => marker.core && !marker.profileContextOnly).map(marker => marker.date)).filter(Boolean).sort().at(-1) || '',
      core: true,
      contextLimited: live.some(i => i.score.scoreConfidence !== 'high' || i.score.attention),
      partial: domainScore,
      tone: domainTone,
      weight: domainWeight,
      effectiveWeight: domainWeight,
      id: '',
      domainCoverage,
      primaryScoreId: weakest?.score.id || live[0]?.score.id || '',
      contributorIds: live.map(item => item.score.id),
    });
  }

  let score = availableDomainWeight > 0 ? Math.round(Math.max(0, Math.min(100, 100 - Math.sqrt(sqDeficitSum / availableDomainWeight)))) : null;
  const coverage = totalDomainWeight > 0 ? available.reduce((n, i) => n + i.weight * i.domainCoverage, 0) / totalDomainWeight : 0;
  // Minimum breadth is a product rule, separate from biological certainty.
  const anchorWarning = available.length < 3 || coverage < 0.25 ? 'An overview needs at least 3 domains and 25% core coverage. Your available domain results are shown below.' : '';
  if (anchorWarning) score = null;
  const extendedTotal = scoreDefinitions.filter(scoreDef => scoreDef.id !== def.id && scoreDef.panelTier === 'extended').length;
  const flags = [
    'Built from 11 non-overlapping baseline domains; optional panels add depth without changing the baseline denominator.',
    `${available.length}/${available.length + missing.length} baseline domains live.`,
  ];
  if (extendedTotal) flags.push(`${extendedTotal} optional score${extendedTotal === 1 ? ' remains' : 's remain'} outside the baseline overview.`);
  const liveComponents = componentScores.filter(s => Number.isFinite(s.score));
  const hasCoreAlert = liveComponents.some(i => !!i.attention);
  const hasLowDomain = available.some(d => Number.isFinite(d.partial) && d.partial! < 50);
  // Decouple data completeness from biological tone: missing optional domains
  // reduce coverage, but do not turn a healthy score amber.
  const tone = score == null ? null : score >= 70 && (hasCoreAlert || hasLowDomain) ? 'strained' : resolveScoreTone(score);
  return applyScoreConfidence(applyScoreRecency({
    contextLimited: liveComponents.some(i => i.scoreConfidence !== 'high' || i.attention),
    attention: liveComponents.find(i => i.attention)?.attention || '',
    ...def,
    algorithmVersion: BIOLOGY_SCORE_VERSION,
    methodology: 'Root-mean-square weighted agreement across available baseline domains, scored against optimal wellness targets with lab reference guardrails. Coverage is reported separately from biological fit; this is an overview, not a clinical diagnosis.',
    score, anchorWarning,
    tone,
    coverage,
    coverageLabel: resolveCoverageLabel(coverage),
    presentationDates: [...new Set(collectionInputs.map(i => i.date))].sort(),
    available,
    missing,
    flags: [...flags, ...liveComponents.filter(i => i.attention || i.scoreConfidence !== 'high').map(i => `${i.title}: ${i.attention || i.scoreConfidenceWarning || i.recencyMessage}`)],
  }, collectionInputs));
}
