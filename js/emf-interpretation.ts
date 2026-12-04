// emf-interpretation.js - EMF AI interpretation modal, streaming, and chat handoff.

import { state } from './state.js';
import { SBM_2015_THRESHOLDS, getEMFSeverity, calculateCost, formatCost, trackUsage } from './schema.js';
import {renderEMFInterpretationModal, renderEMFInterpretationStatus, renderEMFInterpretationError} from './emf-interpretation-presentation.js';
import { commitEMFInterpretation, onEMFRecordChanged } from './emf-native-records.js';
import { getAssistantFeatureIdentity } from './ai-feature-routing.js';
import { configureEMFInterpretationRuntimeDeps, getEMFInterpretationRuntimeDeps, registerEMFInterpretationCloseHandler } from './emf-interpretation-runtime.js';
import { renderMarkdown } from './markdown.js';
import {
  detectMitigationsInText,
  isProductRecsEnabled,
  loadEMFCatalog,
  renderEMFMitigationRecs,
} from './health-data-loader.js';
import { openModalOverlay, removeModalOverlay, trapModalFocus } from './modal-lifecycle.js';

import type { InterpretationOperations, InterpretationDependencies, InterpretationOverlay, AssessmentOperations, RuntimeInvocationOperations, ReplaceOperations, ResponseOperations, TokenOperations, GeneratedInterpretation, SeverityReader, CostReader, UsageReader, MitigationRendererReader, ErrorOperations } from '../types/emf-interpretation.js';

export { configureEMFInterpretationRuntimeDeps };

let _aiAbortController: AbortController | null = null;
let _aiRequest = 0;
let _interpretationSession = 0;

onEMFRecordChanged(() => {
  const overlay = document.getElementById('emf-interp-overlay') as InterpretationOverlay | null;
  if (overlay?._ownsData?.() && !overlay._isCurrent?.()) closeEMFInterpretation();
});

function closeParentEMFModalRuntime() {
  (getEMFInterpretationRuntimeDeps() as RuntimeInvocationOperations).closeModal?.();
}

function openEMFInterpretationChatRuntime(message: string) {
  (getEMFInterpretationRuntimeDeps() as RuntimeInvocationOperations).openChatPanel?.(message);
}

function getAssessments(deps: InterpretationDependencies) {
  return (deps as {getAssessments?: (() => unknown) | null})?.getAssessments?.() || state.importedData.emfAssessment?.assessments || [];
}

