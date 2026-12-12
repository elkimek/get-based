// focus-card.js - Current Focus dashboard and Insight lens card

import { state } from './state.js';
import { trackUsage } from './schema.js';
import { hasCardContent, getStatus } from './utils.js';
import { getActiveData, getFocusCardFingerprint } from './data.js';
import { getAllFlaggedMarkers } from './marker-analysis.js';
import { profileStorageKey } from './profile.js';
import { encryptedGetItem, encryptedRemoveItem, encryptedSetItem, getEncryptionEnabled } from './crypto.js';
import { getAIProvider, getActiveModelId } from './api.js';
import { callAssistantFeatureAI, getAssistantFeatureIdentity, hasAssistantFeatureProvider } from './ai-feature-routing.js';
import { getAssistantExecutionRoute } from './ai-execution-routing.js';
import { getAgentHostEndpoint } from './agent-chat-settings.js';
import {
  cloudAIConsentDetails,
  hasAcknowledgedAITransparency,
  hasAIRouteConfirmation,
  hasCloudAIConsent,
} from './cloud-ai-consent.js';
import { isAppExtensionAICredentialOwned } from './app-extension-runtime.js';
import { injectLensChunks } from './lab-context-output.js';
import { isInsightContextCardsEnabled, isLabMarkersContextEnabled, isSupplementsMedsContextEnabled } from './lab-context-settings.js';
import { createLabContextDisclosure } from './lab-context-disclosure.js';
import { buildLabCollectionContextSection, buildLabSampleResultsSection } from './lab-context-collection.js';
import { canQueryLens, queryLens } from './lens.js';
import {projectFocusCardMarkdown, renderFocusCardView} from './focus-card-presentation.js';
import type {FocusCardView} from './focus-card-presentation.js';
import {replaceFocusCardBody, createFocusCardStream} from './focus-card-host.js';
import { computeAllImpacts } from './supplement-impact.js';
import { getCurrentSupplements, getSupplementPeriods, getSupplementsOverlappingRange } from './supplement-medication-domain.js';

type FocusData = ReturnType<typeof getActiveData>;
interface FocusActionTarget { closest?: (selector: string) => HTMLElement | null }
interface FocusActionRoot { contains?: (element: HTMLElement) => unknown }
interface FocusCacheReader { fingerprint?: unknown; text?: unknown }
interface FocusResponseReader { text?: unknown; usage?: unknown }
export interface FocusCardOptions { refreshStale?: unknown; userInitiated?: unknown }

const focusCardActionDelegateRoots = new WeakSet();
const FOCUS_CARD_ACTION_ATTR = 'data-focus-card-action';
let focusCardRequestSeq = 0;
let focusCardAbortController: AbortController | null = null;

function closestFocusCardAction(target: FocusActionTarget | null) {
  return (
    target && typeof target.closest === 'function'
      ? target.closest(`[${FOCUS_CARD_ACTION_ATTR}]`)
      : null
  );
}

function handleFocusCardActionClick(event: Event) {
  const actionEl = closestFocusCardAction(event.target as FocusActionTarget | null);
  if (!actionEl || !(event.currentTarget as FocusActionRoot | null)?.contains?.(actionEl)) return;
  if (actionEl.getAttribute(FOCUS_CARD_ACTION_ATTR) !== 'refresh') return;
  refreshFocusCard();
  event.preventDefault();
  event.stopPropagation();
}

export function installFocusCardActionDelegates(root: Pick<EventTarget, 'addEventListener'> | null = typeof document !== 'undefined' ? document : null) {
  if (!root || focusCardActionDelegateRoots.has(root)) return;
  focusCardActionDelegateRoots.add(root);
  root.addEventListener('click', handleFocusCardActionClick);
}

if (typeof document !== 'undefined') installFocusCardActionDelegates();

function getFocusFlaggedMarkers(data: FocusData) {
  if (!isLabMarkersContextEnabled()) return [];
  return getAllFlaggedMarkers(createLabContextDisclosure().project(data));
}

