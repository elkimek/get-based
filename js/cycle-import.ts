import { CYCLE_IMPORT_ACTION, cycleImportSourceLabel as sourceLabel, renderCycleImportPicker, renderCycleImportSummary } from './cycle-import-rendering.js';
// cycle-import.js - menstrual-cycle import adapters, preview, commit, deletion.

import {renderHTML as renderCyclePreview} from './components/CycleImportPreview.svelte.html.js';
import {cycleImportClasses} from './cycle-import-classes.js';
import {projectCycleImportPeriodRows, projectCycleImportPreview} from './cycle-import-presentation.js';
import type { CycleFlow } from './cycle-summary.js';
import type { CycleImportObservation } from './cycle-import-adapters.js';
import type { CycleImportData } from './cycle-import-mutations.js';
import type { CycleFileContext, CycleZipEntry } from './cycle-import-file.js';

type ParsedCycleImport = NonNullable<ReturnType<typeof parseDripCycleCsv>>;
type CycleImportPreviewData = CycleImportData & Partial<Pick<ParsedCycleImport, 'sourceLabel' | 'warnings' | 'detectedRange'>>;
type CycleCommitResult = Awaited<ReturnType<typeof commitCycleImport>>;
interface PendingCycleImport {
  parsed: CycleImportPreviewData;
  conflictMode: string;
  isCurrent: () => boolean;
  committing: boolean;
  cleanup?: (() => void) | undefined;
  resolve: (value: CycleCommitResult | null) => void;
}
interface CycleImportAdapter {
  id: string;
  sourceLabel: string;
  detect: (context: CycleFileContext) => boolean;
  parse: (context: CycleFileContext) => Promise<ParsedCycleImport | null>;
}

import { getErrorMessage } from './caught-error.js';
import { state } from './state.js';
import { buildCycleImportPlan, commitCycleImport, deleteCycleImportFromProfile, deleteCycleSourceFromProfile } from './cycle-import-mutations.js';
export { buildCycleImportPlan, commitCycleImport, deleteCycleImportFromProfile, deleteCycleSourceFromProfile, clearCycleProfileData } from './cycle-import-mutations.js';
import { closeModalOverlay, openModalOverlay } from './modal-lifecycle.js';
import { endTour } from './tour.js';
import { showConfirmDialog, showNotification } from './utils.js';
import {
  loadCycleImportStylesheetRuntime, navigateCycleViewRuntime, openCycleEditorRuntime,
} from './cycle-runtime.js';
import {
  safeCycleISODate,
  stitchCyclePeriodsFromObservations,
} from './cycle-summary.js';
import {
  resultImportId,
  looksLikeClueCycleJson,
  looksLikeDripCycleCsv,
  looksLikeNaturalCyclesCsv,
  parseClueCycleJson,
  parseDripCycleCsv,
  parseNaturalCyclesCsv,
  parseNaturalCyclesCsvBundle,
} from './cycle-import-adapters.js';
import {
  appleHealthArchiveEntry,
  buildCycleFileContext,
  clueArchiveEntries,
  cycleFileKind,
  naturalCyclesArchiveEntries,
} from './cycle-import-file.js';

let pendingCycleImport: PendingCycleImport | null = null;
let previewGeneration = 0;
function cycleViewOwner() {
  const profileId = state.currentProfile;
  const data = state.importedData;
  return () => state.currentProfile === profileId && state.importedData === data;
}

function navigateCycleImportView(category: string) {
  return navigateCycleViewRuntime(category);
}

async function openCycleEditorFromImport() {
  openCycleEditorRuntime();
}

export function renderCycleImportPickerControls() {
  return renderCycleImportPicker();
}

function isoDateFromApple(value: unknown) {
  return safeCycleISODate(String(value || '').slice(0, 10));
}
function dateRangeForObservations(observations: readonly Pick<CycleImportObservation, 'date'>[]) {
  const dates = observations.map(row => row.date).filter(Boolean).sort();
  return { firstDate: dates[0] || null, lastDate: dates[dates.length - 1] || null };
}

