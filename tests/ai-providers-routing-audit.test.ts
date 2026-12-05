// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  callClaudeAPI,
  clearVeniceE2EESession,
  exchangeOpenRouterCode,
  fetchCustomApiModels,
  fetchOpenRouterModelPricing,
  fetchOpenRouterModels,
  fetchVeniceModels,
  getAIProvider,
  getCustomApiModel,
  getOllamaConfig,
  getOllamaPIIApiKey,
  getOllamaPIIUrl,
  getOpenRouterBalance,
  getOpenRouterKey,
  getVeniceBalance,
  getVeniceKey,
  getVeniceModel,
  hasPendingOpenRouterOAuthSession,
  rememberOpenRouterOAuthPreviousProvider,
  saveCustomApiConnection,
  saveOllamaConfig,
  saveOllamaPIIApiKey,
  saveOllamaPIIConnection,
  saveOpenRouterKey,
  saveVeniceKey,
  setAIProvider,
  setAIPaused,
  setCustomApiModel,
  setCustomApiUrl,
  setOllamaPIIUrl,
  setVeniceE2EE,
  setVeniceModel,
  supportsVision,
  validateCustomApiKey,
  validateOpenRouterKey,
  validateVeniceKey,
} from '../js/api.js';
import { callCustomAPI } from '../js/api-custom.js';
import { callOpenAICompatibleLocalAPI } from '../js/api-local.js';
import { callOpenAICompatibleAPI } from '../js/api-openai-compatible.js';
import { configureApiProviderStorageRuntimeDeps } from '../js/api-provider-storage-runtime.js';
import { fetchWithRetry, parseRetryAfterMs, readWithStallTimeout } from '../js/api-transport.js';
import { callVeniceAPI } from '../js/api-venice.js';
import { assistantFeatureSupports } from '../js/ai-feature-routing.js';
import { configureAppExtension } from '../js/app-extension-runtime.js';
import { clearKeyCache, updateKeyCache } from '../js/crypto-key-cache.js';
import { createCustomSettingsController } from '../js/custom-settings-controller.js';
import type { CustomSettingsServices } from '../js/custom-settings-controller.js';
import type { CustomSettingsView } from '../js/custom-settings-contract.js';
import {
  AI_TRANSPARENCY_KEY,
  AI_TRANSPARENCY_VERSION,
  CLOUD_AI_CONSENT_KEY,
  CLOUD_AI_CONSENT_VERSION,
  withdrawAITransparencyAcknowledgement,
  withdrawCloudAIConsent,
} from '../js/cloud-ai-consent.js';
import { clearLocalAiDiscovery } from '../js/local-ai-discovery.js';
import * as localAiLifecycle from '../js/local-ai-lifecycle.js';
import {
  discoverLMStudioProvider,
  inferWithLMStudioNativeProvider,
  loadLMStudioModelWithContext,
  unloadLMStudioModel,
} from '../js/local-ai-provider-lmstudio.js';
import {
  discoverOllamaProvider,
  inferWithOllamaNativeProvider,
  unloadOllamaModel,
} from '../js/local-ai-provider-ollama.js';
import { discoverOpenAICompatibleProvider } from '../js/local-ai-provider-openai-compatible.js';
import { getLocalAiExecutionLocation } from '../js/local-ai-provider-shared.js';
import {
  configureProviderPanelDeps,
  handleRemoveOpenRouterKey,
  handleRemoveVeniceKey,
  switchAIProvider,
} from '../js/provider-panels.js';
import { testPIIOllamaConnection } from '../js/provider-local-ai-controls.js';
import { normalizeCustomApiBaseUrl } from '../js/url-safety.js';
import { AIToolsUnsupportedError } from '../shared/ai-tool-protocol.js';

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function jsonResponse(body: unknown, init: ResponseInit = {}) {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
}

const originalFetch = globalThis.fetch;
let restoreStorageRuntime: ReturnType<typeof configureApiProviderStorageRuntimeDeps> | null = null;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  clearKeyCache();
  clearLocalAiDiscovery();
  localAiLifecycle.clearLocalAiRuntimeUse();
  withdrawCloudAIConsent();
  withdrawAITransparencyAcknowledgement();
  configureAppExtension(null);
  restoreStorageRuntime = configureApiProviderStorageRuntimeDeps({
    encryptedSetItem: vi.fn(async () => {}),
  });
  globalThis.fetch = vi.fn() as unknown as typeof fetch;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  globalThis.fetch = originalFetch;
  if (restoreStorageRuntime) {
    configureApiProviderStorageRuntimeDeps(restoreStorageRuntime);
    restoreStorageRuntime = null;
  }
  configureAppExtension(null);
  withdrawCloudAIConsent();
  withdrawAITransparencyAcknowledgement();
  localStorage.clear();
  sessionStorage.clear();
  clearKeyCache();
  clearLocalAiDiscovery();
  localAiLifecycle.clearLocalAiRuntimeUse();
  document.body.replaceChildren();
});

describe('P1-1: getLocalAiExecutionLocation IPv6 and hostname classification', () => {
  it('classifies public hostnames starting with fc/fd/fe8-feb as remote, while classifying ULA/link-local IPv6 literals as lan', () => {
    expect(getLocalAiExecutionLocation('https://fd-proxy.example.com:11434')).toBe('remote');
    expect(getLocalAiExecutionLocation('https://february.ai/v1')).toBe('remote');
    expect(getLocalAiExecutionLocation('https://fc-gateway.example.org')).toBe('remote');
    expect(getLocalAiExecutionLocation('http://[fd00::1]:11434')).toBe('lan');
    expect(getLocalAiExecutionLocation('http://[fc12:3456::1]:11434')).toBe('lan');
    expect(getLocalAiExecutionLocation('http://[fe80::1]:11434')).toBe('lan');
    expect(getLocalAiExecutionLocation('http://[febf::1]:11434')).toBe('lan');
    expect(getLocalAiExecutionLocation('http://[2001:db8::1]:11434')).toBe('remote');
    expect(getLocalAiExecutionLocation('http://[::1]:11434')).toBe('local');
    expect(getLocalAiExecutionLocation('http://192.168.1.42:11434')).toBe('lan');
    expect(getLocalAiExecutionLocation('http://localhost:11434', 'qwen3:cloud')).toBe('cloud');
  });
});

