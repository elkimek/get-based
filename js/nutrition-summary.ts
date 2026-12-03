// nutrition-summary.js — compact rolling aggregates suitable for sync/AI context.

import { summarizeFuelOverlap, summarizeFuelResponses } from './nutrition-fuel-mix.js';
import { mergeImportedData } from './data-merge.js';
import { buildNutritionSummaryContext } from './nutrition-summary-context.js';
import { NUTRITION_KEYS } from './nutrition-nutrient-registry.js';

export { buildNutritionHistoryAnalysisPrompt, buildNutritionSummaryContext, NUTRITION_CONTEXT_CHAR_LIMIT } from './nutrition-summary-context.js';
export { NUTRITION_KEYS };


type DateInput = string | number | Date;
interface SummaryMeal {
  eatenAt?: DateInput; localDate?: unknown; localTimeMinutes?: unknown; mealType?: unknown; reviewed?: unknown;
  nutrients?: Record<string, unknown> | null;
  source?: { kind?: unknown; aiNutritionEstimate?: { nutrientKeys?: unknown } | null; review?: { editedNutrients?: unknown } | null } | null;
}
interface SleepInterval {
  sleepStart?: DateInput; sleepStartAt?: DateInput; sleep_start_at?: DateInput;
  sleepEnd?: DateInput; sleepEndAt?: DateInput; sleep_end_at?: DateInput; source?: unknown;
}
interface NutrientCoverage { observedMeals: number; totalMeals: number; completeDays: number; loggedDays: number; completeDayRatio: number }
interface TimingDay { first: number; last: number; firstInstant: number | null; lastInstant: number | null; meals: number }
interface CoverageBucket { key: string; label: string; days: number; loggedDays: number }
type NutritionSurface = Partial<Pick<NonNullable<Parameters<typeof mergeImportedData>[0]>, 'nutritionMeals' | '_deleted' | '_deletedAt' | '_deletedClearedAt'>>;

export const NUTRITION_SUMMARY_VERSION = 19;
const NUTRITION_TOMBSTONE_KEYS = ['_deleted', '_deletedAt', '_deletedClearedAt'] as const;

function nutritionSyncSurface(importedData: NutritionSurface | null | undefined) {
  const surface: NutritionSurface = { nutritionMeals: importedData?.nutritionMeals };
  for (const key of NUTRITION_TOMBSTONE_KEYS) {
    const source = importedData?.[key];
    if (source && typeof source === 'object' && Object.hasOwn(source, 'nutritionMeals')) {
      (surface as Record<string, unknown>)[key] = { nutritionMeals: source.nutritionMeals };
    }
  }
  return surface;
}

/** Timestamp-aware merge for the profile surface touched by meal operations. */
export function mergeNutritionOperationSurface<Data extends NutritionSurface>(active: Data, committed: NutritionSurface, { mutate = false } = {}) {
  const merged = mergeImportedData(nutritionSyncSurface(active), nutritionSyncSurface(committed));
  const result = mutate ? active : { ...active };
  result.nutritionMeals = merged.nutritionMeals;
  for (const key of NUTRITION_TOMBSTONE_KEYS) {
    const from = merged[key];
    const current = result[key];
    if (from && typeof from === 'object' && Object.hasOwn(from, 'nutritionMeals')) {
      const value = from.nutritionMeals;
      (result as Record<string, unknown>)[key] = { ...(current && typeof current === 'object' ? current : {}), nutritionMeals: Array.isArray(value) ? [...value] : value && typeof value === 'object' ? { ...value } : value };
    } else if (current && typeof current === 'object' && Object.hasOwn(current, 'nutritionMeals')) {
      const remaining = { ...current };
      delete remaining.nutritionMeals;
      if (Object.keys(remaining).length) (result as Record<string, unknown>)[key] = remaining;
      else delete result[key];
    }
  }
  return result;
}

