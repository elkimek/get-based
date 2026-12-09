// Generic OpenAI-compatible Local AI adapter (vLLM, Unsloth Studio, llama.cpp, Jan, LocalAI, etc.).

import { callOpenAICompatibleAPI } from './api-openai-compatible.js';
import { LOCAL_AI_FIRST_TOKEN_STALL_MS } from './api-transport.js';
import {
  createLocalAiHeaders,
  expandLocalAiOutputTokensForReasoning,
  isNonChatLocalModel,
  localAiDiscoveryError,
  localAiFetchFailure,
  localAiResult,
  LOCAL_AI_DISCOVERY_TIMEOUT_MS,
  parseOpenAICompatibleModel,
  resolveLocalAiReasoningPlan,
  unavailableLocalAiResult,
} from './local-ai-provider-shared.js';

import type { LocalAiModel, parseOpenAICompatibleModel as parseModel } from './local-ai-provider-shared.js';
import type { LocalAiRequestOptions } from './api-local.js';

interface UnslothStatus {
  active_model?: unknown; model_identifier?: unknown; loaded?: unknown; serving?: unknown;
  context_length?: unknown; is_vision?: unknown; resident_mib?: unknown; resident_on_gpu?: unknown;
}
interface LlamaCppProps {
  default_generation_settings?: { n_ctx?: unknown } | null;
  modalities?: { vision?: unknown } | null;
}
interface CompatibleModel { owned_by?: unknown }
interface DiscoveryOptions { baseUrl: string; apiKey?: unknown; timeoutMs?: number }
interface UnloadOptions { baseUrl: string; apiKey?: unknown; model: unknown; timeoutMs?: number }
interface InferenceContext {
  modelDetail?: LocalAiModel | null;
  config: { url: string; apiKey?: unknown };
  model: unknown;
  opts: LocalAiRequestOptions;
  plan: { maxTokens: number; availableOutputTokens?: number | null };
}

export const openAICompatibleProviderAdapter = Object.freeze({
  id: 'openai-compatible',
  label: 'Local AI',
  capabilities: Object.freeze({
    nativeModelDiscovery: false,
    loadedModelState: false,
    contextOverride: false,
    nativeStreaming: false,
    structuredOutput: true,
    reasoningControl: 'compatibility',
    performanceStats: 'endpoint-dependent',
    modelUnload: false,
  }),
  discover: discoverOpenAICompatibleProvider,
  infer: inferWithOpenAICompatibleProvider,
});

