// api-models.js - Provider model catalogs, pricing, and capability helpers.

import { getErrorMessage } from './caught-error.js';
import { getModelPricing } from './schema.js';
import { formatLocalAiModelDisplayName, isCloudModel, readPersistedLocalAiCatalog } from './local-ai-provider-shared.js';
import {
  FLASH_DEFAULT_MODEL_CANDIDATES,
  getAIProvider,
  getOllamaConfig,
  getOllamaMainModel,
  getVeniceKey,
  getVeniceModel,
  getVeniceModelDisplay,
  isE2EEModel,
  modelSupportsVeniceE2EE,
  syncVeniceModelSelection,
  isVeniceE2EEActive,
  getOpenRouterKey,
  getOpenRouterModel,
  getOpenRouterModelDisplay,
  getOpenRouterPricing,
  setOpenRouterModel,
  getRoutstrModel,
  getRoutstrModelDisplay,
  getPpqModel,
  getPpqModelDisplay,
  isPpqPrivateModel,
  isPpqPrivateModeActive,
  getCustomApiModel,
  getCustomApiModelDisplay,
  notifyAIModelCatalogChanged,
} from './api-provider-storage.js';
import {
  getAppExtensionAIModelPolicy,
  refreshAppExtensionAI,
} from './app-extension-runtime.js';

import type { StoredProviderModel } from './api-provider-storage.js';
export interface CatalogModel extends StoredProviderModel {
  type?: unknown; architecture?: { input_modalities?: unknown; modality?: unknown };
  input_modalities?: unknown; input?: unknown; modality?: unknown;
  capabilities?: { vision?: unknown; supportsVision?: unknown };
  pricing?: { prompt?: string; completion?: string };
  model_spec?: StoredProviderModel['model_spec'] & { pricing?: { input?: { usd?: unknown }; output?: { usd?: unknown } } };
}
interface CatalogResponse { data?: CatalogModel[] }

/**
 * Provider catalogs use several equivalent flags for a model that should not
 * be offered. Treat an omitted flag as unknown/available and only exclude an
 * explicit negative signal from the provider.
 * @param {unknown} value
 */
export function modelMetadataIsAvailable(value: unknown) {
  if (!value || typeof value !== 'object') return false;
  const model = value as Record<string, unknown>;
  if (model.available === false || model.enabled === false || model.disabled === true
    || model.unavailable === true || model.missing === true) return false;
  const status = String(model.status || '').trim().toLowerCase();
  return !['disabled', 'offline', 'removed', 'unavailable'].includes(status);
}

export function deduplicateModels<Model extends StoredProviderModel>(models: Model[], familyFn: (id: string) => string) {
  const seen: Record<string, boolean> = {};
  return models.filter(function(m) {
    // DeepSeek date suffixes identify separately selectable releases. Preserve
    // them until the recommendation selector compares their actual versions.
    const fam = parseDeepSeekModelId(m.id) ? m.id : familyFn(m.id);
    if (seen[fam]) return false;
    seen[fam] = true;
    return true;
  });
}

/**
 * Read explicit image-input capability metadata from provider model rows.
 * Model names are deliberately not used here: a provider may expose a text-only
 * route for a model family that is multimodal elsewhere.
 */
export function modelMetadataSupportsVision(model: CatalogModel | null | undefined) {
  if (!model || typeof model !== 'object') return false;
  const architecture = model.architecture && typeof model.architecture === 'object'
    ? model.architecture
    : {};
  const inputModalities = [
    ...(Array.isArray(architecture.input_modalities) ? architecture.input_modalities : []),
    ...(Array.isArray(model.input_modalities) ? model.input_modalities : []),
    ...(Array.isArray(model.input) ? model.input : []),
  ].map(value => String(value).toLowerCase());
  const modality = String(architecture.modality || model.modality || '').toLowerCase();
  return inputModalities.includes('image')
    || modality.includes('image')
    || (model as { vision?: unknown }).vision === true
    || model.capabilities?.vision === true
    || model.capabilities?.supportsVision === true
    || model.model_spec?.capabilities?.supportsVision === true;
}

export const GPT_6_DEFAULT_CANDIDATES = [
  'gpt-6.2-sol', 'openai/gpt-6.2-sol', 'gpt-6.3-astra', 'openai/gpt-6.3-astra',
] as const;

// Curated: latest-gen medically capable models only (prefixes matched against IDs)
const OPENROUTER_CURATED = [
  'anthropic/claude-fable-5',
  'anthropic/claude-sonnet-5', 'anthropic/claude-sonnet-4',
  'anthropic/claude-opus-5', 'anthropic/claude-opus-4',
  'openai/gpt-5', 'openai/gpt-6-astra', 'openai/gpt-6-sol',
  'openai/gpt-6.1-sol', 'openai/gpt-6.1-terra',
  'openai/gpt-6.2-astra', 'openai/gpt-6.2-sol',
  'openai/gpt-6.3-astra',
  'google/gemini-4', 'google/gemini-3', 'google/gemini-2',
  'meta/muse-',
  'deepseek/deepseek', '~deepseek/deepseek',
  'qwen/qwen', 'qwen/qwq',
  'z-ai/glm-5',
  'moonshotai/kimi-',
  'x-ai/grok',
];

