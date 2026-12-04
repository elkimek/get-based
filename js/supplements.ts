import {renderSupplementEditor, renderSupplementExpanded, type SupplementEditorView, type SupplementEditorRow, type SupplementQualityOverviewRow} from './supplement-editor-presentation.js';
// supplements.js — Public facade and editor controller for supplements/medications.

import type { SupplementProfileOperations, EditedSupplementOperations, RawPeriods, RawPeriodSchedule, RawIngredientChange, RawIngredientCollector, RawQualityCollector, RawReplace, RawDelete, RawSave, RawStatus, RawId, RawConfirmPeriod } from '../types/supplements.js';
import { state } from './state.js';
import { bindDetailModalSyncRefresh, showConfirmDialog, showNotification } from './utils.js';
import { saveImportedDataForProfile } from './data.js';
import {
  appendImportedArrayItem,
  deleteImportedArrayItem,
  getConfiguredArrayItemId,
  replaceImportedArrayItem,
} from './data-merge.js';
import { openModalOverlay } from './modal-lifecycle.js';
import { initSupplementActionDelegates, suppActionAttrs } from './supplement-action-delegates.js';
import { closeSupplementsModalRuntime, navigateSupplementsViewRuntime } from './supplements-runtime.js';
import { askAIMitoContext, renderSupplementsSection } from './supplement-dashboard.js';
import {
  effectiveTimesPerDay,
  formatSupplementTotal,
  ingredientDailyTotal,
  refreshSupplementImpact,
  projectSupplementImpact,
} from './supplement-impact.js';
import {
  SUPPLEMENT_RECORD_VERSION,
  createSupplementRecordId,
  confirmIngredientDosePeriod,
  getSupplementPeriods,
  getSupplementRecordId,
  getSupplementStatus,
  localDateKey,
  normalizeSupplementUnit,
  recordSupplementSchedule,
  recordIngredientDoseChange,
  supplementDoseText,
} from './supplement-medication-domain.js';
import {
  aggregateSupplementContaminants,
  formatContaminantMass,
  formatSupplementQualityResult,
  isSupplementQualityIncludedInAI,
} from './supplement-quality.js';
import {
  applyIngredientDoseToPeriod,
  addIngredientRow,
  addPeriodRow,
  addQualityTestRow,
  collectInactiveIngredients,
  collectIngredients,
  collectPeriods,
  collectQualityTests,
  getElementValue,
  getFieldValue,
  getFormField,
  removeIngredientRow,
  removePeriodRow,
  removeQualityTestRow,
  rememberSupplementForm,
  supplementFormHasChanges,
  supplementFieldsChanged,
  supplementFormRecordChanged,
  sourceUrlParts,
  suppFormHtml,
  projectSupplementFormView,
  updateAllIngTotals,
  updateIngTotal,
  updateIngredientUnit,
} from './supplement-form-ui.js';
import {
  applySupplementImportDraft,
  clearPendingSupplementImport,
  discardSupplementImportDraft,
  fetchSupplementFromURL,
  getPendingSupplementImport,
  keepSafetyFocusedImportQuality,
  projectPendingImportReview,
  scanSupplementLabel,
} from './supplement-import-controller.js';

export {
  computeAllImpacts,
  computeSupplementImpact,
  effectiveTimesPerDay,
  ingredientDailyTotal,
  parseAmount,
  refreshSupplementImpact,
  renderSupplementImpact,
} from './supplement-impact.js';
export {
  getCurrentSupplements,
  getInactiveSupplements,
  getSupplementPeriods,
  getSupplementStatus,
  getSupplementsOverlappingRange,
  getUpcomingSupplements,
  isSupplementCurrent,
  isSupplementExpectedOnDate,
} from './supplement-medication-domain.js';
export { askAIMitoContext, renderSupplementsSection, projectSupplementsSection } from './supplement-dashboard.js';
export {
  addIngredientRow,
  addPeriodRow,
  addQualityTestRow,
  removeIngredientRow,
  removePeriodRow,
  removeQualityTestRow,
  updateAllIngTotals,
  updateIngTotal,
  updateIngredientUnit,
} from './supplement-form-ui.js';
export {
  applySupplementImportDraft,
  discardSupplementImportDraft,
  fetchSupplementFromURL,
  keepSafetyFocusedImportQuality,
  scanSupplementLabel,
} from './supplement-import-controller.js';

function closeSupplementModal() {
  closeSupplementsModalRuntime();
}

function withSupplementDraftCheck(action: () => unknown) {
  if (!supplementFormHasChanges()) { action(); return; }
  void showConfirmDialog('You have unsaved supplement changes. Discard them and continue?', {
    confirmLabel: 'Discard changes', tone: 'danger', ariaLabel: 'Unsaved supplement changes',
  }).then(confirmed => { if (confirmed) action(); });
}

function navigateSupplementView(category: string) {
  navigateSupplementsViewRuntime(category);
}

