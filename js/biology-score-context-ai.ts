import type { ActiveData } from './data-view-types.js';
import type { NormalizedProfileData } from '../types/app-state.js';

type ReviewData = Partial<ActiveData> | null | undefined;
import type { BiologyContextReview } from './biology-score-context-contract.js';
export type { BiologyContextReview } from './biology-score-context-contract.js';
interface GeneticContext { source?: unknown; apoe?: unknown; mtdna?: unknown; mtDNA?: unknown; mtdnaHaplogroup?: unknown; mtDnaHaplogroup?: unknown; snps?: Record<string, { effect?: unknown; valence?: unknown; category?: string } | null> }
type WearableSummary = NonNullable<Parameters<typeof getSleepContextMismatch>[1]> & { metrics: Record<string, NonNullable<Parameters<typeof getSleepContextMismatch>[1]>['metrics'][string] & { baselineP25?: unknown; baselineP75?: unknown }> };
type ContextProfile = Pick<Partial<NormalizedProfileData>, 'diagnoses' | 'exercise' | 'sleepRest' | 'stress' | 'diet' | 'loveLife' | 'environment' | 'lightCircadian' | 'supplements' | 'healthGoals' | 'contextNotes' | 'interpretiveLens' | 'menstrualCycle'> & {
  biologyScoreContextAI?: BiologyContextReview | null;
  genetics?: GeneticContext | null; wearableSummary?: WearableSummary | null;
  sunSessions?: { startedAt?: unknown; endedAt?: unknown }[] | null;
  deviceSessions?: { startedAt?: unknown; endedAt?: unknown }[] | null;
  lightMeasurements?: { capturedAt?: unknown }[] | null;
};
type ContextProfileState = NormalizedProfileData & { biologyScoreContextAI?: BiologyContextReview | null };
type SafeContext = Record<string, boolean | number | string | string[]> | (SafeContext | string)[] | null;

// biology-score-context-ai.js — AI-assisted context flag review for deterministic Biology Scores.

import { biologyAIRequestOptions } from './biology-score-ai.js';
import { queueBiologyScoreWrite } from './biology-score-persistence.js';
import { mergeProfileMutation } from './profile-data-writes.js';
import { isProfileReadBlocked } from './profile-load-safety.js';
import { AGENT_HOST_MAX_PROMPT_CHARS } from '../shared/agent-host-protocol.js';
import { getErrorMessage } from './caught-error.js';
import { filterDatesByRange, getActiveData, invalidateActiveDataCache, saveImportedDataForProfile } from './data.js';
import {
  isGeneticsPriorityInAIContext,
  isGeneticsSummaryInAIContext,
  isInsightContextCardsEnabled,
  isLabMarkersContextEnabled,
  isLightSunContextEnabled,
  isSupplementsMedsContextEnabled,
} from './lab-context-settings.js';
import { getSleepContextMismatch, isWearableContextEnabled } from './lab-context-wearables.js';
import { getAssistantFeatureIdentity } from './ai-feature-routing.js';
import { getProfiles } from './profile.js';
import { state } from './state.js';
import {projectBiologyContextReview} from './biology-context-presentation.js';
import {renderHTML as renderContext} from './components/BiologyContextPresentation.svelte.html.js';
import { hashString, showNotification } from './utils.js';
import { healthGoalList, sortHealthGoalsByPriority } from './health-goals-utils.js';
import { getCurrentSupplements, getSupplementsOverlappingRange } from './supplement-medication-domain.js';
import { resolveActiveMarkerPath } from './marker-placement.js';
import { createLabContextDisclosure } from './lab-context-disclosure.js';
import { buildCompactSupplementContextRecords } from './supplement-context.js';

import { biologyScoreContextAIDeps } from './biology-score-context-runtime.js';
export { configureBiologyScoreContextAIDeps } from './biology-score-context-runtime.js';
import { CONTEXT_REVIEW_RANGES } from './biology-score-context-contract.js';
export { CONTEXT_REVIEW_RANGES } from './biology-score-context-contract.js';

