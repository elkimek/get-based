// pii.js — Stable facade for PII obfuscation, local sanitization, and review UI.

import type { PIIReviewOptions } from './pii-review.js';

interface PrivacyCompletion {
  error?: { message?: string } | null;
  choices?: Array<{
    delta?: { content?: string; reasoning_content?: string; reasoning?: string };
    message?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null };
  }> | null;
}

import { getErrorMessage, getErrorName } from './caught-error.js';
import { showNotification } from './utils.js';
import { getOllamaPIIApiKey, getOllamaPIIModel, getOllamaPIIUrl } from './api.js';
import {
  checkOllama,
  checkOpenAICompatible,
  discoverLocalAI,
  filterPIIEligibleModels,
  getCachedLocalAiDiscovery,
  isCloudModel,
  isPIIEligibleModel,
} from './local-ai-discovery.js';
import { createInitialResponseTimeout } from './api-transport.js';
import { getLocalAiProviderAdapter } from './local-ai-provider-registry.js';
import { getLocalAiExecutionLocation } from './local-ai-provider-shared.js';
import { state } from './state.js';
import { detectSexFromPDF, patientPseudonym, redactReportText } from './pii-redaction.js';
import type { RedactionContext, RedactionResult } from './pii-redaction.js';
import {
  buildPIIDiffHTML,
  reviewPIIBeforeSend as reviewPIIBeforeSendUI,
  showPIIDiffViewer,
  PII_REVIEW_UNAVAILABLE,
} from './pii-review.js';

export { PII_REVIEW_UNAVAILABLE };

export { checkOllama, checkOpenAICompatible, detectSexFromPDF };
export { buildPIIDiffHTML, showPIIDiffViewer };

// ═══════════════════════════════════════════════
// PII OBFUSCATION — Fake data generators & sanitization
// ═══════════════════════════════════════════════
export function fakeName(sex: unknown) { return sex === 'female' ? 'Jana Nováková' : 'Jan Novák'; }
export const FAKE_STREETS = [
  'Sokolská 17', 'Národní 8', 'Lidická 32', 'Husova 5', 'Květná 12',
  'Nádražní 44', 'Masarykova 19', 'Palackého 7', 'Riegrova 23', 'Zahradní 3'
];
export const FAKE_CITIES = ['Brno', 'Olomouc', 'Plzeň', 'Ostrava', 'Liberec', 'České Budějovice', 'Hradec Králové', 'Pardubice'];
export const FAKE_DOCTORS = [
  'MUDr. Dvořák', 'MUDr. Procházka', 'MUDr. Horáková', 'MUDr. Novák',
  'MUDr. Šimková', 'MUDr. Veselý', 'MUDr. Kopecký', 'MUDr. Marková'
];

const UINT32_RANGE = 0x100000000;

export function secureRandomInt(maxExclusive: number) {
  if (!Number.isSafeInteger(maxExclusive) || maxExclusive < 1 || maxExclusive > UINT32_RANGE) {
    throw new RangeError('secureRandomInt requires an integer between 1 and 2^32');
  }
  const unbiasedLimit = Math.floor(UINT32_RANGE / maxExclusive) * maxExclusive;
  const sample = new Uint32Array(1);
  do crypto.getRandomValues(sample); while (sample[0]! >= unbiasedLimit);
  return sample[0]! % maxExclusive;
}

