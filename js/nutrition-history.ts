import { routeRevision } from './route-lifecycle.js';
// nutrition-history.js — on-demand, local-only nutrition history controller.

import { getErrorMessage } from './caught-error.js';
import { openDashboardChatPrompt } from './dashboard-widget-runtime.js';
import { isNutritionContextEnabled } from './lab-context-settings.js';
import { openModalOverlay } from './modal-lifecycle.js';
import { closeNutritionEditor } from './nutrition-modal-controller.js';
import { hasSuspendedNutritionEditor, suspendedNutritionEditorHasDraft } from './nutrition-editor-navigation.js';
import { HISTORY_MEAL_PAGE_SIZE, buildNutritionHistoryView, ensureNutritionStylesheet } from './nutrition-render.js';
import { buildNutritionHistoryAnalysisPrompt } from './nutrition-summary-context.js';
import { computeNutritionHistory, NUTRITION_HISTORY_RANGES } from './nutrition-summary.js';
import { listNutritionMeals, loadLocalSleepIntervals } from './nutrition-store.js';
import { state } from './state.js';
import { mountNutritionHistory } from './nutrition-history-view.js';
import { showConfirmDialog, showNotification } from './utils.js';
import { commitHistoryViewPreferences, writeHistoryViewPreferencesNow } from './history-view-preferences.js';

export interface NutritionHistoryOptions { view?: unknown; focus?: unknown; resetMeals?: unknown; preserveScroll?: unknown; returnTo?: unknown; persistPreferences?: boolean; onPreferencesCommitted?: (receipt: Awaited<ReturnType<typeof commitHistoryViewPreferences>>) => void }
type NutritionHistoryReader = (meals: Parameters<typeof computeNutritionHistory>[0], options: Omit<NonNullable<Parameters<typeof computeNutritionHistory>[1]>, 'rangeKey'> & {rangeKey?: unknown}) => ReturnType<typeof computeNutritionHistory>;

const NUTRITION_HISTORY_RANGE_KEY = 'nutrition-history-range';
const NUTRITION_HISTORY_VIEW_KEY = 'nutrition-history-view';
let historyRequestGeneration = 0;
let visibleMealCount = HISTORY_MEAL_PAGE_SIZE;
let historyReturnTo = '';
let historySearchQuery = '';
let historyOccasionFilter = '';
let cachedHistoryContext: { profile: string; data: typeof state.importedData; rangeKey: '30d' | '3m' | '6m' | '1y' | 'all'; storageError: string; history: ReturnType<typeof computeNutritionHistory> } | null = null;

export function getNutritionHistoryRange() {
  let stored = '';
  try { stored = localStorage.getItem(NUTRITION_HISTORY_RANGE_KEY) || ''; }
  catch {}
  return NUTRITION_HISTORY_RANGES.some(range => range.key === stored) ? stored : '30d';
}

export function setNutritionHistoryRange(rangeKey: unknown) {
  const valid = NUTRITION_HISTORY_RANGES.some(range => range.key === rangeKey) ? (rangeKey as string) : '30d';
  try { writeHistoryViewPreferencesNow({ nutritionRange: valid as '30d' | '3m' | '6m' | '1y' | 'all' }); }
  catch {}
  return valid;
}

export function getNutritionHistoryView() {
  let stored = '';
  try { stored = localStorage.getItem(NUTRITION_HISTORY_VIEW_KEY) || ''; }
  catch {}
  return stored === 'trends' ? 'trends' : 'meals';
}

export function setNutritionHistoryView(view: unknown) {
  const valid = view === 'trends' ? 'trends' : 'meals';
  try { writeHistoryViewPreferencesNow({ nutritionView: valid }); }
  catch {}
  return valid;
}