export function projectFocusCard(): FocusCardView {
  if (!isLabMarkersContextEnabled()) return { body: { kind: 'message', text: 'No insight available' } };
  if (getEncryptionEnabled()) return { body: { kind: 'shimmer' } };
  const cacheKey = profileStorageKey(state.currentProfile, 'focusCard');
  const cached: FocusCacheReader | null = (() => { try { return JSON.parse(localStorage.getItem(cacheKey) || 'null'); } catch(e) { return null; } })();
  const fp = getFocusCardFingerprint();
  const text = (cached && cached.fingerprint === fp) ? cached.text : null;
  return {body: text ? projectFocusCardMarkdown(text) : {kind: 'shimmer'}};
}

export function renderFocusCard() {
  return renderFocusCardView(projectFocusCard());
}

export function buildFocusContext() {
  const disclosure = createLabContextDisclosure(), data = disclosure.project(getActiveData());
  if (!data.dates.length && !Object.values(data.categories).some(c => c.singleDate)) {
    return null;
  }
  if (!isLabMarkersContextEnabled()) return null;
  const sexLabel = state.profileSex === 'female' ? 'female' : state.profileSex === 'male' ? 'male' : 'not specified';
  const age = state.profileDob ? Math.floor((Date.now() - new Date(state.profileDob).getTime()) / (365.25 * 24 * 60 * 60 * 1000)) : null;
  const today = new Date().toISOString().slice(0, 10);
  const lastDate = data.dates[data.dates.length - 1];
  const includeInsightCards = isInsightContextCardsEnabled();
  const includeSupplementsMeds = isSupplementsMedsContextEnabled();
  let ctx = includeInsightCards ? `Profile: ${sexLabel}${age !== null ? ', age ' + age : ''}, today ${today}, last labs ${lastDate}\n`
    : `Today ${today}, last labs ${lastDate}\n`;
  const samples = disclosure.entries(state.importedData.entries || []);
  ctx += buildLabCollectionContextSection(samples);
  if (samples.length > 1) ctx += buildLabSampleResultsSection(samples, data, state.unitSystem);

  const healthGoals = state.importedData.healthGoals || [];
  if (includeInsightCards && healthGoals.length > 0) {
    const byPriority: { major: string[]; mild: string[]; minor: string[] } = { major: [], mild: [], minor: [] };
    for (const g of healthGoals) (((byPriority as Record<string, unknown>)[g.severity as string] || byPriority.minor) as { push: (text: string) => unknown }).push(g.text);
    const parts: string[] = [];
    for (const [sev, items] of Object.entries(byPriority)) {
      if (items.length > 0) parts.push(`${sev}: ${items.join('; ')}`);
    }
    ctx += `Goals: ${parts.join(' | ')}\n`;
  }

  const interpretiveLens = state.importedData.interpretiveLens || '';
  if (includeInsightCards && interpretiveLens.trim()) {
    ctx += `Lens: ${interpretiveLens.trim()}\n`;
  }

  const diag = state.importedData.diagnoses as { conditions?: import('../types/profile-context-data.js').Diagnoses['conditions']; note?: unknown } | null;
  if (includeInsightCards && hasCardContent(diag)) {
    const conditions = (diag.conditions || []).map(c => `${c.name} (${c.severity})`);
    if (conditions.length > 0) ctx += `Conditions: ${conditions.join(', ')}\n`;
    if (diag.note) ctx += `Medical notes: ${diag.note}\n`;
  }

  const contextNotes = state.importedData.contextNotes || '';
  if (includeInsightCards && contextNotes.trim()) {
    ctx += `Notes for AI: ${contextNotes.trim()}\n`;
  }

  const flags = getFocusFlaggedMarkers(data);
  if (flags.length > 0) {
    ctx += `Flagged (${flags.length} total${flags.length > 15 ? ', showing top 15' : ''}):\n`;
    for (const f of flags.slice(0, 15)) {
      ctx += `- ${f.name}: ${f.value} ${f.unit} (${f.status}, ref ${f.effectiveMin}\u2013${f.effectiveMax})\n`;
    }
  }

  const allSupps = state.importedData.supplements || [];
  const supps = (data.dates?.length
    ? getSupplementsOverlappingRange(allSupps, data.dates[0], data.dates[data.dates.length - 1])
    : getCurrentSupplements(allSupps)).slice(0, 8);
  if (includeSupplementsMeds && supps.length > 0) {
    ctx += `Supplements:\n`;
    for (const s of supps) {
      const pds = [...getSupplementPeriods(s)].sort((a, b) => (a.start || '').localeCompare(b.start || ''));
      const dateRange = pds.length === 1
        ? `${pds[0]!.start} \u2192 ${pds[0]!.end || 'ongoing'}`
        : pds.map(p => `${p.start}\u2192${p.end || 'now'}`).join(', ');
      let timing = '';
      const firstStart = pds[0]!.start;
      if (lastDate && firstStart > lastDate) timing = ' (started AFTER last labs \u2014 cannot have affected these results)';
      else if (lastDate && data.dates.length >= 2 && firstStart > data.dates[data.dates.length - 2]!) timing = ' (started between last two labs)';
      let impactNote = '';
      if (!timing && data.dates.length >= 2) {
        const impacts = computeAllImpacts(s, data);
        if (impacts && impacts.length > 0) {
          const top = impacts.slice(0, 2).filter(im => typeof im.pctChange === 'number' && im.confidence !== 'low');
          if (top.length > 0) {
            impactNote = ' \u2014 impacts: ' + top.map(im => {
              const pctChange = typeof im.pctChange === 'number' ? im.pctChange : 0;
              return `${im.markerName} ${pctChange > 0 ? '+' : ''}${pctChange.toFixed(1)}%`;
            }).join(', ');
          }
        }
      }
      ctx += `- ${s.name}${s.dosage ? ' (' + s.dosage + ')' : ''} [${s.type}]: ${dateRange}${timing}${impactNote}\n`;
    }
  }

  const changes: string[] = [];
  for (const cat of Object.values(data.categories)) {
    for (const [, m] of Object.entries(cat.markers)) {
      const nonNull = m.values.filter(v => v !== null);
      if (nonNull.length < 2) continue;
      const prev = nonNull[nonNull.length - 2]!;
      const last = nonNull[nonNull.length - 1]!;
      if (prev === 0) continue;
      const pct = Math.abs((last - prev) / prev * 100);
      if (pct > 20) {
        const dir = last > prev ? 'up' : 'down';
        const ref = m.refMin != null && m.refMax != null ? `, ref ${m.refMin}\u2013${m.refMax}` : '';
        const status = getStatus(last, m.refMin, m.refMax);
        changes.push(`${m.name}: ${prev} \u2192 ${last} ${m.unit || ''} (${dir} ${pct.toFixed(0)}%${ref}, ${status})`);
      }
    }
  }
  if (changes.length > 0) {
    ctx += `Notable changes:\n${changes.slice(0, 5).map(c => '- ' + c).join('\n')}\n`;
  }

  return ctx;
}

