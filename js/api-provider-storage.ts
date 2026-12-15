// api-provider-storage.js — persisted AI provider settings, keys, and model caches.

import { getRoutstrSessionKey, saveRoutstrSessionKey } from './routstr-session.js';
import { getCachedKey, updateKeyCache } from './crypto-key-cache.js';
import {
  dispatchAISettingsLocalChangedRuntime,
  encryptedSetProviderItemRuntime,
  refreshAIProviderSelectionRuntime,
  touchRoutstrSessionClock,
} from './api-provider-storage-runtime.js';
import {
  isAppExtensionAIProviderActive,
  notifyAppExtensionAICredentialChanged,
} from './app-extension-runtime.js';
import { normalizeCustomApiBaseUrl } from './url-safety.js';

const encryptedWriteQueues = new Map<string, Promise<unknown>>();
function enqueueEncryptedWrite(storageKey: string, task: () => Promise<void>): Promise<void> {
  const previous = encryptedWriteQueues.get(storageKey) || Promise.resolve();
  const operation = previous.then(task);
  const settled = operation.catch(() => {});
  encryptedWriteQueues.set(storageKey, settled);
  void settled.then(() => {
    if (encryptedWriteQueues.get(storageKey) === settled) encryptedWriteQueues.delete(storageKey);
  });
  return operation;
}

export interface StoredProviderModel extends Record<string, unknown> {
  id: string; name?: string;
  reasoning?: { mandatory?: unknown; supported_efforts?: unknown };
  model_spec?: { capabilities?: { supportsE2EE?: unknown; supportsVision?: unknown; supportsWebSearch?: unknown } };
}
interface StoredLocalAiConfig extends Record<string, unknown> { url: string; model: unknown; mode: unknown; apiKey: unknown }

function notifyAISelectionChanged() {
  refreshAIProviderSelectionRuntime();
}

function saveSelectedModel(storageKey: string, model: string) {
  localStorage.setItem(storageKey, model);
  markAISettingsLocal();
  notifyAISelectionChanged();
}

export function getAIProvider() { return localStorage.getItem('labcharts-ai-provider') || 'openrouter'; }
export function setAIProvider(provider: string) { saveSelectedModel('labcharts-ai-provider', provider); }
export function isAIPaused() { return localStorage.getItem('labcharts-ai-paused') === 'true'; }
export function setAIPaused(v: unknown) { localStorage.setItem('labcharts-ai-paused', v ? 'true' : 'false'); }

const AI_SETTINGS_LOCAL_LOCK_UNTIL_KEY = 'labcharts-ai-settings-local-lock-until';

export function markAISettingsLocal() {
  try {
    sessionStorage.setItem(AI_SETTINGS_LOCAL_LOCK_UNTIL_KEY, String(Date.now() + 5 * 60 * 1000));
  } catch {}
  dispatchAISettingsLocalChangedRuntime();
}

export function notifyAIModelCatalogChanged() { return dispatchAISettingsLocalChangedRuntime(); }

export function hasAIProvider(provider = getAIProvider()) {
  if (isAIPaused()) return false;
  if (isAppExtensionAIProviderActive(provider)) return true;
  if (provider === 'venice') return hasVeniceKey();
  if (provider === 'openrouter') return hasOpenRouterKey();
  if (provider === 'routstr') return hasRoutstrKey();
  if (provider === 'ppq') return hasPpqKey();
  if (provider === 'custom') return hasCustomApiKey() && !!getCustomApiUrl();
  return true; // Ollama — optimistic, errors caught at call time
}

