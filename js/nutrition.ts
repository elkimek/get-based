import { registerNutritionEditorDelegates } from './nutrition-widget-runtime.js';
import { renderHTML as renderMealPhoto } from './components/NutritionMealPhoto.svelte.html.js';
import { state } from './state.js';
import { buildNutritionTargetsView, buildNutritionFluidView, buildMealEntryTiming } from './nutrition-entry-model.js';
import { captureNutritionEditorRestore, captureNutritionMealSaveOwner, prepareNutritionEntryOpen, mountNutritionEntry } from './nutrition-entry-view.js';
import type { ComponentOperations, SourceOperations, AnalysisOperations, MealOperations, ImageOperations, NutritionEditorOptions, RequestLifecycleReader } from '../types/nutrition-controller.js';
import { PHOTO_NUTRIENT_KEYS } from './nutrition-analysis.js';
import { deleteActiveProfileMeal, getActiveProfileMeal } from './nutrition-store.js';
import { normalizeNutritionComponent, recalculateMealFromComponents, updateComponentQuantity } from './nutrition-food-data.js';
import { persistedNutritionComponents, photoEstimateNutrientAllowlist, photoEstimateNutrientBasis, preserveMealSourceExtensions } from './nutrition-photo-provenance.js';
import { openModalOverlay } from './modal-lifecycle.js';
import { showConfirmDialog, showNotification } from './utils.js';
import { getErrorMessage } from './caught-error.js';
import { cancelComparisonRun, clearComparisonReference, clearSavedNutritionComparison, configureNutritionComparisonUI, filterNutritionComparisonModels, isNutritionComparisonRunning, refreshComparisonModelPicker, rememberNutritionComparisonWorkspace, removeComparisonRun, replaceComparisonRun, resetNutritionComparison, restoreNutritionComparison, retryComparisonRun, runModelComparison, setComparisonReference, toggleComparisonPresentation, updateComparisonControls, useComparisonEstimate, useManualComparisonReference } from './nutrition-comparison-ui.js';
import { analysisInputsDirty, applyAnalysis, clearAnalyzedFields, componentCorrectionContext, componentPortionNeedsReanalysis, configureNutritionReviewUI, consumptionKey, currentKnownDetails, currentMealName, findInvalidEditorNumberInput, finishAnalysisProgress, focusMobileNutritionReview, isAnalysisProgressRunning, isPhotoEstimate, labelConsumption, mealNameCorrectionIsDirty, normalizeKnownDetails, normalizeMealName, removeComponentPortionBaseline, renderEditableComponents, renderFuelOverlapPreview, renderNutrientEstimateSummary, renderReviewEvidence, resetAnalysisProgress, setAnalysisKind, setStatus, startAnalysisProgress, updateAnalysisProgress, updateCorrectionState } from './nutrition-review-ui.js';
import { ALL_REVIEW_FIELDS, MEAL_TYPES, hasFiniteNumber, mealLocalDateTime, mealImages, renderStoredPhotoPreview, renderMealModelControl, renderNutritionEditor, renderNutritionFuelWidget, renderNutritionWidget, refreshNutritionWidgets as refreshWidget, setElementValue } from './nutrition-render.js';
import { hydrateNutritionLocalAICatalog } from './nutrition-ai-settings.js';
import { changeNativeMealRoute } from './nutrition-ai-route-commands.js';
import { discardSuspendedNutritionEditor, enhanceNutritionEditorNavigation, hasSuspendedNutritionEditor, setManualEntryMode, suspendNutritionEditor, suspendedNutritionEditorHasDraft } from './nutrition-editor-navigation.js';
import { askAIAboutNutritionHistory, getNutritionHistoryRange, getNutritionHistoryView, openNutritionHistory, openNutritionHistoryView, showMoreNutritionHistoryMeals, updateNutritionHistoryFilters } from './nutrition-history.js';
import { clearMealResponse, configureNutritionEntryForms, openMealDetail, saveFluidLog, saveMealResponse, saveNutritionTargets, saveNativeNutritionEditorMeal, appendNativeMealReferencePhotos, chooseNativeMealReferencePhotos, updateFluidLogControls } from './nutrition-entry-forms.js';
import { closeNutritionEditor as closeEditor, configureNutritionModalController, handleNutritionEditorKeydown as handleNutritionKeydown, openNutritionAISettings, requestCloseNutritionEditor as requestCloseEditor, requestNutritionEditorNavigation } from './nutrition-modal-controller.js';
import { clearNutritionBenchmarkPhotos, configureNutritionBenchmarkWorkspace, handleNutritionBenchmarkPhotoSelection, hasNutritionBenchmarkSource, nutritionBenchmarkAnalysisFiles, nutritionBenchmarkContext, nutritionBenchmarkHasPhotos, openNutritionBenchmark, resetNutritionBenchmarkWorkspace, restoreNutritionMealEntry } from './nutrition-benchmark-workspace.js';
import { beginNutritionBackgroundSession, cancelNutritionMealAnalysis, configureNutritionRequestLifecycle, finishNutritionComparisonRequest, isNutritionBackgroundSession, isNutritionComparisonRequestActive, resetNutritionRequestLifecycle, resumeNutritionBackgroundSession, runNutritionMealAnalysis, startNutritionComparisonRequest } from './nutrition-request-lifecycle.js';
export { deleteNutritionDB } from './nutrition-store.js';
export { openNutritionHistory, openNutritionHistoryView, renderNutritionFuelWidget, renderNutritionWidget };
export {projectNutritionWidget, projectNutritionFuelWidget} from './nutrition-render.js';
const ACTION_ATTR = 'data-nutrition-action';
let delegatesInstalled = false;
let previewUrls: string[] = [];
let pendingAnalysis: AnalysisOperations | null = null;
 let lastAnalyzedMealName: unknown = '';
 let lastAnalyzedKind: unknown = 'meal-photo';
let lastAnalyzedConsumption = '';
let lastAnalyzedContext = '';
 let analysisKind: 'meal-photo' | 'nutrition-label' = 'meal-photo';
