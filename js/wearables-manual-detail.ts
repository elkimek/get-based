import {projectWearableTagChips, projectWearableNoteField, renderWearableManualLog} from './wearables-entry-presentation.js';
import { configureRuntimeFunctions } from './runtime-callbacks.js';
// Manual-entry form and mutation owner for the wearable detail modal.

import { getErrorMessage } from './caught-error.js';
import { state } from './state.js';
import { canonicalMetric, isoDay } from './wearable-adapters.js';
import { getActiveProfileId } from './profile.js';
import { escapeAttr, showNotification } from './utils.js';
import { weightToKilograms } from './wearables-formatters.js';
import {
  deleteManualMetric,
  logManualBP,
  logManualMetric,
  refreshManualSummary,
} from './wearables-manual.js';
import {
  _collectActiveChips,
  inputValueById,
  inputValueFromElement,
} from './wearables-manual-form-ui.js';
import {
  confirmWearableDetailActionRuntime,
  navigateWearableDetailRuntime,
} from './wearables-detail-runtime.js';

const detailDeps = {
  closeDetail: () => {},
  openDetail: (_metricId: string) => {},
};

export function configureWearableManualDetailDeps(deps: unknown = {}) {
  return configureRuntimeFunctions(detailDeps, deps as Partial<typeof detailDeps>, ["closeDetail","openDetail"]) as { [Key in keyof typeof detailDeps]: unknown };
}

function actionAttrs(action: unknown) {
  return `data-wearable-action="${escapeAttr(action)}"`;
}

function formAttrs(metricId: unknown, kind: unknown) {
  return `data-wearable-form="detail-manual-add" data-wearable-metric="${escapeAttr(metricId)}" data-wearable-kind="${escapeAttr(kind)}"`;
}

export function openManualAddFromDetail(metricId: string, event?: unknown) {
  (event as Pick<Event, 'stopPropagation'> | null | undefined)?.stopPropagation();
  const slot = document.getElementById('wearable-manual-add-slot');
  if (!slot) return;
  const today = isoDay();
  const isBloodPressure = metricId === 'bp_systolic' || metricId === 'bp_diastolic';
  const kind = isBloodPressure ? 'bp' : ['weight', 'rhr'].includes(metricId) ? metricId : '';
  if (!kind) return;
  if (kind === 'weight') {
    const weightUnit = state.unitSystem === 'US' ? 'lb' : 'kg';
    slot.innerHTML = renderWearableManualLog({
      mode: 'detail-weight',
      today,
      form: () => formAttrs(metricId, kind),
      placeholder: () => weightUnit,
      label: () => weightUnit === 'lb' ? 'pounds' : 'kilograms',
      note: () => projectWearableNoteField('wlad-note'),
      cancel: () => actionAttrs('close-detail-manual-add'),
    });
  } else if (kind === 'rhr') {
    slot.innerHTML = renderWearableManualLog({
      mode: 'detail-rhr',
      today,
      form: () => formAttrs(metricId, kind),
      tags: () => projectWearableTagChips('rhr'),
      note: () => projectWearableNoteField('wlad-note'),
      cancel: () => actionAttrs('close-detail-manual-add'),
    });
  } else if (kind === 'bp') {
    slot.innerHTML = renderWearableManualLog({
      mode: 'detail-bp',
      today,
      form: () => formAttrs(metricId, kind),
      tags: () => projectWearableTagChips('bp_systolic'),
      note: () => projectWearableNoteField('wlad-note'),
      cancel: () => actionAttrs('close-detail-manual-add'),
    });
  }
  const firstNumberInput = slot.querySelector('input[type="number"]');
  if (firstNumberInput instanceof HTMLElement) firstNumberInput.focus();
}

export function closeManualAddFromDetail() {
  const slot = document.getElementById('wearable-manual-add-slot');
  if (slot) slot.innerHTML = '';
}

const manualEntryOps = new Map<string, number>();

function bumpManualEntryOp(metricId: string) {
  const next = (manualEntryOps.get(metricId) || 0) + 1;
  manualEntryOps.set(metricId, next);
  return next;
}

