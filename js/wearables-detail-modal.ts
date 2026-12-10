
import { getErrorMessage } from './caught-error.js';
import { showNotification } from './utils.js';
import { actionAttributes } from './action-attributes.js';
import { state } from './state.js';
import {
  adapterById,
  canonicalMetric,
  CUMULATIVE_METRICS,
  isMetricValueMeaningful,
  isoDay,
} from './wearable-adapters.js';
import { getActiveProfileId } from './profile.js';
import { getDailyRange } from './wearables-store.js';
import { MANUAL_METRICS } from './wearables-manual.js';
import { getChartColors } from './theme.js';
import { ensureChartJs, formatChartTickValue, isChartDateAdapterReady } from './charts.js';
import {
  formatWearableMetricValue,
  shortDate,
  wearableDisplayUnit, sameBloodPressureObservation, hasPairedBloodPressure,
} from './wearables-formatters.js';
import { renderBloodPressureChart } from './wearables-bp-detail-chart.js';
import { openModalOverlay } from './modal-lifecycle.js';
import {
  closeWearableDetailModalRuntime,
  createWearableDetailChartRuntime,
  hasWearableDetailChartRuntime,
  rememberWearableDetailModalTriggerRuntime,
} from './wearables-detail-runtime.js';
import {
  closeManualAddFromDetail,
  configureWearableManualDetailDeps,
  deleteManualEntryFromDetail,
  openManualAddFromDetail,
  saveManualEntryFromDetail,
} from './wearables-manual-detail.js';

import type { CanonicalWearableMetric } from './wearable-adapters.js';
import type { StoredWearableRow } from './wearable-storage-types.js';
import type { WearableMetricSummary } from './wearables-summary-model.js';
import {renderWearableDetailView,type WearableManualEntriesView,type WearableManualEntryView,type WearableDetailStatView,type WearableDetailFeedbackView,type WearableDetailSourceView,type WearableDetailRangeView} from './wearable-detail-presentation.js';
import {wearableEmptyText} from './wearable-strip-empty-presentation.js';
import { routeRevision } from './route-lifecycle.js';
import { writeHistoryViewPreferencesNow } from './history-view-preferences.js';
import { registerReadonlyHistorySurface } from './readonly-history-surfaces.js';

interface WearableSeriesPoint { date: StoredWearableRow['date']; v: number }
interface ManualDetailPoint extends Pick<StoredWearableRow, 'date'> {
  v: unknown; pairedV: unknown; tags: unknown; note: unknown;
}
export interface WearableDetailOptions { fromRangeToggle?: unknown; isCurrent?: () => boolean; range?: string }
// Private consumed operations describe the original unchecked summary readers;
// restored storage is not normalized or validated by this module.
type DetailMetricReader = WearableMetricSummary;
interface DetailHtmlOptions {
  allZeroActivity?: unknown; rangeKey?: unknown; rangeStartDate?: unknown;
  pairedMetric?: DetailMetricReader | null | undefined;
  pairedSeries?: readonly WearableSeriesPoint[];
  pairedMetricId?: string | null; chartSampleCount?: number;
  manualChartSampleCount?: unknown;
}
interface WearableChartDataset {
  type?: 'scatter'; label: string; data: Array<{x: string | undefined; y: unknown}>;
  _kind: 'primary' | 'baseline' | 'manual'; _gbPartialMask?: boolean[]; borderColor: string; backgroundColor: string;
  borderWidth?: number; borderDash?: number[]; pointRadius: number | number[];
  pointBackgroundColor?: string[]; pointBorderColor?: string[];
  pointHoverRadius: number | number[]; tension?: number; spanGaps?: boolean; showLine?: boolean;
  segment?: { borderDash: (ctx: {p1DataIndex: number}) => number[] | undefined;
    borderColor: (ctx: {p1DataIndex: number}) => string | undefined };
}
interface ChartTitleItem { raw?: {x?: unknown} | null; label?: unknown }
interface ChartLabelContext { dataset: {label?: unknown; _kind?: unknown}; parsed: {y?: unknown}; dataIndex: number }

export {
  closeManualAddFromDetail,
  deleteManualEntryFromDetail,
  openManualAddFromDetail,
  saveManualEntryFromDetail,
};
const WEARABLE_DETAIL_RANGES = [
  { key: '90d', days: 90, label: '90d', coverageSuffix: 'of last 90 days', emptyWindow: 'the last 90 days' },
  { key: '6m', days: 180, label: '6m', coverageSuffix: 'of last 6 months', emptyWindow: 'the last 6 months' },
  { key: '1y', days: 365, label: '1y', coverageSuffix: 'of last 12 months', emptyWindow: 'the last 12 months' },
  { key: 'all', days: null, label: 'All', coverageSuffix: 'all-time', emptyWindow: 'all recorded data' },
];
const WEARABLE_ALL_HISTORY_START_DATE = '1970-01-01';
const WEARABLE_DETAIL_RANGE_KEY = 'wearable-detail-range';