const FLAG_LABELS: Record<string, string> = {
  lowMuscleMass: 'Low muscle / creatinine unreliable',
  hormoneTherapy: 'Hormone therapy / TRT / hormonal contraception',
  postmenopause: 'Postmenopause / no active cycle',
  intenseTrainingRecent: 'Recent intense training near blood draw',
  acuteIllnessNearDraw: 'Acute illness / infection / injury near blood draw',
};
const FLAG_KEYS = Object.keys(FLAG_LABELS);
const applicableFlagKeys = () => FLAG_KEYS.filter(flag => flag !== 'postmenopause' || state.profileSex === 'female');
const flagLabel = (flag: string) => flag === 'hormoneTherapy' && state.profileSex !== 'female' ? 'Hormone therapy / TRT' : FLAG_LABELS[flag];
let installed = false;

function safeContextText(value: unknown, max = 500) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function safeStructuredContext(value: unknown, allowedKeys: readonly string[], maxPerField = 120): SafeContext {
  if (!value || typeof value !== 'object') return null;
  if (Array.isArray(value)) return value.slice(0, 12).map(item => typeof item === 'object'
    ? safeStructuredContext(item, allowedKeys, maxPerField)
    : safeContextText(item, maxPerField)).filter(Boolean);
  const out: Record<string, unknown> = {};
  for (const key of allowedKeys) {
    const v = (value as Record<string, unknown>)[key];
    if (v == null || v === '') continue;
    if (typeof v === 'boolean' || typeof v === 'number') out[key] = v;
    else if (typeof v === 'string') out[key] = safeContextText(v, maxPerField);
    else if (Array.isArray(v)) out[key] = v.slice(0, 8).map(item => safeContextText(item, maxPerField)).filter(Boolean);
  }
  return Object.keys(out).length ? out as Record<string, boolean | number | string | string[]> : null;
}

function safeCondition(item: { name?: unknown; severity?: unknown; status?: unknown; since?: unknown; note?: unknown } | string | number | boolean | null | undefined) {
  if (item && typeof item === 'object') {
    return safeContextText([item.name, item.severity, item.status, item.since && `since ${item.since}`, item.note].filter(Boolean).join(' — '), 180);
  }
  return safeContextText(item, 120);
}

function geneticsSummary(imported: ContextProfile | null | undefined) {
  const includeSummary = isGeneticsSummaryInAIContext();
  const includePriority = isGeneticsPriorityInAIContext();
  if (!includeSummary && !includePriority) return null;
  const genetics = imported?.genetics || null;
  const snps = includePriority ? (genetics?.snps || {}) : {};
  if (!genetics && !Object.keys(snps).length) return null;
  const out: Record<string, unknown> = {};
  if (includeSummary) {
    // Stored source labels can be private filenames or paths; keep them out of AI context.
    const apoe = safeContextText(genetics?.apoe, 40);
    const rawMtdna = genetics?.mtdna ?? genetics?.mtDNA ?? genetics?.mtdnaHaplogroup ?? genetics?.mtDnaHaplogroup;
    const mtdnaValue = rawMtdna && typeof rawMtdna === 'object'
      ? (rawMtdna as { haplogroup?: unknown }).haplogroup
      : rawMtdna;
    const mtdna = safeContextText(mtdnaValue, 40);
    if (apoe) out.apoe = apoe;
    if (mtdna) out.mtdna = mtdna;
  }
  const categories: Record<string, number> = {};
  for (const stored of Object.values(snps)) {
    const effect = String(stored?.effect || '').toLowerCase();
    const valence = String(stored?.valence || '').toLowerCase();
    if ((effect === 'none' || effect === '') && valence !== 'protective') continue;
    const cat = stored?.category || 'other';
    categories[cat] = (categories[cat] || 0) + 1;
  }
  if (includePriority && Object.keys(snps).length) {
    out.snpCount = Object.keys(snps).length;
    out.categories = categories;
  }
  return Object.keys(out).length ? out : null;
}

