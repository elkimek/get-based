// nutrition-ai-settings.js — an optional model route dedicated to meal photos.

import {
  getActiveModelDisplay,
  getActiveModelId,
  getAIProvider,
  getOllamaConfig,
  hasAIProvider,
  isRecommendedModel,
  markAISettingsLocal,
  selectLatestModelFamilies,
  supportsVision,
} from './api.js';
import { getCachedKey } from './crypto-key-cache.js';
import {
  getAssistantExecutionRoute, getCodexExecutionRoute, listCodexExecutionRoutes,
} from './ai-execution-routing.js';
import { discoverLocalAI } from './local-ai-discovery.js';
import { cacheLocalAiModelDetails, getCachedLocalAiModelDetails } from './provider-local-ai-runtime.js';
import { getModelPricing } from './schema.js';
import type { NutritionAISettingsSnapshot, NutritionAIOption } from './nutrition-ai-settings-contract.js';

import {
  getPpqPrivateMode,
  getVeniceE2EE,
  isE2EEModel,
  isPpqPrivateModel,
  isRoutstrPrivateModeActive,
  isRoutstrTinfoilModel,
  type StoredProviderModel,
} from './api-provider-storage.js';
import { NUTRITION_AI_ROUTE_KEY, readNutritionAIRouteRaw, writeNutritionAIRouteRaw } from './nutrition-ai-route-store.js';

type NutritionDiscovery = Awaited<ReturnType<typeof discoverLocalAI>>;
interface NutritionRouteInput { provider?: unknown; model?: unknown; agent?: unknown; target?: unknown }
export interface NutritionAIRoute { provider: string; model: string; agent?: string; target?: string }
interface RawCatalogRow { id?: unknown; name?: unknown }
interface MealSelectionFlags {
  usesChatModel: boolean;
  usesAssistant: boolean;
  usesAutomatic: boolean;
  fallback: boolean;
  routeValue?: string;
}
interface DirectMealRoute {
  adapter: 'direct';
  provider: string;
  model: string;
  modelDisplay: string;
  providerDisplay: string;
  local: boolean;
  available: boolean;
}
export type MealAISelection = (ReturnType<typeof getCodexExecutionRoute> | DirectMealRoute) & MealSelectionFlags;
type ComparisonModel = Pick<ReturnType<typeof listNutritionVisionModels>[number], 'provider' | 'current' | 'providerCurrent' | 'value'>;

export { NUTRITION_AI_ROUTE_KEY };

const PROVIDERS = Object.freeze(['openrouter', 'venice', 'ppq', 'routstr', 'custom', 'ollama']);
const ROUTE_PROVIDERS = Object.freeze([...PROVIDERS, 'codex']);
const PROVIDER_LABELS: Readonly<Record<string, string>> = Object.freeze({
  openrouter: 'OpenRouter',
  venice: 'Venice',
  ppq: 'PPQ',
  routstr: 'Routstr',
  custom: 'Custom API',
  ollama: 'Local AI',
  codex: 'CLI agent',
});
const MODEL_CACHE_KEYS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  openrouter: ['labcharts-openrouter-models'],
  venice: ['labcharts-venice-models'],
  ppq: ['labcharts-ppq-models', 'labcharts-ppq-private-models'],
  routstr: ['labcharts-routstr-models', 'labcharts-routstr-private-models'],
  custom: ['labcharts-custom-models'],
  ollama: [],
});
const VISION_CACHE_KEYS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  openrouter: ['labcharts-openrouter-vision-models'],
  venice: ['labcharts-venice-vision-models'],
  ppq: ['labcharts-ppq-vision-models', 'labcharts-ppq-private-vision-models'],
  routstr: ['labcharts-routstr-vision-models'],
  custom: ['labcharts-custom-vision-models'],
  ollama: [],
});
let nutritionLocalCatalogPromise: Promise<NutritionDiscovery | null> | null = null;
let nutritionLocalCatalogLoading = false;
let lastProbedLocalAiCatalogKey = '';

