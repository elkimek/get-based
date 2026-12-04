// emf-model.js — Shared EMF assessment collection, unit conversion, and display metadata.

import { state } from './state.js';
import { SBM_2015_THRESHOLDS, getEMFSeverity } from './schema-environment.js';

export const MEASUREMENT_TYPES = [
  { key: 'acElectric',       short: 'AC Electric' },
  { key: 'acMagnetic',       short: 'AC Magnetic' },
  { key: 'rfMicrowave',      short: 'RF/Microwave' },
  { key: 'dirtyElectricity', short: 'Dirty Elec.' },
  { key: 'dcMagnetic',       short: 'DC Magnetic' },
];

export const SLEEPING_ROOMS = new Set(['Bedroom', 'Children\'s Room', 'Nursery']);

const SLEEPING_ROOM_PATTERN = /\b(bed\s*room|master\s*bed|guest\s*bed|nursery|children'?s?\s*room|kids?'?\s*room|child'?s?\s*room|sleeping|bunk\s*room|schlafzimmer|kinderzimmer|gästezimmer|ložnice|loznice|dětský\s*pokoj|detsky\s*pokoj|spálňa|spalna)\b/i;

export function isLikelySleepingRoom(name: unknown): boolean {
  if (typeof name !== 'string') return false;
  const trimmed = name.trim();
  if (!trimmed) return false;
  return SLEEPING_ROOMS.has(trimmed) || SLEEPING_ROOM_PATTERN.test(trimmed);
}

export function resolveImportedRoomSleeping(room: { name?: unknown; sleeping?: unknown } | null | undefined): boolean {
  if (room && typeof room.sleeping === 'boolean') return room.sleeping;
  return isLikelySleepingRoom(room?.name);
}

export function localEMFDateString(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function ensureEMFAssessments() {
  const emf = state.importedData.emfAssessment;
  return emf && Array.isArray(emf.assessments) ? emf.assessments : [];
}

const SAFE_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

export function safeEMFMediaType(type: unknown): string {
  return SAFE_IMAGE_TYPES.includes(type as string) ? type as string : 'image/png';
}

export function isCanonicalEMFUnit(type: string, unit: unknown): boolean {
  const def = SBM_2015_THRESHOLDS[type];
  if (!def) return false;
  return unit === undefined || unit === null || unit === def.unit;
}

export function getEMFMeasurementSeverity(
  type: string,
  measurement: { value?: unknown; unit?: unknown } | null | undefined,
  sleeping = true,
) {
  if (!measurement || measurement.value == null) return null;
  if (!isCanonicalEMFUnit(type, measurement.unit)) return null;
  return getEMFSeverity(type, measurement.value as number, sleeping);
}

function normalizeUnitToken(raw: string): string {
  return raw
    .trim()
    .replace(/[\u03bc\u039c\u{1d707}]/gu, 'µ')
    .replace(/\u00b2/g, '²')
    .replace(/\^2\b/g, '²')
    .replace(/([mMcC])2\b/g, '$1²')
    .replace(/\s+/g, ' ');
}

function roundConvertedEMFValue(value: number): number {
  if (value === 0) return 0;
  return Number(value.toPrecision(6));
}

export interface ConvertedEMFReading {
  value: number;
  unit: string;
  converted: boolean;
}

/**
 * Normalize unit spellings (e.g. Greek μ / ASCII u -> µ) and deterministically
 * convert physically compatible units to canonical SBM-2015 units.
 * Returns null for unknown measurement types or physically incompatible /
 * non-convertible units (e.g. body voltage mV for acElectric, mV for GS).
 */
export function convertEMFReadingToCanonical(
  type: string,
  value: number,
  rawUnit: unknown,
): ConvertedEMFReading | null {
  const def = SBM_2015_THRESHOLDS[type];
  if (!def || typeof rawUnit !== 'string' || !Number.isFinite(value) || value < 0) return null;
  const unit = normalizeUnitToken(rawUnit);
  if (!unit) return null;

  if (type === 'acElectric') {
    if (unit === 'V/m') return { value, unit: def.unit, converted: false };
    if (unit === 'mV/m') return { value: roundConvertedEMFValue(value / 1000), unit: def.unit, converted: true };
    if (unit === 'kV/m') return { value: roundConvertedEMFValue(value * 1000), unit: def.unit, converted: true };
    return null;
  }

  if (type === 'acMagnetic') {
    if (unit === 'nT') return { value, unit: def.unit, converted: false };
    if (unit === 'mG') return { value: roundConvertedEMFValue(value * 100), unit: def.unit, converted: true };
    if (unit === 'µT' || unit === 'uT') return { value: roundConvertedEMFValue(value * 1000), unit: def.unit, converted: true };
    if (unit === 'mT') return { value: roundConvertedEMFValue(value * 1_000_000), unit: def.unit, converted: true };
    if (unit === 'G') return { value: roundConvertedEMFValue(value * 100_000), unit: def.unit, converted: true };
    if (unit === 'µG' || unit === 'uG') return { value: roundConvertedEMFValue(value * 0.1), unit: def.unit, converted: true };
    return null;
  }

  if (type === 'rfMicrowave') {
    if (unit === 'µW/m²' || unit === 'uW/m²') return { value, unit: def.unit, converted: false };
    if (unit === 'mW/m²') return { value: roundConvertedEMFValue(value * 1000), unit: def.unit, converted: true };
    if (unit === 'W/m²') return { value: roundConvertedEMFValue(value * 1_000_000), unit: def.unit, converted: true };
    if (unit === 'µW/cm²' || unit === 'uW/cm²') return { value: roundConvertedEMFValue(value * 10_000), unit: def.unit, converted: true };
    if (unit === 'mW/cm²') return { value: roundConvertedEMFValue(value * 10_000_000), unit: def.unit, converted: true };
    if (unit === 'nW/m²') return { value: roundConvertedEMFValue(value / 1000), unit: def.unit, converted: true };
    if (unit === 'nW/cm²') return { value: roundConvertedEMFValue(value * 10), unit: def.unit, converted: true };
    // Free-space far-field impedance Z0 ≈ 377 Ω: P(W/m²) = E(V/m)² / 377 -> P(µW/m²) = (E² / 377) * 1e6.
    if (unit === 'V/m') return { value: roundConvertedEMFValue(((value * value) / 377) * 1_000_000), unit: def.unit, converted: true };
    if (unit === 'mV/m') return { value: roundConvertedEMFValue((value * value) / 377), unit: def.unit, converted: true };
    return null;
  }

  if (type === 'dirtyElectricity') {
    if (/^(GS|GSU|GS[- ]?units?|Stetzer(\s+units?)?)$/i.test(unit)) return { value, unit: def.unit, converted: false };
    return null;
  }

  if (type === 'dcMagnetic') {
    if (unit === 'µT' || unit === 'uT') return { value, unit: def.unit, converted: false };
    if (unit === 'nT') return { value: roundConvertedEMFValue(value / 1000), unit: def.unit, converted: true };
    if (unit === 'mT') return { value: roundConvertedEMFValue(value * 1000), unit: def.unit, converted: true };
    if (unit === 'mG') return { value: roundConvertedEMFValue(value * 0.1), unit: def.unit, converted: true };
    if (unit === 'G') return { value: roundConvertedEMFValue(value * 100), unit: def.unit, converted: true };
    return null;
  }

  return null;
}

export function normalizeCanonicalEMFUnitSpelling(type: string, rawUnit: unknown): string | null {
  const converted = convertEMFReadingToCanonical(type, 0, rawUnit);
  return converted && !converted.converted ? converted.unit : null;
}

/**
 * Strip reasoning blocks (<think>...</think>) and extract JSON from fenced or
 * raw parser model output before JSON.parse.
 */
export function extractEMFParserJSON(rawText: string): string | null {
  const withoutThinking = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/gi, '')
    .trim();
  const fenced = withoutThinking.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const candidate = fenced ? fenced[1]!.trim() : withoutThinking;
  const jsonMatch = candidate.match(/\{[\s\S]*\}/);
  return jsonMatch ? jsonMatch[0]! : null;
}

/**
 * Normalize parsed EMF PDF output before preview: coerce numeric strings and
 * deterministically convert compatible units into canonical SBM-2015 units.
 * Incompatible units remain untouched so preview/commit reject silent relabeling.
 */
export function normalizeParsedEMFImport<T>(parsed: T): T {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return parsed;
  const copy = structuredClone(parsed) as Record<string, unknown>;
  if (!Array.isArray(copy.rooms)) return copy as T;

  for (const rawRoom of copy.rooms) {
    if (!rawRoom || typeof rawRoom !== 'object' || Array.isArray(rawRoom)) continue;
    const room = rawRoom as Record<string, unknown>;
    if (!room.measurements || typeof room.measurements !== 'object' || Array.isArray(room.measurements)) continue;
    const measurements = room.measurements as Record<string, unknown>;
    for (const [type, rawReading] of Object.entries(measurements)) {
      if (!Object.hasOwn(SBM_2015_THRESHOLDS, type)) continue;
      if (!rawReading || typeof rawReading !== 'object' || Array.isArray(rawReading)) continue;
      const reading = rawReading as Record<string, unknown>;
      if (typeof reading.value === 'string' && reading.value.trim() !== '') {
        const numeric = Number(reading.value.trim());
        if (Number.isFinite(numeric)) reading.value = numeric;
      }
      if (typeof reading.value === 'number' && Number.isFinite(reading.value) && reading.value >= 0) {
        const normalized = convertEMFReadingToCanonical(type, reading.value, reading.unit);
        if (normalized) {
          if (normalized.converted) {
            reading.reportedValue = reading.value;
            reading.reportedUnit = reading.unit;
          }
          reading.value = normalized.value;
          reading.unit = normalized.unit;
        }
      } else if (reading.value == null && typeof reading.unit === 'string') {
        const spelling = normalizeCanonicalEMFUnitSpelling(type, reading.unit);
        if (spelling) reading.unit = spelling;
      }
    }
  }
  return copy as T;
}

export interface ReportSafeEMFMeasurement {
  value: number | null;
  unit: string;
  meter?: string | null;
}

export interface ReportSafeEMFRoom {
  name: string;
  location?: string;
  sleeping: boolean;
  measurements: Record<string, ReportSafeEMFMeasurement>;
  sources: string[];
  mitigations: string[];
  note?: string;
}

export interface ReportSafeEMFAssessment {
  date?: string;
  label?: string;
  consultant?: string;
  note?: string;
  rooms: ReportSafeEMFRoom[];
}

/**
 * Allowlisted, photo-free, private-metadata-free projection of emfAssessment
 * for printable reports and AI report summaries.
 */
export function sanitizeEMFForReport(emf: unknown): { assessments: ReportSafeEMFAssessment[] } | null {
  if (!emf || typeof emf !== 'object' || Array.isArray(emf)) return null;
  const rawList = Array.isArray((emf as { assessments?: unknown }).assessments)
    ? (emf as { assessments: unknown[] }).assessments
    : [];
  const assessments: ReportSafeEMFAssessment[] = [];
  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    const rooms: ReportSafeEMFRoom[] = [];
    if (Array.isArray(item.rooms)) {
      for (const rawRoom of item.rooms) {
        if (!rawRoom || typeof rawRoom !== 'object' || Array.isArray(rawRoom)) continue;
        const room = rawRoom as Record<string, unknown>;
        const measurements: Record<string, ReportSafeEMFMeasurement> = {};
        if (room.measurements && typeof room.measurements === 'object' && !Array.isArray(room.measurements)) {
          for (const [type, rawM] of Object.entries(room.measurements as Record<string, unknown>)) {
            if (!Object.hasOwn(SBM_2015_THRESHOLDS, type) || !rawM || typeof rawM !== 'object' || Array.isArray(rawM)) continue;
            const m = rawM as Record<string, unknown>;
            const value = typeof m.value === 'number' && Number.isFinite(m.value) && m.value >= 0 ? m.value : null;
            const unit = typeof m.unit === 'string' && m.unit.trim() ? m.unit : SBM_2015_THRESHOLDS[type]!.unit;
            const meter = typeof m.meter === 'string' && m.meter.trim() ? m.meter.trim() : null;
            if (value !== null || meter) measurements[type] = { value, unit, ...(meter ? { meter } : {}) };
          }
        }
        rooms.push({
          name: typeof room.name === 'string' && room.name.trim() ? room.name.trim() : 'Room',
          ...(typeof room.location === 'string' && room.location.trim() ? { location: room.location.trim() } : {}),
          sleeping: room.sleeping !== false,
          measurements,
          sources: Array.isArray(room.sources) ? room.sources.filter((s): s is string => typeof s === 'string' && !!s.trim()) : [],
          mitigations: Array.isArray(room.mitigations) ? room.mitigations.filter((s): s is string => typeof s === 'string' && !!s.trim()) : [],
          ...(typeof room.note === 'string' && room.note.trim() ? { note: room.note.trim() } : {}),
        });
      }
    }
    assessments.push({
      ...(typeof item.date === 'string' && item.date.trim() ? { date: item.date.trim() } : {}),
      ...(typeof item.label === 'string' && item.label.trim() ? { label: item.label.trim() } : {}),
      ...(typeof item.consultant === 'string' && item.consultant.trim() ? { consultant: item.consultant.trim() } : {}),
      ...(typeof item.note === 'string' && item.note.trim() ? { note: item.note.trim() } : {}),
      rooms,
    });
  }
  return { assessments };
}