const APPLE_FLOW: Record<string, CycleFlow | null> = {
  HKCategoryValueMenstrualFlowUnspecified: 'moderate',
  HKCategoryValueMenstrualFlowLight: 'light',
  HKCategoryValueMenstrualFlowMedium: 'moderate',
  HKCategoryValueMenstrualFlowHeavy: 'heavy',
  HKCategoryValueMenstrualFlowNone: null,
};
const APPLE_OVULATION: Record<string, string> = {
  HKCategoryValueOvulationTestResultPositive: 'positive',
  HKCategoryValueOvulationTestResultNegative: 'negative',
  HKCategoryValueOvulationTestResultIndeterminate: 'indeterminate',
  HKCategoryValueOvulationTestResultLuteinizingHormoneSurge: 'positive',
};
const APPLE_FLOW_PRIORITY: Record<string, number> = { spotting: 0, light: 1, moderate: 2, heavy: 3 };
const RECORD_RE = /<Record\b([^>]*?)\/?>/g;
const ATTR_RE = /(\w+)="([^"]*)"/g;

function parseAppleAttrs(raw: string) {
  const attrs: Record<string, string> = {};
  ATTR_RE.lastIndex = 0;
  let match;
  while ((match = ATTR_RE.exec(raw)) !== null) attrs[match[1]!] = match[2]!;
  return attrs;
}
function addObservation(map: Map<string, CycleImportObservation>, source: string, date: string | null, patch: Partial<CycleImportObservation>) {
  if (!date) return;
  const key = `${source}|${date}`;
  const row = map.get(key) || { source, date };
  const next = { ...row, ...patch };
  if (patch.bleeding) {
    const previous = row.bleeding;
    const previousPriority = previous && !previous.excluded ? APPLE_FLOW_PRIORITY[previous.flow as string] ?? -1 : -1;
    const nextPriority = !patch.bleeding.excluded ? APPLE_FLOW_PRIORITY[patch.bleeding.flow as string] ?? -1 : -1;
    next.bleeding = !previous || nextPriority >= previousPriority ? { ...previous, ...patch.bleeding } : previous;
  }
  map.set(key, next);
}
function processAppleCycleRecord(attrsRaw: string, byKey: Map<string, CycleImportObservation>) {
  if (!/HKCategoryTypeIdentifier(MenstrualFlow|IntermenstrualBleeding|OvulationTestResult|CervicalMucusQuality)/.test(attrsRaw)) return;
  const attrs = parseAppleAttrs(attrsRaw);
  const date = isoDateFromApple(attrs.startDate || attrs.creationDate);
  if (!date) return;
  if (attrs.type === 'HKCategoryTypeIdentifierMenstrualFlow') {
    if (Object.prototype.hasOwnProperty.call(APPLE_FLOW, attrs.value!)) {
      const flow = APPLE_FLOW[attrs.value!];
      if (flow) addObservation(byKey, 'apple_health', date, { bleeding: { flow, excluded: false, intermenstrual: false } });
    }
  } else if (attrs.type === 'HKCategoryTypeIdentifierIntermenstrualBleeding') {
    addObservation(byKey, 'apple_health', date, { bleeding: { flow: 'spotting', excluded: true, intermenstrual: true } });
  } else if (attrs.type === 'HKCategoryTypeIdentifierOvulationTestResult') {
    const mapped = Object.prototype.hasOwnProperty.call(APPLE_OVULATION, attrs.value!) ? APPLE_OVULATION[attrs.value!] : undefined;
    addObservation(byKey, 'apple_health', date, { ovulationTest: mapped || String(attrs.value || '').replace('HKCategoryValueOvulationTestResult', '').toLowerCase() });
  } else if (attrs.type === 'HKCategoryTypeIdentifierCervicalMucusQuality') {
    addObservation(byKey, 'apple_health', date, { cervicalMucus: { quality: String(attrs.value || '').replace('HKCategoryValueCervicalMucusQuality', '').toLowerCase() } });
  }
}
function finalizeAppleHealthCycleImport(byKey: Map<string, CycleImportObservation>, fileName: string) {
  const observations = Array.from(byKey.values()).sort((a, b) => a.date.localeCompare(b.date));
  if (observations.length === 0) return null;
  const importId = resultImportId('apple_health', fileName);
  const periods = stitchCyclePeriodsFromObservations(observations, {
    source: 'apple_health',
    importId,
    updatedAt: new Date().toISOString(),
  });
  return {
    source: 'apple_health',
    sourceLabel: 'Apple Health',
    sourceFile: fileName,
    importId,
    observations: observations.map(row => ({ ...row, importId })),
    periods,
    warnings: periods.length === 0 ? ['Apple Health had cycle observations, but no menstrual-flow episodes were derived.'] : [],
    detectedRange: dateRangeForObservations(observations),
  };
}