function cleanLocalAiServerUrl(value: unknown) {
  const raw = String(value || '').trim();
  if (!raw) return raw;
  try {
    const parsed = new URL(raw);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) {
      return '';
    }
    parsed.hash = '';
    parsed.search = '';
    parsed.pathname = parsed.pathname.replace(/\/(?:v1(?:\/(?:models|chat\/completions))?|api\/v1\/models)\/?$/i, '') || '/';
    return parsed.href.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function getOllamaConfig() {
  const defaults = { url: 'http://localhost:11434', model: 'llama3.2', mode: 'ollama', apiKey: '' };
  try {
    const parsed = JSON.parse(getCachedKey('labcharts-ollama') ?? 'null') as Partial<StoredLocalAiConfig> | null;
    const config = { ...defaults, ...parsed };
    const rawUrl = String(config.url || '').trim();
    const cleaned = cleanLocalAiServerUrl(rawUrl);
    if (rawUrl && !cleaned) {
      config.url = defaults.url;
      config.apiKey = '';
    } else {
      config.url = cleaned || defaults.url;
    }
    return config;
  }
  catch { return defaults; }
}
export function saveOllamaConfig(config: Record<string, unknown> & { url: unknown }) {
  return enqueueEncryptedWrite('labcharts-ollama', async () => {
    const nextUrl = cleanLocalAiServerUrl(config.url);
    const prevOrigin = normalizedLocalAiOrigin(getOllamaConfig().url);
    const nextOrigin = normalizedLocalAiOrigin(nextUrl);
    const initialPiiKey = getCachedKey('labcharts-ollama-pii-key') || '';
    if (
      prevOrigin !== nextOrigin
      && !localStorage.getItem('labcharts-ollama-pii-url')
      && initialPiiKey
      && !initialPiiKey.startsWith(OLLAMA_PII_KEY_PREFIX)
    ) {
      await enqueueEncryptedWrite('labcharts-ollama-pii-key', async () => {
        if (localStorage.getItem('labcharts-ollama-pii-url')) return;
        const storedPiiKey = getCachedKey('labcharts-ollama-pii-key') || '';
        if (!storedPiiKey || storedPiiKey.startsWith(OLLAMA_PII_KEY_PREFIX)) return;
        const bound = boundOllamaPIIKey(prevOrigin, storedPiiKey);
        if (bound) {
          await encryptedSetProviderItemRuntime('labcharts-ollama-pii-key', bound);
          updateKeyCache('labcharts-ollama-pii-key', bound);
        } else {
          localStorage.removeItem('labcharts-ollama-pii-key');
          updateKeyCache('labcharts-ollama-pii-key', '');
        }
      });
    }
    const rawInputUrl = String(config.url || '').trim();
    const json = JSON.stringify(rawInputUrl && !nextUrl
      ? { ...config, url: '', apiKey: '' }
      : { ...config, url: nextUrl });
    await encryptedSetProviderItemRuntime('labcharts-ollama', json);
    updateKeyCache('labcharts-ollama', json);
    if (prevOrigin !== nextOrigin) {
      localStorage.removeItem('labcharts-ollama-models');
      localStorage.removeItem('labcharts-ollama-is-ollama-server');
    }
    markAISettingsLocal();
  });
}

const OLLAMA_PII_KEY_PREFIX = 'getbased-ollama-pii-credential-v1:';
function normalizedLocalAiOrigin(url: unknown) {
  const cleaned = cleanLocalAiServerUrl(url);
  if (!cleaned) return '';
  try {
    const parsed = new URL(cleaned);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password || parsed.origin === 'null') {
      return '';
    }
    return parsed.origin;
  } catch {
    return '';
  }
}
function boundOllamaPIIKey(url: unknown, key: string) {
  if (!key) return '';
  const origin = normalizedLocalAiOrigin(url);
  return origin ? OLLAMA_PII_KEY_PREFIX + JSON.stringify([origin, key]) : '';
}

