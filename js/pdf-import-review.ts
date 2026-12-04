import type { ImportReviewMarker, PendingImport } from './pdf-import-review-runtime.js';

// Import review modal rendering and interaction state
import { state } from './state.js';
import { prepareImportCommit } from './import-commit-validation.js';
import { chooseImportSample, importReviewSampleOptions } from './lab-report-samples.js';

let failedReview: PendingImport | null = null;
import { formatCost } from './schema.js';
import { showNotification, isDebugMode } from './utils.js';
import { shouldHideAppExtensionAIUsage } from './app-extension-runtime.js';
import {
  getAIProvider,
  getOllamaMainModel,
  getVeniceModelDisplay,
  getOpenRouterModelDisplay,
  getActiveModelDisplay,
  getOllamaPIIModel,
} from './api.js';
import {renderHTML as renderImportReview} from './components/ImportReviewPresentation.svelte.html.js';
import {renderHTML as renderImportUnitMenu} from './components/ImportUnitMenu.svelte.html.js';
import {renderHTML as renderImportReviewStatus} from './components/ImportReviewStatus.svelte.html.js';
import {renderHTML as renderImportReviewRowAction} from './components/ImportReviewRowAction.svelte.html.js';
import {projectImportReviewPresentation, projectImportReviewRow, projectImportUnitMenu} from './import-review-presentation.js';
import type {ImportReviewPresentationInput} from './import-review-presentation.js';
import {importReviewClasses} from './import-review-classes.js';
import { closeModalOverlay, openModalOverlay } from './modal-lifecycle.js';
import {
  buildMarkerReference,
  normalizeToSI,
  convertImportValueUnit,
  convertGenericImportValueUnit,
  parseClinicalNumber,
} from './pdf-import-marker-mapping.js';
import {
  formatImportLabRange,
  formatImportNumber,
  getImportUnitOptions,
  positionImportUnitMenu,
  renderUnitSelect,
} from './pdf-import-review-formatting.js';
import { openImportMarkerMapModal } from './import-marker-map-modal.js';
import {
  clearImportReviewDraft, persistImportReviewDraft as saveImportReviewDraft, readImportReviewDraft,
} from './import-review-draft.js';
import {
  renderImportExcludeButton,
  renderImportMapInput,
  setImportExcludeButtonState,
} from './import-review-row-actions.js';
import {
  clearPendingImportRuntime,
  confirmImportFromRuntime,
  getBatchImportContext,
  getPendingImportFromRuntime,
  getPendingImportRefLookup,
  hasBatchImportContext,
  markImportReviewDelegatesBound, parseImportDatasetIndex,
  setPendingImportRuntime,
  showPIIDiffViewerFromRuntime,
  startBatchImport,
  takeBatchImportResolve,
} from './pdf-import-review-runtime.js';
import { finishImportBenchmark } from './import-benchmarks.js';
import { normalizeLabFastingStatus, normalizeLabSampleTime } from './lab-entry.js';
function clearPendingImport() {
  failedReview = null;
  clearPendingImportRuntime();
  clearImportReviewDraft();
}
function restoreDropZoneVisibility() {
  const dropZone = document.getElementById('drop-zone');
  if (dropZone) dropZone.style.display = '';
}

function hideImportOverlay() {
  closeModalOverlay('import-modal-overlay');
}

function closestImportReviewElement(target: EventTarget | null, selector: string) {
  const el = target instanceof Element ? target.closest(selector) : null;
  return el instanceof HTMLElement && el.closest('#import-modal') ? el : null;
}

function persistImportReviewDraftForState(parseResult = getPendingImport()) {
  if (!parseResult) return;
  if (!parseResult._importProfileId) parseResult._importProfileId = state.currentProfile;
  saveImportReviewDraft(parseResult, {
    profileId: state.currentProfile || 'default',
    excludedIndices: Array.from(getExcludedImportIndices()),
    isBatch: hasBatchImportContext(),
    debug: isDebugMode(),
  });
}

function persistCurrentImportReviewDraft() {
  if (failedReview === getPendingImport()) refreshImportReviewErrors();
  persistImportReviewDraftForState();
}

function getStoredExcludedImportIndices(parseResult: PendingImport | null | undefined) {
  const raw = Array.isArray(parseResult?._excludedImportIndices) ? parseResult._excludedImportIndices : [];
  return new Set(raw.map(value => Number(value)).filter(value => Number.isInteger(value) && value >= 0));
}