export function parseAppleHealthCycleXml(xmlText: string, fileName = 'apple-health-export.xml') {
  const byKey = new Map<string, CycleImportObservation>();
  RECORD_RE.lastIndex = 0;
  let match;
  while ((match = RECORD_RE.exec(xmlText)) !== null) processAppleCycleRecord(match[1]!, byKey);
  return finalizeAppleHealthCycleImport(byKey, fileName);
}
export async function parseAppleHealthCycleBlob(blob: Blob, fileName = 'apple-health-export.xml', onProgress: ((progress: { stage: string; pct: number }) => void) | null = null) {
  if (blob.size > MAX_APPLE_HEALTH_CYCLE_XML_BYTES) {
    throw new Error('Apple Health export.xml exceeds the maximum supported size.');
  }
  const byKey = new Map<string, CycleImportObservation>();
  const reader = blob.stream()
    .pipeThrough(new TextDecoderStream('utf-8'))
    .getReader();
  let buffer = '';
  let bytesRead = 0;
  const totalSize = blob.size || 0;

  const flushLine = (line: string) => {
    if (line.indexOf('<Record') === -1) return;
    RECORD_RE.lastIndex = 0;
    let match;
    while ((match = RECORD_RE.exec(line)) !== null) processAppleCycleRecord(match[1]!, byKey);
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    bytesRead += value.length;
    if (bytesRead > MAX_APPLE_HEALTH_CYCLE_XML_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Error('Apple Health export.xml exceeds the maximum supported size.');
    }
    let nlIdx;
    while ((nlIdx = buffer.indexOf('\n')) !== -1) {
      flushLine(buffer.slice(0, nlIdx));
      buffer = buffer.slice(nlIdx + 1);
    }
    if (buffer.length > 65_536) {
      const lastClose = buffer.lastIndexOf('>');
      if (lastClose >= 0) {
        flushLine(buffer.slice(0, lastClose + 1));
        buffer = buffer.slice(lastClose + 1);
      }
      if (buffer.length > 65_536) buffer = '';
    }
    if (totalSize && onProgress) onProgress({ stage: 'parsing-cycle', pct: Math.round((bytesRead / totalSize) * 35 + 40) });
  }
  if (buffer.length) flushLine(buffer);
  return finalizeAppleHealthCycleImport(byKey, fileName);
}

export function isAppleHealthCycleFile(file: Parameters<typeof cycleFileKind>[0]) {
  return cycleFileKind(file) === 'xml';
}

const MAX_CYCLE_ZIP_ENTRIES = 100;
const MAX_CYCLE_TEXT_BYTES = 20 * 1024 * 1024;
const MAX_APPLE_HEALTH_CYCLE_XML_BYTES = 128 * 1024 * 1024;
const MAX_CYCLE_ZIP_EXPANSION_RATIO = 100;

type CycleZipEntryWithMeta = CycleZipEntry & { _data?: { uncompressedSize?: unknown; compressedSize?: unknown } };

function checkZipEntryMetadataBudget(entry: CycleZipEntry, maxBytes: number, errorMessage: string, archiveSize?: number) {
  const meta = (entry as CycleZipEntryWithMeta)._data;
  const declared = Number(meta?.uncompressedSize);
  const compressed = Number(meta?.compressedSize);
  const basisCompressed = Number.isFinite(compressed) && compressed > 0
    ? compressed
    : (Number.isFinite(archiveSize) && (archiveSize as number) > 0 ? (archiveSize as number) : 0);
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error(errorMessage);
  if (Number.isFinite(declared) && declared > MAX_CYCLE_TEXT_BYTES && basisCompressed > 0 && declared / basisCompressed > MAX_CYCLE_ZIP_EXPANSION_RATIO) {
    throw new Error(errorMessage);
  }
  return basisCompressed;
}

