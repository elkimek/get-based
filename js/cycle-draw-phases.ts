
import { diffCycleDays, isHormonalContraception, safeCycleISODate } from './cycle-summary.js';

export type CyclePhase = 'menstrual' | 'follicular' | 'ovulatory' | 'luteal';

export interface RecordedDrawPhase {
  cycleDay: number | null;
  phase: CyclePhase;
  phaseName: string;
  phaseDetailName: string;
  confidence: 'recorded' | 'medium';
  basedOnStartDate: null;
  source: 'recorded' | 'predicted';
}

export interface ComputedCyclePhase {
  cycleDay: number;
  phase: CyclePhase;
  phaseName: string;
  confidence: unknown;
  basedOnStartDate: string;
  source: unknown;
}

export interface CyclePhasePeriodInput {
  startDate: string;
  endDate?: string | null;
  endDateKnown?: boolean;
  source?: unknown;
  confidence?: unknown;
}

export interface CyclePhaseProfileInput {
  periods?: readonly CyclePhasePeriodInput[] | null;
  cycleLength?: unknown;
  periodLength?: unknown;
}

const PHASE_NAMES = Object.freeze({
  menstrual: 'Menstrual',
  follicular: 'Follicular',
  ovulatory: 'Ovulatory',
  luteal: 'Luteal',
});

const PHASE_DETAIL_NAMES: Readonly<Record<string, string>> = Object.freeze({
  early_follicular: 'Early follicular',
  late_follicular: 'Late follicular',
  periovulatory: 'Periovulatory',
  early_luteal: 'Early luteal',
  mid_luteal: 'Mid-luteal',
  late_luteal: 'Late luteal',
});