describe('P1-2: Custom API & Local AI base URL validation and redirect: error', () => {
  it('validates and normalizes Custom API base URLs across controller, adapter, and storage', async () => {
    expect(normalizeCustomApiBaseUrl('/api/v1').error).toBeTruthy();
    expect(normalizeCustomApiBaseUrl('javascript:alert(1)').error).toBeTruthy();
    expect(normalizeCustomApiBaseUrl('file:///etc/passwd').error).toBeTruthy();
    expect(normalizeCustomApiBaseUrl('https://user:pass@api.example.com/v1').error).toBeTruthy();
    expect(normalizeCustomApiBaseUrl('https://user@api.example.com/v1').error).toBeTruthy();
    expect(normalizeCustomApiBaseUrl(' https://api.example.com/v1/?foo=1#bar ')).toEqual({
      url: 'https://api.example.com/v1',
    });

    const controller = createCustomSettingsController();
    const setSaveState = vi.fn();
    const validate = vi.fn(async () => ({ valid: true }));
    const view: CustomSettingsView = {
      isCurrent: () => true,
      readConnection: () => ({ url: 'https://user:secret@evil.test/v1', key: 'sk-test' }),
      setConnection: vi.fn(),
      readManualModel: () => '',
      clearPrivateFields: vi.fn(),
      getModels: () => ({ selectedModel: '', modelDisplay: '', groups: [], pricing: { text: '', tone: 'secondary' } }),
      setModels: vi.fn(),
      refresh: vi.fn(),
      setSaveState,
    };
    const services: CustomSettingsServices = {
      provider: () => 'custom',
      url: () => '',
      key: () => '',
      validate,
      activate: vi.fn(async () => true),
      persist: vi.fn(async () => {}),
      load: vi.fn(async () => {}),
      snapshot: () => ({ connected: false, models: view.getModels() }),
      notify: vi.fn(),
    };
    await controller.save(view, services);
    expect(validate).not.toHaveBeenCalled();
    expect(setSaveState.mock.calls.at(-1)![0].tone).toBe('danger');

    await expect(validateCustomApiKey('/relative/path', 'sk-test')).resolves.toMatchObject({ valid: false });
    await expect(validateCustomApiKey('http://api.example.com/v1', 'sk-test')).resolves.toMatchObject({ valid: false });
    await expect(fetchCustomApiModels('javascript:alert(1)', 'sk-test')).resolves.toEqual([]);
    await expect(saveCustomApiConnection('https://user:pass@api.example/v1', 'sk-test')).rejects.toThrow(/credentials/i);
    await expect(saveCustomApiConnection('http://api.example.com/v1', 'sk-test')).rejects.toThrow(/https:\/\//i);
    expect(globalThis.fetch).not.toHaveBeenCalled();

    // Loopback http:// stays allowed for local OpenAI-compatible proxies.
    expect(normalizeCustomApiBaseUrl('http://localhost:9999/v1')).toEqual({ url: 'http://localhost:9999/v1' });
    expect(normalizeCustomApiBaseUrl('http://127.0.0.1:8080/v1')).toEqual({ url: 'http://127.0.0.1:8080/v1' });
    expect(normalizeCustomApiBaseUrl('http://[::1]:8080/v1')).toEqual({ url: 'http://[::1]:8080/v1' });

    localStorage.setItem('labcharts-custom-url', 'javascript:alert(1)');
    updateKeyCache('labcharts-custom-key', 'sk-test');
    await expect(callCustomAPI({ messages: [{ role: 'user', content: 'hi' }] })).rejects.toThrow(/https:\/\/ or http:\/\//i);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('rejects embedded credentials in Local AI URLs during PII connection test', async () => {
    const input = document.createElement('input');
    input.id = 'pii-local-url-input';
    input.value = 'http://admin:secret@localhost:11434';
    const dot = document.createElement('span');
    dot.id = 'pii-local-dot';
    const text = document.createElement('span');
    text.id = 'pii-local-status-text';
    document.body.append(input, dot, text);

    await testPIIOllamaConnection();
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(text.textContent).toMatch(/credentials/i);
    expect(dot.classList.contains('disconnected')).toBe(true);
  });

  it('sets redirect: error on Custom API and Local AI adapter fetches', async () => {
    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock.mockImplementation(async () => jsonResponse({ data: [], models: [], message: { content: 'ok' }, output: [{ type: 'message', content: 'ok' }] }));

    await validateCustomApiKey('https://custom.example/v1', 'sk-test');
    expect(fetchMock).toHaveBeenNthCalledWith(1, 'https://custom.example/v1/models', expect.objectContaining({ redirect: 'error' }));
    expect(fetchMock).toHaveBeenNthCalledWith(2, 'https://custom.example/v1/chat/completions', expect.objectContaining({ redirect: 'error' }));

    fetchMock.mockClear();
    await discoverOllamaProvider({ baseUrl: 'http://localhost:11434', apiKey: 'k' });
    for (const call of fetchMock.mock.calls) {
      expect(call[1]).toMatchObject({ redirect: 'error' });
    }
    fetchMock.mockClear();
    await inferWithOllamaNativeProvider({
      config: { url: 'http://localhost:11434', apiKey: 'k' },
      model: 'llama3.2',
      opts: { messages: [{ role: 'user', content: 'hi' }] },
    });
    await unloadOllamaModel({ baseUrl: 'http://localhost:11434', apiKey: 'k', model: 'llama3.2' });
    for (const call of fetchMock.mock.calls) {
      expect(call[1]).toMatchObject({ redirect: 'error' });
    }

    fetchMock.mockClear();
    await discoverLMStudioProvider({ baseUrl: 'http://localhost:1234', apiKey: 'k' });
    await inferWithLMStudioNativeProvider({
      config: { url: 'http://localhost:1234', apiKey: 'k' },
      model: 'qwen',
      opts: { messages: [{ role: 'user', content: 'hi' }] },
      plan: { maxTokens: 64 },
      contextLength: 4096,
    });
    await loadLMStudioModelWithContext({ baseUrl: 'http://localhost:1234', apiKey: 'k', model: 'qwen', contextLength: 8192 });
    await unloadLMStudioModel({ baseUrl: 'http://localhost:1234', apiKey: 'k', model: 'qwen' });
    for (const call of fetchMock.mock.calls) {
      expect(call[1]).toMatchObject({ redirect: 'error' });
    }

    fetchMock.mockClear();
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: [{ id: 'm1', owned_by: 'unsloth-studio' }] }))
      .mockResolvedValueOnce(jsonResponse({ active_model: 'm1' }));
    await discoverOpenAICompatibleProvider({ baseUrl: 'http://localhost:8888', apiKey: 'k' });
    for (const call of fetchMock.mock.calls) {
      expect(call[1]).toMatchObject({ redirect: 'error' });
    }
  });
});