let componentIdentityDirty = false;
let analyzedComponentIdentityBaseline: string[] = [];
let editingMealId: unknown = '';
let editingOriginalMeal: MealOperations | null = null;
let editingSaveOwner: ReturnType<typeof captureNutritionMealSaveOwner> | null = null;
let editingResponseCheckIn: unknown = null;
let reusedMealId: unknown = '';
let editorDetailReturnTo = 'history';
let existingImages: ImageOperations[] = [];
const userEditedNutrients = new Set<unknown>();
const userEditedComponentIdentities = new Set<unknown>();
function clearPreviewUrl() { for (const url of previewUrls) URL.revokeObjectURL(url); previewUrls = []; }
function resetEditorState() {
  discardSuspendedNutritionEditor(); resetNutritionRequestLifecycle(); resetAnalysisProgress();
  pendingAnalysis = null; lastAnalyzedMealName = ''; lastAnalyzedKind = 'meal-photo'; lastAnalyzedConsumption = ''; lastAnalyzedContext = '';
  analysisKind = 'meal-photo'; resetNutritionComparison(); componentIdentityDirty = false; analyzedComponentIdentityBaseline = [];
  editingMealId = ''; editingOriginalMeal = null; editingSaveOwner = null; editingResponseCheckIn = null;
  reusedMealId = ''; editorDetailReturnTo = 'history'; existingImages = [];
  resetNutritionBenchmarkWorkspace(); userEditedNutrients.clear(); userEditedComponentIdentities.clear(); clearPreviewUrl();
}
function populateEditorFromMeal(meal: MealOperations, reuse = false) {
  const sourceKind = meal?.source?.kind || 'manual';
  const manualSource = sourceKind === 'manual' || sourceKind === 'reused-meal' || sourceKind === 'barcode-database';
  analysisKind = sourceKind === 'ai-label-scan' ? 'nutrition-label' : 'meal-photo';
  setAnalysisKind(analysisKind);
  if (manualSource) setManualEntryMode({ focus: false });
  existingImages = reuse ? [] : mealImages(meal) as ImageOperations[];
  editingResponseCheckIn = reuse ? null : (meal?.responseCheckIn || null);
  pendingAnalysis = {
    analysis: {
      mealName: meal.name || 'Meal',
      nutrients: { ...(meal.nutrients || {}) },
      components: (meal.components || []).map(normalizeNutritionComponent),
      confidence: meal.confidence ?? null,
      assumptions: [...(meal.assumptions || [])],
      warnings: [...(meal.warnings || [])],
      label: meal.source?.label || null,
    },
    image: existingImages[0] || null,
    images: existingImages,
    source: { ...(meal.source || { kind: 'manual' }) },
  };
  lastAnalyzedMealName = meal.name || 'Meal';
  lastAnalyzedKind = analysisKind;
  const label = meal.source?.label;
  if (label?.consumedAmount) setElementValue('nutrition-consumed-amount', label.consumedAmount);
  if (label?.consumedUnit) {
    const unit = String(label.consumedUnit);
    setElementValue('nutrition-consumed-unit', ['g', 'ml', 'packages'].includes(unit) ? unit : 'servings');
  }
  lastAnalyzedConsumption = consumptionKey(analysisKind);
  const knownDetails = meal.analysisContext || meal.source?.review?.userContext || '';
  setElementValue('nutrition-known-details', knownDetails);
  lastAnalyzedContext = normalizeKnownDetails(knownDetails);
  for (const key of meal.source?.review?.editedNutrients || []) userEditedNutrients.add(key);
  for (const name of meal.source?.review?.editedComponentIdentities || []) userEditedComponentIdentities.add(name);
  applyAnalysis(pendingAnalysis, { quiet: true });
  setElementValue('nutrition-meal-type', meal.mealType || '');
  setElementValue('nutrition-eaten-at', mealLocalDateTime(meal, reuse));
  setElementValue('nutrition-note', meal.note || '');
  if (existingImages.length) renderStoredPhotoPreview(existingImages);
  if (reuse) setStatus('Reviewed values copied. Adjust the time, occasion, or portions before saving.', 'success');
  else setStatus('Editing the stored record. Changes remain local until you save.', 'success');
  updateCorrectionState();
}
export async function openNutritionEditor(options: NutritionEditorOptions = {}, isCurrent: () => boolean = () => true) {
  const pending = await prepareNutritionEntryOpen(isCurrent);
  if (!pending) return false;
  const { modal, overlay } = pending;
  if (resumeNutritionBackgroundSession(modal, overlay)) {
    if (!modal.classList.contains('nutrition-benchmark-modal')) editingSaveOwner = captureNutritionMealSaveOwner(modal, overlay);
    return true;
  }
  void hydrateNutritionLocalAICatalog();
  resetEditorState();
  const seedMeal = (options?.seedMeal || null) as MealOperations | null;
  if (seedMeal && options?.mode === 'edit') {
    editingMealId = seedMeal.id || '';
    editingOriginalMeal = structuredClone(seedMeal);
  } else if (seedMeal && options?.mode === 'reuse') {
    reusedMealId = seedMeal.id || '';
  }
  editorDetailReturnTo = options?.returnMealOrigin === 'editor' ? 'editor' : 'history';
  modal.innerHTML = renderNutritionEditor([], {
    editingMealId,
    reusedMealId,
    returnTo: options?.returnTo || '',
    returnMealId: options?.returnMealId || '',
    returnMealOrigin: editorDetailReturnTo,
  });
  modal.scrollTop = 0;
  modal.classList.remove('nutrition-targets-modal', 'nutrition-fluid-modal', 'nutrition-history-modal', 'nutrition-manual-mode');
  modal.classList.add('nutrition-modal');
  modal.setAttribute('aria-labelledby', 'nutrition-editor-heading'); modal.removeAttribute('aria-label');
  const manualDefault = !seedMeal &&  (document.getElementById('nutrition-analyze-btn') as HTMLButtonElement | null)?.disabled === true;
  enhanceNutritionEditorNavigation(modal, { manualDefault });
  overlay.setAttribute('data-modal-dismiss-protected', '');
  renderEditableComponents([]);
  const restored = captureNutritionEditorRestore(modal, overlay);
  try {
    await restoreNutritionComparison();
  } catch (error) {
    if (restored() && isCurrent()) throw error;
    return false;
  }
  if (!restored() || !isCurrent()) return false;
  if (seedMeal) populateEditorFromMeal(seedMeal, options?.mode === 'reuse');
  else updateCorrectionState();
  openModalOverlay(overlay, { initialFocus: manualDefault ? '#nutrition-meal-name' : '#nutrition-photo-input', focusDelay: 30 });
  editingSaveOwner = captureNutritionMealSaveOwner(modal, overlay);
  return true;
}
export async function openNutritionTargets(options: Pick<NutritionEditorOptions, 'returnTo'> = {}, isCurrent: () => boolean = () => true) {
  if (isNutritionBackgroundSession()) {
    showNotification('Return to the background meal request before opening Nutrition setup.', 'info');
    return false;
  }
  const pending = await prepareNutritionEntryOpen(isCurrent);
  if (!pending) return false;
  const { modal, overlay } = pending;
  if (!hasSuspendedNutritionEditor()) resetEditorState();
  const returnTo = options?.returnTo === 'history' ? 'history' : '';
  const current = mountNutritionEntry(modal, overlay, buildNutritionTargetsView(state.importedData, { returnTo }), returnToNutritionHistory);
  modal.scrollTop = 0;
  modal.classList.remove('nutrition-fluid-modal', 'nutrition-history-modal', 'nutrition-manual-mode');
  modal.classList.add('nutrition-modal', 'nutrition-targets-modal');
  if (hasSuspendedNutritionEditor()) overlay.setAttribute('data-modal-dismiss-protected', '');
  else overlay.removeAttribute('data-modal-dismiss-protected');
  openModalOverlay(overlay, { autoFocus: false });
  setTimeout(() => { if (current() && !modal.contains(document.activeElement)) modal.querySelector<HTMLElement>('#nutrition-target-settings')?.focus({ preventScroll: true }); }, 30);
  return true;
}
export async function openFluidLog(isCurrent: () => boolean = () => true) {
  if (isNutritionBackgroundSession()) {
    showNotification('Return to the background meal request before opening the drink logger.', 'info');
    return false;
  }
  if (suspendedNutritionEditorHasDraft() && !await showConfirmDialog('Open the drink logger and discard the meal entry you left open?', { confirmLabel: 'Log drink', cancelLabel: 'Keep meal entry', ariaLabel: 'Replace open meal entry' })) return false;
  const pending = await prepareNutritionEntryOpen(isCurrent);
  if (!pending) return false;
  const { modal, overlay } = pending;
  resetEditorState();
  const current = mountNutritionEntry(modal, overlay, buildNutritionFluidView(), returnToNutritionHistory);
  modal.scrollTop = 0;
  modal.classList.remove('nutrition-targets-modal', 'nutrition-history-modal', 'nutrition-manual-mode');
  modal.classList.add('nutrition-modal', 'nutrition-fluid-modal');
  overlay.removeAttribute('data-modal-dismiss-protected');
  openModalOverlay(overlay, { autoFocus: false });
  setTimeout(() => { if (current() && !modal.contains(document.activeElement)) modal.querySelector<HTMLElement>('#nutrition-fluid-amount')?.focus({ preventScroll: true }); }, 30);
  return true;
}
async function openMealEditor(id: string, mode: string, origin = 'history') {
  if (suspendedNutritionEditorHasDraft() && !await showConfirmDialog(
    `Opening this meal to ${mode === 'reuse' ? 'log it again' : 'edit it'} will replace the meal entry you left open. Continue?`,
    { confirmLabel: mode === 'reuse' ? 'Log this meal again' : 'Edit this meal', cancelLabel: 'Keep meal entry', ariaLabel: 'Replace open meal entry' },
  )) return false;
  let meal: Awaited<ReturnType<typeof getActiveProfileMeal>>;
  try { meal = await getActiveProfileMeal(id); }
  catch (error) {
    showNotification(getErrorMessage(error, 'This stored meal could not be read.'), 'error');
    return false;
  }
  if (!meal) {
    showNotification('That meal is no longer available on this device.', 'error');
    return false;
  }
  return openNutritionEditor({ seedMeal: meal, mode, returnTo: 'detail', returnMealId: id, returnMealOrigin: origin });
}
async function browseMealsFromEditor() {
  if (isAnalysisProgressRunning()) {
    showNotification('Meal analysis is still running. Wait for it to finish before browsing saved meals.', 'info');
    return false;
  }
  if (!suspendNutritionEditor()) return openNutritionHistory();
  const opened = await openNutritionHistory(getNutritionHistoryRange(), { view: 'meals', returnTo: 'editor' });
  if (!opened) restoreNutritionMealEntry();
  return opened;
}
async function openNewMealFromHistory() {
  if (suspendedNutritionEditorHasDraft() && !await showConfirmDialog(
    'Start a new meal and discard the meal entry you left open?',
    { confirmLabel: 'Start new meal', cancelLabel: 'Return to meal entry', ariaLabel: 'Replace open meal entry' },
  )) return false;
  return openNutritionEditor({ returnTo: 'history' });
}
async function returnToNutritionHistory() {
  const modal = document.getElementById('detail-modal');
  const overlay = document.getElementById('modal-overlay');
  const navigate = () => openNutritionHistory(getNutritionHistoryRange(), { view: getNutritionHistoryView() });
  if (modal?.classList.contains('nutrition-targets-modal') || !overlay?.hasAttribute('data-modal-dismiss-protected')) return navigate();
  return requestNutritionEditorNavigation(navigate, {
    message: 'Return to Meals & Nutrition and discard this unsaved meal draft?',
    confirmLabel: 'Return to meals',
    ariaLabel: 'Discard meal draft and return to meals',
  });
}
function returnToMealDetail(id: string, origin: string) {
  return requestNutritionEditorNavigation(() => openMealDetail(id, { returnTo: origin }), {
    message: 'Return to the saved meal details and discard these unsaved changes?',
    confirmLabel: 'Return to details',
    ariaLabel: 'Discard meal changes and return to details',
  });
}
async function saveTargetsAndContinue(returnTo: string) {
  const saved = await saveNutritionTargets({ closeOnSave: returnTo !== 'history' });
  if (saved && returnTo === 'history') await openNutritionHistory(getNutritionHistoryRange(), { view: getNutritionHistoryView() });
}
function selectedPhotos() { return Array.from((document.getElementById('nutrition-photo-input') as HTMLInputElement | null)?.files || []).slice(0, 4); }