function notifyNutritionLocalCatalogChanged() {
  if (typeof globalThis.dispatchEvent !== 'function' || typeof CustomEvent === 'undefined') return;
  globalThis.dispatchEvent(new CustomEvent('labcharts-ai-settings-local-changed'));
}

export function isNutritionLocalAICatalogLoading() {
  return nutritionLocalCatalogLoading;
}

function hasSavedLocalAIConnection() {
  try {
    const config = JSON.parse(getCachedKey('labcharts-ollama') || 'null');
    return !!(config?.url && config?.model);
  } catch {
    return false;
  }
}

/** Restore Local AI capability metadata after an application refresh. */
export function hydrateNutritionLocalAICatalog({ includeConfigured = false } = {}) {
  if (getAIProvider() !== 'ollama' && !(includeConfigured && hasSavedLocalAIConnection())) {
    return Promise.resolve(null);
  }
  const config = getOllamaConfig();
  const cached = getCachedLocalAiModelDetails();
  const catalogKey = `${config.url}\n${config.apiKey || ''}\n${cached.modelDetails.map(m => String(m?.name || '')).sort().join('\0')}`;
  const needsOllamaCapabilityProbe = cached.isOllamaServer && cached.modelDetails.some(m => m?.vision === null) && lastProbedLocalAiCatalogKey !== catalogKey;
  if (cached.modelDetails.length && !needsOllamaCapabilityProbe) return Promise.resolve(cached);
  if (nutritionLocalCatalogPromise) return nutritionLocalCatalogPromise;
  nutritionLocalCatalogLoading = true;
  nutritionLocalCatalogPromise = discoverLocalAI(config.url, config.apiKey, { force: includeConfigured || needsOllamaCapabilityProbe, probeCapabilities: true })
    .then(result => {
      nutritionLocalCatalogLoading = false;
      const current = getOllamaConfig();
      if (current.url === config.url && current.apiKey === config.apiKey) {
        const nextDetails = result?.modelDetails || [];
        cacheLocalAiModelDetails(nextDetails, result?.provider === 'ollama');
        if (result?.available) {
          lastProbedLocalAiCatalogKey = `${config.url}\n${config.apiKey || ''}\n${nextDetails.map(m => String(m?.name || '')).sort().join('\0')}`;
        }
      } else notifyNutritionLocalCatalogChanged();
      return result;
    })
    .catch(() => {
      nutritionLocalCatalogLoading = false;
      notifyNutritionLocalCatalogChanged();
      return null;
    })
    .finally(() => { nutritionLocalCatalogPromise = null; });
  return nutritionLocalCatalogPromise;
}

function nutritionModelSlug(modelId: unknown) {
  return (String(modelId || '').toLocaleLowerCase().replace(/[_.]/g, '-').split('/').pop() || '')
    .replace(/:\d{4}-\d{2}-\d{2}$/, '')
    .replace(/-\d{8}$/, '');
}

/**
 * Open-weight Qwen tiers requested for direct meal-photo evaluation. These are
 * candidates, not product recommendations: a route still has to exist in the
 * connected provider catalog and carry explicit image-input metadata.
 */
function isNutritionBenchmarkCandidate(modelId: unknown) {
  return /^qwen-?3(?:-\d+)?-(?:27b|35b(?:-a3b)?)(?:-|$)/.test(nutritionModelSlug(modelId));
}

/**
 * Food-specific evidence is intentionally tied to exact studied versions.
 * Newer family members remain useful candidates, but do not inherit a claim
 * that their predecessor's food-photo result proved their accuracy.
 */
