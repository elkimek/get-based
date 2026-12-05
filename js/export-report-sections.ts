import type { JSONDetached } from './export-report.js';
// Optional report histories, projected into allowlisted, printable facts.
import { reportDay, summarizeNutrition, summarizeWearables, summarizeLight, summarizeEnvironment } from './export-report-aggregates.js';
export { reportDay };
import { NUTRIENT_DEFINITIONS } from './nutrition-nutrient-registry.js';
import { CANONICAL_METRICS, adapterById, isMetricValueMeaningful } from './wearable-adapters.js';
import { formatWearableMetricValue, wearableDisplayUnit } from './wearables-formatters.js';
import { bodyMeasurementRecords, bodyPositionLabel, WAIST_SITES } from './body-measurement-model.js';
import { pbmJoulesPerCm2, circadianMelanopicLux, vitaminDIUPerSession } from './sun-spectrum.js';
import { formatReportEMFAssessment, sanitizeEMFForReport } from './emf-model.js';
import { formatValue } from './utils.js';
import type { ReportNutritionMeal, ReportWearableRecord, ReportLightRecord, ReportLightSession, ReportEnvironmentSources, ReportEnvironmentMeasurement } from './export-report-aggregates.js';
import type { ManualBodyReading } from '../types/app-state.js';
import type { NutritionMeal } from '../types/nutrition-data.js';
import type { StoredNutritionMeal } from './nutrition-sync-sanitize.js';
import type { Biometrics } from '../types/profile-context-data.js';
import type { WearableSummarySnapshot } from './wearables-summary-model.js';
import type { StoredWearableRow } from './wearable-storage-types.js';
import type { CanonicalWearableMetricId } from './wearable-adapters.js';
import type { DeviceSessionRecord, LightDeviceRecord } from './light-devices-store.js';
import type { SunSessionRecord } from './sun-sessions-store.js';

export type ReportMeal = Omit<ReportNutritionMeal, 'eatenAt'> & Pick<Partial<StoredNutritionMeal>, 'eatenAt'> & Partial<Pick<NutritionMeal, 'id' | 'name' | 'components' | 'note'>> & {
  images?: unknown; image?: unknown; dataUrl?: unknown; photoDataUrl?: unknown; fullSizePhoto?: unknown;
  notes?: unknown;
  assumptions?: { join?: (separator: string) => unknown } | null;
  warnings?: { join?: (separator: string) => unknown } | null;
  uncertainties?: { join?: (separator: string) => unknown } | null;
};
interface ReportSessionSafety extends Partial<NonNullable<DeviceSessionRecord['safety']>> {
  fitzpatrick?: NonNullable<SunSessionRecord['safety']>['fitzpatrick'];
}
export type ReportSession = Omit<ReportLightSession, 'safety'>
  & Partial<Pick<DeviceSessionRecord, 'deviceSnapshot' | 'notes' | 'fitzpatrick'>>
  & Partial<Pick<SunSessionRecord, 'atmosphere'>>
  & { safety?: ReportSessionSafety | null };
export interface ReportSources extends Omit<ReportEnvironmentSources, 'lightMeasurements'> {
  nutritionMeals?: Array<ReportMeal | null | undefined> | null | undefined;
  deletedMeals?: unknown[] | null | undefined;
  _deleted?: { nutritionMeals?: unknown[] | null | undefined } | null | undefined;
  wearableSummary?: WearableSummarySnapshot | null | undefined;
  wearableDaily?: StoredWearableRow[] | null | undefined;
  biometrics?: Biometrics | null | undefined;
  manualBodyReadings?: Record<string, ManualBodyReading> | null | undefined;
  manualMetricTombstones?: Record<string, number> | null | undefined;
  unavailableWearableRows?: unknown;
  sunSessions?: ReportSession[] | null | undefined;
  deviceSessions?: ReportSession[] | null | undefined;
  lightDevices?: LightDeviceRecord[] | null | undefined;
  lightMeasurements?: Array<ReportEnvironmentMeasurement & { notes?: unknown }> | null | undefined;
}
/** Detail loading writes native store fields into an otherwise detached snapshot. */
export type ReportSourceReader = { [Key in keyof ReportSources]: ReportSources[Key] | JSONDetached<ReportSources>[Key] };
export interface ReportSectionScope {
  startDate?: string | null | undefined;
  endDate?: string | null | undefined;
  unitSystem: string;
}
export interface ExtraReportSection {
  id: string;
  title: string;
  columns: string[];
  rows: unknown[][];
  note: string;
  summary?: ReturnType<typeof summarizeNutrition | typeof summarizeWearables | typeof summarizeLight | typeof summarizeEnvironment>;
}