// Recommendations are shared by Settings, Chat and task-specific model pickers.
// Current releases use exact identities so specialized variants do not inherit
// a recommendation. Each provider uses different ID formats:
// OpenRouter: "provider/model-version" (dots: 4.6)
// Anthropic: "claude-model-version" (hyphens: 4-6, with date suffix)
// Venice: "model-version" (hyphens: 4-6, no provider prefix)
const OPENROUTER_RECOMMENDED = [
  'anthropic/claude-sonnet-4.6',
  'anthropic/claude-opus-4.7',
  'meta/muse-wonder', 'meta/muse-spark-1.3',
  'z-ai/glm-5.3-flash',
  'moonshotai/kimi-k3',
  'x-ai/grok-4',
];
const OPENROUTER_DEFAULT_CANDIDATES = [...FLASH_DEFAULT_MODEL_CANDIDATES, ...GPT_6_DEFAULT_CANDIDATES, 'openai/gpt-6.2-astra', 'openai/gpt-6-astra', 'openai/gpt-6.1-sol', 'anthropic/claude-sonnet-5.6', 'anthropic/claude-sonnet-5.5', 'anthropic/claude-sonnet-5', 'anthropic/claude-sonnet-4.6'];

// Bare prefixes also match namespaced IDs through modelStartsWithRecommended.
const ROUTSTR_RECOMMENDED = ['muse-wonder', 'muse-spark-1.3', 'claude-sonnet-4.6', 'claude-opus-4.7', 'glm-5.3-flash', 'kimi-k3', 'grok-4'];
const ROUTSTR_PRIVATE_RECOMMENDED = ['tinfoil-gemma4-31b', 'tinfoil-kimi-k2-6', 'tinfoil-deepseek-v4-1-flash', 'tinfoil-glm-5-3-flash'];

// PPQ shares regular recommendations with Routstr and uses private/ IDs for Tinfoil TEE models.
const PPQ_RECOMMENDED = ROUTSTR_RECOMMENDED;
const PPQ_PRIVATE_RECOMMENDED = ['private/kimi-k3-1-pro', 'private/deepseek-v4-1-flash', 'private/glm-5-3'];

function normalizedModelId(modelId: unknown) {
  return String(modelId || '').toLowerCase().replace(/[_.]/g, '-');
}

function claude56BaseModelId(modelId: unknown) {
  if (/:(?:batch|free)$/.test(normalizedModelId(modelId))) return '';
  const id = recommendedOptionId(modelId).replace(/^anthropic\//, '');
  return id === 'claude-opus-5-6' || id === 'claude-sonnet-5-6' ? id : '';
}

function normalizedGpt6BaseId(modelId: unknown) {
  if (/:(?:batch|free)$/.test(normalizedModelId(modelId))) return '';
  return recommendedOptionId(modelId).replace(/^openai-gpt-6([23])-/, 'openai-gpt-6-$1-');
}

export function gpt6ResponsesBaseModelId(modelId: unknown) {
  const id = normalizedGpt6BaseId(modelId);
  return /^(?:openai[/-])?gpt-6-(?:2-(?:sol|astra)|3-astra)$/.test(id) ? id : '';
}

function gpt6RecommendedBaseModelId(modelId: unknown) {
  const id = normalizedGpt6BaseId(modelId);
  return /^(?:openai[/-])?gpt-6-(?:2-sol|3-astra)$/.test(id) ? id : '';
}

function glm54BaseModelId(modelId: unknown) {
  if (/:(?:batch|free)$/.test(normalizedModelId(modelId))) return '';
  const id = recommendedOptionId(modelId)
    .replace(/^(?:z-ai|zai-org)\//, '')
    .replace(/^(?:z-ai|zai-org|zai)-/, '');
  return id === 'glm-5-4' ? id : '';
}

function isCurrentAnalysisModel(modelId: unknown) {
  const id = recommendedOptionId(modelId)
    .replace(/^(?:anthropic|openai|google|qwen)\//, '')
    .replace(/^openai-/, '');
  return !!gpt6RecommendedBaseModelId(modelId)
    || !!glm54BaseModelId(modelId)
    || !!claude56BaseModelId(modelId)
    || id === 'claude-fable-5-2'
    || id === 'gemini-4-neon'
    || /^qwen-?4-max$/.test(id);
}

// DeepSeek publishes rolling aliases (~deepseek/...-latest on aggregators,
// deepseek-flash on its own API) and version/date IDs with dots or hyphens.
// Parse only stable general-purpose Flash/Pro routes; private recommendations
// continue through their provider-specific allowlists below.
function parseDeepSeekModelId(modelId: unknown) {
  const id = normalizedModelId(modelId).replace(/:(?:batch|free)$/, '');
  const slug = id.replace(/^(?:~?deepseek|deepseek-ai)\//, '');
  const rolling = slug.match(/^deepseek-(flash|pro)(?:-latest)?$/);
  const versioned = slug.match(/^deepseek-v(\d+(?:-\d+)*)-(flash|pro)(?:-(latest|\d{4}|\d{8}|\d{4}-\d{2}-\d{2}))?$/);
  if (!rolling && (!versioned || Number(versioned[1]!.split('-')[0]) < 4)) return null;
  return {
    family: `deepseek-${rolling?.[1] || versioned![2]}`,
    rolling: !!rolling,
    version: versioned ? versioned[1]!.split('-').map(Number) : [],
    versionRolling: versioned?.[3] === 'latest',
    revision: versioned?.[3] && versioned[3] !== 'latest' ? [Number(versioned[3].replace(/-/g, ''))] : [],
  };
}

function compareVersionParts(a: number[], b: number[]) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] || 0) - (b[i] || 0);
    if (diff) return diff;
  }
  return 0;
}