describe('P1-3: api.ts clearVeniceE2EESession delegates to loaded api-venice and clears window globals', () => {
  it('clears window._veniceE2EE and window._veniceAttestation even after api-venice is loaded via api.ts', async () => {
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(new Response('', { status: 200 }));
    updateKeyCache('labcharts-venice-key', 'sk-venice');
    await getVeniceBalance(); // loads api-venice.js through loadVeniceApi()

    const clearSession = vi.fn();
    const w = window as unknown as { _veniceE2EE?: { clearSession: () => void }; _veniceAttestation?: unknown };
    w._veniceE2EE = { clearSession };
    w._veniceAttestation = { verified: true };

    expect(clearVeniceE2EESession()).toBe(true);
    expect(clearSession).toHaveBeenCalledTimes(1);
    expect(w._veniceE2EE).toBeUndefined();
    expect(w._veniceAttestation).toBeNull();
  });
});

describe('P1-4: Origin-bound PII Ollama API key and atomic connection save', () => {
  it('binds saved PII API key to its origin and clears legacy unbound keys on origin change', async () => {
    setOllamaPIIUrl('http://host-a.local:11434');
    await saveOllamaPIIApiKey('secret-host-a');
    expect(getOllamaPIIApiKey()).toBe('secret-host-a');

    // Switching to another origin must never expose host-a's key
    setOllamaPIIUrl('http://host-b.local:11434');
    expect(getOllamaPIIApiKey()).toBe('');

    // Switching back to original origin still works
    setOllamaPIIUrl('http://host-a.local:11434');
    expect(getOllamaPIIApiKey()).toBe('secret-host-a');

    // Legacy unbound key works on same origin, cleared when origin changes
    updateKeyCache('labcharts-ollama-pii-key', 'legacy-unbound-key');
    expect(getOllamaPIIApiKey()).toBe('legacy-unbound-key');
    setOllamaPIIUrl('http://host-c.local:11434');
    expect(getOllamaPIIApiKey()).toBe('');

    // Inherited PII URL (labcharts-ollama-pii-url absent): changing main Ollama server via saveOllamaConfig must bind legacy PII key to prior origin so it never reaches the new server
    localStorage.removeItem('labcharts-ollama-pii-url');
    await saveOllamaConfig({ url: 'http://main-a.local:11434', model: 'llama3.2', mode: 'ollama', apiKey: '' });
    updateKeyCache('labcharts-ollama-pii-key', 'legacy-inherited-key');
    expect(getOllamaPIIApiKey()).toBe('legacy-inherited-key');
    await saveOllamaConfig({ url: 'http://main-b.local:11434', model: 'llama3.2', mode: 'ollama', apiKey: '' });
    expect(getOllamaPIIApiKey()).toBe('');
    await saveOllamaConfig({ url: 'http://main-a.local:11434', model: 'llama3.2', mode: 'ollama', apiKey: '' });
    expect(getOllamaPIIApiKey()).toBe('legacy-inherited-key');
  });

  it('keeps LM Studio discovery timeout active through response.json() body read', async () => {
    vi.mocked(globalThis.fetch).mockImplementationOnce((_url, init) => Promise.resolve({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: () => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason || new DOMException('Aborted', 'AbortError')), { once: true });
      }),
    } as unknown as Response));

    const result = await discoverLMStudioProvider({ baseUrl: 'http://localhost:1234', timeoutMs: 25 });
    expect(result.available).toBe(false);
  });

  it('rolls back encrypted PII key when URL persistence fails and does not mutate URL when key save fails', async () => {
    const writes: Array<[string, unknown]> = [];
    configureApiProviderStorageRuntimeDeps({
      encryptedSetItem: vi.fn(async (key: string, value: unknown) => {
        writes.push([key, value]);
      }),
    });
    await saveOllamaPIIConnection('http://host-a.local:11434', 'key-a');
    expect(getOllamaPIIUrl()).toBe('http://host-a.local:11434');
    expect(getOllamaPIIApiKey()).toBe('key-a');

    // Simulate quota error writing URL
    const realSetItem = localStorage.setItem.bind(localStorage);
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
      if (k === 'labcharts-ollama-pii-url') throw new Error('quota');
      return realSetItem(k, v);
    });
    await expect(saveOllamaPIIConnection('http://host-b.local:11434', 'key-b')).rejects.toThrow('quota');
    setItemSpy.mockRestore();
    expect(getOllamaPIIUrl()).toBe('http://host-a.local:11434');
    expect(getOllamaPIIApiKey()).toBe('key-a');
    // Last write rolled back to host-a's bound credential
    expect(String(writes.at(-1)![1])).toContain('http://host-a.local:11434');

    // Simulate encrypted save failure — URL must stay unchanged
    configureApiProviderStorageRuntimeDeps({
      encryptedSetItem: vi.fn(async () => { throw new Error('vault locked'); }),
    });
    await expect(saveOllamaPIIConnection('http://host-c.local:11434', 'key-c')).rejects.toThrow('vault locked');
    expect(getOllamaPIIUrl()).toBe('http://host-a.local:11434');
    expect(getOllamaPIIApiKey()).toBe('key-a');
  });
});

