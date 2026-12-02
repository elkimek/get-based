import type { CoverageScore } from './biology-score-coverage-planner.js';
import type { ScorePart, ScoreResult, ScoreTrend } from './biology-score-types.js';
import type { parseAnswer, generationDetails } from './biology-score-ai-protocol.js';

export interface AIExplanationScore extends CoverageScore, Pick<ScoreResult, 'score' | 'tone' | 'flags'> {
  available: ScorePart[];
  historicalSnapshot?: AIExplanationScore;
  aiViews?: { score: AIExplanationScore; labels: string[]; material?: string }[];
  scoreTrend?: ScoreTrend | null;
  rawScore?: number | null; recencyStatus?: string; recencyBadge?: string;
  algorithmVersion?: string; evidence?: string; scoreConfidenceLabel?: string; boundary?: string;
  methodology?: string; panelLabel?: string; scopeLabel?: string; question?: string;
  basicInputs?: string[]; extendedInputs?: string[];
}
type AIAnswer = NonNullable<ReturnType<typeof parseAnswer>> & { generation: ReturnType<typeof generationDetails> };
interface BiologyAIDeps {
  callClaudeAPI: typeof callAssistantFeatureAI;
  hasAIProvider: typeof hasAssistantFeatureProvider;
  isAIPaused: typeof isAIPaused;
  automaticEnabled: () => boolean;
}
interface BatchOptions { automatic?: boolean; onBatch?: ((group: AIExplanationScore[], result: Awaited<ReturnType<typeof generateBatch>>) => void | Promise<void>) | null; shouldContinue?: () => boolean }

import { configureRuntimeFunctions } from './runtime-callbacks.js';
// biology-score-ai.js — embedded AI interpretation for deterministic Biology Scores.

import { effectiveMissingMarkers } from './biology-score-coverage-planner.js';
import { corePointImpacts } from './biology-score-engine.js';
import { specimenLabel } from './biology-score-panel-policy.js';
import { isAIPaused } from './api.js';
import { callAssistantFeatureAI, getAssistantFeatureIdentity, hasAssistantFeatureProvider } from './ai-feature-routing.js';
import { getProfiles } from './profile.js';
import { state } from './state.js';
import { isProfileReadBlocked } from './profile-load-safety.js';
import { AGENT_HOST_MAX_PROMPT_CHARS } from '../shared/agent-host-protocol.js';

// Leave room for transport role labels and response schema. Keep every
// score's complete comparison evidence together; never truncate lab facts.
const REQUEST_CHARS = AGENT_HOST_MAX_PROMPT_CHARS - 4_096;
// Prefer ONE shared pass for the full 13-score catalog whenever it fits safely
// inside the prompt budget; only split unusually large multi-date profiles.
const BATCH_CHARS = 72_000;
const BATCH_SCORES = 13;
export function biologyAIRequestOptions() {
  return { reasoningEffort: 'low', preferNativeContext: true, requestRetries: 0,
    requestTimeoutMs: 120_000, forceNonStream: true, signal: AbortSignal.timeout(120_000) };
}
const incompleteMessage = 'The AI response was incomplete. Saved insights are unchanged; update missing insights to retry.';
const oversizedScoreMessage = 'This score’s comparison is too large for one AI request. Its saved explanation is unchanged; other scores can still refresh.';

const biologyScoreAIDeps: BiologyAIDeps = {
  callClaudeAPI: callAssistantFeatureAI,
  hasAIProvider: hasAssistantFeatureProvider,
  isAIPaused,
  automaticEnabled: () => false,
};

export function configureBiologyScoreAIDeps(deps: Partial<BiologyAIDeps> = {}) {
  return configureRuntimeFunctions(biologyScoreAIDeps, deps, ["callClaudeAPI","hasAIProvider","isAIPaused","automaticEnabled"]);
}

function formatRangeBound(value: number | string | null | undefined) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '–';
  return String(Number.parseFloat(n.toPrecision(6)));
}

