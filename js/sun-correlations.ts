// sun-correlations.js — On-demand Pearson correlation between weekly
// sun-channel doses and per-week biomarker values. Surfaces in the standard
// AI tier so chat can answer "why did my testosterone drop in November?"
// with channel-level precision.
//
// We don't run nightly cron; we recompute lazily when needed and cache the
// result. Cache key invalidates when sessions[] or device sessions change.

import { state } from './state.js';
import { getSessions } from './sun.js';
import { createLabContextDisclosure } from './lab-context-disclosure.js';
import { getContextDisclosureFingerprint, isLabMarkersContextEnabled } from './lab-context-settings.js';

import type { SunSessionRecord } from './sun-sessions-store.js';
import type { DeviceSessionRecord } from './light-devices-store.js';
import type { LabEntry } from '../types/lab-data.js';

export interface SunCorrelationPair {
  channel: string; biomarker: string; biomarkerKey: string; r: number; n: number; lag: number;
}
export interface SunCorrelations {pairs: SunCorrelationPair[]; computedAt: number; weeks?: unknown}
type DoseSession = Pick<SunSessionRecord | DeviceSessionRecord, 'doses' | 'endedAt'>;
interface WeeklyChannelSlot {startMs: number; endMs: number; hasSession: boolean; channels: Record<string, number>}

// Schema keys for the biomarkers most coupled to light exposure. Keys must
// match `category.markerKey` exactly as stored on entries — see js/schema.js.
// Earlier draft used pre-schema labels (`vitamin_d_25oh`, `iron_metabolism`,
// `proteins_inflammation`, `hs_crp`) that never resolved to anything in
// state.importedData.entries — the correlation engine had been silently
// returning an empty pairs array since shipping. Fixed in v1.7.20.
const TARGET_BIOMARKERS = [
  { cat: 'vitamins', key: 'vitaminD',     label: '25-OH vitamin D' },
  { cat: 'hormones', key: 'testosterone', label: 'Testosterone' },
  { cat: 'hormones', key: 'estradiol',    label: 'Estradiol' },
  { cat: 'hormones', key: 'shbg',         label: 'SHBG' },
  { cat: 'hormones', key: 'dheaS',        label: 'DHEA-S' },
  { cat: 'iron',     key: 'ferritin',     label: 'Ferritin' },
  { cat: 'proteins', key: 'hsCRP',        label: 'hs-CRP' },
  { cat: 'thyroid',  key: 'tsh',          label: 'TSH' },
  { cat: 'thyroid',  key: 'ft3',          label: 'Free T3' },
];

// Original unchecked dose additions and arithmetic can coerce raw stored
// values. These operation assertions do not validate or normalize inputs.
// Pearson correlation
function pearson(xs: readonly number[], ys: readonly number[]) {
  if (xs.length !== ys.length || xs.length < 4) return null;
  const n = xs.length;
  let sx = 0, sy = 0, maxX = 0, maxY = 0;
  for (let i = 0; i < n; i++) {
    const xv = xs[i]!, yv = ys[i]!;
    if (!Number.isFinite(xv) || !Number.isFinite(yv)) return null;
    sx += xv;
    sy += yv;
    const absX = Math.abs(xv), absY = Math.abs(yv);
    if (absX > maxX) maxX = absX;
    if (absY > maxY) maxY = absY;
  }
  const mx = sx / n;
  const my = sy / n;
  let num = 0, dx2 = 0, dy2 = 0;
  for (let i = 0; i < n; i++) {
    const ax = xs[i]! - mx;
    const ay = ys[i]! - my;
    num += ax * ay;
    dx2 += ax * ax;
    dy2 += ay * ay;
  }
  if (!(dx2 > 0) || !(dy2 > 0)) return null;
  if (Math.sqrt(dx2 / n) <= maxX * 1e-12 || Math.sqrt(dy2 / n) <= maxY * 1e-12) return null;
  const r = num / Math.sqrt(dx2) / Math.sqrt(dy2);
  if (!Number.isFinite(r)) return null;
  const clamped = Math.max(-1, Math.min(1, r));
  return clamped === 0 ? 0 : clamped;
}

// Bin sessions into N-day windows ending at `now`
function weeklyChannelSeries(sessions: readonly DoseSession[] | null | undefined, deviceSessions: readonly DoseSession[] | null | undefined, weeks = 26, now = Date.now()) {
  const count = Math.max(4, Math.min(104, Math.floor(Number(weeks) || 26)));
  const series: WeeklyChannelSlot[] = []; // [{startMs, endMs, hasSession, channels: {}}, ...]
  for (let w = 0; w < count; w++) {
    const endMs = now - w * 7 * 86400 * 1000;
    const startMs = endMs - 7 * 86400 * 1000;
    series.unshift({ startMs, endMs, hasSession: false, channels: {} });
  }
  const accumulate = (sess: DoseSession | null | undefined) => {
    if (!sess?.doses || !sess.endedAt || !Number.isFinite(sess.endedAt)) return;
    for (const slot of series) {
      if (sess.endedAt >= slot.startMs && sess.endedAt < slot.endMs) {
        slot.hasSession = true;
        for (const [k, v] of Object.entries(sess.doses)) {
          if (typeof v === 'number' && Number.isFinite(v)) {
            slot.channels[k] = (slot.channels[k] || 0) + v;
          }
        }
        return;
      }
    }
  };
  for (const s of sessions || []) accumulate(s);
  for (const s of deviceSessions || []) accumulate(s);
  return series;
}

function disclosedEntries(ignoreContextToggles = false): LabEntry[] {
  if (!ignoreContextToggles && !isLabMarkersContextEnabled()) return [];
  const disclosure = createLabContextDisclosure({ ignoreContextToggles });
  return disclosure.entries(state.importedData?.entries || []);
}