function serializeAssessment(a: AssessmentOperations) {
  const fmtDate = new Date((a.date as string) + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  let text = `Assessment: ${fmtDate}${a.label ? ' (' + a.label + ')' : ''}${a.consultant ? ' by ' + a.consultant : ''}\n`;
  for (const room of Array.isArray(a.rooms) ? a.rooms : []) {
    const sleeping = room.sleeping !== false;
    text += `  ${room.name}${room.location ? ' (' + room.location + ')' : ''} [${sleeping ? 'sleeping area' : 'daytime area'}]:\n`;
    for (const [type, m] of Object.entries(room.measurements || {})) {
      const def = SBM_2015_THRESHOLDS[type];
      if (!def || !m || m.value == null) continue;
      const canonicalUnit = m.unit == null || m.unit === def.unit;
      const sev = canonicalUnit ? (getEMFSeverity as SeverityReader)(type, m.value, sleeping) : null;
      const displayUnit = typeof m.unit === 'string' && m.unit.trim() ? m.unit : def.unit;
      text += `    ${def.name}: ${m.value} ${displayUnit}${sev ? ' \u2014 ' + sev.label : ''}${m.meter ? ' (meter: ' + m.meter + ')' : ''}\n`;
    }
    if (room.sources?.length) text += `    Sources: ${room.sources.join(', ')}\n`;
    if (room.mitigations?.length) text += `    Mitigations: ${room.mitigations.join(', ')}\n`;
    if (room.note) text += `    Room notes: ${room.note}\n`;
  }
  if (a.note) text += `Notes: ${a.note}\n`;
  return text;
}

/** Strip OpenRouter-style <think>...</think> blocks */
function stripThinking(text: unknown) {
  return (text as ReplaceOperations).replace(/<think>[\s\S]*?<\/think>/g, '').replace(/<think>[\s\S]*$/, '').trim();
}

const EMF_SYSTEM = `You are a Baubiologie (Building Biology) educator interpreting EMF assessment data rated against SBM-2015 precautionary guidelines. Explain what the elevated readings mean in practical building-biology terms (prioritizing sleeping areas), and suggest actionable environmental mitigations in priority order. Keep the response concise, grounded, and practical without diagnosing medical conditions, claiming proven medical harm, or adding boilerplate disclaimers. Use markdown formatting with headers and bullet points.`;

function _handleEMFInterpretationMouseDown(event: MouseEvent) {
  const overlay = (event.currentTarget instanceof HTMLElement ? event.currentTarget : null) as InterpretationOverlay | null;
  if (!overlay || !overlay._canClose?.()) return;
  overlay._mouseDownInside = event.target !== overlay;
}

function _handleEMFInterpretationClick(event: MouseEvent) {
  const overlay = (event.currentTarget instanceof HTMLElement ? event.currentTarget : null) as InterpretationOverlay | null;
  if (!overlay || !overlay._canClose?.()) return;

  const target = event.target;
  if (!(target instanceof Element)) {
    overlay._mouseDownInside = false;
    return;
  }

  const actionEl = target.closest('[data-emf-interp-action]');
  if (actionEl instanceof HTMLElement && overlay.contains(actionEl)) {
    const action = actionEl.dataset.emfInterpAction || '';
    if (action === 'close') {
      event.preventDefault();
      overlay._mouseDownInside = false;
      closeEMFInterpretation();
      return;
    }
    // A retired data owner remains dismissible, but cannot generate or hand off.
    if (!overlay._isCurrent?.()) return;
    if (action === 'discuss') {
      event.preventDefault();
      overlay._mouseDownInside = false;
      discussEMFInterpretation();
      return;
    }
    if (action === 'generate') {
      event.preventDefault();
      overlay._mouseDownInside = false;
      if (!overlay._onGenerate) return;
      const btn = actionEl instanceof HTMLButtonElement ? actionEl : null;
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Interpreting\u2026';
      }
      (overlay._onGenerate as () => unknown)();
      return;
    }
  }

  if (target === overlay && !overlay._mouseDownInside) closeEMFInterpretation();
  overlay._mouseDownInside = false;
}

function installEMFInterpretationDelegates(overlay: InterpretationOverlay) {
  if (overlay._delegatesInstalled) return;
  overlay._delegatesInstalled = true;
  overlay.addEventListener('mousedown', _handleEMFInterpretationMouseDown);
  overlay.addEventListener('click', _handleEMFInterpretationClick);
}

function assessmentInputs(value: unknown) {
  return JSON.stringify(value, (key, item) => ['interpretation', 'comparisonInterpretation'].includes(key) ? undefined : item);
}

function populateMitigationRecs(mitigationTags: unknown[]) {
  if (!mitigationTags.length || !isProductRecsEnabled()) return;
  const recSlot = document.getElementById('emf-interp-recs');
  if (!recSlot) return;
  loadEMFCatalog().then(cat => {
    if (cat && document.getElementById('emf-interp-recs') === recSlot) {
      recSlot.innerHTML = (renderEMFMitigationRecs as MitigationRendererReader)(cat, mitigationTags, { heading: 'Products to consider' });
    }
  });
}

