// Shared normalization helpers for Local AI provider adapters.

import { extractModelReasoningMetadata, normalizeReasoningEffort } from './reasoning-capabilities.js';

import type { ModelReasoningSource } from './reasoning-capabilities.js';

export const LOCAL_AI_REASONING_HEADROOM_TOKENS = 2048;
export const LOCAL_AI_REASONING_MIN_OUTPUT_TOKENS = 4096;
const LOCAL_AI_ACTIVE_REASONING_EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh'] as const;

export interface LocalAiReasoningPlan {
  reasoningEffort: string | undefined;
  reasoningDisabled: boolean;
  mandatoryReasoning: boolean;
}

export interface LocalAiDiscoveryError extends Record<string, unknown> { kind: string }
export interface LocalAiModel extends Record<string, unknown> {
  name: unknown;
  displayName?: unknown;
  task?: unknown;
  vramAllocated?: unknown;
  loaded?: unknown;
  nativeModelKey?: unknown;
  loadedInstanceId?: unknown;
  reasoning?: { allowedOptions?: unknown; default?: unknown } | null;
}
interface OpenAIModelView extends Omit<ModelReasoningSource, 'capabilities'> {
  id?: unknown; display_name?: unknown; size?: unknown; vram_required?: unknown;
  input_modalities?: unknown; modalities?: unknown;
  architecture?: { input_modalities?: unknown; modality?: unknown } | null;
  capabilities?: ModelReasoningSource['capabilities'] & { vision?: unknown; chat?: unknown };
  vision?: unknown; type?: unknown; task?: unknown; loaded?: unknown;
  status?: { value?: unknown } | string | null;
  quantization?: string | { name?: unknown } | null;
  quant?: unknown; parameter_size?: unknown; owned_by?: unknown; format?: unknown;
  context_length?: unknown; max_context_length?: unknown; max_model_len?: unknown; size_vram?: unknown;
  root?: unknown; parent?: unknown;
  meta?: {
    n_ctx?: unknown; n_ctx_train?: unknown; n_params?: unknown; size?: unknown; ftype?: unknown;
  } | null;
}
interface OllamaMetricsView { eval_count?: unknown; eval_duration?: unknown; load_duration?: unknown; prompt_eval_duration?: unknown; thinking_count?: unknown }
interface LlamaCppTimingsView {
  prompt_ms?: unknown; predicted_per_second?: unknown; predicted_ms?: unknown; predicted_n?: unknown;
}

export const LOCAL_AI_DISCOVERY_TIMEOUT_MS = 3000;
export const LOCAL_AI_MODELS_STORAGE_KEY = 'labcharts-ollama-models';

export function normalizeLocalAiBaseUrl(url: unknown) {
  return String(url || '').replace(/\/+$/, '');
}

/** Non-reversible fingerprint of a normalized server URL (no raw URL persisted). */
export function localAiEndpointFingerprint(url: unknown): string {
  const normalized = normalizeLocalAiBaseUrl(url).trim().toLowerCase();
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < normalized.length; i++) {
    const c = normalized.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function readPersistedLocalAiCatalog(url: unknown): { modelDetails: LocalAiModel[]; isOllamaServer: boolean } {
  try {
    if (typeof localStorage === 'undefined') return { modelDetails: [], isOllamaServer: false };
    const raw = localStorage.getItem(LOCAL_AI_MODELS_STORAGE_KEY);
    if (!raw) return { modelDetails: [], isOllamaServer: false };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { modelDetails: [], isOllamaServer: false };
    }
    const record = parsed as { endpointKey?: unknown; isOllamaServer?: unknown; models?: unknown };
    if (record.endpointKey !== localAiEndpointFingerprint(url) || !Array.isArray(record.models)) {
      return { modelDetails: [], isOllamaServer: false };
    }
    const modelDetails = record.models.filter(
      (item): item is LocalAiModel => !!item && typeof item === 'object' && typeof (item as LocalAiModel).name === 'string',
    );
    return { modelDetails, isOllamaServer: record.isOllamaServer === true };
  } catch {
    return { modelDetails: [], isOllamaServer: false };
  }
}

export function createLocalAiHeaders(apiKey: unknown, { json = false } = {}) {
  const headers: Record<string, string> = {};
  if (json) headers['Content-Type'] = 'application/json';
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  return headers;
}

