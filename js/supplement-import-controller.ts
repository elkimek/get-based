import {renderHTML as renderSupplementImportReview} from './components/SupplementImportReview.svelte.html.js';
import {captureSupplementReviewRows, captureSupplementReviewText, type SupplementImportReviewView, type SupplementImportIngredientChoice, type SupplementImportQualityChoice} from './supplement-import-review-view.js';
import { projectSupplementImportProgress, renderSupplementImportProgress } from './supplement-import-progress-presentation.js';
// supplement-import-controller.js — URL/photo extraction progress and selective review.

import { getErrorMessage } from './caught-error.js';
import { state as appState } from './state.js';
import { isDebugMode, showNotification } from './utils.js';
import { getAIProvider } from './api.js';
import { loadContextEditorStylesheet } from './context-card-editor-ui.js';
import { callAssistantFeatureAI, hasAssistantFeatureProvider } from './ai-feature-routing.js';
import { buildVisionContent, formatImageBlock, isValidImageType, resizeImage } from './image-utils.js';
import { suppActionAttrs } from './supplement-action-delegates.js';
import { formatSupplementAmount, getIngredientQuantity } from './supplement-medication-domain.js';
import {
  formatSupplementQualityResult,
  isInformationalActiveIngredientPotencyTest,
  isSupplementQualityIncludedInAI,
  supplementQualityKey,
} from './supplement-quality.js';
import {
  SUPPLEMENT_EXTRACTION_SCHEMA_PROMPT,
  extractSupplementPageFacts,
  mergeSupplementImportDrafts,
  normalizeSupplementImportDraft,
  parseSupplementImportJson,
  supplementImportIngredientKey,
} from './supplement-import-draft.js';
import { getUtilsRuntimeHostname } from './utils-runtime.js';
import { getProxyApiUrl } from './proxy-runtime.js';
import {
  getElementValue,
  getFieldValue,
  getFormField,
  getOuterTimesFromForm,
  ingredientRowHtml,
  parseHttpUrl,
  qualityTestRowHtml,
  updateIngTotal,
} from './supplement-form-ui.js';

type NativeImportResult = ReturnType<typeof mergeSupplementImportDrafts>;
type NativeIngredient = NativeImportResult['draft']['ingredients'][number];
type NativeQualityTest = NativeImportResult['draft']['qualityTests'][number];
// Mapped structural records let actual normalized fields reach the generic native readers.
type ImportIngredient = { [Key in keyof NativeIngredient]: NativeIngredient[Key] };
type ImportQualityTest = { [Key in keyof NativeQualityTest]: NativeQualityTest[Key] } & { includeInAIContext?: unknown };
type ImportDraftOperations = { [Key in keyof NativeImportResult['draft']]:
  Key extends 'ingredients' ? ImportIngredient[] : Key extends 'qualityTests' ? ImportQualityTest[] : NativeImportResult['draft'][Key]
};
type ImportResultOperations = { draft: ImportDraftOperations; issues: NativeImportResult['issues'] };

interface SupplementImportOwner {
  profile: string;
  data: typeof appState.importedData;
  form: HTMLElement | null;
  progressId: number;
}

let pendingSupplementImport: ReturnType<typeof mergeSupplementImportDrafts> | null = null;
let supplementImportProgressId = 0;
let supplementImportProgress: { id: number; phase: number; label: string; startedAt: number; timer: ReturnType<typeof setInterval> | null; owner: SupplementImportOwner } | null = null;

function captureSupplementImportOwner(progressId: number): SupplementImportOwner {
  return {
    profile: appState.currentProfile,
    data: appState.importedData,
    form: typeof document !== 'undefined' ? document.getElementById('supp-form-panel') : null,
    progressId,
  };
}

function isSupplementImportOwnerCurrent(owner: SupplementImportOwner): boolean {
  if (supplementImportProgressId !== owner.progressId) return false;
  if (appState.currentProfile !== owner.profile || appState.importedData !== owner.data) return false;
  if (typeof document !== 'undefined' && document.getElementById('supp-form-panel') !== owner.form) return false;
  if (owner.form && !owner.form.isConnected) return false;
  return true;
}

function cancelActiveSupplementImportProgress() {
  supplementImportProgressId += 1;
  if (supplementImportProgress?.timer) clearInterval(supplementImportProgress.timer);
  supplementImportProgress = null;
  if (typeof document === 'undefined') return;
  const area = document.getElementById('supp-import-progress');
  if (area) area.hidden = true;
  for (const button of document.querySelectorAll('.supp-url-fetch')) {
    if (button instanceof HTMLButtonElement) button.disabled = false;
    button.classList.remove('is-loading');
  }
}