function isCustomRecommendedModel(modelId: unknown) {
  return /(^|[/-])claude-(sonnet-4-6|opus-4-7)($|[-:])/.test(normalizedModelId(modelId))
    || /(^|[/-])(?:muse-wonder|muse-spark-1-3)($|[-:])/.test(normalizedModelId(modelId))
    || /(^|[/-])glm-5-3-flash($|[-:])/.test(normalizedModelId(modelId))
    || /(^|[/-])kimi-k3($|[-:])/.test(normalizedModelId(modelId))
    || /(^|[/-])grok-4($|[-:])/.test(normalizedModelId(modelId));
}

function modelStartsWithRecommended(modelId: unknown, prefix: unknown) {
  const id = normalizedModelId(modelId);
  const p = normalizedModelId(prefix);
  const slug = id.split('/').pop() || '';
  return id.startsWith(p) || slug.startsWith(p);
}

export function modelMatchesPreferredId(modelId: unknown, preferredId: unknown) {
  if (!modelId || !preferredId) return false;
  const id = String(modelId);
  if (id === preferredId) return true;
  if (id.startsWith(`${preferredId}:`) || id.startsWith(`${preferredId}-`) || id.startsWith(`${preferredId}@`)) return true;
  const normalizedId = normalizedModelId(id);
  const normalizedPreferred = normalizedModelId(preferredId);
  if (normalizedId === normalizedPreferred) return true;
  return normalizedId.startsWith(`${normalizedPreferred}:`)
    || normalizedId.startsWith(`${normalizedPreferred}-`)
    || normalizedId.startsWith(`${normalizedPreferred}@`);
}

export function findPreferredModel<Model extends StoredProviderModel>(models: Model[], preferredIds: readonly unknown[]) {
  for (const id of preferredIds) {
    if (!id) continue;
    const gpt6Id = gpt6ResponsesBaseModelId(id);
    const normalizedPreferred = normalizedModelId(id);
    const found = gpt6Id
      ? models.find(model => model?.id === id) || models.find(model => gpt6ResponsesBaseModelId(model?.id) === gpt6Id)
      : models.find(model => model?.id === id)
        || models.find(model => normalizedModelId(model?.id) === normalizedPreferred)
        || models.find(model => modelMatchesPreferredId(model?.id, id));
    if (found) return found;
  }
  return null;
}