describe('P1-5: switchAIProvider awaits activation consent before persisting or fetching', () => {
  it('does not persist provider or send outbound model/balance requests before activation approval', async () => {
    setAIProvider('openrouter');
    updateKeyCache('labcharts-openrouter-key', 'sk-or');
    updateKeyCache('labcharts-venice-key', 'sk-venice');
    setAIPaused(false);

    const panel = document.createElement('div');
    panel.id = 'ai-provider-panel';
    document.body.append(panel);

    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock.mockResolvedValue(jsonResponse({ data: [] }));

    // Intercept consent dialog by checking that no consent exists yet -> clicking cancel declines
    const switchPromise = switchAIProvider('venice');
    // Wait for the consent dialog to mount
    await vi.waitFor(() => expect(document.querySelector('#cloud-ai-consent-overlay')).not.toBeNull());

    // BEFORE approval: provider must still be openrouter, and NO outbound fetches sent!
    expect(getAIProvider()).toBe('openrouter');
    expect(fetchMock).not.toHaveBeenCalled();

    // Decline consent
    const cancelBtn = document.querySelector<HTMLButtonElement>('[data-ai-processing-action="cancel"]');
    expect(cancelBtn).not.toBeNull();
    cancelBtn!.click();

    const changed = await switchPromise;
    expect(changed).toBe(false);
    expect(getAIProvider()).toBe('openrouter');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('P1-6: Venice stale catalog refresh / model sync inside callVeniceAPI', () => {
  it('allows legitimate self-synced model rotation without tripping callClaudeAPI requestCurrent()', async () => {
    setAIProvider('venice');
    setAIPaused(false);
    updateKeyCache('labcharts-venice-key', 'sk-venice');
    setVeniceE2EE(false);
    setVeniceModel('stale-model-id');
    localStorage.setItem('labcharts-venice-models', JSON.stringify([{ id: 'llama-3.3-70b', name: 'Llama 3.3 70B' }]));
    localStorage.setItem('labcharts-venice-e2ee-models', JSON.stringify([]));
    // Pre-approve AI transparency and Venice cloud consent so callClaudeAPI proceeds directly
    localStorage.setItem(AI_TRANSPARENCY_KEY, JSON.stringify({
      version: AI_TRANSPARENCY_VERSION,
      acknowledged: true,
    }));
    localStorage.setItem(CLOUD_AI_CONSENT_KEY, JSON.stringify({
      version: CLOUD_AI_CONSENT_VERSION,
      approvals: { venice: { accepted: true, provider: 'venice' } },
    }));

    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse({
      choices: [{ message: { content: 'Synced reply' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 5, completion_tokens: 5 },
    }));

    // Call callVeniceAPI through callClaudeAPI — syncVeniceModelSelection rotates stale-model-id -> llama-3.3-70b
    const res = await callClaudeAPI({
      messages: [{ role: 'user', content: 'hello' }],
      forceNonStream: true,
    }, 'venice') as { text?: unknown };
    expect(res.text).toBe('Synced reply');
    expect(getVeniceModel()).toBe('llama-3.3-70b');
  });

  it('aborts and does not write catalog if key or request owner changes during stale Venice E2EE refresh', async () => {
    updateKeyCache('labcharts-venice-key', 'sk-venice-1');
    setVeniceE2EE(true);
    setVeniceModel('e2ee-old');
    localStorage.removeItem('labcharts-venice-models-fetched-at');

    const catalogFetch = deferred<Response>();
    vi.mocked(globalThis.fetch).mockReturnValueOnce(catalogFetch.promise);

    const pending = callVeniceAPI({
      messages: [{ role: 'user', content: 'hi' }],
      requestCurrent: () => true,
    });
    // Key rotates while catalog refresh is in flight
    updateKeyCache('labcharts-venice-key', 'sk-venice-2');
    catalogFetch.resolve(jsonResponse({
      data: [{ id: 'e2ee-glm-5-2', type: 'text', model_spec: { capabilities: { supportsE2EE: true } } }],
    }));

    await expect(pending).rejects.toThrow(/recipient or owner changed/i);
    expect(localStorage.getItem('labcharts-venice-e2ee-models')).toBeNull();
    expect(getVeniceModel()).toBe('e2ee-old');
  });
});

describe('P2-7: fetchWithRetry abortable sleeps, HTTP-date Retry-After, and safe reader.cancel()', () => {
  it('parses numeric seconds, HTTP-dates, invalid strings, and caps Retry-After at 60s', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-05T10:00:00Z'));

    expect(parseRetryAfterMs(null)).toBe(0);
    expect(parseRetryAfterMs('')).toBe(0);
    expect(parseRetryAfterMs('invalid-date')).toBe(0);
    expect(parseRetryAfterMs('-10')).toBe(0);
    expect(parseRetryAfterMs('12')).toBe(12000);
    expect(parseRetryAfterMs('999')).toBe(60000);
    expect(parseRetryAfterMs('Sat, 05 Dec 2026 10:00:25 GMT')).toBe(25000);
    expect(parseRetryAfterMs('Sat, 05 Dec 2026 09:59:00 GMT')).toBe(0);
    expect(parseRetryAfterMs('Sat, 05 Dec 2026 10:05:00 GMT')).toBe(60000);
  });

  it('aborts immediately during network and 429 retry backoff sleeps', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const directFetch = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    const pending = fetchWithRetry('https://api.example/v1', { signal: controller.signal }, {
      retries: 2,
      useProxy: false,
      directFetch,
      debug: () => false,
    });
    await Promise.resolve();
    const reason = new DOMException('User stopped', 'AbortError');
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(directFetch).toHaveBeenCalledTimes(1);

    const controller429 = new AbortController();
    const fetch429 = vi.fn(async () => new Response('', {
      status: 429,
      headers: { 'retry-after': 'Sat, 05 Dec 2026 10:00:30 GMT' },
    }));
    vi.setSystemTime(new Date('2026-12-05T10:00:00Z'));
    const pending429 = fetchWithRetry('https://api.example/v1', { signal: controller429.signal }, {
      retries: 2,
      useProxy: false,
      directFetch: fetch429,
      debug: () => false,
    });
    await Promise.resolve();
    await Promise.resolve();
    controller429.abort(reason);
    await expect(pending429).rejects.toBe(reason);
    expect(fetch429).toHaveBeenCalledTimes(1);
  });

  it('guards async rejection from reader.cancel() in readWithStallTimeout', async () => {
    vi.useFakeTimers();
    const reader = {
      read: () => new Promise<ReadableStreamReadResult<Uint8Array>>(() => {}),
      cancel: vi.fn(() => Promise.reject(new Error('cancel failed'))),
    };
    const pending = readWithStallTimeout(reader, 'Test stream', 100);
    const assertion = expect(pending).rejects.toThrow(/stalled/i);
    await vi.advanceTimersByTimeAsync(101);
    await assertion;
    expect(reader.cancel).toHaveBeenCalledTimes(1);
  });
});

describe('P2-8: validateCustomApiKey rejects 401/403 probe failures and redacts secrets', () => {
  it('rejects 401/403 probe responses with non-JSON, empty error type, or invalid_api_key code', async () => {
    const fetchMock = vi.mocked(globalThis.fetch);

    // Non-JSON 401
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: [] }))
      .mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }));
    await expect(validateCustomApiKey('https://custom.example/v1', 'sk-secret-123456')).resolves.toEqual({
      valid: false,
      error: 'Invalid API key',
    });

    // JSON 403 without error.type
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: [] }))
      .mockResolvedValueOnce(jsonResponse({ error: { message: 'Denied' } }, { status: 403 }));
    await expect(validateCustomApiKey('https://custom.example/v1', 'sk-secret-123456')).resolves.toEqual({
      valid: false,
      error: 'Invalid API key',
    });

    // JSON 401 with invalid_api_key code and custom type
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: [] }))
      .mockResolvedValueOnce(jsonResponse({ error: { type: 'invalid_request_error', code: 'invalid_api_key' } }, { status: 401 }));
    await expect(validateCustomApiKey('https://custom.example/v1', 'sk-secret-123456')).resolves.toEqual({
      valid: false,
      error: 'Invalid API key',
    });
  });

  it('redacts the API key from browser connection errors', async () => {
    vi.mocked(globalThis.fetch).mockRejectedValueOnce(new Error('proxy rejected key my-super-secret-token'));
    const result = await validateCustomApiKey('https://custom.example/v1', 'my-super-secret-token');
    expect(result.valid).toBe(false);
    expect(result.error).not.toContain('my-super-secret-token');
    expect(result.error).toContain('[redacted]');
  });
});

