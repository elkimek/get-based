import type { LabEntry } from '../types/lab-data.js';

/** Accepted edit/merge view: foreign metadata stays opaque until existing checks consume it. */
export interface LabEntryDraft {
  manualOriginals?: Record<string, unknown> | null;
  date?: unknown;
  markers?: Record<string, unknown> | null;
  markerSources?: Record<string, LabMarkerSource | null | undefined> | null;
  collectionContextSources?: Record<string, unknown> | null;
  context?: Record<string, unknown> | null;
  deletedMarkers?: Record<string, unknown> | null;
  updatedAt?: unknown;
  sourceFile?: unknown;
  sourceFiles?: unknown;
  [key: string]: unknown;
}
export interface LabMarkerSource {
  reported?: boolean;
  file?: unknown; at?: unknown; snapshotId?: unknown; derivedFrom?: readonly string[]; manuallyEdited?: unknown;
  ratioConventionVerified?: boolean;
}
interface LabEditOptions { now?: number | undefined; stamp?: boolean | undefined }
interface MarkerEditOptions extends LabEditOptions {
  source?: LabMarkerSource | null | undefined;
  clearSource?: boolean;
  recordTombstone?: boolean | undefined;
  overwrite?: boolean;
}
export type CreatedLabEntry = LabEntry & { updatedAt: number };
type OptionalLabEntry = LabEntryDraft | null | undefined;
export interface LabMarkerDeletion { changed: boolean; deletedKeys: string[]; removedEntry?: boolean }

// lab-entry.js - shared helpers for mutating one lab entry row.

export const LAB_ENTRY_MARKER_TOMBSTONES = 'deletedMarkers';
export const CANONICAL_INSULIN_MARKER_KEY = 'diabetes.insulin';
export const LEGACY_INSULIN_MARKER_KEYS = Object.freeze([
  'hormones.insulin',
  'diabetes.insulin_d',
]);

/**
 * Normalize an explicitly reported blood-draw time to the entry-level HH:MM
 * form used by contextual marker ranges. Deliberately reject free text here:
 * processing/report timestamps must never silently become collection times.
 *
 */
export function normalizeLabSampleTime(value: unknown) {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  const match = raw.match(/^(?:\d{4}-\d{2}-\d{2}[T\s])?(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(?:\s*(am|pm))?$/i);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2]);
  const meridiem = match[3]?.toLowerCase() || '';
  if (minute > 59) return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    if (meridiem === 'am') hour = hour === 12 ? 0 : hour;
    else hour = hour === 12 ? 12 : hour + 12;
  }
  if (hour > 23) return null;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}


export function normalizeLabFastingStatus(value: unknown) {
  if (value === true || value === false) return value;
  return null;
}

/**
 * Merge structured collection context into a lab entry without disturbing
 * cycle/illness/training context already attached to the same draw date.
 * A present null/unknown value clears only that field; omitted properties do
 * not change existing context.
 *
 */
export function setLabEntryCollectionContext(entry: OptionalLabEntry, patch: { sampleTime?: unknown; fasting?: unknown } = {}, opts: LabEditOptions & { sourceSnapshotId?: string | null } = {}) {
  if (!entry || typeof entry !== 'object' || !patch || typeof patch !== 'object') return false;
  const context = entry.context && typeof entry.context === 'object' && !Array.isArray(entry.context)
    ? { ...entry.context }
    : {};
  const sources = entry.collectionContextSources && typeof entry.collectionContextSources === 'object'
    ? { ...entry.collectionContextSources }
    : {};
  let changed = false;
  const updateSource = (field: string) => {
    if (typeof opts.sourceSnapshotId === 'string' && opts.sourceSnapshotId) {
      if (sources[field] !== opts.sourceSnapshotId) changed = true;
      sources[field] = opts.sourceSnapshotId;
    } else if (Object.prototype.hasOwnProperty.call(sources, field)) {
      delete sources[field];
      changed = true;
    }
  };
  if (Object.prototype.hasOwnProperty.call(patch, 'sampleTime')) {
    const sampleTime = normalizeLabSampleTime(patch.sampleTime);
    if (sampleTime) {
      if (context.sampleTime !== sampleTime) changed = true;
      context.sampleTime = sampleTime;
    } else if (Object.prototype.hasOwnProperty.call(context, 'sampleTime')) {
      delete context.sampleTime;
      changed = true;
    }
    updateSource('sampleTime');
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'fasting')) {
    const fasting = normalizeLabFastingStatus(patch.fasting);
    if (fasting !== null) {
      if (context.fasting !== fasting) changed = true;
      context.fasting = fasting;
    } else if (Object.prototype.hasOwnProperty.call(context, 'fasting')) {
      delete context.fasting;
      changed = true;
    }
    updateSource('fasting');
  }
  if (!changed) return false;
  if (Object.keys(context).length > 0) entry.context = context;
  else delete entry.context;
  if (Object.keys(sources).length > 0) entry.collectionContextSources = sources;
  else delete entry.collectionContextSources;
  if (Object.hasOwn(patch, 'fasting')) recalculateLabEntryHOMAIR(entry);
  if (opts.stamp !== false) stampLabEntryUpdated(entry, opts.now);
  return true;
}