configureNutritionBenchmarkWorkspace({
  selectedPhotos,
  getExistingImages: () => existingImages,
  getConsumption: labelConsumption,
  getUserContext: currentKnownDetails,
  getAnalysisKind: () => analysisKind,
  isAnalysisRunning: isAnalysisProgressRunning,
  openEditor: openNutritionEditor,
  updateCorrectionState,
  onRestoreEditor: (modal, overlay) => { editingSaveOwner = captureNutritionMealSaveOwner(modal, overlay); },
});
(configureNutritionRequestLifecycle as RequestLifecycleReader)({
  selectedPhotos,
  getExistingImages: () => existingImages,
  getAnalysisKind: () => analysisKind,
  getConsumption: labelConsumption,
  getUserContext: currentKnownDetails,
  getCorrectionContext: componentCorrectionContext,
  applyAnalysis,
  focusReview: focusMobileNutritionReview,
  setStatus,
  startProgress: startAnalysisProgress,
  updateProgress: updateAnalysisProgress,
  finishProgress: finishAnalysisProgress,
  resetProgress: resetAnalysisProgress,
  isAnalysisRunning: isAnalysisProgressRunning,
  isComparisonRunning: isNutritionComparisonRunning,
  hasPendingAnalysis: () => !!pendingAnalysis,
});

