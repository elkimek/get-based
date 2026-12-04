import type { AdapterParsedMarker } from './adapters.js';
import type { AssistantFeatureRequestOptions } from './ai-feature-routing.js';

export interface ParsedAIImportMarker extends AdapterParsedMarker {
  value?: unknown; refMin?: number | null; refMax?: number | null; group?: string | null;
  [key: string]: unknown;
}
export interface ParsedAIImport {
  date?: string | null; testType?: string | null; labName?: string | null;
  sampleTime?: unknown; fasting?: unknown; markers?: ParsedAIImportMarker[] | null;
  [key: string]: unknown;
}
interface ImportUsage { inputTokens?: unknown; outputTokens?: unknown }
interface ImportPerformanceMetrics { timeToFirstTokenMs?: unknown; tokensPerSecond?: unknown; [key: string]: unknown }
export interface ImportDiagnostics {
  performance?: ImportPerformanceMetrics | null; streamFallback?: boolean; structuredOutputFallback?: boolean;
  [key: string]: unknown;
}
export interface ImportAIResult {
  text?: string; usage?: ImportUsage | null; truncated?: boolean;
  diagnostics?: ImportDiagnostics;
  [key: string]: unknown;
}
interface ImportPerformanceSample {
  usage?: ImportUsage | null;
  diagnostics?: ImportDiagnostics | null;
}
interface ImportPerformance { at?: number; prefillTps?: number; genTps?: number; [key: string]: unknown }
interface ImportAIProgressOptions {
  perfKey: string; estimatedPromptTokens?: number; onProgress?: ((percent: number, label: string) => unknown) | null;
}
interface ImportAIProgress { start(): void; onStream(text: string): void; finish(): void }
interface ImportAIInactiveProgress { start(): void; onStream: undefined; finish(): void }
type ImportError = { message?: unknown; name?: unknown } | null | undefined;

// pdf-import-ai-utils.js - AI request retry, JSON parsing, and accounting helpers.

import { AI_IMPORT_REQUEST_TIMEOUT_MS } from './api.js';
import { callAssistantFeatureAI } from './ai-feature-routing.js';
import { getAIProvider, getOllamaMainModel } from './api-provider-storage.js';
import { normalizeLabFastingStatus, normalizeLabSampleTime } from './lab-entry.js';
import { isDebugMode } from './utils.js';

export const IMPORT_COLLECTION_CONTEXT_PROMPT = `   - Also return sampleTime as HH:MM (24-hour time) only when the report explicitly labels a collection, draw, or specimen time. Never substitute received, accessioned, processed, analyzed, result, or report time. Return null if the collection time is absent or ambiguous.
   - Return fasting as true only when the report explicitly says fasting/fasted or uses an explicit fasting-specimen label such as fS-. Return false only when it explicitly says non-fasting. Do not infer fasting from the clock time, the tests ordered, or a glucose result; return null when unknown.`;

export function normalizeImportedCollectionContext(parsed: Record<string, unknown>) {
  return {
    sampleTime: normalizeLabSampleTime(parsed.sampleTime),
    fasting: normalizeLabFastingStatus(parsed.fasting),
  };
}

export const IMPORT_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    testType: { type: ['string', 'null'] },
    labName: { type: ['string', 'null'] },
    date: { type: ['string', 'null'] },
    sampleTime: { type: ['string', 'null'] },
    fasting: { type: ['boolean', 'null'] },
    markers: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          rawName: { type: 'string' },
          value: { type: ['number', 'string'] },
          mappedKey: { type: ['string', 'null'] },
          suggestedKey: { type: ['string', 'null'] },
          suggestedName: { type: ['string', 'null'] },
          suggestedCategoryLabel: { type: ['string', 'null'] },
          suggestedGroup: { type: ['string', 'null'] },
          unit: { type: ['string', 'null'] },
          refMin: { type: ['number', 'null'] },
          refMax: { type: ['number', 'null'] },
        },
        required: ['rawName', 'value', 'mappedKey', 'unit', 'refMin', 'refMax'],
      },
    },
  },
  required: ['testType', 'date', 'sampleTime', 'fasting', 'markers'],
};

export const IMPORT_CLASSIFICATION_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    testType: { type: 'string' },
    labName: { type: ['string', 'null'] },
  },
  required: ['testType'],
};