async function readBoundedCycleZipBytes(entry: CycleZipEntry, maxBytes: number, errorMessage: string, archiveSize?: number): Promise<BlobPart[]> {
  const basisCompressed = checkZipEntryMetadataBudget(entry, maxBytes, errorMessage, archiveSize);
  if (typeof entry.internalStream === 'function') {
    return new Promise<BlobPart[]>((resolve, reject) => {
      const parts: BlobPart[] = [];
      let total = 0;
      let settled = false;
      const stream = entry.internalStream!('uint8array');
      stream
        .on('data', chunk => {
          if (settled) return;
          total += chunk.byteLength;
          const suspiciousRatio = total > MAX_CYCLE_TEXT_BYTES && basisCompressed > 0 && total / basisCompressed > MAX_CYCLE_ZIP_EXPANSION_RATIO;
          if (total > maxBytes || suspiciousRatio) {
            settled = true;
            try { stream.pause?.(); } catch {}
            reject(new Error(errorMessage));
            return;
          }
          parts.push(new Uint8Array(chunk));
        })
        .on('end', () => { if (!settled) { settled = true; resolve(parts); } })
        .on('error', err => { if (!settled) { settled = true; reject(err); } })
        .resume();
    });
  }
  if (maxBytes > MAX_CYCLE_TEXT_BYTES) {
    throw new Error('Streaming ZIP decompression is required for Apple Health archives.');
  }
  const blob = await entry.async('blob');
  if (blob.size > maxBytes) throw new Error(errorMessage);
  return [blob];
}

async function parseAppleHealthCycleZipEntry(entry: CycleZipEntry, fileName: string, archiveSize?: number) {
  const errorMessage = 'Apple Health export.xml exceeds the maximum supported size.';
  const basisCompressed = checkZipEntryMetadataBudget(entry, MAX_APPLE_HEALTH_CYCLE_XML_BYTES, errorMessage, archiveSize);
  if (typeof entry.internalStream === 'function') {
    return new Promise<ReturnType<typeof finalizeAppleHealthCycleImport>>((resolve, reject) => {
      const byKey = new Map<string, CycleImportObservation>();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let total = 0;
      let settled = false;
      const flushLine = (line: string) => {
        if (line.indexOf('<Record') === -1) return;
        RECORD_RE.lastIndex = 0;
        let match;
        while ((match = RECORD_RE.exec(line)) !== null) processAppleCycleRecord(match[1]!, byKey);
      };
      const feedText = (chunkText: string) => {
        buffer += chunkText;
        let nlIdx;
        while ((nlIdx = buffer.indexOf('\n')) !== -1) {
          flushLine(buffer.slice(0, nlIdx));
          buffer = buffer.slice(nlIdx + 1);
        }
        if (buffer.length > 65_536) {
          const lastClose = buffer.lastIndexOf('>');
          if (lastClose >= 0) {
            flushLine(buffer.slice(0, lastClose + 1));
            buffer = buffer.slice(lastClose + 1);
          }
          if (buffer.length > 65_536) buffer = '';
        }
      };
      const stream = entry.internalStream!('uint8array');
      stream
        .on('data', chunk => {
          if (settled) return;
          total += chunk.byteLength;
          const suspiciousRatio = total > MAX_CYCLE_TEXT_BYTES && basisCompressed > 0 && total / basisCompressed > MAX_CYCLE_ZIP_EXPANSION_RATIO;
          if (total > MAX_APPLE_HEALTH_CYCLE_XML_BYTES || suspiciousRatio) {
            settled = true;
            try { stream.pause?.(); } catch {}
            reject(new Error(errorMessage));
            return;
          }
          feedText(decoder.decode(chunk, { stream: true }));
        })
        .on('end', () => {
          if (settled) return;
          settled = true;
          feedText(decoder.decode());
          if (buffer.length) flushLine(buffer);
          resolve(finalizeAppleHealthCycleImport(byKey, fileName));
        })
        .on('error', err => { if (!settled) { settled = true; reject(err); } })
        .resume();
    });
  }
  const parts = await readBoundedCycleZipBytes(entry, MAX_APPLE_HEALTH_CYCLE_XML_BYTES, errorMessage, archiveSize);
  return parseAppleHealthCycleBlob(new Blob(parts, { type: 'text/xml' }), fileName);
}