configureNutritionReviewUI({
  getPendingAnalysis: () => pendingAnalysis,
  getComponentIdentityDirty: () => componentIdentityDirty,
  getLastAnalyzedMealName: () => lastAnalyzedMealName,
  getLastAnalyzedKind: () => lastAnalyzedKind,
  getLastAnalyzedConsumption: () => lastAnalyzedConsumption,
  getLastAnalyzedContext: () => lastAnalyzedContext,
  getAnalysisKind: () => analysisKind,
  setAnalysisKind: kind => { analysisKind = kind; },
  getEditingMealId: () => editingMealId,
  getReusedMealId: () => reusedMealId,
  getExistingImages: () => existingImages,
  selectedPhotoCount: () => selectedPhotos().length,
  applyResultState: (result, analyzed) => {
    pendingAnalysis = result as AnalysisOperations | null;
    lastAnalyzedMealName = analyzed.mealName;
    lastAnalyzedKind = analyzed.kind;
    lastAnalyzedConsumption = analyzed.consumption;
    lastAnalyzedContext = analyzed.context;
    analyzedComponentIdentityBaseline = ((result as AnalysisOperations | null | undefined)?.analysis?.components || []).map(item => normalizeMealName(item?.name));
    componentIdentityDirty = false;
  },
});
function handlePhotoSelection(input: HTMLInputElement) {
  const files = Array.from(input.files || []);
  if (!files.length) return;
  if (files.length > 4) {
    input.value = '';
    setStatus('Choose no more than four photos for one analysis.', 'error');
    return;
  }
  const replacingAnalysis = !!pendingAnalysis;
  pendingAnalysis = null;
  lastAnalyzedMealName = '';
  lastAnalyzedKind = analysisKind;
  lastAnalyzedConsumption = '';
  lastAnalyzedContext = '';
  componentIdentityDirty = false; analyzedComponentIdentityBaseline = [];
  existingImages = [];
  if (!hasNutritionBenchmarkSource()) resetNutritionComparison();
  const comparisonReturn = document.getElementById('nutrition-comparison-return');
  if (comparisonReturn) comparisonReturn.hidden = true;
  const comparisonResults = document.getElementById('nutrition-comparison-results');
  if (comparisonResults) comparisonResults.innerHTML = '';
  userEditedNutrients.clear();
  userEditedComponentIdentities.clear();
  if (replacingAnalysis) clearAnalyzedFields();
  clearPreviewUrl();
  const preview = document.getElementById('nutrition-photo-preview');
  updateCorrectionState();
  updateComparisonControls();
  if (!files.length || !preview) return;
  previewUrls = files.map(file => URL.createObjectURL(file));
  preview.innerHTML = renderMealPhoto({ view: { kind: 'selected', urls: previewUrls } });
  setStatus(`${files.length} view${files.length === 1 ? '' : 's'} ready. Nothing has been sent.`);
}
configureNutritionComparisonUI({
  analysisFiles: nutritionBenchmarkAnalysisFiles,
  hasPhotos: nutritionBenchmarkHasPhotos,
  startRequest: startNutritionComparisonRequest,
  isRequestActive: isNutritionComparisonRequestActive,
  finishRequest: finishNutritionComparisonRequest,
  updateCorrectionState,
  getConsumption: () => nutritionBenchmarkContext().consumption,
  getUserContext: () => nutritionBenchmarkContext().userContext,
  getAnalysisKind: () => nutritionBenchmarkContext().analysisKind,
  beforeApplyAnalysis: restoreNutritionMealEntry,
  applyAnalysis,
  setStatus,
});
async function analyzeSelectedPhoto() {
  const button = (document.getElementById('nutrition-analyze-btn') as HTMLButtonElement | null);
  await runNutritionMealAnalysis({ button });
}
async function reanalyzeCorrectedMeal() {
  const correctedMealName = currentMealName();
  if (!pendingAnalysis || !lastAnalyzedMealName || !analysisInputsDirty()) {
    showNotification('Change the meal name, ingredient, photo type, or amount eaten first.', 'info');
    return;
  }
  if (!correctedMealName) {
    showNotification('Enter the corrected meal name first.', 'info');
    return;
  }
  const button = (document.getElementById('nutrition-recalculate-btn') as HTMLButtonElement | null);
  await runNutritionMealAnalysis({
    correctedMealName: mealNameCorrectionIsDirty() ? correctedMealName : '',
    previousMealName: lastAnalyzedMealName,
    button,
  });
}
function currentExplicitNutrients() {
  const totals: Record<string, number> = {};
  for (const key of userEditedNutrients) {
    const value = numberInput(`nutrition-${key}`);
    if (value !== null) totals[key as string] = value;
  }
  return totals;
}
function refreshNutrientInputs(nutrients: Record<string, unknown> | null | undefined) {
  for (const [key] of ALL_REVIEW_FIELDS) {
    const input = (document.getElementById(`nutrition-${key}`) as HTMLInputElement | null);
    if (!input || userEditedNutrients.has(key)) continue;
    const value = nutrients?.[key];
    input.value = hasFiniteNumber(value) ? String(value) : '';
  }
  refreshFuelPreviewFromInputs();
}