export function getNutritionModelGuidance(modelId: unknown) {
  const slug = nutritionModelSlug(modelId);
  if (/^claude-sonnet-4-6(?:-|$)/.test(slug)) {
    return { rank: 1, level: 'published', label: 'Best studied balance' };
  }
  if (/^gemini-3-(?:7|8)-flash(?:-|$)/.test(slug)) {
    return { rank: 2, level: 'candidate', label: 'Value candidate' };
  }
  if (/^gemini-3-(?:0|1)-flash(?:-|$)/.test(slug)) {
    return { rank: 3, level: 'preprint', label: 'Nutrition5k top performer' };
  }
  if (/^claude-opus-4-6(?:-|$)/.test(slug)) {
    return { rank: 4, level: 'published', label: 'Studied accuracy tier' };
  }
  if (/^(?:openai-)?gpt-5(?:-|$)/.test(slug)) {
    return { rank: 5, level: 'family', label: 'Family evidence' };
  }
  return { rank: 20, level: 'candidate', label: 'Vision candidate' };
}

function readStoredArray<Row = unknown>(key: string): Row[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(parsed) ? parsed as Row[] : [];
  } catch {
    return [];
  }
}

function cleanRoute(value: unknown): NutritionAIRoute | null {
  const provider = String((value as NutritionRouteInput | null | undefined)?.provider || '');
  const model = String((value as NutritionRouteInput | null | undefined)?.model || '').trim();
  if (!ROUTE_PROVIDERS.includes(provider) || !model || model.length > 300) return null;
  const input = value as NutritionRouteInput;
  if (input.agent !== undefined || input.target !== undefined) {
    if (provider !== 'codex' || typeof input.agent !== 'string' || !/^[a-z0-9-]{1,80}$/.test(input.agent) || typeof input.target !== 'string' || !/^[a-z0-9-]{1,80}$/.test(input.target)) return null;
    return { provider, model, agent: input.agent, target: input.target };
  }
  return { provider, model };
}

function cachedVisionModelIds(provider: string) {
  return new Set((VISION_CACHE_KEYS[provider] || []).flatMap(readStoredArray).map(String));
}

function modelIdMatchesCapability(modelId: string, capabilityId: unknown) {
  if (modelId === capabilityId) return true;
  const undated = String(capabilityId || '')
    .replace(/:\d{4}-\d{2}-\d{2}$/, '')
    .replace(/-\d{8}$/, '');
  return !!undated && (modelId.startsWith(`${undated}:`) || modelId.startsWith(`${undated}-`));
}

/** Meal routing requires positive capability evidence from this provider. */
export function isConfirmedMealVisionModel(provider: string, modelId: unknown) {
  const id = String(modelId || '').trim();
  if (!id) return false;
  if (provider === 'codex') return getCodexExecutionRoute(id, 'image').available;
  if (provider === 'ollama') {
    return getCachedLocalAiModelDetails().modelDetails
      .some(row => row?.name === id && row?.vision === true);
  }
  if (provider === 'custom') {
    return [...cachedVisionModelIds(provider)].some(capabilityId => modelIdMatchesCapability(id, capabilityId));
  }
  return supportsVision(provider, id);
}

export function getNutritionAIRoute() {
  try {
    return cleanRoute(JSON.parse(readNutritionAIRouteRaw() || 'null'));
  } catch {
    return null;
  }
}

export function setNutritionAIRoute(route: unknown) {
  const cleaned = cleanRoute(route);
  writeNutritionAIRouteRaw(cleaned ? JSON.stringify(cleaned) : null);
  markAISettingsLocal();
  return cleaned;
}

function modelMatchesProviderPrivacy(provider: string, modelId: string, activeId: string) {
  if (provider === 'venice' && (getVeniceE2EE() || isE2EEModel(activeId))) return isE2EEModel(modelId);
  if (provider === 'ppq' && (getPpqPrivateMode() || isPpqPrivateModel(activeId))) return isPpqPrivateModel(modelId);
  if (provider === 'routstr' && isRoutstrPrivateModeActive()) return isRoutstrTinfoilModel(modelId);
  return true;
}

