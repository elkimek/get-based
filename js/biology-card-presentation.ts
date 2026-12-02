import type {BiologyRenderScore} from './biology-score-render.js';
import type {LensDashboardToggleView} from './lens-page-shell-core.js';
import type {BiologyAIState, BiologyAISummaryView, BiologyAIAnswerView} from './biology-ai-presentation.js';
import type {BiologyMarkerSection, BiologyMethodologyView} from './biology-reading-presentation.js';
import {TONE_LABELS, resolveScoreTone, coreScoreDrivers} from './biology-score-engine.js';
import {biologyScoreColor, projectBiologyMarkerSections, projectBiologyMethodology} from './biology-reading-presentation.js';
import {projectBiologyAISummary, projectBiologyAIAnswer} from './biology-ai-presentation.js';

export interface BiologyScoreMetricView {
  value: number | null;
  historical: boolean;
  color: string;
}

export interface BiologyScoreTrendView {
  label: string;
  title: string;
  direction: 'up' | 'down' | 'flat';
}

export interface BiologyScoreDetailView {
  id: string;
  title: string;
  scope: string;
  status: string;
  trend: BiologyScoreTrendView | null;
  sentence: string;
  coverage: string;
  metric: BiologyScoreMetricView;
  membership: {label: string; kind: string} | null;
  aiSummary: BiologyAISummaryView;
  aiAnswer: BiologyAIAnswerView;
  dashboardToggle: LensDashboardToggleView | null;
  history: string;
  boundary: string;
  flags: readonly string[];
  markers: BiologyMarkerSection[];
  methodology: BiologyMethodologyView;
  ratio: {label: string; value: string; date: string} | null;
}

export type BiologyCardProps =
  | {kind: 'metric'; view: BiologyScoreMetricView}
  | {kind: 'detail'; view: BiologyScoreDetailView};

export function getScorePresentation(score: BiologyRenderScore) {
  score = score.historicalSnapshot || score;
  const historical = !Number.isFinite(score.score) && Number.isFinite(score.rawScore)
    && ['stale', 'mixed-dates'].includes(score.recencyStatus as string);
  const value = Number.isFinite(score.score) ? score.score : historical ? score.rawScore : null;
  const dates = [...new Set((score.presentationDates || (score.available || []).filter(i => i.core && !i.profileContextOnly).map(i => i.date)).filter(Boolean))].sort();
  const date = (text: string | undefined) => { const d = new Date(`${text}T00:00:00Z`); return Number.isFinite(d.getTime()) ? d.toLocaleDateString('en', { month: 'short', year: 'numeric', timeZone: 'UTC' }) : ''; };
  const period = dates.length ? dates[0] === dates.at(-1) ? date(dates[0]) : `${date(dates[0])} – ${date(dates.at(-1))}` : '';
  const tone = historical ? score.attention && value! >= 70 ? 'strained' : resolveScoreTone(value) : score.tone;
  const status = historical ? score.recencyStatus === 'mixed-dates' ? 'Mixed-date estimate' : 'Historical score'
    : value == null ? 'Needs markers or context' : score.coverage < 1 ? 'Partial panel' : TONE_LABELS[tone as keyof typeof TONE_LABELS] || 'Range fit';
  return { value, historical, period, tone, status };
}

function formatShortMonth(dateText: string | undefined): string {
  const d = new Date(`${dateText}T00:00:00Z`);
  return Number.isFinite(d.getTime()) ? d.toLocaleDateString('en', { month: 'short', year: 'numeric', timeZone: 'UTC' }) : String(dateText || '');
}

export function formatScoreTrend(score: BiologyRenderScore): BiologyScoreTrendView | null {
  const trend = score.scoreTrend;
  if (!trend || !Number.isFinite(trend.delta) || !Number.isFinite(trend.previousScore)) return null;
  const direction: BiologyScoreTrendView['direction'] = trend.delta > 0 ? 'up' : trend.delta < 0 ? 'down' : 'flat';
  const label = trend.delta > 0 ? `↑ +${trend.delta}` : trend.delta < 0 ? `↓ −${Math.abs(trend.delta)}` : '→ 0';
  const when = formatShortMonth(trend.previousDate);
  return { label, direction, title: `Previous draw (${when}): ${trend.previousScore}/100` };
}

