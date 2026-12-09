// Local AI request planning and provider-adapter orchestration.

import { getOllamaConfig, getOllamaMainModel } from './api-provider-storage.js';
import { prepareLocalAiRuntimeHandoff, rememberLocalAiRuntimeUse } from './local-ai-lifecycle.js';
import { getLocalAiProviderAdapter } from './local-ai-provider-registry.js';
import { discoverLocalAI, getCachedLocalAiModelDetail, markCachedLocalAiModelLoaded } from './local-ai-discovery.js';
import { expandLocalAiOutputTokensForReasoning, resolveLocalAiReasoningPlan } from './local-ai-provider-shared.js';

import type { OllamaInferenceOptions } from './local-ai-provider-ollama.js';
import type { LocalAiModel } from './local-ai-provider-shared.js';

interface PromptEstimateOptions { tools?: unknown; system?: unknown; messages?: unknown; promptCharsPerToken?: unknown }
export interface LocalAiRequestOptions extends OllamaInferenceOptions {
  maxTokens?: number | undefined; minOutputTokens?: number | undefined;
  promptCharsPerToken?: number | undefined; modelOverride?: unknown;
  requestCurrent?: (() => boolean) | undefined;
}
interface PromptMessage { content?: unknown; tool_calls?: unknown }
interface PromptBlock { text?: unknown; type?: unknown }
interface LocalAiConfig { url: string; apiKey: unknown }

function contentTokenEstimate(content: unknown, charsPerToken: number) {
  if (typeof content === 'string') return content.length / charsPerToken;
  if (!Array.isArray(content)) return 0;
  return content.reduce((total, block) => {
    if (typeof (block as PromptBlock | null | undefined)?.text === 'string') return total + (block as { text: string }).text.length / charsPerToken;
    if ((block as PromptBlock | null | undefined)?.type === 'image' || (block as PromptBlock | null | undefined)?.type === 'image_url') return total + 1600;
    return total;
  }, 0);
}

export function estimateLocalAiPromptTokens({ system, messages, promptCharsPerToken, tools }: PromptEstimateOptions) {
  // 3.5 chars/token fits prose; dense numeric tables (lab reports) tokenize
  // closer to 3, so callers with that input shape pass promptCharsPerToken.
  const charsPerToken = Number(promptCharsPerToken) > 0 ? Number(promptCharsPerToken) : 3.5;
  const contentTokens = (String(system || '').length + (tools ? JSON.stringify(tools).length : 0)) / charsPerToken
    + (Array.isArray(messages) ? messages.reduce((total, message) => total + contentTokenEstimate((message as PromptMessage | null | undefined)?.content, charsPerToken)
      + ((message as PromptMessage | null | undefined)?.tool_calls ? JSON.stringify((message as PromptMessage).tool_calls).length / charsPerToken : 0), 0) : 0);
  const messageOverhead = (Array.isArray(messages) ? messages.length : 0) * 6 + (system ? 6 : 0);
  return Math.ceil(contentTokens) + messageOverhead;
}

function requiredContextForOutput(estimatedPromptTokens: number, outputTokens: number) {
  return estimatedPromptTokens
    + outputTokens
    + Math.max(512, Math.ceil((estimatedPromptTokens + outputTokens) * 0.04));
}

function plannedRequestedOutputTokens(opts: LocalAiRequestOptions, modelDetail: LocalAiModel | null | undefined) {
  const requestedMaxTokens = Math.max(1, Number(opts.maxTokens) || 4096);
  const reasoningPlan = resolveLocalAiReasoningPlan(opts, modelDetail);
  if (reasoningPlan.mandatoryReasoning && (opts.jsonMode || requestedMaxTokens >= 256)) {
    return expandLocalAiOutputTokensForReasoning(requestedMaxTokens);
  }
  return requestedMaxTokens;
}