async function readBoundedCycleZipText(entry: CycleZipEntry, budget: { remaining: number }, errorMessage: string): Promise<string> {
  if (budget.remaining <= 0) throw new Error(errorMessage);
  if (typeof entry.internalStream === 'function') {
    const parts = await readBoundedCycleZipBytes(entry, budget.remaining, errorMessage);
    let total = 0;
    for (const part of parts) total += (part as Uint8Array).byteLength;
    budget.remaining -= total;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) { const u8 = part as Uint8Array; out.set(u8, offset); offset += u8.byteLength; }
    return new TextDecoder('utf-8').decode(out);
  }
  const text = await entry.async('text');
  const size = new TextEncoder().encode(text).byteLength;
  if (size > budget.remaining) throw new Error(errorMessage);
  budget.remaining -= size;
  return text;
}

export const CYCLE_IMPORT_ADAPTERS = Object.freeze<CycleImportAdapter[]>([
  {
    id: 'apple_health',
    sourceLabel: 'Apple Health',
    detect: context => context.kind === 'xml' || !!appleHealthArchiveEntry(context),
    parse: async context => {
      if (context.kind === 'xml') {
        return parseAppleHealthCycleBlob(context.file, context.file.name || 'apple-health-export.xml');
      }
      const entry = appleHealthArchiveEntry(context);
      return entry
        ? parseAppleHealthCycleZipEntry(entry, context.file.name || 'apple-health-export.xml', context.file.size)
        : null;
    },
  },
  {
    id: 'clue',
    sourceLabel: 'Clue',
    detect: context => context.kind === 'json'
      ? looksLikeClueCycleJson(context.text)
      : context.kind === 'zip' && clueArchiveEntries(context).length > 0,
    parse: async context => {
      if (context.kind === 'json') return parseClueCycleJson(context.text, context.file.name || 'clue-data.json');
      const entries = clueArchiveEntries(context);
      if (entries.length > MAX_CYCLE_ZIP_ENTRIES) throw new Error('Clue archive contains too many files.');
      const budget = { remaining: MAX_CYCLE_TEXT_BYTES };
      for (const entry of entries) {
        const text = await readBoundedCycleZipText(entry, budget, 'Clue archive exceeds the maximum supported size.');
        const parsed = parseClueCycleJson(text, context.file.name || entry.name);
        if (parsed) return parsed;
      }
      return null;
    },
  },
  {
    id: 'natural_cycles',
    sourceLabel: 'Natural Cycles',
    detect: context => (context.kind === 'csv' || context.kind === 'text')
      ? looksLikeNaturalCyclesCsv(context.text!, context.file.name)
      : context.kind === 'zip' && naturalCyclesArchiveEntries(context).length > 0,
    parse: async context => {
      if (context.kind === 'csv' || context.kind === 'text') return parseNaturalCyclesCsv(context.text!, context.file.name || 'tracking_data.csv');
      const entries = naturalCyclesArchiveEntries(context);
      if (entries.length > MAX_CYCLE_ZIP_ENTRIES) throw new Error('Natural Cycles archive contains too many files.');
      const files: Array<{ name: string | undefined; text: string }> = [];
      const budget = { remaining: MAX_CYCLE_TEXT_BYTES };
      for (const entry of entries) {
        const text = await readBoundedCycleZipText(entry, budget, 'Natural Cycles archive exceeds the maximum supported size.');
        files.push({ name: entry.name, text });
      }
      return parseNaturalCyclesCsvBundle(files, context.file.name || 'natural-cycles-export.zip');
    },
  },
  {
    id: 'drip',
    sourceLabel: 'Drip',
    detect: context => context.kind === 'csv' || context.kind === 'text',
    parse: async context => parseDripCycleCsv(context.text!, context.file.name || 'drip.csv'),
  },
]);

export async function isCycleImportFile(file: File) {
  const kind = cycleFileKind(file);
  if (kind === 'xml' || kind === 'zip' || String(file?.name || '').toLowerCase().endsWith('.cluedata')) return true;
  try {
    if (kind === 'json') return looksLikeClueCycleJson(await file.text());
    // Sniff a bounded local prefix before the lab-report confirmation. The
    // actual adapter still owns full parsing, preview and accepted commits.
    const prefix = await file.slice(0, 64 * 1024).text();
    return looksLikeNaturalCyclesCsv(prefix, file.name) || looksLikeDripCycleCsv(prefix);
  } catch { return false; }
}