function modelCatalog(provider: string) {
  const activeId = getActiveModelId(provider);
  const rows = provider === 'ollama'
    ? getCachedLocalAiModelDetails().modelDetails
      .filter(row => row?.vision === true)
      .map(row => ({ id: row?.name, name: row?.name }))
    : (MODEL_CACHE_KEYS[provider] || []).flatMap(readStoredArray<RawCatalogRow | null | undefined>);
  const byId = new Map<string, StoredProviderModel & { name: string }>();
  for (const row of rows) {
    const id = String(row?.id || '').trim();
    if (id && modelMatchesProviderPrivacy(provider, id, activeId) && isConfirmedMealVisionModel(provider, id) && !byId.has(id)) {
      byId.set(id, { id, name: String(row?.name || id) });
    }
  }
  if (activeId && modelMatchesProviderPrivacy(provider, activeId, activeId) && isConfirmedMealVisionModel(provider, activeId) && !byId.has(activeId)) {
    byId.set(activeId, { id: activeId, name: getActiveModelDisplay(provider) || activeId });
  }
  const candidates = [...byId.values()].filter(model => ['custom', 'ollama'].includes(provider)
    || (provider === 'ppq' && isPpqPrivateModel(model.id))
    || model.id === activeId
    || isRecommendedModel(provider, model.id)
    || isNutritionBenchmarkCandidate(model.id));
  return selectLatestModelFamilies(candidates)
    .map(model => {
      const pricing = nutritionModelPricing(provider, model.id);
      return { ...model, guidance: getNutritionModelGuidance(model.id), ...pricing };
    })
    .sort((a, b) => a.priceScore - b.priceScore || a.guidance.rank - b.guidance.rank || a.name.localeCompare(b.name));
}

function formattedTokenRate(value: number) {
  return String(Number(Number(value).toFixed(2)));
}

export function nutritionModelPricing(provider: string, modelId: string) {
  if (['codex', 'claude', 'hermes', 'opencode', 'grok', 'openclaw', 'antigravity'].includes(provider)) return { priceLabel: 'Uses CLI account', priceScore: 0 };
  if (provider === 'ollama') return { priceLabel: 'Local · no token charge', priceScore: 0 };
  if (provider === 'custom') return { priceLabel: 'Endpoint pricing', priceScore: Number.POSITIVE_INFINITY };
  try {
    const pricing = getModelPricing(provider, modelId);
    const input = Number(pricing?.input || 0);
    const output = Number(pricing?.output || 0);
    if (!(input > 0 || output > 0)) return { priceLabel: 'Price unavailable', priceScore: Number.POSITIVE_INFINITY };
    return {
      priceLabel: `${pricing?.approx ? '≈' : ''}$${formattedTokenRate(input)} in · $${formattedTokenRate(output)} out / 1M`,
      priceScore: input + output,
    };
  } catch {
    return { priceLabel: 'Price unavailable', priceScore: Number.POSITIVE_INFINITY };
  }
}

function modelDisplay(provider: string, model: string) {
  if (provider === 'codex') return getCodexExecutionRoute(model, 'image').modelDisplay;
  for (const key of MODEL_CACHE_KEYS[provider] || []) {
    const found = readStoredArray<RawCatalogRow | null | undefined>(key).find(row => row?.id === model);
    if (found) return String(found.name || found.id);
  }
  return model;
}

/** Unknown stored shapes never authorize silently falling back to another recipient. */
export function readNutritionAIRouteState() {
  const raw = readNutritionAIRouteRaw();
  if (raw === null) return { raw, recognized: true, route: null };
  try {
    const value: unknown = JSON.parse(raw), route = cleanRoute(value);
    const recognized = !!route && !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === (route.agent ? 4 : 2) && Object.keys(value).every(key => ['provider', 'model', ...(route.agent ? ['agent', 'target'] : [])].includes(key)) && 'provider' in value && 'model' in value && value.provider === route.provider && value.model === route.model;
    return { raw, recognized, route: recognized ? route : null };
  } catch { return { raw, recognized: false, route: null }; }
}