function formatTargetRange(item: ScorePart) {
  const min = item?.range && Number.isFinite(item.range.min) ? Number(item.range.min) : null;
  const max = item?.range && Number.isFinite(item.range.max) ? Number(item.range.max) : null;
  if (min == null && max == null) return '';
  const unit = item?.unit ? ` ${item.unit}` : '';
  if (min == null) return `≤${formatRangeBound(max)}${unit}`;
  if (max == null) return `≥${formatRangeBound(min)}${unit}`;
  return `${formatRangeBound(min)}–${formatRangeBound(max)}${unit}`;
}

function singleViewScoreLine(score: AIExplanationScore) {
  score = score.historicalSnapshot || score;
  const scoreText = Number.isFinite(score.score) ? `${score.score}/100` : Number.isFinite(score.rawScore) && ['stale', 'mixed-dates'].includes(score.recencyStatus!) ? `${score.rawScore}/100 (historical ${score.recencyStatus} estimate, not current)` : 'not current';
  const toneText = score.tone || 'not scored';
  const coverageText = `${Math.round((score.coverage || 0) * 100)}% coverage`;
  const recency = score.recencyStatus && score.recencyStatus !== 'fresh' ? `; recency: ${score.recencyBadge}` : '';
  const trendText = score.scoreTrend && Number.isFinite(score.scoreTrend.delta)
    ? `; vs prior draw (${score.scoreTrend.previousDate}): ${score.scoreTrend.delta >= 0 ? '+' : ''}${score.scoreTrend.delta} (from ${score.scoreTrend.previousScore}/100)`
    : '';
  const coreWeight = score.available.filter(i => i.core && !i.profileContextOnly).reduce((n, i) => n + (i.effectiveWeight || 0), 0);
  const impacts = corePointImpacts(score);
  const used = score.available.map(item => {
    const fit = item.profileContextOnly || !Number.isFinite(item.partial) ? 'context only / excluded from score' : `fit ${Math.round(item.partial!)}/100`;
    const target = formatTargetRange(item);
    const rangeLabel = item.rangeLabel || 'scoring range';
    const impact = impacts.get(item.key);
    const contribution = item.core && !item.profileContextOnly && coreWeight && Number.isFinite(impact) && Number.isFinite(item.effectiveWeight)
      ? `; core share ${(100 * item.effectiveWeight! / coreWeight).toFixed(1)}%; −${impact!.toFixed(1)} points`
      : '';
    const assay = [specimenLabel(item), item.method].filter(Boolean).join(' / ');
    return `${item.label}${assay ? ` [${assay}]` : ''}: ${item.displayValue}${item.unit ? ` ${item.unit}` : ''}${target ? `; ${rangeLabel} ${target}` : ''}, ${fit}, date ${item.date || 'unknown'}; ${item.core ? 'core' : 'additional'}; ${item.contextReason || item.evidenceRole || ''}${contribution}`;
  }).join('\n');
  const missing = effectiveMissingMarkers(score).map(item => `${item.coreGroupLabel || item.label} (${item.core ? 'core requirement' : 'optional context'})`).join(', ') || 'none';
  const flags = score.flags?.join('\n') || 'none';
  return `Model: ${score.algorithmVersion}; ${score.evidence} heuristic. Core status: ${score.scoreConfidenceLabel}. Interpretation boundary: ${score.boundary || ''} ${score.methodology}. Route: ${score.panelLabel || score.scopeLabel || 'core marker pattern'}; headline uses core only.\nQuestion: ${score.question || ''}\nScore: ${scoreText}; tone: ${toneText}; ${coverageText}${recency}${trendText}\nMinimum useful panel: ${(score.basicInputs || []).join(', ')}\nAdditional context panel: ${(score.extendedInputs || []).join(', ')}\nUsed inputs:\n${used || 'none'}\nMissing inputs: ${missing}\nFlags:\n${flags}`;
}

