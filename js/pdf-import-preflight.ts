// pdf-import-preflight.js — duplicate/model/specialty checks before PDF AI import

import { getErrorMessage } from './caught-error.js';
import { state } from './state.js';
import { getAIProvider, setAIProvider, setCustomApiModel, setOllamaMainModel, setOpenRouterModel, setPpqModel, setRoutstrModel, setVeniceModel } from './api.js';
import { detectProduct, getAdapterByTestType } from './adapters.js';
import { hashString, isDebugMode } from './utils.js';
import { closeModalOverlay, openModalOverlay } from './modal-lifecycle.js';
import { projectPdfDuplicateView, projectPdfModelMismatchView, projectPdfUnsupportedLabView } from './pdf-preflight-presentation.js';
import { renderPdfPreflight } from './pdf-preflight-rendering.js';
import type { ImportAIResult, ParsedAIImport } from './pdf-import-ai-utils.js';
import { IMPORT_CLASSIFICATION_JSON_SCHEMA } from './pdf-import-ai-utils.js';
import { callAssistantFeatureAI, getAssistantFeatureIdentity, hasAssistantFeatureProvider } from './ai-feature-routing.js';

function ensurePreflightOverlay() {
  let overlay = document.getElementById('confirm-dialog-overlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'confirm-dialog-overlay';
    overlay.className = 'confirm-overlay';
    document.body.appendChild(overlay);
  }
  return overlay;
}

function nudgePreflightDialog(overlay: HTMLElement) {
  const dialog = overlay.querySelector('.confirm-dialog');
  if (!dialog) return;
  dialog.classList.add('modal-nudge');
  dialog.addEventListener('animationend', () => dialog.classList.remove('modal-nudge'), { once: true });
}

function openPreflightOverlay(overlay: HTMLElement, cancel: () => void) {
  openModalOverlay(overlay, { initialFocus: '#confirm-cancel', focusDelay: 30 });
  const previousOnclick = overlay.onclick;
  overlay.dataset.escapeOwner = 'preflight';
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      cancel();
    }
  };
  document.addEventListener('keydown', onKey);
  overlay.onclick = (e) => { if (e.target === overlay) nudgePreflightDialog(overlay); };
  return () => {
    document.removeEventListener('keydown', onKey);
    overlay.onclick = previousOnclick;
    delete overlay.dataset.escapeOwner;
  };
}

function bindPreflightActions(overlay: HTMLElement, actions: Record<string, () => void>, fallback: () => void) {
  for (const [id, handler] of Object.entries(actions)) {
    const button = overlay.querySelector(`#${id}`);
    if (!(button instanceof HTMLButtonElement)) {
      fallback();
      return;
    }
    button.onclick = handler;
  }
}

function openPreflightResult<T>(overlay: HTMLElement, resolve: (result: T) => void, cancelResult: T) {
  let settled = false;
  let cleanup = () => {};
  const close = (result: T) => {
    if (settled) return;
    settled = true;
    closeModalOverlay(overlay);
    cleanup();
    resolve(result);
  };
  cleanup = openPreflightOverlay(overlay, () => close(cancelResult));
  return close;
}

function showPreflightConfirm(dateLabel: string, confirmLabel = 'Import Anyway') {
  return new Promise<boolean>(resolve => {
    const overlay = ensurePreflightOverlay();
    overlay.innerHTML = renderPdfPreflight(projectPdfDuplicateView(dateLabel, confirmLabel));
    const close = openPreflightResult<boolean>(overlay, resolve, false);
    bindPreflightActions(overlay, {
      'confirm-ok': () => close(true),
      'confirm-cancel': () => close(false),
    }, () => close(false));
  });
}