function refreshFuelPreviewFromInputs() {
  const carbohydrateG = numberInput('nutrition-carbohydrateG');
  const fatG = numberInput('nutrition-fatG');
  renderFuelOverlapPreview({
    ...(carbohydrateG === null ? {} : { carbohydrateG }),
    ...(fatG === null ? {} : { fatG }),
  });
}

function markReviewChange(kind: string, detail: unknown = '') {
  if (!pendingAnalysis) return;
  pendingAnalysis.source = pendingAnalysis.source || { kind: 'manual' };
  pendingAnalysis.source.review = pendingAnalysis.source.review || {};
  if (kind === 'portion') pendingAnalysis.source.review.editedPortions = Number(pendingAnalysis.source.review.editedPortions || 0) + 1;
  if (kind === 'removed') {
    const removed = pendingAnalysis.source.review.removedComponents || [];
    if (detail && !removed.includes(detail)) removed.push(detail);
    pendingAnalysis.source.review.removedComponents = removed;
  }
}

function recalculateReviewedComponents(message = 'Portion updated', preserveUnlinked = false) {
  if (!pendingAnalysis) return;
  const previous = pendingAnalysis.analysis.nutrients;
  const result: Omit<ReturnType<typeof recalculateMealFromComponents>, 'nutrients'> & {nutrients: Record<string, unknown>} = recalculateMealFromComponents(
    pendingAnalysis.analysis.components,
    previous,
    currentExplicitNutrients(),
  );
  if (preserveUnlinked) result.nutrients = { ...previous, ...result.nutrients };
  pendingAnalysis.analysis.nutrients = result.nutrients;
  refreshNutrientInputs(result.nutrients);
  renderEditableComponents(pendingAnalysis.analysis.components);
  renderReviewEvidence(pendingAnalysis);
  renderNutrientEstimateSummary(pendingAnalysis);
  const cleared = !preserveUnlinked && result.removedEstimatedKeys.length;
  if (componentPortionNeedsReanalysis()) {
    setStatus(`${message}, but this ingredient has no linked nutrient profile. Recalculate the estimate before saving.`, 'warning');
  } else {
    setStatus(`${message}. Linked nutrients recalculated${preserveUnlinked ? '; unchanged unlinked totals kept' : cleared ? '; unsupported estimates cleared' : ''}.`, 'success');
  }
  updateCorrectionState();
}

function refreshComponentIdentityDirty() {
  const current = (pendingAnalysis?.analysis?.components || []).map(item => normalizeMealName(item?.name));
  componentIdentityDirty = isPhotoEstimate() && (current.length !== analyzedComponentIdentityBaseline.length
    || current.some((name, index) => name !== analyzedComponentIdentityBaseline[index]));
}

function updateComponentName(index: number, value: unknown) {
  const component = pendingAnalysis?.analysis?.components?.[index];
  if (!component) return;
  component.name = String(value || '').trim().slice(0, 120);
  if (normalizeMealName(component.name) === (analyzedComponentIdentityBaseline[index] || '')) {
    userEditedComponentIdentities.delete(component);
  } else {
    userEditedComponentIdentities.add(component);
  }
  refreshComponentIdentityDirty();
  updateCorrectionState();
}

function updateComponentGrams(index: number, value: unknown) {
  const component = pendingAnalysis?.analysis?.components?.[index];
  if (!component) return;
  const grams = value === '' ? null : Number(value);
  const next = grams !== null && Number.isFinite(grams) && grams >= 0 ? grams : null;
  const current = hasFiniteNumber(component.quantityG) ? Number(component.quantityG) : null;
  if (next === current) { updateCorrectionState(); return; }
  pendingAnalysis!.analysis.components[index] = updateComponentQuantity(component, next);
  markReviewChange('portion');
  recalculateReviewedComponents('Portion updated', true);
}

function syncReviewedComponentGrams() {
  if (!pendingAnalysis?.analysis?.components?.length) return;
  let changed = false;
  const inputs = Array.from(document.querySelectorAll('[data-nutrition-component-grams]'));
  for (const field of inputs) {
    if (!(field instanceof HTMLInputElement)) continue;
    const index = Number(field.getAttribute('data-nutrition-component-grams'));
    const component = pendingAnalysis.analysis.components[index];
    if (!component) continue;
    const raw = field.value;
    const parsed = raw === '' ? null : Number(raw);
    const next = Number.isFinite(parsed) && Number(parsed) >= 0 ? Number(parsed) : null;
    const current = hasFiniteNumber(component.quantityG) ? Number(component.quantityG) : null;
    if (next === current) continue;
    pendingAnalysis!.analysis.components[index] = updateComponentQuantity(component, next);
    markReviewChange('portion');
    changed = true;
  }
  if (changed) {
    recalculateReviewedComponents('Portions synchronized before save', true);
  }
}