export async function openNutritionHistory(rangeKey: unknown = getNutritionHistoryRange(), options: NutritionHistoryOptions = {}, isCurrent: () => boolean = () => true) {
  const { view = getNutritionHistoryView(), focus = '', resetMeals = false, preserveScroll = false } = options;
  const generation = ++historyRequestGeneration;
  const previousScrollTop = preserveScroll ? Number(document.getElementById('detail-modal')?.scrollTop || 0) : 0;
  const selectedRange = NUTRITION_HISTORY_RANGES.some(range => range.key === rangeKey) ? rangeKey as '30d' | '3m' | '6m' | '1y' | 'all' : '30d';
  const selectedView = view === 'trends' ? 'trends' : 'meals';
  if (resetMeals) visibleMealCount = HISTORY_MEAL_PAGE_SIZE;
  const modal = document.getElementById('detail-modal');
  const overlay = document.getElementById('modal-overlay');
  if (!modal || !overlay) return false;
  const profile = state.currentProfile, data = state.importedData;
  const content = modal.firstElementChild, route = routeRevision();
  const shown = overlay.classList.contains('show');
  const pending = () => generation === historyRequestGeneration && state.currentProfile === profile && state.importedData === data
    && modal.firstElementChild === content && routeRevision() === route
    && document.getElementById('detail-modal') === modal && document.getElementById('modal-overlay') === overlay
    && overlay.classList.contains('show') === shown && isCurrent();
  const stylesheet = await ensureNutritionStylesheet();
  if (!pending()) return false;
  if (stylesheet?.type === 'error') { showNotification('Nutrition styles could not be loaded. Try opening History again.', 'error'); return false; }
  const replacingOpenNutrition = overlay.classList.contains('show') && modal.classList.contains('nutrition-modal');
  if (!replacingOpenNutrition) { historySearchQuery = ''; historyOccasionFilter = ''; }
  if (Object.hasOwn(options, 'returnTo')) historyReturnTo = options.returnTo === 'editor' ? 'editor' : '';
  else if (!replacingOpenNutrition) historyReturnTo = '';
  let meals: Awaited<ReturnType<typeof listNutritionMeals>> = [];
  let storageError = '';
  try {
    meals = await listNutritionMeals(profile, { limit: 10000 });
  } catch (error) {
    storageError = getErrorMessage(error, 'Nutrition history could not be read from encrypted storage.');
  }
  if (!pending()) return false;
  if (options.persistPreferences !== false) {
    try { const receipt = await commitHistoryViewPreferences({ nutritionRange: selectedRange, nutritionView: selectedView }, { profileId: profile, canCommit: pending }); try { options.onPreferencesCommitted?.(receipt); } catch { /* An optional observer cannot invalidate the durable preference outcome. */ } }
    catch { if (pending()) showNotification('The history view is available, but its preferences could not be saved.', 'error'); }
    if (!pending()) return false;
  }
  const sleepDays = selectedRange === '30d' ? 35 : selectedRange === '3m' ? 100 : selectedRange === '6m' ? 190 : 370;
  const sleepIntervals = await loadLocalSleepIntervals(profile, { days: sleepDays }).catch(() => []);
  if (!pending()) return false;
  const computed = computeNutritionHistory(meals, { rangeKey: selectedRange, sleepIntervals });
  cachedHistoryContext = { profile, data, rangeKey: selectedRange, storageError, history: computed };
  const history = {
    ...computed,
    view: selectedView,
    visibleMealCount,
  };
  const current = mountNutritionHistory(modal, overlay, buildNutritionHistoryView(history, { storageError, returnTo: historyReturnTo, searchQuery: historySearchQuery, occasionFilter: historyOccasionFilter }));
  modal.scrollTop = preserveScroll ? previousScrollTop : 0;
  modal.classList.remove('nutrition-targets-modal', 'nutrition-fluid-modal', 'nutrition-manual-mode');
  modal.classList.add('nutrition-modal', 'nutrition-history-modal');
  if (historyReturnTo === 'editor' && hasSuspendedNutritionEditor()) overlay.setAttribute('data-modal-dismiss-protected', '');
  else overlay.removeAttribute('data-modal-dismiss-protected');
  openModalOverlay(overlay, { autoFocus: false });
  if (!preserveScroll) setTimeout(() => {
    if (current()) modal.querySelector<HTMLElement>(`[data-nutrition-action="set-history-view"][data-nutrition-view="${selectedView}"]`)?.focus();
  }, 30);
  if (preserveScroll) {
    setTimeout(() => {
      if (!current()) return;
      modal.scrollTop = previousScrollTop;
      (modal.querySelector('.nutrition-history-more') as HTMLElement | null)?.focus({ preventScroll: true });
    }, 40);
  }
  if (focus === 'timing') {
    setTimeout(() => { if (current()) modal.querySelector('.nutrition-history-timing')?.scrollIntoView({ block: 'start' }); }, 40);
  }
  return true;
}