function normalizePhaseLabel(value: unknown): string {
  return String(value || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
}

/**
 * Prefer explicit per-draw cycle context imported from a lab report or entered
 * by the user. Returning null lets the caller fall back to profile prediction.
 *
 */
export function getRecordedDrawPhase(context: Record<string, unknown> | null | undefined): RecordedDrawPhase | null {
  const normalizedPhase = normalizePhaseLabel(context?.cyclePhase);
  const phase: CyclePhase | null = normalizedPhase.includes('menstrual') || normalizedPhase === 'menses' ? 'menstrual'
    : normalizedPhase.includes('follicular') ? 'follicular'
    : normalizedPhase.includes('ovulat') ? 'ovulatory'
    : normalizedPhase.includes('luteal') ? 'luteal'
    : null;
  if (!phase) return null;

  const detail = normalizePhaseLabel(context?.cyclePhaseDetail);
  const cycleDayNumber = Number(context?.cycleDay);
  const source = String(context?.cyclePhaseSource || '').toLowerCase() === 'predicted' ? 'predicted' : 'recorded';
  return {
    cycleDay: Number.isInteger(cycleDayNumber) && cycleDayNumber > 0 && cycleDayNumber <= 120 ? cycleDayNumber : null,
    phase,
    phaseName: PHASE_NAMES[phase],
    phaseDetailName: PHASE_DETAIL_NAMES[detail] || PHASE_NAMES[phase],
    confidence: source === 'recorded' ? 'recorded' : 'medium',
    basedOnStartDate: null,
    source,
  };
}

const NON_CYCLING_DRAW_STATUSES = new Set([
  'postmenopause', 'postmenopausal', 'menopause', 'menopausal',
  'pregnant', 'pregnancy',
  'breastfeeding', 'lactating', 'lactation', 'postpartum',
  'absent', 'amenorrhea', 'amenorrheic', 'no_cycle', 'absent_cycle',
]);

export function isNonCyclingOrHormonalContext(context: Record<string, unknown> | null | undefined): boolean {
  if (!context || typeof context !== 'object') return false;
  if (context.hormoneTherapy === true) return true;
  if (isHormonalContraception(context.contraception ?? context.contraceptive)) return true;
  const status = normalizePhaseLabel(context.menopauseStatus || context.cycleStatus);
  return Boolean(status && NON_CYCLING_DRAW_STATUSES.has(status));
}

export function getRecordedDrawPhaseForDate(
  entryContext: Record<string, unknown> | null | undefined,
  dateCollections?: Record<string, { context?: Record<string, unknown> | null | undefined } | null | undefined> | null,
): RecordedDrawPhase | null {
  if (isNonCyclingOrHormonalContext(entryContext)) return null;
  const direct = getRecordedDrawPhase(entryContext);
  if (direct) return direct;
  if (!dateCollections || typeof dateCollections !== 'object') return null;
  const uniq = new Map<string, RecordedDrawPhase>();
  for (const collection of Object.values(dateCollections)) {
    const ctx = collection?.context;
    if (isNonCyclingOrHormonalContext(ctx)) continue;
    const phase = getRecordedDrawPhase(ctx);
    if (!phase) continue;
    uniq.set(`${phase.phase}|${phase.cycleDay ?? ''}|${phase.phaseDetailName}|${phase.source}`, phase);
  }
  return uniq.size === 1 ? [...uniq.values()][0]! : null;
}

export function computeCyclePhase(
  dateStr: string,
  mc: CyclePhaseProfileInput | null | undefined,
): ComputedCyclePhase | null {
  if (!mc || !Array.isArray(mc.periods) || mc.periods.length === 0) return null;
  const targetDate = safeCycleISODate(dateStr);
  if (!targetDate) return null;

  const byStart = new Map<string, CyclePhasePeriodInput>();
  for (const p of mc.periods) {
    if (!p || typeof p !== 'object') continue;
    if (p.source === 'predicted' || p.confidence === 'predicted') continue;
    const start = safeCycleISODate(p.startDate);
    if (!start) continue;
    byStart.set(start, p);
  }
  if (byStart.size === 0) return null;
  const observed = Array.from(byStart.values()).sort((a, b) => a.startDate.localeCompare(b.startDate));

  let basisIdx = -1;
  for (let i = observed.length - 1; i >= 0; i--) {
    if (observed[i]!.startDate <= targetDate) {
      basisIdx = i;
      break;
    }
  }
  if (basisIdx < 0) return null;

  const basisPeriod = observed[basisIdx]!;
  const nextPeriod = observed[basisIdx + 1] || null;
  const elapsed = diffCycleDays(basisPeriod.startDate, targetDate);
  if (elapsed == null || elapsed < 0) return null;
  const cycleDay = elapsed + 1;

  const rawCycleLen = Number(mc.cycleLength);
  const fallbackCycleLen = Number.isFinite(rawCycleLen) && rawCycleLen >= 10 && rawCycleLen <= 120
    ? Math.round(rawCycleLen)
    : 28;
  const bracketedLen = nextPeriod ? diffCycleDays(basisPeriod.startDate, nextPeriod.startDate) : null;
  const cycleLen = bracketedLen != null && bracketedLen >= 21 && bracketedLen <= 45
    ? bracketedLen
    : fallbackCycleLen;
  if (cycleDay > cycleLen + 7) return null;

  const rawPeriodLen = Number(mc.periodLength);
  const fallbackPeriodLen = Number.isFinite(rawPeriodLen) && rawPeriodLen >= 1 && rawPeriodLen <= 21
    ? Math.round(rawPeriodLen)
    : 5;
  const validObservedEnd = basisPeriod.endDateKnown !== false && basisPeriod.endDate
    ? safeCycleISODate(basisPeriod.endDate)
    : null;
  const observedPeriodSpan = validObservedEnd && validObservedEnd >= basisPeriod.startDate
    ? diffCycleDays(basisPeriod.startDate, validObservedEnd)
    : null;
  const periodLen = observedPeriodSpan != null && observedPeriodSpan >= 0 && observedPeriodSpan <= 20
    ? observedPeriodSpan + 1
    : fallbackPeriodLen;

  // Guard short cycles so ovulationDay cannot collapse <= periodLen or go negative.
  const ovulationDay = Math.max(periodLen + 1, cycleLen - 14);
  let phase: CyclePhase;
  if (cycleDay <= periodLen) phase = 'menstrual';
  else if (cycleDay < ovulationDay - 1) phase = 'follicular';
  else if (cycleDay <= ovulationDay + 1) phase = 'ovulatory';
  else phase = 'luteal';

  const observedEndForConfidence = validObservedEnd && validObservedEnd >= basisPeriod.startDate
    ? validObservedEnd
    : basisPeriod.startDate;
  const observedBleedDay = targetDate >= basisPeriod.startDate && targetDate <= observedEndForConfidence;
  return {
    cycleDay,
    phase,
    phaseName: PHASE_NAMES[phase],
    confidence: observedBleedDay
      ? 'high'
      : (basisPeriod.confidence === 'observed' ? 'medium' : basisPeriod.confidence || 'medium'),
    basedOnStartDate: basisPeriod.startDate,
    source: basisPeriod.source || null,
  };
}