export function wearableActionAttrs(action: unknown, attrs: Record<string, unknown> = {}) {
  return actionAttributes("wearable", action, attrs);
}

function getWearableDetailRange() {
  const stored = localStorage.getItem(WEARABLE_DETAIL_RANGE_KEY);
  if (stored && WEARABLE_DETAIL_RANGES.some(r => r.key === stored)) return stored;
  return '90d';
}

export function setWearableDetailRange(metricId: string, rangeKey: unknown) {
  if (!WEARABLE_DETAIL_RANGES.some(r => r.key === rangeKey)) return;
  writeHistoryViewPreferencesNow({ wearableRange: rangeKey as '90d' | '6m' | '1y' | 'all' });
  openWearableDetail(metricId, { fromRangeToggle: true });
}

// Monotonic op token: fast successive clicks on different cards should not
// land mismatched data in the shared detail modal.
let _detailOp = 0;
let detailSurface: { current: () => boolean; modal: HTMLElement; metric: string; releaseSurface?: () => void } | null = null;
function ownsReadonlyWearableDetail() {
  return !!detailSurface && detailSurface.current() && !detailSurface.modal.querySelector('#wearable-manual-add-slot')?.childElementCount;
}

export async function openWearableDetail(metricId: string, opts: WearableDetailOptions = {}) {
  const op = ++_detailOp;
  const profile = state.currentProfile, root = state.importedData, route = routeRevision();
  const modalBefore = document.getElementById('detail-modal'), overlayBefore = document.getElementById('modal-overlay'), contentBefore = modalBefore?.firstElementChild, shownBefore = overlayBefore?.classList.contains('show');
  const pending = () => op === _detailOp && state.currentProfile === profile && state.importedData === root && routeRevision() === route && opts?.isCurrent?.() !== false
    && document.getElementById('detail-modal') === modalBefore && modalBefore?.firstElementChild === contentBefore && document.getElementById('modal-overlay') === overlayBefore && overlayBefore?.classList.contains('show') === shownBefore;
  if (!pending()) return;
  const summary = state.importedData?.wearableSummary;
  const normalizedMetricId = metricId === 'bp_diastolic' && sameBloodPressureObservation(summary?.metrics?.bp_systolic, summary?.metrics?.bp_diastolic)
    ? 'bp_systolic'
    : metricId;
  const canon = canonicalMetric(normalizedMetricId);
  const m = summary?.metrics?.[normalizedMetricId];
  if (!canon || !m) {
    showNotification?.('No data for this metric yet — run a sync first', 'info');
    return;
  }

  if (!opts.fromRangeToggle) rememberWearableDetailModalTriggerRuntime();

  const rangeKey = opts.range && WEARABLE_DETAIL_RANGES.some(range => range.key === opts.range) ? opts.range : getWearableDetailRange();
  const rangeDef = WEARABLE_DETAIL_RANGES.find(r => r.key === rangeKey) || WEARABLE_DETAIL_RANGES[0]!;
  const profileId = profile || getActiveProfileId();
  const endDate = isoDay();
  let startDate;
  if (rangeDef.days == null) {
    startDate = WEARABLE_ALL_HISTORY_START_DATE;
  } else {
    const start = new Date();
    start.setDate(start.getDate() - rangeDef.days);
    startDate = isoDay(start);
  }

  let rows: Awaited<ReturnType<typeof getDailyRange>> = [];
  let pairedRows: Awaited<ReturnType<typeof getDailyRange>> = [];
  const isBloodPressureDetail = normalizedMetricId === 'bp_systolic';
  const pairedMetricId = isBloodPressureDetail ? 'bp_diastolic' : null;
  const otherMetric = pairedMetricId ? summary?.metrics?.[pairedMetricId] : null;
  const pairedMetric = sameBloodPressureObservation(m, otherMetric) ? otherMetric : null;
  try {
    rows = await getDailyRange(profileId, m.primarySource, startDate, endDate);
    if (!pending()) return;
    pairedRows = pairedMetric ? rows.filter(hasPairedBloodPressure) : [];
  } catch (e) {
    showNotification?.(`Couldn't read local history: ${getErrorMessage(e)}`, 'error', 4000);
    return;
  }
  if (!pending()) return;

  const series = (rows
    .map(r => ({ date: r.date, v: r[normalizedMetricId] }))
    .filter(p => isMetricValueMeaningful(normalizedMetricId, p.v))
    .sort((a, b) => a.date.localeCompare(b.date))) as WearableSeriesPoint[];
  const pairedSeries = (pairedMetricId ? pairedRows
    .map(r => ({ date: r.date, v: r[pairedMetricId] }))
    .filter(p => isMetricValueMeaningful(pairedMetricId, p.v))
    .sort((a, b) => a.date.localeCompare(b.date)) : []) as WearableSeriesPoint[];

  const allZeroActivity = normalizedMetricId === 'activity_score'
    && series.length > 0
    && series.every(p => p.v === 0);

  let manualRows: Awaited<ReturnType<typeof getDailyRange>> = [];
  if (MANUAL_METRICS.includes(normalizedMetricId)) {
    try {
      manualRows = await getDailyRange(profileId, 'manual', WEARABLE_ALL_HISTORY_START_DATE, endDate);
    } catch {
      manualRows = [];
    }
    if (!pending()) return;
  }

  const manualEntries = manualRows
    .map(r => ({
      date: r.date,
      v: r[normalizedMetricId],
      pairedV: pairedMetricId && hasPairedBloodPressure(r) ? r[pairedMetricId] : undefined,
      tags: r.tags,
      note: r.note,
    }))
    .filter(p => isMetricValueMeaningful(normalizedMetricId, p.v) || (pairedMetricId && isMetricValueMeaningful(pairedMetricId, p.pairedV)))
    .sort((a, b) => b.date.localeCompare(a.date));
  const manualChartEntries = manualEntries
    .map(p => ({
      ...p,
      v: m.primarySource === 'manual' ? undefined : p.v,
      pairedV: pairedMetric?.primarySource === 'manual' ? undefined : p.pairedV,
    }))
    .filter(p => isMetricValueMeaningful(normalizedMetricId, p.v) || (pairedMetricId && isMetricValueMeaningful(pairedMetricId, p.pairedV)))
    .filter(p => rangeDef.days == null || p.date >= startDate)
    .sort((a, b) => a.date.localeCompare(b.date));
  const chartSampleCount = new Set([
    ...series.map(p => p.date),
    ...pairedSeries.map(p => p.date),
    ...manualChartEntries.map(p => p.date),
  ].filter(Boolean)).size;

  const modal = document.getElementById('detail-modal');
  const overlay = document.getElementById('modal-overlay');
  if (!modal || !overlay) return;

  if (state.chartInstances['modal']) {
    state.chartInstances['modal'].destroy();
    delete state.chartInstances['modal'];
  }

  modal.innerHTML = buildWearableDetailHtml(canon, m, series, normalizedMetricId, manualEntries, {
    allZeroActivity,
    rangeKey,
    rangeStartDate: startDate,
    pairedMetric,
    pairedSeries,
    pairedMetricId,
    chartSampleCount,
    manualChartSampleCount: manualChartEntries.length,
  });
  openModalOverlay(overlay);

  const focusTarget = opts.fromRangeToggle
    ? modal.querySelector('.wearable-detail-range .ctx-btn-option.active')
    : modal.querySelector('.modal-close');
  if (focusTarget instanceof HTMLElement) focusTarget.focus();
  _installWearableModalFocusTrap(modal);
  const content = modal.firstElementChild;
  detailSurface?.releaseSurface?.();
  detailSurface = { metric: normalizedMetricId, modal, current: () => state.currentProfile === profile && state.importedData === root && routeRevision() === route && modal.isConnected && overlay.isConnected && document.getElementById('detail-modal') === modal && document.getElementById('modal-overlay') === overlay && modal.firstElementChild === content && overlay.classList.contains('show') };
  const surface = detailSurface; surface.releaseSurface = registerReadonlyHistorySurface('wearableDetail', () => detailSurface === surface && ownsReadonlyWearableDetail(), normalizedMetricId);

  const canvas = document.getElementById('chart-modal');
  if (canvas && (series.length > 0 || pairedSeries.length > 0 || manualChartEntries.length > 0)) {
    if (canvas instanceof HTMLCanvasElement) {
      if (isBloodPressureDetail) renderBloodPressureChart(canvas, canon, m, series, pairedSeries, manualChartEntries, pairedMetric);
      else renderWearableChartWhenReady(canvas, canon, m, series, manualChartEntries);
    }
  }
}

