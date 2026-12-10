import type { ActiveMarker } from './data-view-types.js';
import type { ProfileNote } from '../types/app-state.js';
import type { SupplementRecord } from '../types/supplement-data.js';
import type { ChartConstructor, ChartInstance, ChartScale } from './charts-runtime.js';

type DrawingScale = Pick<ChartScale, 'getPixelForValue'> & { type?: string; min?: number; max?: number };
interface NoteDot { x: number; y: number; radius: number; note: ProfileNote }
interface SupplementBar {
  x: number; y: number; w: number; h: number; supplement: SupplementRecord; ongoing: boolean;
  periodStart: string | undefined; periodEnd: string | null | undefined;
}
interface PhaseMetadata {
  displayLabels?: Array<string | null | undefined> | undefined;
  cycleDays?: Array<number | null | undefined> | undefined;
  sources?: Array<string | null | undefined> | undefined;
}
interface ChartDataset {
  data: Array<number | null> | Array<{ x: string | undefined; y: number | null }>;
  label?: string; borderColor?: string; backgroundColor?: string; borderWidth?: number; borderDash?: number[];
  pointBackgroundColor?: string[]; pointBorderColor?: string[]; pointStyle?: string[];
  pointRadius?: number; pointHoverRadius?: number; tension?: number; fill?: boolean; spanGaps?: boolean;
  clip?: number;
  _gbPointStatuses?: string[];
}
interface SupplementBarOptions { supplements?: SupplementRecord[]; chartDates?: string[] }
interface PhaseBandOptions { phases?: Array<string | null | undefined>; chartDates?: string[]; observed?: boolean[]; cycleDays?: Array<number | null | undefined> }
interface TooltipPoint { dataset: { label?: string }; parsed: { y: number | null | undefined }; datasetIndex: number; dataIndex: number }
interface ScaleOptions { ticks?: { color?: string }; grid?: { display?: unknown; color?: string } }
// Chart.js surfaces consumed by these plugins and theme refresh, not a full library facade.
export interface DrawingChart {
  ctx: CanvasRenderingContext2D; canvas: HTMLCanvasElement;
  chartArea: ChartInstance['chartArea']; scales: { x: DrawingScale; y?: DrawingScale };
  data: { labels?: string[]; datasets?: ChartDataset[] };
  options: {
    plugins: {
      refBand?: { refMin?: number | null; refMax?: number | null } | false;
      optimalBand?: { optimalMin?: number | null; optimalMax?: number | null } | false;
      personalBaseline?: { median: number } | false;
      readingScale?: boolean;
      noteAnnotations?: { notes?: ProfileNote[]; chartDates?: string[] } | false;
      supplementBars?: SupplementBarOptions | false;
      phaseBands?: PhaseBandOptions | false;
      legend?: { labels?: { color?: string } };
      tooltip?: { backgroundColor?: string; titleColor?: string; bodyColor?: string; borderColor?: string };
    };
    scales?: { x?: ScaleOptions; y?: ScaleOptions };
  };
  _hoveredNoteDot?: NoteDot | null; _hoveredSuppBar?: SupplementBar | null;
  update(mode: string): void;
}
interface ChartEventArgs { event: { type: string; x: number; y: number }; changed?: boolean }

// charts.js — Chart.js plugins, chart creation, marker descriptions

import { state } from './state.js';
import { getStatus, formatValue, loadScriptOnce } from './utils.js';
import { canvasAlpha, getChartColors, getPhaseBadgeTheme } from './theme.js';
import { getContextOptimalEnvelope, getContextRefEnvelope, getEffectiveRange, getEffectiveRangeForDate, getEffectiveRangeLabelForDate, getPhaseRefEnvelope } from './marker-analysis.js';
import { getLabDateRangeBounds } from './lab-date-range.js';
import { baselineForDate, projectMarkerBaseline } from './marker-baseline.js';
import { resolveMarkerChartScale } from './marker-chart-scale.js';
import { getSupplementsOverlappingRange, localDateKey } from './supplement-medication-domain.js';
import {
  createChartRuntime,
  getChartConstructorRuntime,
  getChartViewportWidthRuntime,
  hasChartRuntime,
  isChartDateAdapterReadyRuntime,
  markChartDateAdapterReadyRuntime,
} from './charts-runtime.js';

const CHART_JS_SRC = '/vendor/chart.min.js';
const CHART_DATE_ADAPTER_SRC = '/vendor/chartjs-adapter-native.js';

let _chartJsLoad: Promise<ChartConstructor> | null = null;
let _chartDateAdapterLoad: Promise<ChartConstructor | null> | null = null;

/**
 * Keep the navigational y-axis compact. This changes only tick labels; marker
 * values, tooltips, exports, and model context retain their own precision.
 */
export function formatChartTickValue(value: unknown) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return String(value ?? '');
  const magnitude = Math.abs(numeric);
  const maxFractionDigits = magnitude >= 10 ? 1 : magnitude >= 1 ? 2 : 3;
  const rounded = Number(numeric.toFixed(maxFractionDigits));
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

/** Marker charts need distinct small-fraction ticks when their axis focuses. */
export function formatMarkerChartTickValue(value: unknown) {
  const numeric = Number(value), magnitude = Math.abs(numeric);
  return Number.isFinite(numeric) && magnitude > 0 && magnitude < 0.1
    ? String(Number(numeric.toPrecision(3))) : formatChartTickValue(value);
}

export function isChartDateAdapterReady() {
  return isChartDateAdapterReadyRuntime();
}