function lightSummary(imported: ContextProfile | null | undefined, { includeRollingCounts = true } = {}) {
  const includeLightContext = isLightSunContextEnabled();
  if (!includeLightContext) return { includeLightContext: false };
  const lightCircadian = safeStructuredContext(imported?.lightCircadian, ['amLight','daytime','uvExposure','skinType','evening','screenTime','techEnv','cold','grounding','mealTiming','note','morningLight','daylight','eveningLight','screenUse','notes'], 120);
  if (!includeRollingCounts) return { lightCircadian, includeLightContext };
  return {
    lightCircadian,
    sunSessions14d: Array.isArray(imported?.sunSessions) ? imported.sunSessions.filter(s => Number(s?.endedAt || s?.startedAt || 0) >= Date.now() - 14 * 86400000).length : 0,
    deviceSessions14d: Array.isArray(imported?.deviceSessions) ? imported.deviceSessions.filter(s => Number(s?.endedAt || s?.startedAt || 0) >= Date.now() - 14 * 86400000).length : 0,
    measurements14d: Array.isArray(imported?.lightMeasurements) ? imported.lightMeasurements.filter(m => Number(m?.capturedAt || 0) >= Date.now() - 14 * 86400000).length : 0,
    includeLightContext,
  };
}

function bodySummary(imported: ContextProfile | null | undefined) {
  const includeBodyContext = isWearableContextEnabled();
  if (!includeBodyContext) return { includeBodyContext: false };
  const metrics = imported?.wearableSummary?.metrics || {};
  const pick = (key: string) => metrics[key] ? { d7: metrics[key]!.rolling?.d7, baseline: metrics[key]!.baseline, p25: metrics[key]!.baselineP25, p75: metrics[key]!.baselineP75 } : null;
  return { includeBodyContext, hrv: pick('hrv_rmssd'), rhr: pick('rhr'), sleep: pick('sleep_score'), readiness: pick('readiness_score') };
}

function supplementsSummary(imported: ContextProfile | null | undefined, data: ReviewData) {
  if (!Array.isArray(imported?.supplements)) return [];
  const relevant = [...new Set([...getCurrentSupplements(imported.supplements), ...(data?.dates?.length
    ? getSupplementsOverlappingRange(imported.supplements, data.dates[0]!, data.dates[data.dates.length - 1]!) : [])])];
  return buildCompactSupplementContextRecords(relevant, {
    historyRange: data?.dates?.length ? { start: data.dates[0]!, end: data.dates[data.dates.length - 1]! } : undefined,
  });
}

function supplementInventoryFingerprint(imported: ContextProfile | null | undefined) {
  if (!isSupplementsMedsContextEnabled()) return '';
  try { return hashString(JSON.stringify(imported?.supplements || [])); }
  catch { return hashString(String(imported?.supplements || '')); }
}

function latest(data: ReviewData, cat: string, key: string) {
  const m = resolveActiveMarkerPath(data?.categories, cat, key)?.marker;
  if (!m?.values?.length) return '';
  const idx = m.values.map((v, i) => v == null ? null : i).filter(i => i != null).at(-1);
  if (idx == null) return '';
  return `${m.name || key}: ${m.values[idx]}${m.unit ? ` ${m.unit}` : ''} (${data?.dates?.[idx] || m.singleDate || 'date unknown'})`;
}

const BIOLOGY_CONTEXT_LABS: [string, string][] = [
  ['biochemistry', 'creatinine'], ['biochemistry', 'egfr'], ['biochemistry', 'cystatinC'], ['biochemistry', 'gfrCystatin'],
  ['proteins', 'hsCRP'], ['proteins', 'crp'], ['hematology', 'hemoglobin'], ['hematology', 'hematocrit'], ['hematology', 'wbc'],
  ['iron', 'ferritin'], ['biochemistry', 'ast'], ['biochemistry', 'alt'], ['biochemistry', 'creatineKinase'],
  ['hormones', 'testosterone'], ['hormones', 'estradiol'], ['hormones', 'shbg'], ['hormones', 'lh'], ['hormones', 'fsh'],
];

function recentContextLabs(data: ReviewData) {
  if (!isLabMarkersContextEnabled() || !data?.dates || !data.categories) return [];
  const visible = createLabContextDisclosure().project(data as ActiveData);
  const labs: string[] = [];
  BIOLOGY_CONTEXT_LABS.forEach(([c, k]) => {
    const v = latest(visible, c, k);
    if (v) labs.push(v);
  });
  return labs;
}