export function compactMarkerReference(markerRef: Record<string, { name?: unknown; unit?: unknown } | null | undefined> | null | undefined) {
  return Object.entries(markerRef || {}).map(([key, def]) => {
    const name = String(def?.name || '').replace(/[|\n\r]/g, ' ');
    const unit = String(def?.unit || '').replace(/[|\n\r]/g, ' ');
    return `${key}|${name}|${unit}`;
  }).join('\n');
}


// ── Phase-aware AI analysis progress ──
// Before the first streamed token the model is prefilling ("reading") — a
// dense local model can sit there for minutes with zero bytes. After the
// first token it is generating ("writing"). Observed per-model performance is
// persisted so later imports show a real time estimate during prefill.
const IMPORT_AI_PERF_KEY = 'labcharts-import-ai-perf';
const READING_PCT_START = 15;
const READING_PCT_END = 40;
const WRITING_PCT_END = 90;

export function importAIPerfKey() {
  const provider = getAIProvider();
  return provider === 'ollama' ? `local:${getOllamaMainModel()}` : provider;
}

function readImportAIPerf(): Record<string, ImportPerformance | undefined> {
  try { return JSON.parse(localStorage.getItem(IMPORT_AI_PERF_KEY) || '{}') || {}; }
  catch { return {}; }
}

export function saveImportAIPerf(perfKey: string, { usage, diagnostics }: ImportPerformanceSample = {}) {
  if (!perfKey) return;
  const perf = diagnostics?.performance;
  const inputTokens = Number(usage?.inputTokens) || 0;
  const ttftMs = Number(perf?.timeToFirstTokenMs) || 0;
  const genTps = Number(perf?.tokensPerSecond) || 0;
  if (!(inputTokens > 0 && ttftMs > 500) && !(genTps > 0)) return;
  const all = readImportAIPerf();
  const next = { ...(all[perfKey] || {}), at: Date.now() };
  if (inputTokens > 0 && ttftMs > 500) next.prefillTps = Math.round(inputTokens / (ttftMs / 1000));
  if (genTps > 0) next.genTps = Math.round(genTps * 10) / 10;
  all[perfKey] = next;
  const keys = Object.keys(all);
  while (keys.length > 12) {
    keys.sort((a, b) => (all[a]?.at || 0) - (all[b]?.at || 0));
    const oldestKey = keys.shift();
    if (!oldestKey) break;
    delete all[oldestKey];
  }
  try { localStorage.setItem(IMPORT_AI_PERF_KEY, JSON.stringify(all)); } catch {}
}

function remainingTimeLabel(ms: number) {
  if (ms >= 90000) return `about ${Math.round(ms / 60000)} min left`;
  if (ms > 0) return `about ${Math.max(5, Math.round(ms / 5000) * 5)}s left`;
  return '';
}

export function createImportAIProgress(options: ImportAIProgressOptions & { onProgress: NonNullable<ImportAIProgressOptions['onProgress']> }): ImportAIProgress;
export function createImportAIProgress(options: ImportAIProgressOptions): ImportAIProgress | ImportAIInactiveProgress;
export function createImportAIProgress({ perfKey, estimatedPromptTokens = 0, onProgress }: ImportAIProgressOptions): ImportAIProgress | ImportAIInactiveProgress {
  if (!onProgress) return { onStream: undefined, start() {}, finish() {} };
  const perf = readImportAIPerf()[perfKey] || {};
  const prefillEtaMs = perf.prefillTps! > 0 && estimatedPromptTokens > 0
    ? (estimatedPromptTokens / perf.prefillTps!) * 1000
    : 0;
  let ticker: ReturnType<typeof setInterval> | null = null;
  let startedAt = 0;
  let lastPct = 0;
  const report = (pct: number, label: string) => {
    pct = Math.round(Math.max(READING_PCT_START, Math.min(WRITING_PCT_END, pct)));
    if (pct < lastPct) pct = lastPct;
    lastPct = pct;
    onProgress(pct, label);
  };
  const stopTicker = () => { if (ticker) { clearInterval(ticker); ticker = null; } };
  return {
    start() {
      startedAt = Date.now();
      report(READING_PCT_START, 'Model is reading the report');
      const span = READING_PCT_END - READING_PCT_START;
      ticker = setInterval(() => {
        const elapsed = Date.now() - startedAt;
        // A measured prefill rate makes the bar track real time; without one
        // it creeps asymptotically so slow dense models never look stuck.
        const frac = prefillEtaMs > 0
          ? Math.min(elapsed / prefillEtaMs, 1)
          : 1 - Math.exp(-elapsed / 90000);
        const left = prefillEtaMs > 0 ? Math.max(prefillEtaMs - elapsed, 0) : 0;
        report(READING_PCT_START + frac * span, `Model is reading the report${left > 3000 ? ' — ' + remainingTimeLabel(left) : ''}`);
      }, 1000);
    },
    onStream(text: string) {
      stopTicker();
      // Output length is unknown up front; approach the ceiling asymptotically.
      const frac = 1 - Math.exp(-text.length / 9000);
      report(READING_PCT_END + frac * (WRITING_PCT_END - READING_PCT_END), 'Model is writing the results');
    },
    finish() { stopTicker(); },
  };
}

