// unit-profiles.js — complete marker display-unit profiles over canonical storage

import {
  MARKER_SCHEMA,
  SECONDARY_UNIT_CONVERSIONS,
  UNIT_CONVERSIONS,
  convertSIToInputUnit,
  convertUserInputToSI,
} from './schema.js';

import type { PrimaryUnitConversion } from './schema.js';
import type { SecondaryUnitConversion } from './secondary-unit-conversions.js';

type ProjectionValue = number | null | undefined;
type ProfileConversion = (PrimaryUnitConversion & { unit: string; source: string }) | SecondaryUnitConversion;
export interface CanonicalScoringSnapshot extends Record<string, unknown> { dateIndices?: Record<string, number> }
export interface MarkerScoringSource extends Record<string, unknown> { canonicalScoring?: CanonicalScoringSnapshot }

export const UNIT_PROFILE_IDS = Object.freeze(['EU', 'ANZ', 'US']);

export const UNIT_PROFILE_LABELS = Object.freeze({
  EU: 'International (SI)',
  ANZ: 'Australia / New Zealand',
  US: 'US (conventional)',
});

const RCPA_CHEMICAL_PATHOLOGY_SOURCE = 'RCPA SPIA Chemical Pathology RS v4.0 / Preferred Units v1.3';
const RCPA_ENDOCRINE_SOURCE = 'RCPA Harmonisation of Endocrine Dynamic Testing (adult) v1.9';

// Mayo Clinic Laboratories, C-Peptide (CPR): ng/mL × 331 = pmol/L.
// https://www.mayocliniclabs.com/api/sitecore/TestCatalog/DownloadTestCatalog?testId=8804
export const EU_UNIT_OVERRIDES: Readonly<Record<string, ProfileConversion>> = Object.freeze({
  'diabetes.cPeptide': { factor: 331, unit: 'pmol/L', type: 'multiply', source: 'Mayo Clinic Laboratories CPR SI conversion' },
});

/**
 * ANZ overrides are differences from the canonical schema unit. Markers not
 * listed here still resolve explicitly through the identity fallback, which is
 * schema-audited for every built-in marker.
 *
 * Factor convention: display value = canonical value * factor.
 */