export function scoreLine(score: AIExplanationScore) {
  if (!score.aiViews?.length) return singleViewScoreLine(score);
  // Collapse views that produce identical evidence (e.g. optimal/3m and reference/3m when both are empty).
  const groupedViews: Array<{ labels: string[]; score: AIExplanationScore; text: string; flagKey: string }> = [];
  const byText = new Map<string, (typeof groupedViews)[number]>();
  for (const view of score.aiViews) {
    const text = singleViewScoreLine(view.score);
    const flagKey = ((view.score.historicalSnapshot || view.score).flags || []).join('; ') || 'none';
    const existing = byText.get(text);
    if (existing) existing.labels.push(...view.labels);
    else {
      const entry = { labels: [...view.labels], score: view.score, text, flagKey };
      byText.set(text, entry);
      groupedViews.push(entry);
    }
  }
  const [first, ...rest] = groupedViews;
  const baseline = first!.text;
  const lines = new Set(baseline.split('\n'));
  if (!rest.length) return `Views: ${first!.labels.join(', ')}\n${baseline}`;
  return `COMPARISON SCOPE: one interpretation across all the views below. Labels are scoring mode / date filter. All = all results, 1y/6m/3m = selected lookback. Identical views are grouped.\nViews: ${first!.labels.join(', ')}\n${baseline}\n\n${rest.map(view => {
    // Keep only changed lines, so shared marker/context/method text is not
    // repeated for every view. Lines include their own marker labels.
    const presented = view.score.historicalSnapshot || view.score;
    const changes = view.text.split('\n').filter(line => line && !lines.has(line)).map(line => line.startsWith('Model:')
      ? `Core status: ${presented.scoreConfidenceLabel}; route: ${presented.panelLabel || 'core marker pattern'}.`
      : line);
    const flagsLine = view.flagKey !== first!.flagKey ? `\nComplete flags for this view: ${view.flagKey}` : '';
    return `Views: ${view.labels.join(', ')} — changed values follow (absent inputs are listed under Missing inputs):\n${changes.join('\n') || 'Same interpretation.'}${flagsLine}`;
  }).join('\n\n')}`;
}

export function canAutomaticallyExplainBiologyScores() {
  return !isProfileReadBlocked(state.currentProfile) && biologyScoreAIDeps.automaticEnabled() && biologyScoreAIDeps.hasAIProvider() && !biologyScoreAIDeps.isAIPaused()
    && !getProfiles().find(profile => profile.id === state.currentProfile)?.tags?.includes('demo');
}

function requireProvider() {
  if (isProfileReadBlocked(state.currentProfile)) throw new Error('This profile is read-blocked until unlocked.');
  if (!biologyScoreAIDeps.hasAIProvider()) throw new Error('Connect an AI provider first.');
  if (biologyScoreAIDeps.isAIPaused()) throw new Error('AI features are paused.');
}

export async function generateBiologyScoreAIAnswer(score: AIExplanationScore | null | undefined) {
  if (!score) throw new Error('Score not found');
  requireProvider();
  const messages = [{ role: 'user', content: scoreLine(score) }];
  if (messages[0]!.content.length > REQUEST_CHARS) throw new Error(oversizedScoreMessage);
  const identity = getAssistantFeatureIdentity();
  const { system, answerSchema, parseAnswer, generationDetails } = await import('./biology-score-ai-protocol.js');
  const result = await biologyScoreAIDeps.callClaudeAPI({ system, messages, jsonMode: true, jsonSchema: answerSchema, maxTokens: 1_200, consentKind: 'text', ...biologyAIRequestOptions() }) as { text: string; usage?: unknown };
  const answer = parseAnswer(result.text);
  if (!answer) throw new Error(incompleteMessage);
  return { ...answer, generation: generationDetails(identity, result, 1) };
}

