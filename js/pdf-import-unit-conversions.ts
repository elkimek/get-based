// pdf-import-unit-conversions.js — import review units and value conversion

import {
  MARKER_SCHEMA,
  normalizeClinicalUnit as normalizeUnitStr,
  normalizeToSI,
  UNIT_CONVERSIONS,
} from './schema.js';
import { SECONDARY_UNIT_CONVERSIONS } from './secondary-unit-conversions.js';

function isPercentImportUnit(unit: unknown) {
  const norm = normalizeUnitStr(String(unit || ''));
  return norm === '%' || norm === 'pct' || norm === 'percent' || norm === 'percentage';
}

export const GENERIC_IMPORT_UNITS = [
  '', '%', 'ratio', 'arb.j.',
  'U/l', 'IU/l', '\u00b5kat/l',
  '/\u00b5l', '10^9/l', '10^12/l',
  'g/l', 'mg/l', '\u00b5g/l', 'ng/ml', 'ng/l',
  'mol/l', 'mmol/l', '\u00b5mol/l', 'nmol/l', 'pmol/l',
  'g/mol', 'fL', 'pg', 'mm/h',
];

function normalizeGenericImportUnit(unit: unknown) {
  return normalizeUnitStr(String(unit || ''))
    .replace(/^mcg\//, 'ug/')
    .replace(/^cells\//, '/')
    .replace(/^x(10\^\d+\/l)$/i, '$1');
}

const GENERIC_UNIT_FACTORS = new Map([
  ['g/l', { group: 'mass-concentration', factor: 1 }],
  ['mg/l', { group: 'mass-concentration', factor: 1e-3 }],
  ['ug/l', { group: 'mass-concentration', factor: 1e-6 }],
  ['ng/ml', { group: 'mass-concentration', factor: 1e-6 }],
  ['ng/l', { group: 'mass-concentration', factor: 1e-9 }],
  ['mol/l', { group: 'amount-concentration', factor: 1 }],
  ['mmol/l', { group: 'amount-concentration', factor: 1e-3 }],
  ['umol/l', { group: 'amount-concentration', factor: 1e-6 }],
  ['nmol/l', { group: 'amount-concentration', factor: 1e-9 }],
  ['pmol/l', { group: 'amount-concentration', factor: 1e-12 }],
  ['/ul', { group: 'cell-count', factor: 1e6 }],
  ['10^6/l', { group: 'cell-count', factor: 1e6 }],
  ['10^9/l', { group: 'cell-count', factor: 1e9 }],
  ['10^12/l', { group: 'cell-count', factor: 1e12 }],
  ['u/l', { group: 'activity', factor: 1 }],
  ['iu/l', { group: 'activity', factor: 1 }],
  ['ukat/l', { group: 'activity', factor: 60 }],
]);

export interface ImportUnitConversionContext {
  rawName?: string | null | undefined;
}

export interface ParseClinicalNumberOptions {
  decimalSeparator?: 'dot' | 'comma' | null | undefined;
}

/**
 * Infers whether a lab report uses dot or comma as its decimal separator from
 * unambiguous decimal tokens (1-2 decimal places or leading 0.) across parsed
 * marker strings and raw report text (ignoring DD.MM.YYYY dates).
 */
export function inferClinicalDecimalSeparator(
  sourceText = '',
  markers: ReadonlyArray<{ value?: unknown; refMin?: unknown; refMax?: unknown }> = [],
): 'dot' | 'comma' | null {
  let dotCount = 0;
  let commaCount = 0;
  const scanString = (raw: string) => {
    const cleaned = raw
      .replace(/\b\d{1,2}\.\d{1,2}\.\d{2,4}\b/g, ' ')
      .replace(/\b\d{4}\.\d{1,2}\.\d{1,2}\b/g, ' ');
    for (const _ of cleaned.matchAll(/(?<![.\d])(?:0\.\d+|\d+\.\d{1,2})(?![.\d])/g)) dotCount++;
    for (const _ of cleaned.matchAll(/(?<![,\d])(?:0,\d+|\d+,\d{1,2})(?![,\d])/g)) commaCount++;
    for (const _ of cleaned.matchAll(/(?<![.\d])\d{1,3}(?:,\d{3})+\.\d+(?![.\d])/g)) dotCount += 2;
    for (const _ of cleaned.matchAll(/(?<![,\d])\d{1,3}(?:\.\d{3})+,\d+(?![,\d])/g)) commaCount += 2;
  };
  for (const m of markers) {
    for (const v of [m.value, m.refMin, m.refMax]) {
      if (typeof v === 'string') scanString(v);
    }
  }
  if (dotCount === 0 && commaCount === 0 && sourceText) {
    scanString(sourceText);
  }
  if (dotCount > 0 && commaCount === 0) return 'dot';
  if (commaCount > 0 && dotCount === 0) return 'comma';
  return null;
}

/**
 * Parses a clinical numeric string or number: handles EU decimal commas ("4,5", "1,234"),
 * unambiguous US/EU thousands separators ("1,250,000", "1,250.5", "1.250,5", "1 250,5"),
 * report-aware US thousands ("1,250" when decimalSeparator === 'dot'), and
 * censored inequality prefixes ("< 0.5", ">= 60", "≤0,04"). Rejects NaN/Infinity.
 */
export function parseClinicalNumber(raw: unknown, options: ParseClinicalNumberOptions = {}): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== 'string') return null;
  let s = raw.trim().replace(/^(?:<=|>=|<|>|≤|≥)\s*/, '').trim();
  if (!s) return null;
  // Strip space/NBSP thousands separators (e.g. "1 250" or "1 250,5").
  if (/^[+-]?[1-9]\d{0,2}(?:[\s\u00a0\u202f]\d{3})+(?:[.,]\d+)?$/.test(s)) {
    s = s.replace(/[\s\u00a0\u202f]+/g, '');
  }
  const hasComma = s.includes(',');
  const hasDot = s.includes('.');
  if (hasComma && hasDot) {
    if (s.lastIndexOf(',') > s.lastIndexOf('.')) {
      // European format: 1.250,5 -> 1250.5
      s = s.replace(/\./g, '').replace(',', '.');
    } else {
      // US format: 1,250.5 -> 1250.5
      s = s.replace(/,/g, '');
    }
  } else if (hasComma) {
    // Unambiguous multi-group US thousands ("1,250,000") always strip commas.
    // Single-comma 3-digit strings ("1,234") are ambiguous between EU 3-decimal
    // values (1.234) and US thousands (1234): only treat as thousands when the
    // report demonstrably uses dot decimals; otherwise preserve decimal comma.
    if (/^[+-]?[1-9]\d{0,2}(?:,\d{3}){2,}$/.test(s)) {
      s = s.replace(/,/g, '');
    } else if (options.decimalSeparator === 'dot' && /^[+-]?[1-9]\d{0,2},\d{3}$/.test(s)) {
      s = s.replace(',', '');
    } else {
      s = s.replace(',', '.');
    }
  } else if (hasDot && /^[+-]?[1-9]\d{0,2}(?:\.\d{3}){2,}$/.test(s)) {
    // Multi-dot European thousands ("1.250.000")
    s = s.replace(/\./g, '');
  }
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)) return null;
  const num = Number(s);
  return Number.isFinite(num) ? num : null;
}