function openInterpretationModal(title: unknown, existingInterp: InterpretationOperations | null | undefined, onGenerate: () => unknown, mitigationTags: unknown[] = [], sourceCurrent = () => true) {
  const session = ++_interpretationSession;
  const profile = state.currentProfile;
  const importedData = state.importedData;
  // Create overlay that sits on top of the EMF editor (z-index above modal-overlay)
  let overlay = document.getElementById('emf-interp-overlay') as InterpretationOverlay | null;
  if (!overlay) {
    overlay = document.createElement('div') as InterpretationOverlay;
    overlay.id = 'emf-interp-overlay';
    overlay.className = 'emf-interp-overlay';
  }

  const hasExisting = existingInterp && existingInterp.text;

  let html = renderEMFInterpretationModal(title, hasExisting, () => ({kind: 'markdown', sanitizedHTML: renderMarkdown(existingInterp!.text)}), () => buildMetaLine(existingInterp));

  overlay.innerHTML = html;
  const wasConnected = overlay.isConnected;
  if (!wasConnected) document.body.appendChild(overlay);
  openModalOverlay(overlay);
  if (!wasConnected) try { trapModalFocus(overlay, { closeOnEscape: false }); } catch (_) {}

  const ownedOverlay = overlay;
  const body = overlay.querySelector('#emf-interp-body');
  const canClose = () => session === _interpretationSession && ownedOverlay.isConnected
    && document.getElementById('emf-interp-overlay') === ownedOverlay;
  const ownsData = () => canClose() && state.currentProfile === profile && state.importedData === importedData
    && !!body && document.getElementById('emf-interp-body') === body && ownedOverlay.contains(body);
  const isCurrent = () => ownsData() && sourceCurrent();
  overlay._ownsData = ownsData;
  overlay._canClose = canClose;
  overlay._isCurrent = isCurrent;

  // Store context for discuss button
  overlay._interpretText = hasExisting ? existingInterp.text : '';
  overlay._onGenerate = () => { if (isCurrent()) onGenerate(); };
  overlay._mouseDownInside = false;
  installEMFInterpretationDelegates(overlay);

  // Populate mitigation product recs alongside the AI interpretation
  if (mitigationTags && mitigationTags.length) populateMitigationRecs(mitigationTags);
}

function buildMetaLine(interp: InterpretationOperations | null | undefined) {
  if (!interp) return '';
  const parts: unknown[] = [];
  const separator = ' \u00b7 ';
  if (interp.model) parts.push(interp.model);
  if (interp.inputTokens || interp.outputTokens) {
    const cost = (calculateCost as CostReader)(interp.provider || '', interp.modelId || '', interp.inputTokens || 0, interp.outputTokens || 0);
    const total = ((interp.inputTokens || 0) as number) + ((interp.outputTokens || 0) as number);
    parts.push(`${formatCost(cost)}${separator}${total.toLocaleString()} tokens`);
  }
  if (interp.date) {
    parts.push(new Date(interp.date as string).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }));
  }
  return parts.length ? parts.join(separator) : '';
}

