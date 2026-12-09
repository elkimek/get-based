// api.js - AI provider facade and call router.

import { getAIProvider, getRoutstrKey, getCustomApiUrl, getOllamaConfig, isAIPaused } from './api-provider-storage.js';
import type { ProviderRequestOptions } from './api-openai-compatible.js';
import type { LocalAiRequestOptions } from './api-local.js';
import { clearVeniceE2EESessionRuntime } from './api-runtime.js';
import { state } from './state.js';
import { getActiveModelId } from './api-models.js';

export interface AIProviderRequestOptions extends ProviderRequestOptions, LocalAiRequestOptions {consentKind?: string | undefined}

function createProviderLoader<Module>(loadModule: () => Promise<Module>, loadRetryModule: () => Promise<Module>) {
  let modulePromise: Promise<Module> | null = null;
  let useRetryUrl = false;
  return function loadProviderModule() {
    if (!modulePromise) {
      modulePromise = (useRetryUrl ? loadRetryModule() : loadModule())
        .catch(err => {
          modulePromise = null;
          useRetryUrl = true;
          throw err;
        });
    }
    return modulePromise;
  };
}

const loadLocalApi = createProviderLoader(
  () => import('./api-local.js'),
  () => import(('./api-local.js?lazy-retry=1' as string)) as Promise<typeof import('./api-local.js')>,
);
let loadedVeniceApi: typeof import('./api-venice.js') | null = null;
const loadVeniceApi = createProviderLoader(
  () => import('./api-venice.js').then(mod => { loadedVeniceApi = mod; return mod; }),
  () => (import(('./api-venice.js?lazy-retry=1' as string)) as Promise<typeof import('./api-venice.js')>).then(mod => { loadedVeniceApi = mod; return mod; }),
);
const loadOpenRouterApi = createProviderLoader(
  () => import('./api-openrouter.js'),
  () => import(('./api-openrouter.js?lazy-retry=1' as string)) as Promise<typeof import('./api-openrouter.js')>,
);
const loadRoutstrApi = createProviderLoader(
  () => import('./api-routstr.js'),
  () => import(('./api-routstr.js?lazy-retry=1' as string)) as Promise<typeof import('./api-routstr.js')>,
);
const loadPpqApi = createProviderLoader(
  () => import('./api-ppq.js'),
  () => import(('./api-ppq.js?lazy-retry=1' as string)) as Promise<typeof import('./api-ppq.js')>,
);
const loadCustomApi = createProviderLoader(
  () => import('./api-custom.js'),
  () => import(('./api-custom.js?lazy-retry=1' as string)) as Promise<typeof import('./api-custom.js')>,
);

export {
  AI_IMPORT_REQUEST_TIMEOUT_MS,
  FETCH_REQUEST_TIMEOUT_MS,
  STREAM_STALL_TIMEOUT_MS,
} from './api-transport.js';
export {
  deduplicateModels,
  findPreferredModel,
  fetchOpenRouterModelPricing,
  fetchOpenRouterModels,
  fetchVeniceModels,
  getActiveModelDisplay,
  getActiveModelId,
  isRecommendedModel,
  modelMetadataIsAvailable,
  modelMetadataSupportsVision,
  needsMaxCompletionTokens,
  renderModelPricingHint,
  selectLatestModelFamilies,
  selectLatestRecommendedModels,
  isWebSearchPreferenceEnabled,
  supportsAutoWebSearch,
  supportsVision,
  supportsWebSearch,
  validateOpenRouterKey,
  validateVeniceKey,
} from './api-models.js';
export {
  getAIProvider,
  setAIProvider,
  isAIPaused,
  setAIPaused,
  markAISettingsLocal,
  hasAIProvider,
  getOllamaConfig,
  saveOllamaConfig,
  getOllamaMainModel,
  setOllamaMainModel,
  getOllamaPIIUrl,
  setOllamaPIIUrl,
  getOllamaPIIApiKey,
  saveOllamaPIIApiKey,
  saveOllamaPIIConnection,
  getOllamaPIIModel,
  setOllamaPIIModel,
  getVeniceKey,
  saveVeniceKey,
  hasVeniceKey,
  getVeniceModel,
  setVeniceModel,
  getVeniceModelDisplay,
  getVeniceE2EE,
  setVeniceE2EE,
  isE2EEModel,
  isVeniceE2EEActive,
  getOpenRouterKey,
  saveOpenRouterKey,
  hasOpenRouterKey,
  getOpenRouterModel,
  setOpenRouterModel,
  getOpenRouterModelDisplay,
  getOpenRouterPricing,
  getRoutstrKey,
  saveRoutstrKey,
  touchRoutstrSession,
  hasRoutstrKey,
  getRoutstrModel,
  setRoutstrModel,
  getRoutstrModelDisplay,
  isRoutstrTinfoilModel,
  isRoutstrPrivateModeActive,
  syncRoutstrModelSelection,
  getPpqKey,
  savePpqKey,
  hasPpqKey,
  getPpqModel,
  setPpqModel,
  getPpqModelDisplay,
  getPpqPrivateMode,
  setPpqPrivateMode,
  isPpqPrivateModel,
  isPpqPrivateModeActive,
  syncPpqModelSelection,
  getPpqCreditId,
  savePpqCreditId,
  getCustomApiUrl,
  setCustomApiUrl,
  getCustomApiKey,
  saveCustomApiKey,
  saveCustomApiConnection,
  hasCustomApiKey,
  getCustomApiModel,
  setCustomApiModel,
  getCustomApiModelDisplay,
} from './api-provider-storage.js';
export {
  generatePKCE,
  startOpenRouterOAuth,
  rememberOpenRouterOAuthPreviousProvider,
  restoreOpenRouterOAuthPreviousProvider,
  clearOpenRouterOAuthSession,
  hasPendingOpenRouterOAuthSession,
  markOpenRouterOAuthSettingsLocal,
  exchangeOpenRouterCode,
} from './api-openrouter-oauth.js';

