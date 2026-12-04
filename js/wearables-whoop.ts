import { createWearableFetchScope } from './wearable-fetch-scope.js';
import type { WearableDailyRow, WearableErrorBody, WearableRequestError, WearableQuery, WearableQueryConstructor } from './wearable-data-types.js';

// wearables-whoop.js — WHOOP data layer
//
// BETA. WHOOP's API is a clean REST JSON API with cursor pagination. Data
// endpoints live under api.prod.whoop.com/developer/v2 — WHOOP removed the
// v1 recovery and activity/sleep routes (404 for API clients, verified
// 2026-08-27 with a live member token; direct and via proxy behave the same).
// Response shapes here match WHOOP's OpenAPI spec as of 2026-08.
//
// Pagination: nextToken via `?nextToken=...` until the server returns a
// response without nextToken. Kept aligned with Oura's ouraCollect shape
// so callers don't branch on vendor.

import { getErrorMessage, getErrorStatus } from './caught-error.js';
import { getProxyApiUrl } from './proxy-runtime.js';
import { isDebugMode } from './utils.js';


type WhoopMetric = 'hrv_rmssd' | 'rhr' | 'hrv_day' | 'hr_day' | 'sleep_score' | 'readiness_score'
  | 'activity_score' | 'steps' | 'strain' | 'stress_high_min' | 'resilience_level' | 'cardio_age'
  | 'spo2_avg' | 'body_temp_delta' | 'glucose_avg';
type WhoopDailyRow = WearableDailyRow<'whoop', WhoopMetric>;
type WhoopScore = Partial<Record<'hrv_rmssd_milli' | 'resting_heart_rate' | 'recovery_score'
  | 'strain' | 'average_heart_rate' | 'sleep_performance_percentage', unknown>>;
interface WhoopRecord {
  id?: string | number;
  cycle_id?: string | number;
  sleep_id?: string | number;
  start?: string;
  end?: string;
  created_at?: string;
  timezone_offset?: string;
  nap?: boolean;
  score?: WhoopScore | null;
}
interface WhoopPage { records?: WhoopRecord[]; next_token?: string | null }
interface WhoopProfile { email?: unknown; first_name?: unknown; last_name?: unknown }

const WHOOP_API = 'https://api.prod.whoop.com';
const PROXY_URL = getProxyApiUrl();

async function whoopGET<T>(path: string, accessToken: string, params: WearableQuery = {}): Promise<T> {
  const qs = new (URLSearchParams as unknown as WearableQueryConstructor)(params).toString();
  const url = `${WHOOP_API}/${path.replace(/^\//, '')}${qs ? '?' + qs : ''}`;
  const res = await fetch(PROXY_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      url, method: 'GET',
      headers: { 'Authorization': `Bearer ${accessToken}` },
    }),
  });
  if (!res.ok) {
    let err: WearableErrorBody | null;
    try { err = await res.json(); } catch { err = { error: res.statusText }; }
    const msg = err?.detail || (err as { message?: unknown } | null)?.message || err?.error || res.statusText || 'WHOOP request failed';
    const e: WearableRequestError = new Error(msg as string); e.status = res.status; throw e;
  }
  return res.json();
}

async function whoopCollect(path: string, accessToken: string, params: WearableQuery): Promise<WhoopRecord[]> {
  const all: WhoopRecord[] = [];
  let nextToken: string | null = null;
  let pages = 0;
  do {
    const p: WearableQuery = nextToken ? { ...params, nextToken } : params;
    const page: WhoopPage = await whoopGET<WhoopPage>(path, accessToken, p);
    if (Array.isArray(page?.records)) all.push(...page.records);
    nextToken = page?.next_token || null;
    pages++;
    if (pages > 20) break;
  } while (nextToken);
  return all;
}

export async function fetchWhoopPersonalInfo(accessToken: string) {
  try {
    const info = await whoopGET<WhoopProfile>('developer/v2/user/profile/basic', accessToken);
    return { ok: true, account: { email: info?.email || null, firstName: info?.first_name || null, lastName: info?.last_name || null } };
  } catch (e) {
    return { ok: false, error: getErrorMessage(e), status: getErrorStatus(e) };
  }
}

function shiftIsoDay(dayStr: string, deltaDays: number) {
  const ms = Date.parse(`${dayStr}T00:00:00Z`);
  if (!Number.isFinite(ms)) return dayStr;
  return new Date(ms + deltaDays * 86_400_000).toISOString().slice(0, 10);
}

// WHOOP keys time windows as ISO timestamps, not dates. Pad by ±1 day in UTC
// so non-UTC local days at range edges are included, then filter back to [startDate, endDate].
function isoFloor(dayStr: string) { return shiftIsoDay(dayStr, -1) + 'T00:00:00.000Z'; }
function isoCeil(dayStr: string)  { return shiftIsoDay(dayStr, 1) + 'T23:59:59.999Z'; }

