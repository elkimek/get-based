import { jsonResponse } from './helpers/http-responses.js';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import type {Mock} from 'vitest';
import { createHash } from 'node:crypto';

import { updateKeyCache } from '../js/crypto.js';
import {
  callOpenRouterAPI,
  callCustomAPI,
  exchangeOpenRouterCode,
  fetchCustomApiModels,
  fetchOpenRouterModelPricing,
  fetchOpenRouterModels,
  fetchPpqModels,
  fetchRoutstrModels,
  fetchVeniceModels,
  getCustomApiModel,
  getOpenRouterBalance,
  getPpqBalance,
  getPpqModel,
  getVeniceModel,
  getVeniceBalance,
  isRecommendedModel,
  modelMetadataIsAvailable,
  needsMaxCompletionTokens,
  selectLatestModelFamilies,
  selectLatestRecommendedModels,
  setAIProvider,
  setCustomApiModel,
  setCustomApiUrl,
  setOpenRouterModel,
  setPpqPrivateMode,
  setPpqModel,
  setRoutstrModel,
  setVeniceE2EE,
  setVeniceModel,
  supportsAutoWebSearch,
  supportsVision,
  supportsWebSearch,
  validateCustomApiKey,
  validateOpenRouterKey,
  validatePpqKey,
  validateRoutstrKey,
} from '../js/api.js';
import { configureApiRuntimeCallbacks } from '../js/api-runtime.js';

const realFetch = globalThis.fetch;
const realLocation = globalThis.location;
let previousApiRuntimeCallbacks: ReturnType<typeof configureApiRuntimeCallbacks>;



function sha256Base64Url(value: string) {
  return createHash('sha256').update(value).digest('base64url');
}

function clearKeyCaches() {
  [
    'labcharts-openrouter-key',
    'labcharts-venice-key',
    'labcharts-routstr-key',
    'labcharts-ppq-key',
    'labcharts-custom-key',
  ].forEach(key => updateKeyCache(key, ''));
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  clearKeyCaches();
  globalThis.fetch = vi.fn();
  (globalThis as unknown as {location: {origin: string; pathname: string}}).location = { origin: 'https://getbased.test', pathname: '/app' };
  previousApiRuntimeCallbacks = configureApiRuntimeCallbacks({ showInsufficientBalanceDialog: () => false });
});

afterEach(() => {
  globalThis.fetch = realFetch;
  if (realLocation) globalThis.location = realLocation;
  else delete (globalThis as unknown as {location?: unknown}).location;
  clearKeyCaches();
  configureApiRuntimeCallbacks(previousApiRuntimeCallbacks);
  vi.restoreAllMocks();
});