export function randomPick<T>(arr: readonly T[]) { return arr.length ? arr[secureRandomInt(arr.length)] : undefined; }
export function randomDigits(n: number) { let s = ''; for (let i = 0; i < n; i++) s += secureRandomInt(10); return s; }
export function fakeBirthNumber() {
  const y = 50 + secureRandomInt(50);
  const m = 1 + secureRandomInt(12);
  const d = 1 + secureRandomInt(28);
  return `${String(y).padStart(2,'0')}${String(m).padStart(2,'0')}${String(d).padStart(2,'0')}/${randomDigits(4)}`;
}
export function fakePhone() { return `+420 7${randomDigits(2)} ${randomDigits(3)} ${randomDigits(3)}`; }
export function fakeEmail() { return `user${randomDigits(4)}@mail.com`; }
export function fakeDate() {
  const y = 1960 + secureRandomInt(40);
  const m = 1 + secureRandomInt(12);
  const d = 1 + secureRandomInt(28);
  return `${String(d).padStart(2,'0')}.${String(m).padStart(2,'0')}.${y}`;
}
export function fakePatientId() { return randomDigits(10); }

export function isOllamaPIIEnabled() {
  return localStorage.getItem('labcharts-ollama-pii-enabled') === 'true';
}

export function setOllamaPIIEnabled(enabled: unknown) {
  localStorage.setItem('labcharts-ollama-pii-enabled', enabled ? 'true' : 'false');
}

export async function checkOllamaPII() {
  if (!isOllamaPIIEnabled()) return { available: false, models: [] };
  const url = getOllamaPIIUrl();
  const result = await discoverLocalAI(url, getOllamaPIIApiKey());
  const models = filterPIIEligibleModels(result.models);
  return {
    ...result,
    available: result.available && models.length > 0,
    models,
    modelDetails: (result.modelDetails || []).filter(model => models.includes(model.name)),
    blockedCloudModels: (result.models || []).filter(isCloudModel),
  };
}

export function unloadOllamaPIIModel() {
  const piiUrl = getOllamaPIIUrl();
  const apiKey = getOllamaPIIApiKey();
  const discovery = getCachedLocalAiDiscovery(piiUrl, apiKey);
  let providerId = discovery?.provider || '';
  if (!providerId) {
    try {
      const port = new URL(piiUrl).port;
      providerId = port === '11434' ? 'ollama' : port === '1234' ? 'lmstudio' : port === '8888' ? 'unsloth' : '';
    } catch { return; }
  }
  const adapter = getLocalAiProviderAdapter(providerId);
  if (!adapter.unload) return;
  const piiModel = getOllamaPIIModel();
  const modelDetail = discovery?.modelDetails?.find(item => item?.name === piiModel || item?.loadedInstanceId === piiModel || item?.nativeModelKey === piiModel);
  adapter.unload({
    baseUrl: piiUrl,
    apiKey,
    model: piiModel,
    ...(modelDetail ? { modelDetail } : {}),
  }).catch(() => {});
}

const PII_PROMPT_PREFIX = `TASK: Replace ONLY personal identifiers in this lab report. Output the FULL text with minimal changes.

REPLACE these with fake data:
- Patient names → fictional names
- Dates of birth → fictional dates in the same format
- Birth numbers (e.g. 850115/1234) → random numbers in same format
- Addresses → fictional addresses
- Phone numbers → random phone numbers
- Emails → fictional emails
- Doctor names → fictional doctor names
- Patient IDs → random numbers

The text has already passed through local deterministic redaction. Fictional patient names such as Jan Novák, Jana Nováková, Peter Horváth, Petra Horváthová, John Doe or Jane Doe, bracketed placeholders such as [PHYSICIAN-AB12], [ADDRESS-AB12] or [PHONE-AB12], dates of birth and patient identifiers are already replaced — copy those supplied values exactly. Remove remaining identifying names and contact details. Keep the supplied birth year and age unchanged.

DO NOT CHANGE (copy exactly as-is):
- Collection dates, sample dates, and report dates — these are critical. Only dates of birth should change
- ALL "=== Page N ===" headers
- ALL lab test names, numeric values, units, reference ranges
- ALL line structure and formatting

Output ONLY the modified text. No explanations, no markdown, no commentary.

TEXT TO PROCESS:
`;

