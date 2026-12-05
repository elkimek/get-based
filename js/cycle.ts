/// <reference lib="es2023.array" />
import type { ActiveData } from './data-view-types.js';
import type { CyclePhase, RecordedDrawPhase } from './cycle-draw-phases.js';
import type { ProfileData } from '../types/app-state.js';

// Persisted scalars remain opaque: the original readers coerce them at use sites.
interface CyclePeriodInput {
  endDateKnown?: boolean; flowKnown?: boolean;
  startDate: string; endDate?: string | null; flow?: string | null;
  symptoms?: string[] | null; confidence?: unknown; source?: unknown; notes?: unknown;
}
interface CycleProfileInput {
  periods?: CyclePeriodInput[] | null;
  cycleLength?: unknown; periodLength?: unknown; cycleStatus?: unknown;
  regularity?: unknown; flow?: unknown; contraceptive?: unknown; conditions?: unknown;
}
interface PredictedCyclePhase {
  cycleDay: number; phase: CyclePhase; phaseName: string;
  confidence: unknown; basedOnStartDate: string; source: unknown;
}
type BloodDrawPhase = RecordedDrawPhase | (PredictedCyclePhase & { phaseDetailName: string });
interface CycleIronAlert {
  marker: string | null; severity: 'critical' | 'warning' | 'info'; message: string;
  value?: number; unit?: string | undefined;
}
interface CycleDisplayAlert { kind?: string; severity: string; title: string; message: string }
export interface CycleDisplayOptions { variant?: string; showHeader?: boolean }

