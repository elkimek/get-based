// nutrition-comparison-ui.js — debug model comparison workflow and result UI.

import { analyzeMealPhoto, mealImagesFromPreparedPhotos, prepareMealPhotos } from './nutrition-analysis.js';
import { hydrateNutritionLocalAICatalog, listNutritionVisionModels } from './nutrition-ai-settings.js';
import { parseReferenceIngredients } from './nutrition-comparison.js';
import { renderComparisonModelPicker } from './nutrition-render.js';
import { renderHTML as renderBenchmarkStatus } from './components/NutritionBenchmarkStatus.svelte.html.js';
import { projectNutritionComparisonProgress } from './nutrition-benchmark-model.js';
import { isDebugMode, showNotification } from './utils.js';
import { getErrorMessage } from './caught-error.js';
import { getLocalNutritionComparison, setLocalNutritionComparison } from './nutrition-store.js';
import { NUTRIENT_DEFINITIONS } from './nutrition-nutrient-registry.js';
import { comparisonTotalWeight, exitComparisonPresentation, renderNutritionComparisonResults } from './nutrition-comparison-results.js';
import { state } from './state.js';
export { exitComparisonPresentation, toggleComparisonPresentation } from './nutrition-comparison-results.js';

import type { PreparedMealPhoto } from './nutrition-analysis.js';
import type { ComparisonImages, ComparisonModel, ComparisonRun, ComparisonRunContext, ComparisonManualReference, NutritionComparisonUIDependencies, StoredComparisonSnapshotReader, StoredComparisonRunReader, ComparisonReferenceAnalysisReader, ComparisonResultsReaderOptions } from '../types/nutrition-comparison-ui.js';
export type { ComparisonRun, ComparisonEstimateResult, NutritionComparisonUIDependencies } from '../types/nutrition-comparison-ui.js';

let comparisonRunning = false;
let comparisonRuns: ComparisonRun[] = [];
const comparisonRunControllers = new Map<ComparisonRun, AbortController>();
let comparisonExecutionId = 0;
let comparisonSharedImages: ComparisonImages = [];
let comparisonPreparedPhotos: PreparedMealPhoto[] = [];
let comparisonRunContext: ComparisonRunContext | null = null;
let comparisonReferenceRunIndex: number | null = null;
let comparisonManualReference: ComparisonManualReference = {};
let comparisonSavedAt = '';
let comparisonIsRestored = false;
/** @type {ReturnType<typeof setTimeout> | 0} */
let comparisonPersistenceTimer: ReturnType<typeof setTimeout> | 0 = 0;
let comparisonProfileId = '';
let comparisonPersistenceDirty = false;
let comparisonPersistenceRevision = 0;
let comparisonModelQuery = '';
let comparisonReplacementPending = false;
let comparisonSelectedModelValues: string[] = [];
let comparisonDeps: NutritionComparisonUIDependencies = {
  analysisFiles: async () => [],
  hasPhotos: () => false,
  startRequest: () => new AbortController(),
  isRequestActive: () => false,
  finishRequest: () => {},
  updateCorrectionState: () => {},
  getConsumption: () => ({ amount: 1, unit: 'servings' }),
  getUserContext: () => '',
  getAnalysisKind: () => 'meal-photo',
  applyAnalysis: () => {},
  beforeApplyAnalysis: () => {},
  setStatus: () => {},
};

export function configureNutritionComparisonUI(deps: Partial<NutritionComparisonUIDependencies> = {}) {
  comparisonDeps = { ...comparisonDeps, ...deps };
}

export function resetNutritionComparison({ preserveWorkspace = false } = {}) {
  if (preserveWorkspace) rememberNutritionComparisonWorkspace();
  comparisonExecutionId += 1;
  for (const controller of comparisonRunControllers.values()) {
    controller.abort(new DOMException('Meal comparison closed.', 'AbortError'));
    comparisonDeps.finishRequest(controller);
  }
  comparisonRunControllers.clear();
  exitComparisonPresentation();
  if (comparisonRuns.length && comparisonProfileId && comparisonPersistenceDirty) void persistComparisonSnapshot(comparisonSnapshot(), comparisonProfileId, comparisonPersistenceRevision);
  if (comparisonPersistenceTimer) clearTimeout(comparisonPersistenceTimer);
  comparisonPersistenceTimer = 0;
  comparisonRunning = false;
  comparisonRuns = [];
  comparisonSharedImages = [];
  comparisonPreparedPhotos = [];
  comparisonRunContext = null;
  comparisonReferenceRunIndex = null;
  if (!preserveWorkspace) comparisonManualReference = {};
  comparisonSavedAt = '';
  comparisonIsRestored = false;
  comparisonProfileId = '';
  comparisonPersistenceDirty = false;
  comparisonPersistenceRevision = 0;
  if (!preserveWorkspace) comparisonModelQuery = '';
  comparisonReplacementPending = false;
  if (!preserveWorkspace) comparisonSelectedModelValues = [];
}