export function isAIStreamAbortError(err: unknown) {
  const message = String((err as ImportError)?.message || err || '').toLowerCase();
  const name = String((err as ImportError)?.name || '').toLowerCase();
  return message.includes('bodystreambuffer was aborted')
    || message.includes('aborted by user')
    || (message.includes('body') && message.includes('stream') && message.includes('abort'))
    || name === 'aborterror';
}

export async function callImportAIWithStreamFallback(request: AssistantFeatureRequestOptions, label: string) {
  try {
    return await callAssistantFeatureAI(request) as ImportAIResult;
  } catch (err) {
    if (!request.onStream || request.signal?.aborted || !isAIStreamAbortError(err)) throw err;
    if (isDebugMode()) console.warn(`[Import] ${label} stream aborted; retrying without streaming`, err);
    try {
      const result = await callAssistantFeatureAI({ ...request, onStream: undefined, forceNonStream: true, requestTimeoutMs: AI_IMPORT_REQUEST_TIMEOUT_MS }) as ImportAIResult;
      return {
        ...result,
        diagnostics: { ...result?.diagnostics, streamFallback: true },
      };
    } catch (retryErr) {
      if (isAIStreamAbortError(retryErr)) {
        throw new Error('AI analysis request was aborted after retrying without streaming. The PDF text extracted correctly; try another model/provider if this persists.');
      }
      throw retryErr;
    }
  }
}

export function formatImportError(err: unknown) {
  if (isAIStreamAbortError(err)) {
    return 'AI analysis request was interrupted after privacy review. Try again, or switch provider/model if it repeats.';
  }
  return (err as ImportError)?.message || String(err);
}

export function getUsageTokens(usage: ImportUsage | null | undefined) {
  const u = (usage || {});
  return {
    inputTokens: Number(u.inputTokens) || 0,
    outputTokens: Number(u.outputTokens) || 0,
  };
}

function isPlainJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function repairTruncatedJson(str: string): string {
  let s = str;
  let inString = false;
  let escaped = false;
  const stack: Array<'{' | '['> = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (inString) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === '{' || ch === '[') stack.push(ch);
    else if (ch === '}' && stack[stack.length - 1] === '{') stack.pop();
    else if (ch === ']' && stack[stack.length - 1] === '[') stack.pop();
  }
  if (inString) {
    if (escaped) s = s.slice(0, -1);
    s += '"';
  }
  s = s.replace(/,\s*$/, '');
  if (/:\s*$/.test(s)) s += 'null';
  let closing = '';
  for (let i = stack.length - 1; i >= 0; i--) {
    closing += stack[i] === '{' ? '}' : ']';
  }
  return s + closing;
}

export function tryParseJSON(str: string): Record<string, unknown> {
  try {
    const direct = JSON.parse(str);
    if (isPlainJsonObject(direct)) return direct;
  } catch {}
  // Try trimming trailing prose after the last closing brace
  const lastBrace = str.lastIndexOf('}');
  if (lastBrace > 0 && lastBrace < str.length - 1) {
    try {
      const trimmed = JSON.parse(str.slice(0, lastBrace + 1));
      if (isPlainJsonObject(trimmed)) return trimmed;
    } catch {}
  }
  // Attempt LIFO structural repair for truncated JSON from local models
  const repaired = repairTruncatedJson(str);
  try {
    const result = JSON.parse(repaired);
    if (isPlainJsonObject(result)) {
      if (isDebugMode()) console.log('[PDF Parse] Repaired truncated JSON from model');
      return result;
    }
  } catch {}
  throw new Error(`Model returned invalid JSON that could not be repaired. Try a more capable model.`);
}