function restoreExcludedImportRows(parseResult: PendingImport) {
  const excluded = getStoredExcludedImportIndices(parseResult);
  if (excluded.size === 0) return;
  for (const idx of excluded) {
    const row = getImportReviewRow(idx);
    const btn = (row?.querySelector('.import-exclude-btn')) as HTMLElement | null;
    if (!row || !btn) continue;
    row.classList.add('import-excluded');
    setImportExcludeButtonState(btn, true);
  }
}

export function restoreImportReviewDraft() {
  const parseResult = readImportReviewDraft(state.currentProfile || 'default');
  if (!parseResult) return false;
  showImportPreview({ ...parseResult, _restoredFromDraft: true });
  return true;
}

function handleImportReviewClick(event: MouseEvent) {
  const unitOption = event.target instanceof Element ? event.target.closest('[data-import-unit-option]') : null;
  if (unitOption instanceof HTMLElement && unitOption.closest('.import-unit-menu')) {
    selectImportUnitOption(unitOption);
    return;
  }
  const unitMenuClick = event.target instanceof Element && event.target.closest('.import-unit-menu');
  const unitButtonClick = event.target instanceof Element && event.target.closest('[data-import-review-action="unit-picker"]');
  if (!unitMenuClick && !unitButtonClick) closeImportUnitPicker();

  const actionEl = closestImportReviewElement(event.target, '[data-import-review-action]');
  if (!actionEl) return;
  switch (actionEl.dataset.importReviewAction || '') {
    case 'close':
      closeImportModal();
      break;
    case 'filter':
      setImportReviewFilter(actionEl);
      break;
    case 'toggle-row':
      toggleImportRow(actionEl);
      break;
    case 'unit-picker':
      toggleImportUnitPicker(actionEl);
      break;
    case 'open-map-modal':
      openImportMarkerMapPicker(actionEl);
      break;
    case 'privacy-details': {
      const pending = getPendingImport();
      if (pending?.privacyOriginal && pending?.privacyObfuscated) {
        showPIIDiffViewerFromRuntime(pending.privacyOriginal, pending.privacyObfuscated);
      }
      break;
    }
    case 'confirm': {
      confirmImportFromRuntime();
      break;
    }
    default:
      break;
  }
}

function handleImportReviewInput(event: Event) {
  if (closestImportReviewElement(event.target, '[data-import-review-action="search"]')) {
    applyImportReviewFilters();
  }
}

function handleImportReviewChange(event: Event) {
  const destination = closestImportReviewElement(event.target, '[data-import-review-action="sample-destination"]');
  if (destination instanceof HTMLSelectElement) {
    const result = getPendingImport();
    if (result) {
      try { chooseImportSample(result, state.importedData, state.currentProfile, destination.value); updateImportConfirmCount(); }
      catch (error) { showNotification(error instanceof Error ? error.message : 'Choose a sample.', 'error'); }
    }
    return;
  }
  const dateInput = closestImportReviewElement(event.target, '[data-import-review-action="manual-date"]');
  if (dateInput instanceof HTMLInputElement) {
    applyManualImportDate(dateInput.value);
    return;
  }
  const sampleTimeInput = closestImportReviewElement(event.target, '[data-import-review-action="manual-sample-time"]');
  if (sampleTimeInput instanceof HTMLInputElement) {
    applyManualImportCollectionContext({ sampleTime: sampleTimeInput.value || null });
    return;
  }
  const fastingInput = closestImportReviewElement(event.target, '[data-import-review-action="manual-fasting"]');
  if (fastingInput instanceof HTMLSelectElement) {
    applyManualImportCollectionContext({
      fasting: fastingInput.value === 'fasting' ? true : fastingInput.value === 'not-fasting' ? false : null,
    });
    return;
  }
  const adoptRangesInput = closestImportReviewElement(event.target, '#import-adopt-ranges');
  if (adoptRangesInput instanceof HTMLInputElement) {
    const result = getPendingImport();
    if (result) {
      result._adoptReferenceRanges = adoptRangesInput.checked;
      persistCurrentImportReviewDraft();
    }
    return;
  }
  const mapInput = closestImportReviewElement(event.target, '[data-import-review-action="map-marker"]');
  if (mapInput instanceof HTMLInputElement) mapUnmatchedMarkerInput(mapInput);
  const valueInput = closestImportReviewElement(event.target, '[data-import-review-action="edit-value"]');
  if (valueInput instanceof HTMLInputElement) updateImportMarkerValue(valueInput);

  const unitInput = closestImportReviewElement(event.target, '[data-import-review-action="edit-unit"]');
  if (unitInput instanceof HTMLInputElement) {
    updateImportMarkerUnit(unitInput);
  }
}