export async function callOllamaChat(...args: Parameters<typeof import('./api-local.js').callOllamaChat>) {
  return (await loadLocalApi()).callOllamaChat(...args);
}

export async function callOpenAICompatibleLocalAPI(...args: Parameters<typeof import('./api-local.js').callOpenAICompatibleLocalAPI>) {
  return (await loadLocalApi()).callOpenAICompatibleLocalAPI(...args);
}

export function clearVeniceE2EESession() {
  let cleared = false;
  if (loadedVeniceApi) {
    cleared = loadedVeniceApi.clearVeniceE2EESession() || cleared;
  }
  cleared = clearVeniceE2EESessionRuntime() || cleared;
  return cleared;
}

export async function getVeniceBalance(...args: Parameters<typeof import('./api-venice.js').getVeniceBalance>) {
  return (await loadVeniceApi()).getVeniceBalance(...args);
}

export async function callVeniceAPI(...args: Parameters<typeof import('./api-venice.js').callVeniceAPI>) {
  return (await loadVeniceApi()).callVeniceAPI(...args);
}

export async function getOpenRouterBalance(...args: Parameters<typeof import('./api-openrouter.js').getOpenRouterBalance>) {
  return (await loadOpenRouterApi()).getOpenRouterBalance(...args);
}

export async function callOpenRouterAPI(...args: Parameters<typeof import('./api-openrouter.js').callOpenRouterAPI>) {
  return (await loadOpenRouterApi()).callOpenRouterAPI(...args);
}

export async function fetchRoutstrModels(...args: Parameters<typeof import('./api-routstr.js').fetchRoutstrModels>) {
  return (await loadRoutstrApi()).fetchRoutstrModels(...args);
}

export async function validateRoutstrKey(...args: Parameters<typeof import('./api-routstr.js').validateRoutstrKey>) {
  return (await loadRoutstrApi()).validateRoutstrKey(...args);
}

export function getRoutstrNodeUrl() {
  return localStorage.getItem('labcharts-routstr-node') || '';
}

export async function callRoutstrAPI(...args: Parameters<typeof import('./api-routstr.js').callRoutstrAPI>) {
  return (await loadRoutstrApi()).callRoutstrAPI(...args);
}

export async function createRoutstrAccount(token: string, node = getRoutstrNodeUrl(), expectedKey = getRoutstrKey(node)) {
  if (!node) throw new Error('No Routstr node selected. Pick a node in Settings -> Routstr.');
  return (await loadRoutstrApi()).createRoutstrAccount(token, node, expectedKey);
}

export async function getRoutstrBalance(...args: Parameters<typeof import('./api-routstr.js').getRoutstrBalance>) {
  return (await loadRoutstrApi()).getRoutstrBalance(...args);
}

export async function fetchPpqModels(...args: Parameters<typeof import('./api-ppq.js').fetchPpqModels>) {
  return (await loadPpqApi()).fetchPpqModels(...args);
}