export function openNutritionHistoryView(view: unknown, { focus = '' }: Pick<NutritionHistoryOptions, 'focus'> = {}) {
  visibleMealCount = HISTORY_MEAL_PAGE_SIZE;
  return openNutritionHistory(getNutritionHistoryRange(), { view, focus });
}

export function showMoreNutritionHistoryMeals() {
  visibleMealCount += HISTORY_MEAL_PAGE_SIZE;
  return openNutritionHistory(getNutritionHistoryRange(), { view: 'meals', preserveScroll: true });
}

export function updateNutritionHistoryFilters({ searchQuery, occasionFilter, focusSelector, selectionStart, selectionEnd }: {
  searchQuery?: string; occasionFilter?: string; focusSelector?: string; selectionStart?: number | null; selectionEnd?: number | null;
}) {
  if (searchQuery !== undefined) historySearchQuery = searchQuery;
  if (occasionFilter !== undefined) historyOccasionFilter = occasionFilter;
  visibleMealCount = HISTORY_MEAL_PAGE_SIZE;
  const ctx = cachedHistoryContext;
  const modal = document.getElementById('detail-modal');
  const overlay = document.getElementById('modal-overlay');
  if (!ctx || !modal || !overlay || ctx.profile !== state.currentProfile || ctx.data !== state.importedData || !modal.classList.contains('nutrition-history-modal')) return false;
  const scrollTop = modal.scrollTop;
  mountNutritionHistory(modal, overlay, buildNutritionHistoryView({ ...ctx.history, view: 'meals', visibleMealCount }, {
    storageError: ctx.storageError, returnTo: historyReturnTo, searchQuery: historySearchQuery, occasionFilter: historyOccasionFilter,
  }));
  modal.scrollTop = scrollTop;
  if (focusSelector) {
    const target = modal.querySelector<HTMLInputElement | HTMLSelectElement>(focusSelector);
    if (target) {
      target.focus({ preventScroll: true });
      if (target instanceof HTMLInputElement && typeof selectionStart === 'number' && typeof selectionEnd === 'number') {
        try { target.setSelectionRange(selectionStart, selectionEnd); } catch {}
      }
    }
  }
  return true;
}

export async function askAIAboutNutritionHistory(rangeKey: unknown) {
  if (!isNutritionContextEnabled()) {
    showNotification('Enable Meals & Nutrition in Manage → Context before sharing this aggregate with AI.', 'info');
    return false;
  }
  const profile = state.currentProfile, data = state.importedData, content = document.getElementById('detail-modal')?.firstElementChild;
  const generation = historyRequestGeneration, route = routeRevision(), overlay = document.getElementById('modal-overlay');
  const shown = !!overlay?.classList.contains('show');
  const current = () => state.currentProfile === profile && state.importedData === data && generation === historyRequestGeneration && routeRevision() === route
    && document.getElementById('detail-modal')?.firstElementChild === content && !!overlay?.classList.contains('show') === shown && isNutritionContextEnabled();
  try {
    const meals = await listNutritionMeals(profile, { limit: 10000 });
    if (!current()) return false;
    const history = (computeNutritionHistory as NutritionHistoryReader)(meals, { rangeKey });
    const prompt = buildNutritionHistoryAnalysisPrompt(history);
    if (!prompt) {
      showNotification('There are no logged meals in this timeframe to analyze.', 'info');
      return false;
    }
    if (suspendedNutritionEditorHasDraft() && !await showConfirmDialog(
      'Open AI chat and discard the unsaved meal draft you left open?',
      { confirmLabel: 'Ask AI & discard draft', cancelLabel: 'Keep meal draft', ariaLabel: 'Discard open meal draft' },
    )) return false;
    if (!current()) return false;
    closeNutritionEditor();
    await openDashboardChatPrompt(prompt);
    return true;
  } catch (error) {
    if (!current()) return false;
    console.error('Nutrition history could not be prepared for chat', error);
    showNotification(getErrorMessage(error, 'Nutrition history could not be prepared for chat.'), 'error');
    return false;
  }
}

if (typeof globalThis.addEventListener === 'function') globalThis.addEventListener('labcharts-profile-switched', () => { ++historyRequestGeneration; historySearchQuery = ''; historyOccasionFilter = ''; cachedHistoryContext = null; });