function formatScoreDriver(item: BiologyRenderScore['available'][number]): string {
  const val = item.displayValue ? `${item.displayValue}${item.unit ? ` ${item.unit}` : ''}` : '';
  let qualifier = '';
  if (item.referenceDirection) {
    qualifier = `${item.referenceDirection} ref`;
  } else if (item.range?.max != null && typeof item.value === 'number' && Number.isFinite(item.value) && item.value > item.range.max) {
    qualifier = 'above optimal';
  } else if (item.range?.min != null && typeof item.value === 'number' && Number.isFinite(item.value) && item.value < item.range.min) {
    qualifier = 'below optimal';
  } else if (Number.isFinite(item.partial) && !/\/100$/.test(val)) {
    qualifier = `${Math.round(item.partial!)}/100`;
  }
  return `${item.label}${val ? ` ${val}` : ''}${qualifier ? ` (${qualifier})` : ''}`;
}

export function biologyScoreSentence(score: BiologyRenderScore) {
  const presentation = getScorePresentation(score);
  if (presentation.historical) return presentation.period;
  if (!Number.isFinite(score.score)) return score.panelLabel ? `Complete the ${score.panelLabel.toLowerCase()} to score this route.` : 'Review the core markers and collection context in Details.';
  if (score.patternLabel) return `${score.patternLabel}; review details and clinical context.`;
  const alertedCore = score.available
    .filter(i => i.core && !i.profileContextOnly && i.referenceDirection)
    .sort((a, b) => (a.partial ?? 100) - (b.partial ?? 100));
  const subOptimalCore = coreScoreDrivers(score)
    .map(entry => entry.item)
    .filter(item => Number.isFinite(item.partial) && item.partial! < 100);
  const topDrivers: Array<BiologyRenderScore['available'][number]> = [];
  const seen = new Set<string>();
  for (const item of [...alertedCore, ...subOptimalCore]) {
    if (seen.has(item.key)) continue;
    seen.add(item.key);
    topDrivers.push(item);
    if (topDrivers.length >= 2) break;
  }
  if (topDrivers.length) return `${topDrivers.map(formatScoreDriver).join('; ')}.`;
  if (score.scoreConfidenceWarning) return score.coverage < 1 ? 'The core panel is incomplete; check the missing inputs in Details.' : 'Collection or profile context limits interpretation; check Details.';
  const optionalAlerted = score.available.find(i => !i.core && !i.profileContextOnly && i.referenceDirection);
  if (optionalAlerted) return `Core markers fit optimal targets; optional ${formatScoreDriver(optionalAlerted)}.`;
  return 'Core markers align with optimal targets.';
}

export function projectBiologyScoreMetric(score: BiologyRenderScore): BiologyScoreMetricView {
  const {value, tone, historical} = getScorePresentation(score);
  return {value: value ?? null, historical, color: biologyScoreColor(value, tone)};
}
export function projectBiologyScoreDetail(
  score: BiologyRenderScore,
  ai: BiologyAIState,
  dashboardToggle: LensDashboardToggleView | null = null,
): BiologyScoreDetailView {
  const presentation = getScorePresentation(score);
  const membership = score.overviewMembership;
  return {
    id: score.id,
    title: String(score.title ?? ''),
    scope: String(score.panelLabel || score.scopeLabel || ''),
    status: presentation.status,
    trend: presentation.historical ? null : formatScoreTrend(score),
    sentence: biologyScoreSentence(score),
    coverage: `${score.coreCovered ?? 0}/${score.coreTotal ?? 0} core · ${score.optionalAvailable ?? 0} additional${score.evidence === 'experimental' ? ' · Exploratory' : ''}`,
    metric: projectBiologyScoreMetric(score),
    membership: membership ? {
      label: membership.label,
      kind: membership.optional ? 'optional' : membership.included ? 'included' : 'excluded',
    } : null,
    aiSummary: projectBiologyAISummary(score, ai),
    aiAnswer: projectBiologyAIAnswer(score, ai),
    dashboardToggle,
    history: presentation.historical
      ? `${presentation.status} · ${presentation.period}. ${score.recencyMessage || 'Not a current, simultaneous panel.'}`
      : '',
    boundary: String(score.boundary || ''),
    flags: score.flags || [],
    markers: projectBiologyMarkerSections(score),
    methodology: projectBiologyMethodology(score),
    ratio: score.descriptiveRatio ? {
      label: String(score.descriptiveRatio.label ?? ''),
      value: String(score.descriptiveRatio.value ?? ''),
      date: String(score.descriptiveRatio.date ?? ''),
    } : null,
  };
}