function addMissingComponent() {
  if (!pendingAnalysis) {
    pendingAnalysis = {
      analysis: { mealName: currentMealName() || 'Meal', nutrients: {}, components: [], confidence: null, assumptions: [], warnings: [], label: null },
      image: null, images: [], source: { kind: 'manual', analysisKind },
    };
    lastAnalyzedMealName = pendingAnalysis.analysis.mealName;
    lastAnalyzedKind = analysisKind;
    lastAnalyzedConsumption = consumptionKey();
  }
  pendingAnalysis.analysis.components.push(normalizeNutritionComponent({ name: '', quantityG: null, confidence: null, nutrients: {} }));
  refreshComponentIdentityDirty();
  renderEditableComponents(pendingAnalysis.analysis.components);
  (document.querySelector(`[data-nutrition-component-name="${pendingAnalysis.analysis.components.length - 1}"]`) as HTMLElement | null)?.focus();
  updateCorrectionState();
}

function removeComponent(index: number) {
  const component = pendingAnalysis?.analysis?.components?.[index];
  if (!component) return;
  userEditedComponentIdentities.delete(component);
  userEditedComponentIdentities.delete(component.name);
  pendingAnalysis!.analysis.components.splice(index, 1);
  removeComponentPortionBaseline(index);
  refreshComponentIdentityDirty();
  markReviewChange('removed', component.name || 'Unnamed item');
  recalculateReviewedComponents(`${component.name || 'Item'} removed`);
}

function numberInput(id: string) {
  const input = (document.getElementById(id) as HTMLInputElement | null);
  if (input?.dataset.nutritionPartial === 'true') return null;
  const value = input?.value;
  return value !== '' && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;
}

async function saveMeal() {
  const invalidNumber = findInvalidEditorNumberInput();
  if (invalidNumber) { showNotification(`${invalidNumber.label} must be 0 or greater.`, 'error'); invalidNumber.input.focus(); return; }
  syncReviewedComponentGrams();
  if (analysisInputsDirty()) {
    showNotification('Recalculate the estimate after changing the analyzed details.', 'info');
    document.getElementById('nutrition-recalculate-btn')?.focus();
    return;
  }
  const name =  (document.getElementById('nutrition-meal-name') as HTMLInputElement | null)?.value.trim() || '';
  const localDate =  (document.getElementById('nutrition-eaten-at') as HTMLInputElement | null)?.value || '';
  const mealType =  (document.getElementById('nutrition-meal-type') as HTMLSelectElement | null)?.value || '';
  if (!name) {
    showNotification('Add a meal name before saving.', 'error');
    document.getElementById('nutrition-meal-name')?.focus();
    return;
  }
  if (!MEAL_TYPES.some(([value]) => value === mealType)) {
    showNotification('Choose whether this was breakfast, lunch, dinner, a snack, or another meal type.', 'error');
    document.getElementById('nutrition-meal-type')?.focus();
    return;
  }
  const originalSource = pendingAnalysis?.source || { kind: 'manual' };
  const reviewedNutrientKeys = new Set([
    ...(originalSource?.review?.editedNutrients || []),
    ...userEditedNutrients,
  ]);
  const photoAllowed = photoEstimateNutrientAllowlist(originalSource, [...reviewedNutrientKeys], [...PHOTO_NUTRIENT_KEYS]);
  const nutrients = Object.fromEntries(Object.entries(pendingAnalysis?.analysis?.nutrients || {})
    .filter(([key]) => originalSource.kind !== 'ai-photo-estimate' || photoAllowed.has(key)));
  for (const [key] of ALL_REVIEW_FIELDS) {
    const value = numberInput(`nutrition-${key}`);
    if (value === null) delete nutrients[key];
    else nutrients[key] = value;
  }
  const note =  (document.getElementById('nutrition-note') as HTMLTextAreaElement | null)?.value.trim() || '';
  const analysisContext = currentKnownDetails();
  try {
    const wasEditing = !!editingMealId;
    const source: SourceOperations = reusedMealId
      ? {
          kind: 'reused-meal',
          templateMealId: reusedMealId,
          recordedAt: new Date().toISOString(),
          originalSource: { kind: originalSource.kind || 'manual', provider: originalSource.provider || '', model: originalSource.model || '' },
          ...(originalSource.foodData ? { foodData: originalSource.foodData } : {}),
        }
      : preserveMealSourceExtensions(editingOriginalMeal?.source, pendingAnalysis?.source || { kind: 'manual', recordedAt: new Date().toISOString() });
    const editedComponentIdentities = [...new Set([...userEditedComponentIdentities]
      .map(value => value && typeof value === 'object' ? (value as ComponentOperations).name : value)
      .map(value => String(value || '').trim())
      .filter(Boolean))];
    source.review = {
      ...(source.review || {}),
      userContext: analysisContext,
      editedNutrients: [...reviewedNutrientKeys],
      editedComponentIdentities,
      mealNameEdited: !!(lastAnalyzedMealName && normalizeMealName(name) !== normalizeMealName(lastAnalyzedMealName)),
      reviewedAt: new Date().toISOString(),
    };
    source.nutrientBasis = source.kind === 'ai-photo-estimate'
      ? photoEstimateNutrientBasis(source)
      : source.kind === 'ai-label-scan'
        ? 'label-transcription'
        : 'user-entered';
    if (pendingAnalysis?.analysis?.label) source.label = pendingAnalysis.analysis.label;
    const images = reusedMealId ? [] : (pendingAnalysis?.images?.length ? pendingAnalysis.images : existingImages);
    const timing = buildMealEntryTiming(localDate, editingOriginalMeal ? mealLocalDateTime(editingOriginalMeal) : null);
    const owner = editingSaveOwner;
    const saved = await saveNativeNutritionEditorMeal(owner, editingOriginalMeal, {
      ...(editingOriginalMeal ? structuredClone(editingOriginalMeal) : {}),
      name,
      mealType,
      ...timing,
      note,
      analysisContext,
      nutrients,
      components: persistedNutritionComponents(pendingAnalysis?.analysis?.components || []),
      assumptions: pendingAnalysis?.analysis?.assumptions || [],
      warnings: [...new Set([...(pendingAnalysis?.analysis?.warnings || []), ...images.flatMap(image => image?.qualityWarnings || [])])],
      confidence: pendingAnalysis?.analysis?.confidence ?? null,
      images,
      ...(editingResponseCheckIn ? { responseCheckIn: editingResponseCheckIn } : {}),
      source,
      reviewed: true,
    });
    if (!saved || !owner?.visible()) return;
    refreshWidget();
    await openMealDetail(saved.id, { returnTo: editorDetailReturnTo });
    showNotification(wasEditing ? 'Meal changes saved and queued for sync.' : 'Meal saved and queued for sync.', 'success');
  } catch (error) {
    showNotification(getErrorMessage(error, 'Meal could not be saved.'), 'error');
  }
}