const SENSITIVE_LABEL_RE = /(?:^|[^\p{L}])(?:jm[eé]no|name|pacient(?:ka)?|patient(?:enname)?|p[rř][ií]jmen[ií]|surname|meno|priezvisko|vorname|nachname|nom|pr[ée]nom|imi[ęe]|nazwisko|pacjent(?:ka)?|achternaam|voornaam|naam|pati[ëe]nt|nombre|apellidos|paciente|adresa|address|bydli[sš]t[eě]|bydlisko|residence|anschrift|adresse|adres|direcci[óo]n|datum\s*narozen|d[áa]tum\s*naroden|date\s*of\s*birth|DOB|geburtsdatum|date\s*de\s*naissance|data\s*urodzenia|geboortedatum|fecha\s*de\s*nacimiento|rodn[eé]\s*[cč][ií]slo|birth\s*number|patient\s*id|member\s*id|medical\s*record|MRN|NHS|PESEL|BSN|email|phone|telephone|telefon|t[ée]l[ée]phone|tel\.?|doctor|physician|ordering|provider|referring|l[ée]k[áa][řr]|arzt|m[ée]decin|lekarz|arts|m[ée]dico)(?!\p{L})/iu;
const SENSITIVE_FIELD_PAIR_RE = new RegExp(`(${SENSITIVE_LABEL_RE.source}[^:=\\n]{0,24}[:=][ \\t]*)`, 'giu');
const NEXT_COLUMN_OR_LABEL_RE = /\s{2,}|\t|\s+(?:DOB|D\.O\.B|Date|Sex|Gender|Age|Phone|Tel|Fax|Email|Patient|Account|Acct|Specimen|Accession|Control|MRN|ID|NPI|NHS|BSN|PESEL|Address|Physician|Ordering|Referring|Doctor|Provider|Collected|Received|Reported|Pohlav(?:[ií]|ie)|V[ěe]k|D[áa]tum|Adresa|Bydlisko|Rodn[ée]|L[ée]k[áa][řr]|Jm[ée]no|P[řr][íi]jmen[íi]|Meno|Priezvisko|Pacientka|Geburtsdatum|Patientenname|Vorname|Nachname|Arzt|Nom|Pr[ée]nom|M[ée]decin|Imi[ęe]|Nazwisko|Lekarz|Geboortedatum|Nombre|Apellidos|M[ée]dico)(?!\p{L})[^:\n]{0,20}[:=]/iu;
const LAB_UNIT_RE = /(?<![A-Za-z])(?:mmol|[uµμ]mol|[uµμ]kat|g\/l|mg\/(?:l|dl)|ng\/(?:l|dl|ml)|pg|pmol|nmol|mU\/l|U\/l|IU\/l|mEq\/l|fL|cells\/uL|thou\/uL|mill\/uL)\b|%/i;

function normalizePIIComparison(text: unknown) {
  return String(text || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

export function stripThinkingTags(text: string) {
  return String(text || '')
    .replace(/<(?:think|thinking|thought)>[\s\S]*?<\/(?:think|thinking|thought)>/gi, '')
    .trim();
}

function extractSensitiveValues(text: unknown) {
  const values: string[] = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!SENSITIVE_LABEL_RE.test(line)) continue;
    let matchedPair = false;
    for (const match of line.matchAll(SENSITIVE_FIELD_PAIR_RE)) {
      matchedPair = true;
      const after = line.slice(match.index! + match[0].length);
      const cut = after.search(NEXT_COLUMN_OR_LABEL_RE);
      const segment = (cut === -1 ? after : after.slice(0, cut)).trim();
      if (segment.length >= 3) values.push(segment);
    }
    if (!matchedPair) {
      for (const col of line.split(/\s{2,}|\t+/)) {
        if (!SENSITIVE_LABEL_RE.test(col)) continue;
        const value = col.split(/[:=]/).slice(1).join(':').trim();
        if (value.length >= 3) values.push(value);
      }
    }
  }
  const patterns = [
    /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
    /\b\d{3}[- ]\d{2}[- ]\d{4}\b/g,
    /\b\d{4}\.\d{2}\.\d{3}\b/g,
    /\b\d{2}(?:0[1-9]|1[0-2]|5[1-9]|6[0-2])(?:0[1-9]|[12]\d|3[01])\/\d{3,4}\b/g,
  ];
  for (const pattern of patterns) values.push(...(String(text || '').match(pattern) || []));
  return [...new Set(values.map(value => normalizePIIComparison(value)).filter(value => value.length >= 3))];
}

