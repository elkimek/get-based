import type { LabEntryDraft } from './lab-entry.js';
import type { ClinicalImportContext } from './schema.js';

/** Saved extensions remain opaque; repair logic narrows only the fields it consumes. */
export type ProfileMarkerMetadata = Record<string, unknown>;
export interface ProfileImportMarker extends ClinicalImportContext {
  rawName?: string | null; suggestedName?: string | null | undefined;
  mappedKey?: string | null; suggestedKey?: string | null;
  suggestedCategoryLabel?: string | null; suggestedGroup?: string | null;
  matched?: boolean;
}
export interface ProfileImportSnapshot {
  markers?: ProfileImportMarker[] | null;
  excludedIndices?: readonly unknown[];
  [key: string]: unknown;
}
export interface ProfileMarkerData {
  entries?: LabEntryDraft[];
  importSnapshots?: ProfileImportSnapshot[];
  customMarkers?: Record<string, ProfileMarkerMetadata>;
  manualValues?: ProfileMarkerMetadata;
  markerValueNotes?: ProfileMarkerMetadata;
  markerLabels?: ProfileMarkerMetadata;
  markerNotes?: ProfileMarkerMetadata;
  refOverrides?: Record<string, ProfileMarkerMetadata>;
}

// profile-marker-alias-migrations.js — canonical and named built-in alias repairs

import {
  BUILTIN_MARKER_DOT_KEY_ALIASES,
  MARKER_SCHEMA,
  SECONDARY_UNIT_CONVERSIONS,
  UNIT_CONVERSIONS,
  normalizeClinicalUnit,
  normalizeToSI,
} from './schema.js';
import { SPECIALTY_MARKER_DEFS } from './specialty-marker-catalog.js';
import { normalizeTimestamp, renameLabEntryMarker } from './lab-entry.js';

