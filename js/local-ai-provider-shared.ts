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
export interface LocalAiModel extends Record<string, unknown> { name: unknown; vramAllocated?: unknown; loaded?: unknown; nativeModelKey?: unknown; loadedInstanceId?: unknown; reasoning?: { allowedOptions?: unknown; default?: unknown } | null }
interface OpenAIModelView extends Omit<ModelReasoningSource, 'capabilities'> {
  id?: unknown; size?: unknown; vram_required?: unknown; input_modalities?: unknown; modalities?: unknown;
  capabilities?: ModelReasoningSource['capabilities'] & { vision?: unknown };
  vision?: unknown; type?: unknown; loaded?: unknown; quantization?: string | { name?: unknown } | null;
  quant?: unknown; parameter_size?: unknown; owned_by?: unknown; format?: unknown;
  context_length?: unknown; max_context_length?: unknown; size_vram?: unknown;
}
interface OllamaMetricsView { eval_count?: unknown; eval_duration?: unknown; load_duration?: unknown; prompt_eval_duration?: unknown; thinking_count?: unknown }

export const LOCAL_AI_DISCOVERY_TIMEOUT_MS = 3000;

export function normalizeLocalAiBaseUrl(url: unknown) {
  return String(url || '').replace(/\/+$/, '');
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
  q2: 0.3,
  q3: 0.4,
  q4: 0.55,
  q5: 0.65,
  q6: 0.8,
  q8: 1.0,
  fp16: 2.0,
  fp32: 4.0,
  int4: 0.55,
  int8: 1.0,
};

function parseNameMetadata(id: string) {
  const paramMatch = id.match(/[\-:](\d+\.?\d*)[bB]/);
  const quantMatch = id.match(/(Q\d+_K(?:_[A-Z]+)?|Q\d+|fp16|fp32|int[48])/i);
  const params = paramMatch ? parseFloat(paramMatch[1]!) : 0;
  const quantKey = quantMatch ? quantMatch[1]!.toLowerCase().replace(/_.*/, '') : '';
  const bpw = QUANT_BPW[quantKey] || 0.55;
  return {
    params,
    quantLevel: quantMatch ? quantMatch[1]! : '',
    estimatedSize: params > 0 ? Math.round(params * bpw * 1e9) : 0,
  };
}

export function parseOpenAICompatibleModel(model: OpenAIModelView | null | undefined, baseUrl: string) {
  const id = typeof model?.id === 'string' ? model.id : '';
  const parsed = parseNameMetadata(id);
  const reportedSize = Number(model?.size || model?.vram_required) || 0;
  const capabilityList = Array.isArray(model?.capabilities) ? model.capabilities.map(value => String(value).toLowerCase()) : [];
  const inputModalities = Array.isArray(model?.input_modalities)
    ? model.input_modalities.map(value => String(value).toLowerCase())
    : Array.isArray(model?.modalities) ? model.modalities.map(value => String(value).toLowerCase()) : [];
  const explicitVision = typeof model?.capabilities?.vision === 'boolean'
    ? model.capabilities.vision
    : typeof model?.vision === 'boolean' ? model.vision
      : String(model?.type || '').toLowerCase() === 'vlm' || capabilityList.includes('vision') || inputModalities.includes('image')
        ? true
        : inputModalities.length > 0 ? false : null;
  const loaded = typeof model?.loaded === 'boolean' ? model.loaded : null;
  const reportedQuantization = typeof model?.quantization === 'string'
    ? model.quantization
    : typeof model?.quantization?.name === 'string' ? model.quantization.name
      : typeof model?.quant === 'string' ? model.quant : '';
  return {
    name: id,
    type: model?.type || 'llm',
    size: reportedSize || parsed.estimatedSize,
    sizeSource: reportedSize ? 'reported' : parsed.estimatedSize ? 'estimated' : 'unknown',
    paramSize: model?.parameter_size || (parsed.params > 0 ? `${parsed.params}B` : ''),
    quantLevel: reportedQuantization || parsed.quantLevel,
    family: model?.owned_by || '',
    format: model?.format || '',
    loaded,
    runningStatusKnown: loaded !== null,
    contextLength: Number(model?.context_length) || 0,
    maxContextLength: Number(model?.max_context_length || model?.context_length) || 0,
    vramAllocated: Number(model?.size_vram) || 0,
    vision: explicitVision,
    reasoning: extractModelReasoningMetadata(model),
    executionLocation: getLocalAiExecutionLocation(baseUrl, id),
    source: 'openai-compatible',
  };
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