function getSchemaMarker(key: string) {
  const [catKey, markerKey] = String(key || '').split('.');
  if (!catKey || !markerKey || !Object.hasOwn(MARKER_SCHEMA, catKey)) return null;
  const markers = MARKER_SCHEMA[catKey]?.markers;
  if (!markers || !Object.hasOwn(markers, markerKey)) return null;
  return markers[markerKey] || null;
}

function getSchemaUnitForMarker(key: string) {
  return getSchemaMarker(key)?.unit || '';
}

function isWholeUreaRawName(rawName: unknown) {
  const name = String(rawName || '');
  const nitrogen = /\bbun\b|urea[ -]+nitrogen|močovinový dusík/i.test(name);
  const wholeUrea = /urea|urée|močovina|harnstoff/i.test(name);
  return !nitrogen && wholeUrea;
}

export function isRecognizedUnitForMarker(key: string, unit: unknown) {
  if (!key) return false;
  if (!unit) return !getSchemaUnitForMarker(key);
  const aiUnit = normalizeUnitStr(unit);
  const siUnit = getSchemaUnitForMarker(key);
  if (siUnit && aiUnit === normalizeUnitStr(siUnit)) return true;
  if (!siUnit && ['ratio', 'fraction', '1', 'l/l'].includes(aiUnit)) return true;
  if (key === 'hematology.hematocrit' && ['fraction', '1', 'l/l'].includes(aiUnit)) return true;
  if (key === 'biochemistry.urea' && aiUnit === 'mg/dl') return true;
  const primaryConv = Object.hasOwn(UNIT_CONVERSIONS, key) ? UNIT_CONVERSIONS[key] : undefined;
  if (primaryConv?.type === 'multiply' && primaryConv.usUnit) {
    if (aiUnit === normalizeUnitStr(primaryConv.usUnit)) return true;
    if (isPercentImportUnit(aiUnit) && isPercentImportUnit(primaryConv.usUnit)) return true;
  }
  if (primaryConv?.type === 'hba1c' && aiUnit === '%') return true;
  const secondaryList = Object.hasOwn(SECONDARY_UNIT_CONVERSIONS, key) ? SECONDARY_UNIT_CONVERSIONS[key] : undefined;
  if (secondaryList) {
    for (const sec of secondaryList) {
      if (sec.unit && aiUnit === normalizeUnitStr(sec.unit)) return true;
    }
  }
  return false;
}