export async function parseCycleImportFile(file: File | null | undefined) {
  if (!file) return null;
  const context = await buildCycleFileContext(file);
  return parseCycleImportContext(context);
}

async function parseCycleImportContext(context: CycleFileContext) {
  for (const adapter of CYCLE_IMPORT_ADAPTERS) {
    if (!await adapter.detect(context)) continue;
    const parsed = await adapter.parse(context);
    if (parsed) return parsed;
  }
  return null;
}

export { parseClueCycleJson, parseDripCycleCsv, parseNaturalCyclesCsv, parseNaturalCyclesCsvBundle } from './cycle-import-adapters.js';

function conflictSummary(plan: ReturnType<typeof buildCycleImportPlan>) {
  const count = plan.conflicts.length;
  return `${count} imported period${count !== 1 ? 's' : ''} overlap${count === 1 ? 's' : ''} existing entries.`;
}
function renderCycleImportPreview(parsed: CycleImportPreviewData, conflictMode = 'keep-existing') {
  const plan = buildCycleImportPlan(parsed, state.importedData.menstrualCycle, conflictMode);
  const source = parsed.sourceLabel || sourceLabel(parsed.source);
  const observationCount = parsed.observations?.length || 0;
  const conflictStarts = new Set(plan.conflicts.map(item => item.period.startDate));
  const importCount = plan.importedToApply.length;
  const confirmLabel = importCount ? `Import ${importCount} period${importCount !== 1 ? 's' : ''}`
    : observationCount ? `Import ${observationCount} daily observation${observationCount !== 1 ? 's' : ''}` : 'Complete import';
  return renderCyclePreview({view: projectCycleImportPreview({
    source, fileName: parsed.sourceFile || source,
    firstDate: parsed.detectedRange?.firstDate, lastDate: parsed.detectedRange?.lastDate,
    observationCount, periodCount: plan.importedPeriods.length, conflictCount: plan.conflicts.length,
    importCount, conflictMode, conflictSummary: conflictSummary(plan), warnings: parsed.warnings || [],
    rows: projectCycleImportPeriodRows(plan.importedPeriods, conflictStarts, conflictMode), confirmLabel,
  })});
}

export async function showCycleImportPreview(parsed: CycleImportPreviewData | null | undefined) {
  if (!parsed || (!parsed.observations?.length && !parsed.periods?.length)) {
    showNotification('No cycle data found in this file', 'info');
    return null;
  }
  const isCurrent = cycleViewOwner();
  const generation = ++previewGeneration;
  const previousPending = pendingCycleImport;
  pendingCycleImport = null;
  previousPending?.cleanup?.();
  previousPending?.resolve(null);
  try {
    await loadCycleImportStylesheetRuntime();
  } catch (err) {
    console.error('[cycle-import] Could not load import stylesheet:', err);
    showNotification('Could not load import review. Reload the app to finish updating, then try again.', 'error');
    return null;
  }
  if (!isCurrent() || generation !== previewGeneration) return null;
  return new Promise<CycleCommitResult | null>(resolve => {
    endTour({ openEmptyChat: false });
    const pending: PendingCycleImport = { parsed, conflictMode: 'keep-existing', resolve, isCurrent, committing: false };
    pendingCycleImport = pending;
    const overlay = document.getElementById('import-modal-overlay');
    const modal = document.getElementById('import-modal');
    if (!overlay || !modal) {
      pendingCycleImport = null;
      commitCycleImport(parsed).then(resolve).catch(err => {
        showNotification(`Cycle import failed: ${err.message}`, 'error');
        resolve(null);
      });
      return;
    }
    modal.removeAttribute('data-import-review-view');
    modal.setAttribute('data-cycle-import-view', '');
    modal.className = cycleImportClasses('modal import-preview-modal cycle-import-preview-modal');
    modal.innerHTML = renderCycleImportPreview(parsed);
    let wasShown = overlay.classList.contains('show');
    const onOverlayClick = (event: MouseEvent) => {
      if (event.target === overlay && pendingCycleImport === pending) closeCycleImportPreview(null);
    };
    const onKeydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && pendingCycleImport === pending && modal.hasAttribute('data-cycle-import-view')) {
        event.preventDefault();
        closeCycleImportPreview(null);
      }
    };
    const observer = typeof MutationObserver === 'function'
      ? new MutationObserver(() => {
        const shown = overlay.classList.contains('show');
        if (shown) { wasShown = true; return; }
        if (wasShown && pendingCycleImport === pending) {
          pendingCycleImport = null;
          pending.cleanup?.();
          pending.resolve(null);
        }
      })
      : null;
    overlay.addEventListener('click', onOverlayClick);
    document.addEventListener('keydown', onKeydown);
    observer?.observe(overlay, { attributes: true, attributeFilter: ['class'] });
    pending.cleanup = () => {
      overlay.removeEventListener('click', onOverlayClick);
      document.removeEventListener('keydown', onKeydown);
      observer?.disconnect();
    };
    openModalOverlay(overlay, { initialFocus: '[data-cycle-import-action="confirm"]', focusDelay: 50 });
    if (overlay.classList.contains('show')) wasShown = true;
  });
}

