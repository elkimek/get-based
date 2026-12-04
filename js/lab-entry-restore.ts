import type { LabEntryDraft } from './lab-entry.js';
import { mergeLabEntry } from './data-merge-lab-entries.js';
import { getLabEntryMarkerTombstoneAt, getLabEntryMarkerValueTimestamp, setLabEntryMarker } from './lab-entry.js';
import { recordLabPanelState, type LabPanelTombstones } from './lab-panel-deletions.js';

export function normalizePortableLabDate(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})(?:$|[T\s])/);
  if (!match) return null;
  const datePart = match[1]!;
  if (!Number.isFinite(Date.parse(trimmed)) || !Number.isFinite(Date.parse(datePart))) return null;
  return new Date(datePart).toISOString().slice(0, 10) === datePart ? datePart : null;
}

export function recordRestoredLabPanelState(data: { labPanelTombstones?: LabPanelTombstones }, entry: LabEntryDraft, at: number) {
  const validDate = normalizePortableLabDate(entry?.date);
  if (!validDate) return;
  const normalized = entry.date === validDate ? entry : { ...entry, date: validDate };
  recordLabPanelState(data, normalized, false, at);
}

// An explicit restore replaces supplied values, while retaining other markers
// on the same date and round-tripping entry-level context and deletion history.
export function mergeRestoredLabEntry(existing: LabEntryDraft, incoming: LabEntryDraft, now = Date.now()) {
  const restored = mergeLabEntry(existing, incoming);
  for (const [key, value] of Object.entries(incoming.markers || {})) {
    const deletedAt = getLabEntryMarkerTombstoneAt(incoming, key);
    if (deletedAt && deletedAt >= getLabEntryMarkerValueTimestamp(incoming, key)) continue;
    const source = Object.prototype.hasOwnProperty.call(incoming.markerSources || {}, key)
      ? incoming.markerSources![key]
      : Object.is(existing.markers?.[key], value) ? existing.markerSources?.[key] : null;
    setLabEntryMarker(restored, key, value, { now, source: source ? { ...source } : null });
  }
  if (existing.context || incoming.context) restored.context = { ...existing.context, ...incoming.context };
  if (existing.collectionContextSources || incoming.collectionContextSources) {
    restored.collectionContextSources = { ...existing.collectionContextSources, ...incoming.collectionContextSources };
  }
  return restored;
}
