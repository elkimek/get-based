import {tsStaticStyles} from './ts-static-ui-inline-style-map.generated.js';
import {captureMarkerDetailText,projectMarkerDetailAction} from './marker-detail-projection.js';
import { renderMarkerDetailEditor } from './marker-detail-results-presentation.js';
// marker-detail-editing.js — Marker value, range, and note mutation workflows

import { state } from './state.js';
import { validateMarkerRange } from './marker-range-core.js';
import { profileDataValuesEqual } from './profile-data-writes.js';
import { showNotification, showConfirmDialog, showPromptDialog } from './utils.js';
import { getActiveData, updateHeaderDates, convertDisplayToSI } from './data.js';
import {
  buildMarkerDetailSidebarRuntime,
  navigateMarkerDetailRuntime,
} from './marker-detail-runtime.js';
import {
  deleteManualMarkerValue,
  editManualMarkerValue,
  getMarkerValueNote,
  revertManualMarkerValue,
  revertRefRangeOverride,
  saveManualMarkerValue,
  saveMarkerNoteText,
  saveMarkerValueNote,
  saveRefRangeOverride,
  deleteMarkerNoteText,
  deleteMarkerValueNote,
} from './marker-detail-store.js';
import { identifyLabPanels, labPanelId } from './lab-panel-identity.js';
import { getMarkerStorageDotKey } from './marker-placement.js';
import {
  convertCanonicalToInputUnit,
  convertUnitInputToCanonical,
} from './unit-profiles.js';

import type { PlacementViewMarker } from './marker-placement.js';
interface MarkerEditingCalls {
  navigate: typeof navigateMarkerDetailRuntime;
  buildSidebar: typeof buildMarkerDetailSidebarRuntime;
  showDetailModal(id?: string, opts?: unknown): unknown;
  openManualEntryForm(id?: string, prefillDate?: string): unknown;
  closeModal(): unknown;
}
interface RegistryRangeReader extends PlacementViewMarker { optimalMin?: unknown; optimalMax?: unknown; refMin?: unknown; refMax?: unknown }
interface RawInputWriter extends Omit<HTMLInputElement, 'value'> { value: unknown }
const markerDetailDeps: MarkerEditingCalls = ({
  navigate: navigateMarkerDetailRuntime,
  buildSidebar: buildMarkerDetailSidebarRuntime,
  showDetailModal: () => {},
  openManualEntryForm: () => {},
  closeModal: () => {},
});

export function configureMarkerDetailEditing(deps: unknown = {}) {
  Object.assign(markerDetailDeps, deps);
}

function showDetailModal(id?: string, opts?: unknown) {
  return markerDetailDeps.showDetailModal(id, opts);
}

function openManualEntryForm(id?: string, prefillDate?: string) {
  return markerDetailDeps.openManualEntryForm(id, prefillDate);
}

function buildSidebar() {
  return markerDetailDeps.buildSidebar();
}

function closeModal() {
  return markerDetailDeps.closeModal();
}

function resolveMarkerPathInCategories<T extends { markers?: Record<string, unknown> }>(categories: Record<string, T> | null | undefined, id: string) {
  if (!categories || !id) return null;
  for (const [catKey, cat] of Object.entries(categories)) {
    if (!id.startsWith(catKey + '_')) continue;
    const mKey = id.slice(catKey.length + 1);
    if (cat?.markers && Object.prototype.hasOwnProperty.call(cat.markers, mKey)) {
      return { categoryKey: catKey, markerKey: mKey, marker: cat.markers[mKey] };
    }
  }
  for (const [catKey, cat] of Object.entries(categories)) {
    for (const [mKey, candidate] of Object.entries(cat?.markers || {})) {
      const dotKey = (candidate as PlacementViewMarker | null | undefined)?.storageDotKey;
      if (typeof dotKey === 'string' && dotKey.replace('.', '_') === id) {
        return { categoryKey: catKey, markerKey: mKey, marker: candidate };
      }
    }
  }
  return null;
}

