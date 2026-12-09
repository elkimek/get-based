import { WITHINGS_MEASUREMENT_VERSION, WITHINGS_RECLASSIFIED_METRICS } from './withings-measurement-version.js';
import { reconcileCustomMarkerLifecycle } from './custom-marker-lifecycle.js';
// profile-data-migrations.js — Deterministic imported profile-data upgrades.

import { SPECIALTY_MARKER_DEFS } from './specialty-marker-catalog.js';
import { normalizeContextSourceSettings } from './context-source-registry.js';
import { migrateCustomMarkerIdentities } from './custom-marker-identity.js';
import { migrateMarkerPlacements } from './marker-placement.js';
import { normalizeLightEnvironmentEveningFields } from './light-env-evening.js';
import {
  deleteLabEntryMarker,
  renameLabEntryMarker,
  setLabEntryMarker,
  syncLabEntryInsulinMirror,
} from './lab-entry.js';
import { repairProfileMarkerData } from './profile-marker-migrations.js';
import { repairEditedImportProvenance } from './profile-import-provenance.js';
import { MARKER_SCHEMA } from './schema.js';
import { migrateSupplementMedicationRecords } from './supplement-medication-domain.js';

import type { ProfileData, NormalizedProfileData } from '../types/app-state.js';
import { legacyContextNote } from './context-card-legacy.js';
import type { LightCircadianContext, SleepContext } from '../types/profile-context-data.js';
import { migrateLabPanelIdentities } from './lab-panel-identity.js';
import { filterRemovedLabPanels } from './lab-panel-deletions.js';
import { reconcileGeneticsSnpState } from './genetics-snp-lifecycle.js';