function hasPIICandidates(text: string) {
  if (extractSensitiveValues(text).length > 0) return true;
  if (SENSITIVE_LABEL_RE.test(text)) return true;
  const check = redactReportText(text, {
    key: 'pii-candidate-probe',
    profileName: currentProfileName(),
    profileDob: state.profileDob,
    profileSex: state.profileSex,
  });
  return check.replacements > 0;
}

function labNumberPreservationRatio(input: unknown, output: unknown) {
  const numbers = (text: unknown) => String(text || '').split(/\r?\n/)
    .filter(line => LAB_UNIT_RE.test(line) && !SENSITIVE_LABEL_RE.test(line))
    .flatMap(line => line.match(/[-+]?\d+(?:[.,]\d+)?/g) || [])
    .map(value => value.replace(',', '.'));
  const original = numbers(input);
  if (original.length === 0) return 1;
  const remaining = new Map<string, number>();
  for (const value of numbers(output)) remaining.set(value, (remaining.get(value) || 0) + 1);
  let kept = 0;
  for (const value of original) {
    const count = remaining.get(value) || 0;
    if (count > 0) { kept++; remaining.set(value, count - 1); }
  }
  return kept / original.length;
}

function extractProtectedReportDates(text: unknown) {
  const dates: string[] = [];
  const datePattern = /\b\d{4}[-/.]\d{2}[-/.]\d{2}\b|\b\d{1,2}[./]\d{1,2}[./]\d{4}\b/g;
  const reportDateLabel = /\b(?:collection|collected|sample|specimen|report(?:ed)?|result(?:ed)?|drawn|odb[eě]r|datum\s*odb[eě]ru|vzork|nasb[ií]r)\b/i;
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!reportDateLabel.test(line) || /\b(?:date\s*of\s*birth|datum\s*narozen|DOB)\b/i.test(line)) continue;
    dates.push(...(line.match(datePattern) || []));
  }
  return [...new Set(dates)];
}

export function validatePIIResult(result: string | null | undefined, pdfText: string) {
  if (!result) return 'Local AI returned empty response';
  if (result.length < pdfText.length * 0.25) return `Local AI output too short (${result.length} vs ${pdfText.length} chars)`;
  if (normalizePIIComparison(result) === normalizePIIComparison(pdfText) && hasPIICandidates(pdfText)) {
    return 'Local AI returned the original text without removing personal information';
  }
  const inputDates = pdfText.match(/\b\d{4}[-/.]\d{2}[-/.]\d{2}\b|\b\d{1,2}[./]\d{1,2}[./]\d{4}\b/g) || [];
  const outputDates = result.match(/\b\d{4}[-/.]\d{2}[-/.]\d{2}\b|\b\d{1,2}[./]\d{1,2}[./]\d{4}\b/g) || [];
  if (inputDates.length > 0 && outputDates.length === 0) return 'Local AI lost all dates from the text';
  const missingReportDates = extractProtectedReportDates(pdfText).filter(date => !result.includes(date));
  if (missingReportDates.length > 0) return 'Local AI changed or removed a collection/report date';
  if (labNumberPreservationRatio(pdfText, result) < 0.85) return 'Local AI changed or removed too many lab values';
  return null;
}