async function deleteMeal(id: string, origin = 'history') {
  const profile = state.currentProfile, data = state.importedData;
  const content = document.getElementById('detail-modal')?.firstElementChild;
  const overlay = document.getElementById('modal-overlay');
  const current = () => state.currentProfile === profile && state.importedData === data
    && document.getElementById('detail-modal')?.firstElementChild === content && !!overlay?.classList.contains('show');
  if (!id || !await showConfirmDialog('Delete this meal and its thumbnail from synced devices?') || !current()) return;
  try {
    await deleteActiveProfileMeal(id);
    if (state.currentProfile !== profile || document.getElementById('detail-modal')?.firstElementChild !== content || !overlay?.classList.contains('show')) return;
    refreshWidget();
    if (origin === 'history') await openNutritionHistory(getNutritionHistoryRange(), { view: 'meals' });
    else await openNutritionEditor();
    showNotification('Meal deletion queued for sync.', 'info');
  } catch (error) {
    if (state.currentProfile === profile) showNotification(getErrorMessage(error, 'Meal could not be deleted.'), 'error');
  }
}

function refreshMealModelControl() {
  const current = document.getElementById('nutrition-meal-model-control');
  if (!current) return;
  current.outerHTML = renderMealModelControl(analysisKind);
  updateCorrectionState();
}

function refreshMealModelCatalogSurfaces() {
  refreshMealModelControl();
  refreshComparisonModelPicker();
}

function handleClick(event: Event) {
  const target = event.target instanceof Element ? event.target.closest(`[${ACTION_ATTR}]`) : null;
  if (!target) return;
  const action = target.getAttribute(ACTION_ATTR);
  if (action === 'open') {
    if (target.getAttribute('data-nutrition-return') === 'history') void openNewMealFromHistory();
    else void openNutritionEditor();
  }
  else if (action === 'open-history') {
    if (isNutritionBackgroundSession()) showNotification('Return to the background meal request before opening Nutrition history.', 'info');
    else if (target.closest('.nutrition-recent')) void browseMealsFromEditor();
    else void openNutritionHistory();
  }
  else if (action === 'set-history-range') void openNutritionHistory(target.getAttribute('data-nutrition-range') || '30d', { view: getNutritionHistoryView(), resetMeals: true });
  else if (action === 'set-history-view') void openNutritionHistoryView(target.getAttribute('data-nutrition-view') || 'meals');
  else if (action === 'show-history-more') void showMoreNutritionHistoryMeals();
  else if (action === 'ask-history') void askAIAboutNutritionHistory(target.getAttribute('data-nutrition-range') || '30d');
  else if (action === 'open-targets') void openNutritionTargets({ returnTo: target.getAttribute('data-nutrition-return') || '' });
  else if (action === 'open-fluid-log') void openFluidLog();
  else if (action === 'open-ai-settings') openNutritionAISettings();
  else if (action === 'close') void requestCloseEditor();
  else if (action === 'set-kind') {
    const kind = target.getAttribute('data-nutrition-kind') || 'meal-photo';
    if (kind === 'manual') setManualEntryMode();
    else setAnalysisKind(kind);
  }
  else if (action === 'analyze') void analyzeSelectedPhoto();
  else if (action === 'cancel-analysis') cancelNutritionMealAnalysis();
  else if (action === 'reanalyze') void reanalyzeCorrectedMeal();
  else if (action === 'toggle-comparison') void openNutritionBenchmark();
  else if (action === 'clear-benchmark-photos') clearNutritionBenchmarkPhotos();
  else if (action === 'toggle-comparison-presentation') toggleComparisonPresentation();
  else if (action === 'run-comparison') void runModelComparison();
  else if (action === 'retry-comparison') void retryComparisonRun(Number(target.getAttribute('data-nutrition-index')));
  else if (action === 'cancel-comparison-run') cancelComparisonRun(Number(target.getAttribute('data-nutrition-index')));
  else if (action === 'remove-comparison-run') removeComparisonRun(Number(target.getAttribute('data-nutrition-index')));
  else if (action === 'replace-comparison-run') replaceComparisonRun(Number(target.getAttribute('data-nutrition-index')));
  else if (action === 'set-comparison-reference') setComparisonReference(Number(target.getAttribute('data-nutrition-index')));
  else if (action === 'clear-comparison-reference') clearComparisonReference();
  else if (action === 'clear-comparison-history') void clearSavedNutritionComparison();
  else if (action === 'use-comparison') void useComparisonEstimate(Number(target.getAttribute('data-nutrition-index')));
  else if (action === 'show-comparison') void openNutritionBenchmark();
  else if (action === 'choose-reference-photos') chooseNativeMealReferencePhotos(editingSaveOwner);
  else if (action === 'save') void saveMeal();
  else if (action === 'save-response') void saveMealResponse(target.getAttribute('data-nutrition-id') || '');
  else if (action === 'clear-response') void clearMealResponse(target.getAttribute('data-nutrition-id') || '');
  else if (action === 'save-targets') void saveTargetsAndContinue(target.getAttribute('data-nutrition-return') || '');
  else if (action === 'save-fluid') void saveFluidLog();
  else if (action === 'set-fluid-amount') {
    const amountInput = (document.getElementById('nutrition-fluid-amount') as HTMLInputElement | null);
    if (amountInput) amountInput.value = target.getAttribute('data-nutrition-amount') || amountInput.value;
    updateFluidLogControls();
  }
  else if (action === 'add-component') addMissingComponent();
  else if (action === 'remove-component') removeComponent(Number(target.getAttribute('data-nutrition-index')));
  else if (action === 'detail') void openMealDetail(target.getAttribute('data-nutrition-id') || '', { returnTo: target.getAttribute('data-nutrition-origin') || 'meals' });
  else if (action === 'edit') void openMealEditor(target.getAttribute('data-nutrition-id') || '', 'edit', target.getAttribute('data-nutrition-origin') || 'history');
  else if (action === 'reuse') void openMealEditor(target.getAttribute('data-nutrition-id') || '', 'reuse', target.getAttribute('data-nutrition-origin') || 'history');
  else if (action === 'return-editor') void restoreNutritionMealEntry();
  else if (action === 'return-history') void returnToNutritionHistory();
  else if (action === 'return-detail') void returnToMealDetail(target.getAttribute('data-nutrition-id') || '', target.getAttribute('data-nutrition-origin') || 'history');
  else if (action === 'back') {
    if (target.getAttribute('data-nutrition-origin') === 'history') void openNutritionHistory(getNutritionHistoryRange(), { view: 'meals' });
    else if (hasSuspendedNutritionEditor()) void restoreNutritionMealEntry();
    else void openNutritionEditor();
  }
  else if (action === 'delete') void deleteMeal(target.getAttribute('data-nutrition-id') || '', target.getAttribute('data-nutrition-origin') || 'meals');
  else return;
  event.preventDefault();
  event.stopPropagation();
}