function streamInterpretation(prompt: string, onComplete: ((interp: GeneratedInterpretation, authorized: () => boolean) => unknown) | null | undefined, sourceCurrent = () => true, baseTags: readonly unknown[] = []) {
  if (_aiAbortController) _aiAbortController.abort();
  const request = ++_aiRequest;
  const controller = new AbortController();
  _aiAbortController = controller;

  const body = document.getElementById('emf-interp-body');
  const meta = document.getElementById('emf-interp-meta');
  if (!body) return;

  const profile = state.currentProfile;
  const importedData = state.importedData;
  const overlay = document.getElementById('emf-interp-overlay');
  const isCurrent = () => request === _aiRequest && !controller.signal.aborted
    && state.currentProfile === profile && state.importedData === importedData
    && !!overlay?.isConnected && document.getElementById('emf-interp-overlay') === overlay
    && document.getElementById('emf-interp-body') === body && overlay.contains(body) && sourceCurrent();
  const releaseController = () => {
    if (_aiAbortController === controller) _aiAbortController = null;
  };

  body.innerHTML = renderEMFInterpretationStatus('Thinking…');
  if (meta) meta.textContent = '';

  let lastRender = 0;
  const THROTTLE_MS = 150;

  const identity = getAssistantFeatureIdentity();
  const provider = identity.provider;
  const modelId = identity.modelId;
  const modelDisplay = identity.modelDisplay;

  (getEMFInterpretationRuntimeDeps() as RuntimeInvocationOperations).callClaudeAPI({
    messages: [{ role: 'user', content: prompt }],
    system: EMF_SYSTEM,
    signal: controller.signal,
    onStream(fullText: unknown) {
      if (!isCurrent()) return;
      const now = Date.now();
      if (now - lastRender < THROTTLE_MS) return;
      lastRender = now;
      const clean = stripThinking(fullText);
      if (clean) body.innerHTML = renderMarkdown(clean);
    }
  }).then(response => {
    if (!isCurrent()) { releaseController(); return; }
    releaseController();
    const finalText = stripThinking((response as ResponseOperations | null | undefined)?.text || '');
    const usage = ((response as ResponseOperations | null | undefined)?.usage || {}) as TokenOperations;
    const finalHTML = finalText ? renderMarkdown(finalText) : renderEMFInterpretationStatus('No response received.');
    body.innerHTML = finalHTML;

    const interp = {
      text: finalText,
      model: modelDisplay,
      provider,
      modelId,
      inputTokens: usage.inputTokens || 0,
      outputTokens: usage.outputTokens || 0,
      date: new Date().toISOString()
    };
    if (!identity.subscription) (trackUsage as UsageReader)(provider, modelId, usage.inputTokens || 0, usage.outputTokens || 0);

    const ownedOverlay = overlay as InterpretationOverlay, regenerate = ownedOverlay._onGenerate;
    let saving = false;
    const saveResult = async () => {
      if (saving || !isCurrent()) return; saving = true;
      const btn = document.getElementById('emf-interp-generate') as HTMLButtonElement | null;
      if (btn) btn.disabled = true;
      try {
        if (onComplete) await onComplete(interp, isCurrent);
        if (!isCurrent()) return;
        body.innerHTML = finalHTML;
        if (meta) meta.textContent = buildMetaLine(interp);
        if (btn) { btn.disabled = false; btn.textContent = 'Re-interpret'; }
        const actions = ownedOverlay.querySelector('.emf-interp-actions');
        if (actions && !actions.querySelector('[data-emf-interp-action="discuss"]')) {
          const discussBtn = document.createElement('button'); discussBtn.type = 'button'; discussBtn.className = 'import-btn import-btn-secondary'; discussBtn.dataset.emfInterpAction = 'discuss'; discussBtn.textContent = 'Discuss in Chat'; actions.appendChild(discussBtn);
        }
        ownedOverlay._interpretText = finalText; ownedOverlay._onGenerate = regenerate;
        if (finalText && isProductRecsEnabled()) {
          const detected = detectMitigationsInText(finalText);
          const merged = [...new Set([...baseTags, ...detected])];
          if (merged.length) populateMitigationRecs(merged);
        }
      } catch (error) {
        if (!isCurrent()) return;
        body.innerHTML = renderEMFInterpretationError(error instanceof Error ? error.message : 'Could not save this interpretation. Retry saving.');
        if (btn) { btn.disabled = false; btn.textContent = 'Retry saving'; }
      } finally { saving = false; }
    };
    ownedOverlay._onGenerate = () => { void saveResult(); };
    return saveResult();
  }).catch((err: ErrorOperations) => {
    const current = isCurrent();
    releaseController();
    if (!current || err.name === 'AbortError') return;
    body.innerHTML = renderEMFInterpretationError(err.message);
    const btn = document.getElementById('emf-interp-generate') as HTMLButtonElement | null;
    if (btn) { btn.disabled = false; btn.textContent = 'Retry'; }
  });
}

export function closeEMFInterpretation() {
  _interpretationSession += 1;
  _aiRequest += 1;
  if (_aiAbortController) { _aiAbortController.abort(); _aiAbortController = null; }
  const overlay = document.getElementById('emf-interp-overlay');
  if (overlay) removeModalOverlay(overlay);
}

registerEMFInterpretationCloseHandler(closeEMFInterpretation);

export function discussEMFInterpretation() {
  const overlay = document.getElementById('emf-interp-overlay') as InterpretationOverlay | null;
  if (!overlay?._isCurrent?.()) return;
  const text = overlay?._interpretText;
  if (!text) return;
  closeEMFInterpretation();
  closeParentEMFModalRuntime();
  openEMFInterpretationChatRuntime(`I'd like to discuss this EMF assessment interpretation further. Here's the interpretation:\n\n${text}\n\nWhat questions should I prioritize, and what are the most important next steps?`);
}