function canRunAutomaticFocusLensQuery() {
  const route = getAssistantExecutionRoute();
  if (route.adapter === 'codex') {
    const options = { endpoint: getAgentHostEndpoint(), modelId: route.model || '', agentId: route.provider, targetId: route.target };
    const details = cloudAIConsentDetails('codex-agent', options);
    if (details.boundary === 'same-device') return true;
    if (!hasAcknowledgedAITransparency()) return false;
    return (details.boundary === 'private-network' && hasAIRouteConfirmation('codex-agent', options))
      || (details.boundary === 'remote' && hasCloudAIConsent('codex-agent', options));
  }
  const provider = getAIProvider();
  if (isAppExtensionAICredentialOwned(provider)) return false;
  const options = { modelId: getActiveModelId(provider) };
  const details = cloudAIConsentDetails(provider, options);
  if (details.boundary === 'same-device') return true;
  if (!hasAcknowledgedAITransparency()) return false;
  return (details.boundary === 'private-network' && hasAIRouteConfirmation(provider, options))
    || (details.boundary === 'remote' && hasCloudAIConsent(provider, options));
}

export async function loadFocusCard(opts: FocusCardOptions = {}) {
  const el = document.getElementById('focus-card-body');
  if (!el) return;
  const seq = ++focusCardRequestSeq;
  focusCardAbortController?.abort();
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  focusCardAbortController = controller;
  try {
    if (!isLabMarkersContextEnabled()) {
      replaceFocusCardBody(el, {kind: 'message', text: 'No insight available'});
      return;
    }
    const refreshStale = opts.refreshStale !== false;
    const profileId = state.currentProfile;
    const profileData = state.importedData;
    const cacheKey = profileStorageKey(profileId, 'focusCard');
    const fp = getFocusCardFingerprint();
    const current = () => seq === focusCardRequestSeq
      && !controller?.signal.aborted
      && isLabMarkersContextEnabled()
      && state.currentProfile === profileId && state.importedData === profileData
      && document.getElementById('focus-card-body') === el && getFocusCardFingerprint() === fp;
    let cached: FocusCacheReader | null = null;
    try {
      cached = JSON.parse(await encryptedGetItem(cacheKey) || 'null') as FocusCacheReader | null;
    } catch { /* Regenerate unavailable cache entries. */ }
    if (!current()) return;
    if (cached?.text && (!cached.fingerprint || cached.fingerprint === fp)) {
      replaceFocusCardBody(el, projectFocusCardMarkdown(cached.text));
      // Hand-authored prefill (demo profiles only) ships without a
      // fingerprint; never auto-refresh. The manual refresh button still
      // works because refreshFocusCard clears the cache entirely.
      if (!cached.fingerprint) return;
      return;
    }
    if (cached?.text && !refreshStale) {
      replaceFocusCardBody(el, {kind: 'message', text: 'Your data changed since this insight was generated. Refresh to update it.'});
      return;
    }
    if (!hasAssistantFeatureProvider()) {
      replaceFocusCardBody(el, {kind: 'message', text: 'Enable AI to generate insights'});
      return;
    }
    replaceFocusCardBody(el, {kind: 'message', text: '\uD83D\uDD0D Looking into your results\u2026'});
    try {
      let ctx = buildFocusContext();
      if (!ctx) {
        replaceFocusCardBody(el, {kind: 'message', text: 'No insight available'});
        return;
      }
      if (canQueryLens()) {
        if (opts.userInitiated || canRunAutomaticFocusLensQuery()) {
          const data = getActiveData();
          const includeInsightCards = isInsightContextCardsEnabled();
          const goals = includeInsightCards ? (state.importedData.healthGoals || []).map(g => g.text).slice(0, 3).join('; ') : '';
          const flags = getFocusFlaggedMarkers(data).slice(0, 5).map(f => f.name).join(', ');
          const hint = [goals && 'Goals: ' + goals, flags && 'Flagged: ' + flags].filter(Boolean).join(' | ') || 'prioritize and summarize lab findings';
          const lensResult = await queryLens(hint, { signal: controller?.signal });
          if (lensResult) ctx = injectLensChunks(ctx, lensResult);
        }
      }
      const focusSystem = `You summarize blood work for a personal health dashboard card. Write 3-5 clear, natural sentences, no more. Rules:
- Start with the single most notable finding (outside lab reference or meaningfully outside getbased optimal targets) and why it matters for this person's goals or context
- Then mention 1-2 secondary findings worth keeping an eye on
- End with one practical next step to explore (such as a follow-up check, lifestyle habit, or question for their doctor)
- Connect findings to each other when relevant (e.g. liver markers + hormones)
- Distinguish values outside lab reference ranges from values outside getbased optimal bands; never invent concerns for markers squarely within optimal range
- Frame as educational context \u2014 never diagnose conditions, recommend specific supplements/products, or advise changing prescription medications
- Do not add boilerplate disclaimers like "I am not a doctor"
- Only reference data provided below \u2014 never infer or assume
- Never attribute changes to supplements started after the last lab date
- CRITICAL: Output ONLY the insight text. No thinking, no reasoning, no "Let me analyze", no numbered analysis steps, no preamble. Start directly with your finding.`;

      if (!current()) return;
      const stream = createFocusCardStream(el);
      let target = '', displayed = 0, timer: ReturnType<typeof setTimeout> | null = null;
      function tick() {
        if (!current()) { timer = null; return; }
        if (displayed >= target.length) { timer = null; return; }
        const batch = Math.max(1, Math.ceil((target.length - displayed) * 0.3));
        displayed = Math.min(displayed + batch, target.length);
        stream.setText(target.slice(0, displayed));
        timer = setTimeout(tick, 16);
      }

      const { text: fullText, usage } = await callAssistantFeatureAI({
        system: focusSystem,
        messages: [{ role: 'user', content: ctx }],
        maxTokens: 500,
        consentKind: opts.userInitiated ? 'text' : 'automatic-insight',
        requestCurrent: current,
        signal: controller?.signal,
        // A thinking model spends this 500-token cap on reasoning and finishes
        // with `length` before writing any content, leaving the card empty.
        reasoningEffort: 'none',
        onStream(text) {
          if (!current()) return;
          if (text.length < target.length) displayed = 0;
          target = text;
          stream.attach();
          if (!timer) tick();
        }
      }) as FocusResponseReader;
      if (timer) { clearTimeout(timer); timer = null; }
      if (!current()) return;

      if (usage && !getAssistantFeatureIdentity().subscription) {
        (trackUsage as (provider: Parameters<typeof trackUsage>[0], modelId: Parameters<typeof trackUsage>[1], inputTokens: unknown, outputTokens: unknown) => ReturnType<typeof trackUsage>)(getAIProvider(), getActiveModelId(), (usage as { inputTokens?: unknown }).inputTokens || 0, (usage as { outputTokens?: unknown }).outputTokens || 0);
      }
      let trimmed = ((fullText || '') as string)
        .replace(/<think>[\s\S]*?<\/think>/g, '')
        .trim();
      const lines = trimmed.split('\n');
      const thinkingPattern = /^(Let me |I need to |I should |I'll |Key findings|The user |Looking at the|Now |First,|So |OK |Alright|\d+\.\s+\w+:)/i;
      let startIdx = 0;
      while (startIdx < lines.length && (thinkingPattern.test(lines[startIdx]!.trim()) || lines[startIdx]!.trim() === '')) startIdx++;
      if (startIdx > 0 && startIdx < lines.length) trimmed = lines.slice(startIdx).join('\n').trim();
      if (trimmed.length > 1500) { const cut = trimmed.slice(0, 1500).lastIndexOf('.'); if (cut > 100) trimmed = trimmed.slice(0, cut + 1); }
      if (trimmed) {
        await encryptedSetItem(cacheKey, JSON.stringify({ fingerprint: fp, text: trimmed }));
        if (!current()) return;
        replaceFocusCardBody(el, projectFocusCardMarkdown(trimmed));
      } else {
        replaceFocusCardBody(el, {kind: 'message', text: 'No insight available'});
      }
    } catch(e) {
      if (!current()) return;
      if (e instanceof Error && (
        e.name === 'AITransparencyDeclinedError'
        || e.name === 'CloudAIConsentDeclinedError'
        || e.name === 'AIRouteConfirmationDeclinedError'
      )) {
        replaceFocusCardBody(el, {
          kind: 'message',
          text: opts.userInitiated
            ? 'AI insight paused until processing is approved.'
            : 'Click Refresh to approve AI insights for this destination.',
        });
        return;
      }
      // Show why. The transport raises actionable messages here (e.g. a local
      // model spending its output budget on reasoning); collapsing them all to
      // "Could not load insight" sends people debugging the network instead.
      console.error('Focus card insight failed:', e);
      const reason = e instanceof Error && e.message ? e.message : '';
      replaceFocusCardBody(el, {kind: 'message', text: 'Could not load insight' + (reason ? ' — ' + String(reason) : '')});
    }
  } finally {
    if (focusCardAbortController === controller) focusCardAbortController = null;
  }
}

export async function refreshFocusCard() {
  const cacheKey = profileStorageKey(state.currentProfile, 'focusCard');
  await encryptedRemoveItem(cacheKey);
  if (cacheKey === profileStorageKey(state.currentProfile, 'focusCard')) await loadFocusCard({ userInitiated: true });
}