function updateImportMarkerValue(inputEl: HTMLInputElement) {
  const result = getPendingImport();
  if (!result) return;
  const idx = parseInt(inputEl.dataset.markerIdx as string, 10);
  const marker = result.markers[idx];
  if (!marker) return;
  const nextValue = parseClinicalNumber(inputEl.value);
  if (!Object.is(marker.value, nextValue)) marker._benchmarkValueEdited = true;
  marker.value = nextValue;
  persistCurrentImportReviewDraft();
}

function updateImportMarkerUnit(inputEl: HTMLInputElement) {
  updateImportMarkerUnitValue(inputEl, inputEl.value.trim() || null);
}

function convertImportReviewUnitValue(marker: ImportReviewMarker, value: ImportReviewMarker['value'], previousUnit: string | null, nextUnit: string | null) {
  if (value == null || !Number.isFinite(value as number)) return null;
  const key = marker.mappedKey || marker.suggestedKey;
  const schemaValue = key ? convertImportValueUnit(key, value as number, previousUnit, nextUnit, { rawName: marker.rawName }) : null;
  return schemaValue != null ? schemaValue : convertGenericImportValueUnit(value as number, previousUnit, nextUnit);
}

function updateImportMarkerUnitValue(controlEl: HTMLElement, nextUnit: string | null) {
  const result = getPendingImport();
  if (!result) return;
  const idx = parseInt(controlEl.dataset.markerIdx as string, 10);
  const marker = result.markers[idx];
  if (!marker) return;
  const previousUnit = marker.unit || null;
  if (previousUnit !== nextUnit) {
    marker._benchmarkUnitEdited = true;
    const row = getImportReviewRow(idx, controlEl);
    const nextValue = convertImportReviewUnitValue(marker, marker.value, previousUnit, nextUnit);
    if (nextValue != null) {
      marker.value = nextValue;
      const valueInput = (row?.querySelector('.import-value-input')) as HTMLInputElement | null;
      if (valueInput) valueInput.value = formatImportNumber(nextValue);
    }
    const nextRefMin = convertImportReviewUnitValue(marker, marker.refMin, previousUnit, nextUnit);
    const nextRefMax = convertImportReviewUnitValue(marker, marker.refMax, previousUnit, nextUnit);
    if (nextRefMin != null || nextRefMax != null) {
      if (nextRefMin != null) marker.refMin = nextRefMin;
      if (nextRefMax != null) marker.refMax = nextRefMax;
      const rangeCell = row?.querySelector('.import-range-cell');
      if (rangeCell) rangeCell.textContent = formatImportLabRange(marker) || '\u2014';
    }
  }
  marker.unit = nextUnit;
  updateImportUnitControl(idx, nextUnit);
  persistCurrentImportReviewDraft();
}

function initImportReviewDelegates() {
  if (typeof document === 'undefined' || !markImportReviewDelegatesBound()) return;
  document.addEventListener('click', handleImportReviewClick);
  document.addEventListener('input', handleImportReviewInput);
  document.addEventListener('change', handleImportReviewChange);
  // The unit menu owns Escape before the shell can dismiss its parent review.
  document.addEventListener('keydown', handleImportReviewKeydown, true);
}
initImportReviewDelegates();

export function getPendingImport() {
  return getPendingImportFromRuntime();
}

export function resolveImportPreviewBatch(action: string) {
  const resolve = takeBatchImportResolve();
  if (!resolve) return false;
  closeImportUnitPicker();
  hideImportOverlay();
  clearPendingImport();
  restoreDropZoneVisibility();
  resolve(action);
  return true;
}

function handleImportReviewKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || !document.querySelector('.import-unit-menu')) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  const trigger = (document.querySelector('[data-import-review-action="unit-picker"][aria-expanded="true"]')) as HTMLElement | null;
  closeImportUnitPicker();
  trigger?.focus();
}