function ensureChartDateAdapter() {
  if (isChartDateAdapterReady()) return Promise.resolve(getChartConstructorRuntime());
  if (!_chartDateAdapterLoad) {
    _chartDateAdapterLoad = loadScriptOnce(CHART_DATE_ADAPTER_SRC)
      .then(() => {
        markChartDateAdapterReadyRuntime();
        return getChartConstructorRuntime();
      })
      .catch(err => {
        _chartDateAdapterLoad = null;
        throw err;
      });
  }
  return _chartDateAdapterLoad;
}

export async function ensureChartJs() {
  if (hasChartRuntime()) return ensureChartDateAdapter();
  if (!_chartJsLoad) {
    _chartJsLoad = loadScriptOnce(CHART_JS_SRC)
      .then(() => ensureChartDateAdapter())
      .then(() => {
        const ChartCtor = getChartConstructorRuntime();
        if (!ChartCtor) throw new Error('Chart.js did not initialize');
        return ChartCtor;
      });
  }
  return _chartJsLoad;
}

// Both bands share geometry; resolve colours after the original option/scale guards.
function drawRangeBand(
  chart: DrawingChart, plugin: 'refBand' | 'optimalBand',
  minKey: 'refMin' | 'optimalMin', maxKey: 'refMax' | 'optimalMax',
  dashes: number[], colors: () => { bandColor: string; borderColor: string },
) {
  const opts = chart.options.plugins[plugin] as Record<string, number | null | undefined> | false | undefined;
  if (!opts || !chart.chartArea || (opts[minKey] == null && opts[maxKey] == null)) return;
  const { ctx, chartArea: { left, right, top, bottom }, scales: { y } } = chart;
  if (!y) return;
  const { bandColor, borderColor } = colors();
  ctx.save();
  ctx.setLineDash(dashes); ctx.lineWidth = 1;
  const clamp = (pixel: number) => Math.max(top, Math.min(bottom, pixel));
  const strokeBoundary = (pixel: number) => {
    if (pixel < top || pixel > bottom) return;
    ctx.beginPath(); ctx.moveTo(left,pixel); ctx.lineTo(right,pixel); ctx.stroke();
  };
  if (opts[minKey] != null && opts[maxKey] != null) {
    const yMin = y.getPixelForValue(opts[minKey]!);
    const yMax = y.getPixelForValue(opts[maxKey]!);
    ctx.fillStyle = bandColor;
    ctx.fillRect(left, Math.min(clamp(yMin),clamp(yMax)), right-left, Math.abs(clamp(yMax)-clamp(yMin)));
    ctx.strokeStyle = borderColor;
    strokeBoundary(yMin); strokeBoundary(yMax);
  } else if (opts[minKey] != null) {
    const yMin = y.getPixelForValue(opts[minKey]!);
    ctx.fillStyle = bandColor;
    ctx.fillRect(left, top, right-left, clamp(yMin)-top);
    ctx.strokeStyle = borderColor;
    ctx.setLineDash([]); ctx.lineWidth = 1.5;
    strokeBoundary(yMin);
  } else {
    const yMax = y.getPixelForValue(opts[maxKey]!);
    ctx.fillStyle = bandColor;
    ctx.fillRect(left, clamp(yMax), right-left, bottom-clamp(yMax));
    ctx.strokeStyle = borderColor;
    ctx.setLineDash([]); ctx.lineWidth = 1.5;
    strokeBoundary(yMax);
  }
  ctx.restore();
}

export const refBandPlugin = {
  id: "refBand",
  beforeDraw(chart: DrawingChart) {
    drawRangeBand(chart, 'refBand', 'refMin', 'refMax', [4,4], () => {
      const cs = getComputedStyle(document.documentElement);
      return {
        bandColor: cs.getPropertyValue('--ref-band').trim(),
        borderColor: cs.getPropertyValue('--ref-border').trim(),
      };
    });
  }
};

export const optimalBandPlugin = {
  id: "optimalBand",
  beforeDraw(chart: DrawingChart) {
    drawRangeBand(chart, 'optimalBand', 'optimalMin', 'optimalMax', [3,3], () => {
      const tc = getChartColors();
      return { bandColor: canvasAlpha(tc.green, 0.08, "rgba(52, 211, 153, 0.06)"), borderColor: canvasAlpha(tc.green, 0.38, "rgba(52, 211, 153, 0.3)") };
    });
  }
};

/** Keep the guide behind readings and its key outside the plot's coloured bands. */
export const personalBaselinePlugin = {
  id: 'personalBaseline',
  beforeDatasetsDraw(chart: DrawingChart) {
    const baseline = chart.options.plugins.personalBaseline;
    const yScale = chart.scales.y;
    if (!baseline || !Number.isFinite(baseline.median) || !chart.chartArea || !yScale) return;
    const { left, right, top, bottom } = chart.chartArea;
    const y = yScale.getPixelForValue(baseline.median);
    if (!Number.isFinite(y) || y < top || y > bottom) return;
    const { ctx } = chart;
    const colors = getChartColors();
    ctx.save();
    ctx.lineCap = 'round';
    ctx.setLineDash([1, 5]);
    // The wider card-colour underlay separates dots from either range fill.
    for (const [color, width] of [[colors.tooltipBg, 3.5], [colors.tooltipTitle, 1.25]] as const) {
      ctx.strokeStyle = color; ctx.lineWidth = width;
      ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(right, y); ctx.stroke();
    }
    ctx.restore();
  },
  afterDraw(chart: DrawingChart) {
    const baseline = chart.options.plugins.personalBaseline;
    const focused = chart.options.plugins.readingScale;
    if ((!baseline && !focused) || !chart.chartArea) return;
    const { left, right, bottom } = chart.chartArea;
    const { ctx } = chart;
    const y = bottom + 15;
    ctx.save();
    ctx.strokeStyle = getChartColors().tooltipTitle;
    ctx.fillStyle = ctx.strokeStyle;
    ctx.font = '11px Inter, sans-serif';
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    if (baseline && Number.isFinite(baseline.median)) {
      ctx.lineWidth = 1.25; ctx.lineCap = 'round'; ctx.setLineDash([1, 5]);
      ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(left + 16, y); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillText(`Baseline ${formatValue(baseline.median)}`, left + 24, y);
    }
    if (focused) { ctx.textAlign = 'right'; ctx.fillText('Data scale', right - 2, y); }
    ctx.restore();
  },
};