function refreshOpenSupplementsEditorOnSync({ modal }: { modal: HTMLElement | null }) {
  if (supplementFormHasChanges()) {
    showNotification('Synced data arrived. Your unsaved supplement edits are still open.', 'info');
    return;
  }
  const index = Number.parseInt(modal!.dataset.syncRefreshEditIdx || '', 10);
  const itemId = modal!.dataset.syncRefreshItemId || '';
  const supplements = (state.importedData as SupplementProfileOperations).supplements || [];
  let nextIndex = -1;
  if (Number.isInteger(index) && supplements[index]) {
    const indexItemId = getConfiguredArrayItemId('supplements', supplements[index]);
    if (!itemId || indexItemId === itemId) nextIndex = index;
  }
  if (nextIndex < 0 && itemId) {
    nextIndex = supplements.findIndex(item => getConfiguredArrayItemId('supplements', item) === itemId);
  }
  openSupplementsEditor(nextIndex >= 0 ? nextIndex : undefined);
}

if (typeof window !== 'undefined') bindDetailModalSyncRefresh('supplements', refreshOpenSupplementsEditorOnSync);

export function toggleSuppAccordion(index: number) {
  clearPendingSupplementImport();
  const addArea = document.getElementById('supp-add-form-area');
  if (addArea) addArea.innerHTML = '';
  const existing = document.querySelector('.supp-list-expanded');
  const clickedRow = document.querySelector(`.supp-list-item[data-idx="${index}"]`);
  if (existing) {
    const oldIndex = existing instanceof HTMLElement ? parseInt(existing.dataset.expandedIdx || '', 10) : NaN;
    existing.remove();
    document.querySelector(`.supp-list-item[data-idx="${oldIndex}"]`)?.classList.remove('supp-list-item-active');
    if (oldIndex === index) return;
  }
  if (!clickedRow) return;
  const supplement = (state.importedData as SupplementProfileOperations).supplements?.[index];
  if (!supplement) return;
  clickedRow.classList.add('supp-list-item-active');
  clickedRow.insertAdjacentHTML('afterend', renderSupplementExpanded({index: `${index}`, impact: projectSupplementImpact(supplement, index), form: projectSupplementFormView(index, supplement)}));
  rememberSupplementForm();
  document.querySelector('.supp-list-expanded')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function supplementEditorText(value: unknown): string {
  return String(value ?? '');
}

function projectSupplementQualityOverview(supplements: unknown): readonly SupplementQualityOverviewRow[] {
  const current = (Array.isArray(supplements) ? supplements : [])
    .filter(supplement => (getSupplementStatus as RawStatus)(supplement) === 'active');
  const groups = aggregateSupplementContaminants(current);
  if (!groups.length) return [];
  return groups.map(group => {
    const reported = group.entries.map(entry => ({ product: supplementEditorText(entry.product),
      result: supplementEditorText(formatSupplementQualityResult(entry.test)) }));
    const totalMcg = group.exactMcgPerDay + group.upperMcgPerDay;
    const total = group.summableCount
      ? `${group.upperMcgPerDay > 0 ? '≤ ' : ''}${formatContaminantMass(totalMcg)}${group.summableCount < group.reportedCount ? ` + ${group.reportedCount - group.summableCount} not summable` : ''}`
      : 'Not summable';
    const analyte = group.analyte ? group.analyte.charAt(0).toUpperCase() + group.analyte.slice(1) : '';
    return { analyte: supplementEditorText(analyte), reported, total: supplementEditorText(total) };
  });
}

export function projectSupplementsEditor(supplements: NonNullable<SupplementProfileOperations['supplements']>, editIndex: number | undefined, isEdit: boolean): SupplementEditorView {
  void suppActionAttrs('close-modal');
  const quality = projectSupplementQualityOverview(supplements);
  const rows: SupplementEditorRow[] = [];
  const hasRows = !!supplements.length;
  if (hasRows) {
    const formatDate = (date: unknown) => date && Number.isFinite(new Date(`${date}T00:00:00`).getTime())
      ? new Date(`${date}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : 'date not set';
    const statusOrder: Record<string, number> = { active: 0, scheduled: 1, paused: 2, ended: 3, planned: 4 };
    const statusLabels: Record<string, string> = { active: 'Current', scheduled: 'Upcoming', paused: 'Paused / between cycles', ended: 'History', planned: 'Planned' };
    const orderedRows = supplements.map((supplement, index) => ({ supplement, index, status: (getSupplementStatus as RawStatus)(supplement) }))
      .sort((a, b) => statusOrder[a.status]! - statusOrder[b.status]! || a.index - b.index);
    let previousStatus = '';
    for (const { supplement, index, status } of orderedRows) {
      const groupLabel = status !== previousStatus ? supplementEditorText(statusLabels[status]) : null;
      if (status !== previousStatus) previousStatus = status;
      const icon = supplement.type === 'medication' ? '💊' : '💧';
      const periods = (getSupplementPeriods as RawPeriods)(supplement);
      const dateRange = periods.length === 1
        ? `${formatDate(periods[0]!.start)} → ${periods[0]!.end ? formatDate(periods[0]!.end) : 'ongoing'}`
        : periods.map(period => `${formatDate(period.start)}→${period.end ? formatDate(period.end) : 'now'}`).join(' · ');
      const source = sourceUrlParts(supplement.sourceUrl || supplement.importProvenance?.url);
      const currentPeriod = periods.find(period => (period.start as string) <= localDateKey() && (!period.end || (period.end as string) >= localDateKey()));
      const recordedDose = supplementDoseText(currentPeriod?.dose)
        || (Array.isArray(currentPeriod?.ingredientDoses) && currentPeriod.ingredientDoses.length
          ? currentPeriod.ingredientDoses.map(dose => `${dose.ingredient ? `${dose.ingredient}: ` : ''}${supplementDoseText(dose)}`).join('; ')
          : '');
      const qualityAICount = (supplement.qualityTests || []).filter(test => isSupplementQualityIncludedInAI(test, supplement)).length;
      const ingredients = supplement.ingredients?.map(ingredient => {
        const total = recordedDose ? null : ingredientDailyTotal(ingredient, supplement);
        const times = effectiveTimesPerDay(ingredient, supplement);
        const timesText = !recordedDose && times && times > 1 ? ` × ${times}/day` : '';
        const totalText = total ? ` → ${formatSupplementTotal(total)}` : '';
        const name = supplementEditorText(ingredient.name);
        const amount = ingredient.amount ? ` ${supplementEditorText(ingredient.amount)}${recordedDose ? ' per serving' : ''}` : '';
        return { name, amount, times: supplementEditorText(timesText), total: supplementEditorText(totalText) };
      }).filter(() => true) || [];
      const active = isEdit && editIndex === index;
      const rowIndex = `${index}`;
      const ariaName = supplementEditorText(supplement.name);
      void suppActionAttrs('toggle-accordion', `data-supp-index="${index}"`);
      const name = supplementEditorText(supplement.name);
      const statusClass = `supp-status-badge supp-status-${status}`;
      const statusText = supplementEditorText(status === 'active' ? 'Current' : status);
      const dosage = supplement.dosage ? supplementEditorText(supplement.dosage) : null;
      const sourceView = source ? { url: supplementEditorText(source.url), host: supplementEditorText(source.host) } : null;
      const dose = recordedDose ? supplementEditorText(recordedDose) : null;
      const qualityText = supplement.qualityTests?.length
        ? `${supplement.qualityTests.length} laboratory result${supplement.qualityTests.length === 1 ? '' : 's'} kept separate from ingredients · ${qualityAICount} in AI context` : null;
      const note = supplement.note ? supplementEditorText(supplement.note) : null;
      const expanded = active ? { index: `${index}`, impact: projectSupplementImpact(supplement, index),
        form: projectSupplementFormView(index, supplement) } : null;
      rows.push({groupLabel, active, index: rowIndex, ariaName, icon, name, statusClass, statusText, dosage,
        dateRange, source: sourceView, dose, ingredients, qualityText, note, expanded});
    }
  }
  void suppActionAttrs('toggle-add-form');
  return {quality, hasRows, rows};
}

export function openSupplementsEditor(editIndex?: number) {
  const modal = document.getElementById('detail-modal');
  const overlay = document.getElementById('modal-overlay');
  if (!modal || !overlay) return;
  const supplements = (state.importedData as SupplementProfileOperations).supplements || [];
  clearPendingSupplementImport();
  const isEdit = typeof editIndex === 'number' && !!supplements[editIndex];
  modal.innerHTML = renderSupplementEditor(projectSupplementsEditor(supplements, editIndex, isEdit));
  rememberSupplementForm();
  modal!.dataset.syncRefreshKind = 'supplements';
  modal!.dataset.syncRefreshEditIdx = isEdit ? String(editIndex) : '';
  modal!.dataset.syncRefreshItemId = isEdit ? getConfiguredArrayItemId('supplements', supplements[editIndex]) || '' : '';
  openModalOverlay(overlay);
  if (isEdit) setTimeout(() => document.querySelector('.supp-list-expanded')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 100);
}

export function showAddSuppForm() {
  const area = document.getElementById('supp-add-form-area');
  if (!area) return;
  if (area.innerHTML.trim()) { area.innerHTML = ''; return; }
  clearPendingSupplementImport();
  const existing = document.querySelector('.supp-list-expanded');
  if (existing) {
    const oldIndex = existing instanceof HTMLElement ? parseInt(existing.dataset.expandedIdx || '', 10) : NaN;
    existing.remove();
    document.querySelector(`.supp-list-item[data-idx="${oldIndex}"]`)?.classList.remove('supp-list-item-active');
  }
  area.innerHTML = suppFormHtml(-1, null, projectPendingImportReview());
  rememberSupplementForm();
  setTimeout(() => {
    getFormField('supp-url')?.focus();
    area.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, 50);
}

function parseScheduleDetails(mode: string, details: string): { daysOfWeek?: number[]; intervalDays?: number } {
  if (mode === 'selected-days') {
    const names = ['sun(?:day)?', 'mon(?:day)?', 'tue(?:s(?:day)?)?', 'wed(?:nesday)?', 'thu(?:rs?(?:day)?)?', 'fri(?:day)?', 'sat(?:urday)?'];
    return { daysOfWeek: names.flatMap((name, day) => new RegExp(`\\b${name}s?\\b`, 'i').test(details) ? [day] : []) };
  }
  if (mode === 'interval') {
    const match = details.match(/(?:every\s*)?(\d+)\s*days?/i);
    const intervalDays = match ? Number(match[1]) : NaN;
    return Number.isInteger(intervalDays) && intervalDays > 0 ? { intervalDays } : {};
  }
  return {};
}

const scheduleFields = '#supp-schedule-mode, #supp-schedule-details, #supp-times, #supp-max-per-day';

function preserveUntouchedSupplementFields(entry: Record<string, unknown>, previous: Record<string, unknown> | null | undefined) {
  if (!previous) return;
  const fields = {
    name: '#supp-name', type: '#supp-type', dosage: '#supp-dosage', note: '#supp-note',
    periods: '#supp-periods', startDate: '#supp-periods', endDate: '#supp-periods', currentDose: '#supp-periods',
    schedule: scheduleFields, timesPerDay: scheduleFields,
    ingredients: '#supp-ingredients', inactiveIngredients: '#supp-inactive-ingredients',
    qualityTests: '#supp-quality-tests', qualityEvidenceScope: '#supp-quality-evidence-scope',
    sourceUrl: '#supp-url', servingSize: '#supp-serving-value, #supp-serving-unit',
    brand: '#supp-brand', genericName: '#supp-generic-name', dosageForm: '#supp-dosage-form',
    route: '#supp-route', labelDirections: '#supp-label-directions', reason: '#supp-reason', prescriber: '#supp-prescriber',
    lifecycle: '#supp-periods, #supp-end-reason',
  };
  for (const [key, selector] of Object.entries(fields)) {
    if (supplementFieldsChanged(selector)) continue;
    if (Object.hasOwn(previous, key)) entry[key] = structuredClone(previous[key]);
    else delete entry[key];
  }
}

let supplementSavePending = false;

/** Persist a detached intent; failed writes must leave both saved state and the draft intact. */
async function commitSupplementMutation(mutate: (snapshot: SupplementProfileOperations) => unknown) {
  if (supplementSavePending) return false;
  const profile = state.currentProfile;
  if (!profile) { showNotification('Select a profile before saving.', 'error'); return false; }
  supplementSavePending = true;
  const baseData = structuredClone(state.importedData);
  const snapshot = structuredClone(baseData) as SupplementProfileOperations;
  const controls = Array.from(document.querySelectorAll('#supp-form-panel input, #supp-form-panel select, #supp-form-panel textarea, #supp-form-panel button')).filter(control => control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLTextAreaElement || control instanceof HTMLButtonElement);
  const disabled = controls.map(control => control.disabled);
  controls.forEach(control => { control.disabled = true; });
  try {
    mutate(snapshot);
    return await (saveImportedDataForProfile as RawSave)(profile, snapshot, { baseData });
  } finally {
    controls.forEach((control, index) => { control.disabled = disabled[index]!; });
    supplementSavePending = false;
  }
}

export async function saveSupplement(index: number): Promise<boolean | void> {
  if (supplementFormRecordChanged()) {
    showNotification('This record changed elsewhere. Copy any unsaved edits, then close and reopen it before saving.', 'error');
    return;
  }
  const previous = index >= 0 ? (state.importedData as SupplementProfileOperations).supplements?.[index] : null;
  const periodsChanged = !previous || supplementFieldsChanged('#supp-periods');
  const scheduleChanged = !previous || supplementFieldsChanged(scheduleFields);
  const name = getFieldValue('supp-name').trim();
  const dosage = getFieldValue('supp-dosage').trim();
  const type = getFieldValue('supp-type');
  if (!name) { getFormField('supp-name')?.focus(); showNotification('Name is required', 'error'); return; }
  const missingStart = Array.from(document.querySelectorAll('#supp-periods .supp-period-start')).find(input => !getElementValue(input));
  if (periodsChanged && missingStart instanceof HTMLInputElement) {
    missingStart.focus();
    showNotification('Enter a start date for every period, or remove the empty period.', 'error');
    return;
  }
  const periods = collectPeriods();
  if (periodsChanged && !periods.length) { showNotification('At least one period is required', 'error'); return; }
  for (const period of periodsChanged ? periods : []) {
    if (!period.start) { showNotification('Each period needs a start date', 'error'); return; }
    if (period.end && period.end < period.start) { showNotification('Period end must be after start', 'error'); return; }
  }
  const sorted = [...periods].sort((a, b) => a.start.localeCompare(b.start));
  for (let periodIndex = 0; periodsChanged && periodIndex < sorted.length - 1; periodIndex += 1) {
    if ((sorted[periodIndex]!.end || '9999-12-31') >= sorted[periodIndex + 1]!.start) {
      showNotification('Periods must not overlap or share the same date', 'error');
      return;
    }
  }
  const pendingImport = getPendingSupplementImport();
  const ingredients = (collectIngredients as unknown as RawIngredientCollector)(pendingImport);
  const inactiveIngredients = collectInactiveIngredients();
  const qualityTests = (collectQualityTests as unknown as RawQualityCollector)(pendingImport);
  const timesRaw = getFieldValue('supp-times').trim();
  const timesPerDay = timesRaw ? parseFloat(timesRaw) : NaN;
  const scheduleMode = getFieldValue('supp-schedule-mode') || 'daily';
  const scheduleDetails = getFieldValue('supp-schedule-details').trim();
  const parsedSchedule = parseScheduleDetails(scheduleMode, scheduleDetails);
  if (scheduleChanged && ((scheduleMode === 'selected-days' && !parsedSchedule.daysOfWeek?.length)
    || (scheduleMode === 'interval' && !parsedSchedule.intervalDays))) {
    getFormField('supp-schedule-details')?.focus();
    showNotification(scheduleMode === 'selected-days' ? 'Enter weekdays, for example Mon/Wed/Fri.' : 'Enter an interval, for example every 3 days.', 'error');
    return;
  }
  if (scheduleChanged && timesRaw && (!Number.isFinite(timesPerDay) || timesPerDay <= 0 || timesPerDay > 99)) {
    getFormField('supp-times')?.focus();
    showNotification('Servings/day must be greater than zero. Use Pause when you stop taking it.', 'error');
    return;
  }
  const maxPerDayRaw = getFieldValue('supp-max-per-day').trim();
  const maxPerDay = maxPerDayRaw ? parseFloat(maxPerDayRaw) : NaN;
  const sourceUrlRaw = getFieldValue('supp-url').trim();
  let sourceUrl: URL | null = null;
  if (sourceUrlRaw && (!previous || supplementFieldsChanged('#supp-url'))) {
    try {
      sourceUrl = new URL(sourceUrlRaw);
      if (!['http:', 'https:'].includes(sourceUrl.protocol)) throw new Error('Invalid protocol');
    } catch {
      showNotification('Invalid product URL', 'error');
      return;
    }
  }
  const entry: EditedSupplementOperations = {
    ...(previous && typeof previous === 'object' ? previous : {}),
    id: (getSupplementRecordId as RawId)(previous) || createSupplementRecordId(),
    schemaVersion: previous?.schemaVersion ?? SUPPLEMENT_RECORD_VERSION,
    name, dosage, type,
    startDate: sorted[0]?.start,
    endDate: sorted[sorted.length - 1]?.end,
    note: getFieldValue('supp-note').trim(),
    periods: sorted,
    schedule: {
      ...(previous?.schedule && typeof previous.schedule === 'object' ? previous.schedule : {}),
      mode: scheduleMode,
      ...(scheduleDetails ? { details: scheduleDetails } : {}),
      ...(isFinite(maxPerDay) && maxPerDay > 0 ? { maxPerDay } : {}),
      ...parsedSchedule,
    },
    lifecycle: {
      ...(previous?.lifecycle && typeof previous.lifecycle === 'object' ? previous.lifecycle : {}),
      state: (() => {
        const today = localDateKey();
        if (sorted.some(period => (period.start as string) <= today && (!period.end || (period.end as string) > today))) return 'active';
        if (sorted.length > 0 && sorted.every(period => (period.start as string) > today)) return 'planned';
        return previous?.lifecycle?.state || 'ended';
      })(),
    },
    updatedAt: Date.now(),
  };
  if (!scheduleDetails) delete entry.schedule.details;
  if (!(isFinite(maxPerDay) && maxPerDay > 0)) delete entry.schedule.maxPerDay;
  if (scheduleMode !== 'selected-days') delete entry.schedule.daysOfWeek;
  if (scheduleMode !== 'interval') delete entry.schedule.intervalDays;
  if (ingredients) entry.ingredients = ingredients; else delete entry.ingredients;
  if (inactiveIngredients) entry.inactiveIngredients = inactiveIngredients; else delete entry.inactiveIngredients;
  if (qualityTests) {
    entry.qualityTests = qualityTests;
    entry.qualityEvidenceScope = getFieldValue('supp-quality-evidence-scope') || 'unknown';
  } else {
    delete entry.qualityTests;
    delete entry.qualityEvidenceScope;
  }
  if (scheduleMode !== 'prn' && isFinite(timesPerDay) && timesPerDay > 0) entry.timesPerDay = timesPerDay;
  else delete entry.timesPerDay;
  entry.schedule.timesPerDay = entry.timesPerDay ?? null;

  if (sourceUrl) entry.sourceUrl = sourceUrl.toString(); else delete entry.sourceUrl;
  for (const [field, id] of [['brand','supp-brand'],['genericName','supp-generic-name'],['dosageForm','supp-dosage-form'],['route','supp-route'],['labelDirections','supp-label-directions'],['reason','supp-reason'],['prescriber','supp-prescriber']] as const) {
    const value = getFieldValue(id).trim();
    if (value) entry[field] = value; else delete entry[field];
  }
  const lifecycleReason = getFieldValue('supp-end-reason').trim();
  if (lifecycleReason) {
    entry.lifecycle.reason = lifecycleReason;
    const latestPeriod = entry.periods[entry.periods.length - 1];
    if (latestPeriod?.end) latestPeriod.endReason = lifecycleReason;
  } else delete entry.lifecycle.reason;
  const servingValueRaw = getFieldValue('supp-serving-value').trim();
  const servingValue = servingValueRaw ? parseFloat(servingValueRaw) : NaN;
  const servingUnit = normalizeSupplementUnit(getFieldValue('supp-serving-unit'));
  if (isFinite(servingValue) || servingUnit) {
    entry.servingSize = { ...previous?.servingSize };
    if (isFinite(servingValue)) entry.servingSize.value = servingValue; else delete entry.servingSize.value;
    if (servingUnit) entry.servingSize.unit = servingUnit; else delete entry.servingSize.unit;
  } else delete entry.servingSize;
  preserveUntouchedSupplementFields(entry, previous);
  if (scheduleChanged || periodsChanged) entry.periods = (recordSupplementSchedule as RawPeriodSchedule)(previous, (getSupplementPeriods as RawPeriods)(entry), entry.schedule || { mode: 'daily', timesPerDay: entry.timesPerDay ?? null });
  const ingredientsChanged = !previous || supplementFieldsChanged('#supp-ingredients');
  if (ingredientsChanged || scheduleChanged) (recordIngredientDoseChange as RawIngredientChange)(entry, localDateKey(), previous);
  if (Array.isArray(entry.periods) && entry.periods.length > 1) {
    entry.periods.sort((a, b) => String(a.start || '').localeCompare(String(b.start || '')));
    entry.startDate = entry.periods[0]?.start;
    entry.endDate = entry.periods[entry.periods.length - 1]?.end;
  }
  if (periodsChanged || ingredientsChanged || scheduleChanged) {
    const today = localDateKey();
    const currentOrLatest = (getSupplementPeriods as RawPeriods)(entry).find(p => (p.start as string) <= today && (!p.end || (p.end as string) >= today))
      || (getSupplementPeriods as RawPeriods)(entry).at(-1);
    const latestDose = currentOrLatest?.dose;
    if (latestDose) entry.currentDose = latestDose; else delete entry.currentDose;
  }
  if (pendingImport?.draft?.source?.reviewed) {
    const draft = pendingImport.draft;
    const fields = ['product', 'genericName', 'brand', 'type', 'dosageForm', 'route', 'servingSize', 'labelDirections', 'ingredients', 'inactiveIngredients', 'qualityTests'];
    entry.importProvenance = {
      ...draft.source,
      reviewedAt: Date.now(),
      fields: Object.fromEntries(fields.filter(field => draft[field] && (!Array.isArray(draft[field]) || draft[field].length)).map(field => [field, {
        source: draft.fieldSources?.[field] || draft.source.kind,
        confidence: draft.confidence,
        deterministic: draft.source.deterministicFields.includes(field),
      }])),
    };
    if (draft.warnings.length) entry.labelWarnings = [...draft.warnings];
  }
  const profile = state.currentProfile;
  const form = document.getElementById('supp-form-panel');
  const saved = await commitSupplementMutation(snapshot => {
    if (index >= 0) (replaceImportedArrayItem as RawReplace)(snapshot, 'supplements', index, entry);
    else appendImportedArrayItem(snapshot, 'supplements', entry);
  });
  if (!saved || state.currentProfile !== profile) return saved;
  showNotification(index >= 0 ? 'Changes saved' : 'Item added', 'success');
  if (document.getElementById('supp-form-panel') === form) {
    refreshSupplementSurfaces((state.importedData as SupplementProfileOperations).supplements!.findIndex(item => (getSupplementRecordId as RawId)(item) === entry.id));
  }
  return true;
}

function refreshSupplementSurfaces(editIndex?: number) {
  const section = document.querySelector('.supp-timeline-section');
  if (section) section.outerHTML = renderSupplementsSection();
  openSupplementsEditor(editIndex);
}

function previousDateKey(dateKey: unknown) {
  const date = new Date(`${dateKey}T12:00:00`);
  date.setDate(date.getDate() - 1);
  return localDateKey(date);
}

async function closeSupplementPeriod(index: number, lifecycleState: 'paused' | 'ended') {
  const previous = (state.importedData as SupplementProfileOperations).supplements?.[index];
  if (!previous) return;
  const today = localDateKey();
  const formMatches = Number.parseInt(document.getElementById('supp-form-panel')?.getAttribute('data-edit-index') || '', 10) === index;
  const reason = formMatches ? getFieldValue('supp-end-reason').trim() : '';
  let changed = false;
  const periods = (getSupplementPeriods as RawPeriods)(previous).map(period => {
    if (period?.start && (period.start as string) <= today && (!period.end || (period.end as string) >= today)) {
      changed = true;
      return { ...period, end: today, ...(reason ? { endReason: reason } : {}) };
    }
    return { ...period };
  });
  if (!changed) { showNotification('This item has no open period to close.', 'info'); return; }
  const entry = {
    ...previous, periods,
    startDate: periods[0]?.start || previous.startDate,
    endDate: periods[periods.length - 1]?.end || null,
    lifecycle: { ...(previous.lifecycle || {}), state: lifecycleState, changedAt: Date.now(), ...(reason ? { reason } : {}) },
    updatedAt: Date.now(),
  };
  const profile = state.currentProfile;
  if (await commitSupplementMutation(snapshot => (replaceImportedArrayItem as RawReplace)(snapshot, 'supplements', index, entry)) && state.currentProfile === profile) {
    showNotification(lifecycleState === 'paused' ? 'Item paused and moved out of Current' : 'Item ended and moved to History', 'success');
    refreshSupplementSurfaces(index);
  }
}

export function pauseSupplement(index: number) { return closeSupplementPeriod(index, 'paused'); }
export function endSupplement(index: number) { return closeSupplementPeriod(index, 'ended'); }

export async function restartSupplement(index: number) {
  const previous = (state.importedData as SupplementProfileOperations).supplements?.[index];
  if (!previous) return;
  if ((getSupplementStatus as RawStatus)(previous) === 'active') { showNotification('This item is already current.', 'info'); return; }
  const today = localDateKey();
  if ((getSupplementPeriods as RawPeriods)(previous).some(period => (period.start as string) > today)) {
    showNotification('This item has a planned period. Edit its dates before restarting.', 'info');
    return;
  }
  const periods = (getSupplementPeriods as RawPeriods)(previous).map(period => ({ ...period }));
  const latest = periods[periods.length - 1];
  if (latest?.end === today) {
    latest.end = null;
    delete latest.endReason;
  } else periods.push({ start: today, end: null,
    ...(latest?.dose || previous.currentDose ? { dose: latest?.dose || previous.currentDose } : {}),
    ...(latest?.ingredientDoses ? { ingredientDoses: latest.ingredientDoses.map(dose => ({ ...dose })) } : {}),
    ...(previous.schedule || latest?.schedule ? { schedule: { ...(previous.schedule || latest!.schedule) } } : {}),
  });
  const nextLifecycle = { ...(previous.lifecycle || {}), state: 'active', changedAt: Date.now() };
  delete nextLifecycle.reason;
  const entry = {
    ...previous, periods, startDate: periods[0]?.start || today, endDate: null,
    lifecycle: nextLifecycle, updatedAt: Date.now(),
  };
  (recordIngredientDoseChange as RawIngredientChange)(entry, localDateKey(), previous);
  const profile = state.currentProfile;
  if (await commitSupplementMutation(snapshot => (replaceImportedArrayItem as RawReplace)(snapshot, 'supplements', index, entry)) && state.currentProfile === profile) {
    showNotification('Item restarted. Review the current dose and schedule.', 'success');
    refreshSupplementSurfaces(index);
  }
}

export function beginSupplementDoseChange(index: number) {
  const previous = (state.importedData as SupplementProfileOperations).supplements?.[index];
  if (!previous || (getSupplementStatus as RawStatus)(previous) !== 'active') return;
  const today = localDateKey();
  const rows = Array.from(document.querySelectorAll('#supp-periods .supp-period-row'));
  const openRow = rows.find(row => {
    const start = getElementValue(row.querySelector('.supp-period-start'));
    const end = getElementValue(row.querySelector('.supp-period-end'));
    return start && start <= today && (!end || end >= today);
  });
  if (openRow && getElementValue(openRow.querySelector('.supp-period-start')) === today) {
    const dose = openRow.querySelector('.supp-period-dose');
    if (dose instanceof HTMLElement) dose.focus();
    showNotification('Today’s period already exists. Edit its dose, then Save changes.', 'info');
    return;
  }
  // Removing a staged dose-change row leaves the previous period closed.
  // Allow the user to create today's row again without reopening history.
  if (rows.some(row => {
    if (row === openRow) return false;
    const start = getElementValue(row.querySelector('.supp-period-start'));
    const end = getElementValue(row.querySelector('.supp-period-end'));
    return !start || start >= today || (end && end >= today);
  })) {
    showNotification('Review the period dates first: today’s new dose must not overlap another period.', 'info');
    return;
  }
  const end = openRow?.querySelector('.supp-period-end');
  const previousEnd = getElementValue(end ?? null);
  const doseInput = openRow?.querySelector('.supp-period-dose');
  const originalIndex = Number.parseInt(openRow?.getAttribute('data-original-index') || '', 10);
  const original = (getSupplementPeriods as RawPeriods)(previous)[originalIndex];
  let newDose = '';
  // If the user types first and then chooses a new dose, keep the saved
  // historical amount and move their edit into the new period.
  if (doseInput instanceof HTMLInputElement && original && doseInput.value !== supplementDoseText(original.dose)) {
    newDose = doseInput.value;
    (doseInput as { value: unknown }).value = supplementDoseText(original.dose);
  }
  if (end instanceof HTMLInputElement) end.value = previousDateKey(today);
  addPeriodRow({ start: today, end: previousEnd || null, dose: newDose }, openRow, previousEnd);
  const doseInputs = document.querySelectorAll('#supp-periods .supp-period-dose');
  const latestDose = doseInputs[doseInputs.length - 1];
  if (latestDose instanceof HTMLElement) latestDose.focus();
  showNotification('New period starts today. Enter its dose, then Save changes.', 'info');
}

export async function deleteSupplement(index: number) {
  const supplement = (state.importedData as SupplementProfileOperations).supplements?.[index];
  if (!supplement) return;
  const profile = state.currentProfile;
  const expectedRecord = JSON.stringify(supplement);
  const confirmed = await showConfirmDialog(`Permanently delete "${supplement.name}" and its full usage history? Ending it keeps the history and is usually better.`, {
    confirmLabel: 'Delete permanently', tone: 'danger', ariaLabel: 'Delete supplement or medication',
  });
  if (!confirmed || state.currentProfile !== profile || JSON.stringify((state.importedData as SupplementProfileOperations).supplements?.[index]) !== expectedRecord) return;
  if (!await commitSupplementMutation(snapshot => (deleteImportedArrayItem as RawDelete)(snapshot, 'supplements', index)) || state.currentProfile !== profile) return;
  showNotification(`"${supplement.name}" removed`, 'info');
  const section = document.querySelector('.supp-timeline-section');
  if (section) section.outerHTML = renderSupplementsSection();
  if ((state.importedData as SupplementProfileOperations).supplements!.length) openSupplementsEditor();
  else {
    closeSupplementModal();
    const activeNav = document.querySelector('.nav-item.active');
    navigateSupplementView(activeNav instanceof HTMLElement ? activeNav.dataset.category || 'dashboard' : 'dashboard');
  }
}

initSupplementActionDelegates({
  applyIngredientDoseToPeriod,
  openEditor: index => withSupplementDraftCheck(() => openSupplementsEditor(index)),
  toggleAccordion: index => withSupplementDraftCheck(() => toggleSuppAccordion(index)),
  toggleAddForm: () => withSupplementDraftCheck(showAddSuppForm),
  closeModal: () => withSupplementDraftCheck(closeSupplementModal),
  askMito: askAIMitoContext,
  addIngredient: addIngredientRow,
  removeIngredient: removeIngredientRow,
  addQualityTest: addQualityTestRow,
  removeQualityTest: removeQualityTestRow,
  addPeriod: addPeriodRow,
  removePeriod: removePeriodRow,
  fetchUrl: fetchSupplementFromURL,
  triggerLabelPicker: () => document.getElementById('supp-label-input')?.click(),
  scanLabel: scanSupplementLabel,
  save: saveSupplement,
  delete: deleteSupplement,
  pause: index => withSupplementDraftCheck(() => pauseSupplement(index)),
  end: index => withSupplementDraftCheck(() => endSupplement(index)),
  restart: index => withSupplementDraftCheck(() => restartSupplement(index)),
  changeDose: beginSupplementDoseChange,
  applyImport: applySupplementImportDraft,
  keepSafetyQuality: keepSafetyFocusedImportQuality,
  discardImport: discardSupplementImportDraft,
  refreshImpact: refreshSupplementImpact,
  updateIngredientTotal: updateIngTotal,
  updateAllIngredientTotals: updateAllIngTotals,
  updateIngredientUnit,
});


/** Commit only the dated ingredient confirmation the user just previewed. */
export async function saveSupplementIngredientPeriod(id: unknown, periodIndex: number, expectedRecord: unknown) {
  const profile = state.currentProfile;
  const records = (state.importedData as SupplementProfileOperations).supplements || [];
  const index = records.findIndex(record => (getSupplementRecordId as RawId)(record) === id);
  if (!profile || index < 0 || records.filter(record => (getSupplementRecordId as RawId)(record) === id).length !== 1
      || JSON.stringify(records[index]) !== expectedRecord) return false;
  const confirmed = (confirmIngredientDosePeriod as RawConfirmPeriod)(records[index], periodIndex);
  if (!confirmed) return false;
  const baseData = structuredClone(state.importedData);
  const snapshot = structuredClone(baseData) as SupplementProfileOperations;
  (replaceImportedArrayItem as RawReplace)(snapshot, 'supplements', index, confirmed);
  const saved = await (saveImportedDataForProfile as RawSave)(profile, snapshot, { baseData });
  if (saved && state.currentProfile === profile) showNotification('Dose dates saved', 'success');
  return saved;
}