function closeImportUnitPicker() {
  document.querySelector('.import-unit-menu')?.remove();
  for (const button of document.querySelectorAll('[data-import-review-action="unit-picker"][aria-expanded="true"]')) {
    button.setAttribute('aria-expanded', 'false');
  }
}
function toggleImportUnitPicker(button: HTMLElement) {
  const existing = document.querySelector('.import-unit-menu');
  const idx = parseImportDatasetIndex(button.dataset.markerIdx); if (idx == null) return;
  if (existing && existing.getAttribute('data-marker-idx') === String(idx)) {
    closeImportUnitPicker();
    return;
  }
  openImportUnitPicker(button);
}

function openImportUnitPicker(button: HTMLElement) {
  const result = getPendingImport();
  if (!result) return;
  const idx = parseImportDatasetIndex(button.dataset.markerIdx); if (idx == null) return;
  const marker = result.markers[idx];
  if (!marker) return;
  const unitOptions = getImportUnitOptions(marker);
  if (unitOptions.units.length === 0) return;
  const currentUnit = marker.unit || '';
  const units = currentUnit && !unitOptions.units.includes(currentUnit)
    ? [currentUnit, ...unitOptions.units]
    : unitOptions.units;

  closeImportUnitPicker();
  const menu = document.createElement('div');
  menu.className = importReviewClasses('import-unit-menu');
  menu.setAttribute('data-import-review-view', '');
  menu.setAttribute('role', 'listbox');
  menu.setAttribute('aria-label', `Unit for ${marker.rawName || 'marker'}`);
  menu.setAttribute('data-marker-idx', String(idx));
  menu.innerHTML = renderImportUnitMenu({options: projectImportUnitMenu(units.map((unit, optionIdx) => {
    const selected = unit === currentUnit || (!currentUnit && optionIdx === 0);
    const disabled = unitOptions.schemaBacked && optionIdx === 0 && currentUnit && !unitOptions.units.includes(currentUnit);
    return {unit, index: idx, selected, disabled: Boolean(disabled)};
  }))});
  (button.closest('[role="dialog"]') || document.body).append(menu);
  positionImportUnitMenu(button, menu);
  button.setAttribute('aria-expanded', 'true');
  const options = Array.from(menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
  (options.find(option => option.getAttribute('aria-selected') === 'true') || options[0])?.focus();
  menu.addEventListener('keydown', event => {
    const index = options.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'ArrowDown' ? (index + 1) % options.length
      : event.key === 'ArrowUp' ? (index - 1 + options.length) % options.length
        : event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : null;
    if (next != null) { event.preventDefault(); options[next]?.focus(); }
  });
}

function selectImportUnitOption(optionEl: HTMLElement) {
  if (optionEl.hasAttribute('disabled')) return;
  const idx = parseImportDatasetIndex(optionEl.dataset.markerIdx); if (idx == null) return;
  const nextUnit = optionEl.dataset.importUnitOption || null;
  const row = getImportReviewRow(idx);
  const control = (row?.querySelector('.import-unit-text, .import-unit-button, .import-unit-picker-btn')) as HTMLElement | null;
  if (!control) return;
  updateImportMarkerUnitValue(control, nextUnit);
  closeImportUnitPicker();
  control.focus();
}

function getImportReviewRow(idx: number, controlEl: HTMLElement | null = null) {
  return (controlEl?.closest('tr') || document.querySelector(`.import-table tr[data-import-idx="${idx}"]`)) as HTMLElement | null;
}

function updateImportUnitControl(idx: number, unit: string | null) {
  const row = getImportReviewRow(idx);
  const displayUnit = unit || '';
  const input = (row?.querySelector('.import-unit-text')) as HTMLInputElement | null;
  if (input) input.value = displayUnit;
  const pickerButton = (row?.querySelector('.import-unit-picker-btn')) as HTMLElement | null;
  if (pickerButton) pickerButton.title = displayUnit ? `Choose common unit (${displayUnit})` : 'Choose common unit';
  const button = (row?.querySelector('.import-unit-button')) as HTMLElement | null;
  if (!button) return;
  button.title = displayUnit;
  const text = button.querySelector('.import-unit-button-text');
  if (text) text.textContent = displayUnit;
}


function openImportMarkerMapPicker(controlEl: HTMLElement) {
  const result = getPendingImport();
  if (!result) return;
  const idx = parseInt(controlEl.dataset.markerIdx as string, 10);
  const marker = result.markers[idx];
  if (!marker) return;
  const refLookup = getPendingImportRefLookup() || buildMarkerReference();
  openImportMarkerMapModal({
    marker,
    currentKey: marker.mappedKey || '',
    refLookup,
    onSelect: key => applyImportMarkerMapping(controlEl, key || ''),
  });
}

function prepareImportReviewRow(m: ImportReviewMarker, origIdx: number, status: 'matched' | 'new' | 'unmatched') {
  return projectImportReviewRow(m, origIdx, status, {labRange: formatImportLabRange(m), unitOptions: getImportUnitOptions(m)});
}

export function showImportPreview(parseResult: PendingImport) {
  if (parseResult._importProfileId && parseResult._importProfileId !== state.currentProfile) {
    showNotification('Profile changed during import — import cancelled for safety.', 'error');
    resolveImportPreviewBatch('cancelled'); return;
  }
  failedReview = null;
  const { date, markers, fileName } = parseResult;
  const modal = document.getElementById('import-modal');
  const overlay = document.getElementById('import-modal-overlay');
  if (!modal || !overlay) return;
  let samples: NonNullable<ImportReviewPresentationInput['samples']>;
  try { samples = importReviewSampleOptions(parseResult, state.importedData, state.currentProfile); }
  catch (error) { showNotification(error instanceof Error ? error.message : 'Could not verify the sample destination.', 'error'); return; }
  const matched = markers.filter(m => m.matched);
  const newMarkers = markers.filter(m => !m.matched && m.suggestedKey);
  const unmatched = markers.filter(m => !m.matched && !m.suggestedKey);
  const importCount = matched.length + newMarkers.length;
  const batchCtx = getBatchImportContext();
  const batchLabel = batchCtx ? `File ${batchCtx.current} of ${batchCtx.total}` : 'Lab import';
  const sampleTime = normalizeLabSampleTime(parseResult.sampleTime) || '';
  const fasting = normalizeLabFastingStatus(parseResult.fasting);
  parseResult.sampleTime = sampleTime || null;
  parseResult.fasting = fasting;
  modal.className = importReviewClasses('modal import-preview-modal');
  modal.removeAttribute('data-cycle-import-view');
  modal.setAttribute('data-import-review-view', '');
  const unmatchedRatio = markers.length > 0 ? unmatched.length / markers.length : 0;
  const refLookup = buildMarkerReference();
  const rows = [
    ...matched.map(m => prepareImportReviewRow(m, markers.indexOf(m), 'matched')),
    ...newMarkers.map(m => prepareImportReviewRow(m, markers.indexOf(m), 'new')),
    ...unmatched.map(m => prepareImportReviewRow(m, markers.indexOf(m), 'unmatched')),
  ];

  let rangesDiffCount = 0;
  for (const m of matched) {
    if (m.refMin == null && m.refMax == null) continue;
    const schemaRef = refLookup[m.mappedKey!];
    if (!schemaRef) continue;
    const siMin = m.refMin != null ? normalizeToSI(m.mappedKey!, m.refMin, m.unit, { ...m, unitConversionVersion: 2 }) : null;
    const siMax = m.refMax != null ? normalizeToSI(m.mappedKey!, m.refMax, m.unit, { ...m, unitConversionVersion: 2 }) : null;
    if ((siMin !== schemaRef.refMin && !(siMin != null && schemaRef.refMin != null && Math.abs(siMin - schemaRef.refMin) < 0.001)) ||
        (siMax !== schemaRef.refMax && !(siMax != null && schemaRef.refMax != null && Math.abs(siMax - schemaRef.refMax) < 0.001))) {
      rangesDiffCount++;
    }
  }
  let privacy: ImportReviewPresentationInput['privacy'] = null;
  if (parseResult.privacyMethod?.startsWith('ollama')) {
    privacy = {kind: 'local', reviewed: parseResult.privacyMethod === 'ollama+review'};
  } else if (parseResult.privacyMethod === 'regex') {
    privacy = {kind: 'regex', replacements: parseResult.privacyReplacements};
  }
  let cost: ImportReviewPresentationInput['cost'] = null;
  if (parseResult.costInfo && typeof parseResult.costInfo.cost === 'number'
    && !shouldHideAppExtensionAIUsage(parseResult.costInfo.provider)) {
    const ci = parseResult.costInfo;
    const totalTokens = (ci.inputTokens || 0) + (ci.outputTokens || 0);
    const modelLabel = ci.provider === 'ollama' ? getOllamaMainModel() : ci.provider === 'venice' ? getVeniceModelDisplay() : ci.provider === 'openrouter' ? getOpenRouterModelDisplay() : getActiveModelDisplay();
    cost = {model: modelLabel, tokens: totalTokens.toLocaleString(), cost: formatCost(ci.cost!)};
  }
  let debug: ImportReviewPresentationInput['debug'] = null;
  let privacyDetails = false;
  if (isDebugMode()) {
    const t = parseResult.timings;
    if (t) {
      const piiLabel = parseResult.privacyMethod?.startsWith('ollama') ? `PII: ${t.pii}s (${getOllamaPIIModel()})` : 'PII: regex';
      const provider = getAIProvider();
      const modelLabel = provider === 'ollama' ? getOllamaMainModel() : provider === 'venice' ? getVeniceModelDisplay() : provider === 'openrouter' ? getOpenRouterModelDisplay() : getActiveModelDisplay();
      debug = {piiLabel, analysis: t.analysis, model: modelLabel};
    }
    if (parseResult.privacyOriginal && parseResult.privacyObfuscated) privacyDetails = true;
  }
  const cancelLabel = batchCtx ? 'Skip' : 'Cancel';
  const confirmLabel = parseResult._reReviewSnapshotId
    ? `Update Import (${importCount} Marker${importCount !== 1 ? 's' : ''})`
    : `Import ${importCount} Marker${importCount !== 1 ? 's' : ''}`;
  const view: ImportReviewPresentationInput = {
    batchLabel, fileName, date, sampleTime, fasting, samples,
    counts: {matched: matched.length, new: newMarkers.length, unmatched: unmatched.length}, rows,
    unmatchedWarning: unmatchedRatio > 0.4 && unmatched.length > 10, dateWarning: !date,
    ranges: rangesDiffCount > 0 ? {count: rangesDiffCount, checked: parseResult._adoptReferenceRanges !== false} : null,
    privacy, cost, debug, privacyDetails, cancelLabel, confirmLabel, confirmDisabled: !date || samples.required && !samples.value,
  };
  if (!parseResult._importProfileId) parseResult._importProfileId = state.currentProfile;
  setPendingImportRuntime(parseResult, refLookup);
  modal.innerHTML = renderImportReview({view: projectImportReviewPresentation(view)});
  openModalOverlay(overlay, { scrollLock: true });
  restoreExcludedImportRows(parseResult);
  updateImportConfirmCount();
  applyImportReviewFilters();
  persistImportReviewDraftForState(parseResult);
}

export function mapUnmatchedMarker(selectEl: HTMLSelectElement) {
  applyImportMarkerMapping(selectEl, selectEl.value || '');
}

export function mapUnmatchedMarkerInput(inputEl: HTMLInputElement) {
  const raw = inputEl.value.trim();
  const key = resolveImportMarkerKey(raw);
  if (raw && !key) {
    inputEl.value = '';
    showNotification('Choose a marker from the list', 'error');
    applyImportMarkerMapping(inputEl, '');
    return;
  }
  inputEl.value = key || '';
  applyImportMarkerMapping(inputEl, key || '');
}

function resolveImportMarkerKey(raw: string) {
  if (!raw) return '';
  const refLookup = getPendingImportRefLookup() || buildMarkerReference();
  if (refLookup[raw]) return raw;
  const normalized = raw.toLowerCase();
  for (const [key, def] of Object.entries(refLookup)) {
    const name = String(def.name || '').toLowerCase();
    if (key.toLowerCase() === normalized || name === normalized || `${name} (${key.toLowerCase()})` === normalized) {
      return key;
    }
  }
  return '';
}

function applyImportMarkerMapping(controlEl: HTMLElement, key: string) {
  const result = getPendingImport();
  if (!result) return;
  const idx = parseImportDatasetIndex(controlEl.dataset.markerIdx); if (idx == null) return;
  const marker = result.markers[idx];
  if (!marker) return;
  const previousKey = marker.mappedKey || marker.suggestedKey || null;
  if (previousKey !== (key || marker.suggestedKey || null)) marker._benchmarkMappingEdited = true;
  marker.mappedKey = key || null;
  marker.matched = !!key;
  const row = controlEl.closest('tr');
  if (row) {
    const statusCell = row.querySelector('.import-status-cell');
    const unitCell = row.querySelector('td[data-label="Unit"]');
    const mapCell = row.querySelector('.import-map-cell');
    const actionCell = row.querySelector('.import-row-action');
    if (key) {
      row.dataset.importStatus = 'matched';
      if (statusCell) {
        statusCell.className = importReviewClasses('import-status-cell matched');
        statusCell.innerHTML = renderImportReviewStatus({status: 'matched'});
      }
      if (unitCell) unitCell.innerHTML = renderUnitSelect(marker, idx);
      if (mapCell) mapCell.innerHTML = renderImportMapInput(marker, idx);
      if (actionCell && !actionCell.querySelector('.import-exclude-btn')) {
        actionCell.classList.add('import-row-action-btn');
        actionCell.innerHTML = renderImportExcludeButton(marker.rawName);
      }
    } else if (marker.suggestedKey) {
      row.dataset.importStatus = 'new';
      row.classList.remove('import-excluded');
      if (statusCell) {
        statusCell.className = importReviewClasses('import-status-cell new-marker');
        statusCell.innerHTML = renderImportReviewStatus({status: 'new'});
      }
      if (unitCell) unitCell.innerHTML = renderUnitSelect(marker, idx);
      if (mapCell) mapCell.innerHTML = renderImportMapInput(marker, idx);
      if (actionCell && !actionCell.querySelector('.import-exclude-btn')) {
        actionCell.classList.add('import-row-action-btn');
        actionCell.innerHTML = renderImportExcludeButton(marker.rawName);
      }
    } else {
      row.dataset.importStatus = 'unmatched';
      row.classList.remove('import-excluded');
      if (statusCell) {
        statusCell.className = importReviewClasses('import-status-cell unmatched');
        statusCell.innerHTML = renderImportReviewStatus({status: 'unmatched'});
      }
      if (mapCell) mapCell.innerHTML = renderImportMapInput(marker, idx);
      if (actionCell) {
        actionCell.classList.remove('import-row-action-btn');
        actionCell.innerHTML = renderImportReviewRowAction({skipped: true});
      }
    }
  }
  updateImportConfirmCount();
  applyImportReviewFilters();
  persistCurrentImportReviewDraft();
}

function updateImportConfirmCount() {
  const result = getPendingImport();
  if (!result) return;
  const excludedIdxs = getExcludedImportIndices();
  const importCount = result.markers.filter((m, i) => (m.matched || (!m.matched && m.suggestedKey)) && !excludedIdxs.has(i)).length;
  const btn = document.getElementById('import-confirm-btn');
  if (btn) btn.textContent = result._reReviewSnapshotId
    ? `Update Import (${importCount} Marker${importCount !== 1 ? 's' : ''})`
    : `Import ${importCount} Marker${importCount !== 1 ? 's' : ''}`;
  if (btn instanceof HTMLButtonElement) {
    const samples = importReviewSampleOptions(result, state.importedData, state.currentProfile);
    btn.disabled = !result.date || samples.required && !samples.value;
  }
}

export function setImportReviewFilter(btn: HTMLElement) {
  const group = btn.closest('.import-filter-group');
  if (group) {
    for (const item of group.querySelectorAll('.import-filter-btn')) item.classList.toggle('active', item === btn);
  }
  applyImportReviewFilters();
}

export function applyImportReviewFilters() {
  const rows = (Array.from(document.querySelectorAll('.import-table tbody tr[data-import-idx]'))) as HTMLElement[];
  if (rows.length === 0) return;
  const activeFilterBtn = (document.querySelector('.import-filter-btn.active')) as HTMLElement | null;
  const activeFilter = activeFilterBtn?.dataset.filter || 'all';
  const searchInput = (document.getElementById('import-review-search')) as HTMLInputElement | null;
  const query = (searchInput?.value || '').trim().toLowerCase();
  let visible = 0;
  for (const row of rows) {
    const status = row.classList.contains('import-excluded') ? 'excluded' : (row.dataset.importStatus || '');
    const filterMatch = activeFilter === 'all' || activeFilter === status;
    const controlText = Array.from(row.querySelectorAll('input, select, button.import-unit-button')).map(el => {
      if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement) return el.value;
      return el.textContent || '';
    }).join(' ');
    const searchMatch = !query || `${row.textContent} ${controlText}`.toLowerCase().includes(query);
    const shouldShow = filterMatch && searchMatch;
    row.hidden = !shouldShow;
    if (shouldShow) visible++;
  }
  const count = document.getElementById('import-visible-count');
  if (count) count.textContent = `${visible}/${rows.length} shown`;
}