export function isRecommendedModel(provider: string, modelId: string) {
  if (isPpqPrivateModel(modelId)) return provider === 'ppq' && PPQ_PRIVATE_RECOMMENDED.includes(modelId);
  if (modelId.startsWith('tinfoil-')) return provider === 'routstr' && ROUTSTR_PRIVATE_RECOMMENDED.includes(modelId);
  if (modelId.startsWith('e2ee-')) return provider === 'venice' && /qwen3-5-122b|gpt-oss-120b|qwen3-30b|glm-5-3-flash/.test(modelId);
  // Small and specialized GPT variants must not inherit a flagship prefix.
  const normalizedId = normalizedModelId(modelId);
  if (/(^|[/-])gpt-[56]/.test(normalizedId)
    && /(^|[-/:])(nano|mini|codex|audio|image)([-/:]|$)/.test(normalizedId)) return false;
  // Contributor routes and coding-focused Spark Open remain available outside
  // the general-analysis recommendations. Private routes keep their allowlists.
  if (/(^|[/-])muse-/.test(normalizedId) && /(?:^|[-:])(contributor|open)(?:$|[-:])/.test(normalizedId)) return false;
  const deepSeek = parseDeepSeekModelId(modelId);
  // Unversioned Pro aliases can still serve V4 Pro 0813. Pro recommendations
  // require an explicit V4.1 or newer model ID.
  const recommendDeepSeek = deepSeek && (deepSeek.family === 'deepseek-flash' || compareVersionParts(deepSeek.version, [4, 1]) >= 0);
  if ((recommendDeepSeek || isCurrentAnalysisModel(modelId))
    && ['openrouter', 'venice', 'routstr', 'ppq', 'custom'].includes(provider)) return true;
  if (provider === 'openrouter') return OPENROUTER_RECOMMENDED.some(function(prefix) { return modelStartsWithRecommended(modelId, prefix); });
  if (provider === 'venice') {
    // Legacy Claude 4.x fallbacks stay narrow; current Claude 5.6 / Fable 5.2
    // routes are matched via isCurrentAnalysisModel above.
    return /^(muse-wonder|muse-spark-1-3)($|[-:])/.test(normalizedId)
      || /^(claude-(sonnet-4-6|opus-4-7)|zai-org-glm-5-3-flash|z-ai-glm-5-3-flash|glm-5-3-flash|kimi-k3|grok-4[1-9]?)(-|$)/.test(normalizedModelId(modelId));
  }
  if (provider === 'routstr') {
    return ROUTSTR_RECOMMENDED.some(function(r) { return modelId === r || modelStartsWithRecommended(modelId, r); });
  }
  if (provider === 'ppq') {
    return PPQ_RECOMMENDED.some(function(r) { return modelId === r || modelStartsWithRecommended(modelId, r); });
  }
  if (provider === 'custom') return isCustomRecommendedModel(modelId);
  if (provider === 'ollama') return /(^|\/)(?:qwen4(?::|$)|qwen3(?:\.[568]|-vl)(?:$|:|-)|gemma4(?:$|:|-)|gpt-oss(?:$|:|-)|llama3\.3(?:$|:|-)|deepseek-r1(?:$|:|-))/.test(normalizedModelId(modelId));
  return false;
}

function recommendedOptionId(modelId: unknown) {
  return normalizedModelId(modelId)
    .replace(/:\d{4}-\d{2}-\d{2}$/, '')
    .replace(/:(?:batch|free)$/, '')
    .replace(/-\d{8}$/, '')
    .replace(/@\d{8}$/, '');
}

function recommendedOptionSlug(modelId: unknown) {
  return (recommendedOptionId(modelId).split('/').pop() || '').replace(/^e2ee-/, '');
}

function recommendedFamilyKey(modelId: unknown) {
  const slug = recommendedOptionSlug(modelId);
  const deepseek = parseDeepSeekModelId(modelId);
  if (deepseek) return deepseek.family;
  if (slug.startsWith('claude-sonnet-')) return 'claude-sonnet';
  if (slug.startsWith('claude-opus-')) return 'claude-opus';
  if (slug.startsWith('claude-fable-')) return 'claude-fable';
  // Astra succeeds the earlier flagships. Sol and Terra are separate tiers.
  const gpt6Tier = slug.match(/^(?:openai-)?gpt-(?:6(?:-\d+)?|6\d)-(astra|sol|terra)(?:-|$)/);
  if (gpt6Tier) return gpt6Tier[1] === 'astra' ? 'gpt-5-flagship' : `gpt-6-${gpt6Tier[1]}`;
  const gpt56Tier = slug.match(/^(?:openai-)?gpt-5(?:-?6)?-(sol|terra|luna)(?:-|$)/);
  if (gpt56Tier) return gpt56Tier[1] === 'sol' ? 'gpt-5-flagship' : `gpt-5.6-${gpt56Tier[1]}`;
  if (/^(openai-)?gpt-5/.test(slug)) return 'gpt-5-flagship';
  if (/^muse-spark-\d/.test(slug)) return 'muse-spark';
  if (/^gemini-\d.*argon/.test(slug)) return 'gemini-argon';
  if (/^gemini-\d.*carbon/.test(slug)) return 'gemini-carbon';
  if (/^gemini-\d.*neon/.test(slug)) return 'gemini-neon';
  if (/^gemini-\d.*hydrogen/.test(slug)) return 'gemini-flash';
  if (/^gemini-\d.*pro/.test(slug)) return 'gemini-pro';
  if (/^gemini-\d.*flash/.test(slug)) return 'gemini-flash';
  if (/^grok/.test(slug)) return 'grok';
  if (/^qwen-?4-max$/.test(slug)) return 'qwen-max';
  // Keep the useful open-weight sizes independently comparable while still
  // collapsing superseded generations of the same size (for example,
  // Qwen3.6 27B behind Qwen3.8 27B). A 35B-A3B route is a different compute
  // tier from dense 27B and must not disappear into the same family slot.
  const qwenEvaluationSize = slug.match(/^qwen-?3(?:-\d+)?-(27b|35b(?:-a3b)?)(?:-|$)/);
  if (qwenEvaluationSize) {
    return `qwen-open-${qwenEvaluationSize[1]!.startsWith('35b') ? '35b' : qwenEvaluationSize[1]}`;
  }
  if (/^qwen\d.*vl/.test(slug)) return 'qwen-vl';
  if (/^gpt-oss/.test(slug)) return 'gpt-oss';
  if (/^(?:(?:z-ai|zai-org|zai)-)?glm-5/.test(slug)) return 'glm-5';
  if (/^kimi-k\d/.test(slug)) return 'kimi';
  return slug;
}