describe('P2-9: api-openai-compatible SSE parsing, reasoning_details guard, error formatting, and 402 hints', () => {
  it('accepts data: without space and ignores non-array reasoning_details', async () => {
    const sse = 'data:{"choices":[{"delta":{"content":"Hi","reasoning_details":{"note":"non-array"}}}]}\n'
      + 'data: {"choices":[{"delta":{"content":"!"},"finish_reason":"stop"}]}\n'
      + 'data:[DONE]\n';
    const onStream = vi.fn();
    const res = await callOpenAICompatibleAPI(
      'https://custom.example/v1/chat/completions',
      'sk-test',
      'model-a',
      'Custom',
      { messages: [{ role: 'user', content: 'hi' }], onStream },
      {},
      { fetchImpl: async () => new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }) },
    );
    expect(res.text).toBe('Hi!');
    expect(onStream).toHaveBeenLastCalledWith('Hi!');
  });

  it('formats non-OpenAI JSON errors cleanly without undefined', async () => {
    await expect(callOpenAICompatibleAPI(
      'https://custom.example/v1/chat/completions', 'sk-test', 'm', 'Custom',
      { messages: [{ role: 'user', content: 'hi' }], forceNonStream: true },
      {}, { fetchImpl: async () => jsonResponse({ detail: 'Model not loaded' }, { status: 404 }) },
    )).rejects.toThrow('Custom API error (404): Model not loaded');

    await expect(callOpenAICompatibleAPI(
      'https://custom.example/v1/chat/completions', 'sk-test', 'm', 'Custom',
      { messages: [{ role: 'user', content: 'hi' }], forceNonStream: true },
      {}, { fetchImpl: async () => jsonResponse({}, { status: 500 }) },
    )).rejects.toThrow(/^Custom API error \(500\)$/);
  });

  it('gives provider-appropriate 402 credit hints without pointing non-OpenRouter providers to openrouter.ai', async () => {
    const cases: Array<[string, RegExp, boolean]> = [
      ['OpenRouter', /openrouter\.ai\/settings\/credits/, true],
      ['PPQ', /Settings -> AI -> PPQ/, false],
      ['PPQ Private', /Settings -> AI -> PPQ/, false],
      ['Venice', /Venice/, false],
      ['Custom', /Custom API/, false],
      ['Local AI', /balance or billing/, false],
    ];
    for (const [providerName, expected, expectsOR] of cases) {
      let message = '';
      try {
        await callOpenAICompatibleAPI(
          'https://provider.example/v1/chat/completions', 'sk-test', 'm', providerName,
          { messages: [{ role: 'user', content: 'hi' }], forceNonStream: true },
          {}, { fetchImpl: async () => new Response('', { status: 402 }) },
        );
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).toMatch(expected);
      expect(message.includes('openrouter.ai')).toBe(expectsOR);
    }
  });
});

describe('P2-10: Ollama stream reader cleanup / UTF-8 flush & temperature forwarding in Ollama and LM Studio', () => {
  it('forwards finite temperature in [0, 2] and forces 0 in jsonMode for Ollama and LM Studio', async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.mocked(globalThis.fetch).mockImplementation(async (_url, init) => {
      bodies.push(JSON.parse(init!.body as string));
      return jsonResponse({ message: { content: 'ok' }, output: [{ type: 'message', content: 'ok' }] });
    });

    await inferWithOllamaNativeProvider({
      config: { url: 'http://localhost:11434' },
      model: 'llama3.2',
      opts: { messages: [{ role: 'user', content: 'hi' }], temperature: 0.7 },
    });
    await inferWithOllamaNativeProvider({
      config: { url: 'http://localhost:11434' },
      model: 'llama3.2',
      opts: { messages: [{ role: 'user', content: 'hi' }], temperature: 0.7, jsonMode: true },
    });
    await inferWithLMStudioNativeProvider({
      config: { url: 'http://localhost:1234' },
      model: 'qwen',
      opts: { messages: [{ role: 'user', content: 'hi' }], temperature: 1.2 },
      plan: { maxTokens: 64 },
      contextLength: 4096,
    });
    await inferWithLMStudioNativeProvider({
      config: { url: 'http://localhost:1234' },
      model: 'qwen',
      opts: { messages: [{ role: 'user', content: 'hi' }], temperature: 1.2, jsonMode: true },
      plan: { maxTokens: 64 },
      contextLength: 4096,
    });

    expect((bodies[0]!.options as Record<string, unknown>).temperature).toBe(0.7);
    expect((bodies[1]!.options as Record<string, unknown>).temperature).toBe(0);
    expect(bodies[2]!.temperature).toBe(1.2);
    expect(bodies[3]!.temperature).toBe(0);
  });

  it('releases reader lock on Ollama stream error and flushes trailing UTF-8 bytes on done', async () => {
    // 1. Multi-byte UTF-8 character (😀 = F0 9F 98 80) split across chunks, no trailing newline
    const prefix = new TextEncoder().encode('{"message":{"content":"Hi ');
    const emoji = new Uint8Array([0xf0, 0x9f, 0x98, 0x80]);
    const suffix = new TextEncoder().encode('"},"done":true}');
    const chunk1 = new Uint8Array(prefix.length + 2);
    chunk1.set(prefix, 0);
    chunk1.set(emoji.slice(0, 2), prefix.length);
    const chunk2 = new Uint8Array(2 + suffix.length);
    chunk2.set(emoji.slice(2), 0);
    chunk2.set(suffix, 2);

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(chunk1);
        controller.enqueue(chunk2);
        controller.close();
      },
    });
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(new Response(stream, { status: 200 }));
    const res = await inferWithOllamaNativeProvider({
      config: { url: 'http://localhost:11434' },
      model: 'llama3.2',
      opts: { messages: [{ role: 'user', content: 'hi' }], onStream: vi.fn() },
    });
    expect(res.text).toBe('Hi 😀');

    // 2. Reader cancel + releaseLock on error event
    const cancel = vi.fn(async () => {});
    const releaseLock = vi.fn();
    let reads = 0;
    const errorBody = {
      getReader: () => ({
        read: async () => {
          reads += 1;
          if (reads === 1) return { done: false, value: new TextEncoder().encode('{"error":"boom"}\n') };
          return { done: true, value: undefined };
        },
        cancel,
        releaseLock,
      }),
    };
    vi.mocked(globalThis.fetch).mockResolvedValueOnce({ ok: true, status: 200, body: errorBody } as unknown as Response);
    await expect(inferWithOllamaNativeProvider({
      config: { url: 'http://localhost:11434' },
      model: 'llama3.2',
      opts: { messages: [{ role: 'user', content: 'hi' }], onStream: vi.fn() },
    })).rejects.toThrow('boom');
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(releaseLock).toHaveBeenCalledTimes(1);
  });
});