export function getAutomaticMealAISelection(): MealAISelection {
  const provider = getAIProvider(), assistant = getAssistantExecutionRoute();
  if (assistant.adapter === 'codex') {
    const codex = getCodexExecutionRoute(assistant.model, 'image');
    if (codex.available && codex.target === 'local') return { ...codex, usesChatModel: true, usesAssistant: true, usesAutomatic: true, fallback: false };
  }
  const model = getActiveModelId(provider);
  return {
    adapter: 'direct', provider, model,
    modelDisplay: getActiveModelDisplay(provider) || model || 'Selected model', providerDisplay: PROVIDER_LABELS[provider] || provider,
    usesChatModel: assistant.adapter === 'direct', usesAssistant: assistant.adapter === 'direct', usesAutomatic: true,
    fallback: assistant.adapter === 'codex', local: provider === 'ollama',
    available: hasAIProvider(provider) && !!model && isConfirmedMealVisionModel(provider, model),
  };
}

export function getMealAISelection(): MealAISelection {
  const saved = readNutritionAIRouteState();
  if (!saved.recognized) return getMealAISelectionForRoute(null);
  if (!saved.route) return getAutomaticMealAISelection();
  const selected = getMealAISelectionForRoute(saved.route), assistant = getAssistantExecutionRoute();
  const follows = selected.adapter === 'codex' ? assistant.adapter === 'codex' && selected.provider === assistant.provider && selected.target === assistant.target && selected.model === assistant.model
    : assistant.adapter === 'direct' && selected.provider === getAIProvider() && selected.model === getActiveModelId(selected.provider);
  return { ...selected, usesChatModel: follows, usesAssistant: follows };
}

export function getMealAISelectionForRoute(route: unknown): MealAISelection {
  const saved = cleanRoute(route);
  if (!saved) {
    return {
      provider: '', model: '', modelDisplay: 'Unavailable model', providerDisplay: '',
      adapter: 'direct', usesChatModel: false, usesAssistant: false, usesAutomatic: false,
      fallback: false, local: false, available: false,
    };
  }
  if (saved.provider === 'codex') {
    const selected = getCodexExecutionRoute(saved.model, 'image');
    return {
      ...selected,
      provider: saved.agent || selected.provider, target: saved.target || selected.target,
      providerDisplay: saved.agent ? saved.agent === selected.provider ? selected.providerDisplay : saved.agent : 'Unbound saved CLI route',
      available: !!saved.agent && saved.agent === selected.provider && saved.target === selected.target && selected.available && selected.target === 'local',
      routeValue: JSON.stringify(saved),
      usesChatModel: false,
      usesAssistant: false,
      usesAutomatic: false,
      fallback: false,
    };
  }
  return {
    adapter: 'direct',
    routeValue: JSON.stringify(saved),
    provider: saved.provider,
    model: saved.model,
    modelDisplay: modelDisplay(saved.provider, saved.model),
    providerDisplay: PROVIDER_LABELS[saved.provider] || saved.provider,
    usesChatModel: false,
    usesAssistant: false,
    usesAutomatic: false,
    fallback: false,
    local: saved.provider === 'ollama',
    available: hasAIProvider(saved.provider)
      && isConfirmedMealVisionModel(saved.provider, saved.model)
      && modelMatchesProviderPrivacy(saved.provider, saved.model, getActiveModelId(saved.provider)),
  };
}

export function listNutritionVisionModels() {
  const current = getMealAISelection();
  const firstProvider = current.adapter === 'direct' ? current.provider : getAIProvider();
  const providerOrder = [...new Set([firstProvider, ...PROVIDERS])].filter(provider => PROVIDERS.includes(provider));
  const directModels = providerOrder.flatMap(provider => {
    if (!hasAIProvider(provider)) return [];
    const providerModel = getActiveModelId(provider);
    return modelCatalog(provider).map(model => ({
      provider,
      providerDisplay: PROVIDER_LABELS[provider] || provider,
      model: model.id,
      modelDisplay: model.name,
      local: provider === 'ollama',
      current: provider === current.provider && model.id === current.model,
      providerCurrent: model.id === providerModel,
      guidance: model.guidance,
      priceLabel: model.priceLabel,
      value: routeValue(provider, model.id),
    }));
  });
  const codexModels = listCodexExecutionRoutes('image').filter(route => route.available && route.target === 'local').map(route => ({
    ...route,
    provider: 'codex', agent: route.provider,
    current: current.adapter === 'codex' && route.provider === current.provider && route.target === current.target && route.model === current.model && current.available,
    providerCurrent: getAssistantExecutionRoute().adapter === 'codex'
      && getAssistantExecutionRoute().model === route.model,
    guidance: getNutritionModelGuidance(route.model),
    ...nutritionModelPricing('codex', route.model),
    value: routeValue('codex', route.model, { agent: route.provider, target: route.target }),
  }));
  return current.adapter === 'codex' ? [...codexModels, ...directModels] : [...directModels, ...codexModels];
}