function storageDotKeyForId(id: string, marker: PlacementViewMarker | null | undefined = state.markerRegistry[id] as PlacementViewMarker | null | undefined) {
  return getMarkerStorageDotKey(marker, id);
}

type ReviewedDay = NonNullable<typeof state.importedData.entries>;
const manualEntryOwners = new WeakMap<HTMLInputElement, () => boolean>();
export function bindManualEntryOwner(input: HTMLInputElement, profile: string, root: typeof state.importedData, units: string, date: string, entries: ReviewedDay, dotKey: string, note: string) {
  manualEntryOwners.set(input, () => state.currentProfile === profile && state.importedData === root && state.unitSystem === units
    && (document.querySelector<HTMLInputElement>('#me-date')?.value === date)
    && (root.markerValueNotes?.[`${dotKey}:${date}`] || '') === note
    && profileDataValuesEqual((root.entries || []).filter(entry => entry.date === date), entries));
}
function captureLabReview(date: string) {
  const root = state.importedData, profile = state.currentProfile, units = state.unitSystem;
  const rows = structuredClone((root.entries || []).filter(entry => entry.date === date));
  const owns = () => state.currentProfile === profile && state.importedData === root && state.unitSystem === units;
  const current = () => owns() && profileDataValuesEqual((root.entries || []).filter(entry => entry.date === date), rows);
  return {rows, owns, current};
}