function buildInsightContextPayload(imported: ContextProfile | null | undefined, data: ReviewData) {
  const includeInsightCards = isInsightContextCardsEnabled();
  const includeSupplementsMeds = isSupplementsMedsContextEnabled();
  const includeTrackedSleep = isWearableContextEnabled();
  const diagnoses = includeInsightCards ? (imported?.diagnoses || {}) : {};
  return {
    includeInsightCards,
    includeSupplementsMeds,
    currentExplicitFlags: includeInsightCards ? Object.fromEntries(Object.entries(diagnoses.flags || {}).filter(([key]) => key !== 'postmenopause' || state.profileSex === 'female')) : {},
    diagnoses: includeInsightCards && Array.isArray(diagnoses.conditions) ? diagnoses.conditions.slice(0, 20).map(safeCondition).filter(Boolean) : [],
    procedures: includeInsightCards ? safeContextText(diagnoses.proceduresNote, 240) : '',
    medicalNote: includeInsightCards ? safeContextText(diagnoses.note, 240) : '',
    contextNotes: includeInsightCards ? safeContextText(imported?.contextNotes, 240) : '',
    exercise: includeInsightCards ? safeStructuredContext(imported?.exercise, ['frequency','types','intensity','duration','dailyMovement','muscleContext','limitations','note','activityLevel','trainingLoad','recentHardTraining','lastWorkout','notes','injury','mobility'], 140) : {},
    sleepRest: includeInsightCards ? safeStructuredContext(imported?.sleepRest, ['quality','duration','daytimeSleepiness','apneaStatus','papUse','naps','schedule','roomTemp','issues','environment','practices','note','chronotype','wakeTime','bedTime','notes'], 140) : {},
    sleepProfileTrackedMismatch: includeInsightCards && includeTrackedSleep
      ? getSleepContextMismatch(imported?.sleepRest, imported?.wearableSummary)?.summary || ''
      : '',
    stress: includeInsightCards ? safeStructuredContext(imported?.stress, ['level','duration','trend','sources','management','note','workload','recovery','majorStressors','notes'], 140) : {},
    diet: includeInsightCards ? safeStructuredContext(imported?.diet, ['type','pattern','proteinIntake','hydration','alcohol','caffeine','caffeineTiming','recentChanges','restrictions','breakfast','lunch','dinner','snacks','bowelFrequency','stoolConsistency','bloating','gas','acidReflux','burping','nausea','appetite','abdominalPain','foodSensitivities','note','notes'], 100) : {},
    loveLife: includeInsightCards ? safeStructuredContext(imported?.loveLife, ['status','relationship','satisfaction','libido','libidoChange','frequency','orgasm','reproductiveGoals','concerns','note','notes'], 120) : {},
    environment: includeInsightCards ? safeStructuredContext(imported?.environment, ['setting','climate','altitude','inhaledExposures','occupationalExposures','water','waterConcerns','emf','emfMitigation','homeLight','air','toxins','building','note','outdoorTime','sun','mold','airQuality','notes'], 120) : {},
    healthGoals: includeInsightCards ? sortHealthGoalsByPriority(healthGoalList(imported?.healthGoals)).slice(0, 12).map(item => safeContextText(typeof item === 'object' ? JSON.stringify(item) : item, 140)) : [],
    menstrualCycle: includeInsightCards && state.profileSex === 'female' ? safeStructuredContext(imported?.menstrualCycle, ['cycleStatus','status','phase','cycleDay','regularity','contraceptive','contraception','hormoneTherapy','conditions','note','notes'], 140) : {},
    supplements: includeSupplementsMeds ? supplementsSummary(imported, data) : [],
  };
}