export function checkDuplicateHash(pdfText: string) {
  const hash = hashString(pdfText);
  const data = state.importedData;
  for (const e of (data?.entries || [])) {
    if (e.importHash === hash) return e.date;
  }
  const deletedMap = (data as { _deleted?: Record<string, unknown>; _deletedAt?: Record<string, Record<string, unknown>> } | null | undefined);
  const deletedList = deletedMap?._deleted?.importSnapshots;
  const deletedIds = new Set(Array.isArray(deletedList) ? deletedList : []);
  const deletedAt = deletedMap?._deletedAt?.importSnapshots;
  for (const snap of (data?.importSnapshots || [])) {
    if (!snap || snap.importHash !== hash) continue;
    if (snap.id && (deletedIds.has(snap.id) || (deletedAt && Object.hasOwn(deletedAt, snap.id)))) continue;
    if (snap.date) return snap.date;
  }
  return null;
}

// Normalize model IDs for comparison across providers.
// "anthropic/claude-sonnet-4.6" / "claude-sonnet-4-6" / "claude-sonnet-4.6" -> "claude-sonnet-4-6"
export function normalizeImportModelId(id: string) {
  return id.replace(/^[^/]+\//, '').replace(/-\d{8}$/, '').replace(/\./g, '-');
}

function checkModelMismatch() {
  const { modelId: currentModel } = getAssistantFeatureIdentity();
  const entries = (state.importedData?.entries || []).filter(e => e.importedWith?.modelId);
  if (entries.length === 0) return null;
  const importedWith = entries[entries.length - 1]!.importedWith;
  if (!importedWith?.modelId) return null;
  if (normalizeImportModelId(importedWith.modelId) === normalizeImportModelId(currentModel)) return null;
  return {
    currentModel,
    prevModel: importedWith.modelId,
    prevProvider: importedWith.provider
  };
}

function tryAutoSwitchModel(prevModel: string, prevProvider: string | null | undefined) {
  if (prevProvider && prevProvider !== getAIProvider()) {
    setAIProvider(prevProvider);
  }
  const provider = getAIProvider();
  if (provider === 'openrouter') setOpenRouterModel(prevModel);
  else if (provider === 'venice') setVeniceModel(prevModel);
  else if (provider === 'custom') setCustomApiModel(prevModel);
  else if (provider === 'ppq') setPpqModel(prevModel);
  else if (provider === 'routstr') setRoutstrModel(prevModel);
  else if (provider === 'ollama') setOllamaMainModel(prevModel);
}

function showModelMismatchDialog(mismatch: NonNullable<ReturnType<typeof checkModelMismatch>>) {
  return new Promise<'cancel' | 'continue' | 'switched'>(resolve => {
    const overlay = ensurePreflightOverlay();
    overlay.innerHTML = renderPdfPreflight(projectPdfModelMismatchView(mismatch));
    const close = openPreflightResult<'cancel' | 'continue' | 'switched'>(overlay, resolve, 'cancel');
    bindPreflightActions(overlay, {
      'confirm-switch': () => {
        tryAutoSwitchModel(mismatch.prevModel, mismatch.prevProvider);
        close('switched');
      },
      'confirm-continue': () => close('continue'),
      'confirm-cancel': () => close('cancel'),
    }, () => close('cancel'));
  });
}

/** Cheap AI call to classify test type from first ~2000 chars of PDF text. */
async function classifyTestType(pdfText: string) {
  const snippet = pdfText.slice(0, 2000);
  try {
    const { text: response } = await callAssistantFeatureAI({
      system: 'You classify lab reports. Respond with ONLY a JSON object, no other text.',
      messages: [{ role: 'user', content: `What type of lab test is this PDF? Look at the header, lab name, and test names.

Respond with ONE of:
- {"testType": "blood"} — standard blood panels: CBC, CMP, BMP, lipid panel, thyroid, hormones, iron studies, liver/kidney panels, vitamins, tumor markers, coagulation, A1C, insulin, PSA. Typically 10–80 markers from a single specimen type.
- {"testType": "OAT"} — Organic Acids Tests (urine)
- {"testType": "fattyAcids"} — fatty acid profiles
- {"testType": "Metabolomix+"} — Genova Metabolomix+
- {"testType": "DUTCH"} — dried urine hormone panels
- {"testType": "HTMA"} — Hair Tissue Mineral Analysis
- {"testType": "GI"} — stool/GI tests
- {"testType": "biostarks", "labName": "BioStarks"} — BioStarks laboratory panels (amino acids + fatty acids + minerals + vitamins + hormones + metabolism from dried blood spot)
- {"testType": "comprehensive", "labName": "HealthierOne"} — comprehensive or functional medicine panels that combine 100+ markers across multiple test types (blood + urine + other), or reports from labs like HealthierOne, Vibrant Wellness, etc. that go far beyond a standard blood panel. Include the lab/product name if identifiable.
- {"testType": "<descriptive name>"} — other specialty tests not listed above

Always include "labName" if you can identify the lab or product name from the text (e.g. "HealthierOne", "Vibrant Wellness", "Diagnostic Solutions", "Genova"). Omit if unclear.

First ~2000 characters of the PDF:
${snippet}` }],
      maxTokens: 80,
      minOutputTokens: 64,
      jsonMode: true,
      jsonSchema: IMPORT_CLASSIFICATION_JSON_SCHEMA,
      reasoningEffort: 'none',
      temperature: 0,
    }) as Pick<ImportAIResult, 'text'>;
    const text = (response || '').trim();
    const json = text.match(/\{[^}]*\}/);
    if (!json) return null;
    try {
      const parsed = JSON.parse(json[0]) as Pick<ParsedAIImport, 'testType' | 'labName'>;
      return parsed.testType ? { testType: parsed.testType, labName: parsed.labName || null } : null;
    } catch { }
    const match = text.match(/\{[^}]*"testType"\s*:\s*"([^"]+)"[^}]*\}/);
    return match ? { testType: match[1]!, labName: null } : null;
  } catch (e) {
    if (isDebugMode()) console.log('[Preflight] Test type classification failed:', getErrorMessage(e));
    return null;
  }
}