function isInsulinMarkerKey(dotKey: string) {
  return dotKey === CANONICAL_INSULIN_MARKER_KEY || LEGACY_INSULIN_MARKER_KEYS.includes(dotKey);
}

function canonicalMarkerKey(dotKey: string) {
  return isInsulinMarkerKey(dotKey) ? CANONICAL_INSULIN_MARKER_KEY : dotKey;
}

function insulinValueKey(entry: OptionalLabEntry) {
  if (!entry?.markers) return null;
  return [CANONICAL_INSULIN_MARKER_KEY, ...LEGACY_INSULIN_MARKER_KEYS]
    .find(key => Object.prototype.hasOwnProperty.call(entry.markers, key)) || null;
}

export function normalizeTimestamp(value: unknown): number | null {
  if (Number.isFinite(value)) return value as number;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function ensureMarkerMap(entry: LabEntryDraft) {
  if (!entry.markers || typeof entry.markers !== 'object') entry.markers = {};
  return entry.markers;
}

function ensureMarkerSources(entry: LabEntryDraft) {
  if (!entry.markerSources || typeof entry.markerSources !== 'object') entry.markerSources = {};
  return entry.markerSources;
}

function ensureMarkerTombstones(entry: LabEntryDraft) {
  if (!entry[LAB_ENTRY_MARKER_TOMBSTONES] || typeof entry[LAB_ENTRY_MARKER_TOMBSTONES] !== 'object') {
    entry[LAB_ENTRY_MARKER_TOMBSTONES] = {};
  }
  return entry[LAB_ENTRY_MARKER_TOMBSTONES];
}

export function stampLabEntryUpdated(entry: OptionalLabEntry, now = Date.now()) {
  if (!entry || typeof entry !== 'object') return now;
  entry.updatedAt = now;
  return now;
}

export function createLabEntry(date: string, opts: { now?: number | undefined } = {}): CreatedLabEntry {
  const now = Number.isFinite(opts.now) ? opts.now as number : Date.now();
  return { date, markers: {}, updatedAt: now };
}

export function recalculateLabEntryHOMAIR(entry: OptionalLabEntry) {
  if (!entry?.markers) return;
  if (getLabEntryMarkerTombstoneAt(entry, 'diabetes.homaIR') > 0) {
    delete entry.markers['diabetes.homaIR'];
    if (entry.markerSources) delete entry.markerSources['diabetes.homaIR'];
    return;
  }
  const reported = entry.markers['diabetes.homaIR'];
  if (entry.markerSources?.['diabetes.homaIR']?.reported === true && typeof reported === 'number' && Number.isFinite(reported)) return;
  const glucose = entry.markers['biochemistry.glucose'];
  const insulinKey = insulinValueKey(entry);
  const insulin = insulinKey ? entry.markers[insulinKey] : undefined;
  if (entry.context?.fasting !== false && typeof glucose === 'number' && Number.isFinite(glucose) && typeof insulin === 'number' && Number.isFinite(insulin)) {
    entry.markers['diabetes.homaIR'] = Math.round(((glucose as number) * (insulin as number)) / 22.5 * 100) / 100;
    const glucoseSource = entry.markerSources?.['biochemistry.glucose'];
    const insulinSource = insulinKey ? entry.markerSources?.[insulinKey] : undefined;
    const sharedSnapshotId = glucoseSource?.snapshotId && glucoseSource.snapshotId === insulinSource?.snapshotId
      ? glucoseSource.snapshotId
      : null;
    if (sharedSnapshotId) {
      ensureMarkerSources(entry)['diabetes.homaIR'] = {
        file: glucoseSource!.file || insulinSource!.file || null,
        at: Math.max(normalizeTimestamp(glucoseSource!.at) || 0, normalizeTimestamp(insulinSource!.at) || 0) || Date.now(),
        snapshotId: sharedSnapshotId,
        derivedFrom: ['biochemistry.glucose', insulinKey || CANONICAL_INSULIN_MARKER_KEY],
      };
    } else if (entry.markerSources) {
      const current = entry.markerSources['diabetes.homaIR'];
      if (current?.file === null && !current.snapshotId && current.derivedFrom?.length) {
        entry.markerSources['diabetes.homaIR'] = { ...current, at: Math.max(normalizeTimestamp(glucoseSource?.at) || 0, normalizeTimestamp(insulinSource?.at) || 0, normalizeTimestamp(entry.updatedAt) || 0), derivedFrom: ['biochemistry.glucose', insulinKey || CANONICAL_INSULIN_MARKER_KEY] };
      } else delete entry.markerSources['diabetes.homaIR'];
    }
  } else {
    delete entry.markers['diabetes.homaIR'];
    if (entry.markerSources) delete entry.markerSources['diabetes.homaIR'];
  }
}

export function labEntryMarkerAffectsHOMAIR(dotKey: string) {
  return dotKey === 'biochemistry.glucose'
    || isInsulinMarkerKey(dotKey);
}

export function isSnapshotDerivedHOMAIR(entry: OptionalLabEntry, dotKey: string) {
  if (dotKey !== 'diabetes.homaIR') return false;
  if (entry?.markerSources?.[dotKey]?.reported === true) return false;
  const glucoseSource = entry?.markerSources?.['biochemistry.glucose'];
  const insulinKey = insulinValueKey(entry);
  const insulinSource = insulinKey ? entry?.markerSources?.[insulinKey] : undefined;
  return !!(glucoseSource?.snapshotId && glucoseSource.snapshotId === insulinSource?.snapshotId);
}

function affectsHOMAIR(dotKey: string, keys: readonly string[] = []) {
  return labEntryMarkerAffectsHOMAIR(dotKey) || keys.some(labEntryMarkerAffectsHOMAIR);
}

export function getLabEntryMarkerTombstones(entry: OptionalLabEntry) {
  const tombstones = entry?.[LAB_ENTRY_MARKER_TOMBSTONES];
  return tombstones && typeof tombstones === 'object' && !Array.isArray(tombstones)
    ? tombstones
    : {};
}

export function hasLabEntryMarkerTombstones(entry: OptionalLabEntry) {
  return Object.keys(getLabEntryMarkerTombstones(entry)).length > 0;
}

export function getLabEntryMarkerTombstoneAt(entry: OptionalLabEntry, dotKey: string) {
  const ts = normalizeTimestamp(getLabEntryMarkerTombstones(entry)[dotKey]);
  return ts === null ? 0 : ts;
}

export function getLabEntryMarkerValueTimestamp(entry: OptionalLabEntry, dotKey: string) {
  const sourceTs = normalizeTimestamp(entry?.markerSources?.[dotKey]?.at);
  if (sourceTs !== null) return sourceTs;
  const updatedTs = normalizeTimestamp(entry?.updatedAt);
  if (updatedTs !== null) return updatedTs;
  if (typeof entry?.date === 'string') {
    const parsed = Date.parse(entry.date);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

export function clearLabEntryMarkerTombstone(entry: OptionalLabEntry, dotKey: string) {
  const tombstones = entry?.[LAB_ENTRY_MARKER_TOMBSTONES];
  if (!tombstones || typeof tombstones !== 'object') return;
  delete tombstones[dotKey];
  if (Object.keys(tombstones).length === 0) delete entry[LAB_ENTRY_MARKER_TOMBSTONES];
}

export function markLabEntryMarkerDeleted(entry: OptionalLabEntry, dotKey: string, now = Date.now()) {
  if (!entry || typeof entry !== 'object' || !dotKey) return;
  ensureMarkerTombstones(entry)[dotKey] = now;
}

function moveLabManualOriginal(entry: LabEntryDraft, from: string, to: string, overwrite = false): boolean {
  const originals = entry.manualOriginals;
  if (from === to || !originals || !Object.hasOwn(originals, from)) return false;
  if (overwrite || !Object.hasOwn(originals, to)) Object.defineProperty(originals, to, { value: originals[from], enumerable: true, configurable: true, writable: true });
  delete originals[from]; return true;
}
export function setLabEntryMarker<T extends OptionalLabEntry>(entry: T, dotKey: string, value: unknown, opts: MarkerEditOptions = {}): T | null {
  if (!entry || typeof entry !== 'object' || !dotKey) return null;
  const now = Number.isFinite(opts.now) ? opts.now : Date.now();
  const storageKey = canonicalMarkerKey(dotKey);
  const keys = [storageKey];

  if (storageKey === CANONICAL_INSULIN_MARKER_KEY) {
    for (const legacyKey of LEGACY_INSULIN_MARKER_KEYS) {
      moveLabManualOriginal(entry, legacyKey, storageKey);
      if (entry.markers) delete entry.markers[legacyKey];
      if (entry.markerSources) delete entry.markerSources[legacyKey];
      clearLabEntryMarkerTombstone(entry, legacyKey);
    }
  }

  for (const key of keys) {
    ensureMarkerMap(entry)[key] = value;
    clearLabEntryMarkerTombstone(entry, key);
    if (Object.prototype.hasOwnProperty.call(opts, 'source')) {
      if (opts.source == null) {
        if (entry.markerSources) delete entry.markerSources[key];
      } else {
        ensureMarkerSources(entry)[key] = opts.source;
        if (opts.stamp !== false && (opts.source.snapshotId || opts.source.file) && !opts.source.manuallyEdited) { entry.manualOriginals ||= {}; entry.manualOriginals[key] = null; }
      }
    } else if (opts.clearSource && entry.markerSources) {
      delete entry.markerSources[key];
    }
  }
  if (affectsHOMAIR(storageKey, keys)) recalculateLabEntryHOMAIR(entry);
  if (opts.stamp !== false) stampLabEntryUpdated(entry, now);
  return entry;
}

export function syncLabEntryInsulinMirror(entry: OptionalLabEntry, opts: LabEditOptions = {}) {
  if (!entry?.markers) return false;
  const now = Number.isFinite(opts.now) ? opts.now : Date.now();
  const sourceKey = insulinValueKey(entry);
  if (!sourceKey) return false;
  moveLabManualOriginal(entry, sourceKey, CANONICAL_INSULIN_MARKER_KEY);
  const markerSource = entry.markerSources?.[sourceKey];
  entry.markers[CANONICAL_INSULIN_MARKER_KEY] = entry.markers[sourceKey];
  if (markerSource) {
    ensureMarkerSources(entry)[CANONICAL_INSULIN_MARKER_KEY] = markerSource;
  }
  clearLabEntryMarkerTombstone(entry, CANONICAL_INSULIN_MARKER_KEY);
  for (const legacyKey of LEGACY_INSULIN_MARKER_KEYS) {
    moveLabManualOriginal(entry, legacyKey, CANONICAL_INSULIN_MARKER_KEY);
    delete entry.markers[legacyKey];
    if (entry.markerSources) delete entry.markerSources[legacyKey];
    clearLabEntryMarkerTombstone(entry, legacyKey);
  }
  recalculateLabEntryHOMAIR(entry);
  if (opts.stamp !== false) stampLabEntryUpdated(entry, now);
  return true;
}

export function deleteLabEntryMarker(entry: OptionalLabEntry, dotKey: string, opts: MarkerEditOptions = {}): LabMarkerDeletion {
  if (!entry || typeof entry !== 'object' || !dotKey) return { changed: false, deletedKeys: [] };
  const now = Number.isFinite(opts.now) ? opts.now : Date.now();
  const keys = isInsulinMarkerKey(dotKey)
    ? [CANONICAL_INSULIN_MARKER_KEY, ...LEGACY_INSULIN_MARKER_KEYS]
    : [dotKey];
  const deletedKeys: string[] = [];

  for (const key of keys) {
    const hadValue = !!(entry.markers && Object.prototype.hasOwnProperty.call(entry.markers, key));
    const hadSource = !!(entry.markerSources && Object.prototype.hasOwnProperty.call(entry.markerSources, key));
    const hadOriginal = !!entry.manualOriginals && Object.hasOwn(entry.manualOriginals, key);
    if (!hadValue && !hadSource && !hadOriginal) continue;
    if (entry.markers) delete entry.markers[key];
    if (entry.markerSources) delete entry.markerSources[key];
    if (entry.manualOriginals) delete entry.manualOriginals[key];
    if (opts.recordTombstone !== false) markLabEntryMarkerDeleted(entry, key, now);
    deletedKeys.push(key);
  }
  if (deletedKeys.length && affectsHOMAIR(dotKey, deletedKeys)) recalculateLabEntryHOMAIR(entry);
  if (deletedKeys.length && opts.stamp !== false) stampLabEntryUpdated(entry, now);
  return { changed: deletedKeys.length > 0, deletedKeys };
}

export function renameLabEntryMarker(entry: OptionalLabEntry, fromKey: string, toKey: string, opts: MarkerEditOptions = {}) {
  if (!entry || typeof entry !== 'object' || !fromKey || !toKey || fromKey === toKey) return false;
  let changed = false;
  const toTombstoneAt = getLabEntryMarkerTombstoneAt(entry, toKey);
  if (moveLabManualOriginal(entry, fromKey, toKey, opts.overwrite)) changed = true;
  const markers = entry.markers && typeof entry.markers === 'object' ? entry.markers : null;
  if (markers && Object.prototype.hasOwnProperty.call(markers, fromKey)) {
    if (opts.overwrite || !Object.prototype.hasOwnProperty.call(markers, toKey)) {
      markers[toKey] = markers[fromKey];
    }
    delete markers[fromKey];
    changed = true;
  }
  const sources = entry.markerSources && typeof entry.markerSources === 'object' ? entry.markerSources : null;
  if (sources && Object.prototype.hasOwnProperty.call(sources, fromKey)) {
    if (opts.overwrite || !Object.prototype.hasOwnProperty.call(sources, toKey)) {
      sources[toKey] = sources[fromKey];
    }
    delete sources[fromKey];
    changed = true;
  }
  clearLabEntryMarkerTombstone(entry, fromKey);
  if (changed) {
    clearLabEntryMarkerTombstone(entry, toKey);
    if (affectsHOMAIR(fromKey) || affectsHOMAIR(toKey)) recalculateLabEntryHOMAIR(entry);
    if (opts.stamp !== false) {
      const baseNow = Number.isFinite(opts.now) ? opts.now as number : Date.now();
      const stamped = Math.max(baseNow, toTombstoneAt ? toTombstoneAt + 1 : 0);
      stampLabEntryUpdated(entry, stamped);
      if (sources && Object.prototype.hasOwnProperty.call(sources, toKey) && sources[toKey]) {
        const sourceAt = normalizeTimestamp(sources[toKey]!.at) || 0;
        if (toTombstoneAt && sourceAt <= toTombstoneAt) {
          sources[toKey] = { ...sources[toKey], at: stamped };
        }
      }
    } else if (toTombstoneAt > 0 && getLabEntryMarkerValueTimestamp(entry, toKey) <= toTombstoneAt) {
      // Migration callers pass stamp:false to keep entry.updatedAt untouched,
      // but the renamed marker's source timestamp must still beat any older target
      // tombstone so cross-device mergeLabEntry does not drop it again.
      const targetSources = (entry.markerSources && typeof entry.markerSources === 'object')
        ? entry.markerSources
        : (entry.markerSources = {});
      targetSources[toKey] = { ...(targetSources[toKey] || {}), at: toTombstoneAt + 1 };
    }
  }
  return changed;
}

export function isLabEntryEmpty(entry: OptionalLabEntry) {
  return !entry?.markers || Object.keys(entry.markers).length === 0;
}

export function isLabEntryRemovable(entry: OptionalLabEntry) {
  return isLabEntryEmpty(entry) && !hasLabEntryMarkerTombstones(entry);
}
