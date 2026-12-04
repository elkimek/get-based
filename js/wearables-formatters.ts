import { isoDay } from './wearable-adapters.js';

const LB_PER_KG = 2.2046226218;

export function sameBloodPressureObservation(
  systolic?: {latestDate?: unknown; primarySource?: unknown; latestBpPaired?: boolean} | null,
  diastolic?: {latestDate?: unknown; primarySource?: unknown; latestBpPaired?: boolean} | null,
) {
  return systolic?.latestBpPaired === true && diastolic?.latestBpPaired === true && !!systolic.latestDate && !!systolic.primarySource
    && systolic.latestDate === diastolic?.latestDate && systolic.primarySource === diastolic.primarySource;
}

export function hasPairedBloodPressure(row: Record<string, unknown>) {
  if (typeof row.bp_systolic !== 'number' || !Number.isFinite(row.bp_systolic)
    || typeof row.bp_diastolic !== 'number' || !Number.isFinite(row.bp_diastolic)) {
    return false;
  }
  if (row.source === 'manual' && row._manualSyncAt && typeof row._manualSyncAt === 'object') {
    const clocks = row._manualSyncAt as Record<string, unknown>;
    if (clocks.bp_systolic || clocks.bp_diastolic) return !!clocks.bp_systolic && clocks.bp_systolic === clocks.bp_diastolic;
  }
  return row.bpPaired === true;
}

export function weightToKilograms(value: number, unit = 'kg') {
  return /^(?:lbs?\.?|pounds?)$/i.test(String(unit || '').trim()) ? value / LB_PER_KG : value;
}

export function wearableDisplayUnit(metricId: string, canonicalUnit: string, unitSystem: string) {
  if (metricId === 'weight') return unitSystem === 'US' ? 'lb' : 'kg';
  if (metricId === 'waist' || metricId === 'abdominal_depth') return unitSystem === 'US' ? 'in' : 'cm';
  return canonicalUnit;
}

export function wearableDisplayValue(metricId: string, value: number, unitSystem: string) {
  if (metricId === 'weight' && unitSystem === 'US') return value * LB_PER_KG;
  if ((metricId === 'waist' || metricId === 'abdominal_depth') && unitSystem === 'US') return value / 2.54;
  return value;
}

// Single formatter used by the strip cards and detail modals so a number
// renders identically everywhere.
export function formatValue(latest: number | null | undefined, unit: string) {
  if (latest == null || !isFinite(latest)) return '—';
  const intUnits = ['ms', 'bpm', '%', 'min'];
  if (intUnits.includes(unit) || Number.isInteger(latest)) return String(Math.round(latest));
  return latest.toFixed(1);
}

export function formatWearableMetricValue(metricId: string, value: number | null | undefined, canonicalUnit: string, unitSystem: string) {
  return formatValue(
    value == null ? value : wearableDisplayValue(metricId, value, unitSystem),
    wearableDisplayUnit(metricId, canonicalUnit, unitSystem),
  );
}

// Format an ISO date (YYYY-MM-DD) as "Apr 24" for compact display next to a
// metric value. Include the year for dates outside the current local year.
// Returns the raw input on parse failure.
export function shortDate(iso: string | null | undefined) {
  if (!iso || typeof iso !== 'string') return iso || '';
  const d = new Date(iso + 'T00:00:00Z');
  if (isNaN(d.getTime())) return iso;
  const sameYear = d.getUTCFullYear() === Number(isoDay().slice(0, 4));
  const fmt: Intl.DateTimeFormatOptions = sameYear
    ? { month: 'short', day: 'numeric', timeZone: 'UTC' }
    : { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' };
  return d.toLocaleDateString(undefined, fmt);
}
