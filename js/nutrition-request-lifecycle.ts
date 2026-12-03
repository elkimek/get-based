// Long-running meal requests and their background modal workspace.

import { analyzeMealPhoto, mealAnalysisFiles } from './nutrition-analysis.js';
import { getErrorMessage } from './caught-error.js';
import { openModalOverlay } from './modal-lifecycle.js';
import { state } from './state.js';
import { showNotification } from './utils.js';

type MealAnalysisOptions = NonNullable<Parameters<typeof analyzeMealPhoto>[1]>;
export type NutritionAnalysisResult = Awaited<ReturnType<typeof analyzeMealPhoto>>;
export interface NutritionRequestLifecycleDependencies {
  selectedPhotos: () => Parameters<typeof mealAnalysisFiles>[0];
  getExistingImages: () => Parameters<typeof mealAnalysisFiles>[1];
  getAnalysisKind: () => MealAnalysisOptions['analysisKind'];
  getConsumption: () => { amount: MealAnalysisOptions['consumedAmount']; unit: MealAnalysisOptions['consumedUnit'] };
  getUserContext: () => unknown;
  getCorrectionContext: () => unknown;
  applyAnalysis: (result: NutritionAnalysisResult) => unknown;
  focusReview: () => unknown;
  setStatus: (text: string, tone?: string) => unknown;
  startProgress: (button: HTMLButtonElement | null, label: string) => unknown;
  updateProgress: (id: unknown, phase: number, label: string) => unknown;
  finishProgress: (id: unknown, completed: boolean, button: HTMLButtonElement | null) => unknown;
  resetProgress?: () => unknown;
  isAnalysisRunning: () => unknown;
  isComparisonRunning: () => unknown;
  hasPendingAnalysis: () => unknown;
}
export interface NutritionMealAnalysisRequestOptions {
  correctedMealName?: MealAnalysisOptions['correctedMealName'];
  previousMealName?: MealAnalysisOptions['previousMealName'];
  button?: HTMLButtonElement | null;
}

let activeAnalysisController: AbortController | null = null;
const activeComparisonControllers = new Set<AbortController>();
let backgroundNutritionSession = false;
let backgroundNutritionProfileId = '';
let backgroundNutritionProfileData: typeof state.importedData | null = null;
let backgroundNutritionWorkspace: { host: HTMLElement; modalClassName: string; scrollTop: number } | null = null;
let requestDeps: NutritionRequestLifecycleDependencies = {
  selectedPhotos: () => [],
  getExistingImages: () => [],
  getAnalysisKind: () => 'meal-photo',
  getConsumption: () => ({ amount: 1, unit: 'servings' }),
  getUserContext: () => '',
  getCorrectionContext: () => '',
  applyAnalysis: () => {},
  focusReview: () => {},
  setStatus: () => {},
  startProgress: () => '',
  updateProgress: () => {},
  finishProgress: () => {},
  isAnalysisRunning: () => false,
  isComparisonRunning: () => false,
  hasPendingAnalysis: () => false,
};

export function configureNutritionRequestLifecycle(deps: Partial<NutritionRequestLifecycleDependencies> = {}) {
  requestDeps = { ...requestDeps, ...deps };
}

function updateBackgroundDismissalState() {
  const overlay = document.getElementById('modal-overlay');
  if (!overlay) return;
  if (activeAnalysisController || activeComparisonControllers.size) overlay.setAttribute('data-modal-background-dismissible', '');
  else overlay.removeAttribute('data-modal-background-dismissible');
}

function startNutritionAnalysisRequest() {
  activeAnalysisController?.abort(new DOMException('Replaced by a new meal request.', 'AbortError'));
  activeAnalysisController = new AbortController();
  updateBackgroundDismissalState();
  return activeAnalysisController;
}

export function startNutritionComparisonRequest() {
  const controller = new AbortController();
  activeComparisonControllers.add(controller);
  updateBackgroundDismissalState();
  return controller;
}

export function isNutritionComparisonRequestActive(controller: AbortController) {
  return activeComparisonControllers.has(controller);
}

export function finishNutritionComparisonRequest(controller: AbortController) {
  activeComparisonControllers.delete(controller);
  updateBackgroundDismissalState();
}

function parkNutritionWorkspace() {
  if (backgroundNutritionWorkspace) return true;
  const modal = document.getElementById('detail-modal');
  if (!modal || !modal.classList.contains('nutrition-modal')) return false;
  const host = document.createElement('div');
  host.id = 'nutrition-background-workspace';
  host.hidden = true;
  host.setAttribute('aria-hidden', 'true');
  host.replaceChildren(...Array.from(modal.childNodes));
  document.body.append(host);
  backgroundNutritionWorkspace = { host, modalClassName: modal.className, scrollTop: modal.scrollTop };
  modal.className = 'modal';
  modal.scrollTop = 0;
  return true;
}

function restoreBackgroundNutritionWorkspace(modal: Element) {
  if (!backgroundNutritionWorkspace) return false;
  const { host, modalClassName, scrollTop } = backgroundNutritionWorkspace;
  modal.replaceChildren(...Array.from(host.childNodes));
  modal.className = modalClassName;
  modal.scrollTop = scrollTop;
  host.remove();
  backgroundNutritionWorkspace = null;
  return true;
}

export function beginNutritionBackgroundSession() {
  if (!parkNutritionWorkspace()) return false;
  if (!backgroundNutritionSession) {
    backgroundNutritionProfileId = state.currentProfile;
    backgroundNutritionProfileData = state.importedData;
  }
  backgroundNutritionSession = true;
  return true;
}