async function unslothRuntimeStatus(baseUrl: string, apiKey: unknown, timeoutMs: number) {
  try {
    const response = await fetch(`${baseUrl}/api/inference/status`, {
      headers: createLocalAiHeaders(apiKey),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    return response.ok ? await response.json() as UnslothStatus : null;
  } catch {
    return null;
  }
}

async function llamaCppServerProps(baseUrl: string, apiKey: unknown, timeoutMs: number): Promise<LlamaCppProps | null> {
  try {
    const response = await fetch(`${baseUrl}/props`, {
      headers: createLocalAiHeaders(apiKey),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    return response.ok ? await response.json() as LlamaCppProps : null;
  } catch {
    return null;
  }
}

function enrichLlamaCppRuntime(modelDetails: LocalAiModel[], props: LlamaCppProps | null) {
  const propsCtx = Number(props?.default_generation_settings?.n_ctx) || 0;
  const propsVision = typeof props?.modalities?.vision === 'boolean' ? props.modalities.vision : null;
  const singleServer = modelDetails.length === 1;
  return modelDetails.map(model => {
    const contextLength = Number(model.contextLength) || propsCtx;
    const maxContextLength = Number(model.maxContextLength) || contextLength;
    const loaded = typeof model.loaded === 'boolean' ? model.loaded : singleServer ? true : null;
    return {
      ...model,
      source: 'llamacpp',
      loaded,
      runningStatusKnown: loaded !== null,
      contextLength,
      maxContextLength,
      vision: model.vision !== null && model.vision !== undefined ? model.vision : propsVision,
    };
  });
}

function enrichVllmRuntime(modelDetails: LocalAiModel[]) {
  return modelDetails.map(model => {
    const loaded = typeof model.loaded === 'boolean' ? model.loaded : true;
    return {
      ...model,
      source: 'vllm',
      loaded,
      runningStatusKnown: true,
    };
  });
}

function enrichUnslothRuntime(modelDetails: LocalAiModel[], status: UnslothStatus | null) {
  if (!Array.isArray(modelDetails)) return modelDetails;
  const unslothModels: Array<LocalAiModel & { source: string }> = modelDetails.map(model => ({ ...model, source: 'unsloth' }));
  if (!status) return unslothModels;
  const activeIds = new Set([
    status.active_model,
    status.model_identifier,
    ...(Array.isArray(status.loaded) ? status.loaded : []),
    ...(Array.isArray(status.serving) ? status.serving : []),
  ].map(value => String(value || '').trim().toLowerCase()).filter(Boolean));
  const loadedRows = unslothModels.filter(model => model.loaded === true);
  let active = unslothModels.find(model => activeIds.has(String(model.name || '').toLowerCase())) || null;
  if (!active && loadedRows.length === 1) active = loadedRows[0]!;
  if (!active && unslothModels.length === 1 && activeIds.size > 0) active = unslothModels[0]!;
  const residentMib = Number(status.resident_mib) || 0;
  const residentBytes = residentMib > 0 && status.resident_on_gpu !== false ? Math.round(residentMib * 1024 * 1024) : 0;
  return unslothModels.map(model => {
    const isActive = model === active;
    const isServed = activeIds.has(String(model.name || '').toLowerCase());
    if (!isActive && !isServed) return model;
    return {
      ...model,
      loaded: true,
      runningStatusKnown: true,
      ...(isActive ? {
        contextLength: Number(status.context_length) || model.contextLength,
        vision: typeof status.is_vision === 'boolean' ? status.is_vision : model.vision,
        ...(residentBytes > 0 ? { vramAllocated: residentBytes } : {}),
      } : {}),
    };
  });
}

export async function unloadUnslothModel({ baseUrl, apiKey = '', model, timeoutMs = 15000 }: UnloadOptions) {
  if (!model) return false;
  const headers = createLocalAiHeaders(apiKey, { json: true });
  const compatRes = await fetch(`${baseUrl}/models/unload`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ model }),
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (compatRes.ok) return true;
  if (compatRes.status !== 404 && compatRes.status !== 405) return false;
  const nativeRes = await fetch(`${baseUrl}/api/inference/unload`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ model_path: model }),
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  return nativeRes.ok;
}

export async function discoverOpenAICompatibleProvider({
  baseUrl,
  apiKey = '',
  timeoutMs = LOCAL_AI_DISCOVERY_TIMEOUT_MS,
}: DiscoveryOptions) {
  const headers = createLocalAiHeaders(apiKey);
  try {
    const response = await fetch(`${baseUrl}/v1/models`, {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      return {
        ...unavailableLocalAiResult('openai-compatible', localAiDiscoveryError('http', {
          status: response.status,
          message: response.statusText,
        })),
        rawModels: [],
      };
    }
    const data = await response.json();
    const rawModels = (Array.isArray(data.data) ? data.data : []) as Array<Parameters<typeof parseModel>[0] & CompatibleModel>;
    const isUnsloth = rawModels.some(model => String(model?.owned_by || '').toLowerCase() === 'unsloth-studio');
    const isLlamaCpp = !isUnsloth && rawModels.some(model => String(model?.owned_by || '').toLowerCase() === 'llamacpp');
    const isVllm = !isUnsloth && !isLlamaCpp && rawModels.some(model => String(model?.owned_by || '').toLowerCase() === 'vllm');
    let modelDetails: LocalAiModel[] = rawModels
      .map(model => parseOpenAICompatibleModel(model, baseUrl))
      .filter(model => model.name && !isNonChatLocalModel(model, model.name));
    if (isUnsloth) {
      modelDetails = enrichUnslothRuntime(modelDetails, await unslothRuntimeStatus(baseUrl, apiKey, timeoutMs));
    } else if (isLlamaCpp) {
      const needsProps = modelDetails.some(model => !Number(model.contextLength) || model.vision === null);
      const props = needsProps ? await llamaCppServerProps(baseUrl, apiKey, timeoutMs) : null;
      modelDetails = enrichLlamaCppRuntime(modelDetails, props);
    } else if (isVllm) {
      modelDetails = enrichVllmRuntime(modelDetails);
    }
    const provider = isUnsloth ? 'unsloth' : isLlamaCpp ? 'llamacpp' : isVllm ? 'vllm' : 'openai-compatible';
    return {
      ...localAiResult(provider, modelDetails, { runningStatusKnown: modelDetails.some(model => model.runningStatusKnown) }),
      rawModels,
    };
  } catch (error) {
    return {
      ...unavailableLocalAiResult('openai-compatible', localAiFetchFailure(error)),
      rawModels: [],
    };
  }
}

export async function inferWithOpenAICompatibleProvider({ config, model, opts, plan, modelDetail }: InferenceContext) {
  const url = String(config.url || '').replace(/\/+$/, '');
  const resolvedReasoning = resolveLocalAiReasoningPlan(opts, modelDetail);
  const extraBody: { reasoning_effort?: string; temperature?: number } = {};
  if (resolvedReasoning.reasoningEffort) extraBody.reasoning_effort = resolvedReasoning.reasoningEffort;
  if (opts.jsonMode || opts.temperature === 0) extraBody.temperature = 0;
  // Pass resolved reasoning_effort and forced jsonMode temperature via
  // extraBody only, so callOpenAICompatibleAPI cannot overwrite them with
  // caller defaults (for example jsonMode: true paired with reasoningEffort: 'low').
  const requestOpts: LocalAiRequestOptions = {
    ...opts,
    reasoningEffort: undefined,
    ...(extraBody.temperature !== undefined ? { temperature: undefined } : {}),
  };
  const sendRequest = (maxTokens: number) => callOpenAICompatibleAPI(
    `${url}/v1/chat/completions`,
    config.apiKey,
    model,
    'Local AI',
    { ...requestOpts, maxTokens },
    {},
    { useProxy: false, extraBody, firstReadStallMs: LOCAL_AI_FIRST_TOKEN_STALL_MS },
  );
  let result;
  try {
    result = await sendRequest(plan.maxTokens);
  } catch (error) {
    const budgetError = error as { code?: unknown; usage?: { inputTokens?: number; outputTokens?: number } } | null | undefined;
    const canRetryWithReasoningBudget = budgetError?.code === 'local_reasoning_budget_exhausted'
      && !opts.signal?.aborted
      && opts.requestCurrent?.() !== false
      && (opts.jsonMode || plan.maxTokens >= 256);
    const expandedMaxTokens = canRetryWithReasoningBudget
      ? expandLocalAiOutputTokensForReasoning(plan.maxTokens, plan.availableOutputTokens)
      : plan.maxTokens;
    if (!canRetryWithReasoningBudget || expandedMaxTokens <= plan.maxTokens) throw error;
    result = await sendRequest(expandedMaxTokens);
    if (budgetError?.usage) {
      result = {
        ...result,
        usage: {
          inputTokens: (budgetError.usage.inputTokens || 0) + (result.usage?.inputTokens || 0),
          outputTokens: (budgetError.usage.outputTokens || 0) + (result.usage?.outputTokens || 0),
        },
      };
    }
  }
  return {
    ...result,
    diagnostics: {
      ...result?.diagnostics,
      providerApi: 'openai-compatible',
    },
  };
}
