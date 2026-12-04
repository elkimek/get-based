// AI context-source preferences, cache fingerprinting, and invalidation.

import { state } from './state.js';
import { hashString } from './utils.js';
import * as profileModule from './profile.js';
import {
  CONTEXT_SOURCE_IDS,
  getLabGroupContextSourceSlug,
  isContextSourceEnabled,
  setContextSourceEnabled,
} from './context-source-registry.js';
import {
  isWearableContextEnabled,
  setWearableContextEnabledState,
} from './lab-context-wearables.js';

import type { ProfileData } from '../types/app-state.js';

interface LabContextCache { fingerprint: string | null; context: string | null }
interface BiologyScoreContextSettings { includeLightContext?: unknown }

let labContextCache: LabContextCache = { fingerprint: null, context: null };

export const NUTRITION_CONTEXT_DAY_OPTIONS = Object.freeze([7, 30, 90]);

export function normalizeNutritionContextDays(days: unknown): 7 | 30 | 90 {
  const value = Number(days);
  return value === 7 || value === 30 || value === 90 ? value : 30;
}

export function getNutritionContextDays(data: Pick<ProfileData, 'nutritionContextDays'> | null | undefined = state.importedData) {
  return normalizeNutritionContextDays(data?.nutritionContextDays);
}

export function setNutritionContextDays(days: unknown) {
  if (!state.importedData || typeof state.importedData !== 'object') return 30;
  const value = normalizeNutritionContextDays(days);
  state.importedData.nutritionContextDays = value;
  invalidateLabContextCache();
  return value;
}

function getActiveContextProfileId() {
  try { return localStorage.getItem('labcharts-active-profile') || state.currentProfile || 'default'; }
  catch { return state.currentProfile || 'default'; }
}

function getStoredContextPreferencePart(profileId: string) {
  const stored: string[] = [];
  try {
    const scopedPrefix = `labcharts-${profileId}-ai-ctx-`;
    const legacyPrefix = 'labcharts-ai-ctx-';
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || (!key.startsWith(scopedPrefix) && !key.startsWith(legacyPrefix))) continue;
      stored.push(`${key}=${localStorage.getItem(key) || ''}`);
    }
  } catch {}
  return stored.sort().join(',');
}

function getContextPreferencePart() {
  const profileId = getActiveContextProfileId();
  return [
    `activeProfile:${profileId}`,
    `stateProfile:${state.currentProfile || ''}`,
    `sources:${[
      `${CONTEXT_SOURCE_IDS.INSIGHT_CARDS}:${isInsightContextCardsEnabled() ? 'on' : 'off'}`,
      `${CONTEXT_SOURCE_IDS.SUPPLEMENTS_MEDS}:${isSupplementsMedsContextEnabled() ? 'on' : 'off'}`,
      `${CONTEXT_SOURCE_IDS.LAB_MARKERS}:${isLabMarkersContextEnabled() ? 'on' : 'off'}`,
      `${CONTEXT_SOURCE_IDS.GENOME_SUMMARY}:${isGeneticsSummaryInAIContext() ? 'on' : 'off'}`,
      `${CONTEXT_SOURCE_IDS.GENOME_PRIORITY}:${isGeneticsPriorityInAIContext() ? 'on' : 'off'}`,
      `${CONTEXT_SOURCE_IDS.GENOME_INVENTORY}:${isGeneticsInventoryInAIContext() ? 'on' : 'off'}`,
      `${CONTEXT_SOURCE_IDS.LIGHT_SUN}:${isLightSunContextEnabled() ? 'on' : 'off'}`,
      `${CONTEXT_SOURCE_IDS.WEARABLES}:${isWearableContextEnabled() ? 'on' : 'off'}`,
      `${CONTEXT_SOURCE_IDS.NUTRITION}:${isNutritionContextEnabled() ? 'on' : 'off'}:${getNutritionContextDays()}d`,
    ].join(',')}`,
    `stored:${getStoredContextPreferencePart(profileId)}`,
  ].join('|');
}

export function getContextDisclosureFingerprint() { return getContextPreferencePart(); }

export function getLabContextFingerprint() {
  const data = state.importedData;
  // Values and per-draw context can change without replacing the entries
  // array. Hash the rows themselves so collection-time/fasting edits cannot
  // reuse an AI context assembled from stale draw metadata.
  const entryPart = hashString(JSON.stringify(data.entries || []));
  const cardPart = ['healthGoals', 'diagnoses', 'supplements', 'biometrics', 'genetics',
    'menstrualCycle', 'diet', 'exercise', 'sleepRest', 'lightCircadian', 'stress',
    'loveLife', 'environment', 'emfAssessment', 'changeHistory', 'wearableSummary',
    'manualBodyReadings', 'manualMetricTombstones',
    'sunSessions', 'deviceSessions', 'lightDevices', 'lightEnvironment',
    'lightMeasurements', 'lightAudits', 'sunDefaults',
  ].map(key => hashString(JSON.stringify(data[key] || ''))).join(',');
  const profileHeight = typeof profileModule.getProfileHeight === 'function'
    ? profileModule.getProfileHeight(state.currentProfile)
    : null;
  const profileLocation = typeof profileModule.getProfileLocation === 'function'
    ? profileModule.getProfileLocation(state.currentProfile)
    : null;
  const profileLatitude = typeof profileModule.getLatitudeFromLocation === 'function'
    ? profileModule.getLatitudeFromLocation()
    : null;
  return hashString([
    entryPart, cardPart,
    hashString(JSON.stringify(state.nutritionSummary || '')),
    state.profileSex || '', state.profileDob || '',
    JSON.stringify(profileHeight || ''), JSON.stringify(profileLocation || ''), profileLatitude || '',
    state.unitSystem || '', state.rangeMode || '',
    data.interpretiveLens || '', data.contextNotes || '',
    JSON.stringify(data.notes || []), JSON.stringify(data.markerNotes || {}), JSON.stringify(data.markerValueNotes || {}),
    JSON.stringify(data.customMarkers || {}), JSON.stringify(data.markerPlacements || {}), JSON.stringify(data.labPanelTombstones || {}),
    JSON.stringify(data.contextSourceSettings || {}),
    JSON.stringify(data.nutritionContextDays || 30),
    JSON.stringify(data.biologyScoreContextSettings || {}),
    JSON.stringify(data.refOverrides || {}), JSON.stringify(data.categoryLabels || {}),
    JSON.stringify(data.markerLabels || {}),
    getContextPreferencePart(),
  ].join('|'));
}