export const NUTRITION_HISTORY_RANGES = Object.freeze([
  Object.freeze({ key: '30d', days: 30, months: null, label: '30D', description: 'last 30 days' }),
  Object.freeze({ key: '3m', months: 3, label: '3M', description: 'last 3 months' }),
  Object.freeze({ key: '6m', months: 6, label: '6M', description: 'last 6 months' }),
  Object.freeze({ key: '1y', months: 12, label: '1Y', description: 'last year' }),
  Object.freeze({ key: 'all', months: null, label: 'All', description: 'all recorded history' }),
]);

const INTAKE_EVENT_KEYS = new Set(['fluidMl', 'plainWaterMl', 'caffeineMg', 'alcoholG']);
const PHOTO_CONTEXT_KEYS = new Set(['energyKcal', 'proteinG', 'carbohydrateG', 'fatG', 'fiberG', 'fluidMl', 'plainWaterMl']);
function isVolumeOnlyDrink(meal: SummaryMeal | null | undefined) {
  if (!['manual-water', 'manual-beverage'].includes(String(meal?.source?.kind || ''))) return false;
  const keys = Object.keys((meal?.nutrients || {}) as object).filter(key => finiteNonNegative(meal?.nutrients?.[key]) !== null);
  return keys.every(key => INTAKE_EVENT_KEYS.has(key));
}

function isPhotoEstimate(meal: SummaryMeal | null | undefined) {
  return String(meal?.source?.kind || '') === 'ai-photo-estimate';
}

function nutrientHasReviewableProvenance(meal: SummaryMeal | null | undefined, nutrientKey: string) {
  if (!isPhotoEstimate(meal) || PHOTO_CONTEXT_KEYS.has(nutrientKey)) return true;
  const estimated = meal?.source?.aiNutritionEstimate?.nutrientKeys;
  if (Array.isArray(estimated) && estimated.includes(nutrientKey)) return true;
  const legacyDb = (meal?.source as { foodComposition?: { completeNutrientKeys?: unknown } } | null | undefined)?.foodComposition?.completeNutrientKeys;
  if (Array.isArray(legacyDb) && legacyDb.includes(nutrientKey)) return true;
  const edited = meal?.source?.review?.editedNutrients;
  return Array.isArray(edited) && edited.includes(nutrientKey);
}