function recommendedModelVersionParts(modelId: unknown) {
  const slug = recommendedOptionSlug(modelId);
  const compactVeniceGpt = slug.match(/^openai-gpt-(5|6)([1-9])(?:-|$)/);
  if (compactVeniceGpt) return [Number(compactVeniceGpt[1]), Number(compactVeniceGpt[2])];
  if (/^grok-41-fast($|-)/.test(slug)) return [4, 1];
  if (/^grok-4-20($|-)/.test(slug)) return [4, 2, 0];
  return (slug.match(/\d+/g) || []).map(Number);
}

function recommendedVariantPenalty(model: StoredProviderModel | string | null | undefined) {
  const identity = typeof model === 'object'
    ? `${model?.id || ''}-${model?.name || ''}`
    : String(model || '');
  return /(^|[-/:\s])(batch|beta|experimental|fast(?:-?api)?|lite|mini|preview)(-|[/:\s]|$)/.test(normalizedModelId(identity)) ? -1 : 0;
}

function compareRecommendedModelVersion(a: StoredProviderModel, b: StoredProviderModel) {
  const deepseekA = parseDeepSeekModelId(a.id), deepseekB = parseDeepSeekModelId(b.id);
  if (deepseekA && deepseekB) {
    return Number(deepseekA.rolling) - Number(deepseekB.rolling)
      || compareVersionParts(deepseekA.version, deepseekB.version)
      || Number(deepseekA.versionRolling) - Number(deepseekB.versionRolling)
      || compareVersionParts(deepseekA.revision, deepseekB.revision)
      || recommendedVariantPenalty(a) - recommendedVariantPenalty(b);
  }
  const aParts = recommendedModelVersionParts(a.id);
  const bParts = recommendedModelVersionParts(b.id);
  const len = Math.max(aParts.length, bParts.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (aParts[i] || 0) - (bParts[i] || 0);
    if (diff !== 0) return diff;
  }
  return Number(!!gpt6ResponsesBaseModelId(a.id) || !!glm54BaseModelId(a.id) || !!claude56BaseModelId(a.id))
    - Number(!!gpt6ResponsesBaseModelId(b.id) || !!glm54BaseModelId(b.id) || !!claude56BaseModelId(b.id))
    || recommendedVariantPenalty(a) - recommendedVariantPenalty(b);
}

/**
 * Return the newest visible model in each capability family.
 */
export function selectLatestModelFamilies<Model extends StoredProviderModel>(models: Model[]) {
  const bestByFamily = new Map<string, Model>();
  for (const model of models) {
    // Kimi K3 FastAPI is a higher-cost route for the same curated family. It
    // should never take the visible family slot, even when a catalog
    // temporarily omits the base route.
    if (/kimi-k3-fast-?api(?:-|$)/.test(normalizedModelId(`${model.id}-${model.name || ''}`))) continue;
    const family = recommendedFamilyKey(model.id);
    const existing = bestByFamily.get(family);
    if (!existing || compareRecommendedModelVersion(model, existing) > 0) bestByFamily.set(family, model);
  }
  return Array.from(bestByFamily.values());
}

export function selectLatestRecommendedModels<Model extends StoredProviderModel>(provider: string, models: Model[]) {
  return selectLatestModelFamilies(models.filter(model => isRecommendedModel(provider, model.id)));
}

export function getActiveModelId(provider = getAIProvider()) {
  if (provider === 'venice') return getVeniceModel();
  if (provider === 'openrouter') return getOpenRouterModel();
  if (provider === 'routstr') return getRoutstrModel();
  if (provider === 'ppq') return getPpqModel();
  if (provider === 'custom') return getCustomApiModel();
  return getOllamaMainModel();
}