export function migrateProfileData(data: ProfileData): NormalizedProfileData;
export function migrateProfileData(data: Partial<ProfileData>): Partial<NormalizedProfileData>;
export function migrateProfileData(data: Partial<ProfileData>): NormalizedProfileData {
  for (const metric of WITHINGS_RECLASSIFIED_METRICS) {
    const reading = data.wearableSummary?.metrics?.[metric];
    if (reading?.primarySource === 'withings' && reading.withingsMeasurementVersion !== WITHINGS_MEASUREMENT_VERSION) {
      delete data.wearableSummary.metrics[metric];
    }
  }
  if (data.genetics || data.geneticsSnpTombstones != null || data.geneticsLifecycle != null) reconcileGeneticsSnpState(data);
  if (Array.isArray(data.entries)) {
    data.entries = data.entries.filter(entry => entry && typeof entry === 'object') as typeof data.entries;
  }
  migrateLabPanelIdentities(data);
  if (Array.isArray(data.entries) && data.labPanelTombstones != null) data.entries = filterRemovedLabPanels(data.entries, data.labPanelTombstones) as typeof data.entries;
  // Migrate sleepCircadian → sleepRest (sleep fields go to sleepRest, circadian items to lightCircadian)
  if (data.sleepCircadian && !data.sleepRest) {
    const sc = data.sleepCircadian as string | SleepContext;
    if (typeof sc === 'string') {
      data.sleepRest = sc.trim() ? { duration: null, quality: null, schedule: null, issues: [], note: sc.trim() } : null;
    } else if (typeof sc === 'object') {
      const issues = Array.isArray(sc.issues) ? sc.issues : [];
      const sleepIssues = issues.filter(i => !['blue light blockers', 'morning sunlight'].includes(i));
      const circadianPractices = issues.filter(i => ['blue light blockers', 'morning sunlight'].includes(i));
      data.sleepRest = { duration: sc.duration || null, quality: sc.quality || null, schedule: sc.schedule || null, issues: sleepIssues, note: sc.note || '' };
      if (circadianPractices.length && !data.lightCircadian) {
        data.lightCircadian = { practices: circadianPractices, timing: null, mealTiming: [], note: '' };
      }
    }
  }
  delete data.sleepCircadian;
  // Merge old circadian + sleep strings → sleepRest (very old legacy)
  if (!data.sleepRest) {
    const parts = [data.circadian, data.sleep].filter((s): s is string => typeof s === 'string' && Boolean(s.trim()));
    if (parts.length) data.sleepRest = { duration: null, quality: null, schedule: null, issues: [], note: parts.join('\n\n') };
  }
  delete data.circadian;
  delete data.sleep;
  // Merge fieldExperts + fieldLens → interpretiveLens
  if (!data.interpretiveLens) {
    const parts = [data.fieldExperts, data.fieldLens].filter((s): s is string => typeof s === 'string' && Boolean(s.trim()));
    if (parts.length) data.interpretiveLens = parts.join('\n\n');
  }
  delete data.fieldExperts;
  delete data.fieldLens;
  // Migrate string fields → structured objects
  if (typeof data.diagnoses === 'string') {
    data.diagnoses = legacyContextNote('diagnoses', data.diagnoses);
  }
  // Backfill familyHistory on existing diagnoses objects from before v1.7.
  if (data.diagnoses && typeof data.diagnoses === 'object' && !Array.isArray(data.diagnoses.familyHistory)) {
    data.diagnoses.familyHistory = [];
  }
  if (typeof data.diet === 'string') {
    data.diet = legacyContextNote('diet', data.diet);
  }
  if (typeof data.exercise === 'string') {
    data.exercise = legacyContextNote('exercise', data.exercise);
  }
  if (typeof data.sleepRest === 'string') {
    data.sleepRest = legacyContextNote('sleepRest', data.sleepRest);
  }
  // Migrate old lightCircadian practices/timing format.
  if (data.lightCircadian && data.lightCircadian.timing && !data.lightCircadian.amLight) {
    const old = data.lightCircadian;
    const newLc: LightCircadianContext & { evening: string[] } = { amLight: null, daytime: null, uvExposure: null, evening: [], cold: null, grounding: null, latitude: null, mealTiming: old.mealTiming || [], note: old.note || '' };
    if (old.practices && old.practices.length) {
      for (const p of old.practices) {
        if (p === 'morning sunlight') newLc.amLight = 'morning outdoor (after sunrise)';
        else if (p === 'blue light blockers') newLc.evening.push('blue blockers after sunset');
        else if (p === 'no screens before bed') newLc.evening.push('no screens 1-2h before bed');
        else if (p === 'red light therapy') { if (!newLc.note) newLc.note = p; else newLc.note += ', ' + p; }
        else if (p === 'UVB exposure') newLc.uvExposure = 'UVB lamp';
        else if (p === 'light therapy lamp') { if (!newLc.amLight) newLc.amLight = 'light therapy lamp'; }
        else if (p === 'blackout curtains') { /* moved to sleep environment */ }
      }
    }
    data.lightCircadian = newLc;
  }
  // Remove singlePoint from fatty acid custom markers (FA now supports trends)
  if (data.customMarkers && typeof data.customMarkers === 'object') {
    for (const def of Object.values(data.customMarkers)) {
      if (def && typeof def === 'object' && def.singlePoint && def.group === 'Fatty Acids') delete def.singlePoint;
    }
  }
  // Migrate hardcoded specialty markers to customMarkers
  if (Array.isArray(data.entries) && data.entries.length) {
    const usedSpecialtyKeys = new Set<string>();
    for (const entry of data.entries) {
      if (!entry || typeof entry !== 'object') continue;
      for (const key of Object.keys(entry.markers || {})) {
        if (SPECIALTY_MARKER_DEFS[key]) usedSpecialtyKeys.add(key);
      }
    }
    if (!data.customMarkers) data.customMarkers = {};
    for (const key of usedSpecialtyKeys) {
      if (!data.customMarkers[key]) {
        const def = SPECIALTY_MARKER_DEFS[key]!;
        data.customMarkers[key] = {
          name: def.name, unit: def.unit,
          refMin: def.refMin, refMax: def.refMax,
          categoryLabel: def.categoryLabel, icon: def.icon,
          group: def.group || null
        };
      }
    }
  }
  // Backfill group for existing customMarkers missing it
  if (data.customMarkers && typeof data.customMarkers === 'object') {
    for (const [key, customMarker] of Object.entries(data.customMarkers)) {
      if (customMarker && typeof customMarker === 'object' && customMarker.group === undefined && SPECIALTY_MARKER_DEFS[key]) {
        customMarker.group = SPECIALTY_MARKER_DEFS[key]!.group || null;
      }
    }
  }
  repairProfileMarkerData(data);
  // Fix corrupted FA-prefixed standard markers.
  if (data.customMarkers && Array.isArray(data.entries) && data.entries.length) {
    const standardLookup: Record<string, string> = {};
    for (const [categoryKey, category] of Object.entries(MARKER_SCHEMA)) {
      if (categoryKey === 'urinalysis') continue;
      for (const markerKey of Object.keys(category.markers)) {
        if (!standardLookup[markerKey]) standardLookup[markerKey] = `${categoryKey}.${markerKey}`;
      }
    }
    const toDelete: string[] = [];
    for (const fullKey of Object.keys(data.customMarkers)) {
      const [categoryKey, markerKey] = fullKey.split('.') as [string, string?];
      if (!markerKey || MARKER_SCHEMA[categoryKey]) continue;
      if (!(categoryKey.endsWith('FA') || categoryKey === 'fattyAcidsTest')) continue;
      const custom = data.customMarkers[fullKey];
      if (!custom || typeof custom !== 'object') continue;
      const target = standardLookup[markerKey];
      const standard = target ? MARKER_SCHEMA[target.split('.')[0]!]?.markers?.[markerKey] : null;
      if (!standard || custom.unit !== standard.unit || /urine|creatinine/i.test(`${custom.name || ''} ${custom.categoryLabel || ''}`)) continue;
      if (SPECIALTY_MARKER_DEFS[fullKey]) continue;
      const standardKey = standardLookup[markerKey];
      if (!standardKey) continue;
      for (const entry of data.entries) {
        renameLabEntryMarker(entry, fullKey, standardKey, { stamp: false });
      }
      toDelete.push(fullKey);
    }
    for (const key of toDelete) delete data.customMarkers[key];

    const standardCategories = new Set(Object.keys(MARKER_SCHEMA));
    for (const entry of data.entries) {
      if (!entry.markers) continue;
      const keys = Object.keys(entry.markers);
      const hasStandard = keys.some(key => standardCategories.has(key.split('.')[0]!));
      if (!hasStandard) continue;
      for (const key of keys) {
        const categoryKey = key.split('.')[0]!;
        if (!standardCategories.has(categoryKey)
            && !SPECIALTY_MARKER_DEFS[key]
            && (categoryKey.endsWith('FA') || categoryKey === 'fattyAcidsTest')) {
          if (data.customMarkers?.[key]) continue;
          deleteLabEntryMarker(entry, key, { recordTombstone: false, stamp: false });
        }
      }
    }
    // Remove orphaned FA custom markers after entry repair.
    for (const fullKey of Object.keys(data.customMarkers)) {
      const categoryKey = fullKey.split('.')[0]!;
      if (MARKER_SCHEMA[categoryKey] || SPECIALTY_MARKER_DEFS[fullKey]) continue;
      if (!(categoryKey.endsWith('FA') || categoryKey === 'fattyAcidsTest')) continue;
      const hasValues = data.entries.some(entry => entry.markers?.[fullKey] !== undefined);
      if (!hasValues) delete data.customMarkers[fullKey];
    }
  }
  // Coalesce historical insulin locations into diabetes.insulin.
  if (Array.isArray(data.entries)) {
    for (const entry of data.entries) {
      if (entry && typeof entry === 'object') syncLabEntryInsulinMirror(entry, { stamp: false });
    }
  }
  // Migrate trombocrit/plateletcrit custom markers → hematology.pct.
  if (Array.isArray(data.entries) && data.customMarkers) {
    const pctAliases = Object.keys(data.customMarkers).filter(key =>
      /tromb|plateletcrit|thrombocrit/i.test(key) && key !== 'hematology.pct'
    );
    for (const oldKey of pctAliases) {
      for (const entry of data.entries) {
        if (entry && typeof entry === 'object') renameLabEntryMarker(entry, oldKey, 'hematology.pct', { stamp: false });
      }
      delete data.customMarkers[oldKey];
    }
  }
  // Migrate hematocrit from fraction (0.45) to percentage (45%).
  if (Array.isArray(data.entries)) {
    for (const entry of data.entries) {
      if (!entry || typeof entry !== 'object') continue;
      const hematocrit = entry.markers?.['hematology.hematocrit'];
      if (typeof hematocrit === 'number' && Number.isFinite(hematocrit) && hematocrit > 0 && hematocrit < 1) {
        setLabEntryMarker(
          entry,
          'hematology.hematocrit',
          parseFloat((hematocrit * 100).toFixed(1)),
          { stamp: false },
        );
      }
    }
  }
  if (data.refOverrides?.['hematology.hematocrit']) {
    const override = data.refOverrides['hematology.hematocrit'];
    if (typeof override.refMin === 'number' && Number.isFinite(override.refMin) && override.refMin > 0 && override.refMin < 1) override.refMin = parseFloat((override.refMin * 100).toFixed(1));
    if (typeof override.refMax === 'number' && Number.isFinite(override.refMax) && override.refMax > 0 && override.refMax < 1) override.refMax = parseFloat((override.refMax * 100).toFixed(1));
    if (typeof override.optimalMin === 'number' && Number.isFinite(override.optimalMin) && override.optimalMin > 0 && override.optimalMin < 1) override.optimalMin = parseFloat((override.optimalMin * 100).toFixed(1));
    if (typeof override.optimalMax === 'number' && Number.isFinite(override.optimalMax) && override.optimalMax > 0 && override.optimalMax < 1) override.optimalMax = parseFloat((override.optimalMax * 100).toFixed(1));
  }
  // Initialize fields added after the original profile schema.
  if (data.healthGoals === undefined) data.healthGoals = [];
  if (data.sleepRest === undefined) data.sleepRest = null;
  if (data.lightCircadian === undefined) data.lightCircadian = null;
  if (data.stress === undefined) data.stress = null;
  if (data.loveLife === undefined) data.loveLife = null;
  if (data.environment === undefined) data.environment = null;
  if (data.interpretiveLens === undefined) data.interpretiveLens = '';
  if (data.contextNotes === undefined) data.contextNotes = '';
  if (data.customMarkers === undefined) data.customMarkers = {};
  if (data.menstrualCycle === undefined) data.menstrualCycle = null;
  if (data.emfAssessment === undefined) data.emfAssessment = null;
  if (data.emfAssessment && !Array.isArray(data.emfAssessment.assessments)) data.emfAssessment = null;
  if (data.genetics === undefined) data.genetics = null;
  if (data.markerNotes === undefined) data.markerNotes = {};
  if (data.markerValueNotes === undefined) data.markerValueNotes = {};
  if (data.biologyScoreAI === undefined) data.biologyScoreAI = {};
  data.contextSourceSettings = normalizeContextSourceSettings(data.contextSourceSettings);
  data.nutritionContextDays = [7, 30, 90].includes(Number(data.nutritionContextDays))
    ? (Number(data.nutritionContextDays) as 7 | 30 | 90)
    : 30;
  if (!data.nutritionTargets || typeof data.nutritionTargets !== 'object'
      || Array.isArray(data.nutritionTargets)) data.nutritionTargets = null;
  // `null` is an upgrade sentinel. The nutrition store uses it once to merge
  // pre-sync device-local meals into the new cross-device thumbnail surface.
  if (data.nutritionMeals === undefined) data.nutritionMeals = null;
  else if (data.nutritionMeals !== null && !Array.isArray(data.nutritionMeals)) data.nutritionMeals = null;
  if (data.changeHistory === undefined) data.changeHistory = [];
  if (data.importSnapshots === undefined) data.importSnapshots = [];
  if (data.biometrics === undefined) data.biometrics = null;
  if (!data.manualMetricTombstones || typeof data.manualMetricTombstones !== 'object'
      || Array.isArray(data.manualMetricTombstones)) data.manualMetricTombstones = {};
  // This optional mirror is created by the first manual write/backfill. Loading
  // unrelated profiles must not create a new synced field or a false change.
  if (data.manualBodyReadings !== undefined && (!data.manualBodyReadings
      || typeof data.manualBodyReadings !== 'object' || Array.isArray(data.manualBodyReadings))) data.manualBodyReadings = {};
  if (data.sunSessions === undefined) data.sunSessions = [];
  if (data.deviceSessions === undefined) data.deviceSessions = [];
  if (data.lightDevices === undefined) data.lightDevices = [];
  if (data.lightEnvironment === undefined) data.lightEnvironment = null;
  normalizeLightEnvironmentEveningFields(data.lightEnvironment);
  if (data.lightMeasurements === undefined) data.lightMeasurements = [];
  if (data.lightAudits === undefined) data.lightAudits = [];
  if (data.sunCorrelations === undefined) data.sunCorrelations = null;
  if (data.lifelightProfile === undefined) data.lifelightProfile = null;
  if (data.sunDefaults === undefined) data.sunDefaults = null;
  // Migration — sunDefaults.location → sunDefaults.coords.
  if (data.sunDefaults && data.sunDefaults.location && !data.sunDefaults.coords) {
    const { lat, lon, label } = data.sunDefaults.location;
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      data.sunDefaults.coords = {
        lat,
        lon,
        source: 'profile-precise',
        ...(label ? { label } : {}),
      };
    }
    delete data.sunDefaults.location;
  }
  migrateSupplementMedicationRecords(data);
  migrateCustomMarkerIdentities(data.customMarkers);
  // Preserve malformed foreign removal metadata without substituting a blank
  // profile. The strict custom-marker owners and sync merger refuse to use it.
  try { reconcileCustomMarkerLifecycle(data); } catch { /* Retain every original field for native recovery. */ }
  migrateMarkerPlacements(data);
  repairEditedImportProvenance(data);
  // Legacy string context has been converted to records above.
  return data as NormalizedProfileData;
}