export function finalizePIIResult(result: string, pdfText: string, prepared?: PreparedPIIRedaction) {
  const validationError = validatePIIResult(result, pdfText);
  if (validationError) throw new Error(validationError);
  // The model saw the deterministic pre-pass output; keep those replacements as they are
  // so the second pass only catches what the model left behind.
  const prepass = prepared ?? preparePIIRedaction(pdfText);
  const deterministic = redactReportText(result, { ...prepass.context, preserve: prepass.output.produced }).text;
  const normalizedFinal = normalizePIIComparison(deterministic);
  const retained = extractSensitiveValues(pdfText).filter(value => normalizedFinal.includes(value));
  if (retained.length > 0) throw new Error(`Privacy check found ${retained.length} original identifier${retained.length === 1 ? '' : 's'} still present`);
  const finalValidationError = validatePIIResult(deterministic, pdfText);
  if (finalValidationError) throw new Error(finalValidationError);
  return deterministic;
}

function ensurePIIModelEligible(model: unknown) {
  if (!isPIIEligibleModel(model)) {
    throw new Error(`Privacy model "${model}" is not a self-hosted text model. Cloud-tagged and embedding models cannot be used for PII protection.`);
  }
}

function createThinkingContentFilter(onText: (text: string) => void, onThinking: ((text: string) => void) | null | undefined) {
  let buffer = '';
  let inThinking = false;
  const openTag = '<think>';
  const closeTag = '</think>';
  const emitThinking = (text: string) => { if (text && onThinking) onThinking(text); };
  const emitText = (text: string) => { if (text) onText(text); };
  const drain = (final: boolean) => {
    while (buffer) {
      const tag = inThinking ? closeTag : openTag;
      const index = buffer.toLowerCase().indexOf(tag);
      if (index >= 0) {
        const before = buffer.slice(0, index);
        if (inThinking) emitThinking(before); else emitText(before);
        buffer = buffer.slice(index + tag.length);
        inThinking = !inThinking;
        continue;
      }
      if (final) {
        if (inThinking) emitThinking(buffer); else emitText(buffer);
        buffer = '';
        return;
      }
      const keep = tag.length - 1;
      if (buffer.length <= keep) return;
      const safe = buffer.slice(0, buffer.length - keep);
      if (inThinking) emitThinking(safe); else emitText(safe);
      buffer = buffer.slice(-keep);
      return;
    }
  };
  return {
    push(content: string) { buffer += content; drain(false); },
    flush() { drain(true); },
  };
}

async function approveReportScrubbing(piiUrl: string, piiModel: string, apiKey: unknown, signal?: AbortSignal | null) {
  const owner = state.currentProfile;
  if (getLocalAiExecutionLocation(piiUrl, piiModel) !== 'local') {
    const { requireAIProcessingApproval } = await import('./cloud-ai-consent.js');
    await requireAIProcessingApproval('pii-scrubber', { kind: 'report-scrubbing', endpoint: piiUrl, modelId: piiModel });
  }
  signal?.throwIfAborted();
  if (state.currentProfile !== owner || piiUrl !== getOllamaPIIUrl()
      || piiModel !== getOllamaPIIModel() || apiKey !== getOllamaPIIApiKey()) {
    throw new Error('The report scrubbing destination or profile changed.');
  }
}

function piiReasoningControlRejected(resp: Response, errorText: string) {
  return (resp.status === 400 || resp.status === 422)
    && /reasoning[_ .-]?(?:effort|control)|think|unknown (?:field|parameter)|extra[_ ]?forbidden|unrecognized/i.test(errorText);
}