export function getOllamaMainModel() { return localStorage.getItem('labcharts-ollama-model') || (getOllamaConfig().model as string) || 'llama3.2'; }
export function setOllamaMainModel(model: string) { saveSelectedModel('labcharts-ollama-model', model); }
export function getOllamaPIIUrl() { return cleanLocalAiServerUrl(localStorage.getItem('labcharts-ollama-pii-url') || getOllamaConfig().url); }
export function setOllamaPIIUrl(url: unknown) {
  const raw = String(url || '').trim();
  const cleaned = cleanLocalAiServerUrl(raw);
  if (raw && !cleaned) {
    throw new Error('Local AI URL must use http:// or https:// without embedded credentials');
  }
  if (normalizedLocalAiOrigin(getOllamaPIIUrl()) !== normalizedLocalAiOrigin(cleaned)) {
    const stored = getCachedKey('labcharts-ollama-pii-key');
    if (stored && !stored.startsWith(OLLAMA_PII_KEY_PREFIX)) {
      localStorage.removeItem('labcharts-ollama-pii-key');
      updateKeyCache('labcharts-ollama-pii-key', '');
    }
  }
  localStorage.setItem('labcharts-ollama-pii-url', cleaned);
  markAISettingsLocal();
}
export function getOllamaPIIApiKey() {
  const stored = getCachedKey('labcharts-ollama-pii-key') || '';
  if (stored) {
    if (stored.startsWith(OLLAMA_PII_KEY_PREFIX)) {
      try {
        const pair: unknown = JSON.parse(stored.slice(OLLAMA_PII_KEY_PREFIX.length));
        const currentOrigin = normalizedLocalAiOrigin(getOllamaPIIUrl());
        if (Array.isArray(pair) && currentOrigin && pair[0] === currentOrigin && typeof pair[1] === 'string') {
          return pair[1];
        }
      } catch {}
    } else {
      return stored;
    }
  }
  try {
    const main = getOllamaConfig();
    const piiOrigin = normalizedLocalAiOrigin(getOllamaPIIUrl());
    const mainOrigin = normalizedLocalAiOrigin(main.url);
    return piiOrigin && piiOrigin === mainOrigin ? (main.apiKey as string) : '';
  } catch {
    return '';
  }
}
export function saveOllamaPIIApiKey(key: string, url: unknown = getOllamaPIIUrl()) {
  return enqueueEncryptedWrite('labcharts-ollama-pii-key', async () => {
    const boundKey = boundOllamaPIIKey(url, key);
    await encryptedSetProviderItemRuntime('labcharts-ollama-pii-key', boundKey);
    updateKeyCache('labcharts-ollama-pii-key', boundKey);
    markAISettingsLocal();
  });
}
export function saveOllamaPIIConnection(url: unknown, key: string): Promise<void> {
  return enqueueEncryptedWrite('labcharts-ollama-pii-key', async () => {
    const cleanedUrl = cleanLocalAiServerUrl(url);
    const previousRawKey = getCachedKey('labcharts-ollama-pii-key') || '';
    const boundKey = boundOllamaPIIKey(cleanedUrl, key);
    await encryptedSetProviderItemRuntime('labcharts-ollama-pii-key', boundKey);
    try {
      localStorage.setItem('labcharts-ollama-pii-url', cleanedUrl);
    } catch (error) {
      await encryptedSetProviderItemRuntime('labcharts-ollama-pii-key', previousRawKey);
      throw error;
    }
    updateKeyCache('labcharts-ollama-pii-key', boundKey);
    markAISettingsLocal();
  });
}
export function getOllamaPIIModel() { return localStorage.getItem('labcharts-ollama-pii-model') || getOllamaMainModel(); }
export function setOllamaPIIModel(model: string) {
  localStorage.setItem('labcharts-ollama-pii-model', model);
  markAISettingsLocal();
}

export function getVeniceKey() { return getCachedKey('labcharts-venice-key') || ''; }
export function saveVeniceKey(key: string) {
  return enqueueEncryptedWrite('labcharts-venice-key', async () => {
    await encryptedSetProviderItemRuntime('labcharts-venice-key', key);
    updateKeyCache('labcharts-venice-key', key);
    markAISettingsLocal();
  });
}
export function hasVeniceKey() { return !!getVeniceKey(); }
export function getVeniceModel() { return localStorage.getItem('labcharts-venice-model') || 'llama-3.3-70b'; }
export function setVeniceModel(model: string) { saveSelectedModel('labcharts-venice-model', model); }