function closeCycleImportPreview(value: CycleCommitResult | null = null) {
  previewGeneration++;
  const pending = pendingCycleImport;
  pendingCycleImport = null;
  pending?.cleanup?.();
  closeModalOverlay('import-modal-overlay');
  pending?.resolve?.(value);
}

export async function handleCycleImportAction(event: Pick<Event, 'target'> & Partial<Pick<Event, 'type'>>) {
  const target = event.target instanceof Element ? event.target.closest(`[${CYCLE_IMPORT_ACTION}]`) : null;
  if (!(target instanceof HTMLElement)) return;
  const action = target.getAttribute(CYCLE_IMPORT_ACTION) || '';
  if (action === 'pick-file') {
    const input = target.closest('.cycle-section')?.querySelector('.cycle-import-file-input');
    if (!(input instanceof HTMLInputElement)) {
      showNotification('Cycle import is not available on this screen.', 'error');
      return;
    }
    input.value = '';
    input.click();
  } else if (action === 'select-file' && event.type === 'change' && target instanceof HTMLInputElement) {
    const file = target.files?.[0];
    target.value = '';
    if (file) await handleCycleImportFile(file);
  } else if (action === 'close') {
    closeCycleImportPreview(null);
  } else if (action === 'conflict-mode' && pendingCycleImport && target instanceof HTMLInputElement) {
    pendingCycleImport.conflictMode = target.value || 'keep-existing';
    const modal = document.getElementById('import-modal');
    if (modal) {
      modal.innerHTML = renderCycleImportPreview(pendingCycleImport.parsed, pendingCycleImport.conflictMode);
      const selectedRadio = Array.from(modal.querySelectorAll<HTMLInputElement>('input[data-cycle-import-action="conflict-mode"]'))
        .find(input => input.value === pendingCycleImport?.conflictMode);
      selectedRadio?.focus();
    }
  } else if (action === 'confirm' && pendingCycleImport) {
    const pending = pendingCycleImport;
    if (pending.committing || !pending.isCurrent()) return;
    pending.committing = true;
    target.setAttribute('disabled', 'true');
    try {
      let allowProfileSexChange = false;
      if (state.profileSex && state.profileSex !== 'female') {
        const sexLabel = state.profileSex.charAt(0).toUpperCase() + state.profileSex.slice(1);
        allowProfileSexChange = await showConfirmDialog(`This profile is set to ${sexLabel}. Cycle interpretation uses female reference ranges. Change the profile to Female and continue?`);
        if (!allowProfileSexChange) return;
      }
      if (pendingCycleImport !== pending || !pending.isCurrent()) return;
      const result = await commitCycleImport(pending.parsed, {
        conflictMode: pending.conflictMode, allowProfileSexChange,
      });
      if (pendingCycleImport !== pending) return;
      if (!pending.isCurrent()) { pendingCycleImport = null; pending.resolve(result); return; }
      showNotification(`Cycle import complete - ${result.periods} periods, ${result.observations} local observations`, 'success', 1200);
      closeCycleImportPreview(result);
      const didNavigate = navigateCycleImportView('body');
      setTimeout(() => {
        if (pending.isCurrent()) openCycleEditorFromImport().catch(error => showNotification(`Could not reopen cycle history: ${error.message}`, 'error'));
      }, didNavigate ? 1550 : 0);
    } catch (err) {
      if (pendingCycleImport === pending && pending.isCurrent()) showNotification(`Cycle import failed: ${getErrorMessage(err)}`, 'error');
    } finally {
      pending.committing = false;
      target.removeAttribute('disabled');
    }
  } else if (action === 'delete-source') {
    const isCurrent = cycleViewOwner();
    const source = target.dataset.cycleImportSource || '';
    if (!source || !await showConfirmDialog(`Remove all ${sourceLabel(source)} cycle data from this profile?`)) return;
    if (!isCurrent()) return;
    await deleteCycleSourceFromProfile(source);
    if (!isCurrent()) return;
    showNotification(`${sourceLabel(source)} cycle data removed`, 'info');
    await openCycleEditorFromImport();
  } else if (action === 'delete-import') {
    const isCurrent = cycleViewOwner();
    const importId = target.dataset.cycleImportImportId || '';
    if (!importId || !await showConfirmDialog('Remove this imported cycle batch?')) return;
    if (!isCurrent()) return;
    await deleteCycleImportFromProfile(importId);
    if (!isCurrent()) return;
    showNotification('Imported cycle batch removed', 'info');
    await openCycleEditorFromImport();
  }
}