export function getActiveModelDisplay(provider = getAIProvider()) {
  if (provider === 'venice') return getVeniceModelDisplay();
  if (provider === 'openrouter') return getOpenRouterModelDisplay();
  if (provider === 'routstr') return getRoutstrModelDisplay();
  if (provider === 'ppq') return getPpqModelDisplay();
  if (provider === 'custom') return getCustomApiModelDisplay();
  return formatLocalAiModelDisplayName(getOllamaMainModel());
}

// Exclude specialized variants not suited for medical analysis.
const OPENROUTER_EXCLUDE = ['codex', 'audio', 'image', 'oss', 'safeguard', 'coder'];

const MODEL_CATALOG_TIMEOUT_MS = 15000;

export async function fetchOpenRouterModels(key?: string, { isCurrent = () => true }: { isCurrent?: () => boolean } = {}) {
  try {
    let extensionPolicy = getAppExtensionAIModelPolicy({ provider: 'openrouter' });
    if (extensionPolicy?.enforced && !Array.isArray(extensionPolicy.allowlist)) return [];
    if (extensionPolicy?.enforced && (extensionPolicy.allowlist as string[]).length === 0) {
      await refreshAppExtensionAI({ reason: 'model-policy', provider: 'openrouter' });
      extensionPolicy = getAppExtensionAIModelPolicy({ provider: 'openrouter' });
    }
    const allowlist = extensionPolicy?.enforced ? extensionPolicy.allowlist : null;
    if (extensionPolicy?.enforced && (!Array.isArray(allowlist) || allowlist.length === 0)) return [];
    const endpoint = extensionPolicy?.zdrOnly
      ? 'https://openrouter.ai/api/v1/models?zdr=true'
      : 'https://openrouter.ai/api/v1/models';
    const res = await fetch(endpoint, {
      headers: { 'Authorization': 'Bearer ' + (key || getOpenRouterKey()) },
      signal: AbortSignal.timeout(MODEL_CATALOG_TIMEOUT_MS),
    });
    if (!res.ok) return [];
    const json = await res.json() as CatalogResponse;
    if (!isCurrent()) return [];
    const all = (json.data || []).filter(function(m) {
      if (!m.id || !modelMetadataIsAvailable(m)) return false;
      if (OPENROUTER_EXCLUDE.some(function(ex) { return m.id.includes(ex); })) return false;
      if (allowlist) return allowlist.includes(m.id);
      return OPENROUTER_CURATED.some(function(prefix) { return m.id.startsWith(prefix); });
    }).sort(function(a, b) { return (a.name || a.id).localeCompare(b.name || b.id); });
    const models = deduplicateModels(all, function(id) {
      return id.replace(/:\d{4}-\d{2}-\d{2}$/, '').replace(/-\d{8}$/, '');
    });
    models.sort(allowlist
      ? function(a, b) { return allowlist.indexOf(a.id) - allowlist.indexOf(b.id); }
      : function(a, b) {
          const aRec = isRecommendedModel('openrouter', a.id);
          const bRec = isRecommendedModel('openrouter', b.id);
          if (aRec !== bRec) return aRec ? -1 : 1;
          return (a.name || a.id).localeCompare(b.name || b.id);
        });
    const pricingCache: Record<string, { input: number; output: number }> = {};
    for (const m of models) {
      if (m.pricing && m.pricing.prompt && m.pricing.completion) {
        pricingCache[m.id] = {
          input: parseFloat(m.pricing.prompt) * 1_000_000,
          output: parseFloat(m.pricing.completion) * 1_000_000
        };
      }
    }
    localStorage.setItem('labcharts-openrouter-pricing', JSON.stringify(pricingCache));
    const visionIds = (json.data || []).filter(function(m) {
      return !!m.id && modelMetadataIsAvailable(m) && modelMetadataSupportsVision(m);
    }).map(function(m) { return m.id; });
    localStorage.setItem('labcharts-openrouter-vision-models', JSON.stringify(visionIds));
    localStorage.setItem('labcharts-openrouter-models', JSON.stringify(models));
    const selectedModel = localStorage.getItem('labcharts-openrouter-model') || '';
    if (models.length && (!selectedModel || (allowlist && !models.some(model => model.id === selectedModel)))) {
      const preferred = findPreferredModel(models, [extensionPolicy?.defaultModel, ...OPENROUTER_DEFAULT_CANDIDATES].filter(Boolean)) || models[0];
      if (preferred) setOpenRouterModel(preferred.id);
    }
    notifyAIModelCatalogChanged();
    return models;
  } catch (e) { return []; }
}

