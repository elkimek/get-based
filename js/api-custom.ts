// api-custom.js - custom OpenAI-compatible endpoint adapter.

import { getErrorMessage } from './caught-error.js';
import {
  FLASH_DEFAULT_MODEL_CANDIDATES,
  getCustomApiKey,
  getCustomApiModel,
  getCustomApiUrl,
  notifyAIModelCatalogChanged,
  setCustomApiModel,
} from './api-provider-storage.js';
import { GPT_6_DEFAULT_CANDIDATES, findPreferredModel, modelMetadataIsAvailable, modelMetadataSupportsVision } from './api-models.js';
import { callOpenAICompatibleAPI, redactApiSecretText } from './api-openai-compatible.js';
import { normalizeCustomApiBaseUrl } from './url-safety.js';

import type { CatalogModel } from './api-models.js';
import type { ProviderRequestOptions } from './api-openai-compatible.js';

const CUSTOM_DEFAULT_CANDIDATES = [...FLASH_DEFAULT_MODEL_CANDIDATES, ...GPT_6_DEFAULT_CANDIDATES, 'gpt-6.2-astra', 'openai/gpt-6.2-astra', 'openai/gpt-5.5', 'gpt-5.5', 'anthropic/claude-sonnet-5.6', 'claude-sonnet-5.6', 'anthropic/claude-sonnet-5.5', 'claude-sonnet-5.5', 'anthropic/claude-sonnet-5', 'claude-sonnet-5', 'anthropic/claude-sonnet-4.6', 'claude-sonnet-4.6'];
const CUSTOM_METADATA_TIMEOUT_MS = 15000;

function _customApiFetchModels(url: string, key: unknown) {
  return fetch(url, {
    headers: { 'Authorization': 'Bearer ' + key },
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(CUSTOM_METADATA_TIMEOUT_MS),
  });
}

function customBrowserConnectionError(error: unknown, secrets: unknown[] = []) {
  const detail = redactApiSecretText(getErrorMessage(error), secrets);
  return new Error(
    'This Custom API could not be reached directly from your browser. '
    + 'The provider may not support browser-based inference. Ask the provider to allow browser access for getbased, '
    + 'or use a self-hosted OpenAI-compatible endpoint that allows browser connections. '
    + 'getbased did not retry the request through its servers.'
    + (detail && !/failed to fetch|load failed|networkerror/i.test(detail) ? ` (${detail})` : ''),
  );
}

let customCatalogRequest = 0;
export async function fetchCustomApiModels(baseUrl?: string, key?: string, options: { isCurrent?: () => boolean } = {}) {
  const originalUrl = getCustomApiUrl(), originalKey = getCustomApiKey(), request = ++customCatalogRequest;
  const current = () => request === customCatalogRequest && getCustomApiUrl() === originalUrl && getCustomApiKey() === originalKey && (!options.isCurrent || options.isCurrent());
  try {
    const rawUrl = baseUrl || getCustomApiUrl();
    const k = key || getCustomApiKey();
    if (!rawUrl || !k) return [];
    const normalized = normalizeCustomApiBaseUrl(rawUrl);
    if (!normalized.url) return [];
    const url = normalized.url;
    let res = await _customApiFetchModels(url + '/models', k);
    if (!res.ok && res.status === 404) {
      const parent = url.replace(/\/[^/]+\/v\d+$/, '/v1');
      if (parent !== url) res = await _customApiFetchModels(parent + '/models', k);
    }
    if (!res.ok) return [];
    const json = await res.json() as { data?: CatalogModel[] };
    const models = (json.data || []).filter(function(m) {
      return m.id && modelMetadataIsAvailable(m);
    }).map(function(m) {
      return {
        id: m.id,
        name: m.name || m.id,
        ...(m.architecture ? { architecture: m.architecture } : {}),
        ...(Array.isArray(m.input_modalities) ? { input_modalities: m.input_modalities } : {}),
        ...(Array.isArray(m.input) ? { input: m.input } : {}),
        ...(m.capabilities ? { capabilities: m.capabilities } : {}),
        ...(m.reasoning && typeof m.reasoning === 'object' ? { reasoning: m.reasoning } : {}),
        ...(Array.isArray(m.supported_parameters) ? { supported_parameters: m.supported_parameters } : {}),
        ...(typeof m.defaultReasoningEffort === 'string' ? { defaultReasoningEffort: m.defaultReasoningEffort } : {}),
      };
    }).sort(function(a, b) { return a.name.localeCompare(b.name); });
    if (!current()) return [];
    const visionIds = models.filter(modelMetadataSupportsVision).map(model => model.id);
    localStorage.setItem('labcharts-custom-vision-models', JSON.stringify(visionIds));
    localStorage.setItem('labcharts-custom-models', JSON.stringify(models));
    if (!getCustomApiModel() && models.length) {
      const preferred = findPreferredModel(models, CUSTOM_DEFAULT_CANDIDATES);
      setCustomApiModel((preferred || models[0]!).id);
    }
    notifyAIModelCatalogChanged();
    return models;
  } catch (e) {
    return [];
  }
}