// Share one pass when it fits; large profiles use bounded groups of whole scores.
export async function generateBiologyScoreAIAnswers(scores: readonly AIExplanationScore[], { automatic = false, onBatch = null, shouldContinue = () => true }: BatchOptions = {}) {
  requireProvider();
  const answers: Record<string, AIAnswer> = {};
  const errors: Record<string, string> = {};
  const batches: AIExplanationScore[][] = [];
  const prompts = new Map(scores.map(score => [score.id, `Score ID: ${score.id}\n${scoreLine(score)}`]));
  let batch: AIExplanationScore[] = [], size = 0;
  for (const score of scores) {
    const length = prompts.get(score.id)?.length || 0;
    if (length > REQUEST_CHARS) { errors[score.id] = oversizedScoreMessage; continue; }
    if (batch.length && (batch.length >= BATCH_SCORES || size + 2 + length > BATCH_CHARS)) { batches.push(batch); batch = []; size = 0; }
    size += (size ? 2 : 0) + length; batch.push(score);
  }
  if (batch.length) batches.push(batch);
  let stopped = '';
  for (const group of batches) {
    if (stopped) {
      for (const score of group) errors[score.id] = stopped;
      continue;
    }
    if (!shouldContinue()) {
      for (const score of group) errors[score.id] = 'Profile changed. Return to this profile to refresh its unfinished insights.';
      continue;
    }
    const result = await generateBatch(group, prompts, automatic);
    if (result.requestFailed) stopped = 'AI request failed. Remaining insights were not requested; saved insights are unchanged.';
    try { await onBatch?.(group, result); }
    catch (error) {
      stopped = 'Could not save the explanation. Retry saving before requesting more insights.';
      for (const score of group) {
        delete result.answers[score.id];
        result.errors[score.id] = error instanceof Error ? error.message : 'Could not save the explanation. Please retry.';
      }
    }
    Object.assign(answers, result.answers); Object.assign(errors, result.errors);
  }
  return { answers, errors, failedIds: scores.filter(score => !answers[score.id]).map(score => score.id) };
}

async function generateBatch(scores: readonly AIExplanationScore[], prompts: ReadonlyMap<string, string>, automatic: boolean) {
  const answers: Record<string, AIAnswer> = {}, errors: Record<string, string> = {};
  let requestFailed = false;
  const identity = getAssistantFeatureIdentity();
  try {
    const { system, answerSchema, parseAnswerObject, parseBatch, generationDetails } = await import('./biology-score-ai-protocol.js');
    const scoreIds = scores.map(s => s.id);
    const schema = { type: 'object', additionalProperties: false, required: scoreIds,
      properties: Object.fromEntries(scoreIds.map(id => [id, answerSchema])) };
    const result = await biologyScoreAIDeps.callClaudeAPI({
      system: `${system} For this shared pass, return ONE raw JSON object (no markdown fences, no outer wrapper key) keyed by these exact score IDs: ${scoreIds.join(', ')}. Each value must be {"summary":"...","explanation":"..."}. Keep each score's evidence separate.`,
      messages: [{ role: 'user', content: scores.map(s => prompts.get(s.id)).join('\n\n') }],
      jsonMode: true, jsonSchema: schema, maxTokens: Math.min(16_384, Math.max(1_200, 900 * scores.length)),
      ...biologyAIRequestOptions(), consentKind: automatic ? 'automatic-insight' : 'text',
    }) as { text: string; usage?: unknown };
    const parsed = parseBatch(result.text);
    const lowerIndex = new Map(Object.entries(parsed).map(([k, v]) => [k.toLowerCase(), v]));
    const generation = generationDetails(identity, result, scores.length);
    for (const score of scores) {
      const candidate = Object.hasOwn(parsed, score.id) ? parsed[score.id] : lowerIndex.get(score.id.toLowerCase());
      const answer = parseAnswerObject(candidate);
      if (answer) answers[score.id] = { ...answer, generation };
      else errors[score.id] = incompleteMessage;
    }
  } catch (error) {
    requestFailed = true;
    for (const score of scores) errors[score.id] = error instanceof Error ? error.message : incompleteMessage;
  }
  return { answers, errors, requestFailed };
}