export async function validatePpqKey(...args: Parameters<typeof import('./api-ppq.js').validatePpqKey>) {
  return (await loadPpqApi()).validatePpqKey(...args);
}

export async function createPpqAccount(...args: Parameters<typeof import('./api-ppq.js').createPpqAccount>) {
  return (await loadPpqApi()).createPpqAccount(...args);
}

export async function getPpqBalance(...args: Parameters<typeof import('./api-ppq.js').getPpqBalance>) {
  return (await loadPpqApi()).getPpqBalance(...args);
}

export async function createPpqTopup(...args: Parameters<typeof import('./api-ppq.js').createPpqTopup>) {
  return (await loadPpqApi()).createPpqTopup(...args);
}

export async function checkPpqTopupStatus(...args: Parameters<typeof import('./api-ppq.js').checkPpqTopupStatus>) {
  return (await loadPpqApi()).checkPpqTopupStatus(...args);
}

export async function callPpqPrivateAPI(...args: Parameters<typeof import('./api-ppq.js').callPpqPrivateAPI>) {
  return (await loadPpqApi()).callPpqPrivateAPI(...args);
}

export async function callPpqAPI(...args: Parameters<typeof import('./api-ppq.js').callPpqAPI>) {
  return (await loadPpqApi()).callPpqAPI(...args);
}

export async function fetchCustomApiModels(...args: Parameters<typeof import('./api-custom.js').fetchCustomApiModels>) {
  return (await loadCustomApi()).fetchCustomApiModels(...args);
}

export async function validateCustomApiKey(...args: Parameters<typeof import('./api-custom.js').validateCustomApiKey>) {
  return (await loadCustomApi()).validateCustomApiKey(...args);
}

export async function callCustomAPI(...args: Parameters<typeof import('./api-custom.js').callCustomAPI>) {
  return (await loadCustomApi()).callCustomAPI(...args);
}

export async function callClaudeAPI(opts: AIProviderRequestOptions, provider = getAIProvider()) {
  const profileId = state.currentProfile;
  const originatingProvider = getAIProvider();
  const modelId = opts.modelOverride || getActiveModelId(provider);
  const getRecipient = () => {
    if (provider === 'custom') return getCustomApiUrl();
    if (provider === 'ollama') return getOllamaConfig().url;
    if (provider === 'routstr') return localStorage.getItem('labcharts-routstr-node') || '';
    return '';
  };
  const endpoint = getRecipient();
  let expectedModelId = modelId;
  const requestBaseCurrent = () => state.currentProfile === profileId && getAIProvider() === originatingProvider
    && !isAIPaused()
    && getRecipient() === endpoint
    && opts.requestCurrent?.() !== false;
  const requestCurrent = () => requestBaseCurrent()
    && (opts.modelOverride || getActiveModelId(provider)) === expectedModelId;
  const assertCurrent = () => {
    opts.signal?.throwIfAborted();
    if (!requestCurrent()) throw new Error('The AI request recipient or owner changed.');
  };
  assertCurrent();
  const dispatchers = {
    ollama: async () => (await loadLocalApi()).callOpenAICompatibleLocalAPI,
    venice: async () => {
      const veniceApi = await loadVeniceApi();
      return (requestOpts: AIProviderRequestOptions) => veniceApi.callVeniceAPI({
        ...requestOpts,
        onModelSynced: (fromModel: string, toModel: string) => {
          if (!opts.modelOverride && requestBaseCurrent() && expectedModelId === fromModel && toModel) {
            expectedModelId = toModel;
          }
        },
      });
    },
    openrouter: async () => (await loadOpenRouterApi()).callOpenRouterAPI,
    routstr: async () => (await loadRoutstrApi()).callRoutstrAPI,
    ppq: async () => (await loadPpqApi()).callPpqAPI,
    custom: async () => (await loadCustomApi()).callCustomAPI,
  };
  const load = dispatchers[provider as keyof typeof dispatchers];
  if (!Object.hasOwn(dispatchers, provider) || !load) throw new Error('Choose a supported AI provider in Settings.');
  const [{ requireAIProcessingApproval }, dispatch] = await Promise.all([import('./cloud-ai-consent.js'), load()]);
  assertCurrent();
  await requireAIProcessingApproval(provider, {
    kind: opts?.consentKind || 'text',
    modelId,
    endpoint,
  });
  assertCurrent();
  return dispatch({ ...opts, requestCurrent });
}