function _collectMitigationTags(assessment: AssessmentOperations | null | undefined) {
  if (!assessment?.rooms) return [];
  const seen = new Set<unknown>();
  const out: unknown[] = [];
  // 1) User-tagged mitigation chips on each room (explicit signal)
  for (const room of assessment.rooms) {
    for (const t of (room.mitigations || [])) {
      if (!seen.has(t)) { seen.add(t); out.push(t); }
    }
  }
  // 2) Mitigations the AI interpretation text mentions, even if no chip was set.
  // This catches freshly-imported consultant PDFs where recommended mitigations
  // appear in prose but the room's chip array is empty.
  const interpText = (assessment.interpretation as InterpretationOperations | null | undefined)?.text;
  if (interpText) {
    for (const t of detectMitigationsInText(interpText)) {
      if (!seen.has(t)) { seen.add(t); out.push(t); }
    }
  }
  return out;
}

export function interpretEMFAssessment(assessmentId: unknown, deps: InterpretationDependencies = {}) {
  (deps as {collectActiveAssessmentState?: (() => unknown) | null}).collectActiveAssessmentState?.();
  const assessments = getAssessments(deps) as AssessmentOperations[];
  const a = assessments.find(x => x.id === assessmentId);
  if (!a) return;
  const revision = assessmentInputs(a);
  const sourceCurrent = () => { const current = (getAssessments(deps) as AssessmentOperations[]).find(row => row.id === assessmentId); return !!current && assessmentInputs(current) === revision; };

  const fmtDate = new Date((a.date as string) + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const title = `EMF Interpretation \u2014 ${fmtDate}${a.label ? ' (' + a.label + ')' : ''}`;
  const data = serializeAssessment(a);
  const tags = _collectMitigationTags(a);

  openInterpretationModal(title, a.interpretation as InterpretationOperations | null | undefined, () => {
    const prompt = `Summarize this Baubiologie EMF assessment. Highlight the most notable readings against Baubiologie SBM-2015 sleeping-area guidelines (noting that daytime rooms use more lenient precautionary reference tiers and Dirty Electricity GS readings use Graham-Stetzer guidance), explain general environmental context, and suggest practical mitigation tips in priority order.\n\n${data}`;
    streamInterpretation(prompt, (interp, authorized) => commitEMFInterpretation(assessmentId, interp, authorized), sourceCurrent, tags);
  }, tags, sourceCurrent);
}

export function interpretEMFComparison(deps: InterpretationDependencies = {}) {
  (deps as {collectActiveAssessmentState?: (() => unknown) | null}).collectActiveAssessmentState?.();
  const assessments = getAssessments(deps) as AssessmentOperations[];
  const sorted = [...assessments].sort((a, b) => (b.date as {localeCompare(value: unknown): number}).localeCompare(a.date));
  if (sorted.length < 2) return;

  const emf = state.importedData.emfAssessment as {comparisonInterpretation?: unknown} | null | undefined;
  if (!emf) return;
  const revision = assessmentInputs(assessments);
  const sourceCurrent = () => !!state.importedData.emfAssessment && assessmentInputs(getAssessments(deps)) === revision;
  const title = 'EMF Comparison \u2014 Before vs After';
  const before = serializeAssessment(sorted[1]!);
  const after = serializeAssessment(sorted[0]!);
  const tags = [..._collectMitigationTags(sorted[0]!), ..._collectMitigationTags(sorted[1]!)];
  const dedup: unknown[] = [];
  const seen = new Set<unknown>();
  for (const t of tags) { if (!seen.has(t)) { seen.add(t); dedup.push(t); } }

  openInterpretationModal(title, emf.comparisonInterpretation as InterpretationOperations | null | undefined, () => {
    const prompt = `Compare these two Baubiologie EMF assessments (before and after). Evaluate what improved, what worsened, and what still needs attention while accounting for sleeping vs. daytime room context and any meter differences. Prioritize remaining concerns and suggest practical next steps.\n\nBEFORE:\n${before}\nAFTER:\n${after}`;
    streamInterpretation(prompt, (interp, authorized) => commitEMFInterpretation(null, interp, authorized), sourceCurrent, dedup);
  }, dedup, sourceCurrent);
}
