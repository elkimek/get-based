// @vitest-environment jsdom
type NutritionTestWindow = Window & {
  _lastOllamaModelDetails?: ReturnType<typeof import('../js/provider-local-ai-runtime.js').getCachedLocalAiModelDetails>['modelDetails'];
  _lastIsOllamaServer?: ReturnType<typeof import('../js/provider-local-ai-runtime.js').getCachedLocalAiModelDetails>['isOllamaServer'];
};

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setAIProvider, setOllamaMainModel, setOpenRouterModel, setVeniceModel } from '../js/api.js';
import { updateKeyCache } from '../js/crypto-key-cache.js';
import { AGENT_HOST_TOKEN_KEY, setChatBackend } from '../js/agent-chat-settings.js';
import { cacheAgentModelCatalog } from '../js/agent-model-catalog.js';
import { discoverLocalAI } from '../js/local-ai-discovery.js';
import { cacheLocalAiModelDetails } from '../js/provider-local-ai-runtime.js';
import {
  getDefaultNutritionComparisonModelValues,
  getMealAISelection,
  getNutritionModelGuidance,
  isConfirmedMealVisionModel,
  listNutritionVisionModels,
  getNutritionAIRoute,
  hydrateNutritionLocalAICatalog,
  buildNutritionAISettingsSnapshot,
  renderNutritionAISettings as renderNutritionAISettingsHost,
  setNutritionAIRoute,
  setNutritionAIRouteFromValue,
} from '../js/nutrition-ai-settings.js';

import { disposeNutritionAISettings, mountNutritionAISettings } from '../js/nutrition-ai-settings-component.js';
// Existing render assertions exercise the actual owned view, not a duplicate HTML renderer.
function renderNutritionAISettings(): string {
  const host = document.createElement('div');
  host.innerHTML = renderNutritionAISettingsHost();
  document.body.append(host);
  mountNutritionAISettings(host.firstElementChild as HTMLElement, buildNutritionAISettingsSnapshot());
  return host.innerHTML;
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  updateKeyCache('labcharts-openrouter-key', '');
  updateKeyCache('labcharts-venice-key', '');
  updateKeyCache('labcharts-ollama', '');
  updateKeyCache(AGENT_HOST_TOKEN_KEY, '');
  (window as NutritionTestWindow)._lastOllamaModelDetails = [];
  (window as NutritionTestWindow)._lastIsOllamaServer = false;
  setAIProvider('ollama');
  setOllamaMainModel('qwen-vl-chat');
  (window as NutritionTestWindow)._lastOllamaModelDetails = [
    { name: 'qwen-vl-chat', vision: true },
    { name: 'llava-meal', vision: true },
  ];
  (window as NutritionTestWindow)._lastIsOllamaServer = true;
});