export async function fetchOpenRouterModelPricing(modelId: string) {
  if (!modelId) return null;
  const existing = getOpenRouterPricing(modelId);
  if (existing) return existing;
  try {
    const res = await fetch('https://openrouter.ai/api/v1/models', {
      headers: { 'Authorization': 'Bearer ' + getOpenRouterKey() },
      signal: AbortSignal.timeout(MODEL_CATALOG_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const json = await res.json() as CatalogResponse;
    const norm = (s: string) => s.replace(/\./g, '-').replace(/-\d{8}$/, '');
    const model = (json.data || []).find(m => m.id === modelId)
      || (json.data || []).find(m => norm(m.id) === norm(modelId));
    if (!model?.pricing) return null;
    const pricing = {
      input: parseFloat(model.pricing.prompt || '0') * 1_000_000,
      output: parseFloat(model.pricing.completion || '0') * 1_000_000
    };
    const cached = JSON.parse(localStorage.getItem('labcharts-openrouter-pricing') || '{}');
    cached[model.id] = pricing;
    cached[modelId] = pricing;
    localStorage.setItem('labcharts-openrouter-pricing', JSON.stringify(cached));
    return pricing;
  } catch (e) {}
  return null;
}

export async function validateOpenRouterKey(key: string) {
  try {
    const res = await fetch('https://openrouter.ai/api/v1/models', {
      headers: { 'Authorization': 'Bearer ' + key },
      signal: AbortSignal.timeout(MODEL_CATALOG_TIMEOUT_MS),
    });
    if (res.ok) return { valid: true };
    if (res.status === 401) return { valid: false, error: 'Invalid API key' };
    if (res.status === 429) return { valid: true };
    const errBody = await res.json().catch(() => null);
    const errMsg = errBody?.error?.message || `status ${res.status}`;
    return { valid: false, error: `API error: ${errMsg}` };
  } catch (e) {
    return { valid: false, error: 'Cannot reach OpenRouter API: ' + getErrorMessage(e) };
  }
}

export function renderModelPricingHint(provider: string, modelId: string) {
  if (provider === 'ollama') {
    const selected = modelId || getOllamaMainModel();
    return isCloudModel(selected)
      ? '<span style="font-size:11px;color:var(--warning)">Cloud model · provider terms may apply</span>'
      : '<span style="font-size:11px;color:var(--green)">No app fee · configured server</span>';
  }
  if (provider === 'custom') return '';
  const p = getModelPricing(provider, modelId);
  if (p.input === 0 && p.output === 0) return '<span style="font-size:11px;color:var(--green)">Free</span>';
  const pre = p.approx ? '~' : '';
  return `<span style="font-size:11px;color:var(--text-muted)">${pre}$${p.input.toFixed(2)}/M in \u00b7 ${pre}$${p.output.toFixed(2)}/M out</span>`;
}

export async function fetchVeniceModels(key?: string, { isCurrent = () => true }: { isCurrent?: () => boolean } = {}) {
  try {
    const res = await fetch('https://api.venice.ai/api/v1/models', {
      headers: { 'Authorization': 'Bearer ' + (key || getVeniceKey()) },
      signal: AbortSignal.timeout(MODEL_CATALOG_TIMEOUT_MS),
    });
    if (!res.ok) return [];
    const json = await res.json() as CatalogResponse;
    const allText = (json.data || []).filter(function(m) {
      return m.id && m.type === 'text' && modelMetadataIsAvailable(m);
    }).sort(function(a, b) { return b.id.localeCompare(a.id); });
    // The caller may own a credential that was replaced while the request ran.
    // Reject it before any catalog, capability, pricing or selection write.
    if (!isCurrent()) return [];
    const e2eeList = allText.filter(modelSupportsVeniceE2EE);
    localStorage.setItem('labcharts-venice-e2ee-models', JSON.stringify(e2eeList));
    const e2eeIds = new Set(e2eeList.map(function(m) { return m.id; }));
    const all = allText.filter(function(m) { return !e2eeIds.has(m.id) && !m.id.startsWith('e2ee-'); });
    const models = deduplicateModels(all, function(id) {
      if (id.startsWith('claude-')) return id;
      // Parameter count is a real model variant, not a dated alias. Preserve
      // 27B/35B/etc. routes in the main selector and collapse only snapshots.
      return id.replace(/-\d{8}$/, '');
    });
    models.sort(function(a, b) { return (a.name || a.id).localeCompare(b.name || b.id); });
    const pricingCache: Record<string, { input: number; output: number }> = {};
    for (const m of allText) {
      const p = m.model_spec && m.model_spec.pricing;
      if (p && p.input && p.output) {
        pricingCache[m.id] = { input: parseFloat((p.input.usd || 0) as string), output: parseFloat((p.output.usd || 0) as string) };
      }
    }
    localStorage.setItem('labcharts-venice-pricing', JSON.stringify(pricingCache));
    const visionIds = allText.filter(m => m.model_spec?.capabilities?.supportsVision).map(m => m.id);
    localStorage.setItem('labcharts-venice-vision-models', JSON.stringify(visionIds));
    localStorage.setItem('labcharts-venice-models', JSON.stringify(models));
    localStorage.setItem('labcharts-venice-models-fetched-at', String(Date.now()));
    syncVeniceModelSelection(models, e2eeList);
    notifyAIModelCatalogChanged();
    return models;
  } catch (e) { return []; }
}

export async function validateVeniceKey(key: string) {
  try {
    const res = await fetch('https://api.venice.ai/api/v1/models', {
      headers: { 'Authorization': 'Bearer ' + key },
      signal: AbortSignal.timeout(MODEL_CATALOG_TIMEOUT_MS),
    });
    if (res.ok) return { valid: true };
    if (res.status === 401) return { valid: false, error: 'Invalid API key' };
    if (res.status === 429) return { valid: true };
    const errBody = await res.json().catch(() => null);
    const errMsg = errBody?.error?.message || `status ${res.status}`;
    return { valid: false, error: `API error: ${errMsg}` };
  } catch (e) {
    return { valid: false, error: 'Cannot reach Venice API: ' + getErrorMessage(e) };
  }
}

export function supportsWebSearch(provider = getAIProvider(), modelId: string = getActiveModelId(provider) as string) {
  if (provider === 'venice') {
    if (isVeniceE2EEActive()) return false;
    try {
      const models: unknown = modelId && JSON.parse(localStorage.getItem('labcharts-venice-models') || '[]');
      if (Array.isArray(models) && (models as StoredProviderModel[]).some(m => typeof m?.id === 'string' && visionIdMatches(modelId, m.id, /-\d{8}$/) && m.model_spec?.capabilities?.supportsWebSearch === false)) return false;
    } catch {}
    return true;
  }
  if (provider === 'ppq') return !isPpqPrivateModeActive();
  if (provider === 'custom') return false;
  if (provider === 'openrouter') return getAppExtensionAIModelPolicy({ provider })?.allowWebSearch !== false;
  return false;
}

/** True when the active provider supports model-decided ("auto") web search safe to enable by default. */
export function supportsAutoWebSearch(provider = getAIProvider(), modelId: string = getActiveModelId(provider) as string) {
  return (provider === 'openrouter' || provider === 'venice') && supportsWebSearch(provider, modelId);
}

function visionIdMatches(modelId: string, vid: string, suffixPattern: RegExp) {
  if (modelId === vid) return true;
  const modelBase = modelId.replace(suffixPattern, '');
  const vidBase = vid.replace(suffixPattern, '');
  return !!vidBase && modelBase === vidBase;
}

export function supportsVision(provider = getAIProvider(), modelId: string = getActiveModelId(provider) as string) {
  if (provider === 'openrouter') {
    try {
      const visionIds: unknown = JSON.parse(localStorage.getItem('labcharts-openrouter-vision-models') || '[]');
      return (visionIds as { some: typeof Array.prototype.some }).some(function(vid: string) { return visionIdMatches(modelId, vid, /(?::\d{4}-\d{2}-\d{2}|-\d{8})$/); });
    } catch { return false; }
  }
  if (provider === 'venice') {
    if (isE2EEModel(modelId)) return false;
    try {
      const visionIds: unknown = JSON.parse(localStorage.getItem('labcharts-venice-vision-models') || '[]');
      return (visionIds as { some: typeof Array.prototype.some }).some(function(vid: string) { return visionIdMatches(modelId, vid, /-\d{8}$/); });
    } catch { return false; }
  }
  if (provider === 'routstr') {
    try {
      const visionIds: unknown = JSON.parse(localStorage.getItem('labcharts-routstr-vision-models') || '[]');
      return (visionIds as { some: typeof Array.prototype.some }).some(function(vid: string) { return visionIdMatches(modelId, vid, /-\d{8}$/); });
    } catch { return false; }
  }
  if (provider === 'ppq') {
    try {
      const visionIds: unknown = JSON.parse(localStorage.getItem(isPpqPrivateModel(modelId) ? 'labcharts-ppq-private-vision-models' : 'labcharts-ppq-vision-models') || '[]');
      return (visionIds as { some: typeof Array.prototype.some }).some(function(vid: string) { return visionIdMatches(modelId, vid, /-\d{8}$/); });
    } catch { return false; }
  }
  if (provider === 'custom') return true;
  if (provider === 'ollama') {
    const { modelDetails } = readPersistedLocalAiCatalog(getOllamaConfig().url);
    const match = modelDetails.find(item => item.name === modelId);
    if (match && typeof match.vision === 'boolean') return match.vision;
    return true;
  }
  return true;
}

export function needsMaxCompletionTokens(modelId: unknown) {
  if (!modelId) return false;
  const id = String(modelId).toLowerCase();
  const bare = id.includes('/') ? id.split('/').pop() || '' : id;
  return /^(gpt-[56]|o[1-9])([-.]|$)/.test(bare);
}