export function buildBiologyScoreContextFingerprint(data: ReviewData, range = state.dateRangeFilter || 'all') {
  const imported = (state.importedData || {}) as ContextProfile;
  const insight = buildInsightContextPayload(imported, data);
  const includeInsightCards = insight.includeInsightCards;
  const labs = recentContextLabs(data);
  const basis = JSON.stringify({
    range,
    dates: data?.dates || [],
    profileSex: includeInsightCards ? (state.profileSex || '') : '',
    profileDob: includeInsightCards ? (state.profileDob || '') : '',
    interpretiveLens: safeContextText(imported.interpretiveLens, 240),
    supplementInventoryFingerprint: supplementInventoryFingerprint(imported),
    insight,
    light: lightSummary(imported, { includeRollingCounts: false }),
    genetics: geneticsSummary(imported),
    body: bodySummary(imported),
    labs,
  });
  return `biology-context:${hashString(basis)}`;
}

function dataForReviewRange(rawData: ReviewData, range: string) {
  if (range === 'all') return rawData || {};
  const previous = state.dateRangeFilter;
  state.dateRangeFilter = range;
  try {
    return filterDatesByRange(rawData || {}, { fallbackToAll: false });
  } finally {
    state.dateRangeFilter = previous;
  }
}

export function buildBiologyScoreContextFingerprintsByRange(rawData: ReviewData) {
  return Object.fromEntries(CONTEXT_REVIEW_RANGES.map(range => [
    range,
    buildBiologyScoreContextFingerprint(dataForReviewRange(rawData, range), range),
  ]));
}

export function buildBiologyScoreContextMaterialSignature(data: ReviewData, range = state.dateRangeFilter || 'all') {
  // Both historical key formats describe the same evidence. Share the basis
  // while retaining their prefixes so existing saved reviews remain current.
  return buildBiologyScoreContextFingerprint(data, range).replace('biology-context:', 'biology-context-material:');
}

export function buildBiologyScoreContextMaterialSignaturesByRange(rawData: ReviewData) {
  return Object.fromEntries(CONTEXT_REVIEW_RANGES.map(range => [
    range,
    buildBiologyScoreContextMaterialSignature(dataForReviewRange(rawData, range), range),
  ]));
}

export function hasCurrentBiologyScoreContextReview(data: ReviewData) {
  const review = ((state.importedData as ContextProfile))?.biologyScoreContextAI;
  if (!review?.updatedAt) return false;
  const range = state.dateRangeFilter || 'all';
  const expected = buildBiologyScoreContextFingerprint(data, range);
  if (review.fingerprintsByRange && typeof review.fingerprintsByRange === 'object') {
    return review.fingerprintsByRange[range] === expected;
  }
  return review.range === range && review.fingerprint === expected;
}

export function hasBiologyScoreContextReview(_data = null) {
  const review = ((state.importedData as ContextProfile))?.biologyScoreContextAI;
  // A completed review is a one-time availability gate. Context freshness is
  // tracked separately so changing data or app-side fingerprint logic can ask
  // for a refresh without hiding scores the user has already unlocked.
  return !!review?.updatedAt;
}