export function getPendingSupplementImport() {
  return pendingSupplementImport;
}

export function clearPendingSupplementImport() {
  pendingSupplementImport = null;
  cancelActiveSupplementImportProgress();
}

if (typeof globalThis.addEventListener === 'function') {
  globalThis.addEventListener('labcharts-profile-switched', () => {
    clearPendingSupplementImport();
  });
}

function renderImportProgress(id: number, state = 'running') {
  if (!supplementImportProgress || supplementImportProgress.id !== id) return;
  const area = document.getElementById('supp-import-progress');
  if (!area) return;
  const { phase, label, startedAt } = supplementImportProgress;
  const percentages = [0, 18, 43, 72, 92];
  const percent = state === 'success' ? 100 : percentages[Math.max(0, Math.min(4, phase))];
  const slowHint = state === 'running' && Date.now() - startedAt >= 15000
    ? ' · Large pages and COA tables can take longer; the import is still working.' : '';
  area.hidden = false;
  area.className = `supp-import-progress supp-import-progress-${state}`;
  area.innerHTML = renderSupplementImportProgress(projectSupplementImportProgress({
    label, phase, startedAt, state, percent, slowHint,
  }));
}

function startImportProgress(activeButton: Element | null, label: string): SupplementImportOwner {
  if (supplementImportProgress?.timer) clearInterval(supplementImportProgress.timer);
  const id = ++supplementImportProgressId;
  const owner = captureSupplementImportOwner(id);
  supplementImportProgress = { id, phase: 1, label, startedAt: Date.now(), timer: null, owner };
  for (const button of document.querySelectorAll('.supp-url-fetch')) {
    if (button instanceof HTMLButtonElement) button.disabled = true;
    button.classList.toggle('is-loading', button === activeButton);
  }
  renderImportProgress(id);
  supplementImportProgress.timer = setInterval(() => {
    if (!isSupplementImportOwnerCurrent(owner)) {
      if (supplementImportProgress?.id === id) {
        if (supplementImportProgress.timer) clearInterval(supplementImportProgress.timer);
        supplementImportProgress = null;
      }
      return;
    }
    renderImportProgress(id);
  }, 1000);
  return owner;
}

function updateImportProgress(owner: SupplementImportOwner, phase: number, label: string) {
  if (!supplementImportProgress || supplementImportProgress.id !== owner.progressId) return;
  if (!isSupplementImportOwnerCurrent(owner)) return;
  supplementImportProgress.phase = phase;
  supplementImportProgress.label = label;
  renderImportProgress(owner.progressId);
}

function finishImportProgress(owner: SupplementImportOwner, success: boolean) {
  if (!supplementImportProgress || supplementImportProgress.id !== owner.progressId) return;
  if (supplementImportProgress.timer) clearInterval(supplementImportProgress.timer);
  supplementImportProgress.timer = null;
  if (!isSupplementImportOwnerCurrent(owner)) {
    supplementImportProgress = null;
    return;
  }
  const id = owner.progressId;
  supplementImportProgress.phase = 4;
  supplementImportProgress.label = success ? 'Editable review ready' : 'Import stopped';
  renderImportProgress(id, success ? 'success' : 'error');
  for (const button of document.querySelectorAll('.supp-url-fetch')) {
    if (button instanceof HTMLButtonElement) button.disabled = false;
    button.classList.remove('is-loading');
  }
  setTimeout(() => {
    if (!supplementImportProgress || supplementImportProgress.id !== id) return;
    if (isSupplementImportOwnerCurrent(owner)) {
      const area = document.getElementById('supp-import-progress');
      if (area) area.hidden = true;
    }
    supplementImportProgress = null;
  }, success ? 2500 : 6000);
}

function loadImportReviewStyles() {
  return loadContextEditorStylesheet().catch(error => {
    if (isDebugMode()) console.warn('[supplementImportStyles]', error);
  });
}