export function resetNutritionComparisonSource() {
  resetNutritionComparison({ preserveWorkspace: true });
  renderComparisonResults();
  updateComparisonControls();
  updateComparisonHistoryBanner();
  const progress = document.getElementById('nutrition-comparison-progress');
  if (progress) {
    progress.hidden = true;
    progress.innerHTML = '';
  }
}

export function isNutritionComparisonRunning() {
  return comparisonRunning;
}

export function refreshComparisonModelPicker() {
  const current = document.querySelector('.nutrition-comparison-model-picker');
  if (!current || comparisonRunning) return;
  const wasCheckingLocal = current.textContent?.includes('checking Local AI') === true;
  const search = current.querySelector('[data-nutrition-comparison-search]');
  comparisonModelQuery = search instanceof HTMLInputElement ? search.value : comparisonModelQuery;
  const checkedValues = new Set(Array.from(current.querySelectorAll('[data-nutrition-comparison-model]:checked'))
    .map(input => (input as HTMLInputElement).value));
  const retainedValues = comparisonSelectedModelValues.length
    ? new Set(comparisonSelectedModelValues)
    : checkedValues;
  current.outerHTML = renderComparisonModelPicker(comparisonModelQuery);
  if ((!wasCheckingLocal || comparisonSelectedModelValues.length) && retainedValues.size) {
    document.querySelectorAll('[data-nutrition-comparison-model]').forEach(input => {
      (input as HTMLInputElement).checked = retainedValues.has((input as HTMLInputElement).value);
    });
  }
  filterNutritionComparisonModels(comparisonModelQuery);
  updateComparisonControls();
}

function normalizedModelSearch(value: unknown) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase()
    .trim();
}

export function filterNutritionComparisonModels(value: unknown) {
  comparisonModelQuery = String(value || '').slice(0, 160);
  const picker = document.querySelector('.nutrition-comparison-model-picker');
  if (!picker) return;
  const tokens = normalizedModelSearch(comparisonModelQuery).split(/\s+/).filter(Boolean);
  const cards = Array.from(picker.querySelectorAll('.nutrition-comparison-model'));
  let shown = 0;
  cards.forEach(card => {
    const searchable = normalizedModelSearch(card.getAttribute('data-nutrition-model-search'));
    const matches = tokens.every(token => searchable.includes(token));
    (card as HTMLElement).hidden = !matches;
    if (matches) shown += 1;
  });
  const status = picker.querySelector('[data-nutrition-comparison-search-status]');
  if (status) status.textContent = tokens.length ? `${shown} of ${cards.length} shown` : `${cards.length} available`;
  const empty = picker.querySelector('[data-nutrition-comparison-search-empty]');
  if (empty instanceof HTMLElement) empty.hidden = !tokens.length || shown > 0;
}

export function hasNutritionComparisonRuns() {
  return comparisonRuns.length > 0 && !comparisonIsRestored;
}

export function useManualComparisonReference() {
  comparisonReferenceRunIndex = null;
  comparisonManualReference = readManualComparisonReference();
  renderComparisonResults();
  scheduleComparisonPersistence();
}

function selectedComparisonModels() {
  const catalog = new Map(listNutritionVisionModels().map(model => [model.value, model]));
  return Array.from(document.querySelectorAll('[data-nutrition-comparison-model]:checked'))
    .flatMap(input => {
      const model = catalog.get((input as HTMLInputElement).value);
      return model ? [model] : [];
    })
    .slice(0, 4);
}

function comparisonRouteKey(provider: unknown, model: unknown, agent?: unknown, target?: unknown) {
  const base: Record<string, string> = { provider: String(provider || ''), model: String(model || '') };
  if (agent) base.agent = String(agent);
  if (target) base.target = String(target);
  return JSON.stringify(base);
}

function existingComparisonRouteKeys() {
  return new Set(comparisonRuns.map(run => comparisonRouteKey(run?.route?.provider, run?.route?.model, run?.route?.agent, run?.route?.target)));
}