export async function saveManualEntryFromDetail(metricId: string, kind: unknown) {
  const operation = bumpManualEntryOp(metricId);
  const profileId = getActiveProfileId();
  const importedData = state.importedData;
  const date = inputValueById('wlad-date');
  if (!date) {
    showNotification('Pick a date', 'error');
    return;
  }
  if (date > isoDay()) {
    showNotification('Choose today or an earlier date', 'error');
    return;
  }
  const formEl = document.querySelector('.wearable-manual-add-form');
  const tags = formEl ? _collectActiveChips(formEl) : [];
  const note = inputValueFromElement(document.getElementById('wlad-note'));
  try {
    if (kind === 'weight') {
      const value = parseFloat(inputValueById('wlad-val'));
      if (!value || value <= 0) return showNotification('Enter a weight', 'error');
      const unit = state.unitSystem === 'US' ? 'lb' : 'kg';
      if (weightToKilograms(value, unit) > 500) {
        return showNotification(`Weight over ${unit === 'lb' ? '1,100 lb' : '500 kg'} seems unlikely`, 'error');
      }
      await logManualMetric(profileId, 'weight', { date, value, unit, tags, note });
    } else if (kind === 'rhr') {
      const value = parseInt(inputValueById('wlad-val'), 10);
      if (!value || value <= 0) return showNotification('Enter a pulse', 'error');
      if (value > 250) return showNotification('Pulse over 250 bpm seems unlikely', 'error');
      await logManualMetric(profileId, 'rhr', { date, value, tags, note });
    } else if (kind === 'bp') {
      const systolic = parseInt(inputValueById('wlad-sys'), 10);
      const diastolic = parseInt(inputValueById('wlad-dia'), 10);
      const pulseRaw = inputValueById('wlad-pulse');
      const pulse = parseInt(pulseRaw, 10);
      if (!systolic || !diastolic || systolic <= 0 || diastolic <= 0) {
        return showNotification('Enter systolic and diastolic', 'error');
      }
      if (systolic > 300 || diastolic > 200) {
        return showNotification('BP values seem too high', 'error');
      }
      if (diastolic >= systolic) {
        return showNotification('Diastolic should be lower than systolic', 'error');
      }
      if (pulseRaw && (!Number.isFinite(pulse) || pulse <= 0 || pulse > 250)) {
        return showNotification('Pulse should be between 1 and 250 bpm', 'error');
      }
      await logManualBP(profileId, {
        date,
        systolic,
        diastolic,
        pulse: pulseRaw && Number.isFinite(pulse) && pulse > 0 ? pulse : undefined,
        tags,
        note,
      });
    }
    if (getActiveProfileId() !== profileId || state.importedData !== importedData) return;
    await refreshManualSummary(profileId);
    if (operation !== manualEntryOps.get(metricId) || getActiveProfileId() !== profileId || state.importedData !== importedData) return;
    showNotification('Saved', 'success');
    navigateWearableDetailRuntime('dashboard');
    detailDeps.openDetail(metricId);
  } catch (error) {
    if (getActiveProfileId() === profileId && state.importedData === importedData) {
      showNotification(`Couldn't save: ${getErrorMessage(error)}`, 'error', 4000);
    }
  }
}

export async function deleteManualEntryFromDetail(metricId: string, date: string) {
  const operation = bumpManualEntryOp(metricId);
  const profileId = getActiveProfileId();
  const importedData = state.importedData;
  const label = canonicalMetric(metricId)?.label || metricId;
  if (!await confirmWearableDetailActionRuntime(
    `Delete this ${label.toLowerCase()} reading from ${date}?`,
  )) return;
  if (getActiveProfileId() !== profileId || state.importedData !== importedData) return;
  try {
    const metrics = ['bp_systolic', 'bp_diastolic'].includes(metricId)
      ? ['bp_systolic', 'bp_diastolic']
      : [metricId];
    for (const metric of metrics) {
      if (getActiveProfileId() !== profileId || state.importedData !== importedData) return;
      await deleteManualMetric(profileId, metric, date);
    }
    if (getActiveProfileId() !== profileId || state.importedData !== importedData) return;
    await refreshManualSummary(profileId);
    if (operation !== manualEntryOps.get(metricId) || getActiveProfileId() !== profileId || state.importedData !== importedData) return;
    showNotification('Deleted', 'success');
    navigateWearableDetailRuntime('dashboard');
    if (state.importedData?.wearableSummary?.metrics?.[metricId]) {
      detailDeps.openDetail(metricId);
    } else {
      detailDeps.closeDetail();
    }
  } catch (error) {
    if (getActiveProfileId() === profileId && state.importedData === importedData) {
      showNotification(`Couldn't delete: ${getErrorMessage(error)}`, 'error', 4000);
    }
  }
}