export const ANZ_UNIT_OVERRIDES: Readonly<Record<string, ProfileConversion>> = Object.freeze({
  // Enzyme activity is conventionally reported in U/L rather than µkat/L.
  'biochemistry.ast': { factor: 60, unit: 'U/L', type: 'multiply', source: RCPA_CHEMICAL_PATHOLOGY_SOURCE },
  'biochemistry.alt': { factor: 60, unit: 'U/L', type: 'multiply', source: RCPA_CHEMICAL_PATHOLOGY_SOURCE },
  'biochemistry.alp': { factor: 60, unit: 'U/L', type: 'multiply', source: RCPA_CHEMICAL_PATHOLOGY_SOURCE },
  'biochemistry.ggt': { factor: 60, unit: 'U/L', type: 'multiply', source: RCPA_CHEMICAL_PATHOLOGY_SOURCE },
  'biochemistry.ldh': { factor: 60, unit: 'U/L', type: 'multiply', source: RCPA_CHEMICAL_PATHOLOGY_SOURCE },
  'biochemistry.creatineKinase': { factor: 60, unit: 'U/L', type: 'multiply', source: RCPA_CHEMICAL_PATHOLOGY_SOURCE },
  'biochemistry.amylase': { factor: 60, unit: 'U/L', type: 'multiply', source: RCPA_CHEMICAL_PATHOLOGY_SOURCE },
  'biochemistry.lipase': { factor: 60, unit: 'U/L', type: 'multiply', source: RCPA_CHEMICAL_PATHOLOGY_SOURCE },

  // Kidney filtration and urate conventions.
  'biochemistry.egfr': { factor: 60, unit: 'mL/min/1.73m²', type: 'multiply', source: RCPA_CHEMICAL_PATHOLOGY_SOURCE },
  'biochemistry.egfrCombined': { factor: 60, unit: 'mL/min/1.73m²', type: 'multiply', source: RCPA_CHEMICAL_PATHOLOGY_SOURCE },
  'biochemistry.gfrCystatin': { factor: 60, unit: 'mL/min', type: 'multiply', source: RCPA_CHEMICAL_PATHOLOGY_SOURCE },
  'biochemistry.uricAcid': { factor: 0.001, unit: 'mmol/L', type: 'multiply', source: RCPA_CHEMICAL_PATHOLOGY_SOURCE },

  // RCPA preferred reporting units that differ from canonical storage.
  'biochemistry.osmolality': { factor: 1, unit: 'mmol/kg', type: 'multiply', source: RCPA_CHEMICAL_PATHOLOGY_SOURCE },
  'hormones.prolactin': {
    factor: 21.2,
    unit: 'mIU/L',
    type: 'multiply',
    source: `${RCPA_CHEMICAL_PATHOLOGY_SOURCE}; WHO 3rd IS 84/500-calibrated assays`,
  },
  'hormones.igf1': { factor: 0.1307, unit: 'nmol/L', type: 'multiply', source: RCPA_ENDOCRINE_SOURCE },
  'diabetes.cPeptide': { factor: 0.331, unit: 'nmol/L', type: 'multiply', source: RCPA_ENDOCRINE_SOURCE },
  'urinalysis.totalProtein': { factor: 1000, unit: 'mg/L', type: 'multiply', source: RCPA_CHEMICAL_PATHOLOGY_SOURCE },

  // RCPA SPIA haematology conventions: Hct is reported as L/L (0.40–0.50),
  // and differential percentages are displayed as whole %.
  'hematology.hematocrit': { factor: 0.01, unit: 'L/L', type: 'multiply', source: RCPA_CHEMICAL_PATHOLOGY_SOURCE },
  'differential.neutrophilsPct': { factor: 100, unit: '%', type: 'multiply', source: RCPA_CHEMICAL_PATHOLOGY_SOURCE },
  'differential.lymphocytesPct': { factor: 100, unit: '%', type: 'multiply', source: RCPA_CHEMICAL_PATHOLOGY_SOURCE },
  'differential.monocytesPct': { factor: 100, unit: '%', type: 'multiply', source: RCPA_CHEMICAL_PATHOLOGY_SOURCE },
  'differential.eosinophilsPct': { factor: 100, unit: '%', type: 'multiply', source: RCPA_CHEMICAL_PATHOLOGY_SOURCE },
  'differential.basophilsPct': { factor: 100, unit: '%', type: 'multiply', source: RCPA_CHEMICAL_PATHOLOGY_SOURCE },

  // Numerically identical, but the ANZ clinical label is materially clearer.
  'thyroid.tsh': { factor: 1, unit: 'mIU/L', type: 'multiply', source: RCPA_CHEMICAL_PATHOLOGY_SOURCE },
  'hormones.lh': { factor: 1, unit: 'IU/L', type: 'multiply', source: RCPA_CHEMICAL_PATHOLOGY_SOURCE },
  'hormones.fsh': { factor: 1, unit: 'IU/L', type: 'multiply', source: RCPA_CHEMICAL_PATHOLOGY_SOURCE },
  'hormones.hCG': { factor: 1, unit: 'IU/L', type: 'multiply', source: RCPA_CHEMICAL_PATHOLOGY_SOURCE },
  'tumorMarkers.afp': { factor: 1, unit: 'kIU/L', type: 'multiply', source: RCPA_CHEMICAL_PATHOLOGY_SOURCE },
});

export function normalizeUnitProfile(value: unknown) {
  const profile = String(value || '').trim().toUpperCase();
  return profile === 'US' || profile === 'ANZ' ? profile : 'EU';
}

export function getUnitProfileLabel(value: unknown) {
  return UNIT_PROFILE_LABELS[normalizeUnitProfile(value)];
}

export function usesImperialMeasurements(value: unknown) {
  return normalizeUnitProfile(value) === 'US';
}

function schemaMarker(dotKey: unknown) {
  if (typeof dotKey !== 'string') return null;
  const dot = dotKey.indexOf('.');
  if (dot < 1 || dot === dotKey.length - 1) return null;
  return MARKER_SCHEMA[dotKey.slice(0, dot)]?.markers?.[dotKey.slice(dot + 1)] || null;
}

function formatAnzIdentityUnit(unit: unknown) {
  if (!unit) return '';
  return String(unit)
    .replace(/^ml(?=\/|$)/, 'mL')
    .replace(/^fl$/, 'fL')
    .replace(/\/ml(?=$|\s)/g, '/mL')
    .replace(/\/dl(?=$|\s)/g, '/dL')
    .replace(/\/l(?=$|\s)/g, '/L');
}

function usProfileConversion(dotKey: string) {
  const conversion = UNIT_CONVERSIONS[dotKey];
  if (!conversion) return null;
  return {
    ...conversion,
    unit: conversion.usUnit || (conversion.type === 'hba1c' ? '%' : ''),
    source: 'getbased US conventional registry',
  };
}