export async function scanSupplementLabel(input: { files?: ArrayLike<File> | Iterable<File> | null | undefined; value: string }) {
  const files = Array.from(input.files || []).slice(0, 4);
  input.value = '';
  if (!files.length || files.some(file => !isValidImageType(file.type))) {
    showNotification('Please select an image file (JPG, PNG, WebP; up to 4)', 'error');
    return;
  }
  const owner = startImportProgress(document.querySelector('.supp-scan-label'), 'Preparing label photos…');
  let completed = false;
  try {
    await loadImportReviewStyles();
    if (!isSupplementImportOwnerCurrent(owner)) return;
    const provider = getAIProvider();
    const imageBlocks: Parameters<typeof buildVisionContent>[0] = [];
    for (const file of files) {
      const { base64, mediaType } = await resizeImage(file, 1400, 0.88);
      if (!isSupplementImportOwnerCurrent(owner)) return;
      imageBlocks.push(formatImageBlock(base64, mediaType, provider));
    }
    updateImportProgress(owner, 2, 'Reading label and quality evidence…');
    const content = buildVisionContent(imageBlocks, `These images may show a front label, Supplement Facts, OTC Drug Facts, prescription label, or directions. Reconcile facts across all images.\n${SUPPLEMENT_EXTRACTION_SCHEMA_PROMPT}`, provider);
    updateImportProgress(owner, 3, 'Classifying active ingredients and quality results with AI…');
    const result = await callAssistantFeatureAI({ messages: [{ role: 'user', content }], maxTokens: 6000, consentKind: 'image' }, provider);
    if (!isSupplementImportOwnerCurrent(owner)) return;
    updateImportProgress(owner, 4, 'Preparing selective review…');
    stageParsedSupplement(parseSupplementImportJson((result as { text?: unknown }).text), { kind: 'label photos' });
    completed = true;
  } catch (error) {
    if (!isSupplementImportOwnerCurrent(owner)) return;
    if (isDebugMode()) console.warn('[scanLabel]', error);
    showNotification(`Failed to scan label: ${getErrorMessage(error, 'Unknown error')}`, 'error');
  } finally {
    finishImportProgress(owner, completed);
  }
}

export function projectPendingImportReview(): SupplementImportReviewView | null {
  if (!pendingSupplementImport) return null;
  const { draft, issues } = pendingSupplementImport as ImportResultOperations;
  const applied = draft.source?.reviewed === true;
  const evidence = Array.isArray(draft.source?.evidence) && draft.source.evidence.length
    ? draft.source.evidence : [draft.source];
  const sourceFacts = evidence.map(source => `${source.kind}${source.reviewed ? ' ✓' : ' · pending'}`);
  const facts = [draft.product, draft.genericName, draft.brand, draft.dosageForm,
    draft.servingSize?.value != null ? formatSupplementAmount(draft.servingSize.value, draft.servingSize.unit) : ''].filter(Boolean);
  const base = {applied, combined: false, sources: [] as readonly string[], facts: [] as readonly string[], issues: [] as readonly string[], showFacts: false, showIssues: false, hasIngredients: false, ingredients: [] as readonly SupplementImportIngredientChoice[], showInactive: false, inactive: [] as readonly Readonly<{index: string; name: string}>[], showQuality: false, quality: [] as readonly SupplementImportQualityChoice[], directions: null as string | null, warnings: null as string | null, editAction: 'Save changes' as 'Add supplement' | 'Save changes'};
  if (applied) {
    const sources = captureSupplementReviewRows(sourceFacts, fact => captureSupplementReviewText(fact));
    const editAction = document.getElementById('supp-form-panel')?.getAttribute('data-edit-index') === '-1' ? 'Add supplement' : 'Save changes';
    return {...base, sources, editAction};
  }
  const combined = evidence.length > 1;
  const sources = captureSupplementReviewRows(sourceFacts, fact => captureSupplementReviewText(fact));
  const showFacts = !!facts.length;
  const capturedFacts = showFacts ? captureSupplementReviewRows(facts, fact => captureSupplementReviewText(String(fact))) : [];
  const showIssues = !!issues.length;
  const capturedIssues = showIssues ? captureSupplementReviewRows(issues, issue => captureSupplementReviewText(issue)) : [];
  const hasIngredients = !!draft.ingredients.length;
  const ingredients = hasIngredients ? captureSupplementReviewRows(draft.ingredients, (ingredient, index) => {
    const capturedIndex = `${index}`;
    const name = captureSupplementReviewText(ingredient.name);
    const amount = captureSupplementReviewText(ingredient.amount || 'amount not found');
    const source = captureSupplementReviewText([ingredient.basis, ...(ingredient.sourceKinds || [])].filter(Boolean).join(' · '));
    return {index: capturedIndex, name, amount, source};
  }) : [];
  const showInactive = !!draft.inactiveIngredients?.length;
  const inactive = showInactive ? captureSupplementReviewRows(draft.inactiveIngredients!, (ingredient, index) => ({index: `${index}`, name: captureSupplementReviewText(ingredient)})) : [];
  const showQuality = !!draft.qualityTests?.length;
  let quality: readonly SupplementImportQualityChoice[] = [];
  if (showQuality) {
    void `${suppActionAttrs('quality-safety-only')}`;
    quality = captureSupplementReviewRows(draft.qualityTests!, (test, index) => {
      const duplicatePotency = isInformationalActiveIngredientPotencyTest(test, draft);
      const categoryValue = captureSupplementReviewText(test.category || 'other');
      const capturedIndex = `${index}`;
      const selected = !duplicatePotency;
      const category = captureSupplementReviewText(test.category);
      const analyte = captureSupplementReviewText(test.analyte);
      const result = captureSupplementReviewText(formatSupplementQualityResult(test));
      return {index: capturedIndex, categoryValue, selected, category, analyte, result};
    });
  }
  const directions = draft.labelDirections ? captureSupplementReviewText(draft.labelDirections) : null;
  const warnings = draft.warnings?.length ? `${draft.warnings.map(warning => captureSupplementReviewText(warning)).join(' · ')}` : null;
  void `${suppActionAttrs('apply-import')}`;
  void `${suppActionAttrs('discard-import')}`;
  return {...base, combined, sources, facts: capturedFacts, issues: capturedIssues, showFacts, showIssues, hasIngredients, ingredients, showInactive, inactive, showQuality, quality, directions, warnings};
}