export function getValidUnitsForMarker(key: string | null | undefined) {
  if (!key) return [];
  const schema = getSchemaMarker(key);
  const units: string[] = [];
  if (schema?.unit) units.push(schema.unit);
  const conv = Object.hasOwn(UNIT_CONVERSIONS, key) ? UNIT_CONVERSIONS[key] : undefined;
  if (conv?.usUnit) units.push(conv.usUnit);
  else if (conv?.type === 'hba1c') units.push('%');
  const secondaries = Object.hasOwn(SECONDARY_UNIT_CONVERSIONS, key) ? SECONDARY_UNIT_CONVERSIONS[key] : undefined;
  if (secondaries) {
    secondaries.forEach(sec => {
      if (sec.unit) units.push(sec.unit);
    });
  }
  return [...new Set(units)];
}

export function convertSIToImportUnit(
  key: string,
  value: number | null | undefined,
  unit: unknown,
  context: ImportUnitConversionContext | null = null,
) {
  if (value == null || !Number.isFinite(value)) return null;
  if (!key || !unit) return value;
  const aiUnit = normalizeUnitStr(unit);
  const siUnit = getSchemaUnitForMarker(key);
  if (siUnit && aiUnit === normalizeUnitStr(siUnit)) return value;

  if (key === 'biochemistry.urea' && aiUnit === 'mg/dl') {
    const factor = isWholeUreaRawName(context?.rawName) ? 6.006 : 2.801;
    return parseFloat((value * factor).toPrecision(6));
  }

  const primaryConv = Object.hasOwn(UNIT_CONVERSIONS, key) ? UNIT_CONVERSIONS[key] : undefined;
  if (primaryConv?.type === 'multiply' && primaryConv.usUnit && aiUnit === normalizeUnitStr(primaryConv.usUnit)) {
    return parseFloat((value * primaryConv.factor).toPrecision(6));
  }
  if (primaryConv?.type === 'hba1c' && aiUnit === '%') {
    return parseFloat(((value / 10.929) + 2.15).toFixed(1));
  }

  const secondaryList = Object.hasOwn(SECONDARY_UNIT_CONVERSIONS, key) ? SECONDARY_UNIT_CONVERSIONS[key] : undefined;
  if (secondaryList) {
    for (const sec of secondaryList) {
      if (sec.type === 'multiply' && aiUnit === normalizeUnitStr(sec.unit)) {
        return parseFloat((value * sec.factor).toPrecision(6));
      }
      if (sec.type === 'hba1c' && aiUnit === normalizeUnitStr(sec.unit)) {
        return parseFloat(((value / 10.929) + 2.15).toFixed(1));
      }
    }
  }
  return null;
}

export function convertImportValueUnit(
  key: string,
  value: number | null | undefined,
  fromUnit: unknown,
  toUnit: unknown,
  context: ImportUnitConversionContext | null = null,
) {
  if (value == null || !Number.isFinite(value)) return null;
  if (!key) return null;
  if (normalizeUnitStr(fromUnit || '') === normalizeUnitStr(toUnit || '')) return value;
  if (!isRecognizedUnitForMarker(key, fromUnit)) return null;
  const siContext = fromUnit
    ? { unitConversionVersion: 2, ...(context?.rawName ? { rawName: context.rawName } : {}) }
    : null;
  const siValue = normalizeToSI(key, value, fromUnit, siContext);
  return convertSIToImportUnit(key, siValue, toUnit, context);
}

export function convertGenericImportValueUnit(value: number | null | undefined, fromUnit: unknown, toUnit: unknown) {
  if (value == null || !Number.isFinite(value)) return null;
  const from = normalizeGenericImportUnit(fromUnit);
  const to = normalizeGenericImportUnit(toUnit);
  if (from === to) return value;
  if (!from || !to) return null;
  const fromMeta = GENERIC_UNIT_FACTORS.get(from);
  const toMeta = GENERIC_UNIT_FACTORS.get(to);
  if (!fromMeta || !toMeta || fromMeta.group !== toMeta.group) return null;
  return parseFloat(((value * fromMeta.factor) / toMeta.factor).toPrecision(6));
}