export function getCachedLabContext(fingerprint: string) {
  return labContextCache.fingerprint === fingerprint && labContextCache.context
    ? labContextCache.context
    : null;
}

export function setCachedLabContext(fingerprint: string, context: string) {
  labContextCache = { fingerprint, context };
}

export function invalidateLabContextCache() {
  labContextCache = { fingerprint: null, context: null };
}

function groupContextLegacyKey(groupName: unknown) {
  const group = String(groupName || '').replace(/[\u0000-\u001F\u007F]/g, ' ').trim();
  return group ? `labcharts-ai-ctx-${group}` : null;
}

export function isGroupInAIContext(groupName: unknown) {
  const slug = getLabGroupContextSourceSlug(groupName);
  if (!slug) return true;
  return isContextSourceEnabled(slug, {
    defaultValue: true,
    legacyKey: groupContextLegacyKey(groupName),
  });
}

export function setGroupInAIContext(groupName: unknown, val: unknown) {
  const slug = getLabGroupContextSourceSlug(groupName);
  if (!slug) return;
  setContextSourceEnabled(slug, !!val, { legacyKey: groupContextLegacyKey(groupName) });
  invalidateLabContextCache();
}

export function isGeneticsInventoryInAIContext() {
  return isContextSourceEnabled(CONTEXT_SOURCE_IDS.GENOME_INVENTORY);
}

export function setGeneticsInventoryInAIContext(on: unknown) {
  setContextSourceEnabled(CONTEXT_SOURCE_IDS.GENOME_INVENTORY, on);
  invalidateLabContextCache();
}

function biologyScoreContextSettings() {
  const imported = (state.importedData || {}) as { biologyScoreContextSettings?: BiologyScoreContextSettings };
  if (!imported.biologyScoreContextSettings || typeof imported.biologyScoreContextSettings !== 'object') {
    imported.biologyScoreContextSettings = {};
  }
  return imported.biologyScoreContextSettings;
}

function setProfileContextEnabled(slug: string, on: unknown, legacyKey: string | null = null) {
  setContextSourceEnabled(slug, on, { legacyKey });
  invalidateLabContextCache();
}

export function isInsightContextCardsEnabled() {
  return isContextSourceEnabled(CONTEXT_SOURCE_IDS.INSIGHT_CARDS);
}

export function setInsightContextCardsEnabled(on: unknown) {
  setProfileContextEnabled(CONTEXT_SOURCE_IDS.INSIGHT_CARDS, on);
}

export function isSupplementsMedsContextEnabled() {
  return isContextSourceEnabled(CONTEXT_SOURCE_IDS.SUPPLEMENTS_MEDS);
}

export function setSupplementsMedsContextEnabled(on: unknown) {
  setProfileContextEnabled(CONTEXT_SOURCE_IDS.SUPPLEMENTS_MEDS, on);
}

export function isLabMarkersContextEnabled() {
  return isContextSourceEnabled(CONTEXT_SOURCE_IDS.LAB_MARKERS);
}

export function setLabMarkersContextEnabled(on: unknown) {
  setProfileContextEnabled(CONTEXT_SOURCE_IDS.LAB_MARKERS, on);
}

export function isGeneticsSummaryInAIContext() {
  return isContextSourceEnabled(CONTEXT_SOURCE_IDS.GENOME_SUMMARY);
}

export function setGeneticsSummaryInAIContext(on: unknown) {
  setProfileContextEnabled(CONTEXT_SOURCE_IDS.GENOME_SUMMARY, on);
}

export function isGeneticsPriorityInAIContext() {
  return isContextSourceEnabled(CONTEXT_SOURCE_IDS.GENOME_PRIORITY);
}

export function setGeneticsPriorityInAIContext(on: unknown) {
  setProfileContextEnabled(CONTEXT_SOURCE_IDS.GENOME_PRIORITY, on);
}

export function isLightSunContextEnabled() {
  return isContextSourceEnabled(CONTEXT_SOURCE_IDS.LIGHT_SUN, {
    defaultValue: state.importedData?.biologyScoreContextSettings?.includeLightContext !== false,
  });
}

export function setLightSunContextEnabled(on: unknown) {
  setContextSourceEnabled(CONTEXT_SOURCE_IDS.LIGHT_SUN, on);
  biologyScoreContextSettings().includeLightContext = !!on;
  invalidateLabContextCache();
}

export function setWearableContextEnabled(on: unknown) {
  setWearableContextEnabledState(on);
  invalidateLabContextCache();
}

export function isNutritionContextEnabled() {
  return isContextSourceEnabled(CONTEXT_SOURCE_IDS.NUTRITION);
}

export function setNutritionContextEnabled(on: unknown) {
  setContextSourceEnabled(CONTEXT_SOURCE_IDS.NUTRITION, !!on);
  invalidateLabContextCache();
}