export function readStoredArray<Row = StoredProviderModel>(key: string): Row[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(parsed) ? parsed as Row[] : [];
  } catch {
    return [];
  }
}

export function modelListHasId(models: readonly (Pick<StoredProviderModel, 'id'> | null | undefined)[], id: unknown) {
  return models.some(function(m) { return m && m.id === id; });
}

function veniceE2EEModelsCacheKnown() {
  return localStorage.getItem('labcharts-venice-e2ee-models') !== null;
}

function ppqPrivateModelsCacheKnown() {
  return localStorage.getItem('labcharts-ppq-private-models') !== null;
}

export const FLASH_DEFAULT_MODEL_CANDIDATES = [
  // 1. Primary: Z-AI GLM 5.3 Flash (fast, capable, low cost)
  'z-ai/glm-5.3-flash', 'z-ai-glm-5-3-flash', 'zai-org-glm-5-3-flash', 'glm-5.3-flash', 'glm-5-3-flash',
  // 2. Fallback 1: DeepSeek Flash (rolling aliases -> V4.1 Flash 1214 -> 1017 -> base)
  '~deepseek/deepseek-flash-latest', 'deepseek/deepseek-flash-latest', 'deepseek-flash-latest', 'deepseek/deepseek-flash', 'deepseek-flash',
  'deepseek/deepseek-v4.1-flash-1214', 'deepseek-v4.1-flash-1214', 'deepseek-v4-1-flash-1214', 'deepseek-ai/deepseek-v4.1-flash-1214',
  'deepseek/deepseek-v4.1-flash-1017', 'deepseek-v4.1-flash-1017', 'deepseek-v4-1-flash-1017',
  'deepseek/deepseek-v4.1-flash', '~deepseek/deepseek-v4.1-flash', 'deepseek-v4.1-flash', 'deepseek-v4-1-flash',
  // 3. Fallback 2: Grok 4.1 Fast / Grok 4
  'x-ai/grok-4.1-fast', 'grok-41-fast', 'grok-4.1-fast', 'x-ai/grok-4', 'grok-4',
] as const;
const VENICE_E2EE_DEFAULT_CANDIDATES = ['e2ee-glm-5-3-flash', 'e2ee-glm-5-2', 'e2ee-glm-5-2-p', 'glm-5-2'];
const PPQ_PRIVATE_DEFAULT_CANDIDATES = ['private/glm-5-3', 'private/deepseek-v4-1-flash', 'private/glm-5-2'];

function normalizedPreferredModelId(id: unknown) {
  return String(id || '').toLowerCase().replace(/[_.]/g, '-');
}

function modelMatchesPreferredId(modelId: unknown, preferredId: unknown) {
  if (!modelId || !preferredId) return false;
  const id = String(modelId);
  const preferred = String(preferredId);
  if (id === preferred) return true;
  if (id.startsWith(`${preferred}:`) || id.startsWith(`${preferred}-`) || id.startsWith(`${preferred}@`)) return true;
  const normalized = normalizedPreferredModelId(id);
  const normalizedPreferred = normalizedPreferredModelId(preferred);
  if (normalized === normalizedPreferred) return true;
  return normalized.startsWith(`${normalizedPreferred}:`)
    || normalized.startsWith(`${normalizedPreferred}-`)
    || normalized.startsWith(`${normalizedPreferred}@`);
}

function findPreferredStoredModel(models: StoredProviderModel[], preferredIds: readonly unknown[]) {
  for (const id of preferredIds) {
    if (!id) continue;
    const normalizedPreferred = normalizedPreferredModelId(id);
    const found = models.find(function(model) { return model?.id === id; })
      || models.find(function(model) { return normalizedPreferredModelId(model?.id) === normalizedPreferred; })
      || models.find(function(model) { return modelMatchesPreferredId(model?.id, id); });
    if (found) return found;
  }
  return null;
}