async function fetchPiiCompletionWithFallback(
  endpoint: string,
  headers: Record<string, string>,
  payload: Record<string, unknown>,
  timeoutMs: number,
  signal?: AbortSignal | null,
  keepTimeoutForBody = false,
): Promise<{ resp: Response; cleanup: () => void }> {
  const body: Record<string, unknown> = { ...payload };
  for (let attempt = 0; attempt < 2; attempt++) {
    const requestState = createInitialResponseTimeout({
      method: 'POST',
      redirect: 'error',
      headers,
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    } as RequestInit, timeoutMs);
    let resp: Response;
    try {
      resp = await fetch(endpoint, requestState.fetchOptions);
    } catch (error) {
      requestState.clearRequestTimeout();
      throw error;
    }
    if (resp.ok) {
      if (!keepTimeoutForBody) {
        requestState.clearRequestTimeout();
        return { resp, cleanup: () => {} };
      }
      return { resp, cleanup: requestState.clearRequestTimeout };
    }
    if (attempt === 0 && Object.prototype.hasOwnProperty.call(body, 'reasoning_effort')) {
      const errorText = await resp.clone().text().catch(() => '');
      requestState.clearRequestTimeout();
      if (piiReasoningControlRejected(resp, errorText)) {
        delete body.reasoning_effort;
        continue;
      }
      return { resp, cleanup: () => {} };
    }
    requestState.clearRequestTimeout();
    return { resp, cleanup: () => {} };
  }
  throw new Error('Local PII request ended without a response.');
}

const PII_INITIAL_RESPONSE_TIMEOUT_MS = 120000;
const PII_FIRST_TOKEN_STALL_MS = 180000;
const PII_MID_STREAM_STALL_MS = 45000;
const PII_NON_STREAM_TIMEOUT_MS = 180000;