function showUnsupportedLabDialog(testType: string) {
  return new Promise<boolean>(resolve => {
    const overlay = ensurePreflightOverlay();
    overlay.innerHTML = renderPdfPreflight(projectPdfUnsupportedLabView(testType));
    const close = openPreflightResult<boolean>(overlay, resolve, false);
    bindPreflightActions(overlay, {
      'confirm-ok': () => close(true),
      'confirm-cancel': () => close(false),
    }, () => close(false));
  });
}

export interface PreflightCheckOptions {
  /**
   * - `'local'`: duplicate hash + model mismatch only (zero cloud AI calls).
   * - `'classify'`: cloud test-type classification only (must receive redacted text).
   * - `'duplicate-only'`: duplicate hash check only (used before vision AI calls).
   * - `'all'` (default): runs local checks followed by classification.
   */
  phase?: 'all' | 'local' | 'classify' | 'duplicate-only';
  /** Optional raw text used exclusively for local-only `detectProduct` matching (never transmitted). */
  localDetectText?: string | null;
}

export async function runPreflightChecks(pdfText: string, fileName?: string | null, options: PreflightCheckOptions = {}) {
  const phase = options.phase || 'all';
  if (phase === 'all' || phase === 'local' || phase === 'duplicate-only') {
    const dupDate = checkDuplicateHash(pdfText);
    if (dupDate) {
      const dateLabel = new Date(dupDate + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
      const proceed = await showPreflightConfirm(dateLabel);
      if (!proceed) return false;
    }
    if (phase === 'duplicate-only') return true;

    const mismatch = checkModelMismatch();
    if (mismatch) {
      const result = await showModelMismatchDialog(mismatch);
      if (result === 'cancel') return false;
    }
    if (phase === 'local') return true;
  }

  if (hasAssistantFeatureProvider()) {
    const detected = detectProduct(fileName || '', options.localDetectText ?? pdfText);
    if (!detected) {
      const classified = await classifyTestType(pdfText);
      if (classified && classified.testType !== 'blood') {
        const adapter = getAdapterByTestType(classified.testType);
        if (!adapter) {
          const label = (classified.labName && classified.testType === 'comprehensive')
            ? `${classified.labName} (${classified.testType})`
            : classified.testType;
          const proceed = await showUnsupportedLabDialog(label);
          if (!proceed) return false;
        }
      }
    }
  }
  return true;
}
