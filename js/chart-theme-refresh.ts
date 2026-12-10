// Updating resident chart colors does not load chart creation or plugins.
import {state} from './state.js';
import {getChartColors, getCorrelationSeriesColors} from './theme.js';
import type {DrawingChart} from './charts.js';
type ChartColors = ReturnType<typeof getChartColors>;

interface ThemeableScale {
  ticks?: { color?: string };
  grid?: { display?: boolean; color?: string };
  title?: { color?: string };
}

interface ThemeableDataset {
  label?: string;
  type?: string;
  borderColor?: unknown;
  backgroundColor?: unknown;
  pointBackgroundColor?: unknown;
  pointBorderColor?: unknown;
  _kind?: string;
  _gbPointStatuses?: unknown[];
  _gbBarStatuses?: unknown[];
  _gbPartialMask?: boolean[];
  _gbRefLine?: boolean;
  _gbSeriesIndex?: number;
}

function getStatusChartColor(status: unknown, tc: ChartColors) {
  if (status === 'normal') return tc.green;
  if (status === 'high') return tc.red;
  if (status === 'low') return tc.yellow;
  if (status === 'unrated') return tc.tickColor;
  return 'transparent';
}

function isSunsetSurface() {
  return typeof document !== 'undefined' && document.documentElement.dataset.sunsetMode === 'on';
}

function applyChartThemeColors(chart: DrawingChart, tc: ChartColors, correlationColors: readonly string[]) {
  const plugins = (chart.options?.plugins || {}) as {
    legend?: { display?: boolean; labels?: { color?: string } };
    tooltip?: { backgroundColor?: string; titleColor?: string; bodyColor?: string; borderColor?: string };
  };
  if (plugins.legend) {
    if (plugins.legend.labels) plugins.legend.labels.color = tc.legendColor;
    else if (plugins.legend.display) plugins.legend.labels = { color: tc.legendColor };
  }
  if (plugins.tooltip) {
    plugins.tooltip.backgroundColor = tc.tooltipBg;
    plugins.tooltip.titleColor = tc.tooltipTitle;
    plugins.tooltip.bodyColor = tc.tooltipBody;
    plugins.tooltip.borderColor = tc.tooltipBorder;
  }

  const scales = (chart.options?.scales || {}) as Record<string, ThemeableScale | undefined>;
  for (const scale of Object.values(scales)) {
    if (!scale) continue;
    if (scale.ticks) scale.ticks.color = tc.tickColor;
    if (scale.grid && scale.grid.display !== false) scale.grid.color = tc.gridColor;
    if (scale.title) scale.title.color = tc.tickColor;
  }

  const datasets = (chart.data?.datasets || []) as ThemeableDataset[];
  let handledSpecialDatasets = false;

  for (const dataset of datasets) {
    if (Array.isArray(dataset._gbBarStatuses)) {
      handledSpecialDatasets = true;
      const borderColors = dataset._gbBarStatuses.map(status => getStatusChartColor(status, tc));
      dataset.borderColor = borderColors;
      dataset.backgroundColor = borderColors.map(color => color.startsWith('#') && color.length === 7 ? `${color}99` : color);
    } else if (dataset._gbRefLine) {
      handledSpecialDatasets = true;
      dataset.borderColor = tc.lineColor.startsWith('#') && tc.lineColor.length === 7 ? `${tc.lineColor}80` : tc.lineColor;
    } else if (typeof dataset._gbSeriesIndex === 'number') {
      handledSpecialDatasets = true;
      const seriesColor = correlationColors[dataset._gbSeriesIndex % correlationColors.length]!;
      dataset.borderColor = seriesColor;
      dataset.backgroundColor = seriesColor;
    } else if (dataset._kind === 'primary' || dataset._kind === 'baseline' || dataset._kind === 'manual') {
      handledSpecialDatasets = true;
      if (dataset._kind === 'primary') {
        if (typeof dataset.label === 'string' && dataset.label.startsWith('Diastolic')) {
          dataset.borderColor = isSunsetSurface() ? (tc.orange || '#ff7a1a') : (tc.purple || '#a78bfa');
        } else {
          dataset.borderColor = tc.lineColor;
        }
        if (Array.isArray(dataset._gbPartialMask)) {
          const partialColor = tc.yellow || '#f59e0b';
          const partialColors = dataset._gbPartialMask.map(isPartial => isPartial ? partialColor : 'transparent');
          dataset.pointBackgroundColor = partialColors;
          dataset.pointBorderColor = partialColors;
        }
      } else if (dataset._kind === 'baseline') {
        if (dataset.label === 'Systolic baseline') dataset.borderColor = tc.lineColor;
        else if (dataset.label === 'Diastolic baseline') dataset.borderColor = isSunsetSurface() ? (tc.orange || '#ff7a1a') : (tc.purple || '#a78bfa');
        else dataset.borderColor = tc.gridColor;
      } else if (dataset._kind === 'manual') {
        const manualColor = dataset.label === 'Manual diastolic'
          ? (tc.red || '#f43f5e')
          : (tc.yellow || '#f59e0b');
        dataset.borderColor = manualColor;
        dataset.backgroundColor = manualColor;
      }
    }
    if (dataset.label === 'Chronological Age') dataset.borderColor = tc.chronoLineColor;
  }

  if (!handledSpecialDatasets) {
    const primary = datasets[0];
    if (primary && primary.type !== 'bar' && primary.type !== 'scatter' && !Array.isArray(primary.backgroundColor)) {
      primary.borderColor = tc.lineColor;
      primary.backgroundColor = tc.lineFill;
      if (Array.isArray(primary._gbPointStatuses)) {
        const pointColors = primary._gbPointStatuses.map(status => getStatusChartColor(status, tc));
        primary.pointBackgroundColor = pointColors;
        primary.pointBorderColor = pointColors;
      }
    }
  }
  chart.update('none');
}

function refreshCorrelationSeriesPills(correlationColors: readonly string[]) {
  if (typeof document === 'undefined') return;
  const pills = document.querySelectorAll<HTMLElement>('[data-corr-series]');
  pills.forEach((pill, index) => {
    const color = correlationColors[index % correlationColors.length];
    if (!color) return;
    const swatch = pill.querySelector<HTMLElement>('i');
    if (swatch) swatch.style.borderColor = color;
  });
}

let chartThemeRefreshToken = 0;

export function refreshChartThemeColors(options: { batchSize?: number } = {}) {
  const correlationColors = getCorrelationSeriesColors();
  refreshCorrelationSeriesPills(correlationColors);
  const charts = Object.values(state.chartInstances).filter(Boolean) as DrawingChart[];
  if (!charts.length) return;
  const tc = getChartColors();
  const batchSize = Number.isFinite(options.batchSize)
    ? Math.max(1, Math.floor(options.batchSize!))
    : charts.length;
  const token = ++chartThemeRefreshToken;
  let index = 0;
  const runBatch = () => {
    if (token !== chartThemeRefreshToken) return;
    const end = Math.min(index + batchSize, charts.length);
    for (; index < end; index++) applyChartThemeColors(charts[index]!, tc, correlationColors);
    if (index < charts.length) setTimeout(runBatch, 0);
  };
  runBatch();
}