export async function sanitizeWithOllamaStreaming(pdfText: string, onChunk: (chunk: string) => void, signal: AbortSignal | null | undefined, onThinking: ((chunk: string) => void) | null | undefined) {
  const piiUrl = getOllamaPIIUrl();
  const piiModel = getOllamaPIIModel();
  ensurePIIModelEligible(piiModel);
  const apiKey = getOllamaPIIApiKey();
  const originatingProfile = state.currentProfile;
  await approveReportScrubbing(piiUrl, piiModel, apiKey, signal);
  // Deterministic redaction first so the local model only handles leftovers and
  // repeated identifiers stay consistent throughout this report and its final pass.
  const redaction = preparePIIRedaction(pdfText);
  const promptText = PII_PROMPT_PREFIX + redaction.output.text;
  const baseUrl = piiUrl.replace(/\/+$/, '');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

  // Quick reachability probe with a 5s timeout BEFORE issuing the
  // streaming request. If Ollama is unreachable (server stopped,
  // airplane mode, etc.) the caller can fall back to regex without
  // waiting for the long streaming timeout to fire. The probe signal
  // composes the caller's `signal` with the 5s deadline so a user-
  // initiated abort (e.g., closing the import dialog mid-probe) takes
  // effect immediately instead of waiting up to 5s for the timeout
  // to fire. Mirrors the AbortSignal.any-with-polyfill pattern used
  // in api.js's _fetchWithRetry. Greptile PR #178 P2 comment.
  try {
    let probeSignal: AbortSignal | null | undefined;
    const hasTimeout = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function';
    const timeoutSig = hasTimeout ? AbortSignal.timeout(5000) : null;
    if (!timeoutSig) {
      // No timeout API at all — use caller's signal alone. Loses the
      // 5s deadline but at least doesn't spuriously fail the probe on
      // a healthy server when Ollama responds in <5s anyway.
      probeSignal = signal;
    } else if (signal && typeof AbortSignal.any === 'function') {
      probeSignal = AbortSignal.any([signal, timeoutSig]);
    } else if (signal) {
      const ctl = new AbortController();
      const fwd = (s: AbortSignal) => s.addEventListener('abort', () => ctl.abort(s.reason), { once: true });
      if (signal.aborted) ctl.abort(signal.reason); else fwd(signal);
      if (timeoutSig.aborted) ctl.abort(timeoutSig.reason); else fwd(timeoutSig);
      probeSignal = ctl.signal;
    } else {
      probeSignal = timeoutSig;
    }
    const probe = await fetch(`${baseUrl}/v1/models`, {
      redirect: 'error',
      credentials: 'omit',
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal: probeSignal as AbortSignal | null,
    });
    if (!probe.ok) throw new Error(`HTTP ${probe.status}`);
  } catch (e) {
    throw new Error(`Local PII server unreachable at ${baseUrl} — falling back to regex obfuscation. (${getErrorMessage(e)})`);
  }

  if (state.currentProfile !== originatingProfile) throw new Error('The report profile changed.');
  await approveReportScrubbing(piiUrl, piiModel, apiKey, signal);
  const { resp } = await fetchPiiCompletionWithFallback(
    `${baseUrl}/v1/chat/completions`,
    headers,
    {
      model: piiModel,
      messages: [{ role: 'user', content: promptText }],
      stream: true,
      temperature: 0,
      reasoning_effort: 'none',
    },
    PII_INITIAL_RESPONSE_TIMEOUT_MS,
    signal,
  );
  if (!resp.ok) throw new Error(`Local server error: ${resp.status}`);
  if (!resp.body) throw new Error('Local server returned no response stream');

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let accumulated = '';
  let reasoningAccumulated = '';
  let buffer = '';
  let receivedFirstToken = false;
  const contentFilter = createThinkingContentFilter(content => {
    accumulated += content;
    onChunk(content);
  }, thinking => {
    reasoningAccumulated += thinking;
    if (onThinking) onThinking(thinking);
  });
  let streamDone = false;
  // Use a longer first-token allowance for cold model load + prefill, then a
  // tighter mid-stream stall guard so a crashed GPU/server fails loud.
  const readWithStall = () => {
    const stallMs = receivedFirstToken ? PII_MID_STREAM_STALL_MS : PII_FIRST_TOKEN_STALL_MS;
    return new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
      const t = setTimeout(() => {
        try { reader.cancel(); } catch (e) {}
        reject(new Error(`Local PII stream stalled — no data for ${Math.round(stallMs / 1000)}s. Stop and use regex instead.`));
      }, stallMs);
      reader.read().then(
        (r) => { clearTimeout(t); resolve(r); },
        (e) => { clearTimeout(t); reject(e); },
      );
    });
  };

  const processLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.startsWith('data:')) return false;
    const payload = trimmed.slice(5).trimStart();
    if (payload === '[DONE]') return true;
    const json = JSON.parse(payload) as PrivacyCompletion;
    if (json.error) throw new Error(json.error.message || String(json.error));
    const delta = json.choices?.[0]?.delta;
    if (!delta) return false;
    const reasoning = delta.reasoning_content || delta.reasoning;
    if (reasoning) {
      receivedFirstToken = true;
      reasoningAccumulated += reasoning;
      if (onThinking) onThinking(reasoning);
    }
    if (delta.content) {
      receivedFirstToken = true;
      contentFilter.push(delta.content);
    }
    return false;
  };

  try {
    while (!streamDone) {
      const { done, value } = await readWithStall();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || ''; // keep incomplete line
      for (const line of lines) {
        if (processLine(line)) { streamDone = true; break; }
      }
    }
    buffer += decoder.decode();
    if (!streamDone && buffer.trim()) processLine(buffer);
    contentFilter.flush();
  } finally {
    reader.releaseLock();
    void unloadOllamaPIIModel();
  }

  const cleaned = stripThinkingTags(accumulated);
  if (!cleaned && reasoningAccumulated.trim()) {
    throw new Error('Local PII model returned only reasoning without scrubbed text. Choose a non-thinking model in Settings → Privacy or use regex.');
  }
  return finalizePIIResult(cleaned, pdfText, redaction);
}