/** Public synchronous renderer URL; the form can also compose the captured genuine child. */
export function renderPendingImportReview(): string {
  return renderSupplementImportReview({view: projectPendingImportReview()});
}

function showPendingImportReview() {
  const area = document.getElementById('supp-import-review-area');
  if (area) area.innerHTML = renderPendingImportReview();
}

function stageParsedSupplement(parsed: unknown, source: Parameters<typeof normalizeSupplementImportDraft>[1] = {}) {
  try {
    pendingSupplementImport = mergeSupplementImportDrafts(
      pendingSupplementImport,
      normalizeSupplementImportDraft(parsed, source),
    );
    showPendingImportReview();
    const count = pendingSupplementImport.draft.ingredients.length;
    const sourceCount = pendingSupplementImport.draft.source?.evidence?.length || 1;
    showNotification(`${sourceCount > 1 ? 'Combined draft' : 'Draft'} ready${count ? ` with ${count} active ingredient${count === 1 ? '' : 's'}` : ''} — review before applying`, 'success');
  } catch (error) {
    showNotification(`Could not validate extracted product information: ${getErrorMessage(error, 'Unknown error')}`, 'error');
  }
}

function setImportedFieldIfBlank(id: string, value: unknown) {
  const input = getFormField(id);
  if (input && value != null && String(value).trim() && !input.value.trim()) input.value = String(value);
}

function applyImportedIngredient(row: Element, ingredient: ImportIngredient) {
  const amount = getIngredientQuantity(ingredient);
  const amountInput = row.querySelector('.supp-ing-amount');
  const unitSelect = row.querySelector('.supp-ing-unit');
  const customUnit = row.querySelector('.supp-ing-unit-custom');
  if (amountInput instanceof HTMLInputElement && !amountInput.value.trim() && amount) amountInput.value = String(amount.value);
  if (unitSelect instanceof HTMLSelectElement && !unitSelect.value && amount?.unit) {
    const standard = Array.from(unitSelect.options).some(option => option.value === amount.unit);
    unitSelect.value = standard ? amount.unit : '__custom__';
    if (customUnit instanceof HTMLInputElement) {
      customUnit.hidden = standard;
      customUnit.value = standard ? '' : amount.unit;
    }
  }
  const sourceKinds = Array.isArray(ingredient.sourceKinds) ? ingredient.sourceKinds.join('|') : '';
  if (sourceKinds && row instanceof HTMLElement) row.dataset.importSourceKinds = sourceKinds;
  const totalSource = amountInput instanceof Element ? amountInput : unitSelect;
  if (totalSource instanceof Element) updateIngTotal(totalSource);
}