afterEach(() => {
  disposeNutritionAISettings();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe('meal-photo model routing', () => {
  it('follows a vision-capable Codex assistant and names a direct fallback when needed', () => {
    updateKeyCache(AGENT_HOST_TOKEN_KEY, 'paired-agent-token');
    localStorage.setItem('labcharts-agent-host-model', 'gpt-5.6-sol');
    setChatBackend('codex');
    cacheAgentModelCatalog([{
      id: 'gpt-5.6-sol', model: 'gpt-5.6-sol', displayName: 'GPT-5.6-Sol', isDefault: true,
      inputModalities: ['text', 'image'], supportedReasoningEfforts: [],
    }], 'codex');

    expect(getMealAISelection()).toMatchObject({
      adapter: 'codex', provider: 'codex', model: 'gpt-5.6-sol', usesAssistant: true, available: true,
    });
    expect(renderNutritionAISettings()).toContain('Follow chat assistant — GPT-5.6-Sol');
    expect(renderNutritionAISettings()).not.toContain('Automatic fallback');

    cacheAgentModelCatalog([{
      id: 'gpt-5.6-sol', model: 'gpt-5.6-sol', displayName: 'GPT-5.6-Sol', isDefault: true,
      inputModalities: ['text'], supportedReasoningEfforts: [],
    }], 'codex');
    expect(getMealAISelection()).toMatchObject({
      adapter: 'direct', provider: 'ollama', model: 'qwen-vl-chat', fallback: true, available: true,
    });
    expect(renderNutritionAISettings()).toContain('Automatic fallback — qwen-vl-chat via Local AI');
  });

  it('uses the chat model by default and keeps a dedicated override isolated', () => {
    expect(getMealAISelection()).toMatchObject({
      provider: 'ollama',
      model: 'qwen-vl-chat',
      usesChatModel: true,
      available: true,
    });

    setNutritionAIRoute({ provider: 'ollama', model: 'llava-meal' });
    expect(getMealAISelection()).toMatchObject({
      provider: 'ollama',
      model: 'llava-meal',
      usesChatModel: false,
      available: true,
    });
    expect(renderNutritionAISettings()).toContain('Meal photos and labels');
    expect(renderNutritionAISettings()).toContain('llava-meal');
    expect(localStorage.getItem('labcharts-ollama-model')).toBe('qwen-vl-chat');
  });

  it('returns to the chat route for an empty selector value', () => {
    setNutritionAIRoute({ provider: 'ollama', model: 'llava-meal' });
    setNutritionAIRouteFromValue('');

    expect(getNutritionAIRoute()).toBeNull();
    expect(getMealAISelection()).toMatchObject({ model: 'qwen-vl-chat', usesChatModel: true });
  });

  it('keeps an unavailable explicit provider choice without silently sending meal photos to the chat fallback', () => {
    setNutritionAIRoute({ provider: 'openrouter', model: 'anthropic/claude-opus-5' });

    expect(getMealAISelection()).toMatchObject({
      provider: 'openrouter',
      model: 'anthropic/claude-opus-5',
      usesChatModel: false,
      available: false,
    });
    expect(renderNutritionAISettings()).toContain('Only models with confirmed image input are shown');
    expect(renderNutritionAISettings()).toContain('anthropic/claude-opus-5');
    expect(renderNutritionAISettings()).toContain('Saved choice unavailable');
    expect(buildNutritionAISettingsSnapshot()).toMatchObject({ automaticDisabled: false, automaticLabel: 'Follow chat assistant — qwen-vl-chat' });
  });

  it('uses a configured vision provider independently of the chat provider and keeps automatic labels tied to chat', () => {
    updateKeyCache('labcharts-openrouter-key', 'synthetic-other-provider-key');
    setOpenRouterModel('google/gemini-3.7-flash');
    localStorage.setItem('labcharts-openrouter-models', JSON.stringify([{ id: 'google/gemini-3.7-flash', name: 'Meal vision' }]));
    localStorage.setItem('labcharts-openrouter-vision-models', JSON.stringify(['google/gemini-3.7-flash']));
    setNutritionAIRoute({ provider: 'openrouter', model: 'google/gemini-3.7-flash' });
    expect(getMealAISelection()).toMatchObject({ provider: 'openrouter', model: 'google/gemini-3.7-flash', available: true, usesChatModel: false, usesAutomatic: false });
    expect(buildNutritionAISettingsSnapshot()).toMatchObject({ automaticLabel: 'Follow chat assistant — qwen-vl-chat', automaticDisabled: false });
    expect(renderNutritionAISettings()).toContain('OpenRouter vision models'); expect(renderNutritionAISettings()).toContain('Local AI vision models');
    expect(localStorage.getItem('labcharts-ai-provider')).toBe('ollama'); expect(localStorage.getItem('labcharts-ollama-model')).toBe('qwen-vl-chat');
  });

  it.each(['{broken', '{"provider":"ollama","model":"llava-meal","future":true}'])('does not grant automatic fallback from unfamiliar saved route data: %s', raw => {
    localStorage.setItem('labcharts-nutrition-ai-route', raw); expect(getMealAISelection()).toMatchObject({ available: false, usesAutomatic: false, provider: '' }); expect(localStorage.getItem('labcharts-nutrition-ai-route')).toBe(raw);
  });

  it('lists every current model family with a confirmed vision capability', () => {
    setOllamaMainModel('qwen3-vl:8b');
    (window as NutritionTestWindow)._lastOllamaModelDetails = [
      { name: 'qwen3-vl:8b', vision: true },
      { name: 'qwen3-vl:4b', vision: null },
      { name: 'llava:13b', vision: true },
    ];
    (window as NutritionTestWindow)._lastIsOllamaServer = true;
    const models = listNutritionVisionModels();

    expect(models).toEqual([
      expect.objectContaining({ provider: 'ollama', model: 'llava:13b' }),
      expect.objectContaining({ provider: 'ollama', model: 'qwen3-vl:8b', current: true }),
    ]);
    expect(renderNutritionAISettings()).toContain('qwen3-vl:8b');
    expect(renderNutritionAISettings()).toContain('llava:13b');
  });

  it('preselects the meal model and the active model from another configured provider', () => {
    updateKeyCache('labcharts-openrouter-key', 'test-openrouter-key');
    setOpenRouterModel('google/gemini-3.7-flash');
    localStorage.setItem('labcharts-openrouter-models', JSON.stringify([
      { id: 'anthropic/claude-opus-5', name: 'Claude Opus 5' },
      { id: 'google/gemini-3.7-flash', name: 'Gemini 3.7 Flash' },
    ]));
    localStorage.setItem('labcharts-openrouter-vision-models', JSON.stringify([
      'anthropic/claude-opus-5', 'google/gemini-3.7-flash',
    ]));

    const models = listNutritionVisionModels();
    const defaults = getDefaultNutritionComparisonModelValues(models)
      .map(value => models.find(model => model.value === value));

    expect(defaults).toEqual([
      expect.objectContaining({ provider: 'ollama', model: 'qwen-vl-chat', current: true }),
      expect.objectContaining({
        provider: 'openrouter', model: 'google/gemini-3.7-flash', providerCurrent: true,
      }),
    ]);
  });

  it('restores Local AI vision capability after an application refresh without opening Settings', async () => {
    (window as NutritionTestWindow)._lastOllamaModelDetails = [];
    updateKeyCache('labcharts-ollama', JSON.stringify({
      url: 'http://nutrition-local.test', model: 'qwen-vl-chat', mode: 'unsloth', apiKey: '',
    }));
    vi.stubGlobal('fetch', vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      if (url.endsWith('/api/v1/models')) return new Response('', { status: 404 });
      if (url.endsWith('/v1/models')) {
        return Response.json({
          data: [{
            id: 'qwen-vl-chat', owned_by: 'unsloth-studio',
            input_modalities: ['text', 'image'], context_length: 32768,
          }],
        });
      }
      if (url.endsWith('/api/inference/status')) {
        return Response.json({ active_model: 'qwen-vl-chat', context_length: 32768, is_vision: true });
      }
      throw new Error(`Unexpected Local AI request: ${url}`);
    }));

    expect(getMealAISelection()).toMatchObject({ provider: 'ollama', available: false });
    const result = await hydrateNutritionLocalAICatalog();

    expect(result).toMatchObject({ available: true, provider: 'unsloth' });
    expect(getMealAISelection()).toMatchObject({
      provider: 'ollama', model: 'qwen-vl-chat', available: true,
    });
  });

  it('restores a saved Local AI catalog for comparison while a cloud provider is main', async () => {
    (window as NutritionTestWindow)._lastOllamaModelDetails = [];
    updateKeyCache('labcharts-ollama', JSON.stringify({
      url: 'http://comparison-local.test', model: 'local-comparison-vision', mode: 'unsloth', apiKey: '',
    }));
    setOllamaMainModel('local-comparison-vision');
    setAIProvider('openrouter');
    let discoveredModel = 'stale-text-model';
    vi.stubGlobal('fetch', vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      if (url.endsWith('/api/v1/models')) return new Response('', { status: 404 });
      if (url.endsWith('/v1/models')) {
        return Response.json({
          data: [{
            id: discoveredModel, owned_by: 'unsloth-studio',
            input_modalities: discoveredModel === 'stale-text-model' ? ['text'] : ['text', 'image'],
            context_length: 32768,
          }],
        });
      }
      if (url.endsWith('/api/inference/status')) {
        return Response.json({
          active_model: discoveredModel, context_length: 32768,
          is_vision: discoveredModel !== 'stale-text-model',
        });
      }
      throw new Error(`Unexpected Local AI request: ${url}`);
    }));

    await discoverLocalAI('http://comparison-local.test', '', { force: true });
    discoveredModel = 'local-comparison-vision';
    await hydrateNutritionLocalAICatalog({ includeConfigured: true });

    expect(listNutritionVisionModels()).toContainEqual(expect.objectContaining({
      provider: 'ollama', model: 'local-comparison-vision', providerCurrent: true,
    }));
  });

  it('does not inherit a local or custom text model without positive vision metadata', () => {
    (window as NutritionTestWindow)._lastOllamaModelDetails = [{ name: 'qwen-vl-chat', vision: null }];
    expect(isConfirmedMealVisionModel('ollama', 'qwen-vl-chat')).toBe(false);
    expect(getMealAISelection()).toMatchObject({ model: 'qwen-vl-chat', available: false });

    localStorage.setItem('labcharts-custom-vision-models', JSON.stringify(['verified-vision-model']));
    expect(isConfirmedMealVisionModel('custom', 'unverified-text-model')).toBe(false);
    expect(isConfirmedMealVisionModel('custom', 'verified-vision-model')).toBe(true);
  });

  it('retains an explicitly selected legacy Gemini while excluding older and text-only meal routes', () => {
    updateKeyCache('labcharts-openrouter-key', 'test-openrouter-key');
    setAIProvider('openrouter');
    setOpenRouterModel('google/gemini-3.8-flash');
    localStorage.setItem('labcharts-openrouter-models', JSON.stringify([
      { id: 'google/gemini-3.5-flash', name: 'Gemini 3.5 Flash' },
      { id: 'google/gemini-3.7-flash', name: 'Gemini 3.7 Flash' },
      { id: 'google/gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
      { id: 'z-ai/glm-5.3', name: 'GLM 5.3' },
    ]));
    localStorage.setItem('labcharts-openrouter-vision-models', JSON.stringify([
      'google/gemini-3.5-flash', 'google/gemini-3.7-flash', 'google/gemini-3.8-flash',
    ]));

    expect(listNutritionVisionModels().filter(model => model.provider === 'openrouter')).toEqual([
      expect.objectContaining({
        provider: 'openrouter', model: 'google/gemini-3.8-flash', current: true,
      }),
    ]);
    expect(renderNutritionAISettings()).toContain('Gemini 3.8 Flash');
    expect(renderNutritionAISettings()).not.toContain('Gemini 3.7 Flash');
    expect(renderNutritionAISettings()).not.toContain('Gemini 3.5 Flash');
    expect(renderNutritionAISettings()).not.toContain('GLM 5.3');
  });

  it('offers one current benchmark route per model family and prefers base Kimi K3', () => {
    updateKeyCache('labcharts-openrouter-key', 'test-openrouter-key');
    setAIProvider('openrouter');
    setOpenRouterModel('anthropic/claude-sonnet-5.6');
    const ids = [
      'anthropic/claude-sonnet-4.6',
      'anthropic/claude-sonnet-5.5',
      'anthropic/claude-sonnet-5.6',
      'anthropic/claude-opus-4.6',
      'anthropic/claude-opus-5.5',
      'anthropic/claude-opus-5.6',
      'moonshotai/kimi-k3-fastapi',
      'moonshotai/kimi-k3',
    ];
    localStorage.setItem('labcharts-openrouter-models', JSON.stringify(ids.map(id => ({ id, name: id }))));
    localStorage.setItem('labcharts-openrouter-vision-models', JSON.stringify(ids));

    expect(listNutritionVisionModels().filter(model => model.provider === 'openrouter').map(model => model.model)).toEqual([
      'anthropic/claude-opus-5.6',
      'anthropic/claude-sonnet-5.6',
      'moonshotai/kimi-k3',
    ]);
  });

  it('offers current Qwen 27B and 35B-A3B vision tiers without recommending text-only or superseded routes', () => {
    updateKeyCache('labcharts-openrouter-key', 'test-openrouter-key');
    setAIProvider('openrouter');
    setOpenRouterModel('anthropic/claude-sonnet-5');
    const models = [
      { id: 'anthropic/claude-sonnet-5', name: 'Claude Sonnet 5' },
      { id: 'qwen/qwen3.6-27b', name: 'Qwen3.6 27B' },
      { id: 'qwen/qwen3.8-27b', name: 'Qwen3.8 27B' },
      { id: 'qwen/qwen3.5-35b-a3b', name: 'Qwen3.5 35B-A3B' },
      { id: 'qwen/qwen3.6-35b-a3b', name: 'Qwen3.6 35B-A3B' },
      { id: 'qwen/qwen3.8-72b', name: 'Qwen3.8 72B' },
    ];
    localStorage.setItem('labcharts-openrouter-models', JSON.stringify(models));
    localStorage.setItem('labcharts-openrouter-vision-models', JSON.stringify([
      'anthropic/claude-sonnet-5',
      'qwen/qwen3.6-27b',
      'qwen/qwen3.8-27b',
      'qwen/qwen3.5-35b-a3b',
      'qwen/qwen3.6-35b-a3b',
    ]));

    expect(listNutritionVisionModels()
      .filter(model => model.provider === 'openrouter' && model.model.includes('qwen'))
      .map(model => model.model)).toEqual([
      'qwen/qwen3.6-35b-a3b',
      'qwen/qwen3.8-27b',
    ]);
    expect(renderNutritionAISettings()).toContain('OpenRouter vision models');
    expect(renderNutritionAISettings()).toContain('Qwen3.8 27B');
    expect(renderNutritionAISettings()).toContain('Qwen3.6 35B-A3B');
    expect(renderNutritionAISettings()).not.toContain('Qwen3.8 72B');
  });

  it('orders connected vision families by provider token price', () => {
    updateKeyCache('labcharts-openrouter-key', 'test-openrouter-key');
    setAIProvider('openrouter');
    setOpenRouterModel('google/gemini-3.7-flash');
    const models = [
      { id: 'anthropic/claude-sonnet-5.6', name: 'Claude Sonnet 5.6' },
      { id: 'x-ai/grok-4.6', name: 'Grok 4.6' },
      { id: 'google/gemini-3.7-flash', name: 'Gemini 3.7 Flash' },
      { id: 'community/legacy-vision', name: 'Legacy Vision' },
    ];
    localStorage.setItem('labcharts-openrouter-models', JSON.stringify(models));
    localStorage.setItem('labcharts-openrouter-vision-models', JSON.stringify(models.map(model => model.id)));
    localStorage.setItem('labcharts-openrouter-pricing', JSON.stringify({
      'anthropic/claude-sonnet-5.6': { input: 3, output: 15 },
      'x-ai/grok-4.6': { input: 2, output: 7 },
      'google/gemini-3.7-flash': { input: 0.5, output: 2 },
      'community/legacy-vision': { input: 0.01, output: 0.01 },
    }));

    expect(listNutritionVisionModels().filter(model => model.provider === 'openrouter').map(model => model.model)).toEqual([
      'google/gemini-3.7-flash',
      'x-ai/grok-4.6',
      'anthropic/claude-sonnet-5.6',
    ]);
    expect(renderNutritionAISettings()).toContain('OpenRouter vision models');
    expect(renderNutritionAISettings()).toContain('$0.5 in · $2 out / 1M');
  });

  it('offers GPT-6.3 Astra and GPT-6.2 Sol Venice vision tiers and preserves the selected legacy Sol route', () => {
    updateKeyCache('labcharts-venice-key', 'test-venice-key');
    setAIProvider('venice');
    setVeniceModel('openai-gpt-56-sol');
    localStorage.setItem('labcharts-venice-models', JSON.stringify([
      { id: 'openai-gpt-63-astra', name: 'GPT-6.3 Astra' },
      { id: 'openai-gpt-62-astra', name: 'GPT-6.2 Astra' },
      { id: 'openai-gpt-62-sol', name: 'GPT-6.2 Sol' },
      { id: 'openai-gpt-56-sol', name: 'OpenAI GPT 5.6 Sol' },
    ]));
    localStorage.setItem('labcharts-venice-vision-models', JSON.stringify([
      'openai-gpt-63-astra', 'openai-gpt-62-astra', 'openai-gpt-62-sol', 'openai-gpt-56-sol',
    ]));

    expect(getMealAISelection()).toMatchObject({
      provider: 'venice', model: 'openai-gpt-56-sol', usesChatModel: true, available: true,
    });
    expect(listNutritionVisionModels().filter(model => model.provider === 'venice')).toEqual([
      expect.objectContaining({ provider: 'venice', model: 'openai-gpt-62-sol' }),
      expect.objectContaining({ provider: 'venice', model: 'openai-gpt-63-astra' }),
    ]);
    expect(renderNutritionAISettings()).toContain('Follow chat assistant — OpenAI GPT 5.6 Sol');
    expect(renderNutritionAISettings()).toContain('GPT-6.3 Astra');
    expect(renderNutritionAISettings()).toContain('GPT-6.2 Sol');
    expect(renderNutritionAISettings()).toContain('OpenAI GPT 5.6 Sol');
  });

  it('distinguishes exact food-study evidence from promising successor models', () => {
    expect(getNutritionModelGuidance('anthropic/claude-sonnet-4.6')).toMatchObject({
      rank: 1, level: 'published', label: 'Best studied balance',
    });
    expect(getNutritionModelGuidance('google/gemini-3.7-flash')).toMatchObject({
      rank: 2, level: 'candidate', label: 'Value candidate',
    });
    expect(getNutritionModelGuidance('google/gemini-3.8-flash')).toMatchObject({
      rank: 2, level: 'candidate', label: 'Value candidate',
    });
    expect(getNutritionModelGuidance('google/gemini-3.0-flash')).toMatchObject({
      rank: 3, level: 'preprint', label: 'Nutrition5k top performer',
    });
    expect(getNutritionModelGuidance('anthropic/claude-sonnet-5')).toMatchObject({
      level: 'candidate', label: 'Vision candidate',
    });
    expect(renderNutritionAISettings()).toContain('Claude study ↗');
    expect(renderNutritionAISettings()).toContain('Gemini preprint ↗');
    expect(renderNutritionAISettings()).toContain('Evidence informs ordering only');
    expect(renderNutritionAISettings()).toContain('does not prove accuracy');
  });
});