export function redactApiSecretText(value: unknown, secrets: unknown[] = []) {
  let text = String(value ?? '');
  for (const secret of secrets) {
    const candidate = String(secret || '');
    if (candidate.length >= 6) text = text.split(candidate).join('[redacted]');
  }
  return text
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, 'Bearer [redacted]')
    .replace(/\bsk-[A-Za-z0-9._~+/=-]{6,}/g, '[redacted]')
    .replace(/\bcashu[A-Za-z0-9._~+/=-]{8,}/gi, '[redacted]');
}

export function localAiDiscoveryError(kind: string, detail: Record<string, unknown> = {}) {
  return { kind, ...detail };
}

export function localAiFetchFailure(error: unknown) {
  const name = String((error as { name?: unknown } | null | undefined)?.name || '');
  const message = String((error as { message?: unknown } | null | undefined)?.message || 'Request failed');
  return localAiDiscoveryError(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network', { message });
}

export function unavailableLocalAiResult(provider = 'unknown', error: LocalAiDiscoveryError | null = null) {
  return {
    available: false,
    provider,
    models: [],
    modelDetails: [],
    vramAllocated: 0,
    runningStatusKnown: false,
    error,
  };
}

export function localAiResult(provider: string, modelDetails: LocalAiModel[] | null | undefined, { runningStatusKnown = false } = {}) {
  const details = (Array.isArray(modelDetails) ? modelDetails : []).filter(model => model?.name);
  return {
    available: true,
    provider,
    models: details.map(model => model.name),
    modelDetails: details,
    vramAllocated: details.reduce((total, model) => total + (Number(model.vramAllocated) || 0), 0),
    runningStatusKnown,
    error: null,
  };
}

export function isCloudModel(modelName: unknown) {
  return /(?:^|[/:_.-])cloud(?:$|[/:_.-])/i.test(String(modelName || ''));
}

export function isLikelyEmbeddingModel(modelName: unknown) {
  return /(?:^|[/:_.-])(?:embed(?:ding)?|nomic-embed|mxbai-embed|all-minilm|bge(?:-m3)?|e5)(?:$|[/:_.-])/i.test(String(modelName || ''));
}

const NON_CHAT_MODEL_KINDS = new Set([
  'embedding', 'embeddings', 'embedder', 'text-embedding',
  'rerank', 'reranker',
  'image', 'video', 'image-generation', 'image_generation', 'text-to-image', 'video-generation', 'diffusion',
  'tts', 'text-to-speech', 'stt', 'speech-to-text', 'transcription', 'audio', 'audio-separation', 'music',
]);

const NON_CHAT_MODEL_NAME_RE = /(?:^|[/:_.-])(?:kokoro|whisper|faster-whisper|parakeet|chatterbox|orpheus-tts|xtts|piper-tts|bark-tts|rerank(?:er)?|bge-reranker|stable-diffusion|sdxl|flux(?:\.1)?(?:-dev|-schnell)?|wan2\.\d|ltx-video|mochi-1|cogvideo)(?:$|[/:_.-])/i;

export function isNonChatLocalModel(model: { type?: unknown; task?: unknown; capabilities?: unknown } | null | undefined, modelName?: unknown) {
  const name = String(modelName ?? (model as { name?: unknown; id?: unknown } | null | undefined)?.name ?? (model as { id?: unknown } | null | undefined)?.id ?? '');
  if (isLikelyEmbeddingModel(name) || NON_CHAT_MODEL_NAME_RE.test(name)) return true;
  const kind = String(model?.type || '').toLowerCase().trim();
  const task = String(model?.task || '').toLowerCase().trim();
  if (NON_CHAT_MODEL_KINDS.has(kind) || NON_CHAT_MODEL_KINDS.has(task)) return true;
  const caps = model?.capabilities;
  if (caps && typeof caps === 'object' && !Array.isArray(caps) && 'chat' in caps && (caps as { chat?: unknown }).chat === false) {
    return true;
  }
  return false;
}

export function formatLocalAiModelDisplayName(modelName: unknown): string {
  const raw = String(modelName || '').trim();
  if (!raw) return '';
  const looksLikeFilePath = raw.startsWith('/') || raw.startsWith('./') || raw.startsWith('../')
    || /^[a-zA-Z]:[\\/]/.test(raw) || /\.(?:gguf|bin|safetensors)$/i.test(raw);
  if (!looksLikeFilePath) return raw;
  const segments = raw.split(/[\\/]/).filter(Boolean);
  const base = segments[segments.length - 1] || raw;
  return base
    .replace(/\.(?:gguf|bin|safetensors)$/i, '')
    .replace(/-\d{5}-of-\d{5}$/i, '');
}

function isPrivateIPv4(host: string) {
  const parts = host.split('.').map(Number);
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  return parts[0] === 10
    || parts[0] === 127
    || (parts[0] === 169 && parts[1] === 254)
    || (parts[0] === 172 && parts[1]! >= 16 && parts[1]! <= 31)
    || (parts[0] === 192 && parts[1] === 168);
}

export function isLocalAiLoopbackHost(host: unknown) {
  const normalized = String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1';
}

export function isLocalAiLoopbackUrl(url: string) {
  try {
    return isLocalAiLoopbackHost(new URL(url).hostname);
  } catch {
    return false;
  }
}

export function getLocalAiExecutionLocation(url: string, modelName: unknown = '') {
  if (isCloudModel(modelName)) return 'cloud';
  try {
    const host = new URL(url).hostname.toLowerCase();
    const normalized = host.replace(/^\[|\]$/g, '');
    if (isLocalAiLoopbackHost(normalized)) return 'local';
    const isPrivateIPv6 = normalized.includes(':')
      && /^(?:fc[0-9a-f]{2}|fd[0-9a-f]{2}|fe[89ab][0-9a-f]):/i.test(normalized);
    if (normalized.endsWith('.local') || isPrivateIPv4(normalized) || isPrivateIPv6) return 'lan';
    return 'remote';
  } catch {
    return 'unknown';
  }
}

const QUANT_BPW: Record<string, number> = {
  iq1: 0.22,
  iq2: 0.3,
  iq3: 0.42,
  iq4: 0.52,
  mxfp4: 0.55,
  nvfp4: 0.55,
  fp4: 0.55,
  awq: 0.55,
  gptq: 0.55,
  q2: 0.3,
  q3: 0.4,
  q4: 0.55,
  q5: 0.65,
  q6: 0.8,
  q8: 1.0,
  fp8: 1.0,
  bf16: 2.0,
  fp16: 2.0,
  fp32: 4.0,
  int4: 0.55,
  int8: 1.0,
};

function quantBpwForLabel(label: string): number | null {
  const match = String(label || '').match(/(?:UD-)?(IQ[1-4]|MXFP4|NVFP4|FP4|AWQ|GPTQ|Q\d+|BF16|FP8|FP16|FP32|INT[48])/i);
  if (!match) return null;
  return QUANT_BPW[match[1]!.toLowerCase()] ?? null;
}

function normalizeLlamaFtype(ftype: unknown): string {
  const raw = String(ftype || '').trim();
  if (!raw) return '';
  const cleaned = raw.replace(/\s*-\s*Medium$/i, '_M').replace(/\s*-\s*Small$/i, '_S').replace(/\s*-\s*Large$/i, '_L');
  return cleaned;
}

function formatParamBillions(nParams: number): string {
  if (!Number.isFinite(nParams) || nParams <= 0) return '';
  const billions = nParams / 1e9;
  if (billions >= 10) return `${Math.round(billions)}B`;
  return `${Math.round(billions * 10) / 10}B`;
}

function parseNameMetadata(id: string, reportedQuant = '') {
  const paramMatch = id.match(/[\-:_](\d+\.?\d*)[bB](?:$|[^a-zA-Z0-9]|[-_])/);
  const quantMatch = id.match(/(?:UD-)?(IQ[1-4]_[A-Z0-9_]+|Q\d+_K(?:_[A-Z]+)?|Q\d+_[01]|Q\d+|MXFP4|NVFP4|FP4|AWQ|GPTQ|BF16|FP8|FP16|FP32|INT[48])/i);
  const params = paramMatch ? parseFloat(paramMatch[1]!) : 0;
  const quantLevel = quantMatch ? quantMatch[0]! : '';
  const bpw = quantBpwForLabel(reportedQuant) ?? quantBpwForLabel(quantLevel) ?? 0.55;
  return {
    params,
    quantLevel,
    estimatedSize: params > 0 ? Math.round(params * bpw * 1e9) : 0,
  };
}

export function parseOpenAICompatibleModel(model: OpenAIModelView | null | undefined, baseUrl: string) {
  const id = typeof model?.id === 'string' ? model.id : '';
  const reportedQuantization = typeof model?.quantization === 'string'
    ? model.quantization
    : typeof model?.quantization?.name === 'string' ? model.quantization.name
      : typeof model?.quant === 'string' ? model.quant
        : normalizeLlamaFtype(model?.meta?.ftype);
  let parsed = parseNameMetadata(id, reportedQuantization);
  if (parsed.params === 0 && typeof model?.root === 'string' && model.root.trim() && model.root !== id) {
    const rootParsed = parseNameMetadata(model.root, reportedQuantization);
    if (rootParsed.params > 0 || rootParsed.quantLevel) {
      parsed = {
        params: rootParsed.params,
        quantLevel: parsed.quantLevel || rootParsed.quantLevel,
        estimatedSize: rootParsed.estimatedSize,
      };
    }
  }
  const reportedSize = Number(model?.size || model?.vram_required || model?.meta?.size) || 0;
  const capabilityList = Array.isArray(model?.capabilities) ? model.capabilities.map(value => String(value).toLowerCase()) : [];
  const archInputModalities = Array.isArray(model?.architecture?.input_modalities)
    ? model.architecture.input_modalities.map(value => String(value).toLowerCase())
    : [];
  const inputModalities = [
    ...archInputModalities,
    ...(Array.isArray(model?.input_modalities) ? model.input_modalities.map(value => String(value).toLowerCase()) : []),
    ...(Array.isArray(model?.modalities) ? model.modalities.map(value => String(value).toLowerCase()) : []),
  ];
  const archModality = String(model?.architecture?.modality || '').toLowerCase();
  const explicitVision = typeof model?.capabilities?.vision === 'boolean'
    ? model.capabilities.vision
    : typeof model?.vision === 'boolean' ? model.vision
      : String(model?.type || '').toLowerCase() === 'vlm'
        || capabilityList.includes('vision')
        || capabilityList.includes('multimodal')
        || inputModalities.includes('image')
        || archModality.includes('image')
        ? true
        : inputModalities.length > 0 ? false : null;
  const statusValue = typeof model?.status === 'object' && model?.status !== null
    ? String(model.status.value || '').toLowerCase()
    : typeof model?.status === 'string' ? model.status.toLowerCase() : '';
  const loaded = typeof model?.loaded === 'boolean'
    ? model.loaded
    : statusValue === 'loaded' ? true : statusValue === 'unloaded' ? false : null;
  const metaParams = Number(model?.meta?.n_params) || 0;
  const contextLength = Number(model?.context_length || model?.meta?.n_ctx || model?.max_model_len) || 0;
  const maxContextLength = Number(model?.max_context_length || model?.meta?.n_ctx_train || model?.max_model_len || contextLength) || 0;
  const displayName = typeof model?.display_name === 'string' && model.display_name.trim()
    ? model.display_name.trim()
    : formatLocalAiModelDisplayName(id);
  const task = typeof model?.task === 'string' ? model.task : '';
  return {
    name: id,
    displayName,
    type: model?.type || (task && NON_CHAT_MODEL_KINDS.has(task.toLowerCase()) ? task : 'llm'),
    ...(task ? { task } : {}),
    size: reportedSize || parsed.estimatedSize,
    sizeSource: reportedSize ? 'reported' : parsed.estimatedSize ? 'estimated' : 'unknown',
    paramSize: model?.parameter_size || (metaParams > 0 ? formatParamBillions(metaParams) : parsed.params > 0 ? `${parsed.params}B` : ''),
    quantLevel: reportedQuantization || parsed.quantLevel,
    family: model?.owned_by || '',
    format: model?.format || (/\.gguf$/i.test(id) ? 'gguf' : ''),
    loaded,
    runningStatusKnown: loaded !== null,
    contextLength,
    maxContextLength,
    vramAllocated: Number(model?.size_vram) || 0,
    vision: explicitVision,
    reasoning: extractModelReasoningMetadata(model),
    executionLocation: getLocalAiExecutionLocation(baseUrl, id),
    source: 'openai-compatible',
  };
}

export function llamaCppPerformanceDiagnostics(timings: LlamaCppTimingsView | null | undefined) {
  if (!timings || typeof timings !== 'object') return null;
  const promptMs = Number(timings.prompt_ms) || 0;
  const predictedTps = Number(timings.predicted_per_second) || 0;
  const predictedN = Number(timings.predicted_n) || 0;
  const predictedMs = Number(timings.predicted_ms) || 0;
  const tokensPerSecond = predictedTps > 0
    ? predictedTps
    : predictedN > 0 && predictedMs > 0 ? predictedN / (predictedMs / 1000) : 0;
  if (!(tokensPerSecond > 0 || promptMs > 0)) return null;
  return {
    tokensPerSecond,
    timeToFirstTokenMs: promptMs > 0 ? Math.round(promptMs) : 0,
    modelLoadMs: 0,
    reasoningTokens: 0,
  };
}

export function stripLeadingThinkTags(text: string): { text: string; thinking: string; stripped: boolean } {
  const raw = String(text || '');
  let remaining = raw.trimStart();
  const thinkingParts: string[] = [];
  while (/^<(?:think|thinking|thought)>/i.test(remaining)) {
    const openMatch = remaining.match(/^<(think|thinking|thought)>/i)!;
    const closeTag = `</${openMatch[1]!}>`;
    const closeIdx = remaining.toLowerCase().indexOf(closeTag.toLowerCase(), openMatch[0].length);
    if (closeIdx === -1) {
      thinkingParts.push(remaining.slice(openMatch[0].length));
      return { text: '', thinking: thinkingParts.join('\n'), stripped: true };
    }
    thinkingParts.push(remaining.slice(openMatch[0].length, closeIdx));
    remaining = remaining.slice(closeIdx + closeTag.length).trimStart();
  }
  return { text: thinkingParts.length ? remaining : raw, thinking: thinkingParts.join('\n'), stripped: thinkingParts.length > 0 };
}

export function ollamaPerformanceDiagnostics(event: OllamaMetricsView | null | undefined) {
  const outputTokens = Number(event?.eval_count) || 0;
  const evalDurationNs = Number(event?.eval_duration) || 0;
  const loadDurationNs = Number(event?.load_duration) || 0;
  const promptDurationNs = Number(event?.prompt_eval_duration) || 0;
  return {
    tokensPerSecond: outputTokens > 0 && evalDurationNs > 0
      ? outputTokens / (evalDurationNs / 1e9)
      : 0,
    timeToFirstTokenMs: loadDurationNs > 0 || promptDurationNs > 0
      ? Math.round((loadDurationNs + promptDurationNs) / 1e6)
      : 0,
    modelLoadMs: loadDurationNs > 0 ? Math.round(loadDurationNs / 1e6) : 0,
    reasoningTokens: Number(event?.thinking_count) || 0,
  };
}

export function resolveLocalAiReasoningPlan(
  opts: { jsonMode?: boolean | undefined; reasoningEffort?: string | undefined },
  modelDetail?: Pick<LocalAiModel, 'reasoning'> | null,
): LocalAiReasoningPlan {
  const rawAllowed = Array.isArray(modelDetail?.reasoning?.allowedOptions)
    ? modelDetail.reasoning.allowedOptions
    : [];
  const allowed = [...new Set(rawAllowed.map(normalizeReasoningEffort).filter(Boolean))];
  const hasCatalog = allowed.length > 0;
  const canDisable = !hasCatalog || allowed.includes('none');
  const mandatoryReasoning = hasCatalog && !allowed.includes('none');
  const lowestActive = LOCAL_AI_ACTIVE_REASONING_EFFORTS.find(effort => allowed.includes(effort));
  const requested = normalizeReasoningEffort(opts.reasoningEffort);
  const wantsDisabled = Boolean(opts.jsonMode) || requested === 'none';

  if (wantsDisabled) {
    if (canDisable) return { reasoningEffort: 'none', reasoningDisabled: true, mandatoryReasoning: false };
    return { reasoningEffort: lowestActive, reasoningDisabled: false, mandatoryReasoning: true };
  }
  if (!requested || requested === 'on') {
    return { reasoningEffort: undefined, reasoningDisabled: false, mandatoryReasoning };
  }
  if (hasCatalog && !allowed.includes(requested)) {
    const idx = LOCAL_AI_ACTIVE_REASONING_EFFORTS.indexOf(requested as typeof LOCAL_AI_ACTIVE_REASONING_EFFORTS[number]);
    const fallback = idx >= 0
      ? [...LOCAL_AI_ACTIVE_REASONING_EFFORTS.slice(idx + 1), ...LOCAL_AI_ACTIVE_REASONING_EFFORTS.slice(0, idx).reverse()]
          .find(effort => allowed.includes(effort))
      : lowestActive;
    return { reasoningEffort: fallback, reasoningDisabled: false, mandatoryReasoning };
  }
  return { reasoningEffort: requested, reasoningDisabled: false, mandatoryReasoning };
}

export function expandLocalAiOutputTokensForReasoning(requestedMaxTokens: number, availableOutputTokens?: number | null): number {
  const expanded = Math.max(
    requestedMaxTokens + LOCAL_AI_REASONING_HEADROOM_TOKENS,
    LOCAL_AI_REASONING_MIN_OUTPUT_TOKENS,
  );
  if (typeof availableOutputTokens === 'number' && Number.isFinite(availableOutputTokens) && availableOutputTokens > 0) {
    return Math.min(expanded, availableOutputTokens);
  }
  return expanded;
}
