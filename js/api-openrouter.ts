// api-openrouter.js - OpenRouter provider adapter.

import {
  getOpenRouterKey,
  getOpenRouterModel,
  readStoredArray,
} from './api-provider-storage.js';
import { getApiLocationOriginRuntime } from './api-runtime.js';
import { callOpenAICompatibleAPI } from './api-openai-compatible.js';
import {
  authorizeAppExtensionAIRequest,
  callAppExtensionAIProvider,
  getAppExtensionAIRequestOptions,
  isAppExtensionAICredentialOwned,
  mapAppExtensionAIProviderError,
  shouldHideAppExtensionAIUsage,
} from './app-extension-runtime.js';

import type { ProviderRequestOptions } from './api-openai-compatible.js';
import type { StoredProviderModel } from './api-provider-storage.js';

export async function getOpenRouterBalance() {
  if (shouldHideAppExtensionAIUsage('openrouter')) return null;
  const key = getOpenRouterKey();
  if (!key) return null;
  try {
    const res = await fetch('https://openrouter.ai/api/v1/credits', {
      headers: { 'Authorization': 'Bearer ' + key },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return null;
    const json = await res.json() as { data?: { total_credits?: number | null; total_usage: number } };
    const d = json.data;
    if (d && d.total_credits != null) {
      return { total: d.total_credits, used: d.total_usage, remaining: d.total_credits - d.total_usage };
    }
    return null;
  } catch {
    return null;
  }
}

function openRouterMandatoryReasoningEffort(model: StoredProviderModel | undefined) {
  if (model?.reasoning?.mandatory !== true) return null;
  const supported = Array.isArray(model.reasoning.supported_efforts)
    ? model.reasoning.supported_efforts
    : [];
  const effort = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']
    .find(candidate => supported.includes(candidate));
  return { effort };
}

export async function callOpenRouterAPI(opts: ProviderRequestOptions) {
  const key = getOpenRouterKey();
  const modelId = String(opts?.modelOverride || getOpenRouterModel());
  const model = opts?.reasoningEffort === 'none' || opts?.temperature !== undefined
    ? readStoredArray('labcharts-openrouter-models').find(candidate => candidate?.id === modelId)
    : undefined;
  const mandatoryReasoning = opts?.reasoningEffort === 'none'
    ? openRouterMandatoryReasoningEffort(model)
    : null;
  let requestOpts = opts;
  if (mandatoryReasoning) {
    requestOpts = { ...opts };
    if (mandatoryReasoning.effort) requestOpts.reasoningEffort = mandatoryReasoning.effort;
    else delete requestOpts.reasoningEffort;
  }
  const enableWebSearch = requestOpts.webSearch === true && !requestOpts.jsonMode;
  if (requestOpts.webSearch !== enableWebSearch && (requestOpts.webSearch !== undefined || enableWebSearch)) {
    requestOpts = { ...requestOpts, webSearch: enableWebSearch };
  }
  if (isAppExtensionAICredentialOwned('openrouter')) {
    const authorized = await authorizeAppExtensionAIRequest({
      provider: 'openrouter',
      model: modelId,
      webSearch: enableWebSearch,
      request: requestOpts,
    });
    if (!authorized) throw new Error('This hosted AI request is not authorized. No data was sent.');
  }
  const extensionOptions = getAppExtensionAIRequestOptions({
    provider: 'openrouter',
    model: modelId,
    request: requestOpts,
  });
  const extensionProviderRouting = extensionOptions.provider
    && typeof extensionOptions.provider === 'object'
    && !Array.isArray(extensionOptions.provider)
    ? extensionOptions.provider
    : {};
  const requireParameters = requestOpts.jsonMode || requestOpts.tools?.length;
  const reasoningEffort = String(requestOpts.reasoningEffort || '').trim();
  const extraBody = {
    ...extensionOptions,
    // OpenRouter aggregates parameter support across a model's providers.
    // Structured requests must only use endpoints that can honor the schema.
    ...(requireParameters ? {
      provider: { ...extensionProviderRouting, require_parameters: true },
    } : {}),
    ...(reasoningEffort ? { reasoning: { effort: reasoningEffort } } : {}),
  };
  const serverTools = enableWebSearch ? [{ type: 'openrouter:web_search' }] : undefined;
  try {
    const extensionCall = await callAppExtensionAIProvider({
      provider: 'openrouter',
      credential: key,
      model: modelId,
      request: requestOpts,
    });
    if (extensionCall.handled) return extensionCall.result;
    if (!key) throw new Error('No OpenRouter API key configured. Add your key in Settings.');
    const transportOpts = { ...requestOpts };
    if (reasoningEffort) delete transportOpts.reasoningEffort;
    // Strict routing checks sampling parameters as well as the schema and tools.
    if (requireParameters && Array.isArray(model?.supported_parameters)
      && !model.supported_parameters.includes('temperature')) {
      delete transportOpts.temperature;
    }
    return await callOpenAICompatibleAPI(
      'https://openrouter.ai/api/v1/chat/completions',
      key,
      modelId,
      'OpenRouter',
      transportOpts,
      { 'HTTP-Referer': getApiLocationOriginRuntime(), 'X-Title': 'getbased' },
      { extraBody, ...(serverTools ? { serverTools } : {}) }
    );
  } catch (error) {
    const mapped = mapAppExtensionAIProviderError({ provider: 'openrouter', error });
    if (mapped instanceof Error) throw mapped;
    if (typeof mapped === 'string' && mapped) throw new Error(mapped);
    throw error;
  }
}