// WHOOP cycles/sleeps carry UTC timestamps plus a `timezone_offset` (e.g. "-05:00").
// Derive the user's local calendar day from `timezone_offset` when present.
function dayFromIso(iso: string | undefined, tzOffset?: string | null) {
  if (!iso) return '';
  if (typeof tzOffset === 'string' && tzOffset) {
    const ms = Date.parse(iso);
    if (Number.isFinite(ms)) {
      if (tzOffset === 'Z') return new Date(ms).toISOString().slice(0, 10);
      const m = /^([+-])(\d{2}):?(\d{2})$/.exec(tzOffset.trim());
      if (m) {
        const sign = m[1] === '-' ? -1 : 1;
        const offsetMin = sign * (Number(m[2]) * 60 + Number(m[3]));
        return new Date(ms + offsetMin * 60_000).toISOString().slice(0, 10);
      }
    }
  }
  return iso.slice(0, 10);
}

export async function fetchWhoopDailyRange(accessToken: string, startDate: string, endDate: string) {
  const requests = createWearableFetchScope();
  const params = { start: isoFloor(startDate), end: isoCeil(endDate), limit: 25 };

  const [cycles, recoveries, sleeps] = await Promise.all([
    requests.run(whoopCollect('developer/v2/cycle', accessToken, params), [], e => { logDebug('cycle', e); }),
    requests.run(whoopCollect('developer/v2/recovery', accessToken, params), [], e => { logDebug('recovery', e); }),
    requests.run(whoopCollect('developer/v2/activity/sleep', accessToken, params), [], e => { logDebug('sleep', e); }),
  ]);
  requests.assertSuccessful();

  // v2 flattens relationships to bare IDs: a recovery record carries
  // `cycle_id`/`sleep_id` instead of the v1 embedded `cycle`/`sleep` objects.
  // Join against the fetched collections to recover the onset timestamps and
  // timezone_offset used for local day attribution below.
  const cycleById = new Map<string | number | undefined, { start: string; tz?: string | undefined }>();
  for (const c of cycles) {
    if (c?.id != null && c?.start) cycleById.set(c.id, { start: c.start, tz: c.timezone_offset });
  }
  const sleepById = new Map<string | number | undefined, { start: string; tz?: string | undefined }>();
  for (const s of sleeps) {
    if (s?.id != null && s?.start) sleepById.set(s.id, { start: s.start, tz: s.timezone_offset });
  }

  const byDate = new Map<string, WhoopDailyRow>();
  const withinRange = (day: string) => Boolean(day && day >= startDate && day <= endDate);
  function ensureRow(day: string): WhoopDailyRow {
    if (!byDate.has(day)) {
      byDate.set(day, {
        source: 'whoop', date: day,
        hrv_rmssd: null, rhr: null,
        hrv_day: null, hr_day: null,
        sleep_score: null, readiness_score: null,
        activity_score: null, steps: null,
        strain: null,
        stress_high_min: null, resilience_level: null, cardio_age: null,
        spo2_avg: null, body_temp_delta: null, glucose_avg: null,
      });
    }
    return byDate.get(day)!;
  }

  for (const r of recoveries) {
    const cyc = cycleById.get(r?.cycle_id);
    const slp = sleepById.get(r?.sleep_id);
    const day = (cyc ? dayFromIso(cyc.start, cyc.tz) : '')
      || (slp ? dayFromIso(slp.start, slp.tz) : '')
      || dayFromIso(r?.created_at, r?.timezone_offset);
    if (!withinRange(day)) continue;
    const s = r?.score || {};
    const row = ensureRow(day);
    if (typeof s.hrv_rmssd_milli === 'number') row.hrv_rmssd = s.hrv_rmssd_milli;
    if (typeof s.resting_heart_rate === 'number') row.rhr = s.resting_heart_rate;
    if (typeof s.recovery_score === 'number') row.readiness_score = s.recovery_score;
  }
  for (const c of cycles) {
    const day = dayFromIso(c?.start, c?.timezone_offset);
    if (!withinRange(day)) continue;
    const s = c?.score || {};
    const row = ensureRow(day);
    if (typeof s.strain === 'number') row.strain = s.strain;
    // 24h cycle average HR — closer to a daytime HR than recovery's resting HR.
    // WHOOP doesn't surface daytime rMSSD via v1, so hrv_day stays null.
    if (typeof s.average_heart_rate === 'number') row.hr_day = s.average_heart_rate;
  }
  const sleepDurByDay = new Map<string, number>();
  for (const sl of sleeps) {
    if (sl?.nap === true) continue;
    const day = dayFromIso(sl?.start, sl?.timezone_offset);
    if (!withinRange(day)) continue;
    const s = sl?.score || {};
    if (typeof s.sleep_performance_percentage !== 'number') continue;
    const dur = (sl.start && sl.end) ? Math.max(0, Date.parse(sl.end) - Date.parse(sl.start)) : 0;
    const prevDur = sleepDurByDay.get(day);
    if (prevDur !== undefined && dur < prevDur) continue;
    sleepDurByDay.set(day, dur);
    ensureRow(day).sleep_score = s.sleep_performance_percentage;
  }

  return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
}

function logDebug(where: string, err: unknown) {
  if (isDebugMode?.()) console.warn(`[whoop] ${where} failed:`, (err as { message?: unknown } | null)?.message || err);
}