export function planLocalAiRequest(opts: LocalAiRequestOptions, modelDetail: LocalAiModel | null | undefined) {
  const requestedMaxTokens = Math.max(1, Number(opts.maxTokens) || 4096);
  const targetOutputTokens = plannedRequestedOutputTokens(opts, modelDetail);
  const estimatedPromptTokens = estimateLocalAiPromptTokens(opts);
  const contextLength = Number(modelDetail?.contextLength) || 0;
  let maxTokens = targetOutputTokens;
  let availableOutputTokens: number | null = null;
  if (contextLength > 0) {
    const safetyTokens = Math.max(256, Math.ceil(contextLength * 0.04));
    availableOutputTokens = contextLength - estimatedPromptTokens - safetyTokens;
    const minimumOutputTokens = Math.max(64, Math.min(requestedMaxTokens, Number(opts.minOutputTokens) || 256));
    if (availableOutputTokens < minimumOutputTokens) {
      const maxContext = Number(modelDetail?.maxContextLength) || 0;
      const maxHint = maxContext > contextLength ? ` This model supports up to ${maxContext.toLocaleString()} tokens.` : '';
      throw new Error(`Local AI context is too small for this request: about ${estimatedPromptTokens.toLocaleString()} prompt tokens plus output, but ${modelDetail?.name || 'the model'} is loaded with ${contextLength.toLocaleString()}.${maxHint} Reload it with a larger context or use a smaller/chunked input.`);
    }
    maxTokens = Math.min(targetOutputTokens, availableOutputTokens);
  }
  return {
    maxTokens,
    availableOutputTokens,
    diagnostics: {
      estimatedPromptTokens,
      requestedMaxTokens,
      plannedMaxTokens: maxTokens,
      contextLength,
      maxContextLength: Number(modelDetail?.maxContextLength) || 0,
      quantLevel: modelDetail?.quantLevel || '',
      modelSize: Number(modelDetail?.size) || 0,
      vramAllocated: Number(modelDetail?.vramAllocated) || 0,
      executionLocation: modelDetail?.executionLocation || 'unknown',
    },
  };
}

function publishLoadedModel(config: LocalAiConfig, model: string, runtimePatch: Record<string, unknown> = {}) {
  const result = markCachedLocalAiModelLoaded(config.url, model, config.apiKey, runtimePatch);
  if (result && typeof globalThis.dispatchEvent === 'function' && typeof CustomEvent !== 'undefined') {
    globalThis.dispatchEvent(new CustomEvent('local-ai-discovery-updated', { detail: result }));
  }
}

function roundContextLength(required: number, maximum: number) {
  const steps = [4096, 8192, 16384, 32768, 65536, 131072, 262144];
  const target = steps.find(step => step >= required) || required;
  return maximum > 0 ? Math.min(target, maximum) : target;
}

/** Legacy native Ollama export retained for existing callers and tests. */
export async function callOllamaChat({ system, messages, maxTokens, onStream, signal }: LocalAiRequestOptions) {
  const config = getOllamaConfig();
  const model = getOllamaMainModel();
  const adapter = getLocalAiProviderAdapter('ollama');
  if (!adapter.infer) throw new Error('Ollama inference adapter is unavailable.');
  await prepareLocalAiRuntimeHandoff({ baseUrl: config.url, model });
  try {
    return await adapter.infer({
      config,
      model,
      opts: { system, messages, maxTokens, onStream, signal },
      plan: { maxTokens: Math.max(1, Number(maxTokens) || 4096) },
      contextLength: 0,
      nativeContextOverride: false,
    });
  } finally {
    rememberLocalAiRuntimeUse({ baseUrl: config.url, providerId: 'ollama', model });
  }
}