function readManualComparisonReference() {
  const reference: ComparisonManualReference = {};
  const inputs = document.querySelectorAll('[data-nutrition-reference]');
  inputs.forEach(input => {
    const key = input.getAttribute('data-nutrition-reference') || '';
    if (!key || !(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) return;
    if (key === 'ingredients') reference.ingredients = parseReferenceIngredients(input.value);
    else if (key === 'mealName') reference.mealName = input.value;
    else reference[key] = input.value;
  });
  return reference;
}

function manualComparisonReference() {
  const inputs = document.querySelectorAll('[data-nutrition-reference]');
  return inputs.length ? readManualComparisonReference() : comparisonManualReference;
}

function comparisonSnapshot() {
  const runs = comparisonRuns.slice(0, 4).map(run => ({
    route: {
      provider: String(run?.route?.provider || ''),
      model: String(run?.route?.model || ''),
      ...(run?.route?.agent ? { agent: String(run.route.agent) } : {}),
      ...(run?.route?.target ? { target: String(run.route.target) } : {}),
    },
    providerLabel: String(run?.providerLabel || '').slice(0, 120),
    modelLabel: String(run?.modelLabel || '').slice(0, 160),
    status: run?.result ? 'complete' : 'error',
    result: run?.result ? { ...run.result, image: null, images: [] } : null,
    error: String(run?.error || '').slice(0, 1000),
    durationMs: Math.max(0, Number(run?.durationMs) || 0),
  }));
  return {
    version: 1,
    savedAt: new Date().toISOString(),
    runs,
    manualReference: manualComparisonReference(),
    referenceRunIndex: Number.isInteger(comparisonReferenceRunIndex) ? comparisonReferenceRunIndex : null,
    runContext: comparisonRunContext ? { ...comparisonRunContext } : null,
  };
}

function updateComparisonHistoryBanner() {
  const banner = document.getElementById('nutrition-comparison-history');
  if (!banner) return;
  banner.hidden = !comparisonRuns.length;
  if (!comparisonRuns.length) {
    banner.innerHTML = '';
    return;
  }
  const date = new Date(comparisonSavedAt);
  const savedLabel = Number.isFinite(date.getTime())
    ? date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
    : 'recently';
  banner.innerHTML = renderBenchmarkStatus({ view: { kind: 'history', label: comparisonIsRestored ? 'Last comparison restored' : 'Comparison saved', savedLabel } });
}

async function persistComparisonSnapshot(snapshot: ReturnType<typeof comparisonSnapshot>, profileId = comparisonProfileId || state.currentProfile, revision = comparisonPersistenceRevision) {
  if (!snapshot?.runs?.length) return;
  try {
    await setLocalNutritionComparison(profileId, snapshot);
    if (profileId !== state.currentProfile || (comparisonProfileId && profileId !== comparisonProfileId)) return;
    comparisonSavedAt = snapshot.savedAt;
    if (revision === comparisonPersistenceRevision) comparisonPersistenceDirty = false;
    updateComparisonHistoryBanner();
  } catch (error) {
    showNotification(getErrorMessage(error, 'The last comparison could not be saved on this device.'), 'error');
  }
}

function scheduleComparisonPersistence() {
  if (!comparisonRuns.length) return;
  comparisonPersistenceDirty = true;
  comparisonPersistenceRevision += 1;
  if (comparisonPersistenceTimer) clearTimeout(comparisonPersistenceTimer);
  comparisonPersistenceTimer = setTimeout(() => {
    comparisonPersistenceTimer = 0;
    void persistComparisonSnapshot(comparisonSnapshot(), comparisonProfileId || state.currentProfile, comparisonPersistenceRevision);
  }, 180);
}

function populateManualComparisonReference(reference: ComparisonManualReference | null | undefined) {
  document.querySelectorAll('[data-nutrition-reference]').forEach(input => {
    const key = input.getAttribute('data-nutrition-reference') || '';
    if (!key || !(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) return;
    const value = key === 'ingredients' && Array.isArray(reference?.ingredients)
      ? reference.ingredients.join('\n')
      : reference?.[key];
    input.value = value === null || value === undefined ? '' : String(value);
  });
}

export async function restoreNutritionComparison() {
  if (!isDebugMode()) return false;
  const profileId = state.currentProfile;
  const data = state.importedData;
  const executionId = comparisonExecutionId;
  let snapshot: StoredComparisonSnapshotReader | null;
  try { snapshot = await getLocalNutritionComparison(profileId) as StoredComparisonSnapshotReader | null; }
  catch { return false; }
  if (profileId !== state.currentProfile || data !== state.importedData || executionId !== comparisonExecutionId) return false;
  if (snapshot?.version !== 1 || !Array.isArray(snapshot.runs) || !snapshot.runs.length) return false;
  comparisonRuns = (snapshot.runs as (StoredComparisonRunReader | null | undefined)[]).slice(0, 4).flatMap(run => {
    const provider = String(run?.route?.provider || '');
    const model = String(run?.route?.model || '');
    const agent = typeof run?.route?.agent === 'string' && run.route.agent ? run.route.agent : undefined;
    const target = typeof run?.route?.target === 'string' && run.route.target ? run.route.target : undefined;
    if (!provider || !model || (run?.result && !run.result?.analysis)) return [];
    return [{
      route: { provider, model, ...(agent ? { agent } : {}), ...(target ? { target } : {}) },
      providerLabel: String(run?.providerLabel || provider).slice(0, 120),
      modelLabel: String(run?.modelLabel || model).slice(0, 160),
      status: run?.result ? 'complete' : 'error',
      result: run?.result ? { ...run.result, image: null, images: [] } : null,
      error: String(run?.error || '').slice(0, 1000),
      durationMs: Math.max(0, Number(run?.durationMs) || 0),
    }];
  });
  if (!comparisonRuns.length) return false;
  comparisonManualReference = snapshot.manualReference && typeof snapshot.manualReference === 'object'
    ? snapshot.manualReference as ComparisonManualReference
    : {};
  comparisonRunContext = snapshot.runContext && typeof snapshot.runContext === 'object' ? snapshot.runContext as ComparisonRunContext : null;
  comparisonReferenceRunIndex = Number.isInteger(snapshot.referenceRunIndex)
    && (snapshot.referenceRunIndex as number) >= 0 && (snapshot.referenceRunIndex as number) < comparisonRuns.length
    ? (snapshot.referenceRunIndex as number)
    : null;
  comparisonSavedAt = String(snapshot.savedAt || '');
  comparisonIsRestored = true;
  comparisonProfileId = profileId;
  comparisonPersistenceDirty = false;
  comparisonPersistenceRevision = 0;
  populateManualComparisonReference(comparisonManualReference);
  renderComparisonResults();
  updateComparisonControls();
  updateComparisonHistoryBanner();
  return true;
}

export async function clearSavedNutritionComparison() {
  if (comparisonPersistenceTimer) clearTimeout(comparisonPersistenceTimer);
  comparisonPersistenceTimer = 0;
  const profileId = comparisonProfileId || state.currentProfile;
  const executionId = comparisonExecutionId;
  const runs = comparisonRuns;
  await setLocalNutritionComparison(profileId, null);
  if (profileId !== state.currentProfile || executionId !== comparisonExecutionId || runs !== comparisonRuns) return;
  comparisonPersistenceDirty = false;
  resetNutritionComparison();
  populateManualComparisonReference({});
  renderComparisonResults();
  updateComparisonControls();
  updateComparisonHistoryBanner();
  showNotification('Saved meal comparison cleared.', 'info');
}

function comparisonReferenceFromAnalysis(analysis: unknown) {
  const reference: ComparisonManualReference = {
    mealName: (analysis as ComparisonReferenceAnalysisReader | null | undefined)?.mealName || '',
    ingredients: ((analysis as ComparisonReferenceAnalysisReader | null | undefined)?.components || []).map(item => item?.name).filter(Boolean),
    totalWeightG: (comparisonTotalWeight as (analysis: unknown) => ReturnType<typeof comparisonTotalWeight>)(analysis),
  };
  for (const field of NUTRIENT_DEFINITIONS) reference[field.key] = (analysis as ComparisonReferenceAnalysisReader | null | undefined)?.nutrients?.[field.key];
  return reference;
}

function selectedComparisonReferenceRun() {
  if (!Number.isInteger(comparisonReferenceRunIndex)) return null;
  const run = comparisonRuns[comparisonReferenceRunIndex!];
  return run?.result?.analysis ? run : null;
}

function currentComparisonReference() {
  const selected = selectedComparisonReferenceRun();
  return selected ? comparisonReferenceFromAnalysis(selected.result!.analysis) : manualComparisonReference();
}

function comparisonIsForeign(profileId = comparisonProfileId) {
  if (profileId && profileId === state.currentProfile) return false;
  resetNutritionComparison();
  showNotification('This benchmark belongs to another profile and was discarded.', 'info');
  return true;
}
function renderComparisonResults() {
  (renderNutritionComparisonResults as (options: ComparisonResultsReaderOptions) => ReturnType<typeof renderNutritionComparisonResults>)({
    runs: comparisonRuns,
    reference: currentComparisonReference(),
    referenceRun: selectedComparisonReferenceRun(),
    referenceRunIndex: comparisonReferenceRunIndex,
    isRestored: comparisonIsRestored,
  });
}

export function setComparisonReference(index: number) {
  if (comparisonRuns.length && comparisonIsForeign()) return;
  const run = comparisonRuns[index];
  if (!run?.result?.analysis) return;
  comparisonReferenceRunIndex = index;
  renderComparisonResults();
  scheduleComparisonPersistence();
}

export function clearComparisonReference() {
  if (comparisonRuns.length && comparisonIsForeign()) return;
  comparisonReferenceRunIndex = null;
  renderComparisonResults();
  scheduleComparisonPersistence();
}

export function updateComparisonControls() {
  const button = (document.getElementById('nutrition-run-comparison') as HTMLButtonElement | null);
  if (!button) return;
  const selectedModels = selectedComparisonModels();
  const selectedCount = selectedModels.length;
  const existing = existingComparisonRouteKeys();
  const pendingModels = selectedModels.filter(model => !existing.has(comparisonRouteKey(model.provider, model.model, (model as { agent?: unknown }).agent, (model as { target?: unknown }).target)));
  const reusableRun = comparisonRuns.length > 0 && !comparisonIsRestored && comparisonPreparedPhotos.length > 0 && !!comparisonRunContext;
  const appendRequested = reusableRun && pendingModels.length > 0;
  const availableSlots = Math.max(0, 4 - comparisonRuns.length);
  const hasPhotos = comparisonDeps.hasPhotos() || comparisonPreparedPhotos.length > 0;
  const benchmarkPhotoInput = (document.getElementById('nutrition-benchmark-photo-input') as HTMLInputElement | null);
  const clearBenchmarkPhotos = (document.querySelector('[data-nutrition-action="clear-benchmark-photos"]') as HTMLButtonElement | null);
  if (benchmarkPhotoInput) benchmarkPhotoInput.disabled = comparisonRunning;
  if (clearBenchmarkPhotos) clearBenchmarkPhotos.disabled = comparisonRunning;
  const limit = document.getElementById('nutrition-comparison-model-limit');
  document.querySelectorAll('[data-nutrition-comparison-model]').forEach(input => {
    if (input instanceof HTMLInputElement) input.disabled = comparisonRunning;
    const row = input.closest('.nutrition-comparison-model');
    const benchmarked = existing.has((input as HTMLInputElement).value);
    row?.classList.toggle('is-benchmarked', benchmarked);
    row?.classList.toggle('is-selected', (input as HTMLInputElement).checked);
    const note = row?.querySelector('[data-nutrition-benchmarked]');
    if (note instanceof HTMLElement) note.hidden = !benchmarked;
  });
  if (limit) limit.textContent = comparisonRuns.length
    ? `${selectedCount} selected · ${comparisonRuns.length} of 4 results`
    : `${selectedCount} of 4 selected`;
  if (comparisonRunning) {
    button.disabled = true;
    button.textContent = 'Comparison running…';
  } else if (appendRequested) {
    button.disabled = pendingModels.length > availableSlots;
    button.textContent = pendingModels.length > availableSlots
      ? `Remove ${pendingModels.length - availableSlots} result${pendingModels.length - availableSlots === 1 ? '' : 's'} to add selected models`
      : comparisonReplacementPending && pendingModels.length === 1
        ? 'Run replacement model'
        : `Add ${pendingModels.length} model result${pendingModels.length === 1 ? '' : 's'}`;
  } else {
    button.disabled = selectedCount < 2 || selectedCount > 4 || !hasPhotos;
    button.textContent = selectedCount >= 2
      ? `${comparisonRuns.length ? comparisonIsRestored ? 'Run fresh comparison with' : 'Rerun' : 'Run'} ${selectedCount} model${selectedCount === 1 ? '' : 's'}`
      : 'Choose at least 2 models';
  }
}

function setComparisonProgress(completed: number, total: number, label: unknown, state = 'running') {
  const area = document.getElementById('nutrition-comparison-progress');
  if (!area) return;
  area.hidden = false;
  area.className = `nutrition-analysis-progress is-${state}`;
  area.innerHTML = renderBenchmarkStatus({ view: projectNutritionComparisonProgress(completed, total, label, state) });
}

export function mountNutritionComparison() {
  if (!isDebugMode()) return false;
  void hydrateNutritionLocalAICatalog({ includeConfigured: true });
  refreshComparisonModelPicker();
  if (comparisonRuns.length || comparisonSelectedModelValues.length) {
    const selected = comparisonSelectedModelValues.length
      ? new Set(comparisonSelectedModelValues)
      : existingComparisonRouteKeys();
    document.querySelectorAll('[data-nutrition-comparison-model]').forEach(input => {
      if (input instanceof HTMLInputElement) input.checked = selected.has(input.value);
    });
  }
  populateManualComparisonReference(comparisonManualReference);
  renderComparisonResults();
  updateComparisonControls();
  updateComparisonHistoryBanner();
  if (comparisonRunning) {
    const completed = comparisonRuns.filter(run => run.status !== 'running').length;
    setComparisonProgress(completed, comparisonRuns.length, 'Benchmark continues in the background…');
  }
  return true;
}

export function rememberNutritionComparisonWorkspace() {
  const picker = document.querySelector('.nutrition-comparison-model-picker');
  if (!picker) return;
  const search = picker.querySelector('[data-nutrition-comparison-search]');
  if (search instanceof HTMLInputElement) comparisonModelQuery = search.value;
  comparisonSelectedModelValues = Array.from(picker.querySelectorAll('[data-nutrition-comparison-model]:checked'))
    .map(input => (input as HTMLInputElement).value)
    .slice(0, 4);
  comparisonManualReference = readManualComparisonReference();
}

function createComparisonRun(model: ComparisonModel): ComparisonRun {
  const raw = model as { agent?: unknown; target?: unknown };
  const agent = typeof raw.agent === 'string' && raw.agent ? raw.agent : undefined;
  const target = typeof raw.target === 'string' && raw.target ? raw.target : undefined;
  return {
    route: { provider: model.provider, model: model.model, ...(agent ? { agent } : {}), ...(target ? { target } : {}) },
    providerLabel: model.providerDisplay,
    modelLabel: model.modelDisplay,
    status: 'running', result: null, error: '', durationMs: 0,
  };
}

function startComparisonRunRequest(run: ComparisonRun) {
  const controller = comparisonDeps.startRequest();
  comparisonRunControllers.set(run, controller);
  return controller;
}

function finishComparisonRunRequest(run: ComparisonRun, controller: AbortController) {
  if (comparisonRunControllers.get(run) !== controller) return;
  comparisonRunControllers.delete(run);
  comparisonDeps.finishRequest(controller);
}

export function cancelComparisonRun(index: number) {
  const run = comparisonRuns[index];
  const controller = comparisonRunControllers.get(run!);
  if (!run || run.status !== 'running' || !controller || controller.signal.aborted) return false;
  run.status = 'cancelled';
  run.error = 'Canceled by user. Other selected models continue running.';
  controller.abort(new DOMException('Canceled by user.', 'AbortError'));
  renderComparisonResults();
  showNotification(`${run.modelLabel} canceled. Other benchmark models will continue.`, 'info');
  return true;
}

async function executeComparisonRun(run: ComparisonRun, files: File[], preparedPhotos: PreparedMealPhoto[], executionId: number, onSettled: () => void) {
  const controller = comparisonRunControllers.get(run!);
  if (!controller) return;
  const startedAt = performance.now();
  try {
    if (controller.signal.aborted || !comparisonDeps.isRequestActive(controller)) {
      run.status = 'cancelled';
      run.error ||= 'Canceled by user.';
      return;
    }
    run.result = await analyzeMealPhoto(files, {
      selection: run.route,
      preparedPhotos,
      includeImages: false,
      ...comparisonRunContext,
      signal: controller.signal,
    });
    if (controller.signal.aborted || !comparisonDeps.isRequestActive(controller)) {
      run.result = null;
      run.status = 'cancelled';
      run.error ||= 'Canceled by user.';
    } else {
      run.status = 'complete';
    }
  } catch (error) {
    if (controller.signal.aborted || !comparisonDeps.isRequestActive(controller)) {
      run.status = 'cancelled';
      run.error ||= 'Canceled by user.';
    } else {
      run.status = 'error';
      run.error = getErrorMessage(error, 'This model could not return a usable estimate.');
    }
  } finally {
    run.durationMs = Math.round(performance.now() - startedAt);
    finishComparisonRunRequest(run, controller);
    if (executionId !== comparisonExecutionId) return;
    renderComparisonResults();
    scheduleComparisonPersistence();
    onSettled();
  }
}

async function executeComparisonRuns(runs: ComparisonRun[], files: File[], preparedPhotos: PreparedMealPhoto[], executionId: number) {
  let completed = 0;
  const onSettled = () => {
    completed += 1;
    if (completed < runs.length) setComparisonProgress(completed, runs.length, `${completed} of ${runs.length} models finished…`);
  };
  const execute = (run: ComparisonRun) => executeComparisonRun(run, files, preparedPhotos, executionId, onSettled);
  await Promise.all(runs.map(execute));
}

export async function runModelComparison() {
  if (!isDebugMode() || comparisonRunning) return;
  const selectedModels = selectedComparisonModels();
  const existing = existingComparisonRouteKeys();
  const pendingModels = selectedModels.filter(model => !existing.has(comparisonRouteKey(model.provider, model.model, (model as { agent?: unknown }).agent, (model as { target?: unknown }).target)));
  const append = comparisonRuns.length > 0 && !comparisonIsRestored && comparisonPreparedPhotos.length > 0 && !!comparisonRunContext && pendingModels.length > 0;
  const models = append ? pendingModels : selectedModels;
  const profileId = state.currentProfile;
  const data = state.importedData;
  const preparationId = comparisonExecutionId;
  const files = await comparisonDeps.analysisFiles();
  if (comparisonRunning || preparationId !== comparisonExecutionId || profileId !== state.currentProfile || data !== state.importedData) return;
  if ((!append && (models.length < 2 || models.length > 4)) || (append && comparisonRuns.length + models.length > 4)) {
    showNotification(append ? 'Remove a result before adding another model.' : 'Choose between two and four vision models.', 'info');
    return;
  }
  if (!files.length && !comparisonPreparedPhotos.length) {
    showNotification('Choose a meal or label photo before comparing models.', 'info');
    return;
  }
  comparisonRunning = true;
  const executionId = ++comparisonExecutionId;
  comparisonProfileId = state.currentProfile;
  if (!append) {
    comparisonRuns = [];
    comparisonSharedImages = [];
    comparisonPreparedPhotos = [];
    comparisonRunContext = null;
    comparisonReferenceRunIndex = null;
    comparisonIsRestored = false;
  }
  comparisonReplacementPending = false;
  const comparisonReturn = document.getElementById('nutrition-comparison-return');
  if (comparisonReturn) comparisonReturn.hidden = true;
  const batchRuns = models.map(createComparisonRun);
  comparisonRuns.push(...batchRuns);
  batchRuns.forEach(startComparisonRunRequest);
  renderComparisonResults();
  comparisonDeps.updateCorrectionState();
  updateComparisonControls();
  try {
    setComparisonProgress(0, models.length, comparisonPreparedPhotos.length
      ? 'Running selected models in parallel…'
      : 'Preparing one shared photo set…');
    const preparedPhotos = comparisonPreparedPhotos.length ? comparisonPreparedPhotos : await prepareMealPhotos(files);
    if (executionId !== comparisonExecutionId) return;
    if (!comparisonPreparedPhotos.length) comparisonPreparedPhotos = preparedPhotos;
    if (!comparisonSharedImages.length) comparisonSharedImages = mealImagesFromPreparedPhotos(preparedPhotos);
    if (!comparisonRunContext) {
      const consumption = comparisonDeps.getConsumption();
      comparisonRunContext = {
        analysisKind: comparisonDeps.getAnalysisKind(),
        consumedAmount: consumption.amount,
        consumedUnit: consumption.unit,
        userContext: comparisonDeps.getUserContext(),
      };
    }
    setComparisonProgress(0, models.length, `Running ${models.length} model${models.length === 1 ? '' : 's'} in parallel…`);
    await executeComparisonRuns(batchRuns, files, preparedPhotos, executionId);
    if (executionId === comparisonExecutionId) {
      const failed = batchRuns.filter(run => !run.result).length;
      setComparisonProgress(models.length, models.length, failed
        ? `${failed} model${failed === 1 ? '' : 's'} need${failed === 1 ? 's' : ''} retry`
        : 'Comparison ready', failed ? 'partial' : 'success');
    }
  } catch (error) {
    if (executionId === comparisonExecutionId) {
      batchRuns.forEach(run => {
        if (run.status !== 'running') return;
        run.status = 'error';
        run.error = getErrorMessage(error, 'The comparison could not start.');
      });
      renderComparisonResults();
      setComparisonProgress(0, models.length, getErrorMessage(error, 'The comparison could not start.'), 'error');
    }
  } finally {
    for (const run of batchRuns) {
      const controller = comparisonRunControllers.get(run!);
      if (!controller) continue;
      if (!controller.signal.aborted) controller.abort(new DOMException('Comparison stopped.', 'AbortError'));
      finishComparisonRunRequest(run, controller);
    }
    if (executionId === comparisonExecutionId) {
      comparisonRunning = false;
      comparisonDeps.updateCorrectionState();
      updateComparisonControls();
      scheduleComparisonPersistence();
    }
  }
}

export async function retryComparisonRun(index: number) {
  if (!isDebugMode() || comparisonRunning) return;
  if (comparisonRuns.length && comparisonIsForeign()) return;
  const run = comparisonRuns[index];
  if (comparisonIsRestored || !run || !['error', 'cancelled'].includes(run.status) || run.result || !comparisonPreparedPhotos.length || !comparisonRunContext) {
    showNotification('This model run cannot be retried from the current comparison.', 'info');
    return;
  }
  comparisonRunning = true;
  const executionId = ++comparisonExecutionId;
  run.status = 'running';
  run.error = '';
  run.result = null;
  startComparisonRunRequest(run);
  renderComparisonResults();
  comparisonDeps.updateCorrectionState();
  updateComparisonControls();
  setComparisonProgress(0, 1, `Retrying ${run.modelLabel}…`);
  try {
    await executeComparisonRun(run, [], comparisonPreparedPhotos, executionId, () => {});
    if (executionId === comparisonExecutionId) {
      setComparisonProgress(1, 1, run.status === 'complete'
        ? `${run.modelLabel} retry complete`
        : `${run.modelLabel} ${run.status === 'cancelled' ? 'retry canceled' : 'still could not finish'}`,
      run.status === 'complete' ? 'success' : 'partial');
    }
  } finally {
    const controller = comparisonRunControllers.get(run!);
    if (controller) finishComparisonRunRequest(run, controller);
    if (executionId === comparisonExecutionId) {
      comparisonRunning = false;
      comparisonDeps.updateCorrectionState();
      updateComparisonControls();
    }
  }
}

export function removeComparisonRun(index: number, { quiet = false } = {}) {
  if (comparisonRuns.length && comparisonIsForeign()) return false;
  if (comparisonRunning) {
    showNotification('Wait for the active comparison requests to finish before removing a result.', 'info');
    return false;
  }
  const removed = comparisonRuns[index];
  if (!removed) return false;
  comparisonRuns.splice(index, 1);
  if (comparisonReferenceRunIndex === index) comparisonReferenceRunIndex = null;
  else if (Number.isInteger(comparisonReferenceRunIndex) && comparisonReferenceRunIndex! > index) comparisonReferenceRunIndex! -= 1;
  const routeKey = comparisonRouteKey(removed.route?.provider, removed.route?.model, removed.route?.agent, removed.route?.target);
  document.querySelectorAll('[data-nutrition-comparison-model]').forEach(input => {
    if ((input as HTMLInputElement).value === routeKey) (input as HTMLInputElement).checked = false;
  });
  comparisonIsRestored = false;
  renderComparisonResults();
  updateComparisonControls();
  updateComparisonHistoryBanner();
  if (comparisonRuns.length) {
    scheduleComparisonPersistence();
  } else {
    if (comparisonPersistenceTimer) clearTimeout(comparisonPersistenceTimer);
    comparisonPersistenceTimer = 0;
    comparisonPersistenceDirty = false;
    comparisonPersistenceRevision += 1;
    comparisonSavedAt = '';
    void setLocalNutritionComparison(comparisonProfileId || state.currentProfile, null);
  }
  if (!quiet) showNotification(`${removed.modelLabel} removed. Select another model to fill the open result slot.`, 'info');
  return true;
}

export function replaceComparisonRun(index: number) {
  if (!removeComparisonRun(index, { quiet: true })) return false;
  comparisonReplacementPending = true;
  updateComparisonControls();
  const picker = document.querySelector('.nutrition-comparison-model-picker');
  picker?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const search = (picker?.querySelector('[data-nutrition-comparison-search]') as HTMLInputElement | null);
  search?.focus({ preventScroll: true });
  const progress = document.getElementById('nutrition-comparison-progress');
  if (progress) {
    progress.hidden = false;
    progress.className = 'nutrition-analysis-progress is-partial';
    progress.innerHTML = renderBenchmarkStatus({ view: { kind: 'progress', state: 'partial', label: 'Choose a replacement model', detail: 'Only the new model will run', percent: null } });
  }
  showNotification('Failed result removed. Choose another model, then run the replacement.', 'info');
  return true;
}

export async function useComparisonEstimate(index: number) {
  const profileId = comparisonProfileId;
  if (comparisonIsForeign(profileId)) return;
  const run = comparisonRuns[index];
  if (!run?.result?.analysis) return;
  const result = {
    ...run.result,
    image: comparisonSharedImages[0] || null,
    images: comparisonSharedImages,
  };
  const executionId = comparisonExecutionId;
  const data = state.importedData;
  await comparisonDeps.beforeApplyAnalysis();
  if (executionId !== comparisonExecutionId || data !== state.importedData || !comparisonRuns.includes(run)) return;
  if (comparisonIsForeign(profileId)) return;
  comparisonDeps.applyAnalysis(result, { quiet: true });
  comparisonDeps.setStatus(`${run.modelLabel} estimate loaded. Review it and choose a meal occasion before saving.`, 'success');
  const returnBar = document.getElementById('nutrition-comparison-return');
  const returnCopy = document.getElementById('nutrition-comparison-return-copy');
  if (returnBar) returnBar.hidden = false;
  if (returnCopy) returnCopy.textContent = `${run.modelLabel} loaded from the benchmark.`;
  exitComparisonPresentation();
  document.querySelector('.nutrition-review-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