function applyImportedIngredients(ingredients: ImportIngredient[]) {
  const container = document.getElementById('supp-ingredients');
  if (!container || !ingredients.length) return;
  for (const row of container.querySelectorAll('.supp-ingredient-row')) {
    if (!getElementValue(row.querySelector('.supp-ing-name')).trim()) row.remove();
  }
  const rowsByName = new Map<string, Element>();
  for (const row of container.querySelectorAll('.supp-ingredient-row')) {
    const key = supplementImportIngredientKey(getElementValue(row.querySelector('.supp-ing-name')));
    if (key) rowsByName.set(key, row);
  }
  for (const ingredient of ingredients) {
    const key = supplementImportIngredientKey(ingredient.name);
    let row: Element | null | undefined = rowsByName.get(key);
    if (!row) {
      container.insertAdjacentHTML('beforeend', ingredientRowHtml(container.children.length, ingredient.name || '', ingredient.amount || '', '', getOuterTimesFromForm(), ingredient));
      row = container.lastElementChild;
      if (row) rowsByName.set(key, row);
    }
    if (row) applyImportedIngredient(row, ingredient);
  }
}

function applyImportedQualityTests(qualityTests: { test: ImportQualityTest; importIndex: number }[]) {
  const container = document.getElementById('supp-quality-tests');
  if (!container || !qualityTests?.length) return;
  const qualityRowKey = (category: unknown, analyte: unknown, basis: unknown) => [
    category,
    supplementQualityKey(analyte),
    supplementQualityKey(basis),
  ].join('|');
  const rowsByKey = new Map<string, Element>();
  for (const row of container.querySelectorAll('.supp-quality-row')) {
    const analyte = getElementValue(row.querySelector('.supp-quality-analyte')).trim();
    const category = getElementValue(row.querySelector('.supp-quality-category'));
    const basis = getElementValue(row.querySelector('.supp-quality-basis')).trim();
    if (analyte) rowsByKey.set(qualityRowKey(category, analyte, basis), row);
  }
  for (const { test, importIndex } of qualityTests) {
    const key = qualityRowKey(test.category, test.analyte, test.basis);
    const existing = rowsByKey.get(key);
    if (existing) {
      if (existing instanceof HTMLElement) {
        existing.dataset.importIndex = String(importIndex);
        for (const [selector, value] of [
          ['.supp-quality-category', test.category || 'other'],
          ['.supp-quality-analyte', test.analyte || ''],
          ['.supp-quality-result', test.resultText || ''],
          ['.supp-quality-unit', test.unit || ''],
          ['.supp-quality-basis', test.basis || ''],
        ] as const) {
          const field = existing.querySelector(selector);
          if (field instanceof HTMLInputElement || field instanceof HTMLSelectElement) field.value = String(value);
        }
        const aiInput = existing.querySelector('.supp-quality-ai-context');
        if (aiInput instanceof HTMLInputElement) aiInput.checked = test.includeInAIContext !== false;
      }
      continue;
    }
    container.insertAdjacentHTML('beforeend', qualityTestRowHtml(container.children.length, test, -1, importIndex));
    if (container.lastElementChild) rowsByKey.set(key, container.lastElementChild);
  }
}

function selectedImportValues<Value>(kind: 'ingredient' | 'inactive' | 'quality', values: Value[]) {
  const inputs = Array.from(document.querySelectorAll(`[data-supp-import-kind="${kind}"]`));
  if (!inputs.length) return values;
  const selected = new Set(inputs
    .filter(input => input instanceof HTMLInputElement && input.checked)
    .map(input => Number.parseInt(input.getAttribute('data-supp-import-index') || '', 10)));
  return values.filter((_, index) => selected.has(index));
}

export function keepSafetyFocusedImportQuality() {
  const button = document.querySelector('[data-supp-action="quality-safety-only"]');
  const restoreAll = button instanceof HTMLButtonElement && button.dataset.filterMode === 'safety-only';
  for (const input of document.querySelectorAll('[data-supp-import-kind="quality"]')) {
    if (input instanceof HTMLInputElement) input.checked = restoreAll || ['contaminant', 'microbiology'].includes(input.dataset.suppImportCategory || '');
  }
  if (!(button instanceof HTMLButtonElement)) return;
  button.dataset.filterMode = restoreAll ? '' : 'safety-only';
  button.setAttribute('aria-pressed', restoreAll ? 'false' : 'true');
  button.textContent = restoreAll ? 'Select only contaminants + microbiology' : 'Restore all quality results';
  button.title = restoreAll
    ? 'Uncheck potency, identity, and other quality rows. No data is saved until you continue and confirm the form.'
    : 'Select every extracted quality row again.';
}