export function isNutritionBackgroundSession() {
  if (backgroundNutritionSession && (backgroundNutritionProfileId !== state.currentProfile || backgroundNutritionProfileData !== state.importedData)) {
    requestDeps.resetProgress?.();
    resetNutritionRequestLifecycle();
    return false;
  }
  return backgroundNutritionSession;
}

export function resumeNutritionBackgroundSession(modal: Element, overlay: Element) {
  if (backgroundNutritionSession && (backgroundNutritionProfileId !== state.currentProfile || backgroundNutritionProfileData !== state.importedData)) {
    resetNutritionRequestLifecycle();
    showNotification('The background meal request was closed because the active profile changed.', 'info');
    return false;
  }
  if (!backgroundNutritionSession || !(restoreBackgroundNutritionWorkspace(modal) || modal.classList.contains('nutrition-modal'))) return false;
  backgroundNutritionSession = false;
  backgroundNutritionProfileId = '';
  backgroundNutritionProfileData = null;
  overlay.setAttribute('data-modal-dismiss-protected', '');
  if (requestDeps.isAnalysisRunning() || requestDeps.isComparisonRunning()) overlay.setAttribute('data-modal-background-dismissible', '');
  const initialFocus = document.querySelector('[data-nutrition-action="cancel-comparison-run"]')
    ? '[data-nutrition-action="cancel-comparison-run"]'
    : document.querySelector('[data-nutrition-action="cancel-analysis"]')
      ? '[data-nutrition-action="cancel-analysis"]'
      : modal.classList.contains('nutrition-benchmark-modal')
        ? '[data-nutrition-action="return-editor"]'
        : requestDeps.hasPendingAnalysis() ? '#nutrition-meal-name' : '#nutrition-photo-input';
  openModalOverlay(overlay, { initialFocus, focusDelay: 30 });
  return true;
}

export function resetNutritionRequestLifecycle() {
  activeAnalysisController?.abort(new DOMException('Meal editor closed.', 'AbortError'));
  activeAnalysisController = null;
  for (const controller of activeComparisonControllers) controller.abort(new DOMException('Meal editor closed.', 'AbortError'));
  activeComparisonControllers.clear();
  backgroundNutritionSession = false;
  backgroundNutritionProfileId = '';
  backgroundNutritionProfileData = null;
  backgroundNutritionWorkspace?.host.remove();
  backgroundNutritionWorkspace = null;
  document.getElementById('modal-overlay')?.removeAttribute('data-modal-background-dismissible');
}

export async function runNutritionMealAnalysis({ correctedMealName = '', previousMealName = '', button = null }: NutritionMealAnalysisRequestOptions = {}) {
  const profileId = state.currentProfile;
  const profileData = state.importedData;
  const controller = startNutritionAnalysisRequest();
  const isCurrent = () => !controller.signal.aborted
    && activeAnalysisController === controller
    && profileId === state.currentProfile && profileData === state.importedData;
  let progressId: unknown = '';
  let completed = false;
  try {
    const analysisKind = requestDeps.getAnalysisKind();
    const consumption = requestDeps.getConsumption();
    const userContext = [requestDeps.getUserContext(), requestDeps.getCorrectionContext()].filter(Boolean).join('\n');
    const files = await mealAnalysisFiles(requestDeps.selectedPhotos(), requestDeps.getExistingImages());
    if (!isCurrent()) return;
    if (!files.length) {
      showNotification('Choose at least one meal or label photo first.', 'info');
      return;
    }
    const comparisonReturn = document.getElementById('nutrition-comparison-return');
    if (comparisonReturn) comparisonReturn.hidden = true;
    progressId = requestDeps.startProgress(button, correctedMealName ? 'Recalculating…' : analysisKind === 'nutrition-label' ? 'Scanning…' : 'Analyzing…');
    requestDeps.setStatus('');
    const result = await analyzeMealPhoto(files, {
      onProgress: (phase, label) => { if (isCurrent()) requestDeps.updateProgress(progressId, phase, label); },
      correctedMealName,
      previousMealName,
      analysisKind,
      consumedAmount: consumption.amount,
      consumedUnit: consumption.unit,
      userContext,
      signal: controller.signal,
    });
    if (!isCurrent()) return;
    requestDeps.applyAnalysis(result);
    requestDeps.focusReview();
    completed = true;
  } catch (error) {
    if (isCurrent()) requestDeps.setStatus(getErrorMessage(error, 'The meal could not be analyzed.'), 'error');
  } finally {
    if (activeAnalysisController === controller) {
      const currentProfile = profileId === state.currentProfile && profileData === state.importedData;
      activeAnalysisController = null;
      updateBackgroundDismissalState();
      if (progressId && currentProfile) requestDeps.finishProgress(progressId, completed, button);
      else if (progressId) requestDeps.resetProgress?.();
      if (!currentProfile && backgroundNutritionSession && (backgroundNutritionProfileId !== state.currentProfile || backgroundNutritionProfileData !== state.importedData)) {
        resetNutritionRequestLifecycle();
      }
    }
  }
}

if (typeof globalThis.addEventListener === 'function') {
  globalThis.addEventListener('labcharts-profile-switched', () => {
    if (backgroundNutritionSession && (backgroundNutritionProfileId !== state.currentProfile || backgroundNutritionProfileData !== state.importedData)) {
      requestDeps.resetProgress?.();
      resetNutritionRequestLifecycle();
    }
  });
}

export function cancelNutritionMealAnalysis() {
  if (!activeAnalysisController || activeAnalysisController.signal.aborted) return false;
  activeAnalysisController.abort(new DOMException('Canceled by user.', 'AbortError'));
  requestDeps.setStatus('Analysis canceled. Choose another model or adjust the meal, then try again.', 'warning');
  return true;
}
