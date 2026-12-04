import { WITHINGS_MEASUREMENT_VERSION } from './withings-measurement-version.js';
import { hasPairedBloodPressure } from './wearables-formatters.js';
// Pure L2 derivation and write gate; storage and profile effects stay in the orchestrator.
import type { StoredWearableRow } from './wearable-storage-types.js';
import { DEFAULT_METRIC_ORDER, canonicalMetric, isMetricValueMeaningful, CUMULATIVE_METRICS, WEAR_REQUIRED_MINIMUMS, isoDay } from './wearable-adapters.js';

interface MetricSample { date: string; v: number }
export interface WearableMetricSummary {
  primarySource: string;
  withingsMeasurementVersion?: number;
  latest: number;
  latestDate: string;
  latestBpPaired?: boolean;
  baseline: number | null;
  baselineP25: number | null;
  baselineP75: number | null;
  rolling: { d7: number | null; d30: number | null; d90: number | null };
  trend30d: string;
  weekly: number[];
}
export interface WearableSourceSummary { connectedSince: unknown; lastSyncAt: unknown; coverageDays: number }
export interface WearableSummary {
  summaryUpdatedAt: string;
  sources: Record<string, WearableSourceSummary>;
  metrics: Record<string, WearableMetricSummary>;
}
export interface WearableConnectionSummary { connectedSince?: unknown; lastSyncAt?: unknown }
export interface WearableSummarySnapshot {
  summaryUpdatedAt?: string;
  metrics?: Record<string, Partial<WearableMetricSummary>>;
}
export interface WearableAnomalyEvent {
  ts: number;
  kind: string;
  metricId: string;
  source: string | null;
  from: string | undefined;
  to: string | undefined;
  message: string;
}
const GATE_D7_DELTA_PCT = 5;
const GATE_WEEKLY_DELTA_PCT = 5;
const MIN_L2_REFRESH_MS = 14 * 24 * 60 * 60 * 1000;
const METRICS_FOR_SUMMARY = DEFAULT_METRIC_ORDER;

// ─────────────────────────────────────────────────────────
// Stat helpers (pure)
// ─────────────────────────────────────────────────────────

function percentile(sortedAsc: readonly number[], p: number) {
  if (sortedAsc.length === 0) return null;
  const idx = (sortedAsc.length - 1) * p;
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  if (lo === hi) return sortedAsc[lo]!;
  return sortedAsc[lo]! + (sortedAsc[hi]! - sortedAsc[lo]!) * (idx - lo);
}