const _chartMonthYearFmt = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric' });
const _chartFullDateFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const _noteDotsCache = new WeakMap<DrawingChart, { key: string; notes: unknown; chartDates: unknown; dots: NoteDot[] }>();
const _suppBarsCache = new WeakMap<DrawingChart, { key: string; supplements: unknown; chartDates: unknown; rects: SupplementBar[] }>();
const BIO_AGE_DOT_KEYS = new Set(['calculatedRatios.biologicalAge', 'calculatedRatios.phenoAge', 'calculatedRatios.bortzAge']);

function parseChartDate(dateStr: string | null | undefined): Date | null {
  if (typeof dateStr !== 'string' || !dateStr.trim()) return null;
  const trimmed = dateStr.trim();
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed + 'T00:00:00' : trimmed);
  return Number.isFinite(d.getTime()) ? d : null;
}

function formatChartDate(fmt: Intl.DateTimeFormat, dateStr: string | null | undefined): string {
  const d = parseChartDate(dateStr);
  return d ? fmt.format(d) : String(dateStr || '');
}

export const noteAnnotationPlugin = {
  id: "noteAnnotations",
  _getNoteDots(chart: DrawingChart) {
    const opts = chart.options.plugins.noteAnnotations;
    if (!opts || !opts.notes || !opts.notes.length || !chart.chartArea) return [];
    const { chartArea: { left, right, top }, scales: { x } } = chart;
    if (!x) return [];
    const chartDates = opts.chartDates || [];
    const DOT_RADIUS = getChartViewportWidthRuntime() <= 768 ? 8 : 5;
    const cacheKey = `${left}|${right}|${top}|${x.type}|${x.min}|${x.max}|${opts.notes.length}|${chartDates.length}|${DOT_RADIUS}`;
    const cached = _noteDotsCache.get(chart);
    if (cached && cached.key === cacheKey && cached.notes === opts.notes && cached.chartDates === chartDates) {
      return cached.dots;
    }
    const isTime = x.type === 'time';
    const dots: NoteDot[] = [];
    const DOT_Y = top + DOT_RADIUS + 2;
    for (const note of opts.notes) {
      let pixelX: number | undefined;
      if (isTime) {
        const d = parseChartDate(note.date);
        if (!d) continue;
        pixelX = x.getPixelForValue(d.getTime());
      } else {
        // Category scale: match label or interpolate between chartDates
        const noteDateLabel = formatChartDate(_chartMonthYearFmt, note.date);
        const idx = (chart.data.labels || []).indexOf(noteDateLabel);
        if (idx !== -1) { pixelX = x.getPixelForValue(idx); }
        else if (chartDates.length >= 2 && note.date >= chartDates[0]! && note.date <= chartDates[chartDates.length - 1]!) {
          for (let i = 0; i < chartDates.length - 1; i++) {
            if (note.date >= chartDates[i]! && note.date <= chartDates[i + 1]!) {
              const nd = parseChartDate(note.date), d0 = parseChartDate(chartDates[i]), d1 = parseChartDate(chartDates[i + 1]);
              if (nd && d0 && d1 && d1.getTime() !== d0.getTime()) {
                const frac = (nd.getTime() - d0.getTime()) / (d1.getTime() - d0.getTime());
                pixelX = x.getPixelForValue(i) + frac * (x.getPixelForValue(i + 1) - x.getPixelForValue(i));
              }
              break;
            }
          }
        }
      }
      if (pixelX == null || isNaN(pixelX) || pixelX < left || pixelX > right) continue;
      dots.push({ x: pixelX, y: DOT_Y, radius: DOT_RADIUS, note });
    }
    _noteDotsCache.set(chart, { key: cacheKey, notes: opts.notes, chartDates, dots });
    return dots;
  },
  afterDatasetsDraw(chart: DrawingChart) {
    const dots = this._getNoteDots(chart);
    if (!dots.length) return;
    const { ctx } = chart;
    const tc = getChartColors();
    const noteColor = tc.yellow || "#fbbf24";
    ctx.save();
    for (const dot of dots) {
      ctx.fillStyle = dot === chart._hoveredNoteDot
        ? canvasAlpha(noteColor, 1, "rgba(251, 191, 36, 1)")
        : canvasAlpha(noteColor, 0.72, "rgba(251, 191, 36, 0.7)");
      ctx.beginPath();
      ctx.arc(dot.x, dot.y, dot.radius, 0, Math.PI * 2);
      ctx.fill();
    }
    // Draw tooltip for hovered dot
    if (chart._hoveredNoteDot) {
      const dot = chart._hoveredNoteDot;
      const dateStr = formatChartDate(_chartFullDateFmt, dot.note.date);
      const text = dot.note.text.length > 60 ? dot.note.text.slice(0, 60) + '...' : dot.note.text;
      ctx.font = "12px Inter, sans-serif";
      const dateWidth = ctx.measureText(dateStr).width;
      const textWidth = ctx.measureText(text).width;
      const boxWidth = Math.max(dateWidth, textWidth) + 16;
      const boxHeight = 42;
      const boxPad = 8;
      // Position tooltip below the dot
      let tooltipX = dot.x - boxWidth / 2;
      let tooltipY = dot.y + dot.radius + 6;
      // Clamp to chart area
      const { left, right } = chart.chartArea;
      if (tooltipX < left) tooltipX = left;
      if (tooltipX + boxWidth > right) tooltipX = right - boxWidth;
      // Background
      ctx.fillStyle = tc.canvasTooltipBg;
      ctx.strokeStyle = canvasAlpha(noteColor, 0.6, "rgba(251, 191, 36, 0.6)");
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(tooltipX, tooltipY, boxWidth, boxHeight, 6);
      ctx.fill();
      ctx.stroke();
      // Date label (bold)
      ctx.fillStyle = noteColor;
      ctx.font = "bold 11px Inter, sans-serif";
      ctx.textAlign = "left";
      ctx.fillText(dateStr, tooltipX + boxPad, tooltipY + 15);
      // Note text
      ctx.fillStyle = tc.canvasTooltipText;
      ctx.font = "11px Inter, sans-serif";
      ctx.fillText(text, tooltipX + boxPad, tooltipY + 31);
    }
    ctx.restore();
  },
  afterEvent(chart: DrawingChart, args: ChartEventArgs) {
    const { event } = args;
    if (event.type === 'mouseout') {
      if (chart._hoveredNoteDot) {
        chart._hoveredNoteDot = null;
        chart.canvas.style.cursor = '';
        args.changed = true;
      }
      return;
    }
    if (event.type !== 'mousemove') return;
    const dots = this._getNoteDots(chart);
    let hovered: NoteDot | null = null;
    for (const dot of dots) {
      const dx = event.x - dot.x;
      const dy = event.y - dot.y;
      if (dx * dx + dy * dy <= (dot.radius + 3) * (dot.radius + 3)) {
        hovered = dot;
        break;
      }
    }
    const prev = chart._hoveredNoteDot;
    chart._hoveredNoteDot = hovered;
    if (prev !== hovered) {
      chart.canvas.style.cursor = hovered ? 'pointer' : '';
      args.changed = true;
    }
  }
};