describe('P2-11: OpenRouter 404 parameter-routing fallback order', () => {
  it('falls back in priority order: temperature -> reasoning -> response_format', async () => {
    const bodies: Record<string, unknown>[] = [];
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(init!.body as string));
      if (bodies.length <= 3) {
        return jsonResponse(
          { error: { message: 'No endpoints found that can handle the requested parameters.' } },
          { status: 404 },
        );
      }
      return jsonResponse({ choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }] });
    });

    const result = await callOpenAICompatibleAPI(
      'https://openrouter.ai/api/v1/chat/completions',
      'sk-or',
      'anthropic/claude-sonnet-5',
      'OpenRouter',
      {
        messages: [{ role: 'user', content: 'hi' }],
        forceNonStream: true,
        temperature: 0,
        jsonMode: true,
        jsonSchema: { type: 'object' },
      },
      {},
      { extraBody: { reasoning: { effort: 'low' }, provider: { require_parameters: true } }, fetchImpl },
    );

    expect(result.text).toBe('{"ok":true}');
    expect(bodies).toHaveLength(4);
    expect(bodies[0]).toMatchObject({ temperature: 0, reasoning: { effort: 'low' } });
    expect(bodies[0]).toHaveProperty('response_format');
    // Step 1: drop temperature
    expect(bodies[1]).not.toHaveProperty('temperature');
    expect(bodies[1]).toHaveProperty('reasoning');
    expect(bodies[1]).toHaveProperty('response_format');
    // Step 2: drop reasoning
    expect(bodies[2]).not.toHaveProperty('reasoning');
    expect(bodies[2]).toHaveProperty('response_format');
    // Step 3: drop response_format
    expect(bodies[3]).not.toHaveProperty('response_format');
  });

  it('does not swallow unrelated OpenRouter 404s like data-policy errors', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(
      { error: { message: 'No endpoints found matching your data policy' } },
      { status: 404 },
    ));
    await expect(callOpenAICompatibleAPI(
      'https://openrouter.ai/api/v1/chat/completions',
      'sk-or',
      'anthropic/claude-sonnet-5',
      'OpenRouter',
      { messages: [{ role: 'user', content: 'hi' }], forceNonStream: true, temperature: 0, jsonMode: true },
      {},
      { extraBody: { reasoning: { effort: 'low' } }, fetchImpl },
    )).rejects.toThrow(/data policy/i);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('P2-12: Local AI LM Studio reload AbortSignal & pre-dispatch rememberLocalAiRuntimeUse guard', () => {
  it('propagates caller AbortSignal into loadLMStudioModelWithContext and aborts before load', async () => {
    const controller = new AbortController();
    controller.abort(new DOMException('Cancelled', 'AbortError'));
    await expect(loadLMStudioModelWithContext({
      baseUrl: 'http://localhost:1234',
      model: 'qwen',
      contextLength: 16384,
      signal: controller.signal,
    })).rejects.toThrow(/Cancelled/i);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('does not record runtime use when requestCurrent becomes false before dispatch', async () => {
    await saveOllamaConfig({ url: 'http://localhost:1234', model: 'qwen', mode: 'lmstudio', apiKey: '' });
    localAiLifecycle.clearLocalAiRuntimeUse();
    const rememberSpy = vi.spyOn(localAiLifecycle, 'rememberLocalAiRuntimeUse');
    await expect(callOpenAICompatibleLocalAPI({
      messages: [{ role: 'user', content: 'hello' }],
      requestCurrent: () => false,
    })).rejects.toThrow(/recipient or owner changed/i);
    expect(rememberSpy).not.toHaveBeenCalled();
  });

  it('rechecks assertCurrent after LM Studio discovery/load before recording runtime use', async () => {
    await saveOllamaConfig({ url: 'http://localhost:1234', model: 'qwen', mode: 'lmstudio', apiKey: '' });
    localAiLifecycle.clearLocalAiRuntimeUse();
    const rememberSpy = vi.spyOn(localAiLifecycle, 'rememberLocalAiRuntimeUse');
    let current = true;
    vi.mocked(globalThis.fetch).mockImplementation(async (url) => {
      if (String(url).includes('/api/v1/models')) {
        current = false;
        return jsonResponse({
          models: [{ key: 'qwen', type: 'llm', max_context_length: 32768, loaded_instances: [{ id: 'qwen', config: { context_length: 4096 } }] }],
        });
      }
      return jsonResponse({ data: [{ id: 'qwen' }] });
    });

    await expect(callOpenAICompatibleLocalAPI({
      messages: [{ role: 'user', content: 'hello' }],
      jsonMode: true,
      requestCurrent: () => current,
    })).rejects.toThrow(/recipient or owner changed/i);
    expect(rememberSpy).not.toHaveBeenCalled();
  });
});

describe('P2-13: hasPendingOpenRouterOAuthSession ignores or_previous_ai_provider alone', () => {
  it('returns false when only previous provider was remembered from browsing settings', () => {
    rememberOpenRouterOAuthPreviousProvider('venice');
    expect(hasPendingOpenRouterOAuthSession()).toBe(false);

    sessionStorage.setItem('or_pkce_verifier', 'verifier');
    expect(hasPendingOpenRouterOAuthSession()).toBe(true);
  });
});

describe('P2-14: Key-removal, endpoint-change & feature-routing cache/state cleanup', () => {
  it('clears OpenRouter vision cache, marks local, and notifies extension on key removal', () => {
    const onCredentialChanged = vi.fn();
    configureAppExtension({
      id: 'audit-ext',
      ai: { onCredentialChanged },
    });
    const prevDeps = configureProviderPanelDeps({ openSettingsModal: vi.fn() });
    try {
      localStorage.setItem('labcharts-openrouter-vision-models', '["openai/gpt-5"]');
      localStorage.setItem('labcharts-openrouter-pricing', '{"openai/gpt-5":{"input":1,"output":2}}');
      updateKeyCache('labcharts-openrouter-key', 'sk-or');

      handleRemoveOpenRouterKey();

      expect(localStorage.getItem('labcharts-openrouter-vision-models')).toBeNull();
      expect(Number(sessionStorage.getItem('labcharts-ai-settings-local-lock-until') || 0)).toBeGreaterThan(Date.now());
      expect(onCredentialChanged).toHaveBeenCalledWith({
        provider: 'openrouter',
        source: 'user',
        hasCredential: false,
      });
    } finally {
      configureProviderPanelDeps(prevDeps);
    }
  });

  it('clears Venice vision and pricing caches and marks local on key removal', () => {
    const prevDeps = configureProviderPanelDeps({ openSettingsModal: vi.fn(), clearE2EESession: vi.fn() });
    try {
      localStorage.setItem('labcharts-venice-vision-models', '["qwen3-vl"]');
      localStorage.setItem('labcharts-venice-pricing', '{"qwen3-vl":{"input":1,"output":2}}');
      updateKeyCache('labcharts-venice-key', 'sk-venice');

      handleRemoveVeniceKey();

      expect(localStorage.getItem('labcharts-venice-vision-models')).toBeNull();
      expect(localStorage.getItem('labcharts-venice-pricing')).toBeNull();
      expect(Number(sessionStorage.getItem('labcharts-ai-settings-local-lock-until') || 0)).toBeGreaterThan(Date.now());
    } finally {
      configureProviderPanelDeps(prevDeps);
    }
  });

  it('clears labcharts-custom-model on endpoint change and preserves it on same-endpoint key rotation', async () => {
    await saveCustomApiConnection('https://endpoint-a.test/v1', 'key-1');
    setCustomApiModel('model-a');

    await saveCustomApiConnection('https://endpoint-a.test/v1', 'key-2');
    expect(getCustomApiModel()).toBe('model-a');

    await saveCustomApiConnection('https://endpoint-b.test/v1', 'key-3');
    expect(getCustomApiModel()).toBe('');
  });

  it('gates assistantFeatureSupports(image) on hasAIProvider()', () => {
    setAIProvider('custom');
    setAIPaused(false);
    localStorage.removeItem('labcharts-custom-url');
    updateKeyCache('labcharts-custom-key', '');
    // Custom supportsVision() is true, but hasAIProvider() is false without URL & key
    expect(supportsVision('custom')).toBe(true);
    expect(assistantFeatureSupports('image')).toBe(false);

    setCustomApiUrl('https://custom.example/v1');
    updateKeyCache('labcharts-custom-key', 'sk-custom');
    expect(assistantFeatureSupports('image')).toBe(true);
  });
});

describe('P3-15: visionIdMatches does not over-match non-date hyphen variants', () => {
  it('matches exact and date-suffixed IDs while rejecting unrelated hyphenated variants', () => {
    localStorage.setItem('labcharts-openrouter-vision-models', JSON.stringify(['openai/gpt-5', 'anthropic/claude-sonnet-4.6:2026-01-01']));
    expect(supportsVision('openrouter', 'openai/gpt-5')).toBe(true);
    expect(supportsVision('openrouter', 'openai/gpt-5:2026-02-01')).toBe(true);
    expect(supportsVision('openrouter', 'openai/gpt-5-20260201')).toBe(true);
    expect(supportsVision('openrouter', 'anthropic/claude-sonnet-4.6')).toBe(true);
    expect(supportsVision('openrouter', 'openai/gpt-5-audio')).toBe(false);
    expect(supportsVision('openrouter', 'openai/gpt-5-nano')).toBe(false);

    localStorage.setItem('labcharts-venice-vision-models', JSON.stringify(['grok-4', 'qwen-vl-20260101']));
    expect(supportsVision('venice', 'grok-4')).toBe(true);
    expect(supportsVision('venice', 'grok-4-20260101')).toBe(true);
    expect(supportsVision('venice', 'qwen-vl')).toBe(true);
    expect(supportsVision('venice', 'grok-4-mini')).toBe(false);
  });
});

describe('P3-16: Venice E2EE fail-fast on tools and null content handling', () => {
  it('fails fast with AIToolsUnsupportedError when tools are passed to a Venice E2EE model', async () => {
    updateKeyCache('labcharts-venice-key', 'sk-venice');
    setVeniceE2EE(true);
    setVeniceModel('e2ee-glm-5-2');
    localStorage.setItem('labcharts-venice-e2ee-models', JSON.stringify([{ id: 'e2ee-glm-5-2' }]));
    localStorage.setItem('labcharts-venice-models-fetched-at', String(Date.now()));

    await expect(callVeniceAPI({
      messages: [{ role: 'user', content: null }],
      tools: [{ type: 'function', function: { name: 'test_tool', description: 'test', parameters: { type: 'object' } } }],
    })).rejects.toBeInstanceOf(AIToolsUnsupportedError);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

describe('P3-17: Bounded AbortSignal timeouts on metadata/validation/balance/OAuth fetches', () => {
  it('passes an AbortSignal to catalog, pricing, validation, balance, and OAuth fetches', async () => {
    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock.mockImplementation(async () => jsonResponse({ data: [], key: 'sk-new' }));

    updateKeyCache('labcharts-openrouter-key', 'sk-or');
    updateKeyCache('labcharts-venice-key', 'sk-venice');

    await fetchOpenRouterModels('sk-or');
    await fetchOpenRouterModelPricing('openai/gpt-5');
    await validateOpenRouterKey('sk-or');
    await fetchVeniceModels('sk-venice');
    await validateVeniceKey('sk-venice');
    await getOpenRouterBalance();
    await getVeniceBalance();
    await fetchCustomApiModels('https://custom.example/v1', 'sk-custom');
    await validateCustomApiKey('https://custom.example/v1', 'sk-custom');

    sessionStorage.setItem('or_pkce_verifier', 'verifier-123');
    sessionStorage.setItem('or_oauth_state', 'state-123');
    await exchangeOpenRouterCode('code-123', 'state-123');

    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(10);
    for (const call of fetchMock.mock.calls) {
      expect(call[1]?.signal).toBeInstanceOf(AbortSignal);
    }
  });
});

describe('P3-18: Serialized concurrent encrypted writes in api-provider-storage', () => {
  it('serializes overlapping writes for Venice, OpenRouter, Ollama config, and PII key so latest wins coherently', async () => {
    const firstWrite = deferred<void>();
    let veniceCalls = 0;
    const writtenOrder: string[] = [];
    configureApiProviderStorageRuntimeDeps({
      encryptedSetItem: vi.fn(async (storageKey: string, value: unknown) => {
        if (storageKey === 'labcharts-venice-key') {
          veniceCalls += 1;
          if (veniceCalls === 1) await firstWrite.promise;
        }
        writtenOrder.push(`${storageKey}:${String(value)}`);
      }),
    });

    const p1 = saveVeniceKey('key-first');
    const p2 = saveVeniceKey('key-second');
    await Promise.resolve();
    expect(veniceCalls).toBe(1); // second write waits behind first
    firstWrite.resolve();
    await Promise.all([p1, p2]);
    expect(getVeniceKey()).toBe('key-second');
    expect(writtenOrder.filter(x => x.startsWith('labcharts-venice-key:'))).toEqual([
      'labcharts-venice-key:key-first',
      'labcharts-venice-key:key-second',
    ]);

    // Verify OpenRouter, Ollama config, and PII key queues also run in order
    const orFirst = deferred<void>();
    let orCalls = 0;
    configureApiProviderStorageRuntimeDeps({
      encryptedSetItem: vi.fn(async (storageKey: string) => {
        if (storageKey === 'labcharts-openrouter-key' && ++orCalls === 1) await orFirst.promise;
      }),
    });
    const or1 = saveOpenRouterKey('or-1');
    const or2 = saveOpenRouterKey('or-2');
    await Promise.resolve();
    expect(orCalls).toBe(1);
    orFirst.resolve();
    await Promise.all([or1, or2]);
    expect(getOpenRouterKey()).toBe('or-2');

    const olFirst = deferred<void>();
    let olCalls = 0;
    configureApiProviderStorageRuntimeDeps({
      encryptedSetItem: vi.fn(async (storageKey: string) => {
        if (storageKey === 'labcharts-ollama' && ++olCalls === 1) await olFirst.promise;
      }),
    });
    const ol1 = saveOllamaConfig({ url: 'http://host1:11434', model: 'm1', mode: 'ollama', apiKey: '' });
    const ol2 = saveOllamaConfig({ url: 'http://host2:11434', model: 'm2', mode: 'ollama', apiKey: '' });
    await Promise.resolve();
    expect(olCalls).toBe(1);
    olFirst.resolve();
    await Promise.all([ol1, ol2]);
    expect(getOllamaConfig().url).toBe('http://host2:11434');

    const piiFirst = deferred<void>();
    let piiCalls = 0;
    setOllamaPIIUrl('http://pii.local:11434');
    configureApiProviderStorageRuntimeDeps({
      encryptedSetItem: vi.fn(async (storageKey: string) => {
        if (storageKey === 'labcharts-ollama-pii-key' && ++piiCalls === 1) await piiFirst.promise;
      }),
    });
    const pii1 = saveOllamaPIIApiKey('pii-1');
    const pii2 = saveOllamaPIIApiKey('pii-2');
    await Promise.resolve();
    expect(piiCalls).toBe(1);
    piiFirst.resolve();
    await Promise.all([pii1, pii2]);
    expect(getOllamaPIIApiKey()).toBe('pii-2');
  });

  it('serializes legacy PII key migration in saveOllamaConfig behind concurrent saveOllamaPIIConnection writes', async () => {
    // Seed main Ollama config on host-a with an unbound legacy PII key and no explicit PII URL.
    updateKeyCache('labcharts-ollama', JSON.stringify({ url: 'http://host-a:11434', model: 'm1', mode: 'ollama', apiKey: '' }));
    updateKeyCache('labcharts-ollama-pii-key', 'legacy-unbound-key');

    const piiConnectionWrite = deferred<void>();
    const piiWrites: string[] = [];
    configureApiProviderStorageRuntimeDeps({
      encryptedSetItem: vi.fn(async (storageKey: string, value: unknown) => {
        if (storageKey === 'labcharts-ollama-pii-key') {
          piiWrites.push(String(value));
          if (piiWrites.length === 1) await piiConnectionWrite.promise;
        }
      }),
    });

    // Start saving a new explicit PII connection, then concurrently change the main Ollama host.
    const piiSave = saveOllamaPIIConnection('http://host-b:11434', 'fresh-pii-key');
    const configSave = saveOllamaConfig({ url: 'http://host-c:11434', model: 'm1', mode: 'ollama', apiKey: '' });
    await Promise.resolve();
    // saveOllamaConfig must wait for the in-flight labcharts-ollama-pii-key write instead of racing it.
    expect(piiWrites).toHaveLength(1);

    piiConnectionWrite.resolve();
    await Promise.all([piiSave, configSave]);

    // Because saveOllamaPIIConnection finished first, saveOllamaConfig must not overwrite the new PII key with the legacy one.
    expect(piiWrites).toHaveLength(1);
    expect(getOllamaPIIUrl()).toBe('http://host-b:11434');
    expect(getOllamaPIIApiKey()).toBe('fresh-pii-key');
    expect(getOllamaConfig().url).toBe('http://host-c:11434');
  });
});