function mean(nums: readonly number[]) {
  if (nums.length === 0) return null;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

function linearRegressionSlope(values: readonly MetricSample[]) {
  if (values.length < 3) return 0;
  const n = values.length;
  let sx = 0, sy = 0, sxy = 0, sxx = 0;
  for (let i = 0; i < n; i++) {
    const point = values[i]!;
    const days = (Date.parse(point.date) - Date.parse(values[0]!.date)) / 86400000;
    sx += days; sy += point.v; sxy += days * point.v; sxx += days * days;
  }
  const denom = (n * sxx) - (sx * sx);
  if (denom === 0) return 0;
  return ((n * sxy) - (sx * sy)) / denom;
}

// ─────────────────────────────────────────────────────────
// Per-metric derivation
// ─────────────────────────────────────────────────────────

function isSummaryEligibleRow(row: StoredWearableRow | null | undefined, metricId: string, todayISO = isoDay()) {
  if (!row || row.date > todayISO) return false;
  const v = row[metricId];
  if (CUMULATIVE_METRICS.has(metricId) && row.date === todayISO) return false;
  const wearMin = (WEAR_REQUIRED_MINIMUMS as Readonly<Record<string, number>>)[metricId];
  if (wearMin != null && typeof v === 'number' && isFinite(v) && v < wearMin) return false;
  return isMetricValueMeaningful(metricId, v);
}

function seriesFor(rowsByDate: readonly StoredWearableRow[], metricId: string, todayISO = isoDay()) {
  const out: MetricSample[] = [];
  for (const row of rowsByDate) {
    if (isSummaryEligibleRow(row, metricId, todayISO)) out.push({ date: row.date, v: row[metricId] as number });
  }
  return out;
}

function isoWeekOf(dateStr: string) {
  // dateStr = YYYY-MM-DD. ISO week (Mon-Sun), format 'YYYY-Www'.
  const d = new Date(dateStr + 'T00:00:00Z');
  const day = d.getUTCDay() || 7; // Sun=0 → 7
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNum = Math.ceil((((d.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNum).padStart(2, '0')}`;
}

function weeklyMeans(series: readonly MetricSample[], weeksBack = 12) {
  const byWeek = new Map<string, number[]>();
  for (const p of series) {
    const w = isoWeekOf(p.date);
    if (!byWeek.has(w)) byWeek.set(w, []);
    byWeek.get(w)!.push(p.v);
  }
  const weeks = Array.from(byWeek.entries())
    .map(([w, vs]) => ({ w, mean: mean(vs) }))
    .sort((a, b) => a.w.localeCompare(b.w));
  return weeks.slice(-weeksBack);
}

function deriveMetric(rowsByDate: readonly StoredWearableRow[], metricId: string, primarySource: string, todayISO = isoDay()): WearableMetricSummary | null {
  const series = seriesFor(rowsByDate, metricId, todayISO);
  if (series.length === 0) return null;

  const latest = series[series.length - 1]!;
  const today = latest.v;
  const todayDate = latest.date;

  const endDay = Date.parse(todayISO);
  const windowSamples = (days: number) => series.filter(point => Date.parse(point.date) > endDay - days * 86400000);
  const last30 = windowSamples(30);
  const last90 = windowSamples(90);
  const d7 = mean(windowSamples(7).map(point => point.v));
  const d30 = mean(last30.map(point => point.v));
  const d90 = mean(last90.map(point => point.v));
  const all90 = last90.map(point => point.v).sort((a, b) => a - b);
  const baseline    = percentile(all90, 0.5);
  const baselineP25 = percentile(all90, 0.25);
  const baselineP75 = percentile(all90, 0.75);

  // Trend direction from last 30 days via slope sign. For delta-centered
  // metrics (e.g. body_temp_delta) whose baseline hovers near zero, use an
  // absolute slope threshold; otherwise normalize to the metric's baseline.
  const isDelta = canonicalMetric(metricId)?.sub === 'Δ';
  const slope = linearRegressionSlope(last30);
  let trend30d = last30.length < 3 ? 'insufficient' : 'flat';
  if (last30.length >= 3) {
    if (isDelta) {
      if (slope > 0.01)       trend30d = 'rising';
      else if (slope < -0.01) trend30d = 'declining';
    } else {
      const baselineAbs = Math.abs(baseline || 1);
      const slopeNorm = slope / (baselineAbs || 1);
      if (slopeNorm > 0.002)       trend30d = 'rising';
      else if (slopeNorm < -0.002) trend30d = 'declining';
    }
  }

  const weekly = weeklyMeans(windowSamples(84), 12).map(w => Math.round((w.mean ?? 0) * 100) / 100);

  return {
    primarySource,
    ...(primarySource === 'withings' ? { withingsMeasurementVersion: WITHINGS_MEASUREMENT_VERSION } : {}),
    latest: Math.round(today * 100) / 100,
    latestDate: todayDate,
    ...((metricId === 'bp_systolic' || metricId === 'bp_diastolic') && rowsByDate.some(row => row.date === todayDate && hasPairedBloodPressure(row)) ? { latestBpPaired: true } : {}),
    baseline: baseline === null ? null : Math.round(baseline * 100) / 100,
    baselineP25: baselineP25 != null ? Math.round(baselineP25 * 100) / 100 : null,
    baselineP75: baselineP75 != null ? Math.round(baselineP75 * 100) / 100 : null,
    rolling: {
      d7:  d7  != null ? Math.round(d7  * 100) / 100 : null,
      d30: d30 != null ? Math.round(d30 * 100) / 100 : null,
      d90: d90 != null ? Math.round(d90 * 100) / 100 : null,
    },
    trend30d,
    weekly,
  };
}

// ─────────────────────────────────────────────────────────
// Compute full summary from L1 rows
// ─────────────────────────────────────────────────────────

// rowsBySource: { [sourceId]: rowsSortedAsc[] }  — each row has canonical metric fields
// connectedSources: { [sourceId]: { connectedSince, lastSyncAt } }
// primaryOverride:  { [metricId]: sourceId }  — user-set forced primary. Takes
//                   precedence over the auto-picker. Missing entries fall
//                   back to most-recent-non-null-date heuristic.
export function computeWearableSummary(rowsBySource: Readonly<Record<string, readonly StoredWearableRow[]>>, connectedSources: Readonly<Record<string, WearableConnectionSummary>> | null | undefined, primaryOverride: Readonly<Record<string, string>> = {}, todayISO = isoDay()): WearableSummary {
  const sources: Record<string, WearableSourceSummary> = {};
  const pickedPrimary: Record<string, string> = {}; // metricId → sourceId

  for (const [sid, rows] of Object.entries(rowsBySource)) {
    // coverageDays counts rows that carry at least ONE non-null canonical
    // value — bare {source, date} stubs (which can survive Apple Health
    // imports of all-null fields, or stale empty rows) shouldn't inflate
    // the number the strip header advertises.
    let nonEmpty = 0;
    for (const row of rows) {
      const hasAnyValue = Object.entries(row).some(([k, v]) =>
        k !== 'source' && k !== 'date' && k !== 'importedAt' && k !== 'withingsMeasurementVersion' && k !== 'tags' &&
        typeof v === 'number' && isFinite(v)
      );
      if (hasAnyValue) nonEmpty++;
    }
    sources[sid] = {
      connectedSince: connectedSources?.[sid]?.connectedSince || null,
      lastSyncAt: connectedSources?.[sid]?.lastSyncAt || null,
      coverageDays: nonEmpty,
    };
  }

  // Primary-source selection:
  //   1. user override wins if present AND that source has ANY data for this
  //      metric (if override source has zero samples for the metric, fall
  //      through to the auto-picker so a broken override doesn't blank the
  //      card)
  //   2. otherwise pick source with the most recent non-null value. Independent
  //      direct sources beat Google Health on ties, while Google Health beats
  //      its deprecated Fitbit predecessor. Other ties remain deterministic.
  const metrics: Record<string, WearableMetricSummary> = {};
  for (const metricId of METRICS_FOR_SUMMARY) {
    let bestSrc: string | null = null, bestDate = '';
    // Override check: does the override source have ANY non-null sample?
    const overrideSrc = primaryOverride[metricId];
    if (overrideSrc && rowsBySource[overrideSrc]) {
      const overRows = rowsBySource[overrideSrc]!;
      for (let i = overRows.length - 1; i >= 0; i--) {
        if (isSummaryEligibleRow(overRows[i], metricId, todayISO)) { bestSrc = overrideSrc; break; }
      }
    }
    if (!bestSrc) {
      for (const [sid, rows] of Object.entries(rowsBySource)) {
        for (let i = rows.length - 1; i >= 0; i--) {
          if (isSummaryEligibleRow(rows[i], metricId, todayISO)) {
            const rowDate = rows[i]?.date || '';
            const directWinsGoogleTie = rowDate === bestDate
              && bestSrc === 'google_health'
              && sid !== 'google_health'
              && sid !== 'fitbit';
            const googleWinsLegacyFitbitTie = rowDate === bestDate
              && bestSrc === 'fitbit'
              && sid === 'google_health';
            if (rowDate > bestDate || directWinsGoogleTie || googleWinsLegacyFitbitTie) {
              bestDate = rowDate;
              bestSrc = sid;
            }
            break;
          }
        }
      }
    }
    if (!bestSrc) continue;
    pickedPrimary[metricId] = bestSrc;
    const derived = deriveMetric(rowsBySource[bestSrc]!, metricId, bestSrc, todayISO);
    if (derived) metrics[metricId] = derived;
  }

  return {
    summaryUpdatedAt: new Date().toISOString(),
    sources,
    metrics,
  };
}

// ─────────────────────────────────────────────────────────
// Change gate — decides whether to persist the new summary
// ─────────────────────────────────────────────────────────

export function shouldWriteL2(newSummary: WearableSummarySnapshot, oldSummary: WearableSummarySnapshot | null | undefined) {
  const anomalyEvents: WearableAnomalyEvent[] = [];

  if (!oldSummary) {
    return { write: true, reason: 'initial', anomalyEvents };
  }

  // Min cadence: force-write after silence so cross-device snapshot can't fossilise.
  const prev = Date.parse(oldSummary.summaryUpdatedAt || '');
  const now = Date.parse(newSummary.summaryUpdatedAt || '');
  if (isFinite(prev) && isFinite(now) && (now - prev) >= MIN_L2_REFRESH_MS) {
    return { write: true, reason: 'min-cadence', anomalyEvents };
  }

  // Per-metric thresholds
  let trippedReason: string | null = null;

  // 0a. Metric removed entirely (was in old, gone in new) — fires when the
  // last value for a metric is deleted, so the card disappears from the
  // strip. Without this guard the gate ignores removals and the stale
  // summary persists forever.
  for (const metricId of Object.keys(oldSummary.metrics || {})) {
    if (!newSummary.metrics?.[metricId]) {
      trippedReason = trippedReason || `metric-removed:${metricId}`;
      break;
    }
  }

  for (const metricId of Object.keys(newSummary.metrics || {})) {
    const neu = newSummary.metrics![metricId]!;
    const old = oldSummary.metrics?.[metricId];
    if (!old) { trippedReason = trippedReason || `new-metric:${metricId}`; continue; }

    // 0b. Primary source flipped (e.g. deleted all manual rhr → Oura takes
    // over). The d7 number may not cross the shift threshold but the source
    // label on the card definitely changes, and the user expects their
    // deletion to show up immediately.
    if (old.primarySource !== neu.primarySource || old.latestBpPaired !== neu.latestBpPaired) {
      trippedReason = trippedReason || `source-flip:${metricId}`;
    }

    // 0c. Latest sample advanced. A user who synced 19 minutes ago expects
    // the strip card to show the freshest data point that's actually in
    // their L1 — not whatever snapshot survived the last d7-shift trip.
    // Without this trigger the strip "sticks" between threshold-tripping
    // events: HRV last wrote on Tuesday's d7 shift, today is Friday, and
    // the card still reads "Tuesday's value" even though L1 has Wed/Thu/Fri.
    // The cost is one extra L2 write per metric per day at most — still
    // well inside the few-writes-per-month Evolu sync budget.
    if (neu.latestDate && (!old.latestDate || neu.latestDate > old.latestDate)) {
      // Bootstrap path: legacy summaries written before v1.30.5 don't have
      // `latestDate`. Without the bootstrap branch a stuck card on a
      // pre-existing profile would never unstick — defeating the entire
      // purpose of this trigger for the users it most needs to help.
      trippedReason = trippedReason || `latest-advanced:${metricId}`;
    }
    if (neu.latestDate === old.latestDate && neu.latest !== old.latest) {
      trippedReason ||= `latest-corrected:${metricId}`;
    }
    if ((['d7', 'd30', 'd90'] as const).some(window => (old.rolling?.[window] == null) !== (neu.rolling?.[window] == null))) trippedReason ||= `rolling-coverage:${metricId}`;
    // A deletion can move the latest surviving reading backward. Treat that
    // as equally significant: otherwise a small/no-value-change deletion can
    // leave the synced summary pointing at the removed date indefinitely.
    if (neu.latestDate && old.latestDate && neu.latestDate < old.latestDate) {
      trippedReason = trippedReason || `latest-regressed:${metricId}`;
    }

    // 1. d7 rolling-mean delta
    const oldD7 = old.rolling?.d7, newD7 = neu.rolling?.d7;
    if (typeof oldD7 === 'number' && typeof newD7 === 'number' && oldD7 !== 0) {
      const deltaPct = Math.abs((newD7 - oldD7) / oldD7) * 100;
      if (deltaPct >= GATE_D7_DELTA_PCT) {
        trippedReason = trippedReason || `d7-shift:${metricId}`;
      }
    }

    // 2. trend flip
    if (old.trend30d !== neu.trend30d) {
      trippedReason = trippedReason || `trend-flip:${metricId}`;
      if (old.trend30d !== 'insufficient' && neu.trend30d !== 'insufficient') anomalyEvents.push({
        ts: now,
        kind: 'trend-flip',
        metricId,
        source: neu.primarySource || null,
        from: old.trend30d,
        to: neu.trend30d,
        message: `${metricId} trend flipped from ${old.trend30d} to ${neu.trend30d}`,
      });
    }

    // 3. week rollover + weekly delta
    // Compare ISO-week keys derived from latestDate, not weekly.length.
    // weeklyMeans clips to 12 buckets, so once a profile has ≥12 weeks of
    // data the array length stays at 12 forever — the old `weekly.length`
    // diff was always false and the gate was effectively dead code.
    const oldLast = old.weekly?.[old.weekly.length - 1];
    const newLast = neu.weekly?.[neu.weekly.length - 1];
    const oldPrev = old.weekly?.[old.weekly.length - 2];
    if (typeof oldLast === 'number' && typeof newLast === 'number' && typeof oldPrev === 'number' && oldPrev !== 0) {
      const oldWk = old.latestDate ? isoWeekOf(old.latestDate) : null;
      const newWk = neu.latestDate ? isoWeekOf(neu.latestDate) : null;
      const weeksRolled = oldWk && newWk && newWk > oldWk;
      const deltaPct = Math.abs((newLast - oldPrev) / oldPrev) * 100;
      if (weeksRolled && deltaPct >= GATE_WEEKLY_DELTA_PCT) {
        trippedReason = trippedReason || `week-rollover:${metricId}`;
      }
    }
  }

  if (trippedReason) return { write: true, reason: trippedReason, anomalyEvents };
  return { write: false, reason: null, anomalyEvents };
}