export function resolveMarkerUnitProfile(dotKey: string, unitProfile: unknown, canonicalUnit: string | null = null) {
  const profile = normalizeUnitProfile(unitProfile);
  const marker = schemaMarker(dotKey);
  const storedUnit = canonicalUnit ?? marker?.unit ?? '';
  let conversion: ProfileConversion | null = null;
  if (profile === 'US') {
    conversion = usProfileConversion(dotKey);
  } else if (profile === 'ANZ' && marker) {
    conversion = ANZ_UNIT_OVERRIDES[dotKey] || null;
  } else if (profile === 'EU' && marker) {
    conversion = EU_UNIT_OVERRIDES[dotKey] || null;
  }
  const unit = conversion?.unit
    || (profile === 'ANZ' && marker ? formatAnzIdentityUnit(storedUnit) : storedUnit);
  return {
    dotKey,
    profile,
    canonicalUnit: storedUnit,
    unit,
    conversion,
    isIdentity: !conversion || (conversion.type === 'multiply' && conversion.factor === 1),
  };
}

function convertCanonicalWithDefinition<T extends ProjectionValue>(value: T, conversion: ProfileConversion | null, preservePrecision = false) {
  if (value == null || !Number.isFinite(value) || !conversion) return value;
  if (conversion.type === 'multiply') {
    if (conversion.factor === 1) return value;
    return preservePrecision ? value * conversion.factor : parseFloat((value * conversion.factor).toPrecision(6));
  }
  if (conversion.type === 'hba1c') {
    return preservePrecision ? value / 10.929 + 2.15 : parseFloat(((value / 10.929) + 2.15).toFixed(1));
  }
  return value;
}

function convertDisplayWithDefinition<T extends ProjectionValue>(value: T, conversion: ProfileConversion | null) {
  if (value == null || !Number.isFinite(value) || !conversion) return value;
  if (conversion.type === 'multiply') {
    if (conversion.factor === 1) return value;
    return parseFloat((value / conversion.factor).toPrecision(6));
  }
  if (conversion.type === 'hba1c') {
    return parseFloat(((value - 2.15) * 10.929).toFixed(1));
  }
  return value;
}

export function convertCanonicalToDisplay<T extends ProjectionValue>(dotKey: string, value: T, unitProfile: unknown, canonicalUnit: string | null = null, preservePrecision = false) {
  const resolved = resolveMarkerUnitProfile(dotKey, unitProfile, canonicalUnit);
  return convertCanonicalWithDefinition(value, resolved.conversion, preservePrecision);
}

export function convertDisplayToCanonical<T extends ProjectionValue>(dotKey: string, value: T, unitProfile: unknown, canonicalUnit: string | null = null) {
  const resolved = resolveMarkerUnitProfile(dotKey, unitProfile, canonicalUnit);
  return convertDisplayWithDefinition(value, resolved.conversion);
}

function comparableUnit(unit: unknown) {
  return String(unit || '')
    .trim()
    .replace(/\u03bc/g, 'µ')
    .replace(/litres?/gi, 'L')
    .replace(/\s+/g, '')
    .toLowerCase();
}

function conversionForInputUnit(dotKey: string, unit: unknown) {
  const comparable = comparableUnit(unit);
  const us = usProfileConversion(dotKey);
  if (us && comparable === comparableUnit(us.unit)) return us;
  const eu = EU_UNIT_OVERRIDES[dotKey];
  if (eu && comparable === comparableUnit(eu.unit)) return eu;
  const anz = ANZ_UNIT_OVERRIDES[dotKey];
  if (anz && comparable === comparableUnit(anz.unit)) return anz;
  for (const secondary of SECONDARY_UNIT_CONVERSIONS[dotKey] || []) {
    if (comparable === comparableUnit(secondary.unit)) return secondary;
  }
  return null;
}

export function convertUnitInputToCanonical(dotKey: string, value: number, inputUnit: string, unitProfile: unknown, canonicalUnit: string | null = null) {
  const resolved = resolveMarkerUnitProfile(dotKey, unitProfile, canonicalUnit);
  if (!inputUnit && resolved.unit === '' && resolved.canonicalUnit === '' && resolved.conversion && !resolved.isIdentity) {
    return convertDisplayWithDefinition(value, resolved.conversion);
  }
  if (!inputUnit || comparableUnit(inputUnit) === comparableUnit(resolved.canonicalUnit)) return value;
  if (comparableUnit(inputUnit) === comparableUnit(resolved.unit)) {
    return convertDisplayWithDefinition(value, resolved.conversion);
  }
  const conversion = conversionForInputUnit(dotKey, inputUnit);
  if (conversion) return convertDisplayWithDefinition(value, conversion);
  return convertUserInputToSI(dotKey, value, inputUnit);
}