export async function saveManualEntry(id: string, opts: {keepOpen?: unknown} = {}) {
  const { keepOpen = false } = opts;
  const dateInput = (document.getElementById('me-date') as HTMLInputElement | null);
  const valueInput = (document.getElementById('me-value') as HTMLInputElement | null);
  const noteField = (document.getElementById('me-note') as HTMLTextAreaElement | HTMLInputElement | null);
  const unitInput = (document.getElementById('me-unit') as HTMLInputElement | null);
  const sampleTimeInput = (document.getElementById('me-sample-time') as HTMLInputElement | null);
  const fastingInput = (document.getElementById('me-fasting') as HTMLSelectElement | null);
  if (!dateInput || !valueInput) return;
  const date = dateInput.value;
  const value = parseFloat(valueInput.value);
  // Cap notes at 500 chars to defend against runaway paste — matches the
  // wearable-manual.js `_sanitizeNote` ceiling. Notes flow into IDB +
  // sync payloads + AI context; a few-MB paste would bloat all three.
  const noteRaw = noteField ? noteField.value.trim() : '';
  const noteText = noteRaw.length > 500 ? noteRaw.slice(0, 500) : noteRaw;
  if (!date) { showNotification('Please enter a date', 'error'); return; }
  if (isNaN(value)) { showNotification('Please enter a valid number', 'error'); return; }
  // Always re-resolve marker from getActiveData (not state.markerRegistry):
  // the registry may hold a marker.unit captured under a different unit-system
  // mode, which would break the unit-picker comparison below.
  const resolvedEntry = resolveMarkerPathInCategories(getActiveData().categories, id);
  const marker = (resolvedEntry?.marker ?? null) as ReturnType<typeof getActiveData>['categories'][string]['markers'][string] | null;
  const dotKey = storageDotKeyForId(id, marker) || (resolvedEntry ? `${resolvedEntry.categoryKey}.${resolvedEntry.markerKey}` : null);
  if (!dotKey) return;
  // Unit-picker integration: if the user selected the alternate unit, the
  // range sanity check needs alt-unit-space refs (otherwise typing "90 mg/dL"
  // against an SI ref range of 4–6 mmol/L would always trigger the warning).
  const inputUnit = unitInput?.value || marker?.unit || '';
  const usingAltUnit = !!(marker && inputUnit && inputUnit !== marker.unit);
  const customCanonicalUnit = state.importedData?.customMarkers?.[dotKey]?.unit || null;
  let checkRefMin = marker?.refMin, checkRefMax = marker?.refMax, checkUnit = marker?.unit;
  if (marker && usingAltUnit) {
    // Express the marker's reference range in the user's chosen unit so the
    // sanity check compares like-with-like. Refs come from getActiveData in
    // *display* units (US-converted in US mode), so round-trip through SI:
    // display → canonical → inputUnit. This remains secondary-unit aware
    // (e.g. mg/L for Lp(a)) and also understands the ANZ profile.
    const refMinSI = marker.refMin != null ? convertDisplayToSI(dotKey, marker.refMin) : null;
    const refMaxSI = marker.refMax != null ? convertDisplayToSI(dotKey, marker.refMax) : null;
    checkRefMin = refMinSI != null
      ? convertCanonicalToInputUnit(dotKey, refMinSI, inputUnit, state.unitSystem, customCanonicalUnit)
      : null;
    checkRefMax = refMaxSI != null
      ? convertCanonicalToInputUnit(dotKey, refMaxSI, inputUnit, state.unitSystem, customCanonicalUnit)
      : null;
    checkUnit = inputUnit;
  }
  const review = captureLabReview(date);
  const chooser = document.getElementById('me-sample') as HTMLSelectElement | null;
  const choice = chooser?.value;
  const panels = identifyLabPanels(review.rows);
  const newPanel = choice === '__new__' && panels.length > 0;
  const panelId = choice && choice !== '__new__' ? choice : undefined;
  const existingEntry = panelId ? panels.find(panel => labPanelId(panel) === panelId) : newPanel ? null : panels.length === 1 ? panels[0] : null;
  if (panelId && !existingEntry || !newPanel && !panelId && panels.length > 1) {
    showNotification('Choose which sample to edit.', 'error'); return;
  }
  const authorized = () => review.current() && (manualEntryOwners.get(valueInput)?.() ?? true) && document.getElementById('me-value') === valueInput;
  const stale = () => { if (authorized()) return false; showNotification('This sample or profile changed. Reopen the entry to review its current values.', 'error'); return true; };
  if (stale()) return;
  // Range sanity check: catches decimal/unit slips (e.g. typing 100 mg/dL when SI ref is 4–6 mmol/L).
  if (marker) {
    let warn: string | null = null;
    const allowsNegative = (checkRefMin != null && checkRefMin < 0)
      || (marker.optimalMin != null && marker.optimalMin < 0)
      || dotKey === 'calculatedRatios.atherogenicIndexPlasma'
      || dotKey === 'calculatedRatios.freeWaterDeficit';
    if (value < 0 && !allowsNegative) warn = `${value} is negative — values are usually 0 or positive.`;
    else if (checkRefMax != null && checkRefMax > 0 && value > checkRefMax * 10) warn = `${value} is much higher than the reference range (${checkRefMin ?? '?'}–${checkRefMax} ${checkUnit}). Did you enter the right unit?`;
    else if (checkRefMin != null && checkRefMin > 0 && value < checkRefMin / 10) warn = `${value} is much lower than the reference range (${checkRefMin}–${checkRefMax ?? '?'} ${checkUnit}). Did you enter the right unit?`;
    if (warn && !await showConfirmDialog(`${warn}\n\nSave anyway?`)) return;
  }
  // Duplicate-date check: an existing value for this marker on the same date.
  if (stale()) return;
  const priorValue = existingEntry?.markers?.[dotKey];
  if (typeof priorValue === 'number') {
    const displayVal = convertCanonicalToInputUnit(dotKey, priorValue, inputUnit, state.unitSystem, customCanonicalUnit);
    const unit = inputUnit;
    if (!await showConfirmDialog(`A value of ${displayVal} ${unit} already exists for ${date}. Overwrite?`)) return;
  }
  // Resolve every selectable input unit back to the canonical stored value.
  // The unit profile affects presentation only; saved data stays portable.
  const storedValue = convertUnitInputToCanonical(
    dotKey,
    value,
    inputUnit,
    state.unitSystem,
    customCanonicalUnit,
  );
  const fasting = fastingInput?.value === 'fasting' ? true
    : fastingInput?.value === 'not-fasting' ? false
      : null;
  if (stale()) return;
  const saved = await saveManualMarkerValue({
    ...(panelId ? {panelId} : {}), ...(newPanel ? {newPanel} : {}), dotKey,
    date,
    storedValue,
    noteText,
    collectionContext: {
      sampleTime: sampleTimeInput?.value || null,
      fasting,
    },
  }, authorized);
  if (!saved || !review.owns()) return;
  // Remember the date session-wide so the next manual entry defaults to it.
  try { sessionStorage.setItem('labcharts-last-manual-date', date); } catch (_) {}
  buildSidebar();
  updateHeaderDates();
  const data = getActiveData();
  const navCat = resolveMarkerPathInCategories(data.categories, id)?.categoryKey || "dashboard";
  showNotification(`Added ${state.markerRegistry[id]?.name || id}: ${value} on ${date}`, 'success');
  if (keepOpen) {
    // Rebuild page underneath, re-open the manual-entry form with the same id + date.
    // Form re-render is in-place (modal.innerHTML), so no flicker.
    markerDetailDeps.navigate(navCat);
    openManualEntryForm(id, date);
  } else {
    closeModal();
    markerDetailDeps.navigate(navCat);
    // Re-open detail modal so user stays in context (#29)
    setTimeout(() => { if (review.owns()) showDetailModal(id); }, 50);
  }
}

