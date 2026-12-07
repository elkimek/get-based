// Native database restore metadata; keep existing native definitions and display overrides.
import type { ImportedDataOperations } from '../types/export-import.js';
import { mergeBiologyScoreAIRecords } from './biology-score-persistence.js';
import { clearTombstone } from './data-merge.js';
import { mergeGeneticsLifecycle } from './genetics-lifecycle.js';
import { mergeGeneticsSnpStates } from './genetics-snp-lifecycle.js';

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function assignSafeEntries(target: Record<string, unknown>, source: unknown, overwrite = true) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return;
  for (const [k, v] of Object.entries(source)) {
    if (UNSAFE_KEYS.has(k)) continue;
    if (overwrite || !Object.hasOwn(target, k) || target[k] == null) {
      Object.defineProperty(target, k, { value: v, enumerable: true, configurable: true, writable: true });
    }
  }
}

export function mergeRestoredDisplayMetadata(current: ImportedDataOperations, importData: ImportedDataOperations) {
  for (const field of ['customMarkers', 'refOverrides', 'categoryLabels', 'categoryIcons', 'markerLabels', 'markerPlacements', 'markerNotes', 'markerValueNotes', 'manualValues', 'manualBodyReadings']) {
    if (importData[field] && typeof importData[field] === 'object' && !Array.isArray(importData[field])) {
      if (!current[field] || typeof current[field] !== 'object' || Array.isArray(current[field])) current[field] = {};
      assignSafeEntries(current[field] as Record<string, unknown>, importData[field], false);
    }
  }
  if (importData.labOrdering && typeof importData.labOrdering === 'object' && !Array.isArray(importData.labOrdering)) {
    const safeOrdering: Record<string, unknown> = {};
    assignSafeEntries(safeOrdering, importData.labOrdering, true);
    current.labOrdering = safeOrdering;
  }
}

export function mergeImportedGeneticsLifecycle(
  target: Pick<ImportedDataOperations, 'geneticsLifecycle' | 'geneticsSnpTombstones'>,
  incoming: Pick<ImportedDataOperations, 'geneticsLifecycle' | 'geneticsSnpTombstones'>,
) {
  if (incoming.geneticsLifecycle != null) {
    target.geneticsLifecycle = mergeGeneticsLifecycle(target.geneticsLifecycle, incoming.geneticsLifecycle);
  }
  if (incoming.geneticsSnpTombstones != null) {
    target.geneticsSnpTombstones = mergeGeneticsSnpStates(target.geneticsSnpTombstones, incoming.geneticsSnpTombstones);
  }
}

export function mergeRestoredBiometrics(
  current: ImportedDataOperations,
  incoming: ImportedDataOperations['biometrics'],
) {
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return;
  if (!current.biometrics || typeof current.biometrics !== 'object' || Array.isArray(current.biometrics)) {
    current.biometrics = structuredClone(incoming);
    return;
  }
  for (const metric of ['weight', 'pulse', 'bp'] as const) {
    if (!Array.isArray(incoming[metric])) continue;
    if (!Array.isArray(current.biometrics[metric])) current.biometrics[metric] = [];
    const knownDates = new Set(current.biometrics[metric]!.map(existing => existing?.date).filter(Boolean));
    for (const entry of incoming[metric]!) {
      if (!entry || typeof entry !== 'object' || !entry.date) continue;
      if (!knownDates.has(entry.date)) {
        knownDates.add(entry.date);
        current.biometrics[metric]!.push(entry);
      }
    }
    current.biometrics[metric]!.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
  }
}