export function formatReportEMFAssessment(item: unknown): string {
  const sanitized = sanitizeEMFForReport({ assessments: [item] });
  const assessment = sanitized?.assessments[0];
  if (!assessment) return '';
  const parts: string[] = [];
  if (assessment.consultant) parts.push(`Consultant: ${assessment.consultant}`);
  for (const room of assessment.rooms) {
    const roomParts: string[] = [];
    const header = `${room.name}${room.location ? ` (${room.location})` : ''} [${room.sleeping ? 'sleeping' : 'daytime'}]`;
    const readings: string[] = [];
    for (const [type, m] of Object.entries(room.measurements)) {
      const def = SBM_2015_THRESHOLDS[type];
      if (!def) continue;
      if (m.value != null) {
        const sev = getEMFMeasurementSeverity(type, m, room.sleeping);
        readings.push(`${def.name}: ${m.value} ${m.unit}${sev ? ` (${sev.label})` : ''}${m.meter ? ` [${m.meter}]` : ''}`);
      } else if (m.meter) {
        readings.push(`${def.name}: value not recorded [${m.meter}]`);
      }
    }
    if (readings.length) roomParts.push(readings.join(', '));
    if (room.sources.length) roomParts.push(`Sources: ${room.sources.join(', ')}`);
    if (room.mitigations.length) roomParts.push(`Mitigations: ${room.mitigations.join(', ')}`);
    if (room.note) roomParts.push(`Note: ${room.note}`);
    parts.push(roomParts.length ? `${header}: ${roomParts.join('; ')}` : header);
  }
  if (assessment.note) parts.push(`Note: ${assessment.note}`);
  return parts.join('; ');
}

export function mergeImportedEMFAssessment(
  targetData: { emfAssessment?: { assessments?: unknown[]; comparisonInterpretation?: unknown } | null },
  incoming: { assessments?: unknown; [key: string]: unknown } | null | undefined,
): void {
  if (!incoming || !Array.isArray(incoming.assessments)) return;
  const validIncoming = incoming.assessments.filter(
    (a): a is Record<string, unknown> => !!a && typeof a === 'object' && !Array.isArray(a),
  );
  if (!targetData.emfAssessment || typeof targetData.emfAssessment !== 'object') {
    targetData.emfAssessment = { ...incoming, assessments: validIncoming };
    return;
  }
  if (!Array.isArray(targetData.emfAssessment.assessments)) targetData.emfAssessment.assessments = [];
  const existing = targetData.emfAssessment.assessments;
  let added = 0;
  for (const a of validIncoming) {
    const duplicate = a.id != null && existing.some(x => !!x && typeof x === 'object' && (x as Record<string, unknown>).id === a.id);
    if (!duplicate) {
      existing.push(a);
      added++;
    }
  }
  if (added > 0 && 'comparisonInterpretation' in targetData.emfAssessment) {
    delete targetData.emfAssessment.comparisonInterpretation;
  }
}