export function applySupplementImportDraft() {
  if (!pendingSupplementImport) return;
  const { draft } = pendingSupplementImport as ImportResultOperations;
  const ingredients = selectedImportValues('ingredient', draft.ingredients || []);
  const inactiveIngredients = selectedImportValues('inactive', draft.inactiveIngredients || []);
  const qualityTests = selectedImportValues('quality', draft.qualityTests || []).map(test => ({
    test: { ...test, includeInAIContext: isSupplementQualityIncludedInAI(test, { ingredients }) },
    importIndex: draft.qualityTests.indexOf(test),
  }));
  const identityWasBlank = !getFormField('supp-name')?.value.trim();
  applyImportedIngredients(ingredients);
  applyImportedQualityTests(qualityTests);
  const inactiveInput = getFormField('supp-inactive-ingredients');
  if (inactiveInput && !inactiveInput.value.trim() && inactiveIngredients.length) inactiveInput.value = inactiveIngredients.join('\n');
  for (const [id, value] of [
    ['supp-name', draft.product], ['supp-brand', draft.brand], ['supp-dosage-form', draft.dosageForm],
    ['supp-generic-name', draft.genericName], ['supp-route', draft.route], ['supp-label-directions', draft.labelDirections],
    ['supp-serving-value', draft.servingSize?.value], ['supp-serving-unit', draft.servingSize?.unit],
  ] as const) setImportedFieldIfBlank(id, value);
  const typeInput = getFormField('supp-type');
  if (typeInput && draft.type && identityWasBlank) typeInput.value = draft.type;
  draft.source.reviewed = true;
  if (Array.isArray(draft.source.evidence)) draft.source.evidence.forEach(source => { source.reviewed = true; });
  showPendingImportReview();
  getFormField('supp-name')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  showNotification('Selected facts moved into editable fields. Nothing is saved until you confirm the form.', 'success');
}

export function discardSupplementImportDraft() {
  clearPendingSupplementImport();
  showPendingImportReview();
}

function collectImportScriptText(pageDocument: Document, selector: string, limit = 8000) {
  let output = '';
  for (const script of pageDocument.querySelectorAll(selector)) {
    const text = (script.textContent || '').trim();
    if (!text) continue;
    output += `${text.slice(0, Math.max(0, limit - output.length))}\n`;
    if (output.length >= limit) break;
  }
  return output;
}

function collectImportPageText(pageDocument: Document) {
  const body = (pageDocument.body?.cloneNode(true) || null) as Element | null;
  if (!body) return '';
  for (const element of body.querySelectorAll('script, style, noscript, template, nav, footer, header, svg')) {
    element.remove();
  }
  return (body.textContent || '').replace(/\s{2,}/gu, ' ').trim();
}