export function getNotesForChart(chartDates: string[]) {
  if (state.noteOverlayMode === 'off') return [];
  const notes = (state.importedData.notes || []);
  if (!notes.length || !chartDates.length) return [];
  const minDate = chartDates[0]!;
  const maxDate = chartDates[chartDates.length - 1]!;
  return notes.filter(n => n.date >= minDate && n.date <= maxDate);
}

export function getSupplementsForChart(chartDates: string[]) {
  if (state.suppOverlayMode === 'off') return [];
  const supps = (state.importedData.supplements || []);
  if (!supps.length || !chartDates.length) return [];
  const minDate = chartDates[0]!;
  const maxDate = chartDates[chartDates.length - 1]!;
  return getSupplementsOverlappingRange(supps, minDate, maxDate);
}

export const supplementBarPlugin = {
  id: 'supplementBars',
  _dateToPixelX(dateStr: string | undefined, chart: DrawingChart) {
    const x = chart.scales.x;
    const { left, right } = chart.chartArea;
    if (x.type === 'time') {
      const d = parseChartDate(dateStr);
      if (!d) return NaN;
      const px = x.getPixelForValue(d.getTime());
      return Math.max(left, Math.min(right, px));
    }
    // Category scale fallback
    const chartDates = (chart.options.plugins.supplementBars as SupplementBarOptions | undefined)?.chartDates || [];
    const idx = chartDates.indexOf(dateStr as string);
    if (idx !== -1) return x.getPixelForValue(idx);
    for (let i = 0; i < chartDates.length - 1; i++) {
      if ((dateStr as string) > chartDates[i]! && (dateStr as string) < chartDates[i + 1]!) {
        const d = parseChartDate(dateStr), d0 = parseChartDate(chartDates[i]), d1 = parseChartDate(chartDates[i + 1]);
        if (!d || !d0 || !d1 || d1.getTime() === d0.getTime()) return NaN;
        const frac = (d.getTime() - d0.getTime()) / (d1.getTime() - d0.getTime());
        return x.getPixelForValue(i) + frac * (x.getPixelForValue(i + 1) - x.getPixelForValue(i));
      }
    }
    if ((dateStr as string) <= chartDates[0]!) return Math.max(left, x.getPixelForValue(0));
    return Math.min(right, x.getPixelForValue(chartDates.length - 1));
  },
  _getBarRects(chart: DrawingChart) {
    const cfg = chart.options.plugins.supplementBars;
    if (!cfg || !cfg.supplements || !cfg.supplements.length) return [];
    const { left, right, top } = chart.chartArea;
    const x = chart.scales.x;
    const today = localDateKey();
    const chartDates = (cfg as SupplementBarOptions).chartDates || [];
    const cacheKey = `${left}|${right}|${top}|${x.type}|${x.min}|${x.max}|${cfg.supplements.length}|${chartDates.length}|${today}`;
    const cached = _suppBarsCache.get(chart);
    if (cached && cached.key === cacheKey && cached.supplements === cfg.supplements && cached.chartDates === chartDates) {
      return cached.rects;
    }
    const BAR_H = 12, GAP = 2, TOP_PAD = 4;
    const rects: SupplementBar[] = [];
    cfg.supplements.forEach((s, i) => {
      const pds = (s.periods && s.periods.length > 0) ? s.periods : [{ start: s.startDate, end: s.endDate }];
      for (const p of pds) {
        const startX = this._dateToPixelX(p.start, chart);
        const endDate = p.end || today;
        const endX = this._dateToPixelX(endDate, chart);
        const clampedLeft = Math.max(startX, left);
        const clampedRight = Math.min(endX, right);
        if (clampedRight <= clampedLeft) continue;
        const y = top + TOP_PAD + i * (BAR_H + GAP);
        rects.push({
          x: clampedLeft, y, w: clampedRight - clampedLeft, h: BAR_H,
          supplement: s, ongoing: !p.end,
          periodStart: p.start, periodEnd: p.end
        });
      }
    });
    _suppBarsCache.set(chart, { key: cacheKey, supplements: cfg.supplements, chartDates, rects });
    return rects;
  },
  afterDatasetsDraw(chart: DrawingChart) {
    const rects = this._getBarRects(chart);
    if (!rects.length) return;
    const { ctx } = chart;
    const tc = getChartColors(), medBase = tc.purple || '#a78bfa', suppBase = tc.cyan || '#38bdf8';
    const barLabelColor = document.documentElement.dataset.theme === 'light' && document.documentElement.dataset.sunsetMode !== 'on' ? '#ffffff' : (tc.onAccent || 'rgba(255,255,255,0.9)');
    ctx.save();
    for (const r of rects) {
      const isMed = r.supplement.type === 'medication', base = isMed ? medBase : suppBase, alpha = isMed ? 0.78 : 0.68;
      ctx.fillStyle = canvasAlpha(base, alpha, isMed ? 'rgba(167, 139, 250, 0.7)' : 'rgba(56, 189, 248, 0.6)');
      if (r.ongoing) {
        // Gradient fade for ongoing
        const grad = ctx.createLinearGradient(r.x, 0, r.x + r.w, 0);
        const solid = canvasAlpha(base, alpha, isMed ? 'rgba(167, 139, 250, 0.7)' : 'rgba(56, 189, 248, 0.6)');
        grad.addColorStop(0, solid); grad.addColorStop(0.7, solid); grad.addColorStop(1, canvasAlpha(base, 0, 'rgba(0,0,0,0)'));
        ctx.fillStyle = grad;
      }
      ctx.beginPath();
      ctx.roundRect(r.x, r.y, r.w, r.h, 3);
      ctx.fill();
      // Label inside bar if wide enough
      const label = r.supplement.name;
      ctx.font = '10px Inter, sans-serif';
      const textW = ctx.measureText(label).width;
      if (r.w > textW + 8) {
        ctx.fillStyle = barLabelColor;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, r.x + 4, r.y + r.h / 2);
      }
    }
    // Draw tooltip for hovered bar
    if (chart._hoveredSuppBar) {
      const r = chart._hoveredSuppBar;
      const s = r.supplement;
      const fmtDate = (d: string | undefined) => formatChartDate(_chartFullDateFmt, d);
      const line1 = `${s.name}${s.dosage ? ' — ' + s.dosage : ''}`;
      const line2 = `${fmtDate(r.periodStart)} \u2192 ${r.periodEnd ? fmtDate(r.periodEnd) : 'ongoing'}`;
      const line3 = s.note ? (s.note.length > 60 ? s.note.slice(0, 57) + '...' : s.note) : null;
      ctx.font = '12px Inter, sans-serif';
      const w1 = ctx.measureText(line1).width;
      const w2 = ctx.measureText(line2).width;
      const w3 = line3 ? ctx.measureText(line3).width : 0;
      const boxW = Math.max(w1, w2, w3) + 16;
      const boxH = line3 ? 52 : 38;
      let tx = r.x + r.w / 2 - boxW / 2;
      let ty = r.y + r.h + 6;
      const { left, right } = chart.chartArea;
      if (tx < left) tx = left;
      if (tx + boxW > right) tx = right - boxW;
      const isMed = s.type === 'medication';
      const base = isMed ? medBase : suppBase;
      ctx.fillStyle = tc.canvasTooltipBg;
      ctx.strokeStyle = canvasAlpha(base, 0.65, isMed ? 'rgba(167, 139, 250, 0.6)' : 'rgba(56, 189, 248, 0.6)');
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(tx, ty, boxW, boxH, 6);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = canvasAlpha(base, 1, isMed ? 'rgba(167, 139, 250, 1)' : 'rgba(56, 189, 248, 1)');
      ctx.font = 'bold 11px Inter, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(line1, tx + 8, ty + 6);
      ctx.fillStyle = tc.canvasTooltipText;
      ctx.font = '11px Inter, sans-serif';
      ctx.fillText(line2, tx + 8, ty + 22);
      if (line3) {
        ctx.fillStyle = tc.tickColor || '#999';
        ctx.font = 'italic 10px Inter, sans-serif';
        ctx.fillText(line3, tx + 8, ty + 37);
      }
    }
    ctx.restore();
  },
  afterEvent(chart: DrawingChart, args: ChartEventArgs) {
    const { event } = args;
    if (event.type === 'mouseout') {
      if (chart._hoveredSuppBar) {
        chart._hoveredSuppBar = null;
        if (!chart._hoveredNoteDot) chart.canvas.style.cursor = '';
        args.changed = true;
      }
      return;
    }
    if (event.type !== 'mousemove') return;
    const rects = this._getBarRects(chart);
    let hovered: SupplementBar | null = null;
    for (const r of rects) {
      if (event.x >= r.x && event.x <= r.x + r.w && event.y >= r.y && event.y <= r.y + r.h) {
        hovered = r;
        break;
      }
    }
    const prev = chart._hoveredSuppBar;
    chart._hoveredSuppBar = hovered;
    if (prev !== hovered) {
      if (!chart._hoveredNoteDot) {
        chart.canvas.style.cursor = hovered ? 'pointer' : '';
      }
      args.changed = true;
    }
  }
};