function finiteNonNegative(value: unknown) {
  if (value === null || value === undefined || typeof value === 'boolean') return null;
  if (typeof value === 'string' && !value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

export function normalizeNutritionTotals(totals: unknown = {}) {
  const normalized: Record<string, number> = {};
  for (const key of NUTRITION_KEYS) {
    const value = finiteNonNegative((totals as Record<string, unknown> | null | undefined)?.[key]);
    if (value !== null) normalized[key] = value;
  }
  return normalized;
}

function roundedTotals(totals: Record<string, number>, divisor = 1) {
  const output: Record<string, number> = {};
  for (const [key, value] of Object.entries(totals)) {
    output[key] = Math.round((value / Math.max(1, divisor)) * 10) / 10;
  }
  return output;
}

export function nutrientRollup(meals: unknown) {
  const rows = Array.isArray(meals) ? meals as Array<SummaryMeal | null | undefined> : [];
  const byDay = new Map<string, Array<SummaryMeal | null | undefined>>();
  for (const meal of rows) {
    const key = mealDayKey(meal);
    if (!key) continue;
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key)!.push(meal);
  }

  const totals: Record<string, number> = {};
  const dailyAverages: Record<string, number> = {};
  const nutrientCoverage: Record<string, NutrientCoverage> = {};
  for (const nutrientKey of NUTRITION_KEYS) {
    const eventMetric = INTAKE_EVENT_KEYS.has(nutrientKey);
    const relevantMeals = eventMetric ? rows : rows.filter(meal => !isVolumeOnlyDrink(meal));
    let observedMeals = 0;
    let observedTotal = 0;
    for (const meal of relevantMeals) {
      if (!nutrientHasReviewableProvenance(meal, nutrientKey)) continue;
      const value = finiteNonNegative(meal?.nutrients?.[nutrientKey]);
      if (value === null) continue;
      observedMeals += 1;
      observedTotal += value;
    }
    if (!observedMeals) continue;

    let completeDays = 0;
    let completeDayTotal = 0;
    let nutrientLoggedDays = 0;
    for (const dayMeals of byDay.values()) {
      const relevantDayMeals = eventMetric ? dayMeals : dayMeals.filter(meal => !isVolumeOnlyDrink(meal));
      if (!relevantDayMeals.length) continue;
      nutrientLoggedDays += 1;
      const values = relevantDayMeals.map(meal => nutrientHasReviewableProvenance(meal, nutrientKey) ? finiteNonNegative(meal?.nutrients?.[nutrientKey]) : null);
      // Beverage-volume fields are explicit intake events. A meal without a
      // fluid entry remains unknown, but must not erase a separately logged
      // glass of water from that day's observed total.
      if (eventMetric) {
        const observed = values.filter(value => value !== null);
        if (!observed.length) continue;
        completeDays += 1;
        completeDayTotal += observed.reduce((sum, value) => sum + Number(value), 0);
        continue;
      }
      if (values.some(value => value === null)) continue;
      completeDays += 1;
      completeDayTotal += values.reduce<number>((sum, value) => sum + Number(value), 0);
    }

    totals[nutrientKey] = observedTotal;
    if (completeDays) dailyAverages[nutrientKey] = completeDayTotal / completeDays;
    nutrientCoverage[nutrientKey] = {
      observedMeals,
      totalMeals: relevantMeals.length,
      completeDays,
      loggedDays: nutrientLoggedDays,
      completeDayRatio: nutrientLoggedDays ? Math.round((completeDays / nutrientLoggedDays) * 1000) / 1000 : 0,
    };
  }
  return {
    totals: roundedTotals(totals),
    dailyAverages: roundedTotals(dailyAverages),
    nutrientCoverage,
  };
}

function dayKey(value: unknown) {
  const date = new Date(value as DateInput);
  if (!Number.isFinite(date.getTime())) return '';
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function mealDayKey(meal: SummaryMeal | null | undefined) {
  const stored = String(meal?.localDate || '');
  return /^\d{4}-\d{2}-\d{2}$/.test(stored) ? stored : dayKey(meal?.eatenAt);
}

function mealLocalMinutes(meal: SummaryMeal | null | undefined) {
  const stored = Number(meal?.localTimeMinutes);
  if (Number.isFinite(stored) && stored >= 0 && stored < 1440) return Math.round(stored);
  const date = new Date(meal?.eatenAt as DateInput);
  return Number.isFinite(date.getTime()) ? date.getHours() * 60 + date.getMinutes() : null;
}

function averageRounded(values: number[]) {
  if (!values.length) return null;
  return Math.round(values.reduce<number>((sum, value) => sum + value, 0) / values.length);
}

function averageClockMinutes(values: number[]) {
  const radiansPerMinute = Math.PI / 720;
  const x = values.reduce((sum, value) => sum + Math.cos(value * radiansPerMinute), 0);
  const y = values.reduce((sum, value) => sum + Math.sin(value * radiansPerMinute), 0);
  // Opposing times have no representative clock direction.
  if (!values.length || Math.hypot(x, y) / values.length < 0.1) return null;
  return (Math.round(Math.atan2(y, x) / radiansPerMinute) + 1440) % 1440;
}

function clockTime(minutes: number | null) {
  if (!Number.isFinite(minutes)) return '';
  const rounded = Math.round(minutes!) % 1440;
  return `${String(Math.floor(rounded / 60)).padStart(2, '0')}:${String(rounded % 60).padStart(2, '0')}`;
}

function validSleepIntervals(intervals: unknown) {
  return (Array.isArray(intervals) ? intervals as Array<SleepInterval | null | undefined> : []).flatMap(interval => {
    const start = new Date(interval?.sleepStart || interval?.sleepStartAt || interval?.sleep_start_at as DateInput).getTime();
    const end = new Date(interval?.sleepEnd || interval?.sleepEndAt || interval?.sleep_end_at as DateInput).getTime();
    const duration = end - start;
    if (!Number.isFinite(start) || !Number.isFinite(end) || duration < 2 * 3600000 || duration > 18 * 3600000) return [];
    return [{ start, end, source: String(interval?.source || 'wearable') }];
  });
}

export function sleepRelativeMealSummary(meals: unknown, sleepIntervals: unknown = []) {
  const instants = (Array.isArray(meals) ? meals as Array<SummaryMeal | null | undefined> : []).map(meal => new Date(meal?.eatenAt as DateInput).getTime()).filter(Number.isFinite).sort((a, b) => a - b);
  const preSleep: number[] = [];
  const postWake: number[] = [];
  const overnight: number[] = [];
  const sourceCounts: Record<string, number> = {};
  for (const sleep of validSleepIntervals(sleepIntervals)) {
    const lastMeal = [...instants].reverse().find(instant => instant <= sleep.start && sleep.start - instant <= 12 * 3600000);
    const firstMeal = instants.find(instant => instant >= sleep.end && instant - sleep.end <= 12 * 3600000);
    if (lastMeal !== undefined) preSleep.push(Math.round((sleep.start - lastMeal) / 60000));
    if (firstMeal !== undefined) postWake.push(Math.round((firstMeal - sleep.end) / 60000));
    if (lastMeal !== undefined && firstMeal !== undefined) {
      overnight.push(Math.round((firstMeal - lastMeal) / 60000));
      sourceCounts[sleep.source] = (sourceCounts[sleep.source] || 0) + 1;
    }
  }
  return {
    averageLastMealToSleepMinutes: averageRounded(preSleep),
    lastMealToSleepCount: preSleep.length,
    averageWakeToFirstMealMinutes: averageRounded(postWake),
    wakeToFirstMealCount: postWake.length,
    averageSleepSpanningMealGapMinutes: averageRounded(overnight),
    sleepSpanningMealGapCount: overnight.length,
    sourceCounts,
  };
}

function timingSummary(meals: SummaryMeal[], sleepIntervals: unknown = []) {
  const byDay = new Map<string, TimingDay>();
  const occasionCounts: Record<string, number> = {};
  let mealsWithTiming = 0;
  for (const meal of meals) {
    const occasion = String(meal?.mealType || '').trim().toLowerCase();
    if (/^(breakfast|brunch|lunch|dinner|snack|drink|other)$/.test(occasion)) occasionCounts[occasion] = (occasionCounts[occasion] || 0) + 1;
    const minutes = mealLocalMinutes(meal);
    const key = mealDayKey(meal);
    if (minutes === null || !key) continue;
    mealsWithTiming += 1;
    const instant = new Date(meal?.eatenAt as DateInput).getTime();
    const validInstant = Number.isFinite(instant) ? instant : null;
    const day = byDay.get(key) || {
      first: minutes,
      last: minutes,
      firstInstant: validInstant,
      lastInstant: validInstant,
      meals: 0,
    };
    if (minutes < day.first) {
      day.first = minutes;
      day.firstInstant = validInstant;
    }
    if (minutes > day.last) {
      day.last = minutes;
      day.lastInstant = validInstant;
    }
    day.meals += 1;
    byDay.set(key, day);
  }
  const dayEntries = [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b));
  const days = dayEntries.map(([, day]) => day);
  const eatingWindows = days.filter(day => day.meals >= 2).map(day => day.last - day.first);
  const fastingWindows: number[] = [];
  for (let index = 0; index < dayEntries.length - 1; index += 1) {
    const [currentKey, current] = dayEntries[index]!;
    const [nextKey, next] = dayEntries[index + 1]!;
    const currentDate = localDateFromKey(currentKey);
    const nextDate = localDateFromKey(nextKey);
    if (!currentDate || !nextDate || localCalendarDayNumber(nextDate) - localCalendarDayNumber(currentDate) !== 1) continue;
    const instantGap = Number.isFinite(current.lastInstant) && Number.isFinite(next.firstInstant)
      ? Math.round((next.firstInstant! - current.lastInstant!) / 60000)
      : null;
    const clockGap = 1440 - current.last + next.first;
    const gap = instantGap !== null && instantGap > 0 ? instantGap : clockGap;
    if (gap > 0 && gap <= 48 * 60) fastingWindows.push(gap);
  }
  const averageFirstMealMinutes = averageClockMinutes(days.map(day => day.first));
  const averageLastMealMinutes = averageClockMinutes(days.map(day => day.last));
  const averageEatingWindowMinutes = averageRounded(eatingWindows);
  const averageFastingWindowMinutes = averageRounded(fastingWindows);
  const averageFirstMealLocalTime = clockTime(averageFirstMealMinutes);
  const averageLastMealLocalTime = clockTime(averageLastMealMinutes);
  const sleepRelative = sleepRelativeMealSummary(meals, sleepIntervals);
  return {
    mealsWithTiming,
    daysWithTiming: days.length,
    averageFirstMealMinutes,
    averageLastMealMinutes,
    averageFirstMealLocalTime,
    averageLastMealLocalTime,
    averageEatingWindowMinutes,
    eatingWindowDays: eatingWindows.length,
    averageFastingWindowMinutes,
    fastingWindowDays: fastingWindows.length,
    occasionCounts,
    sleepRelative,
  };
}

function startOfLocalDay(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function subtractLocalMonths(date: Date, months: number) {
  const result = startOfLocalDay(date);
  const day = result.getDate();
  result.setDate(1);
  result.setMonth(result.getMonth() - months);
  const lastDay = new Date(result.getFullYear(), result.getMonth() + 1, 0).getDate();
  result.setDate(Math.min(day, lastDay));
  return result;
}

function localCalendarDayNumber(date: Date) {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
}

function localDateFromKey(key: string | undefined) {
  const [year, month, day] = String(key || '').split('-').map(Number);
  const date = new Date(year!, month! - 1, day!);
  return Number.isFinite(date.getTime()) ? date : null;
}

function historyCoverageBuckets(start: Date, end: Date, loggedDayKeys: string[]) {
  const logged = new Set(loggedDayKeys || []);
  const totalDays = Math.max(1, localCalendarDayNumber(end) - localCalendarDayNumber(start));
  if (totalDays <= 90) {
    const weekly: CoverageBucket[] = [];
    let bucket: CoverageBucket | null = null;
    let index = 0;
    for (const date = new Date(start); date < end; date.setDate(date.getDate() + 1)) {
      if (!bucket || index % 7 === 0) {
        const key = dayKey(date);
        bucket = {
          key,
          label: date.toLocaleDateString([], { month: 'short', day: 'numeric' }),
          days: 0,
          loggedDays: 0,
        };
        weekly.push(bucket);
      }
      bucket.days += 1;
      if (logged.has(dayKey(date))) bucket.loggedDays += 1;
      index += 1;
    }
    return weekly.map(item => ({
      ...item,
      coverageRatio: item.days ? Math.round((item.loggedDays / item.days) * 1000) / 1000 : 0,
    }));
  }
  const monthly = new Map<string, CoverageBucket>();
  for (const date = new Date(start); date < end; date.setDate(date.getDate() + 1)) {
    const monthKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
    const bucket = monthly.get(monthKey) || {
      key: monthKey,
      label: date.toLocaleDateString([], { month: 'short', year: '2-digit' }),
      days: 0,
      loggedDays: 0,
    };
    bucket.days += 1;
    if (logged.has(dayKey(date))) bucket.loggedDays += 1;
    monthly.set(monthKey, bucket);
  }
  const buckets = [...monthly.values()];
  if (buckets.length <= 24) {
    return buckets.map(bucket => ({
      ...bucket,
      coverageRatio: bucket.days ? Math.round((bucket.loggedDays / bucket.days) * 1000) / 1000 : 0,
    }));
  }
  const yearly = new Map<string, CoverageBucket>();
  for (const month of buckets) {
    const yearKey = month.key.slice(0, 4);
    const bucket = yearly.get(yearKey) || { key: yearKey, label: yearKey, days: 0, loggedDays: 0 };
    bucket.days += month.days;
    bucket.loggedDays += month.loggedDays;
    yearly.set(yearKey, bucket);
  }
  return [...yearly.values()].map(bucket => ({
    ...bucket,
    coverageRatio: bucket.days ? Math.round((bucket.loggedDays / bucket.days) * 1000) / 1000 : 0,
  }));
}

function windowSummary(meals: SummaryMeal[], days: number, now: Date, sleepIntervals: unknown = [], offsetDays = 0) {
  const end = startOfLocalDay(now);
  end.setDate(end.getDate() + 1);
  end.setDate(end.getDate() - offsetDays);
  const start = new Date(end);
  start.setDate(start.getDate() - days);
  const startKey = dayKey(start);
  const endKey = dayKey(end);
  const included = meals.filter(meal => {
    const key = mealDayKey(meal);
    return key && key >= startKey && key < endKey;
  });
  const loggedDays = new Set<string>();
  for (const meal of included) {
    const key = mealDayKey(meal);
    if (key) loggedDays.add(key);
  }
  const nutrients = nutrientRollup(included);
  const drinkEntries = included.filter(isVolumeOnlyDrink).length;
  const foodMeals = included.length - drinkEntries;
  const reviewedMeals = included.filter(meal => meal?.reviewed !== false).length;
  const windowStartMs = start.getTime();
  const windowEndMs = end.getTime();
  const windowSleepIntervals = Array.isArray(sleepIntervals)
    ? (sleepIntervals as Array<SleepInterval | null | undefined>).filter(interval => {
        const s = new Date(interval?.sleepStart as DateInput).getTime();
        const e = new Date(interval?.sleepEnd as DateInput).getTime();
        return Number.isFinite(s) && Number.isFinite(e) && e >= windowStartMs && s < windowEndMs;
      })
    : [];
  return {
    days,
    meals: included.length,
    foodMeals,
    drinkEntries,
    loggedDays: loggedDays.size,
    loggedDayKeys: [...loggedDays].sort(),
    coverageRatio: Math.round((loggedDays.size / days) * 1000) / 1000,
    reviewedMeals,
    reviewRatio: included.length ? Math.round((reviewedMeals / included.length) * 1000) / 1000 : 0,
    totals: nutrients.totals,
    dailyAverages: nutrients.dailyAverages,
    nutrientCoverage: nutrients.nutrientCoverage,
    fuelOverlap: summarizeFuelOverlap(included),
    fuelResponses: summarizeFuelResponses(included),
    timing: timingSummary(included.filter(meal => !isVolumeOnlyDrink(meal)), windowSleepIntervals),
  };
}

/**
 * Build an aggregate-only history view on demand. This is intentionally not
 * stored in the synced summary or appended to regular chat context.
 */
export function computeNutritionHistory(meals: unknown, { rangeKey = '30d', now = new Date(), sleepIntervals = [] }: { rangeKey?: string; now?: Date; sleepIntervals?: unknown } = {}) {
  const validMeals = (Array.isArray(meals) ? meals as Array<SummaryMeal | null | undefined> : []).filter(meal => mealDayKey(meal)) as SummaryMeal[];
  const definition = NUTRITION_HISTORY_RANGES.find(range => range.key === rangeKey)
    || NUTRITION_HISTORY_RANGES[0]!;
  const today = startOfLocalDay(now);
  const todayKey = dayKey(today);
  const end = new Date(today);
  end.setDate(end.getDate() + 1);
  const historicKeys = validMeals.map(mealDayKey).filter(key => key && key <= todayKey).sort();
  let start;
  if ('days' in definition && Number.isFinite(Number(definition.days))) {
    start = new Date(end);
    start.setDate(start.getDate() - Number(definition.days));
  } else if (definition.months != null) {
    start = subtractLocalMonths(today, definition.months);
  } else {
    start = localDateFromKey(historicKeys[0]) || today;
  }
  const days = Math.max(1, localCalendarDayNumber(end) - localCalendarDayNumber(start));
  const period = windowSummary(validMeals, days, now, sleepIntervals);
  const startKey = dayKey(start);
  const includedMeals = validMeals
    .filter(meal => {
      const key = mealDayKey(meal);
      return key && key >= startKey && key <= todayKey;
    })
    .sort((a, b) => {
      const dayOrder = mealDayKey(b).localeCompare(mealDayKey(a));
      if (dayOrder) return dayOrder;
      return Number(b?.localTimeMinutes ?? -1) - Number(a?.localTimeMinutes ?? -1);
    });
  return {
    rangeKey: definition.key,
    rangeLabel: definition.label,
    rangeDescription: definition.description,
    startKey,
    endKey: todayKey,
    period,
    meals: includedMeals,
    coverageBuckets: historyCoverageBuckets(start, end, period.loggedDayKeys),
  };
}

export function computeNutritionSummary(meals: unknown, { now = new Date(), sleepIntervals = [] }: { now?: Date; sleepIntervals?: unknown } = {}) {
  const validMeals = (Array.isArray(meals) ? meals as Array<SummaryMeal | null | undefined> : []).filter(meal => mealDayKey(meal)) as SummaryMeal[];
  const sorted = [...validMeals].sort((a, b) => {
    const bt = new Date((b.eatenAt || `${b.localDate || ''}T00:00:00Z`) as DateInput).getTime();
    const at = new Date((a.eatenAt || `${a.localDate || ''}T00:00:00Z`) as DateInput).getTime();
    return (Number.isFinite(bt) ? bt : -Infinity) - (Number.isFinite(at) ? at : -Infinity);
  });
  const previous23 = windowSummary(validMeals, 23, now, [], 7);
  const previous83 = windowSummary(validMeals, 83, now, [], 7);
  const summary = {
    version: NUTRITION_SUMMARY_VERSION,
    updatedAt: now.toISOString(),
    lastMealAt: sorted[0]?.eatenAt || null,
    totalMeals: validMeals.length,
    totalFoodMeals: validMeals.filter(meal => !isVolumeOnlyDrink(meal)).length,
    totalDrinkEntries: validMeals.filter(isVolumeOnlyDrink).length,
    windows: {
      d7: windowSummary(validMeals, 7, now, sleepIntervals),
      d30: windowSummary(validMeals, 30, now, sleepIntervals),
      d90: windowSummary(validMeals, 90, now, sleepIntervals),
    },
    trendBaseline: {
      days: previous23.days,
      loggedDays: previous23.loggedDays,
      dailyAverages: previous23.dailyAverages,
      nutrientCoverage: previous23.nutrientCoverage,
    },
    trendBaselines: {
      d30: {
        days: previous23.days,
        loggedDays: previous23.loggedDays,
        dailyAverages: previous23.dailyAverages,
        nutrientCoverage: previous23.nutrientCoverage,
      },
      d90: {
        days: previous83.days,
        loggedDays: previous83.loggedDays,
        dailyAverages: previous83.dailyAverages,
        nutrientCoverage: previous83.nutrientCoverage,
      },
    },
  };
  return Object.assign(summary, { contextByDays: Object.fromEntries([7, 30, 90].map(days => [
    `d${days}`,
    buildNutritionSummaryContext(summary, { days }),
  ])) });
}