export function applyManualImportDate(dateStr: string | null | undefined) {
  const btn = (document.getElementById('import-confirm-btn')) as HTMLButtonElement | null;
  const pendingImport = getPendingImport();
  if (!pendingImport) return;
  const nextDate = (dateStr || '').trim();
  pendingImport._excludedImportIndices = Array.from(getExcludedImportIndices());
  const adoptRanges = document.getElementById('import-adopt-ranges') as HTMLInputElement | null;
  if (adoptRanges) pendingImport._adoptReferenceRanges = adoptRanges.checked;
  if (pendingImport.date !== nextDate) pendingImport._benchmarkDateEdited = true;
  pendingImport.date = nextDate;
  if (btn) {
    btn.disabled = !nextDate;
    btn.style.opacity = '';
    btn.style.cursor = '';
  }
  persistCurrentImportReviewDraft();
  showImportPreview(pendingImport);
}

export function applyManualImportCollectionContext(patch: { sampleTime?: unknown; fasting?: unknown } = {}) {
  const pendingImport = getPendingImport();
  if (!pendingImport) return;
  if (Object.prototype.hasOwnProperty.call(patch, 'sampleTime')) {
    const nextTime = normalizeLabSampleTime(patch.sampleTime);
    if (pendingImport.sampleTime !== nextTime) pendingImport._benchmarkContextEdited = true;
    pendingImport.sampleTime = nextTime;
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'fasting')) {
    const nextFasting = normalizeLabFastingStatus(patch.fasting);
    if (pendingImport.fasting !== nextFasting) pendingImport._benchmarkContextEdited = true;
    pendingImport.fasting = nextFasting;
  }
  persistCurrentImportReviewDraft();
}