export function modelSupportsVeniceE2EE(model: Partial<StoredProviderModel> | null | undefined) {
  const supports = model?.model_spec?.capabilities?.supportsE2EE;
  if (supports === true) return true;
  if (supports === false) return false;
  return typeof model?.id === 'string' && model.id.startsWith('e2ee-');
}

function preferredVeniceModelId(models: StoredProviderModel[], savedId: string | null, preferRegular = false) {
  if (!models.length) return '';
  if (savedId && modelListHasId(models, savedId)) return savedId;
  if (!preferRegular) {
    const preferred = findPreferredStoredModel(models, VENICE_E2EE_DEFAULT_CANDIDATES);
    if (preferred) return preferred.id;
  }
  if (preferRegular) {
    const preferred = findPreferredStoredModel(models, FLASH_DEFAULT_MODEL_CANDIDATES);
    if (preferred) return preferred.id;
    const llama = models.find(function(m) { return m.id && m.id.includes('llama-3.3-70b'); });
    if (llama) return llama.id;
  }
  return models[0]!.id;
}

export function syncVeniceModelSelection(regularModels: StoredProviderModel[], e2eeModels: StoredProviderModel[]) {
  const savedRaw = localStorage.getItem('labcharts-venice-model');
  const current = getVeniceModel();
  const e2eeOn = getVeniceE2EE() || isE2EEModel(current);
  if (e2eeOn) {
    if (e2eeModels.length) {
      if (!savedRaw || !modelListHasId(e2eeModels, current)) {
        const next = preferredVeniceModelId(e2eeModels, localStorage.getItem('labcharts-venice-model-e2ee'));
        if (next) {
          setVeniceModel(next);
          localStorage.setItem('labcharts-venice-model-e2ee', next);
        }
      }
      return;
    }
    return;
  }
  if (regularModels.length && (!savedRaw || !modelListHasId(regularModels, current))) {
    const next = preferredVeniceModelId(regularModels, localStorage.getItem('labcharts-venice-model-regular'), true);
    if (next) setVeniceModel(next);
  }
}

export function veniceModelsCacheStale() {
  const fetchedAt = Number(localStorage.getItem('labcharts-venice-models-fetched-at') || 0);
  return !fetchedAt || Date.now() - fetchedAt > 60 * 60 * 1000;
}

export function getVeniceModelDisplay() {
  const id = getVeniceModel();
  const cached = [
    ...readStoredArray('labcharts-venice-models'),
    ...readStoredArray('labcharts-venice-e2ee-models')
  ];
  const m = cached.find(function(x) { return x.id === id; });
  return m ? (m.name || m.id) : id;
}

export function getVeniceE2EE() { return localStorage.getItem('labcharts-venice-e2ee') === 'on'; }
export function setVeniceE2EE(on: unknown) {
  localStorage.setItem('labcharts-venice-e2ee', on ? 'on' : 'off');
  markAISettingsLocal();
}

export function isE2EEModel(modelId: unknown) {
  if (typeof modelId !== 'string') return false;
  const e2eeModels = readStoredArray('labcharts-venice-e2ee-models');
  if (veniceE2EEModelsCacheKnown()) return modelListHasId(e2eeModels, modelId);
  return modelId.startsWith('e2ee-');
}

export function isVeniceE2EEActive() {
  return isE2EEModel(getVeniceModel());
}