import { getErrorMessage } from './caught-error.js';
import { invalidateLabContextCache } from './lab-context-settings.js';
import { state } from './state.js';
import { PERIOD_SYMPTOMS } from './constants.js';
import { showNotification, showConfirmDialog, linearRegression } from './utils.js';
import { saveImportedData } from './data.js';
import { openModalOverlay } from './modal-lifecycle.js';
import { startCycleTour } from './tour.js';
import {
  calculateCycleStats,
  createCyclePeriod,
  diffCycleDays,
  isActiveCycleStatus,
  isHormonalContraception,
  isNaturalRegularCycle,
  recentCyclePeriods,
  safeCycleISODate,
  upgradeMenstrualCycleProfile,
} from './cycle-summary.js';
import { clearCycleProfileData, getCycleImportSummarySectionView } from './cycle-import-runtime.js';
import { recordContextCardChangeRuntime } from './context-cards-runtime.js';
import { closeCycleModalRuntime, configureCycleAnalysisBridge, isCycleStylesheetLoaded, loadCycleStylesheetForAction, navigateCycleViewRuntime } from './cycle-runtime.js';
import { computeCyclePhase, getRecordedDrawPhaseForDate, isNonCyclingOrHormonalContext } from './cycle-draw-phases.js';
import {bodyMeasurementRecords} from './body-measurement-model.js';
import {bodyMeasurementTiming} from './body-measurement-cycle.js';
import {isoDay} from './wearable-adapters.js';
import { projectCycleEditorPresentation } from './cycle-editor-presentation.js';
import { cycleEditorModalClasses } from './cycle-editor-classes.js';
import { renderHTML as renderCycleEditorPresentation } from './components/CycleEditorPresentation.svelte.html.js';
import { projectCycleOverviewPresentation } from './cycle-overview-presentation.js';
import type { CycleOverviewPresentationInput, CycleOverviewPhaseView, CycleOverviewPeriodView, CycleOverviewAlertView } from './cycle-overview-presentation.js';
import { renderHTML as renderCycleOverviewPresentation } from './components/CycleOverviewPresentation.svelte.html.js';
const appWindow = (
  typeof window !== 'undefined' ? window : {}
) as Window & typeof globalThis & { __cycleDelegatesBound?: boolean };
function closeCycleModal() {
  cycleEditorRenderToken += 1;
  closeCycleModalRuntime();
}
function navigateCycleView(category: string) { navigateCycleViewRuntime(category); }
function closestCycleElement(target: EventTarget | null, selector: string) {
  if (!(target instanceof Element)) return null;
  const el = target.closest(selector);
  return el instanceof HTMLElement ? el : null;
}
function handleCycleClick(event: MouseEvent) {
  const actionEl = closestCycleElement(event.target, '[data-cycle-action]');
  if (!actionEl) return;
  switch (actionEl.dataset.cycleAction || '') {
    case 'close':
      closeCycleModal();
      break;
    case 'delete-period':
      deletePeriodEntry(actionEl.dataset.cycleStartDate || '');
      break;
    case 'toggle-symptom':
      toggleCycleSymptomTag(actionEl);
      break;
    case 'add-period':
      addPeriodEntry();
      break;
    case 'clear':
      clearMenstrualCycle();
      break;
    case 'save':
      saveMenstrualCycle();
      break;
    case 'start-tour':
      startCycleTour(false);
      break;
    case 'open-editor':
      openMenstrualCycleEditor();
      break;
    default:
      break;
  }
}
function handleCycleChange(event: Event) {
  const actionEl = closestCycleElement(event.target, '[data-cycle-action="toggle-fields"]');
  if (!actionEl) return;
  _toggleCycleEditorFields();
}
function initCycleActionDelegates() {
  if (appWindow.__cycleDelegatesBound || typeof document === 'undefined') return;
  appWindow.__cycleDelegatesBound = true;
  document.addEventListener('click', handleCycleClick);
  document.addEventListener('change', handleCycleChange);
}
initCycleActionDelegates();
export { calculateCycleStats };
function getFormField(id: string | null | undefined) {
  if (!id) return null;
  const el = document.getElementById(id);
  if (
    el instanceof HTMLInputElement ||
    el instanceof HTMLSelectElement ||
    el instanceof HTMLTextAreaElement
  ) {
    return el;
  }
  return null;
}
function getFieldValue(id: string) {
  return getFormField(id)?.value || '';
}
function isHTMLElement(el: Element): el is HTMLElement {
  return el instanceof HTMLElement;
}
function fmtCycleDate(dateStr: string | null | undefined, opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }) {
  if (!dateStr) return 'No date';
  const valid = safeCycleISODate(dateStr);
  if (!valid) return 'Invalid date';
  return new Date(valid + 'T00:00:00Z').toLocaleDateString('en-US', { ...opts, timeZone: 'UTC' });
}
function flowClass(flow: unknown) {
  if (flow === 'heavy') return 'severity-major';
  if (flow === 'light') return 'severity-minor';
  return 'severity-mild';
}
function localIsoDate(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
function addUtcDays(iso: string, days: number) {
  const valid = safeCycleISODate(iso);
  if (!valid || !Number.isFinite(days)) return '';
  return new Date(Date.parse(valid + 'T00:00:00Z') + Math.round(days) * 86400000).toISOString().slice(0, 10);
}
export function getCyclePhase(dateStr: string, mc: CycleProfileInput | null | undefined): PredictedCyclePhase | null {
  return computeCyclePhase(dateStr, mc);
}
export function getNextBestDrawDate(mc: CycleProfileInput | null | undefined) {
  if (!mc || !mc.periods || mc.periods.length === 0) return null;
  if (mc.cycleStatus && mc.cycleStatus !== 'regular') return null;
  if (isHormonalContraception(mc.contraceptive)) return null;
  if (mc.regularity === 'very_irregular') return null;
  const observed = mc.periods
    .filter(p => p && safeCycleISODate(p.startDate) && p.source !== 'predicted' && p.confidence !== 'predicted')
    .sort((a, b) => b.startDate.localeCompare(a.startDate));
  if (observed.length === 0) return null;
  const rawCycleLen = Number(mc.cycleLength);
  const cycleLen = Number.isFinite(rawCycleLen) && rawCycleLen >= 10 && rawCycleLen <= 120
    ? Math.round(rawCycleLen)
    : 28;
  const todayIso = localIsoDate();
  const latestStart = observed[0]!.startDate;
  const daysSinceLast = diffCycleDays(latestStart, todayIso);
  if (daysSinceLast == null || daysSinceLast > cycleLen * 3) return null;
  const elapsedCycles = daysSinceLast >= 0 ? Math.floor(daysSinceLast / cycleLen) : 0;
  let currentPeriodStart = addUtcDays(latestStart, elapsedCycles * cycleLen);
  if (!currentPeriodStart) return null;
  const currentDrawStart = addUtcDays(currentPeriodStart, 2);
  const currentDrawEnd = addUtcDays(currentPeriodStart, 4);
  const fmt = (iso: string) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  if (todayIso >= currentDrawStart && todayIso <= currentDrawEnd) {
    const dayInCycle = (diffCycleDays(currentPeriodStart, todayIso) ?? 0) + 1;
    return {
      startDate: currentDrawStart,
      endDate: currentDrawEnd,
      description: `Now is ideal! Today is day ${dayInCycle} (early follicular)`
    };
  }
  if (todayIso > currentDrawEnd) {
    currentPeriodStart = addUtcDays(currentPeriodStart, cycleLen);
  }
  const drawStart = addUtcDays(currentPeriodStart, 2);
  const drawEnd = addUtcDays(currentPeriodStart, 4);
  return {
    startDate: drawStart,
    endDate: drawEnd,
    description: `~${fmt(drawStart)}-${fmt(drawEnd)} (days 3-5, early follicular)`
  };
}

export function getBloodDrawPhases(
  mc: CycleProfileInput | null | undefined,
  dates: readonly string[] | null | undefined,
  entryContextByDate: Record<string, Record<string, unknown>> = {},
  labCollections?: Record<string, Record<string, { context?: Record<string, unknown> }>>,
  options?: { allowPredicted?: boolean },
) {
  if (!dates) return {};
  const allowPredicted = options?.allowPredicted !== false;
  const phases: Record<string, BloodDrawPhase> = {};
  for (const d of dates) {
    const drawCtx = entryContextByDate[d];
    if (isNonCyclingOrHormonalContext(drawCtx)) continue;
    const recordedPhase = getRecordedDrawPhaseForDate(drawCtx, labCollections?.[d]);
    if (recordedPhase) {
      if (recordedPhase.source === 'recorded' || allowPredicted) {
        phases[d] = recordedPhase;
      }
      continue;
    }
    if (!allowPredicted) continue;
    const p = mc ? getCyclePhase(d, mc) : null;
    if (p) phases[d] = { ...p, phaseDetailName: p.phaseName, source: 'predicted' };
  }
  return phases;
}

export function detectPerimenopausePattern(mc: CycleProfileInput | null | undefined, dob: string | null | undefined) {
  if (!mc?.periods || mc.periods.length < 4 || !dob) return null;
  if (!isActiveCycleStatus(mc.cycleStatus) || isHormonalContraception(mc.contraceptive)) return null;
  const validDob = safeCycleISODate(dob);
  if (!validDob) return null;
  const age = (Date.now() - Date.parse(validDob + 'T00:00:00Z')) / (365.25 * 24 * 60 * 60 * 1000);
  if (!Number.isFinite(age) || age < 35) return null;

  const sorted = mc.periods
    .filter(p => p && safeCycleISODate(p.startDate) && p.source !== 'predicted' && p.confidence !== 'predicted')
    .sort((a, b) => a.startDate.localeCompare(b.startDate));
  if (sorted.length < 4) return null;
  const intervals: number[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const days = diffCycleDays(sorted[i - 1]!.startDate, sorted[i]!.startDate);
    if (days == null || days < 10 || days > 120) continue;
    intervals.push(days);
  }
  if (intervals.length < 2) return null;

  const indicators: string[] = [];

  // 1. Lengthening trend: positive slope on cycle lengths
  if (intervals.length >= 3) {
    const reg = linearRegression(intervals);
    if (reg.slope > 0.5 && reg.r2 > 0.3) {
      indicators.push('lengthening cycles');
    }
  }

  // 2. Increasing variability: stdev of second half > first half
  const mid = Math.floor(intervals.length / 2);
  const firstHalf = intervals.slice(0, mid);
  const secondHalf = intervals.slice(mid);
  const stdev = (arr: number[]) => { const m = arr.reduce((a, b) => a + b, 0) / arr.length; return Math.sqrt(arr.reduce((s, v) => s + (v - m) ** 2, 0) / arr.length); };
  if (secondHalf.length >= 2 && firstHalf.length >= 2) {
    if (stdev(secondHalf) > stdev(firstHalf) * 1.5) {
      indicators.push('increasing variability');
    }
  }

  // 3. Any cycle > 38 days (classic perimenopause marker)
  if (intervals.some(i => i > 38)) {
    indicators.push('cycles >38 days');
  }

  // 4. Heavy flow increase
  const recentPeriods = sorted.slice(-4);
  const heavyCount = recentPeriods.filter(p => p.flow === 'heavy').length;
  if (heavyCount >= 3) {
    indicators.push('predominantly heavy flow');
  }

  // 5. Perimenopause-specific symptoms in recent entries
  const recentSymptoms = sorted.slice(-6).flatMap(p => p.symptoms || []);
  const periSymptoms = ['Hot flashes', 'Night sweats'];
  if (periSymptoms.some(s => recentSymptoms.includes(s))) {
    indicators.push('vasomotor symptoms (hot flashes/night sweats)');
  }

  // 6. Cycle skipping — gap > 1.5× average cycle length suggests missed period
  if (intervals.length >= 3) {
    const avgInterval = intervals.reduce((a, b) => a + b, 0) / intervals.length;
    const skippedCount = intervals.filter(i => i > avgInterval * 1.5).length;
    if (skippedCount >= 1) {
      indicators.push('possible skipped cycles');
    }
  }

  // Need 2+ indicators to flag
  if (indicators.length < 2) return null;

  return {
    indicators,
    age: Math.floor(age),
    message: `Possible perimenopause pattern detected (age ${Math.floor(age)}): ${indicators.join(', ')}. Consider discussing with your healthcare provider.`
  };
}

export function detectCycleIronAlerts(mc: CycleProfileInput | null | undefined, data: Pick<ActiveData, 'categories'>) {
  if (!mc?.periods?.length) return [];
  if (!isActiveCycleStatus(mc.cycleStatus)) return [];
  const alerts: CycleIronAlert[] = [];

  // Check if any recent periods (within 180 days) are heavy flow
  const todayIso = localIsoDate();
  const sorted = mc.periods
    .filter(p => p && safeCycleISODate(p.startDate) && p.source !== 'predicted' && p.confidence !== 'predicted')
    .sort((a, b) => b.startDate.localeCompare(a.startDate));
  const recentHeavy = sorted.slice(0, 3).filter(p => {
    if (p.flow !== 'heavy') return false;
    const ageDays = diffCycleDays(p.startDate, todayIso);
    return ageDays != null && ageDays >= -1 && ageDays <= 180;
  });
  if (recentHeavy.length === 0) return [];

  // Check iron-related markers (preserve hematology lookup order, then canonical iron & custom categories)
  const ironMarkers = [
    { cat: 'hematology', altCat: 'iron', key: 'ferritin', label: 'Ferritin' },
    { cat: 'hematology', altCat: null, key: 'hemoglobin', label: 'Hemoglobin' },
    { cat: 'hematology', altCat: 'iron', key: 'iron', label: 'Iron' }
  ];
  const findIronMarker = (cat: string, altCat: string | null, key: string) => {
    const direct = data.categories[cat]?.markers[key] || (altCat ? data.categories[altCat]?.markers[key] : undefined);
    if (direct) return direct;
    for (const category of Object.values(data.categories)) {
      if (category?.markers?.[key]) return category.markers[key];
    }
    return null;
  };

  for (const im of ironMarkers) {
    const marker = findIronMarker(im.cat, im.altCat, im.key);
    if (!marker) continue;
    const latestIdx = marker.values.findLastIndex(v => v !== null);
    if (latestIdx === -1) continue;
    const v = marker.values[latestIdx] as number;
    const r = { min: marker.refMin, max: marker.refMax };
    if (r.min == null) continue;

    // Alert if low or in bottom 25% of range (when upper bound exists)
    const threshold = r.max != null && r.max > r.min ? r.min + (r.max - r.min) * 0.25 : r.min;
    const isBelowMin = v < r.min;
    if (isBelowMin || (r.max != null && r.max > r.min && v <= threshold)) {
      const severity = isBelowMin ? 'critical' : 'warning';
      const unitText = marker.unit ? ` ${marker.unit}` : '';
      alerts.push({
        marker: im.label,
        value: v,
        unit: marker.unit,
        severity,
        message: isBelowMin
          ? `${im.label} is below range (${v}${unitText}) with recent heavy flow \u2014 discuss iron supplementation with your provider`
          : `${im.label} is in the low range (${v}${unitText}) with recent heavy flow \u2014 monitor closely`
      });
    }
  }

  // Alert if iron markers are missing entirely with heavy flow
  const hasAnyIron = ironMarkers.some(im => {
    const m = findIronMarker(im.cat, im.altCat, im.key);
    return m && m.values.some(v => v !== null);
  });
  if (!hasAnyIron && recentHeavy.length >= 2) {
    alerts.push({
      marker: null,
      severity: 'info',
      message: 'Heavy menstrual flow detected but no iron panel on file \u2014 consider testing ferritin, hemoglobin, and iron'
    });
  }

  return alerts;
}

let cycleEditorRenderToken = 0;

function captureCycleEditorSession() {
  const savedProfile = state.currentProfile;
  const savedData = state.importedData;
  const token = cycleEditorRenderToken;
  const modal = typeof document !== 'undefined' ? document.getElementById('detail-modal') : null;
  const overlay = typeof document !== 'undefined' ? document.getElementById('modal-overlay') : null;
  const overlayWasShown = Boolean(overlay && overlay.classList.contains('show'));
  const isCurrentProfile = () => state.currentProfile === savedProfile && state.importedData === savedData;
  const isCurrentEditor = () => {
    if (!isCurrentProfile() || cycleEditorRenderToken !== token) return false;
    if (!modal || !modal.classList.contains('cycle-modal') || !modal.querySelector('#mc-cycle-status')) return false;
    if (overlay && (overlay.classList.contains('hidden') || (overlayWasShown && !overlay.classList.contains('show')))) return false;
    return true;
  };
  return { savedProfile, savedData, isCurrentProfile, isCurrentEditor };
}

export function openMenstrualCycleEditor(): void | false | Promise<void | false> {
  if (typeof document !== 'undefined' && document.querySelector('[data-cycle-stylesheet-anchor]') && !isCycleStylesheetLoaded()) {
    return loadCycleStylesheetForAction().then(function openCycleEditorAfterStylesheet(loaded) { return loaded ? openMenstrualCycleEditor() : false; });
  }
  const modal = document.getElementById("detail-modal");
  const overlay = document.getElementById("modal-overlay");
  if (!(modal instanceof HTMLElement)) return false;
  cycleEditorRenderToken += 1;
  const mc = (state.importedData!.menstrualCycle || {}) as CycleProfileInput;
  const periods = (mc.periods || []).slice().sort(function newestCyclePeriodFirst(a, b) { return b.startDate.localeCompare(a.startDate); });
  const stats = calculateCycleStats(mc.periods);
  const activeCycle = isActiveCycleStatus(mc.cycleStatus);
  modal.className = cycleEditorModalClasses();
  const coverage = getCycleImportSummarySectionView(mc);
  const periodViews = periods.map(p => ({
    startDate: p.startDate,
    dateLabel: `${fmtCycleDate(p.startDate, { month: 'short', day: 'numeric', year: 'numeric' })} - ${p.endDateKnown === false ? 'end not reported' : fmtCycleDate(p.endDate, { month: 'short', day: 'numeric', year: 'numeric' })}`,
    deleteAriaLabel: `Delete period starting ${fmtCycleDate(p.startDate)}`,
    flowClass: flowClass(p.flow), flow: p.flowKnown === false ? 'flow not reported' : p.flow, symptoms: p.symptoms, notes: p.notes,
  }));
  const today = localIsoDate();
  const rawPeriodLen = Number(mc.periodLength);
  const safePeriodLen = Number.isFinite(rawPeriodLen) && rawPeriodLen >= 1 ? Math.round(rawPeriodLen) : 5;
  const defaultEnd = addUtcDays(today, Math.max(0, safePeriodLen - 1));
  modal.innerHTML = renderCycleEditorPresentation({view: projectCycleEditorPresentation({
    profile: mc, stats, activeCycle, periods: periodViews, today, defaultEnd, symptoms: PERIOD_SYMPTOMS,
    coverage, showClear: Boolean(state.importedData!.menstrualCycle),
  })});
  openModalOverlay(overlay);
}
export async function saveMenstrualCycle() {
  const mc = syncMenstrualCycleProfileFromForm();
  if (!mc) {
    showNotification('Menstrual cycle profile could not be initialized', 'error');
    return;
  }
  // Auto-add pending period only when the user actually entered period dates
  const cycleStatus = getFieldValue('mc-cycle-status') || 'regular';
  const pendingStart = getFieldValue('mc-period-start');
  const pendingEnd = getFieldValue('mc-period-end');
  if (isActiveCycleStatus(cycleStatus) && (pendingStart || pendingEnd)) {
    if (!pendingStart || !pendingEnd) {
      showNotification('Both start and end dates are required to add a period', 'error');
      return;
    }
    if (pendingEnd < pendingStart) {
      showNotification('End date must be on or after start date', 'error');
      return;
    }
    const periods = mc.periods || [];
    const exists = periods.some(p => p.startDate === pendingStart);
    const overlaps = periods.some(p => pendingStart <= (p.endDate || p.startDate) && pendingEnd >= p.startDate);
    if (!exists && !overlaps) {
      const flow = getFieldValue('mc-period-flow') || 'moderate';
      const symptoms = getSelectedCycleSymptoms();
      const notes = getFieldValue('mc-period-notes').trim();
      const updatedAt = new Date().toISOString();
      const period = createCyclePeriod({ startDate: pendingStart, endDate: pendingEnd, flow, symptoms, notes, updatedAt });
      if (!period) {
        showNotification('Period dates are invalid', 'error');
        return;
      }
      mc.periods.push(period);
      state.importedData!.menstrualCycle = upgradeMenstrualCycleProfile(mc, { now: updatedAt });
    }
  }
  const session = captureCycleEditorSession();
  recordContextCardChangeRuntime('menstrualCycle');
  const saved = await saveImportedData();
  if (!saved) {
    showNotification('Menstrual cycle profile could not be saved', 'error');
    return;
  }
  if (session.isCurrentEditor()) closeCycleModal();
  if (session.isCurrentProfile()) {
    const activeNav = document.querySelector(".nav-item.active");
    navigateCycleView(activeNav instanceof HTMLElement ? activeNav.dataset.category || "dashboard" : "dashboard");
    showNotification('Menstrual cycle profile saved', 'success');
    // Auto-trigger cycle tour after dashboard re-renders, guarded against profile switch
    setTimeout(() => { if (session.isCurrentProfile()) startCycleTour(true); }, 600);
  }
}
export async function clearMenstrualCycle() {
  const session = captureCycleEditorSession();
  if (await showConfirmDialog('Clear all menstrual cycle data? This cannot be undone.')) {
    if (!session.isCurrentProfile()) return;
    try { await clearCycleProfileData(); }
    catch (error) { showNotification(`Menstrual cycle data could not be cleared: ${getErrorMessage(error)}`, 'error'); return; }
    if (session.isCurrentEditor()) closeCycleModal();
    if (session.isCurrentProfile()) {
      const activeNav = document.querySelector(".nav-item.active");
      navigateCycleView(activeNav instanceof HTMLElement ? activeNav.dataset.category || "dashboard" : "dashboard");
      showNotification('Menstrual cycle data cleared', 'info');
    }
  }
}

export function _toggleCycleEditorFields() {
  const status = getFieldValue('mc-cycle-status');
  const fields = document.getElementById('mc-active-fields');
  const periodLog = document.getElementById('mc-period-log-section');
  const isActive = isActiveCycleStatus(status);
  if (fields) fields.hidden = !isActive;
  if (periodLog) periodLog.hidden = !isActive;
}

export function toggleCycleSymptomTag(btn: HTMLElement | null) {
  if (!btn) return;
  const active = btn.classList.toggle('active');
  btn.setAttribute('aria-pressed', active ? 'true' : 'false');
}

function getSelectedCycleSymptoms() {
  const symptomTags = document.querySelectorAll('#mc-period-symptoms .ctx-tag.active');
  return Array.from(symptomTags).filter(isHTMLElement).map(tag => tag.dataset.value || '').filter(Boolean);
}

export function syncMenstrualCycleProfileFromForm() {
  const mc = (state.importedData!.menstrualCycle || {}) as CycleProfileInput;
  const cycleLengthAuto = document.getElementById('mc-cycle-length-auto');
  const periodLengthAuto = document.getElementById('mc-period-length-auto');
  const regularityAuto = document.getElementById('mc-regularity-auto');
  const flowAuto = document.getElementById('mc-flow-auto');
  const parsedCycleLength = cycleLengthAuto instanceof HTMLElement ? parseInt(cycleLengthAuto.dataset.value || '', 10) : (mc.cycleLength || 28);
  const parsedPeriodLength = periodLengthAuto instanceof HTMLElement ? parseInt(periodLengthAuto.dataset.value || '', 10) : (mc.periodLength || 5);
  const cycleLength = Number.isFinite(parsedCycleLength) ? parsedCycleLength : (mc.cycleLength || 28);
  const periodLength = Number.isFinite(parsedPeriodLength) ? parsedPeriodLength : (mc.periodLength || 5);
  const regularity = regularityAuto instanceof HTMLElement ? regularityAuto.dataset.value : (mc.regularity || 'regular');
  const flow = flowAuto instanceof HTMLElement ? flowAuto.dataset.value : (mc.flow || 'moderate');
  const contraceptive = getFieldValue('mc-contraceptive');
  const conditions = getFieldValue('mc-conditions').trim();
  const cycleStatus = getFieldValue('mc-cycle-status') || 'regular';
  const base = state.importedData!.menstrualCycle
    ? { ...state.importedData!.menstrualCycle, cycleStatus, cycleLength, periodLength, regularity, flow, contraceptive, conditions }
    : { cycleStatus, cycleLength, periodLength, regularity, flow, contraceptive, conditions, periods: [] };
  const profile = upgradeMenstrualCycleProfile(base);
  state.importedData!.menstrualCycle = profile;
  return profile;
}

export async function addPeriodEntry() {
  const startDate = getFieldValue('mc-period-start');
  const endDate = getFieldValue('mc-period-end');
  const flow = getFieldValue('mc-period-flow');
  const symptoms = getSelectedCycleSymptoms();
  const notes = getFieldValue('mc-period-notes').trim();
  if (!startDate) { showNotification('Start date is required', 'error'); return; }
  if (!endDate) { showNotification('End date is required', 'error'); return; }
  if (endDate < startDate) { showNotification('End date must be on or after start date', 'error'); return; }
  const mc = syncMenstrualCycleProfileFromForm();
  if (!mc) {
    showNotification('Menstrual cycle profile could not be initialized', 'error');
    return;
  }
  const exists = mc.periods.some(p => p.startDate === startDate);
  if (exists) { showNotification('A period entry with this start date already exists', 'error'); return; }
  const overlaps = mc.periods.some(p =>
    startDate <= (p.endDate || p.startDate) && endDate >= p.startDate
  );
  if (overlaps) { showNotification('This overlaps with an existing period entry', 'error'); return; }
  const updatedAt = new Date().toISOString();
  const period = createCyclePeriod({ startDate, endDate, flow, symptoms, notes, updatedAt });
  if (!period) { showNotification('Period dates are invalid', 'error'); return; }
  const session = captureCycleEditorSession();
  mc.periods.push(period);
  state.importedData!.menstrualCycle = upgradeMenstrualCycleProfile(mc, { now: updatedAt });
  if (!(await saveImportedData())) {
    showNotification('Period entry could not be saved', 'error');
    return;
  }
  if (session.isCurrentEditor()) openMenstrualCycleEditor();
}

export async function deletePeriodEntry(startDate: string) {
  if (!state.importedData!.menstrualCycle || !state.importedData!.menstrualCycle.periods) return;
  const session = captureCycleEditorSession();
  const mc = syncMenstrualCycleProfileFromForm();
  if (!mc) return;
  mc.periods = mc.periods.filter(p => p.startDate !== startDate);
  state.importedData!.menstrualCycle = upgradeMenstrualCycleProfile(mc);
  if (!(await saveImportedData())) {
    showNotification('Period entry could not be deleted', 'error');
    return;
  }
  if (session.isCurrentEditor()) openMenstrualCycleEditor();
}

export function projectMenstrualCycleSection(data: ActiveData | ProfileData | null, opts: CycleDisplayOptions = {}) {
  const compact = opts?.variant === 'dashboard';
  const showHeader = opts?.showHeader !== false;
  const mc = state.importedData!.menstrualCycle ? upgradeMenstrualCycleProfile(state.importedData!.menstrualCycle) : null;
  // Coerce at the original rendering sites; authored text nodes escape these literals once.
  const literal = (value: unknown): string => value === null || value === undefined ? '' : String(value);
  const prepareAlert = (alert: CycleDisplayAlert): CycleOverviewAlertView => {
    const tone = alert.kind === 'perimenopause'
      ? 'perimenopause'
      : alert.severity === 'critical'
        ? 'critical'
        : alert.severity === 'warning'
          ? 'warning'
          : 'info';
    const icon = alert.severity === 'info' ? 'info' : 'warning';
    return {tone, icon, title: literal(alert.title), message: literal(alert.message)};
  };
  const input: CycleOverviewPresentationInput = {
    compact, showHeader, hasProfile: Boolean(mc), summary: null, drawDescription: null,
    phases: [], phaseOverflow: 0, periods: [], alerts: [],
  };
  if (mc) {
    const regLabel = mc.regularity === 'very_irregular' ? 'very irregular' : mc.regularity || 'regular';
    const statusLabels: Record<string, string> = { postmenopause: 'Postmenopause', perimenopause: 'Perimenopause', pregnant: 'Pregnant', breastfeeding: 'Breastfeeding', absent: 'No active cycle' };
    let summaryPrimary;
    const summaryMeta: unknown[] = [];
    if (mc.cycleStatus && mc.cycleStatus !== 'regular' && statusLabels[mc.cycleStatus as string]) {
      summaryPrimary = statusLabels[mc.cycleStatus as string];
      if (isActiveCycleStatus(mc.cycleStatus)) {
        summaryMeta.push(`${mc.cycleLength || 28}-day cycle`, regLabel, `${mc.flow || 'moderate'} flow`);
      }
    } else {
      summaryPrimary = `${mc.cycleLength || 28}-day cycle`;
      summaryMeta.push(regLabel, `${mc.flow || 'moderate'} flow`);
    }
    if (mc.contraceptive) summaryMeta.push(mc.contraceptive);
    if (mc.conditions) summaryMeta.push(mc.conditions);
    const sortedPeriods = recentCyclePeriods(mc, 12);
    const coverage = mc.coverage;
    if (coverage?.periodCount) summaryMeta.push(`${coverage.periodCount} periods`);
    if (compact && sortedPeriods[0]?.startDate) summaryMeta.push(`Last ${fmtCycleDate(sortedPeriods[0].startDate)}`);
    const summaryAria = [summaryPrimary, ...summaryMeta].filter(Boolean).join(', ');
    const aria = literal(summaryAria);
    const primary = literal(summaryPrimary);
    const meta = summaryMeta.filter(Boolean).map(literal);
    input.summary = {primary, aria, meta};
    const isActiveCycle = isActiveCycleStatus(mc.cycleStatus);
    const diagnosesFlags = (state.importedData?.diagnoses as { flags?: { postmenopause?: boolean; hormoneTherapy?: boolean } } | null | undefined)?.flags;
    const allowPredicted = isNaturalRegularCycle(mc, diagnosesFlags);
    const drawRec = isActiveCycle ? getNextBestDrawDate(mc) : null;
    if (drawRec) input.drawDescription = literal(drawRec.description);
    input.measurementTiming = bodyMeasurementTiming(mc, [
      ...bodyMeasurementRecords(state.importedData, 'waist'), ...bodyMeasurementRecords(state.importedData, 'abdominal_depth'),
    ], isoDay());
    const activeData = data as ActiveData | null;
    if ((activeData?.dates?.length as number) > 0) {
      const phases = getBloodDrawPhases(mc, activeData!.dates, activeData!.entryContextByDate, activeData!.labCollections, { allowPredicted });
      const phaseDates = Object.entries(phases);
      if (phaseDates.length > 0) {
        const visiblePhaseDates = compact ? phaseDates.slice(0, 2) : phaseDates;
        const phaseViews: CycleOverviewPhaseView[] = [];
        for (const [date, p] of visiblePhaseDates) {
          const sourceLabel = p.source === 'recorded' ? 'Recorded' : 'Predicted';
          phaseViews.push({
            phase: `${p.phase}`, label: literal(p.phaseDetailName || p.phaseName),
            dateLabel: literal(fmtCycleDate(date, { month: 'short', day: 'numeric', year: 'numeric' })),
            dayLabel: p.cycleDay ? `Day ${p.cycleDay}` : null, sourceLabel,
          });
        }
        input.phases = phaseViews;
        if (compact && phaseDates.length > visiblePhaseDates.length) {
          input.phaseOverflow = phaseDates.length - visiblePhaseDates.length;
        }
      }
    }
    const periods = compact ? [] : sortedPeriods.slice(0, 6);
    if (periods.length > 0) {
      const periodViews: CycleOverviewPeriodView[] = [];
      for (const p of periods) {
        const dateLabel = `${fmtCycleDate(p.startDate)}-${p.endDateKnown === false ? 'end not reported' : fmtCycleDate(p.endDate || p.startDate)}`;
        periodViews.push({
          dateLabel: literal(dateLabel), flowClass: flowClass(p.flow), flow: literal(p.flowKnown === false ? 'flow not reported' : p.flow || 'moderate'),
          symptoms: (p.symptoms && p.symptoms.length) ? p.symptoms.map(literal) : [],
          notes: p.notes ? literal(p.notes) : null,
        });
      }
      input.periods = periodViews;
    }
    // Perimenopause pattern detection
    const perimenopause = detectPerimenopausePattern(mc, state.profileDob);
    // Heavy flow + iron alerts
    const ironAlerts = data ? detectCycleIronAlerts(mc, data as ActiveData) : [];
    const alerts = [
      perimenopause ? { kind: 'perimenopause', severity: 'warning', title: 'Possible Perimenopause Pattern', message: perimenopause.message } : null,
      ...ironAlerts.map(alert => ({ ...alert, title: alert.marker ? `${alert.marker} + Heavy Flow` : 'Iron Panel Missing' }))
    ].filter(Boolean);
    const alertViews: CycleOverviewAlertView[] = [];
    for (const alert of compact ? alerts.slice(0, 1) : alerts) {
      alertViews.push(prepareAlert(alert!));
    }
    input.alerts = alertViews;
  }
  return projectCycleOverviewPresentation(input);
}
export function renderMenstrualCycleSection(data: ActiveData | ProfileData | null, opts: CycleDisplayOptions = {}) {
  return renderCycleOverviewPresentation({view: projectMenstrualCycleSection(data, opts)});
}
configureCycleAnalysisBridge({ detectCycleIronAlerts, detectPerimenopausePattern, getBloodDrawPhases, getNextBestDrawDate });
invalidateLabContextCache();