describe('API provider runtime behavior', () => {
  it('promotes current releases and retires superseded recommendations across providers', () => {
    for (const provider of ['openrouter', 'ppq', 'routstr', 'venice', 'custom']) {
      const current = (provider === 'venice'
        ? ['qwen-4-max', 'gemini-4-neon', 'claude-fable-5-2', 'openai-gpt-62-sol', 'openai-gpt-63-astra', 'z-ai-glm-5-4', 'claude-opus-5-6', 'claude-sonnet-5-6']
        : ['qwen/qwen4-max', 'google/gemini-4-neon', 'anthropic/claude-fable-5.2', 'openai/gpt-6.2-sol', 'openai/gpt-6.3-astra', 'z-ai/glm-5.4', 'anthropic/claude-opus-5.6', 'anthropic/claude-sonnet-5.6'])
        .map(id => ({ id }));
      const old = ['qwen/qwen3-max', 'google/gemini-3.8-flash', 'gemini-3-8-flash',
        'anthropic/claude-fable-5.1', 'claude-fable-5-1',
        'anthropic/claude-opus-5.5', 'claude-opus-5-5', 'anthropic/claude-opus-5', 'claude-opus-5',
        'anthropic/claude-sonnet-5.5', 'claude-sonnet-5-5', 'anthropic/claude-sonnet-5', 'claude-sonnet-5',
        'openai/gpt-6-sol', 'openai-gpt-6-sol',
        'openai/gpt-6-astra', 'openai-gpt-6-astra', 'openai/gpt-6.1-sol', 'openai-gpt-61-sol',
        'openai/gpt-6.2-astra', 'openai-gpt-62-astra',
        'openai/gpt-5.4', 'openai-gpt-55', 'z-ai/glm-5.3', 'z-ai-glm-5-3', 'z-ai/glm-5.2'].map(id => ({ id }));
      const supersededGlmFlash = [{ id: provider === 'venice' ? 'z-ai-glm-5-3-flash' : 'z-ai/glm-5.3-flash' }];
      expect(selectLatestRecommendedModels(provider, [...old, ...current, ...supersededGlmFlash])).toEqual(current);
      expect(selectLatestRecommendedModels(provider, [...old, ...supersededGlmFlash, ...current]).map(m => m.id).sort())
        .toEqual(current.map(m => m.id).sort());
      expect(selectLatestRecommendedModels(provider, old)).toEqual([]);
      // GLM 5.3 Flash remains the GLM fallback when a provider has not listed GLM 5.4 yet.
      expect(selectLatestRecommendedModels(provider, supersededGlmFlash)).toEqual(supersededGlmFlash);
      for (const suffix of ['-preview', '-cyber', '-coder', '-distill', '-fast']) {
        for (const model of current) expect(isRecommendedModel(provider, model.id + suffix), model.id + suffix).toBe(false);
      }
      for (const model of current.slice(-5)) {
        expect(isRecommendedModel(provider, model.id + '-pro')).toBe(false);
        expect(isRecommendedModel(provider, model.id + ':batch')).toBe(false);
        expect(isRecommendedModel(provider, model.id + ':free')).toBe(false);
        expect(isRecommendedModel(provider, model.id + '-20261211')).toBe(true);
      }
      expect(isRecommendedModel(provider, 'other/qwen4-max')).toBe(false);
      expect(isRecommendedModel(provider, 'other/glm-5.4')).toBe(false);
      expect(isRecommendedModel(provider, 'other/claude-opus-5.6')).toBe(false);
      expect(isRecommendedModel(provider, 'other/claude-sonnet-5.6')).toBe(false);
      expect(isRecommendedModel(provider, 'openai/gpt-6.1-terra')).toBe(false);
    }
    expect(isRecommendedModel('venice', 'zai-org-glm-5-4')).toBe(true);
    expect(isRecommendedModel('venice', 'e2ee-glm-5-4')).toBe(false);
    expect(isRecommendedModel('venice', 'e2ee-claude-opus-5-6')).toBe(false);
    expect(isRecommendedModel('venice', 'e2ee-claude-sonnet-5-6')).toBe(false);
    expect(isRecommendedModel('routstr', 'tinfoil-glm-5-4')).toBe(false);
    expect(isRecommendedModel('routstr', 'tinfoil-claude-opus-5-6')).toBe(false);
    expect(isRecommendedModel('ppq', 'private/glm-5-4')).toBe(false);
    expect(isRecommendedModel('ppq', 'private/claude-opus-5-6')).toBe(false);
    expect(isRecommendedModel('ollama', 'glm-5.4')).toBe(false);
    expect(isRecommendedModel('ollama', 'claude-opus-5.6')).toBe(false);
    expect(isRecommendedModel('ollama', 'claude-sonnet-5.6')).toBe(false);
  });

  it('keeps GPT Sol separate from Astra and prefers base Neon and GLM 5.4 routes', () => {
    const sol = { id: 'openai/gpt-6.2-sol' };
    const astra = { id: 'openai/gpt-6.3-astra' };
    const glm54 = { id: 'z-ai/glm-5.4' };
    const fable = { id: 'anthropic/claude-fable-5.2' };
    const hydrogen = { id: 'google/gemini-4-hydrogen' };
    const neon = { id: 'google/gemini-4-neon' };
    const qwen = { id: 'qwen/qwen4-max' };
    const models = [sol, astra, glm54, fable, neon, qwen];
    expect(selectLatestRecommendedModels('openrouter', models.flatMap(model => [{ id: model.id + ':batch' }, model]))).toEqual(models);
    expect(selectLatestModelFamilies([
      { id: 'openai-gpt-6-sol' }, { id: 'openai-gpt-61-sol' },
      { id: 'openai-gpt-62-sol-pro' }, { id: 'openai-gpt-62-sol' },
      { id: 'openai-gpt-6-astra' }, { id: 'openai-gpt-62-astra' },
      { id: 'openai-gpt-63-astra-pro' }, { id: 'openai-gpt-63-astra' },
      { id: 'z-ai-glm-5-3-flash' }, { id: 'z-ai-glm-5-4' },
      { id: 'google/gemini-3.8-flash' }, hydrogen,
      { id: neon.id + ':batch' }, neon,
      { id: 'anthropic/claude-fable-5.1' }, fable,
    ])).toEqual([{ id: 'openai-gpt-62-sol' }, { id: 'openai-gpt-63-astra' }, { id: 'z-ai-glm-5-4' }, hydrogen, neon, fable]);
  });

  it('discovers new releases with original pricing and vision metadata while preserving saved older selections', async () => {
    localStorage.setItem('labcharts-routstr-node', 'https://node.example.com/');
    for (const [provider, fetchModels] of [
      ['openrouter', fetchOpenRouterModels], ['ppq', fetchPpqModels], ['routstr', fetchRoutstrModels],
    ] as const) {
      const sol = { id: 'openai/gpt-6.2-sol', name: 'GPT-6.2 Sol', enabled: true,
        pricing: provider === 'ppq' ? { input_per_1M_tokens: '2', output_per_1M_tokens: '10' }
          : { prompt: '0.000002', completion: '0.000010' }, architecture: { input_modalities: ['text', 'image'] } };
      const terra = { id: 'openai/gpt-6.1-terra', name: 'GPT-6.1 Terra', enabled: true };
      const old = { id: 'openai/gpt-6.1-sol', name: 'GPT-6.1 Sol', enabled: true };
      const qwen = { id: 'qwen/qwen4-max', name: 'Qwen4 Max', enabled: true };
      localStorage.setItem(`labcharts-${provider}-model`, old.id);
      (fetch as Mock<typeof realFetch>).mockResolvedValueOnce(jsonResponse({ data: [old, sol, terra, qwen] }));
      const catalog = await fetchModels();
      expect(catalog.map(model => model.id).sort()).toEqual([old.id, sol.id, terra.id, qwen.id].sort());
      expect(selectLatestRecommendedModels(provider, catalog).map(model => model.id).sort()).toEqual([sol.id, qwen.id].sort());
      expect(localStorage.getItem(`labcharts-${provider}-model`)).toBe(old.id);
      expect(JSON.parse(localStorage.getItem(`labcharts-${provider}-pricing`) || '{}')[sol.id]).toEqual({ input: 2, output: 10 });
      expect(JSON.parse(localStorage.getItem(`labcharts-${provider}-vision-models`) || '[]')).toContain(sol.id);
      expect(JSON.parse(localStorage.getItem(`labcharts-${provider}-vision-models`) || '[]')).not.toContain(qwen.id);
      localStorage.removeItem(`labcharts-${provider}-model`);
      localStorage.removeItem(`labcharts-${provider}-model-regular`);
      (fetch as Mock<typeof realFetch>).mockResolvedValueOnce(jsonResponse({ data: [old, sol, terra] }));
      await fetchModels();
      expect(localStorage.getItem(`labcharts-${provider}-model`)).toBe(sol.id);
    }
  });

  it('recommends only the current PPQ private routes and keeps private recommendations provider-specific', () => {
    const current = ['private/kimi-k3-1-pro', 'private/deepseek-v4-1-flash', 'private/glm-5-3'].map(id => ({ id }));
    const other = ['private/kimi-k3', 'private/kimi-k2-6', 'private/glm-5-3-flash', 'private/gpt-oss-120b',
      'private/gemma4-31b', 'private/kimi-k3-1-pro-preview', 'private/qwen4-max'].map(id => ({ id }));
    expect(selectLatestRecommendedModels('ppq', [...other, ...current])).toEqual(current);
    for (const provider of ['openrouter', 'venice', 'routstr', 'custom', 'ollama']) {
      expect(selectLatestRecommendedModels(provider, current)).toEqual([]);
    }
    for (const provider of ['ollama', 'browser-local', 'unknown']) {
      expect(isRecommendedModel(provider, 'qwen/qwen4-max')).toBe(false);
    }
  });

  it('recommends Neon, Wonder and general Spark across supported provider ID formats', () => {
    for (const provider of ['openrouter', 'ppq', 'routstr', 'venice', 'custom']) {
      const prefix = provider === 'venice' ? '' : 'meta/';
      const wonder = { id: prefix + 'muse-wonder' };
      const spark = { id: prefix + 'muse-spark-1.3' };
      const neon = { id: (provider === 'venice' ? '' : 'google/') + 'gemini-4-neon' };
      const batch = { id: neon.id + ':batch' };
      const others = ['muse-spark-1.1', 'muse-spark-1.2', 'muse-spark-1.3-contributor', 'muse-spark-open']
        .map(id => ({ id: prefix + id }));
      expect(selectLatestRecommendedModels(provider, [...others, batch, wonder, spark, neon]))
        .toEqual([neon, wonder, spark]);
    }
    expect(selectLatestModelFamilies([{ id: 'meta/muse-spark-1.1' }, { id: 'meta/muse-spark-1.3' }]))
      .toEqual([{ id: 'meta/muse-spark-1.3' }]);
    expect(isRecommendedModel('venice', 'e2ee-muse-wonder')).toBe(false);
    expect(isRecommendedModel('routstr', 'tinfoil-muse-wonder')).toBe(false);
    expect(isRecommendedModel('ppq', 'private/muse-wonder')).toBe(false);
    expect(isRecommendedModel('ollama', 'meta/muse-wonder')).toBe(false);
  });

  it('discovers current Meta and Gemini routes without inventing availability, vision or selections', async () => {
    localStorage.setItem('labcharts-routstr-node', 'https://node.example.com/');
    for (const [provider, fetchModels, formats] of [
      ['openrouter', fetchOpenRouterModels, ['namespaced']],
      ['ppq', fetchPpqModels, ['bare', 'namespaced']],
      ['routstr', fetchRoutstrModels, ['bare', 'namespaced']],
      ['venice', fetchVeniceModels, ['bare']],
    ] as const) {
      for (const format of formats) {
        const meta = format === 'namespaced' ? 'meta/' : '';
        const google = format === 'namespaced' ? 'google/' : '';
        const rows = [
          { id: meta + 'muse-wonder', enabled: true, type: 'text', architecture: { input_modalities: ['text', 'image'] } },
          { id: meta + 'muse-spark-1.3', enabled: true, type: 'text' },
          { id: meta + 'muse-spark-open', enabled: true, type: 'text' },
          { id: google + 'gemini-4-argon', enabled: true, type: 'text' },
          { id: google + 'gemini-4-neon', enabled: true, type: 'text' },
          { id: meta + 'muse-wonder-unavailable', enabled: false, type: 'text' },
        ];
        localStorage.setItem(`labcharts-${provider}-model`, rows[1]!.id);
        (fetch as Mock<typeof realFetch>).mockResolvedValueOnce(jsonResponse({ data: rows }));
        const models = await fetchModels();
        expect(models.map(model => model.id)).toEqual(expect.arrayContaining(rows.slice(0, -1).map(model => model.id)));
        expect(models.map(model => model.id)).not.toContain(rows.at(-1)!.id);
        expect(selectLatestRecommendedModels(provider, models).map(model => model.id).sort())
          .toEqual([rows[0]!.id, rows[1]!.id, rows[4]!.id].sort());
        expect(localStorage.getItem(`labcharts-${provider}-model`)).toBe(rows[1]!.id);
        if (provider !== 'venice') {
          expect(JSON.parse(localStorage.getItem(`labcharts-${provider}-vision-models`) || '[]')).toContain(rows[0]!.id);
          expect(JSON.parse(localStorage.getItem(`labcharts-${provider}-vision-models`) || '[]')).not.toContain(rows[1]!.id);
        }
      }
    }
  });

  it('excludes only models explicitly marked unavailable by their catalog', () => {
    expect(modelMetadataIsAvailable({ id: 'ready' })).toBe(true);
    expect(modelMetadataIsAvailable({ id: 'disabled', enabled: false })).toBe(false);
    expect(modelMetadataIsAvailable({ id: 'missing', missing: true })).toBe(false);
    expect(modelMetadataIsAvailable({ id: 'offline', status: 'offline' })).toBe(false);
  });

  it('shows Sol alongside Astra after a PPQ catalog refresh and excludes Nano', async () => {
    const sol = { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' };
    const astra = { id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra' };
    const oldAstra = { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra' };
    const nano = { id: 'gpt-5.4-nano', name: 'GPT-5.4 Nano' };
    const solPro = { id: `${sol.id}-pro`, name: 'A GPT-6.2 Sol Pro' };
    (fetch as Mock<typeof realFetch>).mockResolvedValueOnce(jsonResponse({ data: [nano, solPro, oldAstra, sol, { ...astra, enabled: false }] }));
    const initial = await fetchPpqModels();
    expect(initial.map(model => model.id)).toEqual(expect.arrayContaining([nano.id, oldAstra.id]));
    expect(selectLatestRecommendedModels('ppq', initial)).toEqual([sol]);
    expect(getPpqModel()).toBe(sol.id);

    (fetch as Mock<typeof realFetch>).mockResolvedValueOnce(jsonResponse({ data: [nano, oldAstra, sol, astra] }));
    const refreshed = await fetchPpqModels();
    expect(selectLatestRecommendedModels('ppq', refreshed)).toEqual([sol, astra]);
    expect(getPpqModel()).toBe(sol.id);
  });

  it('retains bare and namespaced Astra routes during PPQ and Routstr discovery', async () => {
    localStorage.setItem('labcharts-routstr-node', 'https://node.example.com/');
    for (const fetchModels of [fetchPpqModels, fetchRoutstrModels]) {
      for (const prefix of ['', 'openai/']) {
        const astra = { id: prefix + 'gpt-6.3-astra', name: 'GPT-6.3 Astra', enabled: true };
        const oldAstra = { id: prefix + 'gpt-6.2-astra', name: 'GPT-6.2 Astra', enabled: true };
        (fetch as Mock<typeof realFetch>).mockResolvedValueOnce(jsonResponse({ data: [oldAstra, astra] }));
        expect(await fetchModels()).toEqual([astra, oldAstra]);
      }
    }
  });

  it('uses Sol as the catalog fallback across providers and never recommends GPT Nano or Mini', () => {
    for (const provider of ['openrouter', 'routstr', 'ppq', 'custom', 'venice']) {
      const prefix = provider === 'venice' ? 'openai-' : 'openai/';
      const sol = { id: prefix + 'gpt-6.2-sol' };
      const astra = { id: prefix + 'gpt-6.3-astra' };
      const catalog = [sol, { id: prefix + 'gpt-5.4-nano' }, { id: prefix + 'gpt-5.4-mini' }];
      expect(selectLatestRecommendedModels(provider, catalog)).toEqual([sol]);
      expect(selectLatestRecommendedModels(provider, [...catalog, astra])).toEqual([sol, astra]);
      for (const model of catalog.slice(1)) expect(isRecommendedModel(provider, model.id)).toBe(false);
    }
  });

  it('replaces Opus 5.5, Sonnet 5.5 and Sol 5.6 recommendations with the new releases across provider ID formats', () => {
    for (const provider of ['openrouter', 'venice', 'routstr', 'ppq', 'custom']) {
      const prefixes = provider === 'openrouter' ? ['anthropic/']
        : provider === 'venice' ? [''] : ['', 'anthropic/'];
      for (const prefix of prefixes) {
        for (const [version, oldVersion] of [['5.6', '5.5'], ['5-6', '5-5']] as const) {
          for (const tier of ['opus', 'sonnet'] as const) {
            const current = { id: prefix + `claude-${tier}-` + version };
            const old55 = { id: prefix + `claude-${tier}-` + oldVersion };
            const old5 = { id: prefix + `claude-${tier}-5` };
            expect(isRecommendedModel(provider, current.id)).toBe(true);
            expect(isRecommendedModel(provider, current.id + ':batch')).toBe(false);
            expect(isRecommendedModel(provider, current.id + '-fast')).toBe(false);
            expect(isRecommendedModel(provider, old55.id)).toBe(false);
            expect(isRecommendedModel(provider, old55.id + '-20260922')).toBe(false);
            expect(isRecommendedModel(provider, old5.id)).toBe(false);
            expect(isRecommendedModel(provider, old5.id + '-20260701')).toBe(false);
            expect(selectLatestRecommendedModels(provider, [old5, old55, current])).toEqual([current]);
          }
        }
      }
      const gptPrefix = provider === 'venice' ? 'openai-' : 'openai/';
      expect(isRecommendedModel(provider, gptPrefix + 'gpt-5.6-sol')).toBe(false);
      expect(isRecommendedModel(provider, gptPrefix + 'gpt-6-luna')).toBe(false);
      expect(isRecommendedModel(provider, gptPrefix + 'gpt-6.2-sol-mini')).toBe(false);
      if (provider !== 'venice') expect(needsMaxCompletionTokens(gptPrefix + 'gpt-6.2-sol')).toBe(true);
    }
  });

  it('discovers the new releases, selects Sol without Astra, and preserves an existing model choice', async () => {
    localStorage.setItem('labcharts-routstr-node', 'https://node.example.com/');
    for (const [provider, fetchModels, prefixes] of [
      ['openrouter', fetchOpenRouterModels, ['namespaced']],
      ['ppq', fetchPpqModels, ['bare', 'namespaced']],
      ['routstr', fetchRoutstrModels, ['bare', 'namespaced']],
    ] as const) {
      for (const format of prefixes!) {
        localStorage.removeItem(`labcharts-${provider}-model`);
        const sol = { id: (format === 'namespaced' ? 'openai/' : '') + 'gpt-6.2-sol', enabled: true };
        const opus = { id: (format === 'namespaced' ? 'anthropic/' : '') + 'claude-opus-5.6', enabled: true };
        const sonnet = { id: (format === 'namespaced' ? 'anthropic/' : '') + 'claude-sonnet-5.6', enabled: true };
        const oldOpus = { id: (format === 'namespaced' ? 'anthropic/' : '') + 'claude-opus-5.5', enabled: true };
        const oldSonnet = { id: (format === 'namespaced' ? 'anthropic/' : '') + 'claude-sonnet-5.5', enabled: true };
        const oldSol = { id: (format === 'namespaced' ? 'openai/' : '') + 'gpt-5.6-sol', enabled: true };
        const unavailable = { ...opus, id: opus.id + '-20261220', enabled: false };
        const rows = [oldSol, oldOpus, oldSonnet, unavailable, sol, opus, sonnet];
        (fetch as Mock<typeof realFetch>).mockResolvedValueOnce(jsonResponse({ data: rows }));
        const models = await fetchModels!();
        expect(models).toEqual(expect.arrayContaining([sol, opus, sonnet, oldOpus, oldSonnet, oldSol]));
        expect(models).not.toContainEqual(unavailable);
        expect(selectLatestRecommendedModels(provider, models).map(model => model.id).sort())
          .toEqual([sol.id, opus.id, sonnet.id].sort());
        expect(localStorage.getItem(`labcharts-${provider}-model`)).toBe(sol.id);

        localStorage.setItem(`labcharts-${provider}-model`, oldSol.id);
        (fetch as Mock<typeof realFetch>).mockResolvedValueOnce(jsonResponse({ data: rows }));
        await fetchModels!();
        expect(localStorage.getItem(`labcharts-${provider}-model`)).toBe(oldSol.id);
      }
    }
  });

  it('prefers Grok 4.7 over 4.6 only when offered by the provider or selected node', () => {
    for (const provider of ['openrouter', 'venice', 'routstr', 'ppq', 'custom']) {
      const prefixes = provider === 'openrouter' ? ['x-ai/']
        : provider === 'venice' ? [''] : ['', 'x-ai/'];
      for (const prefix of prefixes) {
        const separator = provider === 'venice' ? '-' : '.';
        const oldGrok = { id: prefix + 'grok-4' + separator + '6' };
        const newGrok = { id: prefix + 'grok-4' + separator + '7' };
        expect(selectLatestRecommendedModels(provider, [oldGrok, newGrok])).toEqual([newGrok]);
        expect(selectLatestRecommendedModels(provider, [newGrok, oldGrok])).toEqual([newGrok]);
        expect(selectLatestRecommendedModels(provider, [oldGrok])).toEqual([oldGrok]);
      }
    }
  });

  it('restores valid regular choices and ignores stale per-mode keys when initializing defaults', async () => {
    localStorage.setItem('labcharts-routstr-node', 'https://node.example.com/');
    for (const [provider, fetchModels] of [['ppq', fetchPpqModels], ['routstr', fetchRoutstrModels]] as const) {
      const models = ['claude-sonnet-4.6', 'gpt-6.1-sol', 'gpt-6-astra'].map(id => ({ id, enabled: true }));
      for (const [saved, expected] of [
        ['removed-model', 'gpt-6-astra'],
        ['gpt-6.1-sol', 'gpt-6.1-sol'],
      ] as const) {
        localStorage.removeItem(`labcharts-${provider}-model`);
        localStorage.setItem(`labcharts-${provider}-model-regular`, saved);
        (fetch as Mock<typeof realFetch>).mockResolvedValueOnce(jsonResponse({ data: models }));
        await fetchModels!();
        expect(localStorage.getItem(`labcharts-${provider}-model`)).toBe(expected);
      }
    }
  });

  it('filters OpenRouter models, caches pricing and vision metadata, and fetches fuzzy pricing', async () => {
    const catalogChanged = vi.fn();
    window.addEventListener('labcharts-ai-settings-local-changed', catalogChanged, { once: true });
    (fetch as Mock<typeof realFetch>).mockResolvedValueOnce(jsonResponse({
      data: [
        {
          id: 'openai/gpt-6.3-astra',
          name: 'GPT 6.3 Astra',
          pricing: { prompt: '0.000008', completion: '0.000040' },
          architecture: { modality: 'text->text' },
        },
        { id: 'openai/gpt-5.5', name: 'GPT 5.5' },
        {
          id: 'anthropic/claude-fable-5.2',
          name: 'Claude Fable 5.2',
          pricing: { prompt: '0.000010', completion: '0.000050' },
          architecture: { modality: 'text+image+file->text' },
        },
        {
          id: 'anthropic/claude-sonnet-4.6',
          name: 'Claude Sonnet 4.6',
          pricing: { prompt: '0.000003', completion: '0.000015' },
          architecture: { modality: 'image->text' },
        },
        {
          id: 'anthropic/claude-sonnet-5.6',
          name: 'Claude Sonnet 5.6',
          pricing: { prompt: '0.000002', completion: '0.000010' },
          architecture: { modality: 'text+image+file->text' },
        },
        {
          id: 'google/gemini-3.5-flash',
          name: 'Gemini 3.5 Flash',
          pricing: { prompt: '0.0000007', completion: '0.00000375' },
          architecture: { input_modalities: ['text', 'image', 'file'], output_modalities: ['text'] },
          reasoning: {
            supported_efforts: ['high', 'medium', 'low', 'minimal'],
            default_effort: 'medium',
            default_enabled: true,
            mandatory: true,
          },
        },
        {
          id: 'z-ai/glm-5.3-flash',
          name: 'GLM 5.3 Flash',
          pricing: { prompt: '0.000000075', completion: '0.00000025' },
          architecture: { modality: 'text+image+video->text' },
        },
        {
          id: 'moonshotai/kimi-k2.7-code',
          name: 'Kimi K2.7 Code',
          pricing: { prompt: '0.00000056', completion: '0.0000035' },
          architecture: { modality: 'text->text' },
        },
        {
          id: 'moonshotai/kimi-k3',
          name: 'Kimi K3',
          pricing: { prompt: '0.000003', completion: '0.000015' },
          architecture: { modality: 'text+image->text' },
        },
        {
          id: 'qwen/qwen3.8-27b',
          name: 'Qwen3.8 27B',
          pricing: { prompt: '0.0000004', completion: '0.000003' },
          architecture: { input_modalities: ['text', 'image', 'video'], output_modalities: ['text'] },
        },
        {
          id: 'anthropic/claude-sonnet-4.6:2026-01-01',
          name: 'Claude Sonnet dated duplicate',
          pricing: { prompt: '0.000003', completion: '0.000015' },
        },
        { id: 'openai/gpt-5.5-codex', name: 'GPT Codex' },
        { id: 'old/vendor-model', name: 'Old model' },
      ],
    }));

    const models = await fetchOpenRouterModels('sk-or');

    expect(fetch).toHaveBeenCalledWith('https://openrouter.ai/api/v1/models', expect.objectContaining({
      headers: { Authorization: 'Bearer sk-or' },
      signal: expect.any(AbortSignal),
    }));
    expect(models.map(m => m.id)).toEqual([
      'anthropic/claude-fable-5.2',
      'anthropic/claude-sonnet-4.6',
      'anthropic/claude-sonnet-5.6',
      'z-ai/glm-5.3-flash',
      'openai/gpt-6.3-astra',
      'moonshotai/kimi-k3',
      'google/gemini-3.5-flash',
      'openai/gpt-5.5',
      'moonshotai/kimi-k2.7-code',
      'qwen/qwen3.8-27b',
    ]);
    expect((JSON.parse as (text: unknown) => Record<string, {input?: unknown; output?: unknown}>)(localStorage.getItem('labcharts-openrouter-pricing'))).toMatchObject({
      'anthropic/claude-fable-5.2': { input: 10, output: 50 },
      'anthropic/claude-sonnet-4.6': { input: 3, output: 15 },
      'anthropic/claude-sonnet-5.6': { input: 2, output: 10 },
      'google/gemini-3.5-flash': { input: 0.7, output: 3.75 },
      'z-ai/glm-5.3-flash': { input: 0.075, output: 0.25 },
      'moonshotai/kimi-k2.7-code': { input: 0.56, output: 3.5 },
      'moonshotai/kimi-k3': { input: 3, output: 15 },
      'openai/gpt-6.3-astra': { input: 8, output: 40 },
    });
    expect((JSON.parse as (text: unknown) => Record<string, {input?: unknown; output?: unknown}>)(localStorage.getItem('labcharts-openrouter-pricing'))['qwen/qwen3.8-27b']!.input).toBeCloseTo(0.4);
    expect((JSON.parse as (text: unknown) => Record<string, {input?: unknown; output?: unknown}>)(localStorage.getItem('labcharts-openrouter-pricing'))['qwen/qwen3.8-27b']!.output).toBe(3);
    expect((JSON.parse as (text: unknown) => unknown)(localStorage.getItem('labcharts-openrouter-vision-models'))).toContain('anthropic/claude-fable-5.2');
    expect((JSON.parse as (text: unknown) => unknown)(localStorage.getItem('labcharts-openrouter-vision-models'))).toContain('anthropic/claude-sonnet-4.6');
    expect((JSON.parse as (text: unknown) => unknown)(localStorage.getItem('labcharts-openrouter-vision-models'))).toContain('anthropic/claude-sonnet-5.6');
    expect((JSON.parse as (text: unknown) => unknown)(localStorage.getItem('labcharts-openrouter-vision-models'))).toContain('google/gemini-3.5-flash');
    expect((JSON.parse as (text: unknown) => unknown)(localStorage.getItem('labcharts-openrouter-vision-models'))).toContain('z-ai/glm-5.3-flash');
    expect((JSON.parse as (text: unknown) => unknown)(localStorage.getItem('labcharts-openrouter-vision-models'))).toContain('moonshotai/kimi-k3');
    expect((JSON.parse as (text: unknown) => unknown)(localStorage.getItem('labcharts-openrouter-vision-models'))).toContain('qwen/qwen3.8-27b');
    expect((JSON.parse as (text: unknown) => {id?: unknown; reasoning?: unknown}[])(localStorage.getItem('labcharts-openrouter-models'))
      .find(model => model.id === 'google/gemini-3.5-flash')?.reasoning).toMatchObject({ mandatory: true });
    expect(localStorage.getItem('labcharts-openrouter-model')).toBe('z-ai/glm-5.3-flash');
    expect(catalogChanged).toHaveBeenCalled();

    expect(await fetchOpenRouterModelPricing('openai/gpt-6.3-astra')).toEqual({ input: 8, output: 40 });

    localStorage.setItem('labcharts-openrouter-pricing', '{}');
    updateKeyCache('labcharts-openrouter-key', 'sk-or');
    (fetch as Mock<typeof realFetch>).mockResolvedValueOnce(jsonResponse({
      data: [
        { id: 'anthropic/claude-sonnet-4.6-20260101', pricing: { prompt: '0.000003', completion: '0.000015' } },
      ],
    }));

    await expect(fetchOpenRouterModelPricing('anthropic/claude-sonnet-4.6')).resolves.toEqual({ input: 3, output: 15 });
    expect((JSON.parse as (text: unknown) => Record<string, {input?: unknown; output?: unknown}>)(localStorage.getItem('labcharts-openrouter-pricing'))).toMatchObject({
      'anthropic/claude-sonnet-4.6': { input: 3, output: 15 },
      'anthropic/claude-sonnet-4.6-20260101': { input: 3, output: 15 },
    });
  });

  it('filters Routstr and PPQ models and preserves provider-specific pricing semantics', async () => {
    localStorage.setItem('labcharts-routstr-node', 'https://node.example.com/');
    (fetch as Mock<typeof realFetch>).mockResolvedValueOnce(jsonResponse({
      data: [
        { id: 'llama-3.1-8b', name: 'Llama', enabled: true, pricing: { prompt: '0.000001', completion: '0.000002' } },
        { id: 'claude-sonnet-4.6', name: 'Claude', enabled: true, pricing: { prompt: '0.000003', completion: '0.000015' }, architecture: { input_modalities: ['text', 'image'] } },
        { id: 'claude-sonnet-5.6', name: 'Claude 5.6', enabled: true, pricing: { prompt: '0.000002', completion: '0.000010' }, architecture: { input_modalities: ['text', 'image'] } },
        { id: 'anthropic/claude-fable-5.2', name: 'Claude Fable 5.2', enabled: true, pricing: { prompt: '0.000010', completion: '0.000050' }, architecture: { input_modalities: ['text', 'image'] } },
        { id: 'z-ai/glm-5.3-flash', name: 'GLM 5.3 Flash', enabled: true, pricing: { prompt: '0.000000075', completion: '0.00000025' }, architecture: { input_modalities: ['text', 'image', 'video'] } },
        { id: 'claude-sonnet-4.6-20260101', name: 'Claude duplicate', enabled: true },
        { id: 'grok-41-fast', name: 'Grok 4.1 Fast', enabled: true, pricing: { prompt: '0.00000025', completion: '0.00000063' } },
        { id: 'x-ai/grok-4.3', name: 'Grok 4.3', enabled: true, pricing: { prompt: '0.000003', completion: '0.000015' } },
        { id: 'moonshotai/kimi-k3', name: 'Kimi K3', enabled: true, pricing: { prompt: '0.000003', completion: '0.000015' }, architecture: { input_modalities: ['text', 'image'] } },
        { id: 'qwen/qwen3.8-27b', name: 'Qwen3.8 27B', enabled: true, pricing: { prompt: '0.0000004', completion: '0.000003' }, architecture: { input_modalities: ['text', 'image', 'video'] } },
        { id: 'gpt-5-preview', name: 'Preview', enabled: true },
        { id: 'grok-4', name: 'Disabled', enabled: false },
      ],
    }));

    const routstrModels = await fetchRoutstrModels();

    expect(fetch).toHaveBeenCalledWith('https://node.example.com/v1/models', expect.objectContaining({
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
    }));
    expect(routstrModels.map(m => m.id)).toEqual(['claude-sonnet-4.6', 'claude-sonnet-5.6', 'anthropic/claude-fable-5.2', 'z-ai/glm-5.3-flash', 'grok-41-fast', 'x-ai/grok-4.3', 'moonshotai/kimi-k3', 'llama-3.1-8b', 'qwen/qwen3.8-27b']);
    expect(localStorage.getItem('labcharts-routstr-model')).toBe('z-ai/glm-5.3-flash');
    expect((JSON.parse as (text: unknown) => Record<string, {input?: unknown; output?: unknown}>)(localStorage.getItem('labcharts-routstr-pricing'))['claude-sonnet-4.6']).toEqual({ input: 3, output: 15 });
    expect((JSON.parse as (text: unknown) => Record<string, {input?: unknown; output?: unknown}>)(localStorage.getItem('labcharts-routstr-pricing'))['claude-sonnet-5.6']).toEqual({ input: 2, output: 10 });
    expect((JSON.parse as (text: unknown) => Record<string, {input?: unknown; output?: unknown}>)(localStorage.getItem('labcharts-routstr-pricing'))['anthropic/claude-fable-5.2']).toEqual({ input: 10, output: 50 });
    expect((JSON.parse as (text: unknown) => Record<string, {input?: unknown; output?: unknown}>)(localStorage.getItem('labcharts-routstr-pricing'))['z-ai/glm-5.3-flash']).toEqual({ input: 0.075, output: 0.25 });
    expect((JSON.parse as (text: unknown) => Record<string, {input?: unknown; output?: unknown}>)(localStorage.getItem('labcharts-routstr-pricing'))['x-ai/grok-4.3']).toEqual({ input: 3, output: 15 });
    expect((JSON.parse as (text: unknown) => Record<string, {input?: unknown; output?: unknown}>)(localStorage.getItem('labcharts-routstr-pricing'))['moonshotai/kimi-k3']).toEqual({ input: 3, output: 15 });
    expect((JSON.parse as (text: unknown) => Record<string, {input?: unknown; output?: unknown}>)(localStorage.getItem('labcharts-routstr-pricing'))['qwen/qwen3.8-27b']!.input).toBeCloseTo(0.4);
    expect((JSON.parse as (text: unknown) => Record<string, {input?: unknown; output?: unknown}>)(localStorage.getItem('labcharts-routstr-pricing'))['qwen/qwen3.8-27b']!.output).toBe(3);
    expect((JSON.parse as (text: unknown) => unknown)(localStorage.getItem('labcharts-routstr-vision-models'))).toContain('claude-sonnet-4.6');
    expect((JSON.parse as (text: unknown) => unknown)(localStorage.getItem('labcharts-routstr-vision-models'))).toContain('claude-sonnet-5.6');
    expect((JSON.parse as (text: unknown) => unknown)(localStorage.getItem('labcharts-routstr-vision-models'))).toContain('anthropic/claude-fable-5.2');
    expect((JSON.parse as (text: unknown) => unknown)(localStorage.getItem('labcharts-routstr-vision-models'))).toContain('z-ai/glm-5.3-flash');
    expect((JSON.parse as (text: unknown) => unknown)(localStorage.getItem('labcharts-routstr-vision-models'))).toContain('moonshotai/kimi-k3');
    expect((JSON.parse as (text: unknown) => unknown)(localStorage.getItem('labcharts-routstr-vision-models'))).toContain('qwen/qwen3.8-27b');

    (fetch as Mock<typeof realFetch>).mockResolvedValueOnce(jsonResponse({
      data: [
        { id: 'perplexity/sonar', name: 'Sonar', pricing: { input_per_1M_tokens: '2', output_per_1M_tokens: '8' }, architecture: { modality: 'text->text' } },
        { id: 'claude-sonnet-4.6', name: 'Claude', pricing: { input_per_1M_tokens: '3', output_per_1M_tokens: '15' }, architecture: { modality: 'image->text' } },
        { id: 'claude-fable-5.2', name: 'Claude Fable 5.2', pricing: { input_per_1M_tokens: '10', output_per_1M_tokens: '50' }, architecture: { modality: 'image->text' } },
        { id: 'claude-sonnet-5.6', name: 'Claude Sonnet 5.6', pricing: { input_per_1M_tokens: '2', output_per_1M_tokens: '10' }, architecture: { modality: 'image->text' } },
        { id: 'google/gemini-3.5-flash', name: 'Gemini 3.5 Flash', pricing: { input_per_1M_tokens: '0.7', output_per_1M_tokens: '3.75' }, architecture: { modality: 'image->text' } },
        { id: 'glm-5.3-flash', name: 'GLM 5.3 Flash', pricing: { input_per_1M_tokens: '0.08', output_per_1M_tokens: '0.26' }, architecture: { input_modalities: ['text', 'image', 'video'] } },
        { id: 'x-ai/grok-4.3', name: 'Grok 4.3', pricing: { input_per_1M_tokens: '3', output_per_1M_tokens: '15' } },
        { id: 'grok-4.20', name: 'Grok 4.20', pricing: { input_per_1M_tokens: '2', output_per_1M_tokens: '10' } },
        { id: 'moonshotai/kimi-k2.7-code', name: 'Kimi K2.7 Code', pricing: { input_per_1M_tokens: '0.56', output_per_1M_tokens: '3.5' } },
        { id: 'moonshotai/kimi-k3', name: 'Kimi K3', pricing: { input_per_1M_tokens: '3.165', output_per_1M_tokens: '15.825' }, architecture: { modality: 'text+image->text' } },
        { id: 'qwen/qwen3.8-27b', name: 'Qwen3.8 27B', pricing: { input_per_1M_tokens: '0.422', output_per_1M_tokens: '3.165' }, architecture: { modality: 'text+image+video->text', input_modalities: ['text', 'image', 'video'] } },
        { id: 'gpt-4-audio-preview', name: 'Audio' },
      ],
    }));

    const ppqModels = await fetchPpqModels('sk-ppq');

    expect(ppqModels.map(m => m.id)).toEqual(['claude-sonnet-4.6', 'claude-fable-5.2', 'claude-sonnet-5.6', 'glm-5.3-flash', 'grok-4.20', 'x-ai/grok-4.3', 'moonshotai/kimi-k3', 'google/gemini-3.5-flash', 'moonshotai/kimi-k2.7-code', 'qwen/qwen3.8-27b', 'perplexity/sonar']);
    expect(localStorage.getItem('labcharts-ppq-model')).toBe('glm-5.3-flash');
    expect((JSON.parse as (text: unknown) => Record<string, {input?: unknown; output?: unknown}>)(localStorage.getItem('labcharts-ppq-pricing'))['claude-sonnet-4.6']).toEqual({ input: 3, output: 15 });
    expect((JSON.parse as (text: unknown) => Record<string, {input?: unknown; output?: unknown}>)(localStorage.getItem('labcharts-ppq-pricing'))['claude-sonnet-5.6']).toEqual({ input: 2, output: 10 });
    expect((JSON.parse as (text: unknown) => Record<string, {input?: unknown; output?: unknown}>)(localStorage.getItem('labcharts-ppq-pricing'))['claude-fable-5.2']).toEqual({ input: 10, output: 50 });
    expect((JSON.parse as (text: unknown) => Record<string, {input?: unknown; output?: unknown}>)(localStorage.getItem('labcharts-ppq-pricing'))['google/gemini-3.5-flash']).toEqual({ input: 0.7, output: 3.75 });
    expect((JSON.parse as (text: unknown) => Record<string, {input?: unknown; output?: unknown}>)(localStorage.getItem('labcharts-ppq-pricing'))['glm-5.3-flash']).toEqual({ input: 0.08, output: 0.26 });
    expect((JSON.parse as (text: unknown) => Record<string, {input?: unknown; output?: unknown}>)(localStorage.getItem('labcharts-ppq-pricing'))['moonshotai/kimi-k2.7-code']).toEqual({ input: 0.56, output: 3.5 });
    expect((JSON.parse as (text: unknown) => Record<string, {input?: unknown; output?: unknown}>)(localStorage.getItem('labcharts-ppq-pricing'))['moonshotai/kimi-k3']).toEqual({ input: 3.165, output: 15.825 });
    expect((JSON.parse as (text: unknown) => Record<string, {input?: unknown; output?: unknown}>)(localStorage.getItem('labcharts-ppq-pricing'))['qwen/qwen3.8-27b']).toEqual({ input: 0.422, output: 3.165 });
    expect((JSON.parse as (text: unknown) => unknown)(localStorage.getItem('labcharts-ppq-vision-models'))).toContain('claude-sonnet-4.6');
    expect((JSON.parse as (text: unknown) => unknown)(localStorage.getItem('labcharts-ppq-vision-models'))).toContain('claude-sonnet-5.6');
    expect((JSON.parse as (text: unknown) => unknown)(localStorage.getItem('labcharts-ppq-vision-models'))).toContain('claude-fable-5.2');
    expect((JSON.parse as (text: unknown) => unknown)(localStorage.getItem('labcharts-ppq-vision-models'))).toContain('google/gemini-3.5-flash');
    expect((JSON.parse as (text: unknown) => unknown)(localStorage.getItem('labcharts-ppq-vision-models'))).toContain('glm-5.3-flash');
    expect((JSON.parse as (text: unknown) => unknown)(localStorage.getItem('labcharts-ppq-vision-models'))).toContain('moonshotai/kimi-k3');
    expect((JSON.parse as (text: unknown) => unknown)(localStorage.getItem('labcharts-ppq-vision-models'))).toContain('qwen/qwen3.8-27b');
  });

  it('uses GLM 5.3 Flash then DeepSeek Flash/Grok/GPT-6.2 Sol/Claude as fetched defaults and GLM 5.2 fallback for private modes', async () => {
    setCustomApiUrl('https://custom.example/v1');
    updateKeyCache('labcharts-custom-key', 'sk-custom');
    (fetch as Mock<typeof realFetch>).mockResolvedValueOnce(jsonResponse({
      data: [
        { id: 'z-ai/glm-5.3-flash', name: 'GLM 5.3 Flash' },
        { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra' },
        { id: 'gpt-6.2-sol:batch', name: 'Batch' },
        {
          id: 'gpt-6.2-sol',
          name: 'GPT-6.2 Sol',
          reasoning: { supported_efforts: ['low', 'medium', 'high'], default_effort: 'medium' },
          supported_parameters: ['reasoning'],
        },
        { id: 'anthropic/claude-sonnet-5', name: 'Claude Sonnet 5' },
      ],
    }));
    await fetchCustomApiModels('https://custom.example/v1', 'sk-custom');
    expect(getCustomApiModel()).toBe('z-ai/glm-5.3-flash');
    expect((JSON.parse as (text: unknown) => {id?: unknown; reasoning?: unknown}[])(localStorage.getItem('labcharts-custom-models'))
      .find(model => model.id === 'gpt-6.2-sol')).toMatchObject({
      reasoning: { supported_efforts: ['low', 'medium', 'high'], default_effort: 'medium' },
      supported_parameters: ['reasoning'],
    });

    setCustomApiModel('');
    (fetch as Mock<typeof realFetch>).mockResolvedValueOnce(jsonResponse({
      data: [
        { id: 'model-a', name: 'Model A' },
        { id: 'z-ai/glm-5.2', name: 'GLM 5.2' },
        { id: 'claude-sonnet-5', name: 'Claude Sonnet 5' },
      ],
    }));
    await fetchCustomApiModels('https://custom.example/v1', 'sk-custom');
    expect(getCustomApiModel()).toBe('claude-sonnet-5');

    setVeniceE2EE(true);
    setVeniceModel('missing-e2ee-model');
    (fetch as Mock<typeof realFetch>).mockResolvedValueOnce(jsonResponse({
      data: [
        { id: 'e2ee-qwen3-5-122b-a10b', name: 'Qwen E2EE', type: 'text', model_spec: { capabilities: { supportsE2EE: true } } },
        { id: 'e2ee-glm-5-2-p', name: 'GLM 5.2 E2EE', type: 'text', model_spec: { capabilities: { supportsE2EE: true } } },
        { id: 'z-ai-glm-5-3-flash', name: 'GLM 5.3 Flash', type: 'text', model_spec: { capabilities: { supportsE2EE: false, supportsVision: true } } },
        { id: 'qwen3-vl-8b', name: 'Qwen3-VL 8B', type: 'text', model_spec: { capabilities: { supportsE2EE: false, supportsVision: true } } },
        { id: 'qwen3-vl-32b', name: 'Qwen3-VL 32B', type: 'text', model_spec: { capabilities: { supportsE2EE: false, supportsVision: true } } },
        { id: 'llama-3.3-70b', name: 'Llama', type: 'text', model_spec: { capabilities: { supportsE2EE: false } } },
      ],
    }));
    await fetchVeniceModels('venice-key');
    expect(getVeniceModel()).toBe('e2ee-glm-5-2-p');
    expect((JSON.parse as (text: unknown) => unknown)(localStorage.getItem('labcharts-venice-vision-models'))).toContain('z-ai-glm-5-3-flash');
    expect((JSON.parse as (text: unknown) => {id?: unknown; reasoning?: unknown}[])(localStorage.getItem('labcharts-venice-models')).map(model => model.id)).toEqual(expect.arrayContaining([
      'qwen3-vl-8b',
      'qwen3-vl-32b',
    ]));

    setPpqPrivateMode(true);
    setPpqModel('missing-private-model');
    (fetch as Mock<typeof realFetch>).mockResolvedValueOnce(jsonResponse({
      data: [
        { id: 'claude-sonnet-4.6', name: 'Claude', pricing: { input_per_1M_tokens: '3', output_per_1M_tokens: '15' } },
        { id: 'private/kimi-k2-6', name: 'Kimi K2.6 Private', pricing: { input_per_1M_tokens: '1.58', output_per_1M_tokens: '5.51' } },
        { id: 'private/glm-5-2', name: 'GLM 5.2 Private', pricing: { input_per_1M_tokens: '1.58', output_per_1M_tokens: '5.51' } },
      ],
    }));
    await fetchPpqModels('sk-ppq');
    expect(getPpqModel()).toBe('private/glm-5-2');
  });

  it('accepts newly API-listed PPQ private models without a local allowlist', async () => {
    setAIProvider('ppq');
    setPpqPrivateMode(true);
    setPpqModel('private/kimi-k3');
    (fetch as Mock<typeof realFetch>).mockResolvedValueOnce(jsonResponse({
      data: [
        { id: 'claude-sonnet-5', name: 'Claude Sonnet 5' },
        {
          id: 'private/kimi-k3',
          name: 'Kimi K3 (Private via TEE)',
          pricing: { input_per_1M_tokens: 4.22, output_per_1M_tokens: 21.1 },
        },
        {
          id: 'private/future-tee-model',
          name: 'Future TEE Model',
          pricing: { input_per_1M_tokens: 1.25, output_per_1M_tokens: 2.5 },
        },
      ],
    }));

    const models = await fetchPpqModels('sk-ppq');

    expect(models.map(model => model.id)).toEqual([
      'private/future-tee-model',
      'private/kimi-k3',
    ]);
    expect((JSON.parse as (text: unknown) => {id?: unknown; reasoning?: unknown}[])(localStorage.getItem('labcharts-ppq-private-models'))
      .map(model => model.id)).toEqual([
      'private/future-tee-model',
      'private/kimi-k3',
    ]);
    expect((JSON.parse as (text: unknown) => Record<string, {input?: unknown; output?: unknown}>)(localStorage.getItem('labcharts-ppq-pricing'))).toMatchObject({
      'private/future-tee-model': { input: 1.25, output: 2.5 },
      'private/kimi-k3': { input: 4.22, output: 21.1 },
    });
    expect((JSON.parse as (text: unknown) => unknown)(localStorage.getItem('labcharts-ppq-private-vision-models')))
      .toContain('private/kimi-k3');
    expect(getPpqModel()).toBe('private/kimi-k3');
    expect(isRecommendedModel('ppq', 'private/kimi-k3')).toBe(false);
    expect(isRecommendedModel('ppq', 'private/gpt-oss-120b')).toBe(false);
    expect(supportsVision()).toBe(true);
  });

  it('validates an explicit unsaved remote Custom API URL directly', async () => {
    setAIProvider('openrouter');
    setCustomApiUrl('http://localhost:11434/v1');
    (fetch as Mock<typeof realFetch>)
      .mockResolvedValueOnce(jsonResponse({ data: [{ id: 'model-a', name: 'Model A' }] }))
      .mockResolvedValueOnce(jsonResponse({ ok: true }));

    await expect(validateCustomApiKey('https://remote.example/v1', 'sk-custom')).resolves.toEqual({ valid: true });

    expect(fetch).toHaveBeenNthCalledWith(1, 'https://remote.example/v1/models', expect.objectContaining({
      credentials: 'omit',
      headers: { Authorization: 'Bearer sk-custom' },
    }));
    expect(fetch).toHaveBeenNthCalledWith(2, 'https://remote.example/v1/chat/completions', expect.objectContaining({
      method: 'POST',
      credentials: 'omit',
    }));
  });

  it('explains when a Custom API does not allow browser-based inference', async () => {
    (fetch as Mock<typeof realFetch>).mockRejectedValueOnce(new TypeError('Failed to fetch'));

    await expect(validateCustomApiKey('https://blocked.example/v1', 'sk-custom')).resolves.toEqual({
      valid: false,
      error: expect.stringContaining('may not support browser-based inference'),
    });
    expect(fetch).toHaveBeenCalledWith('https://blocked.example/v1/models', expect.objectContaining({
      credentials: 'omit',
    }));
    expect(fetch).not.toHaveBeenCalledWith('/api/proxy', expect.anything());
  });

  it('validates provider keys and reads balance endpoints defensively', async () => {
    (fetch as Mock<typeof realFetch>)
      .mockResolvedValueOnce(new Response('', { status: 401 }))
      .mockResolvedValueOnce(new Response('', { status: 429 }))
      .mockRejectedValueOnce(new TypeError('offline'));

    await expect(validateOpenRouterKey('bad')).resolves.toEqual({ valid: false, error: 'Invalid API key' });
    await expect(validatePpqKey('busy')).resolves.toEqual({ valid: true });
    await expect(validatePpqKey('offline')).resolves.toEqual({ valid: false, error: 'Cannot reach PPQ API: offline' });

    expect(await validateRoutstrKey('cashu:cashuA-token')).toEqual({ valid: true });
    expect(await validateRoutstrKey('sk-routstr')).toEqual({ valid: true });
    expect(await validateRoutstrKey('not-a-key')).toEqual({
      valid: false,
      error: 'Key should start with sk-... (session key) or cashu... (eCash token)',
    });

    updateKeyCache('labcharts-openrouter-key', 'sk-or');
    updateKeyCache('labcharts-venice-key', 'sk-venice');
    updateKeyCache('labcharts-ppq-key', 'sk-ppq');
    localStorage.setItem('labcharts-ppq-credit-id', 'credit-1');
    (fetch as Mock<typeof realFetch>)
      .mockResolvedValueOnce(jsonResponse({ data: { total_credits: 20, total_usage: 7 } }))
      .mockResolvedValueOnce(new Response('{}', { status: 200, headers: { 'x-venice-balance-diem': '12.5' } }))
      .mockResolvedValueOnce(jsonResponse({ balance: { usd: 4.25 } }));

    await expect(getOpenRouterBalance()).resolves.toEqual({ total: 20, used: 7, remaining: 13 });
    await expect(getVeniceBalance()).resolves.toEqual({ diem: 12.5, canConsume: true });
    await expect(getPpqBalance()).resolves.toEqual({ usd: 4.25 });
  });

  it('exchanges OpenRouter OAuth codes only with a matching tab state', async () => {
    await expect(exchangeOpenRouterCode('code-without-verifier', 'state')).rejects.toThrow('Missing PKCE verifier');

    sessionStorage.setItem('or_pkce_verifier', 'verifier-a');
    sessionStorage.setItem('or_oauth_state', 'state-a');
    await expect(exchangeOpenRouterCode('code-a', 'state-b')).rejects.toThrow('OAuth state mismatch');
    expect(sessionStorage.getItem('or_pkce_verifier')).toBeNull();
    expect(sessionStorage.getItem('or_oauth_state')).toBeNull();

    sessionStorage.setItem('or_pkce_verifier', 'verifier-b');
    sessionStorage.setItem('or_oauth_state', 'state-b');
    (fetch as Mock<typeof realFetch>).mockResolvedValueOnce(jsonResponse({ key: 'sk-new' }));

    await expect(exchangeOpenRouterCode('code-b', 'state-b')).resolves.toBe('sk-new');
    expect(fetch).toHaveBeenLastCalledWith('https://openrouter.ai/api/v1/auth/keys', expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({
        'Content-Type': 'application/json',
        'HTTP-Referer': 'https://getbased.test',
        'X-Title': 'getbased',
      }),
    }));
    expect((JSON.parse as (text: unknown) => Record<string, unknown>)((fetch as Mock<typeof realFetch>).mock.calls.at(-1)![1]!.body)).toEqual({
      code: 'code-b',
      code_verifier: 'verifier-b',
      code_challenge_method: 'S256',
    });
    expect(sessionStorage.getItem('or_pkce_verifier')).toBeNull();
    expect(sessionStorage.getItem('or_oauth_state')).toBeNull();

    sessionStorage.setItem('or_pkce_verifier', 'verifier-c');
    sessionStorage.setItem('or_oauth_state', `sha256:${sha256Base64Url('state-c')}`);
    (fetch as Mock<typeof realFetch>).mockResolvedValueOnce(jsonResponse({ key: 'sk-hashed' }));

    await expect(exchangeOpenRouterCode('code-c', 'state-c')).resolves.toBe('sk-hashed');
    expect((JSON.parse as (text: unknown) => Record<string, unknown>)((fetch as Mock<typeof realFetch>).mock.calls.at(-1)![1]!.body)).toEqual({
      code: 'code-c',
      code_verifier: 'verifier-c',
      code_challenge_method: 'S256',
    });
    expect(sessionStorage.getItem('or_pkce_verifier')).toBeNull();
    expect(sessionStorage.getItem('or_oauth_state')).toBeNull();
  });

  it('builds OpenAI-compatible chat bodies and surfaces provider balance failures', async () => {
    updateKeyCache('labcharts-openrouter-key', 'sk-or');
    setOpenRouterModel('openai/gpt-5.5');
    (fetch as Mock<typeof realFetch>).mockResolvedValueOnce(jsonResponse({
      choices: [{ message: { content: 'answer' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 11, completion_tokens: 13 },
    }));

    await expect(callOpenRouterAPI({
      system: 'system',
      messages: [{ role: 'user', content: 'hello' }],
      maxTokens: 42,
      webSearch: true,
      requestTimeoutMs: 50,
    })).resolves.toEqual({
      text: 'answer',
      usage: { inputTokens: 11, outputTokens: 13 },
      finishReason: 'stop',
      truncated: false,
    });

    const requestBody = (JSON.parse as (text: unknown) => Record<string, unknown>)((fetch as Mock<typeof realFetch>).mock.calls[0]![1]!.body);
    expect(requestBody).toMatchObject({
      model: 'openai/gpt-5.5',
      max_completion_tokens: 42,
      tools: [{ type: 'openrouter:web_search' }],
      messages: [
        { role: 'system', content: 'system' },
        { role: 'user', content: 'hello' },
      ],
    });
    expect(requestBody).not.toHaveProperty('plugins');
    expect(requestBody).not.toHaveProperty('max_tokens');

    (fetch as Mock<typeof realFetch>).mockResolvedValueOnce(jsonResponse({
      choices: [{ message: { content: '{"mealName":"Salad"}' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 7, completion_tokens: 4 },
    }));
    await expect(callOpenRouterAPI({
      messages: [{ role: 'user', content: 'analyze meal image' }],
      jsonMode: true,
      jsonSchema: {
        type: 'object',
        properties: { mealName: { type: 'string' } },
        required: ['mealName'],
        additionalProperties: false,
      },
      forceNonStream: true,
      requestTimeoutMs: 50,
    })).resolves.toMatchObject({ text: '{"mealName":"Salad"}' });
    const structuredBody = (JSON.parse as (text: unknown) => Record<string, unknown>)((fetch as Mock<typeof realFetch>).mock.calls.at(-1)![1]!.body);
    expect(structuredBody.provider).toEqual({ require_parameters: true });
    expect(structuredBody.response_format).toMatchObject({
      type: 'json_schema',
      json_schema: { strict: true },
    });

    const onStream = vi.fn();
    (fetch as Mock<typeof realFetch>).mockResolvedValueOnce(jsonResponse({
      choices: [{ message: { content: 'forced json' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 2, completion_tokens: 3 },
    }));
    await expect(callOpenRouterAPI({
      messages: [{ role: 'user', content: 'fallback' }],
      onStream,
      forceNonStream: true,
      requestTimeoutMs: 50,
    })).resolves.toEqual({
      text: 'forced json',
      usage: { inputTokens: 2, outputTokens: 3 },
      finishReason: 'stop',
      truncated: false,
    });
    const forcedBody = (JSON.parse as (text: unknown) => Record<string, unknown>)((fetch as Mock<typeof realFetch>).mock.calls.at(-1)![1]!.body);
    expect(forcedBody).not.toHaveProperty('stream');
    expect(forcedBody).not.toHaveProperty('stream_options');
    expect(onStream).not.toHaveBeenCalled();

    const showInsufficientBalanceDialog = vi.fn();
    configureApiRuntimeCallbacks({ showInsufficientBalanceDialog });
    (fetch as Mock<typeof realFetch>).mockResolvedValueOnce(new Response('{}', { status: 402 }));
    await expect(callOpenRouterAPI({
      messages: [{ role: 'user', content: 'hello again' }],
      requestTimeoutMs: 50,
    })).rejects.toMatchObject({ _modalShown: true });
    expect(showInsufficientBalanceDialog).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['anthropic/claude-opus-4.7', undefined, 'none'],
    ['anthropic/claude-opus-5.5', { mandatory: true, supported_efforts: ['medium', 'low'] }, 'low'],
  ] as const)('routes a streamed structured request for %s without unsupported sampling', async (model, reasoning, effort) => {
    updateKeyCache('labcharts-openrouter-key', 'sk-or');
    setOpenRouterModel(model);
    localStorage.setItem('labcharts-openrouter-models', JSON.stringify([{
      id: model, reasoning, supported_parameters: ['reasoning', 'max_tokens', 'response_format', 'structured_outputs'],
    }]));
    const mockFetch = fetch as Mock<typeof realFetch>;
    mockFetch.mockResolvedValueOnce(new Response([
      'data: {"choices":[{"delta":{"content":"{}"},"finish_reason":"stop"}]}',
      'data: {"choices":[],"usage":{"prompt_tokens":7,"completion_tokens":2}}',
      'data: [DONE]',
    ].join('\n\n') + '\n\n', { headers: { 'Content-Type': 'text/event-stream' } }));

    await expect(callOpenRouterAPI({
      messages: [{ role: 'user', content: 'Extract markers from this synthetic report' }],
      maxTokens: 16384,
      jsonMode: true,
      temperature: 0,
      reasoningEffort: 'none',
      onStream: vi.fn(),
    })).resolves.toMatchObject({ text: '{}', usage: { inputTokens: 7, outputTokens: 2 } });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const body = (JSON.parse as (text: unknown) => Record<string, unknown>)(mockFetch.mock.calls[0]![1]!.body);
    expect(body).toMatchObject({
      model,
      provider: { require_parameters: true },
      response_format: { type: 'json_schema', json_schema: { strict: true } },
      reasoning: { effort },
      stream: true,
    });
    expect(body).not.toHaveProperty('temperature');
    expect(body).not.toHaveProperty('stream_options');
  });

  it('retries an OpenRouter parameter-routing 404 without temperature and surfaces other 404s', async () => {
    updateKeyCache('labcharts-openrouter-key', 'sk-or');
    setOpenRouterModel('anthropic/claude-opus-4.7');
    const mockFetch = fetch as Mock<typeof realFetch>;
    const request = {
      messages: [{ role: 'user' as const, content: 'Extract markers from this synthetic report' }],
      jsonMode: true,
      temperature: 0,
    };
    mockFetch.mockResolvedValueOnce(jsonResponse({
      error: { message: 'No endpoints found that can handle the requested parameters.' },
    }, { status: 404 }));
    mockFetch.mockResolvedValueOnce(jsonResponse({
      choices: [{ message: { content: '{}' }, finish_reason: 'stop' }],
    }));

    await expect(callOpenRouterAPI(request)).resolves.toMatchObject({
      text: '{}', diagnostics: { temperatureControlFallback: true },
    });
    expect(mockFetch).toHaveBeenCalledTimes(2);
    const [initial, retry] = mockFetch.mock.calls
      .map(([, init]) => (JSON.parse as (text: unknown) => Record<string, unknown>)(init!.body));
    expect(initial).toHaveProperty('temperature', 0);
    expect(retry).not.toHaveProperty('temperature');
    expect(initial).toEqual({ ...retry, temperature: 0 });

    mockFetch.mockResolvedValueOnce(jsonResponse({
      error: { message: 'No endpoints found matching your data policy.' },
    }, { status: 404 }));
    await expect(callOpenRouterAPI(request)).rejects.toThrow('No endpoints found matching your data policy.');
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });

  it('respects mandatory OpenRouter reasoning metadata and stale-cache errors', async () => {
    updateKeyCache('labcharts-openrouter-key', 'sk-or');
    setOpenRouterModel('google/gemini-3.5-flash');
    localStorage.setItem('labcharts-openrouter-models', JSON.stringify([{
      id: 'google/gemini-3.5-flash',
      reasoning: {
        supported_efforts: ['high', 'medium', 'low', 'minimal'],
        mandatory: true,
      },
    }]));
    (fetch as Mock<typeof realFetch>).mockResolvedValueOnce(jsonResponse({
      choices: [{ message: { content: 'mandatory answer' }, finish_reason: 'stop' }],
    }));

    await expect(callOpenRouterAPI({
      messages: [{ role: 'user', content: 'focus' }],
      maxTokens: 500,
      reasoningEffort: 'none',
      requestTimeoutMs: 50,
    })).resolves.toMatchObject({ text: 'mandatory answer' });
    expect((JSON.parse as (text: unknown) => Record<string, unknown>)((fetch as Mock<typeof realFetch>).mock.calls.at(-1)![1]!.body).reasoning).toEqual({ effort: 'minimal' });

    localStorage.removeItem('labcharts-openrouter-models');
    (fetch as Mock<typeof realFetch>).mockResolvedValueOnce(jsonResponse({
      error: { message: 'Reasoning is mandatory for this endpoint and cannot be disabled.' },
    }, { status: 400 }));
    (fetch as Mock<typeof realFetch>).mockResolvedValueOnce(jsonResponse({
      choices: [{ message: { content: 'fallback answer' }, finish_reason: 'stop' }],
    }));

    await expect(callOpenRouterAPI({
      messages: [{ role: 'user', content: 'focus again' }],
      maxTokens: 500,
      reasoningEffort: 'none',
      requestTimeoutMs: 50,
    })).resolves.toMatchObject({
      text: 'fallback answer',
      diagnostics: { reasoningControlFallback: true },
    });
    const staleCacheBodies = (fetch as Mock<typeof realFetch>).mock.calls.slice(-2)
      .map(([, init]) => (JSON.parse as (text: unknown) => Record<string, unknown>)(init!.body));
    expect(staleCacheBodies[0]!.reasoning).toEqual({ effort: 'none' });
    expect(staleCacheBodies[1]).not.toHaveProperty('reasoning');
  });

  it('uses supported Chat Completions parameters for GPT-6.2/6.3 on a direct OpenAI connection', async () => {
    setCustomApiUrl('https://api.openai.com/v1');
    updateKeyCache('labcharts-custom-key', 'sk-custom');
    const request = { messages: [{ role: 'user', content: 'Hello' }], temperature: 0, reasoningEffort: 'none' };
    for (const modelId of ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.3-astra']) {
      (fetch as Mock<typeof realFetch>).mockClear();
      setCustomApiModel(modelId);
      await expect(callCustomAPI({ ...request, tools: [{
        type: 'function', function: { name: 'read_example', description: 'Read an example', parameters: { type: 'object', properties: {} } },
      }] })).rejects.toMatchObject({ code: 'ai_tools_unsupported' });
      expect(fetch).not.toHaveBeenCalled();

      (fetch as Mock<typeof realFetch>).mockResolvedValueOnce(jsonResponse({ choices: [{ message: { content: '{}' } }] }));
      await expect(callCustomAPI({ ...request, jsonMode: true })).resolves.toMatchObject({ text: '{}' });
      const [url, init] = (fetch as Mock<typeof realFetch>).mock.calls[0]!;
      expect(url).toBe('https://api.openai.com/v1/chat/completions');
      const body = JSON.parse(String(init!.body));
      expect(body).toMatchObject({ model: modelId, reasoning_effort: 'low', max_completion_tokens: 4096, response_format: { type: 'json_schema' } });
      expect(body).not.toHaveProperty('temperature');
    }
  });

  it('reports model capabilities across providers', () => {
    expect(needsMaxCompletionTokens('openai/gpt-6.3-astra')).toBe(true);
    expect(needsMaxCompletionTokens('gpt-6.3-astra')).toBe(true);
    expect(needsMaxCompletionTokens('openai/gpt-6.2-astra')).toBe(true);
    expect(needsMaxCompletionTokens('gpt-6.2-astra')).toBe(true);
    for (const provider of ['openrouter', 'routstr', 'ppq', 'custom', 'venice']) {
      const prefix = provider === 'venice' ? 'openai-' : provider === 'openrouter' ? 'openai/' : '';
      const astra = { id: prefix + (provider === 'venice' ? 'gpt-63-astra' : 'gpt-6.3-astra'), name: 'GPT-6.3 Astra', enabled: true };
      const oldAstra = { id: prefix + (provider === 'venice' ? 'gpt-62-astra' : 'gpt-6.2-astra'), name: 'GPT-6.2 Astra', enabled: true };
      const oldModels = ['sol', 'terra', 'luna'].map(tier => ({
        id: prefix + 'gpt-5.6-' + tier,
      }));
      expect(isRecommendedModel(provider, astra.id)).toBe(true);
      expect(isRecommendedModel(provider, oldAstra.id)).toBe(false);
      for (const model of oldModels) expect(isRecommendedModel(provider, model.id)).toBe(false);
      expect(selectLatestRecommendedModels(provider, [
        ...oldModels, oldAstra, { id: prefix + 'gpt-5.4' }, astra,
      ])).toEqual([astra]);
    }
    for (const provider of ['routstr', 'ppq', 'custom']) {
      expect(isRecommendedModel(provider, 'openai/gpt-6.3-astra')).toBe(true);
      expect(isRecommendedModel(provider, 'openai/gpt-6.2-astra')).toBe(false);
      expect(isRecommendedModel(provider, 'openai/gpt-6.2-sol')).toBe(true);
    }
    expect(needsMaxCompletionTokens('openai/gpt-5.4')).toBe(true);
    expect(needsMaxCompletionTokens('o3-mini')).toBe(true);
    expect(needsMaxCompletionTokens('anthropic/claude-sonnet-4.6')).toBe(false);

    expect(isRecommendedModel('openrouter', 'anthropic/claude-fable-5.2')).toBe(true);
    expect(isRecommendedModel('openrouter', 'anthropic/claude-fable-5')).toBe(false);
    expect(isRecommendedModel('openrouter', 'anthropic/claude-sonnet-5.6')).toBe(true);
    expect(isRecommendedModel('openrouter', 'anthropic/claude-sonnet-5.5')).toBe(false);
    expect(isRecommendedModel('openrouter', 'anthropic/claude-sonnet-5')).toBe(false);
    expect(isRecommendedModel('openrouter', 'anthropic/claude-sonnet-4.6')).toBe(true);
    expect(isRecommendedModel('openrouter', 'anthropic/claude-opus-5.6')).toBe(true);
    expect(isRecommendedModel('openrouter', 'anthropic/claude-opus-5.5')).toBe(false);
    expect(isRecommendedModel('openrouter', 'anthropic/claude-opus-4.8')).toBe(false);
    expect(isRecommendedModel('openrouter', 'openai/gpt-6.2-sol')).toBe(true);
    expect(isRecommendedModel('openrouter', 'openai/gpt-5.6-terra')).toBe(false);
    expect(isRecommendedModel('openrouter', 'openai/gpt-5.6-luna')).toBe(false);
    expect(isRecommendedModel('openrouter', 'openai/gpt-5.5')).toBe(false);
    expect(isRecommendedModel('openrouter', 'google/gemini-3.5-flash')).toBe(false);
    expect(isRecommendedModel('openrouter', 'z-ai/glm-5.3-flash')).toBe(true);
    expect(isRecommendedModel('openrouter', 'z-ai/glm-5.3')).toBe(false);
    expect(isRecommendedModel('openrouter', 'google/gemini-3.6-flash')).toBe(false);
    expect(isRecommendedModel('openrouter', 'google/gemini-3.7-flash')).toBe(false);
    expect(isRecommendedModel('openrouter', 'google/gemini-4-neon')).toBe(true);
    expect(isRecommendedModel('openrouter', 'google/gemini-4-neon:batch')).toBe(true);
    expect(isRecommendedModel('openrouter', 'google/gemini-4-neon-cyber')).toBe(false);
    expect(isRecommendedModel('openrouter', 'z-ai/glm-5.2')).toBe(false);
    expect(isRecommendedModel('openrouter', 'moonshotai/kimi-k2.7-code')).toBe(false);
    expect(isRecommendedModel('openrouter', 'moonshotai/kimi-k2.6')).toBe(false);
    expect(isRecommendedModel('openrouter', 'moonshotai/kimi-k3')).toBe(true);
    expect(isRecommendedModel('openrouter', 'google/gemini-3.1-pro')).toBe(false);
    expect(isRecommendedModel('venice', 'claude-fable-5-2')).toBe(true);
    expect(isRecommendedModel('venice', 'claude-fable-5')).toBe(false);
    expect(isRecommendedModel('venice', 'claude-sonnet-5-6')).toBe(true);
    expect(isRecommendedModel('venice', 'claude-sonnet-5-5')).toBe(false);
    expect(isRecommendedModel('venice', 'claude-sonnet-5')).toBe(false);
    expect(isRecommendedModel('venice', 'claude-opus-5-6')).toBe(true);
    expect(isRecommendedModel('venice', 'claude-opus-5-5')).toBe(false);
    expect(isRecommendedModel('venice', 'claude-opus-5-5-fast')).toBe(false);
    expect(isRecommendedModel('venice', 'claude-opus-4-8')).toBe(false);
    expect(isRecommendedModel('venice', 'openai-gpt-55')).toBe(false);
    expect(isRecommendedModel('venice', 'openai-gpt-56-sol')).toBe(false);
    expect(isRecommendedModel('venice', 'openai-gpt-56-terra')).toBe(false);
    expect(isRecommendedModel('venice', 'openai-gpt-56-luna')).toBe(false);
    expect(isRecommendedModel('venice', 'openai-gpt-6.2-sol')).toBe(true);
    expect(isRecommendedModel('venice', 'openai-gpt-51')).toBe(false);
    expect(isRecommendedModel('venice', 'gemini-3-5-flash')).toBe(false);
    expect(isRecommendedModel('venice', 'z-ai-glm-5-3-flash')).toBe(true);
    expect(isRecommendedModel('venice', 'z-ai-glm-5-3')).toBe(false);
    expect(isRecommendedModel('venice', 'gemini-3-7-flash')).toBe(false);
    expect(isRecommendedModel('venice', 'gemini-4-neon')).toBe(true);
    expect(isRecommendedModel('venice', 'gemini-4-neon-cyber')).toBe(false);
    expect(isRecommendedModel('venice', 'zai-org-glm-5-2')).toBe(false);
    expect(isRecommendedModel('venice', 'kimi-k2-7-code')).toBe(false);
    expect(isRecommendedModel('venice', 'kimi-k2-6')).toBe(false);
    expect(isRecommendedModel('venice', 'kimi-k3')).toBe(true);
    expect(isRecommendedModel('venice', 'e2ee-qwen3-5-122b')).toBe(true);
    expect(isRecommendedModel('venice', 'e2ee-glm-5-3-flash-p')).toBe(true);
    expect(isRecommendedModel('venice', 'e2ee-glm-5-2-p')).toBe(false);
    expect(isRecommendedModel('routstr', 'claude-fable-5.2')).toBe(true);
    expect(isRecommendedModel('routstr', 'anthropic/claude-fable-5.2')).toBe(true);
    expect(isRecommendedModel('routstr', 'claude-fable-5')).toBe(false);
    expect(isRecommendedModel('routstr', 'claude-sonnet-5.6')).toBe(true);
    expect(isRecommendedModel('routstr', 'claude-sonnet-5-6')).toBe(true);
    expect(isRecommendedModel('routstr', 'claude-sonnet-5.5')).toBe(false);
    expect(isRecommendedModel('routstr', 'claude-sonnet-5')).toBe(false);
    expect(isRecommendedModel('routstr', 'claude-sonnet-4.6')).toBe(true);
    expect(isRecommendedModel('routstr', 'claude-opus-5.6')).toBe(true);
    expect(isRecommendedModel('routstr', 'claude-opus-5-6')).toBe(true);
    expect(isRecommendedModel('routstr', 'claude-opus-5.5')).toBe(false);
    expect(isRecommendedModel('routstr', 'claude-opus-4.8')).toBe(false);
    expect(isRecommendedModel('routstr', 'x-ai/grok-4.3')).toBe(true);
    expect(isRecommendedModel('routstr', 'z-ai/glm-5.3-flash')).toBe(true);
    expect(isRecommendedModel('routstr', 'glm-5.3-flash')).toBe(true);
    expect(isRecommendedModel('routstr', 'glm-5.3')).toBe(false);
    expect(isRecommendedModel('routstr', 'z-ai/glm-5.2')).toBe(false);
    expect(isRecommendedModel('routstr', 'tinfoil-glm-5-3-flash')).toBe(true);
    expect(isRecommendedModel('routstr', 'tinfoil-glm-5-2')).toBe(false);
    expect(isRecommendedModel('routstr', 'moonshotai/kimi-k3')).toBe(true);
    expect(isRecommendedModel('routstr', 'google/gemini-3.7-flash')).toBe(false);
    expect(isRecommendedModel('routstr', 'gemini-4-neon')).toBe(true);
    expect(isRecommendedModel('routstr', 'google/gemini-4-neon')).toBe(true);
    expect(isRecommendedModel('routstr', 'google/gemini-4-neon-cyber')).toBe(false);
    expect(isRecommendedModel('routstr', 'z-ai/glm-5.3')).toBe(false);
    expect(isRecommendedModel('routstr', 'moonshotai/kimi-k2.7-code')).toBe(false);
    expect(isRecommendedModel('routstr', 'moonshotai/kimi-k2.6')).toBe(false);
    expect(isRecommendedModel('ppq', 'claude-fable-5.2')).toBe(true);
    expect(isRecommendedModel('ppq', 'anthropic/claude-fable-5.2')).toBe(true);
    expect(isRecommendedModel('ppq', 'claude-fable-5')).toBe(false);
    expect(isRecommendedModel('ppq', 'anthropic/claude-sonnet-5.6')).toBe(true);
    expect(isRecommendedModel('ppq', 'claude-sonnet-5.6')).toBe(true);
    expect(isRecommendedModel('ppq', 'anthropic/claude-sonnet-5.5')).toBe(false);
    expect(isRecommendedModel('ppq', 'claude-sonnet-5')).toBe(false);
    expect(isRecommendedModel('ppq', 'anthropic/claude-opus-5.6')).toBe(true);
    expect(isRecommendedModel('ppq', 'claude-opus-5.6')).toBe(true);
    expect(isRecommendedModel('ppq', 'anthropic/claude-opus-5.5')).toBe(false);
    expect(isRecommendedModel('ppq', 'claude-opus-5.5')).toBe(false);
    expect(isRecommendedModel('ppq', 'claude-opus-4.8')).toBe(false);
    expect(isRecommendedModel('ppq', 'x-ai/grok-4.3')).toBe(true);
    expect(isRecommendedModel('ppq', 'google/gemini-3.5-flash')).toBe(false);
    expect(isRecommendedModel('ppq', 'z-ai/glm-5.3-flash')).toBe(true);
    expect(isRecommendedModel('ppq', 'glm-5.3-flash')).toBe(true);
    expect(isRecommendedModel('ppq', 'glm-5.3')).toBe(false);
    expect(isRecommendedModel('ppq', 'z-ai/glm-5.2')).toBe(false);
    expect(isRecommendedModel('ppq', 'private/glm-5-3')).toBe(true);
    expect(isRecommendedModel('ppq', 'private/glm-5-2')).toBe(false);
    expect(isRecommendedModel('ppq', 'google/gemini-3.7-flash')).toBe(false);
    expect(isRecommendedModel('ppq', 'gemini-4-neon')).toBe(true);
    expect(isRecommendedModel('ppq', 'google/gemini-4-neon')).toBe(true);
    expect(isRecommendedModel('ppq', 'gemini-4-neon-cyber')).toBe(false);
    expect(isRecommendedModel('ppq', 'z-ai/glm-5.3')).toBe(false);
    expect(isRecommendedModel('ppq', 'moonshotai/kimi-k2.7-code')).toBe(false);
    expect(isRecommendedModel('ppq', 'moonshotai/kimi-k2.6')).toBe(false);
    expect(isRecommendedModel('ppq', 'moonshotai/kimi-k3')).toBe(true);
    expect(isRecommendedModel('ppq', 'gemini-3-flash-preview')).toBe(false);
    expect(isRecommendedModel('custom', 'claude-fable-5-2')).toBe(true);
    expect(isRecommendedModel('custom', 'anthropic/claude-fable-5.2')).toBe(true);
    expect(isRecommendedModel('custom', 'claude-fable-5')).toBe(false);
    expect(isRecommendedModel('custom', 'claude-sonnet-5.6')).toBe(true);
    expect(isRecommendedModel('custom', 'claude-sonnet-5-6')).toBe(true);
    expect(isRecommendedModel('custom', 'claude-sonnet-5.5')).toBe(false);
    expect(isRecommendedModel('custom', 'claude-sonnet-5')).toBe(false);
    expect(isRecommendedModel('custom', 'anthropic/claude-opus-5.6')).toBe(true);
    expect(isRecommendedModel('custom', 'claude-opus-5-6')).toBe(true);
    expect(isRecommendedModel('custom', 'anthropic/claude-opus-5.5')).toBe(false);
    expect(isRecommendedModel('custom', 'anthropic/claude-opus-4.8')).toBe(false);
    expect(isRecommendedModel('custom', 'gemini-3.5-flash')).toBe(false);
    expect(isRecommendedModel('custom', 'z-ai/glm-5.3-flash')).toBe(true);
    expect(isRecommendedModel('custom', 'glm-5.3-flash')).toBe(true);
    expect(isRecommendedModel('custom', 'z-ai/glm-5.3')).toBe(false);
    expect(isRecommendedModel('custom', 'z-ai/glm-5.2')).toBe(false);
    expect(isRecommendedModel('custom', 'gemini-3.7-flash')).toBe(false);
    expect(isRecommendedModel('custom', 'gemini-4-neon')).toBe(true);
    expect(isRecommendedModel('custom', 'google/gemini-4-neon')).toBe(true);
    expect(isRecommendedModel('custom', 'gemini-4-neon-cyber')).toBe(false);
    expect(isRecommendedModel('custom', 'moonshotai/kimi-k2.7-code')).toBe(false);
    expect(isRecommendedModel('custom', 'moonshotai/kimi-k2.6')).toBe(false);
    expect(isRecommendedModel('custom', 'moonshotai/kimi-k3')).toBe(true);
    expect(isRecommendedModel('ollama', 'qwen3-vl:8b')).toBe(true);
    expect(isRecommendedModel('ollama', 'llava:13b')).toBe(false);
    expect(selectLatestRecommendedModels('venice', [
      { id: 'openai-gpt-54', name: 'GPT-5.4' },
      { id: 'openai-gpt-55', name: 'GPT-5.5' },
      { id: 'openai-gpt-6-astra', name: 'GPT-6 Astra' },
      { id: 'openai-gpt-62-astra', name: 'GPT-6.2 Astra' },
      { id: 'openai-gpt-63-astra', name: 'GPT-6.3 Astra' },
      { id: 'openai-gpt-56-luna:batch', name: 'GPT-5.6 Luna batch' },
      { id: 'openai-gpt-56-luna', name: 'GPT-5.6 Luna' },
      { id: 'openai-gpt-56-sol', name: 'GPT-5.6 Sol' },
      { id: 'openai-gpt-56-terra', name: 'GPT-5.6 Terra' },
    ])).toEqual([
      { id: 'openai-gpt-63-astra', name: 'GPT-6.3 Astra' },
    ]);
    expect(selectLatestRecommendedModels('openrouter', [
      { id: 'anthropic/claude-fable-5', name: 'Claude Fable 5' },
      { id: 'anthropic/claude-fable-5.2', name: 'Claude Fable 5.2' },
      { id: 'google/gemini-4-argon', name: 'Gemini 4 Argon' },
      { id: 'google/gemini-3.5-flash', name: 'Gemini 3.5 Flash' },
      { id: 'google/gemini-3.6-flash', name: 'Gemini 3.6 Flash' },
      { id: 'google/gemini-3.7-flash', name: 'Gemini 3.7 Flash' },
      { id: 'google/gemini-4-neon:batch', name: 'Gemini 4 Neon batch' },
      { id: 'google/gemini-4-neon', name: 'Gemini 4 Neon' },
      { id: 'z-ai/glm-5.2', name: 'GLM 5.2' },
      { id: 'z-ai/glm-5.3-flash', name: 'GLM 5.3 Flash' },
      { id: 'z-ai/glm-5.4', name: 'GLM 5.4' },
    ])).toEqual([
      { id: 'anthropic/claude-fable-5.2', name: 'Claude Fable 5.2' },
      { id: 'google/gemini-4-neon', name: 'Gemini 4 Neon' },
      { id: 'z-ai/glm-5.4', name: 'GLM 5.4' },
    ]);
    expect(selectLatestRecommendedModels('openrouter', [
      { id: 'moonshotai/kimi-k3-fastapi', name: 'Kimi K3 FastAPI' },
      { id: 'moonshotai/kimi-k3', name: 'Kimi K3' },
    ])).toEqual([
      { id: 'moonshotai/kimi-k3', name: 'Kimi K3' },
    ]);
    expect(selectLatestModelFamilies([
      { id: 'anthropic/claude-sonnet-4.6', name: 'Sonnet 4.6' },
      { id: 'anthropic/claude-sonnet-5', name: 'Sonnet 5' },
      { id: 'google/gemini-2.5-flash', name: 'Gemini 2.5 Flash' },
      { id: 'google/gemini-3.7-flash', name: 'Gemini 3.7 Flash' },
      { id: 'google/gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' },
      { id: 'moonshotai/kimi-k2.7-code', name: 'Kimi K2.7' },
      { id: 'moonshotai/kimi-k3', name: 'Kimi K3' },
      { id: 'community/llava-food', name: 'LLaVA Food' },
    ])).toEqual([
      { id: 'anthropic/claude-sonnet-5', name: 'Sonnet 5' },
      { id: 'google/gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' },
      { id: 'moonshotai/kimi-k3', name: 'Kimi K3' },
      { id: 'community/llava-food', name: 'LLaVA Food' },
    ]);
    expect(selectLatestModelFamilies([
      { id: 'qwen/qwen3.6-27b', name: 'Qwen3.6 27B' },
      { id: 'qwen/qwen3.8-27b', name: 'Qwen3.8 27B' },
      { id: 'qwen/qwen3.5-35b-a3b', name: 'Qwen3.5 35B-A3B' },
      { id: 'qwen/qwen3.6-35b-a3b', name: 'Qwen3.6 35B-A3B' },
    ])).toEqual([
      { id: 'qwen/qwen3.8-27b', name: 'Qwen3.8 27B' },
      { id: 'qwen/qwen3.6-35b-a3b', name: 'Qwen3.6 35B-A3B' },
    ]);

    setAIProvider('openrouter');
    setOpenRouterModel('anthropic/claude-sonnet-4.6:2026-01-01');
    localStorage.setItem('labcharts-openrouter-vision-models', JSON.stringify(['anthropic/claude-sonnet-4.6']));
    expect(supportsWebSearch()).toBe(true);
    expect(supportsAutoWebSearch()).toBe(true);
    expect(supportsVision()).toBe(true);

    setAIProvider('venice');
    setVeniceModel('venice-no-search');
    setVeniceE2EE(false);
    localStorage.setItem('labcharts-venice-models', JSON.stringify([
      { id: 'venice-no-search', model_spec: { capabilities: { supportsWebSearch: false } } },
      { id: 'venice-with-search', model_spec: { capabilities: { supportsWebSearch: true } } },
    ]));
    expect(supportsWebSearch()).toBe(false);
    expect(supportsAutoWebSearch()).toBe(false);
    setVeniceModel('venice-with-search');
    expect(supportsWebSearch()).toBe(true);
    expect(supportsAutoWebSearch()).toBe(true);
    setVeniceModel('e2ee-qwen3-5-122b');
    setVeniceE2EE(true);
    localStorage.setItem('labcharts-venice-e2ee-models', JSON.stringify([{ id: 'e2ee-qwen3-5-122b' }]));
    expect(supportsWebSearch()).toBe(false);
    expect(supportsAutoWebSearch()).toBe(false);
    expect(supportsVision()).toBe(false);

    setAIProvider('routstr');
    setRoutstrModel('grok-4-20260101');
    localStorage.setItem('labcharts-routstr-vision-models', JSON.stringify(['grok-4']));
    expect(supportsWebSearch()).toBe(false);
    expect(supportsAutoWebSearch()).toBe(false);
    expect(supportsVision()).toBe(true);

    setAIProvider('ppq');
    setPpqModel('perplexity/sonar');
    localStorage.setItem('labcharts-ppq-vision-models', 'not-json');
    expect(supportsWebSearch()).toBe(true);
    expect(supportsAutoWebSearch()).toBe(false);
    expect(supportsVision()).toBe(false);

    setAIProvider('custom');
    setCustomApiUrl('http://localhost:11434/v1');
    setCustomApiModel('local-vision');
    expect(supportsWebSearch()).toBe(false);
    expect(supportsAutoWebSearch()).toBe(false);
    expect(supportsVision()).toBe(true);
  });
});