it('retains a required public mount host and projects no credential or endpoint values', () => {
  expect(renderNutritionAISettingsHost()).toBe('<div data-nutrition-ai-settings-host></div>');
  const secret = 'synthetic-unused-credential';
  updateKeyCache('labcharts-ollama', JSON.stringify({ url: 'http://private-endpoint.test', model: 'qwen-vl-chat', apiKey: secret }));
  const projected = JSON.stringify(buildNutritionAISettingsSnapshot());
  expect(projected).not.toContain(secret);
  expect(projected).not.toContain('private-endpoint.test');
  expect(projected).toContain('Local AI vision models');
});
it('keeps an unavailable dedicated model selected until its confirmed catalog returns', () => {
  setNutritionAIRoute({ provider: 'ollama', model: 'llava-meal' });
  (window as NutritionTestWindow)._lastOllamaModelDetails = [{ name: 'qwen-vl-chat', vision: true }];
  const missing = buildNutritionAISettingsSnapshot();
  expect(missing.selectedValue).toBe(JSON.stringify({ provider: 'ollama', model: 'llava-meal' }));
  expect(missing.groups).toContainEqual({ label: 'Saved choice unavailable', options: [{ value: missing.selectedValue, label: 'llava-meal' }] });
  (window as NutritionTestWindow)._lastOllamaModelDetails!.push({ name: 'llava-meal', vision: true });
  const recovered = buildNutritionAISettingsSnapshot();
  expect(recovered.selectedValue).toBe(missing.selectedValue);
  expect(recovered.groups.some(group => group.label === 'Saved choice unavailable')).toBe(false);
});
it('hides non-private vision models when PPQ Private Mode is active', () => {
  localStorage.clear();
  updateKeyCache('labcharts-ppq-key', 'sk-ppq-test');
  localStorage.setItem('labcharts-ppq-private-mode', 'on');
  localStorage.setItem('labcharts-ppq-model', 'private/qwen-vl-private');
  localStorage.setItem('labcharts-ppq-models', JSON.stringify([
    { id: 'anthropic/claude-opus-5', name: 'Claude Opus 5' },
  ]));
  localStorage.setItem('labcharts-ppq-private-models', JSON.stringify([
    { id: 'private/qwen-vl-private', name: 'Private Vision' },
  ]));
  localStorage.setItem('labcharts-ppq-vision-models', JSON.stringify(['anthropic/claude-opus-5']));
  localStorage.setItem('labcharts-ppq-private-vision-models', JSON.stringify(['private/qwen-vl-private']));
  const models = listNutritionVisionModels().filter(m => m.provider === 'ppq');
  expect(models.map(m => m.model)).toEqual(['private/qwen-vl-private']);
});
it('upgrades unprobed Ollama catalogs via /api/show and preserves vision metadata across later refreshes', async () => {
  localStorage.clear();
  setAIProvider('ollama');
  updateKeyCache('labcharts-ollama', JSON.stringify({ url: 'http://ollama-show.test', model: 'qwen2.5vl:7b', apiKey: '' }));
  setOllamaMainModel('qwen2.5vl:7b');
  vi.stubGlobal('fetch', vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/v1/models') || url.endsWith('/v1/models')) return new Response('', { status: 404 });
    if (url.endsWith('/api/tags')) return Response.json({ models: [{ name: 'qwen2.5vl:7b', size: 1000 }] });
    if (url.endsWith('/api/ps')) return Response.json({ models: [] });
    if (url.endsWith('/api/show') && init?.method === 'POST') return Response.json({ capabilities: ['completion', 'vision'] });
    throw new Error(`Unexpected Ollama request: ${url}`);
  }));

  // 1. Settings/Chat refreshes first without probeCapabilities -> vision is initially unknown (null).
  const initial = await discoverLocalAI('http://ollama-show.test', '', { force: true });
  cacheLocalAiModelDetails(initial.modelDetails || [], initial.provider === 'ollama');
  expect(isConfirmedMealVisionModel('ollama', 'qwen2.5vl:7b')).toBe(false);

  // 2. Opening Nutrition upgrades the unprobed Ollama list via /api/show.
  await hydrateNutritionLocalAICatalog();
  expect(isConfirmedMealVisionModel('ollama', 'qwen2.5vl:7b')).toBe(true);

  // 3. A later Settings/Chat refresh without probeCapabilities preserves the probed vision capability.
  const refreshed = await discoverLocalAI('http://ollama-show.test', '', { force: true });
  cacheLocalAiModelDetails(refreshed.modelDetails || [], refreshed.provider === 'ollama');
  expect(isConfirmedMealVisionModel('ollama', 'qwen2.5vl:7b')).toBe(true);
});