export function getOpenRouterKey() { return getCachedKey('labcharts-openrouter-key') || ''; }
export function saveOpenRouterKey(key: string) {
  return enqueueEncryptedWrite('labcharts-openrouter-key', async () => {
    await encryptedSetProviderItemRuntime('labcharts-openrouter-key', key);
    updateKeyCache('labcharts-openrouter-key', key);
    markAISettingsLocal();
    await notifyAppExtensionAICredentialChanged({ provider: 'openrouter', source: 'user', hasCredential: Boolean(key) });
  });
}
export function hasOpenRouterKey() { return !!getOpenRouterKey(); }
export function getOpenRouterModel() {
  let m = localStorage.getItem('labcharts-openrouter-model');
  // Fix legacy hyphenated IDs (OpenRouter uses dots: anthropic/claude-sonnet-4.6)
  if (m === 'anthropic/claude-sonnet-4-6') { m = 'anthropic/claude-sonnet-4.6'; localStorage.setItem('labcharts-openrouter-model', m); }
  return m || 'anthropic/claude-sonnet-4.6';
}
export function setOpenRouterModel(model: string) { saveSelectedModel('labcharts-openrouter-model', model); }
export function getOpenRouterModelDisplay() {
  const id = getOpenRouterModel();
  const cached = readStoredArray('labcharts-openrouter-models');
  const m = cached.find(function(x) { return x.id === id; });
  return m ? (m.name || m.id) : id;
}
export function getOpenRouterPricing(modelId: string) {
  let cached: Record<string, { input: number; output: number }> = {}; try { cached = JSON.parse(localStorage.getItem('labcharts-openrouter-pricing') || '{}'); } catch(e) {}
  return cached[modelId] || null;
}

export function getRoutstrKey(nodeUrl?: string | null) { return getRoutstrSessionKey(nodeUrl); }
export function touchRoutstrSession() {
  touchRoutstrSessionClock();
  markAISettingsLocal();
}
export async function saveRoutstrKey(key: string, nodeUrl?: string | null, expectedKey?: string) {
  await saveRoutstrSessionKey(key, nodeUrl, expectedKey);
  markAISettingsLocal();
}
export function hasRoutstrKey() { return !!getRoutstrKey(); }
export function getRoutstrModel() { return localStorage.getItem('labcharts-routstr-model') || 'claude-sonnet-4.6'; }
export function setRoutstrModel(model: string) { saveSelectedModel('labcharts-routstr-model', model); }
export function getRoutstrModelDisplay() {
  const id = getRoutstrModel();
  const cached = [
    ...readStoredArray('labcharts-routstr-models'),
    ...readStoredArray('labcharts-routstr-private-models'),
  ];
  const m = cached.find(function(x) { return x.id === id; });
  return m ? (m.name || m.id) : id;
}
export function isRoutstrTinfoilModel(modelId: unknown) {
  return typeof modelId === 'string' && modelId.startsWith('tinfoil-');
}
export function isRoutstrPrivateModeActive() {
  return isRoutstrTinfoilModel(getRoutstrModel());
}
export function syncRoutstrModelSelection(regularModels: StoredProviderModel[], privateModels: StoredProviderModel[]) {
  const current = getRoutstrModel();
  if (isRoutstrTinfoilModel(current)) {
    if (privateModels.length && !modelListHasId(privateModels, current)) {
      const saved = localStorage.getItem('labcharts-routstr-model-private');
      const preferred = findPreferredStoredModel(privateModels, [
        'tinfoil-glm-5-3-flash',
        'tinfoil-deepseek-v4-1-flash',
        'tinfoil-gemma4-31b',
        'tinfoil-kimi-k2-6',
        'tinfoil-deepseek-v4-pro',
        'tinfoil-glm-5-2',
      ]);
      const next = saved && modelListHasId(privateModels, saved) ? saved : (preferred?.id || privateModels[0]!.id);
      setRoutstrModel(next);
      localStorage.setItem('labcharts-routstr-model-private', next);
    }
    return;
  }
  if (regularModels.length && !modelListHasId(regularModels, current)) {
    const saved = localStorage.getItem('labcharts-routstr-model-regular');
    const preferred = findPreferredStoredModel(regularModels, FLASH_DEFAULT_MODEL_CANDIDATES);
    const next = saved && modelListHasId(regularModels, saved) ? saved : (preferred?.id || regularModels[0]!.id);
    setRoutstrModel(next);
  }
}