/**
 * Start comparisons with the meal route and a model from another configured
 * provider. Within that second provider, prefer its saved active model.
 */
export function getDefaultNutritionComparisonModelValues(models: ComparisonModel[] = listNutritionVisionModels()) {
  if (!Array.isArray(models) || models.length < 2) return [];
  const primary = models.find(model => model.current)
    || models.find(model => model.providerCurrent)
    || models[0]!;
  const otherProviderModels = models.filter(model => model.provider !== primary.provider);
  const secondary = otherProviderModels.find(model => model.providerCurrent)
    || otherProviderModels[0]
    || models.find(model => model.value !== primary.value);
  return secondary ? [primary.value, secondary.value] : [primary.value];
}

function routeValue(provider: string, model: string, binding?: { agent: string; target: string }) {
  return JSON.stringify({ provider, model, ...(binding || {}) });
}

export function setNutritionAIRouteFromValue(value: string | null | undefined) {
  if (!value) return setNutritionAIRoute(null);
  try {
    return setNutritionAIRoute(JSON.parse(value));
  } catch {
    return setNutritionAIRoute(null);
  }
}

/** Keep the public string contract; Settings mounts the owned view into this host. */
export function renderNutritionAISettings(): string {
  return '<div data-nutrition-ai-settings-host></div>';
}

export function buildNutritionAISettingsSnapshot(): NutritionAISettingsSnapshot {
  const directProvider = getAIProvider();
  const directProviderDisplay = PROVIDER_LABELS[directProvider] || directProvider;
  const automatic = getAutomaticMealAISelection();
  const selection = getMealAISelection();
  const stored = getNutritionAIRoute();
  const saved = selection.usesAutomatic ? null : stored;
  const selectedValue = saved ? routeValue(saved.provider, saved.model, saved.agent && saved.target ? { agent: saved.agent, target: saved.target } : undefined) : '';
  const automaticLabel = automatic.fallback
    ? `Automatic fallback — ${automatic.modelDisplay} via ${automatic.providerDisplay}`
    : `Follow chat assistant — ${automatic.modelDisplay}`;
  const groups: { label: string; options: NutritionAIOption[] }[] = [];

  for (const model of listNutritionVisionModels()) {
    const groupLabel = `${model.providerDisplay} vision models`;
    let group = groups.find(row => row.label === groupLabel);
    if (!group) { group = { label: groupLabel, options: [] }; groups.push(group); }
    group.options.push({ value: model.value, label: `${model.modelDisplay} — ${model.priceLabel}` });
  }
  const savedChoiceRendered = groups.some(group => group.options.some(option => option.value === selectedValue));
  if (saved && !savedChoiceRendered) {
    groups.push({ label: selection.available ? 'Saved choice outside current list' : 'Saved choice unavailable', options: [{
      value: selectedValue,
      label: saved.agent ? `${saved.agent} · ${saved.model}` : modelDisplay(saved.provider, saved.model),
    }] });
  }
  const needsReview = !readNutritionAIRouteState().recognized || !!saved && !selection.available;
  return { selectedValue, automaticLabel, automaticDisabled: !automatic.available, providerDisplay: directProviderDisplay, groups,
    ...(needsReview ? { notice: 'The saved meal-photo model is unavailable. Choose a listed model to confirm its connection.' } : {}) };
}