export function saveAndAddAnotherManualEntry(id: string) {
  return saveManualEntry(id, { keepOpen: true });
}

export async function deleteMarkerValue(id: string, date: string, panelId?: string) {
  const dotKey = storageDotKeyForId(id);
  if (!dotKey) return;
  if (!state.importedData.entries) return;
  const review = captureLabReview(date);
  const panels = identifyLabPanels(review.rows);
  const entry = panelId ? panels.find(panel => labPanelId(panel) === panelId) : panels.length === 1 ? panels[0] : null;
  if (!entry?.markers || !Object.hasOwn(entry.markers, dotKey)) return;
  if (await showConfirmDialog(`Delete this value (${date})? This can't be undone.`)) {
    if (!review.current()) { showNotification('This sample or profile changed. Review its current values.', 'error'); return; }
    const deleted = await deleteManualMarkerValue(dotKey, date, { ...(panelId ? { panelId } : {}) }, review.current);
    if (!deleted || !review.owns()) return;
    buildSidebar();
    updateHeaderDates();
    // Re-open the detail modal to show updated values. buildSidebar
    // resets .active to Dashboard, so use state.currentView (kept in
    // sync by navigate) instead of re-reading the DOM.
    markerDetailDeps.navigate(state.currentView || "dashboard");
    showDetailModal(id);
    showNotification(`Removed value from ${date}`, 'info');
  }
}

export function editMarkerValue(id: string, date: string, currentValue: unknown, event: Event, panelId?: string) {
  const el = (event.target as Element).closest('.mv-value');
  if (!el || el.querySelector('input')) return;
  const input = document.createElement('input');
  input.type = 'number';
  input.step = 'any';
  (input as RawInputWriter).value = currentValue;
  input.className = 'ref-edit-input';
  input.style.cssText = tsStaticStyles.editorInput;
  el.textContent = '';
  el.appendChild(input);
  input.focus();
  input.select();
  const review = captureLabReview(date);
  let cancelled = false;
  let saveStarted = false;
  const save = async () => {
    if (cancelled) return;
    if (saveStarted) return;
    saveStarted = true;
    const newValue = parseFloat(input.value);
    if (isNaN(newValue)) { showDetailModal(id); return; }
    // No-op if the value didn't change — don't flip provenance to manual.
    if (newValue === (parseFloat as (value: unknown) => number)(currentValue)) { showDetailModal(id); return; }
    const dotKey = storageDotKeyForId(id);
    if (!dotKey) return;
    const storedValue = convertDisplayToSI(dotKey, newValue);
    if (!review.current()) { showNotification('This sample or profile changed. Review its current values.', 'error'); return; }
    const updated = await editManualMarkerValue({ dotKey, date, storedValue, ...(panelId ? { panelId } : {}) }, review.current);
    if (!updated || !review.owns()) { saveStarted = false; return; }
    // Rebuild the underlying view so Table/Heatmap/Chart reflect the edit.
    markerDetailDeps.navigate(state.currentView || 'dashboard');
    showDetailModal(id);
  };
  input.addEventListener('blur', () => { void save(); });
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); void save(); }
    else if (e.key === 'Escape') { cancelled = true; showDetailModal(id); }
  });
}