export async function fetchSupplementFromURL() {
  const rawUrl = getFieldValue('supp-url').trim();
  if (!rawUrl) { showNotification('Paste a product URL first', 'error'); return; }
  const parsedUrl = parseHttpUrl(rawUrl);
  if (!parsedUrl) { showNotification('Product URL must be http or https', 'error'); return; }
  const url = parsedUrl.toString();
  const owner = startImportProgress(document.querySelector('.supp-url-fetch'), 'Reading product page…');
  let completed = false;
  try {
    await loadImportReviewStyles();
    if (!isSupplementImportOwnerCurrent(owner)) return;
    const isLocal = ['localhost', '127.0.0.1'].includes(getUtilsRuntimeHostname());
    let html: unknown;
    if (isLocal) {
      const response = await fetch(`/api/fetch-page?url=${encodeURIComponent(url)}`);
      const responseText = await response.text();
      if (!isSupplementImportOwnerCurrent(owner)) return;
      let json: {error?: unknown;status?: unknown;html?: unknown};
      try { json = JSON.parse(responseText); }
      catch { throw new Error(`Local page fetch returned an invalid response (HTTP ${response.status})`); }
      if (!response.ok || json.error || Number(json.status) >= 400) {
        const upstreamStatus = Number(json.status) >= 400 ? ` (website HTTP ${json.status})` : '';
        const blockedHint = [401, 403, 429].includes(Number(json.status)) ? ' The website blocks automated reading; use label photos for the facts it hides.' : '';
        throw new Error(`${json.error || 'Website did not allow the page to be read'}${upstreamStatus}.${blockedHint}`.trim());
      }
      html = json.html;
    } else {
      const response = await fetch(getProxyApiUrl(), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ proxy_purpose: 'public-page', url, method: 'GET', headers: { Accept: 'text/html,application/xhtml+xml' } }),
      });
      const responseText = await response.text();
      if (!isSupplementImportOwnerCurrent(owner)) return;
      if (!response.ok) {
        let message = `Website fetch failed (HTTP ${response.status})`;
        try { message = JSON.parse(responseText).error || message; } catch {}
        const hint = [401, 403, 429].includes(response.status) ? ' The website blocks automated reading; use label photos for the facts it hides.' : '';
        throw new Error(`${message}.${hint}`.trim());
      }
      html = responseText;
    }
    if (!html || (html as {length: number}).length < 100) throw new Error('The website returned no readable product content. Try label photos for the missing facts.');
    updateImportProgress(owner, 2, 'Finding label, ingredient, and COA tables…');
    const pageDocument = (new DOMParser().parseFromString as (input: unknown, mimeType: DOMParserSupportedType) => Document)(html, 'text/html');
    const structuredPage = extractSupplementPageFacts(html);
    const pageFacts = { ...structuredPage.facts };
    const deterministicFields = [...new Set(structuredPage.deterministicFields)];
    const source = { kind: 'product URL', url, deterministicFields };
    const hasVerifiedIngredients = pageFacts.product && Array.isArray(pageFacts.ingredients) && pageFacts.ingredients.length;
    const hasCoreLabelContext = pageFacts.servingSize?.value != null || pageFacts.labelDirections;
    if (!hasAssistantFeatureProvider()) {
      updateImportProgress(owner, 4, 'Preparing selective review…');
      stageParsedSupplement(pageFacts, source);
      completed = true;
      if (!hasVerifiedIngredients || !hasCoreLabelContext) showNotification('Verified page facts were staged. Configure AI or add label photos to classify ambiguous tables and fill missing facts.', 'info');
      return;
    }
    const ldText = collectImportScriptText(pageDocument, 'script[type="application/ld+json"]');
    const embeddedText = collectImportScriptText(
      pageDocument,
      'script[type="application/json"], script#__NEXT_DATA__',
    );
    const plainText = structuredPage.evidenceText || collectImportPageText(pageDocument);
    const trimmed = `${ldText.slice(0, 8000)}\n${embeddedText.slice(0, 8000)}\n${plainText.slice(0, 8000)}\n${plainText.slice(-3000)}`.slice(0, 24000);
    updateImportProgress(owner, 3, 'Classifying active ingredients and quality evidence with AI…');
    const result = await callAssistantFeatureAI({
      system: `Extract supplement or medication label facts from the supplied product page. ${SUPPLEMENT_EXTRACTION_SCHEMA_PROMPT}`,
      messages: [{ role: 'user', content: `${deterministicFields.length ? `Verified page facts (preserve these unless the user reviews a correction): ${JSON.stringify(pageFacts)}\n\n` : ''}${trimmed}` }],
      maxTokens: 6000,
    });
    if (!isSupplementImportOwnerCurrent(owner)) return;
    let parsed;
    try { parsed = parseSupplementImportJson((result as { text?: unknown }).text); }
    catch (error) {
      if (!pageFacts.product && !pageFacts.ingredients?.length) throw error;
      updateImportProgress(owner, 4, 'Preparing verified fallback review…');
      stageParsedSupplement(pageFacts, source);
      completed = true;
      showNotification('The AI response was not valid JSON, so verified page facts were kept. Add label photos to fill anything missing.', 'info');
      return;
    }
    for (const field of deterministicFields) {
      const value = pageFacts[field];
      if (value && (!Array.isArray(value) || value.length)) (parsed as Record<string, unknown>)[field] = value;
    }
    updateImportProgress(owner, 4, 'Preparing selective review…');
    stageParsedSupplement(parsed, source);
    completed = true;
  } catch (error) {
    if (!isSupplementImportOwnerCurrent(owner)) return;
    if (isDebugMode()) console.warn('[fetchURL]', error);
    showNotification(`Review link failed: ${getErrorMessage(error, 'Unknown error')}`, 'error');
  } finally {
    finishImportProgress(owner, completed);
  }
}