export function finiteNumericValue(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    if (!value.trim()) return null;
    const num = Number(value);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

function isPercentClinicalAlias(normalizedUnit: string): boolean {
  return normalizedUnit === '%'
    || normalizedUnit === 'pct'
    || normalizedUnit === 'percent'
    || normalizedUnit === 'percentage';
}

export function isConvertibleUnitForStandardMarker(target: string, unit: unknown, rawName?: unknown): boolean {
  const [catKey, markerKey] = target.split('.');
  if (!catKey || !markerKey) return false;
  const standard = MARKER_SCHEMA[catKey]?.markers?.[markerKey];
  if (!standard) return false;
  const normUnit = normalizeClinicalUnit(unit);
  const normStandard = normalizeClinicalUnit(standard.unit);
  if (!normUnit) return !normStandard;
  if (normUnit === normStandard) return true;
  if (!normStandard && ['ratio', 'fraction', '1', 'l/l'].includes(normUnit)) return true;
  if (target === 'hematology.hematocrit' && ['fraction', '1', 'l/l'].includes(normUnit)) return true;
  if (target === 'biochemistry.urea' && normUnit === 'mg/dl') {
    const name = String(rawName || '');
    return /\bbun\b|urea[ -]+nitrogen|močovinový dusík|urea|urée|močovina|harnstoff/i.test(name);
  }
  if (target === 'calculatedRatios.bunCreatRatio' && (normUnit === 'mmol/mmol' || normUnit === 'mol/mol')) return true;
  const primary = Object.hasOwn(UNIT_CONVERSIONS, target) ? UNIT_CONVERSIONS[target] : undefined;
  if (primary?.type === 'multiply' && primary.usUnit) {
    const normUs = normalizeClinicalUnit(primary.usUnit);
    if (normUnit === normUs || (isPercentClinicalAlias(normUnit) && isPercentClinicalAlias(normUs))) return true;
  }
  if (primary?.type === 'hba1c' && normUnit === '%') return true;
  const secondaries = Object.hasOwn(SECONDARY_UNIT_CONVERSIONS, target) ? SECONDARY_UNIT_CONVERSIONS[target] : undefined;
  if (secondaries) {
    for (const sec of secondaries) {
      if (sec.unit && normUnit === normalizeClinicalUnit(sec.unit)) return true;
    }
  }
  return false;
}

export function convertRefOverrideRangesToSI(
  override: ProfileMarkerMetadata,
  target: string,
  unit: string,
  context: ClinicalImportContext,
): ProfileMarkerMetadata {
  const converted: ProfileMarkerMetadata = { ...override };
  for (const field of ['refMin', 'refMax', 'optimalMin', 'optimalMax', 'labRefMin', 'labRefMax']) {
    const raw = finiteNumericValue(converted[field]);
    if (raw === null) continue;
    const si = normalizeToSI(target, raw, unit, context);
    if (si !== null && Number.isFinite(si)) converted[field] = si;
  }
  return converted;
}

export function remapImportSnapshotMarkerKey(data: ProfileMarkerData, oldKey: string, nextKey: string) {
  for (const snapshot of data.importSnapshots || []) {
    for (const marker of snapshot?.markers || []) {
      if (marker?.mappedKey !== oldKey && marker?.suggestedKey !== oldKey) continue;
      marker.mappedKey = nextKey;
      marker.suggestedKey = null;
      marker.matched = true;
    }
  }
}

export function normalizeProfileMarkerLabel(value: unknown) {
  return String(value || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u00b5\u03bc]/g, 'u')
    .replace(/\s*[\(\[]\s*[^)\]]*(?:u?kat|mmol|umol|nmol|pmol|mol|mg|ug|ng|pg|g\s*\/\s*l|m\s*u|iu\s*\/\s*l|u\s*\/\s*l|10\s*\^?\s*\d+|arb\.?\s*j\.?|fl|%)[^)\]]*[\)\]]\s*/gi, ' ')
    .replace(/\s+(?:u?kat|mmol|umol|nmol|pmol|mol|mg|ug|ng|pg|g|m\s*u|iu|u|10\s*\^?\s*\d+|arb\.?\s*j\.?|fl|%)\s*(?:\/\s*[a-z0-9^]+)?\s*$/i, ' ')
    .replace(/[^a-zA-Z0-9#]+/g, '')
    .toLowerCase();
}

export function remapDateScopedMarkerMetadata(
  data: ProfileMarkerData,
  oldKey: string,
  nextKey: string,
  convertUnit: string | null = null,
  convContext: ClinicalImportContext = {},
) {
  const prefix = oldKey + ':';
  for (const obj of [data.markerValueNotes, data.markerLabels]) {
    if (!obj) continue;
    for (const key of Object.keys(obj)) {
      if (!key.startsWith(prefix)) continue;
      const remapped = nextKey + key.slice(oldKey.length);
      if (obj[remapped] === undefined) obj[remapped] = obj[key];
      delete obj[key];
    }
  }
  if (data.manualValues) {
    for (const key of Object.keys(data.manualValues)) {
      if (!key.startsWith(prefix)) continue;
      const remapped = nextKey + key.slice(oldKey.length);
      if (data.manualValues[remapped] === undefined) {
        const val = data.manualValues[key];
        const num = convertUnit ? finiteNumericValue(val) : null;
        if (convertUnit && num !== null) {
          const si = normalizeToSI(nextKey, num, convertUnit, convContext);
          data.manualValues[remapped] = si !== null && Number.isFinite(si) ? si : val;
        } else {
          data.manualValues[remapped] = val;
        }
      }
      delete data.manualValues[key];
    }
  }
  if (data.refOverrides) {
    for (const key of Object.keys(data.refOverrides)) {
      if (!key.startsWith(prefix)) continue;
      const remapped = nextKey + key.slice(oldKey.length);
      if (data.refOverrides[remapped] === undefined && data.refOverrides[key]) {
        data.refOverrides[remapped] = convertUnit
          ? convertRefOverrideRangesToSI(data.refOverrides[key]!, nextKey, convertUnit, convContext)
          : data.refOverrides[key]!;
      }
      delete data.refOverrides[key];
    }
  }
}

/** Move unscoped metadata without replacing an existing canonical value. */
export function remapGlobalProfileMarkerMetadata(
  data: ProfileMarkerData,
  oldKey: string,
  nextKey: string,
  convertUnit: string | null = null,
  convContext: ClinicalImportContext = {},
) {
  if (data.refOverrides?.[oldKey]) {
    if (!data.refOverrides[nextKey]) {
      data.refOverrides[nextKey] = convertUnit
        ? convertRefOverrideRangesToSI(data.refOverrides[oldKey]!, nextKey, convertUnit, convContext)
        : data.refOverrides[oldKey]!;
    }
    delete data.refOverrides[oldKey];
  }
  if (data.markerNotes?.[oldKey] && !data.markerNotes[nextKey]) data.markerNotes[nextKey] = data.markerNotes[oldKey];
  if (data.markerNotes) delete data.markerNotes[oldKey];
  if (data.markerLabels?.[oldKey] && !data.markerLabels[nextKey]) data.markerLabels[nextKey] = data.markerLabels[oldKey];
  if (data.markerLabels) delete data.markerLabels[oldKey];
}

export function convertManualOriginalToSI(
  orig: unknown,
  target: string,
  convertUnit: string,
  convContext: ClinicalImportContext,
): unknown {
  if (orig && typeof orig === 'object' && !Array.isArray(orig) && Object.hasOwn(orig, 'value')) {
    const record = orig as { value?: unknown; [k: string]: unknown };
    const origNum = finiteNumericValue(record.value);
    if (origNum === null) return orig;
    const origSi = normalizeToSI(target, origNum, convertUnit, convContext);
    return origSi !== null && Number.isFinite(origSi) ? { ...record, value: origSi } : orig;
  }
  const origNum = finiteNumericValue(orig);
  if (origNum === null) return orig;
  const origSi = normalizeToSI(target, origNum, convertUnit, convContext);
  return origSi !== null && Number.isFinite(origSi) ? origSi : orig;
}

export function repairCanonicalMarkerAliases(data: ProfileMarkerData) {
  for (const [oldKey, nextKey] of Object.entries(BUILTIN_MARKER_DOT_KEY_ALIASES)) {
    for (const entry of data.entries || []) {
      const oldTombstone = entry.deletedMarkers?.[oldKey];
      renameLabEntryMarker(entry, oldKey, nextKey, { stamp: false });
      if (oldTombstone !== undefined) {
        if (!Object.hasOwn(entry.markers || {}, nextKey)) {
          const oldTs = normalizeTimestamp(oldTombstone) ?? 0;
          const currentTs = normalizeTimestamp(entry.deletedMarkers?.[nextKey]) ?? 0;
          if (!entry.deletedMarkers || typeof entry.deletedMarkers !== 'object') entry.deletedMarkers = {};
          entry.deletedMarkers[nextKey] = Math.max(currentTs, oldTs);
        }
        if (entry.deletedMarkers) {
          delete entry.deletedMarkers[oldKey];
          if (Object.keys(entry.deletedMarkers).length === 0) delete entry.deletedMarkers;
        }
      }
    }
    remapImportSnapshotMarkerKey(data, oldKey, nextKey);
    remapDateScopedMarkerMetadata(data, oldKey, nextKey);
    remapGlobalProfileMarkerMetadata(data, oldKey, nextKey);
    if (data.customMarkers) delete data.customMarkers[oldKey];
  }
}

export function repairNamedStandardMarkerAliases(data: ProfileMarkerData) {
  if (!data.entries?.length) return;
  const labelAliases = new Map([
    ['lpa', 'lipids.lpA'],
    ['lipoproteina', 'lipids.lpA'],
    ['lipoproteinapolipoproteina', 'lipids.lpA'],
    ['totalcholesterol', 'lipids.cholesterol'],
    ['cholesteroltotal', 'lipids.cholesterol'],
    ['hdlcholesterol', 'lipids.hdl'],
    ['cholhdlratio', 'calculatedRatios.cholHdlRatio'],
    ['totalcholesterolhdlratio', 'calculatedRatios.cholHdlRatio'],
  ]);
  const candidates = new Set(Object.keys(data.customMarkers || {}));
  for (const entry of data.entries) for (const key of Object.keys(entry.markers || {})) candidates.add(key);
  for (const fullKey of candidates) {
    const [catKey, markerKey] = fullKey.split('.');
    if (!markerKey || SPECIALTY_MARKER_DEFS[fullKey]) continue;
    if (MARKER_SCHEMA[catKey!]?.markers?.[markerKey!]) continue;
    const def = data.customMarkers?.[fullKey] || {};
    let target = labelAliases.get(normalizeProfileMarkerLabel(def?.name))
      || labelAliases.get(normalizeProfileMarkerLabel(markerKey));
    if (!target || target === fullKey) continue;
    const rawUnit = typeof def?.unit === 'string' ? def.unit : '';
    const normUnit = normalizeClinicalUnit(rawUnit);
    if (target === 'lipids.lpA' && ['mg/dl', 'mg/l', 'g/l'].includes(normUnit)) {
      target = 'lipids.lpAMass';
    }
    const [targetCatKey, targetMarkerKey] = target.split('.');
    const standard = MARKER_SCHEMA[targetCatKey!]?.markers?.[targetMarkerKey!];
    if (!standard) continue;
    const normStandard = normalizeClinicalUnit(standard.unit);
    const exactUnitMatch = normUnit === normStandard;
    const needsConversion = !exactUnitMatch && Boolean(normUnit) && isConvertibleUnitForStandardMarker(target, rawUnit, def?.name);
    if (!exactUnitMatch && !needsConversion) continue;
    const convertUnit = needsConversion ? rawUnit : null;
    const convContext: ClinicalImportContext = {
      unitConversionVersion: 2,
      ...(typeof def?.name === 'string' && def.name ? { rawName: def.name } : {}),
      ...(def?.refMax !== undefined ? { refMax: def.refMax } : {}),
    };
    for (const entry of data.entries) {
      if (convertUnit && entry.markers && Object.hasOwn(entry.markers, fullKey) && !Object.hasOwn(entry.markers, target)) {
        const num = finiteNumericValue(entry.markers[fullKey]);
        if (num !== null) {
          const si = normalizeToSI(target, num, convertUnit, convContext);
          if (si !== null && Number.isFinite(si)) entry.markers[fullKey] = si;
        }
        if (entry.manualOriginals && Object.hasOwn(entry.manualOriginals, fullKey) && !Object.hasOwn(entry.manualOriginals, target)) {
          entry.manualOriginals[fullKey] = convertManualOriginalToSI(entry.manualOriginals[fullKey], target, convertUnit, convContext);
        }
      }
      renameLabEntryMarker(entry, fullKey, target, { stamp: false });
    }
    remapImportSnapshotMarkerKey(data, fullKey, target);
    remapDateScopedMarkerMetadata(data, fullKey, target, convertUnit, convContext);
    remapGlobalProfileMarkerMetadata(data, fullKey, target, convertUnit, convContext);
    if (data.customMarkers) delete data.customMarkers[fullKey];
  }
}

/**
 * Preserve canonical-unit custom ranges before snapshot repair or adoption can
 * remove their definitions. Merge missing bounds independently: an optimal-only
 * override must not suppress the reference range, and explicit null bounds win.
 *
 */
export function preserveExactStandardCustomRanges(data: ProfileMarkerData) {
  for (const [key, definition] of Object.entries(data.customMarkers || {})) {
    const [catKey, markerKey] = key.split('.');
    const standard = MARKER_SCHEMA[catKey!]?.markers?.[markerKey!];
    if (!standard || normalizeClinicalUnit(definition?.unit) !== normalizeClinicalUnit(standard.unit)) continue;
    const range: Record<string, number | null> = {};
    for (const field of ['refMin', 'refMax']) {
      if (!Object.prototype.hasOwnProperty.call(definition, field)) continue;
      const raw = definition[field];
      if (raw === null) range[field] = null;
      else if ((typeof raw === 'number' || (typeof raw === 'string' && raw.trim())) && Number.isFinite(Number(raw))) range[field] = Number(raw);
    }
    if (!Object.entries(range).some(([field, value]) => value !== (standard as unknown as ProfileMarkerMetadata)[field])) continue;
    const override = data.refOverrides?.[key] || {};
    const missing = Object.fromEntries(Object.entries(range).filter(([field]) => !Object.prototype.hasOwnProperty.call(override, field)));
    if (Object.keys(missing).length === 0) continue;
    data.refOverrides = { ...(data.refOverrides || {}), [key]: { ...override, ...missing } };
  }
}