// Chart.js plugin for cycle phase tags tied to actual blood-draw observations.
// Broad background columns made sparse lab dates look like continuous cycle
// coverage, so the overlay now annotates only the measured points.
export const phaseBandPlugin = {
  id: 'phaseBands',
  afterDatasetsDraw(chart: DrawingChart) {
    const cfg = chart.options.plugins.phaseBands as PhaseBandOptions | undefined;
    if (!cfg?.phases?.length || !cfg?.chartDates?.length) return;
    const { ctx, chartArea, scales: { x } } = chart;
    if (!x || !chartArea) return;
    const { top } = chartArea;
    const { colors, textColor: phaseTextColor } = getPhaseBadgeTheme();
    const phaseLetters: Record<string, string> = { menstrual: 'M', follicular: 'F', ovulatory: 'O', luteal: 'L' };
    const phases = cfg.phases;
    const chartDates = cfg.chartDates;
    const toTs = (d: string) => parseChartDate(d)?.getTime() ?? NaN;
    ctx.save();
    ctx.font = '600 9px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < phases.length; i++) {
      const phase = String(phases[i] || '').toLowerCase();
      if (!phase || !colors[phase] || !chartDates[i]! || cfg.observed?.[i] === false) continue;
      const px = x.getPixelForValue(toTs(chartDates[i]!));
      const cycleDay = Number(cfg.cycleDays?.[i]);
      const text = Number.isInteger(cycleDay) && cycleDay > 0
        ? `${phaseLetters[phase]} · D${cycleDay}`
        : phaseLetters[phase]!;
      if (!Number.isFinite(px)) continue;
      const width = Math.ceil(ctx.measureText(text).width) + 10;
      const height = 16;
      const left = Math.max(chartArea.left, Math.min(px - width / 2, chartArea.right - width));
      const y = top - height - 2;
      ctx.fillStyle = colors[phase]!;
      ctx.beginPath();
      ctx.roundRect(left, y, width, height, 8);
      ctx.fill();
      ctx.fillStyle = phaseTextColor;
      ctx.fillText(text, left + width / 2, y + height / 2 + 0.5);
    }
    ctx.restore();
  }
};