export function convertCanonicalToInputUnit(dotKey: string, value: number, targetUnit: string, unitProfile: unknown, canonicalUnit: string | null = null) {
  const resolved = resolveMarkerUnitProfile(dotKey, unitProfile, canonicalUnit);
  if (!targetUnit && resolved.unit === '' && resolved.canonicalUnit === '' && resolved.conversion && !resolved.isIdentity) {
    return convertCanonicalWithDefinition(value, resolved.conversion);
  }
  if (!targetUnit || comparableUnit(targetUnit) === comparableUnit(resolved.canonicalUnit)) return value;
  if (comparableUnit(targetUnit) === comparableUnit(resolved.unit)) {
    return convertCanonicalWithDefinition(value, resolved.conversion);
  }
  const conversion = conversionForInputUnit(dotKey, targetUnit);
  if (conversion) return convertCanonicalWithDefinition(value, conversion);
  return convertSIToInputUnit(dotKey, value, targetUnit);
}

export function getAlternateUnitForProfile(dotKey: string, displayValue: ProjectionValue, unitProfile: unknown, canonicalUnit: string | null = null) {
  if (displayValue == null || !Number.isFinite(displayValue)) return null;
  const resolved = resolveMarkerUnitProfile(dotKey, unitProfile, canonicalUnit);
  const canonicalValue = convertDisplayWithDefinition(displayValue, resolved.conversion);
  const distinct = (candidate: { value: number | null | undefined; unit: string } | null) => {
    if (!candidate || candidate.value == null || !candidate.unit.trim()) return null;
    if (comparableUnit(candidate.unit) === comparableUnit(resolved.unit) && candidate.value === displayValue) return null;
    return candidate;
  };
  if (resolved.conversion && !resolved.isIdentity) {
    return distinct({ value: canonicalValue, unit: resolved.canonicalUnit });
  }
  if (resolved.profile === 'US') {
    const eu = EU_UNIT_OVERRIDES[dotKey];
    if (eu && (eu.type !== 'multiply' || eu.factor !== 1)) {
      return distinct({ value: convertCanonicalWithDefinition(canonicalValue, eu), unit: eu.unit });
    }
    if (resolved.conversion) {
      return distinct({ value: canonicalValue, unit: resolved.canonicalUnit });
    }
    return null;
  }
  const us = usProfileConversion(dotKey);
  if (us && (us.type !== 'multiply' || us.factor !== 1)) {
    return distinct({ value: convertCanonicalWithDefinition(canonicalValue, us), unit: us.unit });
  }
  if (resolved.conversion) {
    return distinct({ value: canonicalValue, unit: resolved.canonicalUnit });
  }
  if (!us) return null;
  return distinct({
    value: convertCanonicalWithDefinition(canonicalValue, us),
    unit: us.unit,
  });
}

export function getMarkerInputUnits(dotKey: string, unitProfile: unknown, canonicalUnit: string | null = null) {
  const resolved = resolveMarkerUnitProfile(dotKey, unitProfile, canonicalUnit);
  const units = [resolved.unit, resolved.canonicalUnit];
  const usUnit = usProfileConversion(dotKey)?.unit;
  if (usUnit) units.push(usUnit);
  const euUnit = EU_UNIT_OVERRIDES[dotKey]?.unit;
  if (euUnit) units.push(euUnit);
  const anzUnit = ANZ_UNIT_OVERRIDES[dotKey]?.unit;
  if (anzUnit) units.push(anzUnit);
  for (const secondary of SECONDARY_UNIT_CONVERSIONS[dotKey] || []) {
    if (secondary.unit) units.push(secondary.unit);
  }
  const seen = new Set();
  return units.filter(unit => {
    const comparable = comparableUnit(unit);
    if (!unit || seen.has(comparable)) return false;
    seen.add(comparable);
    return true;
  });
}

export function auditUnitProfileCoverage(unitProfile: unknown) {
  const profile = normalizeUnitProfile(unitProfile);
  const resolved: Array<ReturnType<typeof resolveMarkerUnitProfile>> = [];
  for (const [categoryKey, category] of Object.entries(MARKER_SCHEMA)) {
    for (const [markerKey, marker] of Object.entries(category.markers || {})) {
      resolved.push(resolveMarkerUnitProfile(`${categoryKey}.${markerKey}`, profile, marker.unit));
    }
  }
  return resolved;
}

// Preserve original precision for downstream score consumers before rounding a display projection.
// Date lookup survives timeframe filtering of the displayed marker arrays.
export function captureCanonicalScoring(marker: MarkerScoringSource, dates: string[] = []) {
  const keys = ['unit', 'values', 'refMin', 'refMax', 'optimalMin', 'optimalMax', 'phaseRefRanges', 'phaseLabels', 'contextRefRanges', 'contextRangeLabels', 'contextOptimalRanges', 'contextOptimalRangeLabels'];
  marker.canonicalScoring = Object.fromEntries(keys.filter(key => marker[key] !== undefined).map(key => [key, structuredClone(marker[key])]));
  marker.canonicalScoring.dateIndices = Object.fromEntries(dates.map((date, index) => [date, index]));
}