export async function callOpenAICompatibleLocalAPI(opts: LocalAiRequestOptions) {
  const assertCurrent = () => {
    opts.signal?.throwIfAborted();
    if (opts.requestCurrent?.() === false) throw new Error('The AI request recipient or owner changed.');
  };
  assertCurrent();
  const config = getOllamaConfig();
  const model = String(opts?.modelOverride || getOllamaMainModel());
  const url = config.url.replace(/\/+$/, '');
  await prepareLocalAiRuntimeHandoff({ baseUrl: url, model });
  assertCurrent();
  let modelDetail = getCachedLocalAiModelDetail(url, model, config.apiKey);
  // Routine chat avoids provider probes before its first token. Imports and
  // structured JSON features opt in so adapters know exact context and
  // reasoning capability metadata before planning output budgets.
  if (!modelDetail && (opts.preferNativeContext || opts.jsonMode)) {
    const discovery = await discoverLocalAI(url, config.apiKey);
    assertCurrent();
    modelDetail = discovery.modelDetails?.find(detail => detail.name === model) || null;
  }

  const estimatedPromptTokens = estimateLocalAiPromptTokens(opts);
  const baseRequestedOutput = Math.max(1, Number(opts.maxTokens) || 4096);
  const targetRequestedOutput = plannedRequestedOutputTokens(opts, modelDetail);
  const baseRequiredContext = requiredContextForOutput(estimatedPromptTokens, baseRequestedOutput);
  const targetRequiredContext = requiredContextForOutput(estimatedPromptTokens, targetRequestedOutput);
  const maxContext = Number(modelDetail?.maxContextLength) || 0;
  // Optional reasoning headroom may request a larger context step when it fits,
  // but must never turn a request that fits maxContext into a hard rejection.
  const requiredContext = maxContext > 0 && targetRequiredContext > maxContext
    ? (baseRequiredContext <= maxContext ? maxContext : baseRequiredContext)
    : targetRequiredContext;
  const providerAdapter = getLocalAiProviderAdapter(modelDetail?.source || 'openai-compatible');
  const runtimeProviderId = modelDetail?.source
    || (['lmstudio', 'ollama', 'unsloth', 'llamacpp', 'vllm'].includes(config.mode as string) ? config.mode : 'openai-compatible');
  const nativeRequest = providerAdapter.prepareNativeRequest?.({
    opts,
    modelDetail,
    requiredContext,
    roundContextLength,
  }) || null;
  let effectiveModelDetail = nativeRequest?.modelDetail || modelDetail;
  // Native fallback serializers are text-only; tool turns use the compatible endpoint.
  let useNativeInfer = !opts.tools?.length && !!(nativeRequest && providerAdapter.infer);

  // Prefer load-then-stream: (re)load the model at the target context via the
  // lifecycle hook, then generate over the streaming compatible endpoint. The
  // native chat endpoint is non-streaming, so long generations there would sit
  // behind the initial-response timeout with no progress signal.
  if (nativeRequest && providerAdapter.loadWithContext) {
    try {
      await providerAdapter.loadWithContext({
        baseUrl: url,
        apiKey: config.apiKey,
        model,
        modelDetail,
        contextLength: nativeRequest.contextLength,
        signal: opts.signal,
      });
      assertCurrent();
      useNativeInfer = false;
      // The server auto-fits context to available memory and may load less (or
      // more) than requested — read back the real value and plan against it.
      const discovery = await discoverLocalAI(url, config.apiKey, { force: true });
      assertCurrent();
      const loadedModelKey = modelDetail?.nativeModelKey || model;
      const loadedDetail = discovery.modelDetails?.find(detail => detail.loaded
        && Number(detail.contextLength) > 0
        && (detail.name === model || detail.nativeModelKey === loadedModelKey)) || null;
      if (!loadedDetail) {
        throw new Error(`Local AI reloaded ${model}, but could not verify its active context length. Check the model state in the local server, then retry.`);
      }
      effectiveModelDetail = loadedDetail;
    } catch (error) {
      // Older servers have no load route; keep the native chat fallback path.
      if (Number((error as { status?: unknown } | null | undefined)?.status) !== 404) throw error;
    }
  }

  const plan = planLocalAiRequest(opts, effectiveModelDetail);

  if (useNativeInfer && nativeRequest && providerAdapter.infer) {
    assertCurrent();
    let nativeResult;
    try {
      nativeResult = await providerAdapter.infer({
        config,
        model,
        opts,
        plan,
        modelDetail: effectiveModelDetail,
        contextLength: nativeRequest.contextLength,
        nativeContextOverride: nativeRequest.nativeContextOverride,
      });
    } finally {
      rememberLocalAiRuntimeUse({ baseUrl: config.url, providerId: runtimeProviderId, model });
    }
    publishLoadedModel(config, model, nativeRequest.contextLength > 0
      ? { contextLength: nativeRequest.contextLength }
      : {});
    return {
      ...nativeResult,
      diagnostics: {
        ...nativeResult?.diagnostics,
        localPlan: plan.diagnostics,
      },
    };
  }

  const compatibleAdapter = getLocalAiProviderAdapter('openai-compatible');
  if (!compatibleAdapter.infer) throw new Error('OpenAI-compatible inference adapter is unavailable.');
  assertCurrent();
  const effectiveModel = String(effectiveModelDetail?.loadedInstanceId || effectiveModelDetail?.name || model);
  let result;
  try {
    result = await compatibleAdapter.infer({ config, model: effectiveModel, opts, plan, modelDetail: effectiveModelDetail });
  } finally {
    rememberLocalAiRuntimeUse({ baseUrl: config.url, providerId: runtimeProviderId, model: effectiveModel });
  }
  publishLoadedModel(config, effectiveModel);
  return {
    ...result,
    diagnostics: {
      ...result?.diagnostics,
      localPlan: plan.diagnostics,
    },
  };
}