export function createLineChart(id: string, marker: ActiveMarker, dateLabels: string[], chartDates?: string[] | null, phaseLabels?: Array<string | null | undefined> | null, phaseMetadata: PhaseMetadata = {}) {
  const canvas = document.getElementById("chart-" + id);
  if (!canvas) return;
  if (!hasChartRuntime()) {
    ensureChartJs().then(() => {
      if (document.getElementById("chart-" + id)) createLineChart(id, marker, dateLabels, chartDates, phaseLabels, phaseMetadata);
    }).catch(() => {});
    return;
  }
  const tc = getChartColors();
  let dates = marker.singlePoint ? [marker.singleDateLabel || "N/A"] : dateLabels;
  let values = marker.values;
  let valid = values.filter(v => v !== null && v !== undefined);
  if (valid.length === 0) return;
  const latestIndex = marker.values.findLastIndex(value => typeof value === 'number' && Number.isFinite(value));
  const baseline = marker.singlePoint ? null : baselineForDate(marker, latestIndex, chartDates?.[latestIndex]);
  const timelineBounds = marker.singlePoint
    ? null
    : getLabDateRangeBounds(chartDates, state.dateRangeFilter);
  const useTimeScale = !!timelineBounds;
  if (useTimeScale && !isChartDateAdapterReady()) {
    ensureChartJs().then(() => {
      if (document.getElementById("chart-" + id)) createLineChart(id, marker, dateLabels, chartDates, phaseLabels, phaseMetadata);
    }).catch(() => {});
    return;
  }
  if (marker.phaseLabels) {
    phaseLabels = marker.phaseLabels.map(phase => phase?.toLowerCase() ?? null);
    phaseMetadata = { displayLabels: marker.phaseDisplayLabels, cycleDays: marker.phaseCycleDays, sources: marker.phaseSources };
  }
  // Trim leading/trailing nulls for category scale (time scale handles gaps proportionally)
  let trimOffset = 0;
  if (!useTimeScale && !marker.singlePoint && values.length > 1) {
    let first = values.findIndex(v => v !== null);
    let last = values.length - 1;
    while (last > first && values[last] === null) last--;
    if (first > 0 || last < values.length - 1) {
      trimOffset = first;
      values = values.slice(first, last + 1);
      dates = dates.slice(first, last + 1);
      if (chartDates) chartDates = chartDates.slice(first, last + 1);
      if (phaseLabels) phaseLabels = phaseLabels.slice(first, last + 1);
      phaseMetadata = {
        displayLabels: phaseMetadata.displayLabels?.slice(first, last + 1),
        cycleDays: phaseMetadata.cycleDays?.slice(first, last + 1),
        sources: phaseMetadata.sources?.slice(first, last + 1),
      };
    }
  }

  // Biological Age: add chronological age line for comparison
  const isPhenoAge = (typeof marker.storageDotKey === 'string' && BIO_AGE_DOT_KEYS.has(marker.storageDotKey))
    || !!(marker.name && (marker.name === 'Biological Age' || marker.name.startsWith('PhenoAge') || marker.name.startsWith('Bortz Age')));
  let chronoAgeValues: Array<number | null> | null = null;
  if (isPhenoAge && state.profileDob && chartDates && chartDates.length) {
    const dobDate = parseChartDate(state.profileDob);
    if (dobDate) {
      chronoAgeValues = chartDates.map(d => {
        const draw = parseChartDate(d);
        if (!draw) return null;
        const age = (draw.getTime() - dobDate.getTime()) / (365.25 * 24 * 60 * 60 * 1000);
        return age > 0 ? Math.round(age * 10) / 10 : null;
      });
    }
  }
  const allValid = [...valid, ...(chronoAgeValues?.filter(v => v !== null) || []), ...(baseline ? [baseline.median] : [])];
  const chartRange = getEffectiveRange(marker);
  const refBand = (() => {
    const phaseEnv = getPhaseRefEnvelope(marker);
    const refEnv = phaseEnv || getContextRefEnvelope(marker);
    const optEnv = getContextOptimalEnvelope(marker);
    if (state.rangeMode === 'optimal' && !phaseEnv) {
      if (marker.contextOptimalRanges) return optEnv ? { refMin: optEnv.min, refMax: optEnv.max } : { refMin: null, refMax: null };
      if (marker.optimalMin != null || marker.optimalMax != null) return { refMin: marker.optimalMin ?? null, refMax: marker.optimalMax ?? null };
    }
    if (marker.contextRefRanges && !refEnv) return { refMin: null, refMax: null };
    if (state.rangeMode === 'both') return refEnv ? { refMin: refEnv.min, refMax: refEnv.max } : { refMin: marker.refMin, refMax: marker.refMax };
    if (refEnv) return { refMin: refEnv.min, refMax: refEnv.max };
    return { refMin: chartRange.min, refMax: chartRange.max };
  })();
  const optimalBand = (() => {
    if (state.rangeMode !== 'both') return false;
    const optEnv = getContextOptimalEnvelope(marker);
    if (marker.contextOptimalRanges) return optEnv ? { optimalMin: optEnv.min, optimalMax: optEnv.max } : false;
    return marker.optimalMin != null || marker.optimalMax != null ? { optimalMin: marker.optimalMin, optimalMax: marker.optimalMax } : false;
  })();
  const axis = resolveMarkerChartScale(allValid, [refBand.refMin, refBand.refMax, ...(optimalBand ? [optimalBand.optimalMin, optimalBand.optimalMax] : [])], valid.length);
  const ptColors: string[] = []; const ptStyles: string[] = []; const ptStatuses: string[] = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === null || v === undefined) { ptColors.push("transparent"); ptStyles.push('circle'); ptStatuses.push('missing'); continue; }
    const r = getEffectiveRangeForDate(marker, i + trimOffset);
    const hasRange = r.min != null || r.max != null;
    const s = hasRange ? getStatus(v, r.min, r.max) : 'unrated';
    ptColors.push(s==="normal"?tc.green:s==="high"?tc.red:s==="low"?tc.yellow:tc.tickColor);
    ptStyles.push('circle');
    ptStatuses.push(s);
  }
  const rawDates = chartDates || [];
  const visibleRangeDates = timelineBounds ? [timelineBounds.min, timelineBounds.max] : rawDates;
  const chartNotes = marker.singlePoint ? [] : getNotesForChart(visibleRangeDates);
  const chartSupps = marker.singlePoint ? [] : getSupplementsForChart(visibleRangeDates);
  const datasets: ChartDataset[] = ([{
    data: values, borderColor: tc.lineColor, backgroundColor: tc.lineFill,
    borderWidth: 2.5, pointBackgroundColor: ptColors, pointBorderColor: ptColors,
    clip: 8, pointStyle: ptStyles, pointRadius: 6, pointHoverRadius: 8, tension: 0.3, fill: false, spanGaps: true,
    label: isPhenoAge ? 'Biological Age' : '',
    _gbPointStatuses: ptStatuses
  }]);
  if (chronoAgeValues) {
    datasets.push({
      data: chronoAgeValues, borderColor: tc.chronoLineColor, backgroundColor: "transparent",
      borderWidth: 2, borderDash: [6, 4], pointRadius: 0, pointHoverRadius: 4,
      tension: 0.3, fill: false, spanGaps: true, label: 'Chronological Age'
    });
  }
  const chartLabels = useTimeScale ? rawDates : dates;
  const xScale = useTimeScale
    ? { type: 'time',
        display: false,
        min: timelineBounds.min,
        max: timelineBounds.max,
        time: { tooltipFormat: 'MMM d, yyyy', displayFormats: { day: 'MMM d, yyyy', month: 'MMM yyyy', year: 'yyyy' } },
        // `source: 'labels'` forces a tick at every datapoint, which
        // collides at "Dec 2025 / Jan 2026" zoom levels — adjacent
        // datapoints render labels that overlap. Letting Chart.js
        // auto-pick tick positions (default `source: 'auto'`) means it
        // picks the LARGER of day/month/year that fits the available
        // width; with autoSkip + a tighter cap the labels stay legible
        // and the day-precision is still in the tooltip on hover.
        ticks: { color: tc.tickColor, font: { size: 11 }, maxTicksLimit: 6, autoSkip: true, maxRotation: 0 },
        grid: { display: false } }
    : { display: false, ticks: { color: tc.tickColor, font: { size: 11 }, maxRotation: 0, autoSkip: true }, grid: { display: false } };
  if (state.chartInstances[id]) {
    state.chartInstances[id]!.destroy();
    delete state.chartInstances[id];
  }
  state.chartInstances[id] = createChartRuntime((canvas as HTMLCanvasElement), {
    type: "line",
    data: { labels: chartLabels, datasets },
    options: { responsive:true, maintainAspectRatio:false,
      plugins: { legend:{ display: isPhenoAge && chronoAgeValues ? true : false, labels: { color: tc.legendColor, font: { size: 11 }, boxWidth: 20, padding: 10 } },
        tooltip:{ backgroundColor:tc.tooltipBg, titleColor:tc.tooltipTitle, bodyColor:tc.tooltipBody, borderColor:tc.tooltipBorder, borderWidth:1,
          callbacks:{ label:(c: TooltipPoint)=>`${c.dataset.label ? c.dataset.label + ': ' : ''}${formatValue(c.parsed.y)} ${marker.unit}`, afterLabel:(c: TooltipPoint)=> { if (c.datasetIndex !== 0) return ''; const di = c.dataIndex; const oi = di + trimOffset; const pr = getEffectiveRangeForDate(marker, oi); const phaseLabel = marker.phaseDisplayLabels?.[oi] || phaseMetadata.displayLabels?.[di] || marker.phaseLabels?.[oi] || phaseLabels?.[di]; const cycleDay = marker.phaseCycleDays?.[oi] ?? phaseMetadata.cycleDays?.[di]; const phaseSource = marker.phaseSources?.[oi] || phaseMetadata.sources?.[di]; const rangeLabel = getEffectiveRangeLabelForDate(marker, oi); const lines: string[] = []; if (phaseLabel) { const dayText = Number.isInteger(Number(cycleDay)) && Number(cycleDay) > 0 ? ` · cycle day ${cycleDay}` : ''; const sourceText = phaseSource === 'recorded' ? ' (recorded)' : phaseSource === 'predicted' ? ' (predicted)' : ''; lines.push(`Draw phase: ${phaseLabel}${dayText}${sourceText}`); } if (pr.min != null || pr.max != null) { const rMin = pr.min != null ? formatValue(pr.min) : '–'; const rMax = pr.max != null ? formatValue(pr.max) : '–'; lines.push(`${rangeLabel}: ${rMin} \u2013 ${rMax}`); } else if (marker.contextRefRanges?.[oi] || marker.contextOptimalRanges?.[oi]) { lines.push(`${rangeLabel}: not set`); } const historicalBaseline = projectMarkerBaseline(baselineForDate(marker, oi, rawDates[di]), marker.unit || '', formatValue); if (historicalBaseline) { lines.push(`Personal baseline: ${historicalBaseline.value}`); lines.push(historicalBaseline.comparison.replace('Latest', 'This result')); } return lines.join('\n'); } }},
        personalBaseline: baseline ? { median: baseline.median } : false,
        readingScale: axis.focused, refBand, optimalBand,
        noteAnnotations: chartNotes.length ? { notes: chartNotes, chartDates: visibleRangeDates } : false,
        supplementBars: chartSupps.length ? { supplements: chartSupps, chartDates: visibleRangeDates } : false,
        phaseBands: (phaseLabels && phaseLabels.some(p => p) && state.phaseOverlayMode === 'on') ? { phases: phaseLabels, chartDates: rawDates, observed: values.map(v => v != null), cycleDays: phaseMetadata.cycleDays, sources: phaseMetadata.sources } : false},
      layout: { padding: { top: (chartSupps.length ? chartSupps.length * 14 + 6 : 0) + ((phaseLabels?.some(p => p) && state.phaseOverlayMode === 'on') ? 20 : 0), bottom: baseline || axis.focused ? 26 : 0 } },
      scales: { x: xScale,
        y:{min:axis.min, max:axis.max, ticks:{color:tc.tickColor,font:{size:10},callback:formatMarkerChartTickValue}, grid:{color:tc.gridColor}}}
    },
    plugins: [phaseBandPlugin, refBandPlugin, optimalBandPlugin, personalBaselinePlugin, noteAnnotationPlugin, supplementBarPlugin]
  });
}

export {refreshChartThemeColors} from './chart-theme-refresh.js';

let _markerDescCacheRaw: string | null = null;
let _markerDescCache: Record<string, unknown> = {};

export function getMarkerDescription(markerId: string): unknown {
  const marker = state.markerRegistry[markerId];
  if (marker && marker.desc) return marker.desc;
  // Fallback to localStorage cache for custom markers
  const raw = localStorage.getItem('labcharts-marker-desc') || '{}';
  if (raw !== _markerDescCacheRaw) {
    _markerDescCacheRaw = raw;
    _markerDescCache = JSON.parse(raw) as Record<string, unknown>;
  }
  return _markerDescCache[markerId] || null;
}