let _modalTrapHandler: ((e: KeyboardEvent) => void) | null = null;

export function _uninstallWearableModalFocusTrap() {
  // Closing the shared shell must also cancel history reads from range toggles.
  _detailOp++;
  detailSurface?.releaseSurface?.(); detailSurface = null;
  removeWearableModalFocusTrap();
}

function removeWearableModalFocusTrap() {
  if (_modalTrapHandler) {
    document.removeEventListener('keydown', _modalTrapHandler!, true);
    _modalTrapHandler = null;
  }
}

function _installWearableModalFocusTrap(modal: HTMLElement) {
  removeWearableModalFocusTrap();
  _modalTrapHandler = (e) => {
    if (e.key !== 'Tab') return;
    const overlay = document.getElementById('modal-overlay');
    if (!overlay?.classList?.contains('show')) {
      document.removeEventListener('keydown', _modalTrapHandler!, true);
      _modalTrapHandler = null;
      return;
    }
    const focusable = modal.querySelectorAll<HTMLElement>(
      'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    );
    if (focusable.length === 0) return;
    const first = focusable[0]!;
    const last = focusable[focusable.length - 1]!;
    const active = document.activeElement;
    if (e.shiftKey && active === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  };
  document.addEventListener('keydown', _modalTrapHandler, true);
}

function projectManualEntriesSection(metricId:string,manualEntries:readonly ManualDetailPoint[],primarySource:unknown):WearableManualEntriesView|null {
  if(!MANUAL_METRICS.includes(metricId))return null;
  if(manualEntries.length===0)return {kind:primarySource&&primarySource!=='manual'?'compact-empty':'empty',metric:metricId};
  const canon=canonicalMetric(metricId),canonicalUnit=canon?.unit||'';
  const unit=wearableDisplayUnit(metricId,canonicalUnit,state.unitSystem),metricLabel=canon?.label||metricId;
  const isBloodPressure=metricId==='bp_systolic';
  const formatEntryValue=(e:ManualDetailPoint)=>{
    if(isBloodPressure){
      const sys=isMetricValueMeaningful('bp_systolic',e.v)?formatWearableMetricValue(metricId,e.v as number|null|undefined,canonicalUnit,state.unitSystem):'—';
      const dia=isMetricValueMeaningful('bp_diastolic',e.pairedV)?formatWearableMetricValue(metricId,e.pairedV as number|null|undefined,canonicalUnit,state.unitSystem):'—';
      return `${sys}/${dia}`;
    }
    return formatWearableMetricValue(metricId,e.v as number|null|undefined,canonicalUnit,state.unitSystem);
  };
  const formatSpokenDate=(iso:string)=>{try{return new Date(iso+'T00:00:00').toLocaleDateString(undefined,{year:'numeric',month:'long',day:'numeric'});}catch{return iso;}};
  const rows:WearableManualEntryView[]=manualEntries.map(e=>{
    const tags=Array.isArray(e.tags)&&e.tags.length?(e.tags as unknown[]).map(t=>wearableEmptyText(t)):null;
    const note=(typeof e.note==='string'&&e.note.trim())?wearableEmptyText(e.note):null;
    const valueRead=formatEntryValue(e);
    const ariaText=`Delete ${isBloodPressure?'blood pressure':metricLabel.toLowerCase()} reading from ${formatSpokenDate(e.date)}, ${valueRead}${unit?' '+unit:''}`;
    const date=wearableEmptyText(e.date),dateLabel=wearableEmptyText(shortDate(e.date));
    const unitLabel=unit?wearableEmptyText(unit):null,deleteLabel=wearableEmptyText(ariaText),deleteDate=wearableEmptyText(e.date);
    return {date,shortDate:dateLabel,value:valueRead,unit:unitLabel,tags,note,deleteLabel,deleteDate,metric:metricId};
  });
  return {kind:'list',metric:metricId,count:manualEntries.length,rows};
}

function buildWearableDetailHtml(canon: CanonicalWearableMetric, m: DetailMetricReader, series: readonly WearableSeriesPoint[], metricId: string, manualEntries: readonly ManualDetailPoint[] = [], opts: DetailHtmlOptions = {}) {
  const adapter = adapterById(m.primarySource)!;
  const sourceName = adapter?.displayName || m.primarySource;
  const canonicalUnit = canon.unit || '';
  const unit = wearableDisplayUnit(metricId, canonicalUnit, state.unitSystem);
  const unitSpaced = unit ? ' ' + wearableEmptyText(unit) : '';
  const subLabel=canon.sub?wearableEmptyText(canon.sub):null;
  const formatV = (v: unknown) => (formatWearableMetricValue as (metricId: string, value: unknown, canonicalUnit: string, unitSystem: string) => string)(metricId, v, canonicalUnit, state.unitSystem);

  const trendWord = m.trend30d === 'declining' ? 'declining'
                   : m.trend30d === 'rising' ? 'rising'
                   : m.trend30d === 'improving' ? 'improving'
                   : m.trend30d === 'insufficient' ? 'insufficient data' : 'flat';

  const suppressDelta = !m.baseline || !isFinite(m.baseline)
                     || metricId === 'steps'
                     || (m.latest === 0 && Math.abs(m.baseline) > 0.5);
  let deltaStr: string | null = null;
  if (!suppressDelta && m.baseline != null && m.latest != null && isFinite(m.latest)) {
    if (canon?.sub === 'Δ') {
      const diff = m.latest - m.baseline;
      const arrow = diff > 0.005 ? '↑' : diff < -0.005 ? '↓' : '→';
      deltaStr = `${arrow} ${Math.abs(diff).toFixed(2)}${unit}`;
    } else {
      const deltaPct = (m.latest - m.baseline) / m.baseline * 100;
      const arrow = deltaPct > 0.5 ? '↑' : deltaPct < -0.5 ? '↓' : '→';
      deltaStr = `${arrow} ${Math.abs(deltaPct).toFixed(0)}%`;
    }
  }

  const DAY_COMPANION = { hrv_rmssd: 'hrv_day', hrv_sdnn: 'hrv_day', rhr: 'hr_day' };
  const companionId = (DAY_COMPANION as Record<string, unknown>)[metricId] as string | undefined;
  const companion = companionId ? state.importedData?.wearableSummary?.metrics?.[companionId] : null;
  const companionLabel = (metricId === 'hrv_rmssd' || metricId === 'hrv_sdnn') ? 'Daytime HRV'
                       : metricId === 'rhr'       ? 'Daytime HR'
                       : null;
  const companionUnitSpaced = companion ? unitSpaced : '';

  const rangeKey = opts.rangeKey || '90d';
  const rangeDef = WEARABLE_DETAIL_RANGES.find(r => r.key === rangeKey) || WEARABLE_DETAIL_RANGES[0]!;
  const rangeStartDate = typeof opts.rangeStartDate === 'string' ? opts.rangeStartDate : WEARABLE_ALL_HISTORY_START_DATE;
  const pairedMetric = (metricId === 'bp_systolic' ? opts.pairedMetric : null) as DetailMetricReader;
  const pairedSeries = Array.isArray(opts.pairedSeries) ? opts.pairedSeries : [];
  const chartSampleCount = Number.isFinite(opts.chartSampleCount)
    ? opts.chartSampleCount
    : Math.max(series.length, pairedSeries.length);
  const pairedUnitSpaced = unitSpaced;
  const formatPaired = (sys: unknown, dia: unknown, includeUnit = true) => {
    const sysText = isMetricValueMeaningful('bp_systolic', sys) ? formatV(sys) : '—';
    const diaText = isMetricValueMeaningful('bp_diastolic', dia) ? formatV(dia) : '—';
    return `${sysText}/${diaText}${includeUnit ? pairedUnitSpaced : ''}`;
  };
  const latestPairedReading = (() => {
    if (!pairedMetric) return null;
    const diastolicByDate = new Map((pairedMetric.primarySource === m.primarySource ? pairedSeries : []).map(p => [p.date, p.v]));
    const candidates: Array<{date: string; sys: unknown; dia: unknown}> = [];
    for (const point of series) {
      const dia = diastolicByDate.get(point.date);
      if (isMetricValueMeaningful('bp_systolic', point.v) && isMetricValueMeaningful('bp_diastolic', dia)) {
        candidates.push({ date: point.date, sys: point.v, dia });
      }
    }
    const manualPairedEntries = manualEntries
      .filter(point => rangeDef.days == null || point.date >= rangeStartDate);
    for (const point of manualPairedEntries) {
      if (isMetricValueMeaningful('bp_systolic', point.v) && isMetricValueMeaningful('bp_diastolic', point.pairedV)) {
        candidates.push({ date: point.date, sys: point.v, dia: point.pairedV });
      }
    }
    return candidates.sort((a, b) => b.date.localeCompare(a.date))[0] || null;
  })();
  const latestSummaryDatesMatch = sameBloodPressureObservation(m, pairedMetric);
  const latestSummaryDatesIncomplete = !m.latestDate || !pairedMetric?.latestDate;
  const latestSummaryDatesSplit = !!(m.latestDate && pairedMetric?.latestDate && m.latestDate !== pairedMetric.latestDate);
  const latestBpValue = latestPairedReading
    ? formatPaired(latestPairedReading.sys, latestPairedReading.dia)
    : (latestSummaryDatesMatch ? formatPaired(m.latest, pairedMetric?.latest) : '—');
  const latestBpDate = latestPairedReading
    ? shortDate(latestPairedReading.date)
    : (latestSummaryDatesSplit
        ? `No same-date pair · sys ${shortDate(m.latestDate)} · dia ${shortDate(pairedMetric.latestDate)}`
        : (latestSummaryDatesIncomplete
            ? `No same-date pair${m.latestDate ? ` · sys ${shortDate(m.latestDate)}` : ''}${pairedMetric?.latestDate ? ` · dia ${shortDate(pairedMetric.latestDate)}` : ''}`
            : shortDate(m.latestDate)));
  const baseStats = pairedMetric ? [
    ['Latest',   latestBpValue, latestBpDate],
    ['Baseline (90d)', formatPaired(m.baseline, pairedMetric.baseline), 'median'],
    ['7-day avg', formatPaired(m.rolling?.d7, pairedMetric.rolling?.d7), ''],
    ['30-day avg', formatPaired(m.rolling?.d30, pairedMetric.rolling?.d30), ''],
    ['Typical range', `${formatPaired(m.baselineP25, pairedMetric.baselineP25, false)} – ${formatPaired(m.baselineP75, pairedMetric.baselineP75, false)}${pairedUnitSpaced}`, '25th–75th percentile'],
    ['Chart samples', `${chartSampleCount}d`, rangeDef.coverageSuffix],
  ] : [
    ['Latest',   `${formatV(m.latest)}${unitSpaced}`, m.latestDate ? shortDate(m.latestDate) : ''],
    ['Baseline (90d)', `${formatV(m.baseline)}${unitSpaced}`, 'median'],
    ['7-day avg', `${formatV(m.rolling?.d7)}${unitSpaced}`, ''],
    ['30-day avg', `${formatV(m.rolling?.d30)}${unitSpaced}`, ''],
    ['Typical range', `${formatV(m.baselineP25)} – ${formatV(m.baselineP75)}${unitSpaced}`, '25th–75th percentile'],
    ['Chart samples', `${series.length}d`, rangeDef.coverageSuffix],
  ];

  if (companion && companionLabel && typeof companion.latest === 'number') {
    baseStats.push([
      `${companionLabel} (latest)`,
      `${formatV(companion.latest)}${companionUnitSpaced}`,
      companion.latestDate ? `daytime · ${shortDate(companion.latestDate)}` : 'daytime',
    ]);
    if (typeof companion.rolling?.d7 === 'number') {
      baseStats.push([
        `${companionLabel} (7d)`,
        `${formatV(companion.rolling.d7)}${companionUnitSpaced}`,
        'daytime · 7-day avg',
      ]);
    }
    if (typeof companion.rolling?.d30 === 'number' && companion.weekly && companion.weekly.length >= 2) {
      baseStats.push([
        `${companionLabel} (30d)`,
        `${formatV(companion.rolling.d30)}${companionUnitSpaced}`,
        'daytime · 30-day avg',
      ]);
    }
  } else if (companionLabel) {
    const primary = m.primarySource;
    const adapter2 = adapterById(primary);
    const sourceDisplay = adapter2?.displayName || primary || 'this source';
    const tooltip = (() => {
      if (metricId === 'hrv_rmssd' || metricId === 'hrv_sdnn') {
        if (primary === 'oura' || primary === 'whoop') {
          return `${sourceDisplay} v2 API exposes overnight HRV only. To see daytime HRV, connect Apple Health, Fitbit, or Polar (workout-tracked HRV).`;
        }
        if (primary === 'polar') return 'Polar surfaces daytime HRV from recorded workouts only — no exercise transactions in the last 90 days.';
        return 'No daytime HRV samples in the last 90 days. Apple Health and Fitbit (dailyRmssd) typically populate this.';
      }
      return 'No daytime heart-rate samples in the last 90 days. Re-sync the connected wearable.';
    })();
    baseStats.push([
      companionLabel,
      '—',
      `Not from ${sourceDisplay} · why?`,
      tooltip,
    ]);
  }

  const stats:WearableDetailStatView[]=baseStats.map(([label,val,sub,tooltip])=>({
    tooltip:tooltip?wearableEmptyText(tooltip):null,label:wearableEmptyText(label),value:val||'',sub:sub?wearableEmptyText(sub):null,
  }));

  const hasManualChartSamples = Number(opts.manualChartSampleCount || 0) > 0;
  const emptyHint:WearableDetailFeedbackView|null=opts.allZeroActivity?{kind:'zeroActivity'}
    :series.length===0&&pairedSeries.length===0&&!hasManualChartSamples
      ?manualEntries.length>0?{kind:'emptyChartWithManual',window:wearableEmptyText(rangeDef.emptyWindow),olderHint:m.primarySource==='manual'&&rangeDef.days!=null?'; switch to All to chart older manual readings':''}
        :{kind:'emptyChart',window:wearableEmptyText(rangeDef.emptyWindow)}:null;

  const connectedSources = state.importedData?.wearableSummary?.sources || {};
  const showSwapButton = Object.keys(connectedSources).length > 1 && !!adapter;
  const swapButton:WearableDetailSourceView|null=showSwapButton
    ?pairedMetric?(()=>{
      const pairedAdapter=adapterById(pairedMetric.primarySource);
      const pairedSourceName=pairedAdapter?.displayName||pairedMetric.primarySource||'Diastolic source';
      return {kind:'paired',systolic:wearableEmptyText(sourceName),diastolic:wearableEmptyText(pairedSourceName)};
    })():{kind:'single',metric:metricId,name:wearableEmptyText(adapter.displayName)}:null;

  const emfSleepHint = _buildEMFSleepHint(metricId, m);
  const ranges:WearableDetailRangeView[]=WEARABLE_DETAIL_RANGES.map(r=>({active:r.key===rangeKey,metric:metricId,range:r.key,label:wearableEmptyText(r.label)}));
  const label=wearableEmptyText(canon.label),source=wearableEmptyText(sourceName),delta=deltaStr?` · ${deltaStr} vs baseline`:'',trend=wearableEmptyText(trendWord);
  const manual=projectManualEntriesSection(metricId,manualEntries,m.primarySource);
  return renderWearableDetailView({label,subLabel,sourceName:source,delta,trend,sourceSwap:swapButton,ranges,
    emptyHint,stats,manualEntries:manual,emfHint:emfSleepHint});
}

function _buildEMFSleepHint(metricId: string, m: DetailMetricReader):WearableDetailFeedbackView|null {
  const SLEEP_METRICS = new Set(['sleep_score', 'sleep_efficiency', 'hrv_rmssd']);
  if (!SLEEP_METRICS.has(metricId)) return null;
  const sources = state.importedData?.wearableSummary?.sources;
  if (!sources || Object.keys(sources).length === 0) return null;
  const d7 = m?.rolling?.d7;
  const baseline = m?.baseline;
  const p25 = m?.baselineP25;
  if (typeof d7 !== 'number' || typeof baseline !== 'number') return null;
  const regressing = d7 < baseline && (typeof p25 !== 'number' || d7 < p25);
  if (!regressing) return null;
  const rawAssessments: unknown[] = Array.isArray(state.importedData?.emfAssessment?.assessments)
    ? state.importedData.emfAssessment.assessments
    : [];
  const assessments = rawAssessments.filter((a): a is { date: string } =>
    !!a && typeof a === 'object' && typeof (a as { date?: unknown }).date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test((a as { date: string }).date));
  if (assessments.length) {
    const latest = assessments.reduce((a, b) => (a.date > b.date ? a : b));
    const ageDays = (Date.now() - new Date(latest.date + 'T00:00:00').getTime()) / 86400000;
    if (Number.isFinite(ageDays) && ageDays < 120) return null;
  }
  return {kind:'emfHint'};
}

const _wearableRenderTokens: WeakMap<HTMLCanvasElement, string> = new WeakMap();

function renderWearableChartWhenReady(canvas: HTMLCanvasElement, canon: CanonicalWearableMetric, m: DetailMetricReader, series: readonly WearableSeriesPoint[], manualSeries: readonly ManualDetailPoint[] = []) {
  if (!hasWearableDetailChartRuntime() || !isChartDateAdapterReady()) {
    const retryToken = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    _wearableRenderTokens.set(canvas, retryToken);
    ensureChartJs().then(() => {
      const currentCanvas = document.getElementById(canvas.id);
      if (currentCanvas === canvas && canvas.isConnected && _wearableRenderTokens.get(canvas) === retryToken) {
        _wearableRenderTokens.delete(canvas);
        renderWearableChart(canvas, canon, m, series, manualSeries);
      }
    }).catch(() => {});
    return;
  }
  _wearableRenderTokens.delete(canvas);
  renderWearableChart(canvas, canon, m, series, manualSeries);
}

function renderWearableChart(canvas: HTMLCanvasElement, canon: CanonicalWearableMetric, m: DetailMetricReader, series: readonly WearableSeriesPoint[], manualSeries: readonly ManualDetailPoint[] = []) {
  if (!hasWearableDetailChartRuntime() || !isChartDateAdapterReady()) {
    ensureChartJs().then(() => {
      const currentCanvas = document.getElementById(canvas.id);
      if (currentCanvas) renderWearableChart(currentCanvas as HTMLCanvasElement, canon, m, series, manualSeries);
    }).catch(() => {});
    return;
  }
  const tc = getChartColors();
  const primaryData = series.map(p => ({ x: p.date, y: p.v }));
  const manualData = manualSeries.map(p => ({ x: p.date, y: p.v }));
  const xDates = [...series.map(p => p.date), ...manualSeries.map(p => p.date)].sort();
  const values = [...series.map(p => p.v), ...manualSeries.map(p => p.v)];
  if (values.length === 0) return;
  const hasManualOverlay = primaryData.length > 0 && manualData.length > 0;
  const baselineIsFinite = typeof m.baseline === 'number' && isFinite(m.baseline);
  const baselineValues = baselineIsFinite && xDates.length
    ? [{ x: xDates[0], y: m.baseline }, { x: xDates[xDates.length - 1], y: m.baseline }]
    : [];
  const isCumulative = CUMULATIVE_METRICS.has(canon.id);
  const todayISO = isoDay();
  const isPartialIdx = (idx: number) => isCumulative && series[idx]?.date === todayISO;
  const partialColor = tc.yellow || '#f59e0b';
  const primaryAdapter = adapterById(m.primarySource);
  const primaryLabel = primaryAdapter?.displayName || canon.label;

  const yValues = baselineIsFinite ? [...values, m.baseline] : values;
  const ymin = Math.min(...(yValues as number[]));
  const ymax = Math.max(...(yValues as number[]));
  const pad = Math.max((ymax - ymin) * 0.08, 0.5);

  const canonicalUnit = canon.unit || '';
  const unit = wearableDisplayUnit(canon.id, canonicalUnit, state.unitSystem);
  const formatV = (v: unknown) => (formatWearableMetricValue as (metricId: string, value: unknown, canonicalUnit: string, unitSystem: string) => string)(canon.id, v, canonicalUnit, state.unitSystem);
  const titleForPoint = (items: readonly ChartTitleItem[] | null | undefined) => {
    const rawX = items?.[0]?.raw?.x;
    if (typeof rawX === 'string') return shortDate(rawX);
    return items?.[0]?.label || '';
  };
  const datasets: WearableChartDataset[] = [];
  const partialMask = primaryData.map((_, i) => isPartialIdx(i));
  if (primaryData.length > 0) {
    datasets.push({
      label: primaryLabel,
      data: primaryData,
      _kind: 'primary',
      _gbPartialMask: partialMask,
      borderColor: tc.lineColor || '#60a5fa',
      backgroundColor: 'transparent',
      borderWidth: 2,
      pointRadius: partialMask.map(isPartial => isPartial ? 5 : 0),
      pointBackgroundColor: partialMask.map(isPartial => isPartial ? partialColor : 'transparent'),
      pointBorderColor: partialMask.map(isPartial => isPartial ? partialColor : 'transparent'),
      pointHoverRadius: partialMask.map(isPartial => isPartial ? 7 : 4),
      tension: 0.3,
      spanGaps: true,
      segment: {
        borderDash: (ctx) => isPartialIdx(ctx.p1DataIndex) ? [5, 4] : undefined,
        borderColor: (ctx) => isPartialIdx(ctx.p1DataIndex) ? (getChartColors().yellow || '#f59e0b') : undefined,
      },
    });
  }
  if (baselineValues.length > 0) {
    datasets.push({
      label: 'Baseline',
      data: baselineValues,
      _kind: 'baseline',
      borderColor: tc.gridColor || '#9ca3af',
      backgroundColor: 'transparent',
      borderWidth: 1,
      borderDash: [4, 4],
      pointRadius: 0,
      pointHoverRadius: 0,
      tension: 0,
    });
  }
  if (manualData.length > 0) {
    datasets.push({
      type: 'scatter',
      label: 'Manual',
      data: manualData,
      _kind: 'manual',
      borderColor: partialColor,
      backgroundColor: partialColor,
      pointRadius: 5,
      pointHoverRadius: 7,
      showLine: false,
    });
  }

  const chart = createWearableDetailChartRuntime(canvas, {
    type: 'line',
    data: { datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: hasManualOverlay ? 'nearest' : 'index', intersect: false, axis: 'x' },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: tc.tooltipBg, titleColor: tc.tooltipTitle,
          bodyColor: tc.tooltipBody, borderColor: tc.tooltipBorder, borderWidth: 1,
          callbacks: {
            title: titleForPoint,
            label: (c: ChartLabelContext) => {
              const base = `${c.dataset.label}: ${formatV(c.parsed.y)}${unit ? ' ' + unit : ''}`;
              if (c.dataset._kind === 'manual') return `${base}  (manual entry)`;
              return (c.dataset._kind === 'primary' && isPartialIdx(c.dataIndex))
                ? `${base}  (partial day · in progress)`
                : base;
            },
          },
        },
      },
      scales: {
        x: {
          type: 'time',
          time: { tooltipFormat: 'MMM d, yyyy', displayFormats: { day: 'MMM d', month: 'MMM yyyy' } },
          ticks: { source: 'auto', color: tc.tickColor, font: { size: 10 }, maxTicksLimit: 8 },
          grid: { display: false },
        },
        y: {
          min: ymin - pad, max: ymax + pad,
          ticks: {
            color: tc.tickColor,
            font: { size: 10 },
            callback: canon.id === 'weight'
              ? (value: unknown) => formatV(Number(value))
              : formatChartTickValue,
          },
          grid: { color: tc.gridColor },
        },
      },
    },
  });
  if (chart) state.chartInstances['modal'] = chart;
}

configureWearableManualDetailDeps({
  closeDetail: closeWearableDetailModalRuntime,
  openDetail: openWearableDetail,
});