export async function revertMarkerValue(id: string, date: string, panelId?: string) {
  const dotKey = storageDotKeyForId(id);
  if (!dotKey) return;
  const updated = await revertManualMarkerValue(dotKey, date, { ...(panelId ? { panelId } : {}) });
  if (!updated) return;
  // Rebuild the underlying view so Table/Heatmap/Chart reflect the revert.
  markerDetailDeps.navigate(state.currentView || 'dashboard');
  showDetailModal(id);
}

export async function editValueNote(id: string, date: string) {
  if (!id || !date) return;
  const dotKey = storageDotKeyForId(id);
  if (!dotKey) return;
  const current = getMarkerValueNote(dotKey, date);
  const result = await showPromptDialog(
    current ? `Edit note for ${date}` : `Add note for ${date}`,
    { defaultValue: current, placeholder: 'e.g. fasted 14h, post-workout, different lab', okLabel: 'Save' }
  );
  // showPromptDialog collapses cancel + empty-submit to null. Treat null as
  // "no change" — explicit deletion is via the dedicated × affordance.
  if (result === null) return;
  // Cap to match saveManualEntry — defends against runaway paste flowing
  // into IDB, sync payloads, and AI context.
  const capped = result.length > 500 ? result.slice(0, 500) : result;
  await saveMarkerValueNote(dotKey, date, capped);
  showDetailModal(id);
}

export async function deleteValueNote(id: string, date: string) {
  if (!id || !date) return;
  if (!await showConfirmDialog(`Remove the note for ${date}?`)) return;
  const dotKey = storageDotKeyForId(id);
  if (!dotKey) return;
  const changed = await deleteMarkerValueNote(dotKey, date);
  if (changed) showDetailModal(id);
}

const rangeEditOwners = new WeakMap<Element, { profile: string; root: typeof state.importedData; key: string; units: string; override: unknown }>();
export function editRefRange(id: string, type: string, evt: Event) {
  const marker = state.markerRegistry[id] as RegistryRangeReader | null | undefined;
  if (!marker) return;
  const isOptimal = type === 'optimal';
  const curMin = isOptimal ? marker.optimalMin : marker.refMin;
  const curMax = isOptimal ? marker.optimalMax : marker.refMax;
  const label = isOptimal ? 'Optimal' : 'Reference';

  const span = evt.target instanceof Element ? evt.target.closest('.ref-editable') : null;
  if (!span) return;

  // Replace span with inline inputs
  const form = document.createElement('span');
  form.className = 'ref-edit-form';
  const key = storageDotKeyForId(id);
  if (!key) return;
  rangeEditOwners.set(form, { profile: state.currentProfile, root: state.importedData, key, units: state.unitSystem, override: structuredClone(state.importedData.refOverrides?.[key] ?? null) });
  form.innerHTML = renderMarkerDetailEditor({ kind: "reference", label: `${captureMarkerDetailText(label)}`, minimum: `${captureMarkerDetailText(curMin ?? '')}`,
    clearMinimum: projectMarkerDetailAction('clear-ref-edit-field', { field: 'min' }), maximum: `${captureMarkerDetailText(curMax ?? '')}`,
    clearMaximum: projectMarkerDetailAction('clear-ref-edit-field', { field: 'max' }),
    saveActions: projectMarkerDetailAction('save-ref-range', { id, type }),
  });
  span.replaceWith(form);
  (form.querySelector('#ref-edit-min') as HTMLElement | null)?.focus();

  // Enter to save
  form.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); saveRefRange(id, type); } });
  // Escape to cancel
  form.addEventListener('keydown', e => { if (e.key === 'Escape') showDetailModal(id); });
}