// Pull weekly biomarker values from disclosed, non-tombstoned entries aligned to `now`.
function weeklyBiomarkerValues(entries: readonly LabEntry[], catKey: string, mKey: string, weeks = 26, now = Date.now()) {
  const flatKey = `${catKey}.${mKey}`;
  const count = Math.max(4, Math.min(104, Math.floor(Number(weeks) || 26)));
  const values: (number | null)[] = [];
  for (let w = count - 1; w >= 0; w--) {
    const endMs = now - w * 7 * 86400 * 1000;
    const startMs = endMs - 7 * 86400 * 1000;
    let sum = 0, hits = 0;
    for (const e of entries) {
      const t = new Date(e.date).getTime();
      if (!Number.isFinite(t) || t < startMs || t >= endMs) continue;
      const v = e.markers?.[flatKey];
      if (typeof v === 'number' && Number.isFinite(v)) { sum += v; hits++; }
    }
    values.push(hits > 0 ? sum / hits : null);
  }
  return values;
}

// Compute correlation pairs (channel × biomarker). Skips pairs with <4
// overlapping logged weeks and never treats unlogged weeks as zero dose.
export function computeSunCorrelations({ weeks = 26, ignoreContextToggles = false }: {weeks?: unknown; ignoreContextToggles?: boolean} = {}): SunCorrelations {
  const now = Date.now();
  const ignoreToggles = !!ignoreContextToggles;
  if (!ignoreToggles && !isLabMarkersContextEnabled()) return { pairs: [], computedAt: now };
  const sessions = getSessions();
  const devSessions = state.importedData?.deviceSessions || [];
  if (sessions.length === 0 && devSessions.length === 0) return { pairs: [], computedAt: now };
  const entries = disclosedEntries(ignoreToggles);
  if (entries.length === 0) return { pairs: [], computedAt: now };
  const resolvedWeeks = Math.max(4, Math.min(104, Math.floor(Number(weeks) || 26)));
  const series = weeklyChannelSeries(sessions, devSessions, resolvedWeeks, now);
  const channels = ['vitamin_d', 'pomc', 'no_cv', 'violet_eye', 'circadian', 'nir_solar', 'pbm_red', 'pbm_nir'];

  const pairs: SunCorrelationPair[] = [];
  for (const ch of channels) {
    const xs = series.map(s => s.channels[ch] || 0);
    for (const m of TARGET_BIOMARKERS) {
      const ys = weeklyBiomarkerValues(entries, m.cat, m.key, resolvedWeeks, now);
      // Filter to weeks where both a lab entry and at least one logged light session exist
      const x: number[] = [], y: number[] = [];
      for (let i = 0; i < xs.length; i++) {
        if (ys[i] != null && series[i]!.hasSession) { x.push(xs[i]!); y.push(ys[i]!); }
      }
      if (x.length < 4) continue;
      const r = pearson(x, y);
      if (r == null) continue;
      pairs.push({ channel: ch, biomarker: m.label, biomarkerKey: `${m.cat}.${m.key}`, r, n: x.length, lag: 0 });
    }
  }
  pairs.sort((a, b) => Math.abs(b.r) - Math.abs(a.r));
  return { pairs, weeks: resolvedWeeks, computedAt: now };
}

// Cache helpers — include lightweight content checksums so in-place edits
// or replacements invalidate the cache, not just array length changes.
let _cache: {key: string; value: SunCorrelations; computedAt: number} | null = null;
function cacheKey(ignoreContextToggles = false) {
  const p = state.currentProfile || 'default';
  const sun = state.importedData?.sunSessions || [];
  const dev = state.importedData?.deviceSessions || [];
  const entries = disclosedEntries(ignoreContextToggles);
  const doseSig = (doses: Record<string, unknown> | null | undefined) => doses
    ? Object.entries(doses).map(([k, v]) => `${k}=${v ?? ''}`).join(';')
    : '';
  const sunSig = sun.map(s => `${s?.id || ''}:${s?.endedAt || 0}:${s?.updatedAt || 0}:${doseSig(s?.doses)}`).join(',');
  const devSig = dev.map(s => `${s?.id || ''}:${s?.endedAt || 0}:${s?.updatedAt || 0}:${doseSig(s?.doses)}`).join(',');
  const entrySig = entries.map(e => {
    const markers = e?.markers as Record<string, unknown> | undefined;
    const vals = TARGET_BIOMARKERS.map(m => {
      const v = markers?.[`${m.cat}.${m.key}`];
      return v == null ? '' : String(v);
    }).join(':');
    return `${e?.date || ''}=${vals}`;
  }).join(',');
  const disclosureSig = ignoreContextToggles ? 'ignore-toggles' : getContextDisclosureFingerprint();
  return `${p}|${disclosureSig}|${sun.length}|${dev.length}|${entries.length}|${sunSig}|${devSig}|${entrySig}`;
}

export function getSunCorrelations({ ignoreContextToggles = false }: { ignoreContextToggles?: boolean } = {}) {
  const ignoreToggles = !!ignoreContextToggles;
  const key = cacheKey(ignoreToggles);
  if (_cache && _cache.key === key && Date.now() - _cache.computedAt < 60_000 * 60) {
    return _cache.value;
  }
  const value = computeSunCorrelations({ ignoreContextToggles: ignoreToggles });
  _cache = { key, value, computedAt: Date.now() };
  // The in-memory _cache covers the session lifetime. The previous code
  // also wrote `state.importedData.sunCorrelations = value` without
  // calling saveImportedData, so the persisted blob diverged from the
  // computed value and never sync'd to peers. Drop the half-persistence;
  // sun-context.js standard tier still calls getSunCorrelations() on
  // demand and the cache covers cross-page reads within a session.
  return value;
}