export const EXTRA_REPORT_SECTIONS = [
  { id: 'nutrition', label: 'Nutrition and hydration logs' },
  { id: 'wearables', label: 'Body and wearable measurements' },
  { id: 'light', label: 'Sun and light-device sessions' },
  { id: 'environment', label: 'Light environment and assessments' },
];
const SOURCE_FIELDS = {
  nutrition: ['nutritionMeals'],
  wearables: ['wearableSummary', 'biometrics', 'manualBodyReadings', 'manualMetricTombstones'],
  light: ['sunSessions', 'deviceSessions', 'lightDevices'],
  environment: ['lightEnvironment', 'lightMeasurements', 'lightAudits', 'emfAssessment'],
};
export function captureReportSources(importedData: ReportSources, sections: string[]): JSONDetached<ReportSources> {
  const sources: JSONDetached<ReportSources> = {};
  for (const section of sections) for (const field of (SOURCE_FIELDS as Record<string, string[]>)[section] || []) {
    if ((importedData as Record<string, unknown>)[field] != null) {
      const raw = (importedData as Record<string, unknown>)[field];
      const value = field === 'nutritionMeals'
        ? (raw as ReportMeal[]).map(({ images, image, dataUrl, photoDataUrl, fullSizePhoto, ...meal }) => meal)
        : field === 'emfAssessment'
          ? sanitizeEMFForReport(raw)
          : raw;
      if (value != null) (sources as Record<string, unknown>)[field] = JSON.parse(JSON.stringify(value));
    }
  }
  if (sections.includes('nutrition')) sources.deletedMeals = [...(importedData._deleted?.nutritionMeals || [])];
  return sources;
}
const FIELD_LABELS = { cct: 'Color temperature (K)', distanceCm: 'Distance (cm)', vitamin_d: 'Vitamin D', nir_solar: 'Solar near-IR', pbm_red: 'Red light', pbm_nir: 'Near-IR', circadian: 'Circadian', erythemalSED: 'Modeled erythemal dose (SED)' };
const humanize = (value: unknown) => (FIELD_LABELS as Record<string, string>)[value as string] || String(value ?? '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').replace(/^./, char => char.toUpperCase());
function channelExposure(key: string, value: number, session: ReportLightSession | JSONDetached<ReportLightSession>) {
  const label = humanize(key);
  if (['nir_solar', 'pbm_red', 'pbm_nir'].includes(key)) return `${label}: ${formatValue(pbmJoulesPerCm2(value))} J/cm²`;
  if (key === 'circadian' && session.durationMin! > 0) return `${label}: ${formatValue(circadianMelanopicLux(value, session.durationMin!))} estimated melanopic-equivalent lux`;
  const fitz = (session.safety as ReportSession['safety'] | JSONDetached<ReportSession['safety']>)?.fitzpatrick || (session as ReportSession | JSONDetached<ReportSession>).fitzpatrick;
  if (key === 'vitamin_d' && fitz) return `${label}: ${formatValue(vitaminDIUPerSession(value, fitz, (session as ReportSession | JSONDetached<ReportSession>).atmosphere?.uvIndex as number | null | undefined, !!session.bodyExposure?.rotatedSides, null, session.bodyExposure?.fraction))} modeled IU-equivalent`;
  return `${label}: ${formatValue(value)} a.u.`;
}
const ROOM_REPORT_FIELDS = ['primarySource', 'daylightLevel', 'cct', 'flickerScore', 'hoursOccupiedPerDay', 'eveningHoursAfterSunset', 'notes'];
const SCREEN_REPORT_FIELDS = ['hoursPerDay', 'eveningUseAfterSunset', 'blueBlockerEnabled', 'flickerScore'];
const AUDIT_MEASUREMENT_REPORT_FIELDS = ['tool', 'label', 'value', 'unit', 'confidence', 'notes', 'extra'];
function facts(record: unknown, keys: string[]): string {
  return keys.filter(key => (record as Record<string, unknown> | null | undefined)?.[key] != null && (record as Record<string, unknown>)[key] !== '').map(key => `${humanize(key)}: ${describe((record as Record<string, unknown>)[key])}`).join('; ');
}
function describe(value: unknown): string {
  if (Array.isArray(value)) return value.map(describe).join(', ');
  if (value && typeof value === 'object') return facts(value, Object.keys(value).filter(key => !/^(id|.*Id|.*At|ai.*|.*Analysis|.*Prompt|metadataHistory|readingHistory|todayOverride)$/i.test(key)));
  return String(value ?? '');
}
function formatReportLightAudit(item: unknown): string {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return '';
  const audit = item as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof audit.label === 'string' && audit.label.trim()) parts.push(`Label: ${audit.label.trim()}`);
  if (typeof audit.notes === 'string' && audit.notes.trim()) parts.push(`Notes: ${audit.notes.trim()}`);
  if (Array.isArray(audit.rooms) && audit.rooms.length > 0) {
    const rooms = audit.rooms
      .filter((room): room is Record<string, unknown> => !!room && typeof room === 'object' && !Array.isArray(room))
      .map(room => {
        const name = typeof room.name === 'string' && room.name.trim() ? room.name.trim() : 'Room';
        const detail = facts(room, ROOM_REPORT_FIELDS);
        return detail ? `${name} (${detail})` : name;
      });
    if (rooms.length) parts.push(`Rooms: ${rooms.join('; ')}`);
  }
  if (Array.isArray(audit.screens) && audit.screens.length > 0) {
    const screens = audit.screens
      .filter((screen): screen is Record<string, unknown> => !!screen && typeof screen === 'object' && !Array.isArray(screen))
      .map(screen => {
        const device = screen.device ? humanize(screen.device) : 'Screen';
        const detail = facts(screen, SCREEN_REPORT_FIELDS);
        return detail ? `${device} (${detail})` : device;
      });
    if (screens.length) parts.push(`Screens: ${screens.join('; ')}`);
  }
  if (Array.isArray(audit.measurements) && audit.measurements.length > 0) {
    const measurements = audit.measurements
      .filter((measurement): measurement is Record<string, unknown> => !!measurement && typeof measurement === 'object' && !Array.isArray(measurement))
      .map(measurement => facts(measurement, AUDIT_MEASUREMENT_REPORT_FIELDS))
      .filter(Boolean);
    if (measurements.length) parts.push(`Measurements: ${measurements.join('; ')}`);
  }
  return parts.join('; ');
}
export function buildExtraReportSections(sources: ReportSourceReader, sections: string[], scope: ReportSectionScope) {
  const within = (value: unknown) => { const day = reportDay(value); return !day || ((!scope.startDate || day >= scope.startDate) && (!scope.endDate || day <= scope.endDate)); };
  const result: ExtraReportSection[] = [];
  const add = (id: string, title: string, columns: string[], rows: unknown[][], note = '') => result.push({ id, title, columns, rows, note });
  if (sections.includes('nutrition')) {
    const deleted = new Set(sources.deletedMeals || sources._deleted?.nutritionMeals || []);
    const meals = (sources.nutritionMeals || []).filter(meal => meal && !deleted.has(meal.id) && within(meal.localDate || meal.eatenAt)) as Array<ReportMeal | JSONDetached<ReportMeal>>;
    meals.sort((a, b) => String(a.localDate || a.eatenAt || '').localeCompare(String(b.localDate || b.eatenAt || '')));
    add('nutrition', 'Nutrition and hydration', ['Date / meal', 'Recorded nutrients', 'Source and notes'], meals.map(meal => [
      `${meal.localDate || reportDay(meal.eatenAt) || 'Undated'} ${meal.name || 'Meal'}${meal.components?.length ? '\nFoods: ' + meal.components.map(item => item.name || item.description || '').filter(Boolean).join(', ') : ''}`,
      NUTRIENT_DEFINITIONS.filter(field => typeof meal.nutrients?.[field.key] === 'number' && Number.isFinite(meal.nutrients[field.key])).map(field => `${field.label}: ${formatValue(meal.nutrients![field.key] as number)} ${field.unit}`).join('\n') || 'Not recorded',
      [humanize(meal.source?.kind || 'Not specified'), (meal as { note?: unknown }).note || meal.notes, meal.assumptions?.join?.('; '), ((meal as { warnings?: unknown[] }).warnings || meal.uncertainties)?.join?.('; ')].filter(Boolean).join('\n'),
    ]), 'Recorded or estimated intake, not a complete dietary assessment. Missing nutrients are not zero. Photos are excluded.');
    result[result.length - 1]!.summary = summarizeNutrition(meals);
  }
  if (sections.includes('wearables')) {
    const rows: Array<[string, string, ...unknown[]]> = [];
    const records: ReportWearableRecord[] = [];
    const append = (id: string, value: unknown, date: unknown, source: unknown, kind: string, metricLabel?: string) => {
      const metric = CANONICAL_METRICS[id as CanonicalWearableMetricId];
      if (!metric || !isMetricValueMeaningful(id, value) || !within(date)) return;
      records.push({ id, ...(metricLabel ? { metricLabel } : {}), value, date, source, kind } as ReportWearableRecord);
      const sourceLabel = adapterById(source)?.displayName || adapterById(source)?.label || source || 'Not specified';
      rows.push([date as string || 'Undated', metricLabel || `${metric.label} ${metric.sub || ''}`.trim(), formatWearableMetricValue(id, value as number, metric.unit, scope.unitSystem), wearableDisplayUnit(id, metric.unit, scope.unitSystem), sourceLabel, kind]);
    };
    for (const [id, metric] of Object.entries(sources.wearableSummary?.metrics || {})) append(id, metric.latest, metric.latestDate, metric.primarySource, 'Synced latest reading');
    for (const row of sources.wearableDaily || []) for (const id of Object.keys(CANONICAL_METRICS)) append(id, row[id], row.date, row.source, 'Local daily history');
    for (const item of sources.biometrics?.weight || []) append('weight', /lb/i.test(item.unit || '') ? item.value! / 2.2046226218 : item.value, item.date, 'manual', 'Profile history');
    for (const item of sources.biometrics?.bp || []) {
      const bp = item as { systolic?: unknown; diastolic?: unknown; sys?: unknown; dia?: unknown; date?: unknown };
      const sys = bp.systolic ?? bp.sys;
      const dia = bp.diastolic ?? bp.dia;
      if (typeof sys === 'number' && Number.isFinite(sys) && sys > 0) append('bp_systolic', sys, bp.date, 'manual', 'Profile history');
      if (typeof dia === 'number' && Number.isFinite(dia) && dia > 0) append('bp_diastolic', dia, bp.date, 'manual', 'Profile history');
    }
    for (const item of sources.biometrics?.pulse || []) append('rhr', item.value, item.date, 'manual', 'Profile history');
    const bodyInput: Parameters<typeof bodyMeasurementRecords>[0] = {
      ...(sources.manualBodyReadings ? { manualBodyReadings: sources.manualBodyReadings as Record<string, ManualBodyReading> } : {}),
      ...(sources.manualMetricTombstones ? { manualMetricTombstones: sources.manualMetricTombstones as Record<string, number> } : {}),
    };
    const waistMethodLabel = (position: Parameters<typeof bodyPositionLabel>[0], site: string) => {
      const siteLabel = WAIST_SITES.find(item => item.id === site)?.label.toLowerCase() || site;
      return `${bodyPositionLabel(position)}, ${siteLabel}`;
    };
    for (const w of bodyMeasurementRecords(bodyInput, 'waist')) {
      const method = waistMethodLabel(w.position, w.site);
      append('waist', w.valueCm, w.date, 'manual', 'Body measurement', `Waist (${method})`);
      if (w.hipCm !== null) {
        append('waist', w.hipCm, w.date, 'manual', 'Body measurement', `Hips (${method})`);
      }
    }
    for (const s of bodyMeasurementRecords(bodyInput, 'abdominal_depth')) {
      append('abdominal_depth', s.valueCm, s.date, 'manual', 'Body measurement');
    }
    rows.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
    add('wearables', 'Body and wearable measurements', ['Date', 'Metric', 'Value', 'Unit', 'Source', 'Coverage'], rows, `Daily history is available only where stored on this device; synced latest readings are labeled separately.${sources.unavailableWearableRows ? ` ${sources.unavailableWearableRows} local rows could not be decrypted and are omitted.` : ''}`);
    result[result.length - 1]!.summary = summarizeWearables(records, scope);
  }
  if (sections.includes('light')) {
    const rows: Array<[string, string, ...unknown[]]> = [];
    const recordedSessions: ReportLightRecord[] = [];
    for (const [kind, sessions] of [['Sun', sources.sunSessions], ['Device', sources.deviceSessions]] as Array<[string, Array<ReportSession | JSONDetached<ReportSession>> | null | undefined]>) for (const session of sessions || []) {
      if (!within(session.startedAt)) continue;
      const device = session.deviceSnapshot || sources.lightDevices?.find(item => item.id === session.deviceId);
      recordedSessions.push({ kind, session, device });
      rows.push([reportDay(session.startedAt) || 'Undated', kind === 'Device' ? `Device: ${device?.name || 'Unnamed'}` : kind,
        !session.endedAt ? 'In progress' : session.durationMin != null ? `${formatValue(session.durationMin)} min` : 'Not recorded',
        [facts(session, ['mode', 'distanceCm', 'bodyArea', 'bodyExposure', 'eyeExposure', 'eyesProtected']), session.notes].filter(Boolean).join('\n'),
        session.doses ? Object.entries(session.doses).filter(([, value]) => typeof value === 'number').map(([key, value]) => channelExposure(key, value as number, session)).join('\n') : 'Not calculated',
        facts(session.safety, ['unsafeEyeExposure', 'erythemalSED', 'uvDoseStatus', 'conservativeBaseMedFraction']),
      ]);
    }
    rows.sort((a, b) => a[0].localeCompare(b[0]));
    add('light', 'Sun and light-device sessions', ['Date', 'Source', 'Duration', 'Exposure / notes', 'Modeled channel exposure', 'Safety context'], rows, 'Exposure values are model estimates, not measured health effects or vitamin D intake. Unconverted channels use model units (a.u.); missing calculations are identified.');
    result[result.length - 1]!.summary = summarizeLight(recordedSessions, channelExposure);
  }
  if (sections.includes('environment')) {
    const rows: unknown[][] = [];
    for (const room of sources.lightEnvironment?.rooms || []) rows.push(['Current room', room.name || 'Room', facts(room, ROOM_REPORT_FIELDS)]);
    for (const screen of sources.lightEnvironment?.screens || []) rows.push(['Current screen', humanize(screen.device), facts(screen, SCREEN_REPORT_FIELDS)]);
    for (const item of sources.lightMeasurements || []) if (within(item.capturedAt)) rows.push([reportDay(item.capturedAt) || 'Undated', item.label || humanize(item.tool), [sources.measurementFacts?.[item.id as string] || facts(item, ['value', 'confidence', 'notes', 'extra']), item.notes].filter(Boolean).join('\n')]);
    for (const item of sources.lightAudits || []) if (within(item.createdAt || item.date)) rows.push([reportDay(item.createdAt || item.date) || 'Undated', 'Light audit', formatReportLightAudit(item)]);
    for (const item of sources.emfAssessment?.assessments || (sources.emfAssessment ? [sources.emfAssessment] : [])) if (within(item.date)) rows.push([item.date || 'Undated', item.label || 'EMF assessment', formatReportEMFAssessment(item)]);
    add('environment', 'Light environment and assessments', ['Date / scope', 'Record', 'Recorded context'], rows, 'Current room and screen settings are a present-day snapshot; dated measurements, light audits and EMF assessments follow the selected date range. Screening and estimated values are not clinical measurements. Photos are excluded.');
    result[result.length - 1]!.summary = summarizeEnvironment(sources, within, facts, formatReportLightAudit, formatReportEMFAssessment);
  }
  return result;
}
export async function loadExtraReportSources(profileId: string, sources: ReportSourceReader, sections: string[], scope: ReportSectionScope) {
  if (sections.includes('nutrition') && !Array.isArray(sources.nutritionMeals)) {
    const { listNutritionMeals } = await import('./nutrition-store.js');
    sources.nutritionMeals = await listNutritionMeals(profileId, { limit: Number.MAX_SAFE_INTEGER }) as ReportMeal[];
  }
  if (sections.includes('wearables')) {
    const { getDailyForReport } = await import('./wearables-store.js');
    const history = await getDailyForReport(profileId, scope.startDate, scope.endDate);
    sources.wearableDaily = history.rows;
    sources.unavailableWearableRows = history.unavailable;
  }
  if (sections.includes('environment')) {
    const { buildMeasurementFacts } = await import('./light-tools-ai-analysis.js');
    sources.measurementFacts = Object.fromEntries((sources.lightMeasurements || []).map(item => [item.id, buildMeasurementFacts(item).join('\n')]));
  }
  return buildExtraReportSections(sources, sections, scope);
}