function handleChange(event: Event) {
  const target = event.target;
  if (target instanceof HTMLInputElement && target.getAttribute(ACTION_ATTR) === 'photo') handlePhotoSelection(target);
  else if (target instanceof HTMLInputElement && target.id === 'nutrition-reference-photo-input') void appendNativeMealReferencePhotos(editingSaveOwner, existingImages, target, images => {
    existingImages = images;
    if (pendingAnalysis) { pendingAnalysis.images = images; pendingAnalysis.image = images[0] || null; }
    updateCorrectionState();
  });
  else if (target instanceof HTMLInputElement && target.id === 'nutrition-benchmark-photo-input') handleNutritionBenchmarkPhotoSelection(target);
  else if (target instanceof HTMLInputElement && target.hasAttribute('data-nutrition-comparison-model')) {
    const checked = document.querySelectorAll('[data-nutrition-comparison-model]:checked');
    if (checked.length > 4) {
      target.checked = false;
      showNotification('Compare up to four models at a time.', 'info');
    }
    updateComparisonControls();
    rememberNutritionComparisonWorkspace();
  }
  else if (target instanceof HTMLSelectElement && ['nutrition-consumed-unit', 'nutrition-meal-type'].includes(target.id)) updateCorrectionState();
  else if (target instanceof HTMLSelectElement && target.hasAttribute('data-nutrition-model-route')) {
    void changeNativeMealRoute(target, refreshMealModelControl);
  }
  else if (target instanceof HTMLSelectElement && target.hasAttribute('data-nutrition-history-occasion')) updateNutritionHistoryFilters({ occasionFilter: target.value, focusSelector: '[data-nutrition-history-occasion]' });
  else if (target instanceof HTMLInputElement && target.hasAttribute('data-nutrition-component-grams')) updateComponentGrams(Number(target.getAttribute('data-nutrition-component-grams')), target.value);
}

function handleInput(event: Event) {
  const target = event.target;
  if (target instanceof HTMLInputElement && target.hasAttribute('data-nutrition-comparison-search')) filterNutritionComparisonModels(target.value);
  else if (target instanceof HTMLInputElement && target.hasAttribute('data-nutrition-history-search')) updateNutritionHistoryFilters({ searchQuery: target.value, focusSelector: '[data-nutrition-history-search]', selectionStart: target.selectionStart, selectionEnd: target.selectionEnd });
  else if (target instanceof HTMLInputElement && ['nutrition-meal-name', 'nutrition-consumed-amount'].includes(target.id)) updateCorrectionState();
  else if ((target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) && target.hasAttribute('data-nutrition-reference')) {
    useManualComparisonReference();
  }
  else if (target instanceof HTMLTextAreaElement && target.id === 'nutrition-known-details') updateCorrectionState();
  else if (target instanceof HTMLInputElement && target.hasAttribute('data-nutrition-component-name')) updateComponentName(Number(target.getAttribute('data-nutrition-component-name')), target.value);
  else if (target instanceof HTMLInputElement && target.hasAttribute('data-nutrition-nutrient')) {
    const key = target.getAttribute('data-nutrition-nutrient') || '';
    if (key) {
      delete target.dataset.nutritionPartial;
      target.classList.remove('is-partial-food-value');
      target.removeAttribute('title');
      const source = document.getElementById(`nutrition-${key}-source`);
      if (source) { source.textContent = ''; source.hidden = true; }
      userEditedNutrients.add(key);
      const value = Number(target.value);
      if (pendingAnalysis) {
        if (target.value !== '' && Number.isFinite(value) && value >= 0) pendingAnalysis.analysis.nutrients[key] = value;
        else delete pendingAnalysis.analysis.nutrients[key];
      }
      if (key === 'carbohydrateG' || key === 'fatG') refreshFuelPreviewFromInputs();
    }
  }
}

export function installNutritionDelegates() {
  if (delegatesInstalled || typeof document === 'undefined') return;
  delegatesInstalled = true;
  registerNutritionEditorDelegates();
  document.addEventListener('click', handleClick);
  document.addEventListener('change', handleChange);
  document.addEventListener('input', handleInput);
  document.addEventListener('keydown', handleNutritionKeydown, true);
  globalThis.addEventListener?.('labcharts-ai-settings-local-changed', () => queueMicrotask(refreshMealModelCatalogSurfaces));
}

configureNutritionEntryForms({ refreshWidget, closeEditor, resetEditorState });
configureNutritionModalController({
  resetEditorState,
  hasUnsavedState: () => !!(pendingAnalysis || selectedPhotos().length || editingMealId || reusedMealId),
  onBackgroundClose: () => {
    rememberNutritionComparisonWorkspace();
    beginNutritionBackgroundSession();
  },
});
installNutritionDelegates();