export async function saveRefRange(id: string, type: string) {
  const dotKey = storageDotKeyForId(id);
  if (!dotKey) return;
  const minEl = (document.getElementById('ref-edit-min') as HTMLInputElement | null);
  const maxEl = (document.getElementById('ref-edit-max') as HTMLInputElement | null);
  if (!minEl || !maxEl) return;
  const form = minEl.closest('.ref-edit-form'), owner = form ? rangeEditOwners.get(form) : undefined;
  if (owner && (state.currentProfile !== owner.profile || state.importedData !== owner.root || dotKey !== owner.key || state.unitSystem !== owner.units || !profileDataValuesEqual(owner.override, state.importedData.refOverrides?.[dotKey] ?? null))) {
    showNotification('The profile, units or range changed while editing. Reopen the range editor; your current values have been kept.', 'error'); return;
  }
  let newMin = minEl.value.trim() !== '' ? Number(minEl.value) : null;
  let newMax = maxEl.value.trim() !== '' ? Number(maxEl.value) : null;

  // If user is in US mode, convert back to SI for storage (overrides are applied before unit conversion)
  if (newMin != null) newMin = dotKey === 'diabetes.hba1c' && state.unitSystem === 'US' && newMin === 0 ? null : convertDisplayToSI(dotKey, newMin);
  if (newMax != null) newMax = convertDisplayToSI(dotKey, newMax);
  try { validateMarkerRange(newMin, newMax); }
  catch (error) { showNotification(error instanceof Error ? error.message : 'Review the range bounds.', 'error'); return; }

  const saved = await saveRefRangeOverride(dotKey, type, { min: newMin, max: newMax });
  if (!saved) return;
  // Refresh background view, then re-render modal with new ranges
  const activeNav = (document.querySelector('.nav-item.active') as HTMLElement | null);
  markerDetailDeps.navigate(activeNav ? activeNav.dataset.category : 'dashboard');
  showDetailModal(id);
  showNotification('Range updated', 'info');
}

export async function revertRefRange(id: string, type: string) {
  const dotKey = storageDotKeyForId(id);
  if (!dotKey) return;
  const result = await revertRefRangeOverride(dotKey, type);
  if (!result) return;
  const activeNav = (document.querySelector('.nav-item.active') as HTMLElement | null);
  markerDetailDeps.navigate(activeNav ? activeNav.dataset.category : 'dashboard');
  showDetailModal(id);
  showNotification(result.message, 'info');
}

export function toggleMarkerNoteEditor() {
  const editor = document.getElementById('marker-note-editor');
  if (!editor) return;
  const isHidden = editor.style.display === 'none';
  editor.style.display = isHidden ? 'block' : 'none';
  if (isHidden) {
    const input = (document.getElementById('marker-note-input') as HTMLTextAreaElement | HTMLInputElement | null);
    if (input) input.focus();
  }
}

export async function saveMarkerNote(dotKey: string, id: string) {
  const input = (document.getElementById('marker-note-input') as HTMLTextAreaElement | HTMLInputElement | null);
  const text = input?.value?.trim();
  const result = await saveMarkerNoteText(dotKey, text);
  if (!result || result.action === 'noop') return;
  showNotification(result.action === 'deleted' ? 'Note removed' : 'Note saved', result.action === 'deleted' ? 'info' : 'success');
  showDetailModal(id);
}

export async function deleteMarkerNote(dotKey: string, id: string) {
  const changed = await deleteMarkerNoteText(dotKey);
  if (!changed) return;
  showNotification('Note removed', 'info');
  showDetailModal(id);
}