export function mergeRestoredProfileExtras(current: ImportedDataOperations, importData: ImportedDataOperations) {
  for (const field of ['sunSessions', 'deviceSessions', 'lightDevices', 'lightAudits', 'lightMeasurements'] as const) {
    if (!Array.isArray(importData[field])) continue;
    if (!Array.isArray(current[field])) current[field] = [];
    const known = new Set(current[field]!.map(item => item?.id).filter(Boolean));
    for (const item of importData[field]!) {
      if (!item || typeof item !== 'object') continue;
      if (item.id && known.has(item.id)) continue;
      current[field]!.push(item);
      if (item.id) {
        known.add(item.id);
        clearTombstone(current as Parameters<typeof clearTombstone>[0], field, item.id);
      }
    }
  }
  if (importData.lightEnvironment && typeof importData.lightEnvironment === 'object' && !Array.isArray(importData.lightEnvironment)) {
    if (!current.lightEnvironment || typeof current.lightEnvironment !== 'object' || Array.isArray(current.lightEnvironment)) {
      current.lightEnvironment = { rooms: [], screens: [] };
    }
    for (const sub of ['rooms', 'screens'] as const) {
      if (!Array.isArray(importData.lightEnvironment[sub])) continue;
      if (!Array.isArray(current.lightEnvironment[sub])) current.lightEnvironment[sub] = [];
      const known = new Set(current.lightEnvironment[sub]!.map(item => item?.id).filter(Boolean));
      for (const item of importData.lightEnvironment[sub]!) {
        if (!item || typeof item !== 'object') continue;
        if (item.id && known.has(item.id)) continue;
        current.lightEnvironment[sub]!.push(item);
        if (item.id) {
          known.add(item.id);
          clearTombstone(current as Parameters<typeof clearTombstone>[0], `lightEnvironment.${sub}`, item.id);
        }
      }
    }
    if (importData.lightEnvironment.burdenAI) current.lightEnvironment.burdenAI = importData.lightEnvironment.burdenAI;
  }
  for (const key of ['sunDefaults', 'sunCorrelations', 'lifelightProfile'] as const) {
    if (importData[key] && typeof importData[key] === 'object' && !Array.isArray(importData[key]) && !current[key]) {
      current[key] = importData[key];
    }
  }
  if (importData.lightDailyVerdicts && typeof importData.lightDailyVerdicts === 'object' && !Array.isArray(importData.lightDailyVerdicts)) {
    if (!current.lightDailyVerdicts || typeof current.lightDailyVerdicts !== 'object' || Array.isArray(current.lightDailyVerdicts)) {
      current.lightDailyVerdicts = {};
    }
    assignSafeEntries(current.lightDailyVerdicts, importData.lightDailyVerdicts, false);
  }
  if (importData.channelMixAI && typeof importData.channelMixAI === 'object' && !Array.isArray(importData.channelMixAI)) {
    current.channelMixAI = importData.channelMixAI;
  }
  if (importData.biologyScoreContextAI && typeof importData.biologyScoreContextAI === 'object' && !Array.isArray(importData.biologyScoreContextAI)) {
    const incoming = importData.biologyScoreContextAI as { updatedAt?: unknown; summary?: unknown };
    const existing = current.biologyScoreContextAI as { updatedAt?: unknown } | undefined;
    const rawIncomingAt = Number(incoming.updatedAt);
    const rawExistingAt = Number(existing?.updatedAt);
    const incomingAt = Number.isFinite(rawIncomingAt) ? rawIncomingAt : 0;
    const existingAt = Number.isFinite(rawExistingAt) ? rawExistingAt : 0;
    if ((typeof incoming.summary === 'string' || incomingAt > 0) && (!existing || incomingAt >= existingAt)) {
      current.biologyScoreContextAI = importData.biologyScoreContextAI;
    }
  }
  if (importData.biologyScoreAI && typeof importData.biologyScoreAI === 'object' && !Array.isArray(importData.biologyScoreAI)) {
    if (!current.biologyScoreAI || typeof current.biologyScoreAI !== 'object' || Array.isArray(current.biologyScoreAI)) {
      current.biologyScoreAI = {};
    }
    for (const [id, answer] of Object.entries(importData.biologyScoreAI)) {
      if (UNSAFE_KEYS.has(id) || !answer || typeof (answer as { text?: unknown }).text !== 'string') continue;
      current.biologyScoreAI[id] = mergeBiologyScoreAIRecords(current.biologyScoreAI[id], answer);
    }
  }
  if (importData.biologyScoreContextSettings && typeof importData.biologyScoreContextSettings === 'object' && !Array.isArray(importData.biologyScoreContextSettings)) {
    if (!current.biologyScoreContextSettings || typeof current.biologyScoreContextSettings !== 'object' || Array.isArray(current.biologyScoreContextSettings)) {
      current.biologyScoreContextSettings = {};
    }
    assignSafeEntries(current.biologyScoreContextSettings, importData.biologyScoreContextSettings, true);
  }
  if (importData.wearableSummary && typeof importData.wearableSummary === 'object' && !Array.isArray(importData.wearableSummary)) {
    current.wearableSummary = importData.wearableSummary;
  }
  if (Array.isArray(importData.wearableCardOrder)) {
    current.wearableCardOrder = importData.wearableCardOrder;
  }
  if (importData.wearablePrimaryOverride && typeof importData.wearablePrimaryOverride === 'object' && !Array.isArray(importData.wearablePrimaryOverride)) {
    const liveSources = new Set([
      ...Object.keys(current.wearableConnections || {}),
      ...Object.keys(importData.wearableSummary?.sources || {}),
      ...Object.keys(current.wearableSummary?.sources || {}),
    ]);
    const pruned: Record<string, unknown> = {};
    for (const [metricId, sourceId] of Object.entries(importData.wearablePrimaryOverride)) {
      if (UNSAFE_KEYS.has(metricId)) continue;
      if (liveSources.has(sourceId as string)) pruned[metricId] = sourceId;
    }
    current.wearablePrimaryOverride = pruned;
  }
}