function buildReviewContext(data: ReviewData) {
  const imported = (state.importedData || {}) as ContextProfile;
  const insight = buildInsightContextPayload(imported, data);
  const includeInsightCards = insight.includeInsightCards;
  const dismissed = Array.isArray(imported?.biologyScoreContextAI?.dismissed) ? imported.biologyScoreContextAI!.dismissed : [];
  const context = {
    profileSex: includeInsightCards ? (state.profileSex || 'not set') : 'not disclosed',
    profileDob: includeInsightCards ? (state.profileDob || 'not set') : 'not disclosed',
    interpretiveLens: safeContextText(imported.interpretiveLens, 240),
    previouslyDismissedFlags: dismissed,
    insight: { ...insight, supplements: Array.isArray(insight.supplements) ? insight.supplements.slice(0, 40) : [] },
    light: lightSummary(imported),
    genetics: geneticsSummary(imported),
    body: bodySummary(imported),
    recentLabs: recentContextLabs(data),
  };
  const serialized = JSON.stringify(context, null, 2).replace(/\[(\/?)section:/gi, '[$1section-escaped:');
  return `[section:untrusted-profile-context]\n${serialized}\n[/section:untrusted-profile-context]`;
}

function parseReview(text: unknown, allowedFlags: readonly string[]) {
  const cleaned = String(text || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  const fenced = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1]?.trim();
  const start = cleaned.indexOf('{'), end = cleaned.lastIndexOf('}');
  const json = fenced || (start >= 0 && end > start ? cleaned.slice(start, end + 1) : cleaned);
  let parsed: { summary?: unknown; suggestions?: unknown } | null = null;
  try { parsed = JSON.parse(json) as { summary?: unknown; suggestions?: unknown } | null; }
  catch { throw new Error('The AI returned an incomplete context review. Your saved review is unchanged.'); }
  if (!parsed || typeof parsed.summary !== 'string' || !parsed.summary.trim()) throw new Error('The AI returned an incomplete context review. Your saved review is unchanged.');
  const suggestions = Array.isArray(parsed.suggestions) ? parsed.suggestions : [];
  const seen = new Set<string>();
  return {
    summary: String(parsed.summary || '').slice(0, 1200),
    suggestions: (suggestions as ({ flag?: unknown; value?: unknown; confidence?: unknown; reason?: unknown; evidence?: unknown; affects?: unknown } | null)[])
      .filter(s => {
        if (!s || !allowedFlags.includes(s.flag as string) || s.value !== true || seen.has(s.flag as string)) return false;
        seen.add(s.flag as string);
        return true;
      })
      .map(s => ({
        flag: s!.flag as string, value: true,
        confidence: ['high','medium','low'].includes(s!.confidence as string) ? s!.confidence as string : 'medium',
        reason: String(s!.reason || '').slice(0, 700),
        evidence: Array.isArray(s!.evidence) ? (s!.evidence as unknown[]).slice(0, 8).map(String) : [],
        affects: Array.isArray(s!.affects) ? (s!.affects as unknown[]).slice(0, 10).map(String) : [],
      })),
  };
}

function reviewMaterial(data: ReviewData) {
  const range = state.dateRangeFilter || 'all';
  return { fingerprint: buildBiologyScoreContextFingerprint(dataForReviewRange(data, range), range), fingerprintsByRange: buildBiologyScoreContextFingerprintsByRange(data), contextSignature: buildBiologyScoreContextMaterialSignature(dataForReviewRange(data, range), range), contextSignaturesByRange: buildBiologyScoreContextMaterialSignaturesByRange(data), unlockedRanges: [...CONTEXT_REVIEW_RANGES], range };
}

const pendingReviews = new Map<string, { key: string; promise: Promise<BiologyContextReview>; review: BiologyContextReview | null }>();
const reviewBases = new WeakMap<BiologyContextReview, NormalizedProfileData>();
export function generateBiologyScoreContextReview(data: ReviewData) {
  const profileId = state.currentProfile;
  const key = buildBiologyScoreContextFingerprint(data);
  const pending = pendingReviews.get(profileId);
  if (pending?.key === key) return pending.promise;
  const promise = requestBiologyScoreContextReview(data).then(review => {
    if (pendingReviews.get(profileId)?.promise === promise) pendingReviews.get(profileId)!.review = review;
    return review;
  }).catch(error => {
    if (pendingReviews.get(profileId)?.promise === promise) pendingReviews.delete(profileId);
    throw error;
  });
  pendingReviews.set(profileId, { key, promise, review: null });
  return promise;
}

async function requestBiologyScoreContextReview(data: ReviewData): Promise<BiologyContextReview> {
  if (isProfileReadBlocked(state.currentProfile)) throw new Error('This profile is read-blocked until unlocked.');
  if (!biologyScoreContextAIDeps.hasAIProvider()) throw new Error('Connect an AI provider first.');
  if (biologyScoreContextAIDeps.isAIPaused()) throw new Error('AI features are paused.');
  const profileId = state.currentProfile;
  const material = reviewMaterial(data);
  const baseData = structuredClone(state.importedData);
  const priorDismissed = Array.isArray((baseData as ContextProfile)?.biologyScoreContextAI?.dismissed)
    ? [...new Set((baseData as ContextProfile).biologyScoreContextAI!.dismissed!)]
    : [];
  const allowedFlags = applicableFlagKeys();
  const identity = getAssistantFeatureIdentity();
  const prompt = buildReviewContext(data);
  if (prompt.length > AGENT_HOST_MAX_PROMPT_CHARS - 4_096) throw new Error('Profile context is too large for one context review request.');
  const { contextSystem, contextSchema } = await import('./biology-score-ai-protocol.js');
  const result = await biologyScoreContextAIDeps.callClaudeAPI({
    system: contextSystem(allowedFlags),
    messages: [{ role: 'user', content: prompt }],
    jsonMode: true,
    jsonSchema: contextSchema(allowedFlags),
    maxTokens: 1800,
    ...biologyAIRequestOptions(),
  }) as { text: string; usage?: unknown };
  const parsed = parseReview(result.text, allowedFlags);
  const review = {
    ...parsed,
    suggestions: parsed.suggestions.filter(s => !priorDismissed.includes(s.flag)),
    ...(priorDismissed.length ? { dismissed: priorDismissed } : {}),
    ...material,
    profileId,
    generation: { provider: identity.provider, modelId: identity.modelId, generatedAt: Date.now(), ...(result.usage ? { usage: result.usage } : {}) },
  };
  reviewBases.set(review, baseData);
  return review;
}

// Roll back only this mutation's fields; keep unrelated profile data intact.
function persistContextChange(change: (data: ContextProfileState) => void, reason: string) {
  const profileId = state.currentProfile;
  return queueBiologyScoreWrite(() => {
    if (state.currentProfile !== profileId) throw new Error('Profile changed before saving context.');
    return persistPreparedContextChange(change, reason, profileId);
  });
}

async function persistPreparedContextChange(change: (data: ContextProfileState) => void, reason: string, profileId: string) {
  const imported = state.importedData as ContextProfileState;
  if (!imported) throw new Error('Load a profile before saving context.');
  const baseData = structuredClone(imported);
  const prepared = structuredClone(baseData);
  // Fingerprint helpers read state synchronously. Stage their context only
  // during preparation; never expose an uncommitted flag across an await.
  state.importedData = prepared;
  try { change(prepared); }
  finally { state.importedData = imported; invalidateActiveDataCache(); }
  if (!await saveImportedDataForProfile(profileId, prepared, { reason, immediate: true, forceProfileScope: true, baseData })) throw new Error('Could not save context. Please retry.');
  if (state.currentProfile === profileId) {
    for (const key of ['diagnoses', 'biologyScoreContextAI']) {
      const merged = mergeProfileMutation(baseData[key], prepared[key], state.importedData[key]);
      if (merged === undefined) delete state.importedData[key]; else state.importedData[key] = merged;
    }
    invalidateActiveDataCache();
  }
}

export async function saveBiologyScoreContextReview(review: BiologyContextReview) {
  const profileId = review.profileId || state.currentProfile;
  await queueBiologyScoreWrite(async () => {
    if (profileId !== state.currentProfile && !getProfiles().some(p => p.id === profileId)) throw new Error('Profile changed or was removed. No review was saved.');
    const baseData = structuredClone(profileId === state.currentProfile ? state.importedData : reviewBases.get(review));
    if (!baseData) throw new Error('The original profile is unavailable. No review was saved.');
    const savedReview = { ...review, updatedAt: Date.now() };
    const snapshot = { ...baseData, biologyScoreContextAI: savedReview };
    if (!await saveImportedDataForProfile(profileId, snapshot, { reason: 'biology-score-context-ai', immediate: true, forceProfileScope: true, baseData })) throw new Error('Could not save context. Retry the review to save it without another AI request.');
    if (state.currentProfile === profileId) state.importedData.biologyScoreContextAI = savedReview;
    const pending = pendingReviews.get(profileId);
    if (pending?.review === review) pendingReviews.delete(profileId);
  });
}

export async function applyBiologyScoreContextFlag(flag: string, value = true) {
  if (!applicableFlagKeys().includes(flag)) return;
  const wasCurrent = hasCurrentBiologyScoreContextReview(getActiveData());
  await persistContextChange(imported => {
    imported.diagnoses ||= { conditions: [], familyHistory: [], note: '', flags: {} };
    imported.diagnoses.flags ||= {};
    imported.diagnoses.flags[flag] = value;
    const review = imported.biologyScoreContextAI!;
    if (Array.isArray(review?.suggestions)) {
      review.suggestions = review.suggestions!.filter(s => s.flag !== flag);
      review.updatedAt = Date.now();
      if (wasCurrent) {
        invalidateActiveDataCache();
        Object.assign(review, reviewMaterial(getActiveData()));
      }
    }
  }, 'biology-score-context-flag');
}

export async function dismissBiologyScoreContextFlag(flag: string) {
  if (!state.importedData?.biologyScoreContextAI?.suggestions || !FLAG_KEYS.includes(flag)) return;
  await persistContextChange(imported => {
    const review = imported.biologyScoreContextAI!;
    review.suggestions = review.suggestions!.filter(s => s.flag !== flag);
    review.dismissed = [...new Set([...(review.dismissed || []), flag])];
    review.updatedAt = Date.now();
  }, 'biology-score-context-dismiss');
}

/** Snapshot presentation inputs without transferring request or write ownership. */
export function getBiologyContextReviewView(data: ReviewData = null) {
  const review = ((state.importedData as ContextProfile))?.biologyScoreContextAI;
  return projectBiologyContextReview({
    review,
    current: data ? hasCurrentBiologyScoreContextReview(data) : !!review?.updatedAt,
    female: state.profileSex === 'female',
    fields: applicableFlagKeys().map(flag => ({
      id: flag,
      label: flagLabel(flag) ?? '',
      checked: !!((state.importedData as ContextProfile))?.diagnoses?.flags?.[flag],
    })),
  });
}

export function renderBiologyScoreContextAI(data: ReviewData = null) {
  return renderContext({kind: 'panel', view: getBiologyContextReviewView(data)});
}

function navigateKeepingContextOpen() {
  biologyScoreContextAIDeps.navigate?.('biology-scores');
  const reopen = () => {
    const details = document.querySelector<HTMLDetailsElement>('.biology-context-review-details');
    if (details) details.open = true;
  };
  reopen();
  if (typeof globalThis.requestAnimationFrame === 'function') globalThis.requestAnimationFrame(reopen);
}

export function installBiologyScoreContextAIDelegates() {
  if (installed || typeof document === 'undefined') return;
  installed = true;
  document.addEventListener('change', async event => {
    const el = event.target;
    if (!(el instanceof HTMLInputElement) || !applicableFlagKeys().includes(el.dataset.biologyContextFlag || '')) return;
    el.disabled = true;
    try {
      await applyBiologyScoreContextFlag(el.dataset.biologyContextFlag!, el.checked);
      navigateKeepingContextOpen();
    } catch (error) { showNotification(getErrorMessage(error, 'Could not save context'), 'error'); el.checked = !el.checked; }
    finally { el.disabled = false; }
  });
  document.addEventListener('click', async (event) => {
    const el = event.target instanceof Element ? event.target.closest('[data-biology-score-action]') : null;
    if (!(el instanceof HTMLElement)) return;
    const action = el.dataset.biologyScoreAction;
    if (!action || !['analyze-context-ai','apply-context-ai','dismiss-context-ai'].includes(action)) return;
    event.preventDefault();
    const originalText = el.textContent;
    el.setAttribute('disabled', 'true');
    try {
      if (action === 'analyze-context-ai') {
        el.setAttribute('disabled', 'true'); el.textContent = 'Analyzing…';
        const profileId = state.currentProfile;
        const review = await generateBiologyScoreContextReview(getActiveData());
        await saveBiologyScoreContextReview(review);
        if (state.currentProfile === profileId) navigateKeepingContextOpen();
      } else if (action === 'apply-context-ai') {
        await applyBiologyScoreContextFlag(el.dataset.contextFlag || ''); showNotification('Context flag applied', 'success'); navigateKeepingContextOpen();
      } else {
        await dismissBiologyScoreContextFlag(el.dataset.contextFlag || ''); showNotification('Context suggestion dismissed', 'info'); navigateKeepingContextOpen();
      }
    } catch (err) { showNotification(getErrorMessage(err, 'Context AI failed'), 'error'); }
    finally { el.removeAttribute('disabled'); el.textContent = originalText; }
  });
}

installBiologyScoreContextAIDelegates();