export async function handleCycleImportFile(file: File) {
  const isCurrent = cycleViewOwner();
  let parsed: ParsedCycleImport | null = null;
  let importLabel = 'Cycle';
  try {
    const context = await buildCycleFileContext(file);
    if (!isCurrent()) return false;
    const appleHealthEntry = context.kind === 'zip' ? appleHealthArchiveEntry(context) : null;
    if (context.kind === 'xml' || appleHealthEntry) {
      importLabel = 'Apple Health';
      let xmlBlob: Blob;
      if (context.kind === 'xml') {
        if (context.file.size > MAX_APPLE_HEALTH_CYCLE_XML_BYTES) {
          throw new Error('Apple Health export.xml exceeds the maximum supported size.');
        }
        xmlBlob = context.file;
      } else {
        const parts = await readBoundedCycleZipBytes(
          appleHealthEntry as CycleZipEntry,
          MAX_APPLE_HEALTH_CYCLE_XML_BYTES,
          'Apple Health export.xml exceeds the maximum supported size.',
          file.size,
        );
        xmlBlob = new Blob(parts, { type: 'text/xml' });
      }
      const { importAppleHealthFile } = await import('./wearables-apple-health.js');
      if (!isCurrent()) return false;
      showNotification('Importing Apple Health data...', 'info', 1600);
      const result = await importAppleHealthFile(file, null, { xmlBlob });
      if (!isCurrent()) return true;
      const cycleSuffix = result.cycleImport ? ` + ${result.cycleImport.periods} cycle periods` : '';
      showNotification(`Apple Health imported - ${result.rows} days${cycleSuffix}`, 'success', 3000);
      if (result.cycleError) showNotification(`Cycle import skipped: ${result.cycleError}`, 'info', 5000);
      navigateCycleImportView('dashboard');
      return true;
    }
    parsed = await parseCycleImportContext(context);
  } catch (err) {
    showNotification(`${importLabel} import failed: ${getErrorMessage(err)}`, 'error');
    return false;
  }
  if (!isCurrent()) return false;
  if (!parsed) {
    showNotification('No cycle data found in this file', 'info');
    return false;
  }
  await showCycleImportPreview(parsed);
  return true;
}

export async function maybeHandleCycleTextImport(file: File, text: string) {
  const parsed = parseNaturalCyclesCsv(text, file.name || 'tracking_data.csv')
    || parseDripCycleCsv(text, file.name || 'cycle.csv');
  if (!parsed) return false;
  await showCycleImportPreview(parsed);
  return true;
}

export function renderCycleImportSummarySection(mc: unknown) {
  return renderCycleImportSummary(mc, source => () => sourceLabel(source));
}