export async function validateCustomApiKey(baseUrl: string, key: string) {
  try {
    const normalized = normalizeCustomApiBaseUrl(baseUrl);
    if (normalized.error || !normalized.url) {
      return { valid: false, error: normalized.error || 'Enter a valid Custom API base URL' };
    }
    const url = normalized.url;
    const res = await _customApiFetchModels(url + '/models', key);
    let noModels = false;
    if (res.status === 401 || res.status === 403) return { valid: false, error: 'Invalid API key' };
    if (res.status === 404) noModels = true;
    else if (!res.ok) return { valid: false, error: 'Server returned status ' + res.status };
    if (res.ok || noModels) {
      const probeBody = JSON.stringify({ model: 'x', messages: [{ role: 'user', content: 'hi' }], max_tokens: 1 });
      const probeOpts: RequestInit = {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: probeBody,
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.timeout(CUSTOM_METADATA_TIMEOUT_MS),
      };
      const probe = await fetch(url + '/chat/completions', probeOpts);
      if (probe.status === 401 || probe.status === 403) {
        let errBody: { error?: { type?: unknown; code?: unknown } } | null = null;
        try {
          errBody = await probe.json() as { error?: { type?: unknown; code?: unknown } };
        } catch {
          return { valid: false, error: 'Invalid API key' };
        }
        const errType = errBody?.error?.type || '';
        const errCode = errBody?.error?.code || '';
        if (!errType || errType === 'AuthError' || errType === 'authentication_error' || errCode === 'invalid_api_key') {
          return { valid: false, error: 'Invalid API key' };
        }
      }
    }
    return noModels ? { valid: true, noModels: true } : { valid: true };
  } catch (e) {
    return { valid: false, error: customBrowserConnectionError(e, [key]).message };
  }
}

export async function callCustomAPI(opts: ProviderRequestOptions) {
  const rawUrl = getCustomApiUrl();
  const key = getCustomApiKey();
  if (!rawUrl) throw new Error('No Custom API URL configured. Set it in Settings.');
  const normalized = normalizeCustomApiBaseUrl(rawUrl);
  if (normalized.error || !normalized.url) {
    throw new Error(normalized.error || 'Invalid Custom API URL configured. Set a valid http(s) URL in Settings.');
  }
  const baseUrl = normalized.url;
  if (!key) throw new Error('No Custom API key configured. Add your key in Settings.');
  try {
    return await callOpenAICompatibleAPI(
      baseUrl + '/chat/completions',
      key,
      String(opts?.modelOverride || getCustomApiModel()),
      'Custom',
      opts,
      {},
      { useProxy: false },
    );
  } catch (error) {
    if (/Cannot reach Custom API/i.test(getErrorMessage(error))) {
      throw customBrowserConnectionError(error, [key]);
    }
    throw error;
  }
}