export function getPpqKey() { return getCachedKey('labcharts-ppq-key') || ''; }
export function savePpqKey(key: string) {
  return enqueueEncryptedWrite('labcharts-ppq-key', async () => {
    await encryptedSetProviderItemRuntime('labcharts-ppq-key', key);
    updateKeyCache('labcharts-ppq-key', key);
    markAISettingsLocal();
  });
}
export function hasPpqKey() { return !!getPpqKey(); }
export function getPpqModel() { return localStorage.getItem('labcharts-ppq-model') || 'claude-sonnet-4.6'; }
export function setPpqModel(model: string) { saveSelectedModel('labcharts-ppq-model', model); }
export function getPpqPrivateMode() { return localStorage.getItem('labcharts-ppq-private-mode') === 'on'; }
export function setPpqPrivateMode(on: unknown) {
  localStorage.setItem('labcharts-ppq-private-mode', on ? 'on' : 'off');
  markAISettingsLocal();
}
export function isPpqPrivateModel(modelId: unknown) {
  if (typeof modelId !== 'string') return false;
  const privateModels = readStoredArray('labcharts-ppq-private-models');
  if (ppqPrivateModelsCacheKnown()) return modelListHasId(privateModels, modelId);
  return modelId.startsWith('private/');
}
export function isPpqPrivateModeActive() {
  return isPpqPrivateModel(getPpqModel());
}
export function syncPpqModelSelection(regularModels: StoredProviderModel[], privateModels: StoredProviderModel[]) {
  const current = getPpqModel();
  const privateOn = getPpqPrivateMode() || isPpqPrivateModel(current);
  if (privateOn) {
    if (privateModels.length && !modelListHasId(privateModels, current)) {
      const saved = localStorage.getItem('labcharts-ppq-model-private');
      const preferred = findPreferredStoredModel(privateModels, PPQ_PRIVATE_DEFAULT_CANDIDATES);
      const next = saved && modelListHasId(privateModels, saved) ? saved : (preferred?.id || privateModels[0]!.id);
      setPpqModel(next);
      localStorage.setItem('labcharts-ppq-model-private', next);
    }
    return;
  }
  if (regularModels.length && !modelListHasId(regularModels, current)) {
    const saved = localStorage.getItem('labcharts-ppq-model-regular');
    const preferred = findPreferredStoredModel(regularModels, FLASH_DEFAULT_MODEL_CANDIDATES);
    const next = saved && modelListHasId(regularModels, saved) ? saved : (preferred?.id || regularModels[0]!.id);
    setPpqModel(next);
  }
}
export function getPpqModelDisplay() {
  const id = getPpqModel();
  const cached = [
    ...readStoredArray('labcharts-ppq-models'),
    ...readStoredArray('labcharts-ppq-private-models')
  ];
  const m = cached.find(function(x) { return x.id === id; });
  return m ? (m.name || m.id) : id;
}
export function getPpqCreditId() { return getCachedKey('labcharts-ppq-credit-id') || ''; }
export function savePpqCreditId(id: string) {
  return enqueueEncryptedWrite('labcharts-ppq-credit-id', async () => {
    await encryptedSetProviderItemRuntime('labcharts-ppq-credit-id', id);
    updateKeyCache('labcharts-ppq-credit-id', id);
    markAISettingsLocal();
  });
}