export function toggleImportRow(btn: HTMLElement) {
  const row = btn.closest('tr');
  if (!row) return;
  const excluded = row.classList.toggle('import-excluded');
  setImportExcludeButtonState(btn, excluded);
  updateImportConfirmCount();
  applyImportReviewFilters();
  persistCurrentImportReviewDraft();
}

/** Validation indices always refer to the original input, even after regrouping/filtering. */
function refreshImportReviewErrors() {
  const result = getPendingImport();
  const indices = result ? prepareImportCommit(result, getExcludedImportIndices(), state.importedData.customMarkers).errorRows : [];
  const invalid = new Set(indices);
  for (const row of document.querySelectorAll<HTMLElement>('#import-modal tr[data-import-idx]')) {
    if (invalid.has(Number(row.dataset.importIdx))) row.setAttribute('aria-invalid', 'true');
    else row.removeAttribute('aria-invalid');
  }
}

export function revealImportReviewErrors() {
  failedReview = getPendingImport();
  refreshImportReviewErrors();
  const rows = Array.from(document.querySelectorAll<HTMLElement>('#import-modal tr[aria-invalid="true"]'));
  if (rows.some(row => row.hidden)) {
    const search = document.getElementById('import-review-search') as HTMLInputElement | null;
    if (search) search.value = '';
    for (const button of document.querySelectorAll<HTMLElement>('#import-modal .import-filter-btn')) {
      button.classList.toggle('active', button.dataset.filter === 'all');
    }
    applyImportReviewFilters();
  }
  rows[0]?.scrollIntoView?.({block: 'nearest', behavior: 'smooth'});
}

export function getExcludedImportIndices() {
  const excluded = new Set<number>();
  for (const row of (document.querySelectorAll('.import-table tr.import-excluded[data-import-idx]')) as NodeListOf<HTMLElement>) {
    const idx = parseImportDatasetIndex(row.dataset.importIdx); if (idx != null) excluded.add(idx);
  }
  return excluded;
}

export function closeImportModal() {
  closeImportUnitPicker();
  const pending = getPendingImport();
  if (pending?.benchmarkId) finishImportBenchmark(pending.benchmarkId, 'cancelled', { stage: 'review' });
  if (resolveImportPreviewBatch('skip')) return;
  hideImportOverlay();
  clearPendingImport();
  restoreDropZoneVisibility();
}

export function showImportPreviewAsync(result: PendingImport, current: number, total: number) {
  const dropZone = document.getElementById('drop-zone');
  if (dropZone) dropZone.style.display = 'none';
  return new Promise<string>(resolve => {
    startBatchImport(resolve, { current, total });
    showImportPreview(result);
  });
}
