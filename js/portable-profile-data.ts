import { hasManualBodyReadings, parseManualMirrorEntry } from './manual-reading-fields.js';

// Portable client records can leave the device independently of a full backup.
// Adding a field here deliberately makes it available to recipients.
const fields = [
  'entries', 'notes', 'supplements', 'healthGoals', 'diagnoses', 'diet', 'exercise',
  'sleepRest', 'sleepCircadian', 'lightCircadian', 'stress', 'loveLife', 'environment',
  'interpretiveLens', 'contextNotes', 'menstrualCycle', 'emfAssessment', 'genetics',
  'geneticsLifecycle', 'geneticsSnpTombstones', 'biometrics', 'customMarkers',
  'customMarkerLifecycle', 'markerPlacements', 'labOrdering', 'labPanelTombstones',
  'refOverrides', 'categoryLabels', 'categoryIcons', 'markerLabels', 'markerNotes',
  'markerValueNotes', 'manualValues', 'manualMetricTombstones', 'manualBodyReadings',
  'changeHistory', 'chatSummaries', 'wearableSummary', 'wearableCardOrder',
  'wearablePrimaryOverride', 'sunSessions', 'deviceSessions', 'lightDevices',
  'lightAudits', 'lightMeasurements', 'lightEnvironment', 'sunDefaults', 'sunCorrelations',
  'lifelightProfile', 'lightDailyVerdicts', 'channelMixAI', 'biologyScoreContextAI',
  'biologyScoreAI', 'biologyScoreContextSettings', 'contextSourceSettings', 'nutritionContextDays',
  'nutritionTargets', 'importSnapshots', '_deleted',
] as const;

const UNSAFE_MAP_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizePlainMap(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !UNSAFE_MAP_KEYS.has(key)));
}

export function projectPortableProfileData(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid profile data.');
  const record = value as Record<string, unknown>;
  const portable = Object.fromEntries(fields.filter(key => Object.hasOwn(record, key)).map(key => [key, sanitizePlainMap(record[key])]));
  if (Object.hasOwn(portable, 'manualBodyReadings')) {
    const mirror = portable.manualBodyReadings;
    portable.manualBodyReadings = Object.fromEntries(Object.entries(mirror && typeof mirror === 'object' && !Array.isArray(mirror) ? mirror : {}).flatMap(([key, raw]) => {
      const entry = parseManualMirrorEntry(key, raw);
      return entry ? [[key, {value: entry.value, updatedAt: entry.updatedAt}]] : [];
    }));
  }
  return portable;
}

export function readStoredPortableProfile(raw: string | null): Record<string, unknown> {
  if (raw === null) return {};
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new Error('Stored profile data could not be read.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid stored profile data.');
  return value as Record<string, unknown>;
}

export function hasPortableProfileContent(data: Record<string, unknown>) {
  return fields.some(key => {
    if (key === 'nutritionContextDays') return false;
    if (key === 'manualBodyReadings') return hasManualBodyReadings(data[key]);
    const value = data[key];
    return typeof value === 'object' && value !== null ? Object.keys(value).length > 0 : Boolean(value);
  });
}