const CUSTOM_KEY_PREFIX = 'getbased-custom-credential-v1:';
function boundCustomCredential(url: string, key: string) {
  return key ? CUSTOM_KEY_PREFIX + JSON.stringify([url, key]) : '';
}
export function getCustomApiUrl() { return localStorage.getItem('labcharts-custom-url') || ''; }
export function setCustomApiUrl(url: string) {
  const trimmed = String(url || '').trim();
  let normalized = '';
  if (trimmed) {
    const check = normalizeCustomApiBaseUrl(trimmed);
    if (check.error || !check.url) throw new Error(check.error || 'Enter a valid Custom API base URL');
    normalized = check.url;
  }
  if (normalized !== getCustomApiUrl()) {
    // A legacy plaintext-in-vault credential has no authenticated endpoint yet.
    const old = getCachedKey('labcharts-custom-key');
    if (old && !old.startsWith(CUSTOM_KEY_PREFIX)) {
      localStorage.removeItem('labcharts-custom-key');
      updateKeyCache('labcharts-custom-key', '');
    }
  }
  localStorage.setItem('labcharts-custom-url', normalized);
  markAISettingsLocal();
}
export function getCustomApiKey() {
  const record = getCachedKey('labcharts-custom-key') || '';
  if (!record.startsWith(CUSTOM_KEY_PREFIX)) return localStorage.getItem('labcharts-custom-key-requires-binding') === 'true' ? '' : record;
  try {
    const pair: unknown = JSON.parse(record.slice(CUSTOM_KEY_PREFIX.length));
    return Array.isArray(pair) && pair[0] === getCustomApiUrl() && typeof pair[1] === 'string' ? pair[1] : '';
  } catch { return ''; }
}
// Publish a coherent endpoint/key cache only after the encrypted write succeeds.
// Connection writes serialize; failed endpoint storage restores the previous key.
let customConnectionWrite: Promise<unknown> = Promise.resolve();
async function writeCustomApiConnection(normalizedUrl: string, key: string): Promise<void> {
  const previousKey = getCachedKey('labcharts-custom-key') || '';
  const boundKey = boundCustomCredential(normalizedUrl, key);
  await encryptedSetProviderItemRuntime('labcharts-custom-key', boundKey);
  try {
    if (normalizedUrl) {
      const endpointChanged = getCustomApiUrl() !== normalizedUrl;
      localStorage.setItem('labcharts-custom-url', normalizedUrl);
      if (endpointChanged) for (const name of ['labcharts-custom-model', 'labcharts-custom-models', 'labcharts-custom-vision-models']) localStorage.removeItem(name);
    }
    else for (const name of ['labcharts-custom-url', 'labcharts-custom-model', 'labcharts-custom-models', 'labcharts-custom-vision-models']) localStorage.removeItem(name);
    if (boundKey) localStorage.removeItem('labcharts-custom-key-requires-binding');
  } catch (error) {
    await encryptedSetProviderItemRuntime('labcharts-custom-key', previousKey);
    throw error;
  }
  updateKeyCache('labcharts-custom-key', boundKey);
  markAISettingsLocal();
}
export function saveCustomApiKey(key: string): Promise<void> {
  const operation = customConnectionWrite.then(async () => {
    const trimmedUrl = getCustomApiUrl().trim();
    let normalizedUrl = '';
    if (trimmedUrl) {
      const check = normalizeCustomApiBaseUrl(trimmedUrl);
      if (check.error || !check.url) throw new Error(check.error || 'Enter a valid Custom API base URL');
      normalizedUrl = check.url;
    }
    await writeCustomApiConnection(normalizedUrl, key);
  });
  customConnectionWrite = operation.catch(() => {});
  return operation;
}
export function saveCustomApiConnection(url: string, key: string): Promise<void> {
  const trimmedUrl = String(url || '').trim();
  let normalizedUrl = '';
  if (trimmedUrl) {
    const check = normalizeCustomApiBaseUrl(trimmedUrl);
    if (check.error || !check.url) return Promise.reject(new Error(check.error || 'Enter a valid Custom API base URL'));
    normalizedUrl = check.url;
  }
  const operation = customConnectionWrite.then(() => writeCustomApiConnection(normalizedUrl, key));
  customConnectionWrite = operation.catch(() => {});
  return operation;
}
export function hasCustomApiKey() { return !!getCustomApiKey(); }
export function getCustomApiModel() { return localStorage.getItem('labcharts-custom-model') || ''; }
export function setCustomApiModel(model: string) { saveSelectedModel('labcharts-custom-model', model); }
export function getCustomApiModelDisplay() {
  const id = getCustomApiModel();
  if (!id) return '(no model selected)';
  const cached = readStoredArray('labcharts-custom-models');
  const m = cached.find(function(x) { return x.id === id; });
  return m ? (m.name || m.id) : id;
}