export async function sanitizeWithOllama(pdfText: string, signal?: AbortSignal | null) {
  const piiUrl = getOllamaPIIUrl();
  const piiModel = getOllamaPIIModel();
  ensurePIIModelEligible(piiModel);
  const apiKey = getOllamaPIIApiKey();
  await approveReportScrubbing(piiUrl, piiModel, apiKey, signal);
  // Deterministic redaction first so the local model only handles leftovers and
  // repeated identifiers stay consistent throughout this report and its final pass.
  const redaction = preparePIIRedaction(pdfText);
  const promptText = PII_PROMPT_PREFIX + redaction.output.text;
  try {
    const baseUrl = piiUrl.replace(/\/+$/, '');
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
    const { resp, cleanup } = await fetchPiiCompletionWithFallback(
      `${baseUrl}/v1/chat/completions`,
      headers,
      {
        model: piiModel,
        messages: [{ role: 'user', content: promptText }],
        stream: false,
        temperature: 0,
        reasoning_effort: 'none',
      },
      PII_NON_STREAM_TIMEOUT_MS,
      signal,
      true,
    );
    let data: PrivacyCompletion;
    try {
      if (!resp.ok) throw new Error(`Local server error: ${resp.status}`);
      data = await resp.json() as PrivacyCompletion;
    } finally {
      cleanup();
    }
    const rawContent = data.choices?.[0]?.message?.content || '';
    const reasoningOnly = data.choices?.[0]?.message?.reasoning_content || data.choices?.[0]?.message?.reasoning || '';
    const result = stripThinkingTags(rawContent);
    if (!result && (reasoningOnly || /<(?:think|thinking|thought)>/i.test(rawContent))) {
      throw new Error('Local PII model returned only reasoning without scrubbed text. Choose a non-thinking model in Settings → Privacy or use regex.');
    }
    return finalizePIIResult(result, pdfText, redaction);
  } catch (e) {
    if (getErrorName(e) === 'TimeoutError' || getErrorMessage(e).includes('timed out')) {
      showNotification(`PII model "${piiModel}" timed out. Falling back to regex. Try a smaller model in Settings → Privacy.`, 'info', 6000);
    }
    throw e;
  } finally {
    void unloadOllamaPIIModel();
  }
}

// ═══════════════════════════════════════════════
// REGEX PII OBFUSCATION (fallback when no Ollama)
// ═══════════════════════════════════════════════
// Each import gets a fresh in-memory key. Repeated identifiers agree across
// its pages and model passes without persisting a cross-report identifier.
interface PreparedPIIRedaction {
  readonly context: RedactionContext;
  readonly output: RedactionResult;
}

function randomKeyHex() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function currentProfileName() {
  const profiles = Array.isArray(state.profiles) ? state.profiles : [];
  const active = profiles.find(profile => profile?.id === state.currentProfile);
  return typeof active?.name === 'string' ? active.name : null;
}

function preparePIIRedaction(pdfText: string, preserve?: Iterable<string>): PreparedPIIRedaction {
  let key = '';
  const profileName = currentProfileName();
  // Capture profile hints before awaiting a model; a later profile switch must
  // not change the owner, DOB or pseudonyms used by the final privacy pass.
  const context: RedactionContext = {
    key: () => key ||= randomKeyHex(),
    profileName,
    profileDob: state.profileDob,
    profileSex: state.profileSex,
    patientName: patientPseudonym(pdfText, state.profileSex, profileName),
    preserve,
  };
  return { context, output: redactReportText(pdfText, context) };
}

export function obfuscatePDFText(pdfText: string, preserve?: Iterable<string>): { obfuscated: string; original: string; replacements: number; produced: readonly string[] } {
  const { text, replacements, produced } = preparePIIRedaction(pdfText, preserve).output;
  return { obfuscated: text, original: pdfText, replacements, produced };
}

// extractPatientName dropped — too unreliable across PDF layouts

export function reviewPIIBeforeSend(originalText: string, { obfuscatedText = '', streamFn = null, reportUnavailable = false }: PIIReviewOptions = {}) {
  return reviewPIIBeforeSendUI(originalText, { obfuscatedText, streamFn, reportUnavailable }, {
    obfuscatePDFText,
    unloadOllamaPIIModel,
  });
}
