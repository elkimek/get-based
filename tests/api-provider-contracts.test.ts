import type { Mock } from 'vitest';

type ProviderFetchInit = RequestInit & { headers?: Record<string, string>; body?: string };
type FixtureFetch = (url: string, init: ProviderFetchInit) => Promise<Response>;
type ProviderTestGlobals = typeof globalThis & {
  showInsufficientBalanceDialog?: unknown;
  _veniceE2EE?: unknown; _veniceE2EEKey?: unknown; _veniceE2EEDcapRequired?: unknown;
  _veniceE2EEGpuRequired?: unknown; _veniceAttestation?: unknown; _routstrAttestation?: unknown;
  _veniceLastStreamDiagnostics?: unknown;
};
interface ProviderContract {
  name: string; key: string; options?: Record<string, unknown>;
  setup(): void | Promise<void>;
  assertRequest(request: ReturnType<typeof providerRequestFromFetchCall>): void;
}

import { saveCustomApiConnection } from '../js/api-provider-storage.js';
import { largeLocalImportOptions, lmStudioInferenceFixture, lmStudioLoadFixture, lmStudioModel } from './helpers/lmstudio-fixtures.js';
import { jsonResponse } from './helpers/http-responses.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const createTinfoilSecureFetchMock = vi.hoisted(() => vi.fn());
const veniceE2EEMocks = vi.hoisted(() => ({
  session: {
    aesKey: 'mock-aes-key',
    publicKey: 'mock-public-key',
    privateKey: 'mock-private-key',
    pubKeyHex: 'mock-client-pub-key',
    modelPubKeyHex: 'mock-model-pub-key',
    attestation: {
      verificationLevel: 'dcap',
      nonceVerified: true,
      signingKeyBound: true,
      debugMode: false,
      dcap: { status: 'UpToDate', advisoryIds: [] },
      dcapVerified: true,
      gpu: { overallResult: true, arch: 'HOPPER', gpus: { 'GPU-0': {} }, tokensVerified: true },
      gpuVerified: true,
      errors: [],
    },
  },
  createClient: vi.fn(),
  createSession: vi.fn(),
  clearSession: vi.fn(),
}));
const veniceDcapMocks = vi.hoisted(() => ({
  createVerifier: vi.fn(),
  verifier: vi.fn(),
}));
const veniceNvidiaMocks = vi.hoisted(() => ({
  createGpuVerifier: vi.fn(),
  createTokenVerifier: vi.fn(),
  gpuVerifier: vi.fn(),
  tokenVerifier: vi.fn(),
}));

vi.mock('../js/tinfoil-secure-fetch.js', () => ({
  createTinfoilSecureFetch: createTinfoilSecureFetchMock,
  clearTinfoilSecureFetchCache: vi.fn(),
}));

vi.mock('../vendor/venice-e2ee.js', () => ({
  createVeniceE2EE: veniceE2EEMocks.createClient,
  encryptMessage: vi.fn(async (_aesKey, _publicKey, text) => `encrypted:${text}`),
  decryptChunk: vi.fn(async (_privateKey, text) => `decrypted:${text}`),
}));

vi.mock('../vendor/venice-dcap.js', () => ({
  createDcapVerifier: veniceDcapMocks.createVerifier,
}));

vi.mock('../vendor/venice-nvidia.js', () => ({
  createNvidiaVerifier: veniceNvidiaMocks.createGpuVerifier,
  createNrasTokenVerifier: veniceNvidiaMocks.createTokenVerifier,
}));

import { encryptedSetCredentialItem, updateKeyCache } from '../js/crypto.js';
import { configureApiProviderStorageRuntimeDeps } from '../js/api-provider-storage-runtime.js';
import { configureAppExtension } from '../js/app-extension-runtime.js';
import { checkOpenAICompatible, clearLocalAiDiscovery, discoverLocalAI, getCachedLocalAiModelDetail } from '../js/local-ai-discovery.js';
import { callOpenAICompatibleLocalAPI, estimateLocalAiPromptTokens } from '../js/api-local.js';
import { callOpenAICompatibleAPI } from '../js/api-openai-compatible.js';
import { LOCAL_AI_PROVIDER_ADAPTERS, getLocalAiProviderCapabilities } from '../js/local-ai-provider-registry.js';
import { inferWithLMStudioNativeProvider, loadLMStudioModelWithContext } from '../js/local-ai-provider-lmstudio.js';
import { inferWithOllamaNativeProvider } from '../js/local-ai-provider-ollama.js';
import { getLocalAiExecutionLocation, isLocalAiLoopbackUrl } from '../js/local-ai-provider-shared.js';
import { getLocalAiCorsHelpText } from '../js/provider-local-ai-controls.js';
import {
  AI_TRANSPARENCY_KEY,
  AI_TRANSPARENCY_VERSION,
  CLOUD_AI_CONSENT_KEY,
  CLOUD_AI_CONSENT_VERSION,
} from '../js/cloud-ai-consent.js';
import {
  clearLocalAiRuntimeUse,
  getLocalAiReleasePlan,
  localAiEndpointsShareMachine,
  rememberLocalAiRuntimeUse,
  releaseLocalAiModels,
} from '../js/local-ai-lifecycle.js';
import {
  callClaudeAPI,
  fetchRoutstrModels,
  hasAIProvider,
  isRoutstrPrivateModeActive,
  modelMetadataSupportsVision,
  saveOllamaConfig,
  setAIPaused,
  setAIProvider,
  setCustomApiModel,
    setOllamaMainModel,
  setOpenRouterModel,
  setPpqModel,
  setPpqPrivateMode,
  setRoutstrModel,
  setVeniceE2EE,
  setVeniceModel,
  supportsVision,
} from '../js/api.js';

const realFetch = globalThis.fetch;
const realLocationDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'location');

const PROVIDER_KEY_CACHE_KEYS = [
  'labcharts-ollama',
  'labcharts-openrouter-key',
  'labcharts-venice-key',
  'labcharts-routstr-key',
  'labcharts-ppq-key',
  'labcharts-custom-key',
];

function clearProviderKeyCaches() {
  for (const key of PROVIDER_KEY_CACHE_KEYS) updateKeyCache(key, '');
}



function chatCompletionResponse(text = 'contract ok') {
  return jsonResponse({
    choices: [{ message: { content: text }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 11, completion_tokens: 13 },
  });
}

function streamResponse(chunks: readonly string[]) {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  }), {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

function requestFromLastFetch() {
  const [url, init] = (globalThis.fetch as Mock<FixtureFetch>).mock.calls.at(-1)!;
  return {
    url,
    init,
    headers: init.headers || {},
    body: init.body ? JSON.parse(init.body!) : null,
  };
}

function providerRequestFromFetchCall() {
  const request = requestFromLastFetch();
  if (request.url !== '/api/proxy') {
    return {
      proxied: false,
      url: request.url,
      headers: request.headers,
      body: request.body,
    };
  }

  const envelope = request.body;
  return {
    proxied: true,
    url: envelope.url,
    headers: envelope.headers || {},
    body: JSON.parse(envelope.body),
    proxyEnvelope: envelope,
  };
}

function baseChatOptions(overrides = {}) {
  return {
    system: 'system prompt',
    messages: [{ role: 'user', content: 'hello provider' }],
    maxTokens: 32,
    requestTimeoutMs: 1000,
    forceNonStream: true,
    ...overrides,
  };
}

function configureVeniceE2EEFixture(key: string, model: string) {
  setAIProvider('venice');
  updateKeyCache('labcharts-venice-key', key);
  setVeniceE2EE(true);
  setVeniceModel(model);
  localStorage.setItem('labcharts-venice-models', '[]');
  localStorage.setItem('labcharts-venice-e2ee-models', JSON.stringify([{ id: model }]));
  localStorage.setItem('labcharts-venice-models-fetched-at', String(Date.now()));
}

beforeEach(() => {
  configureApiProviderStorageRuntimeDeps({ encryptedSetItem: encryptedSetCredentialItem });
  configureAppExtension(null);
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem(AI_TRANSPARENCY_KEY, JSON.stringify({
    version: AI_TRANSPARENCY_VERSION,
    acknowledged: true,
  }));
  localStorage.setItem(CLOUD_AI_CONSENT_KEY, JSON.stringify({
    version: CLOUD_AI_CONSENT_VERSION,
    approvals: Object.fromEntries(
      [
        'openrouter',
        'ppq',
        'routstr',
        'routstr:https://node.example.com',
        'routstr:https://private-node.example',
        'routstr:https://catalog.example',
        'venice',
        'custom:unconfigured',
        'custom:https://custom.example',
      ]
        .map(scope => [scope, { accepted: true, acceptedAt: '2026-08-19T00:00:00.000Z' }]),
    ),
  }));
  clearProviderKeyCaches();
  clearLocalAiDiscovery();
  clearLocalAiRuntimeUse();
  globalThis.fetch = vi.fn(async () => chatCompletionResponse());
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    writable: true,
    value: { origin: 'https://app.getbased.health', pathname: '/app', href: 'https://app.getbased.health/app' },
  });
  updateKeyCache('labcharts-ollama', JSON.stringify({
    url: 'http://localhost:11434',
    model: 'llama3.2',
    apiKey: 'local-api-key',
  }));
  (globalThis as ProviderTestGlobals).showInsufficientBalanceDialog = undefined;
  delete (globalThis as ProviderTestGlobals)._veniceE2EE;
  delete (globalThis as ProviderTestGlobals)._veniceE2EEKey;
  delete (globalThis as ProviderTestGlobals)._veniceE2EEDcapRequired;
  delete (globalThis as ProviderTestGlobals)._veniceE2EEGpuRequired;
  delete (globalThis as ProviderTestGlobals)._veniceAttestation;
  delete (globalThis as ProviderTestGlobals)._routstrAttestation;
  veniceE2EEMocks.createSession.mockReset();
  veniceE2EEMocks.createSession.mockResolvedValue(veniceE2EEMocks.session);
  veniceE2EEMocks.clearSession.mockReset();
  veniceE2EEMocks.createClient.mockReset();
  veniceE2EEMocks.createClient.mockReturnValue({
    createSession: veniceE2EEMocks.createSession,
    clearSession: veniceE2EEMocks.clearSession,
  });
  veniceDcapMocks.verifier.mockReset();
  veniceDcapMocks.createVerifier.mockReset();
  veniceDcapMocks.createVerifier.mockReturnValue(veniceDcapMocks.verifier);
  veniceNvidiaMocks.gpuVerifier.mockReset();
  veniceNvidiaMocks.tokenVerifier.mockReset();
  veniceNvidiaMocks.createGpuVerifier.mockReset();
  veniceNvidiaMocks.createGpuVerifier.mockReturnValue(veniceNvidiaMocks.gpuVerifier);
  veniceNvidiaMocks.createTokenVerifier.mockReset();
  veniceNvidiaMocks.createTokenVerifier.mockReturnValue(veniceNvidiaMocks.tokenVerifier);
  createTinfoilSecureFetchMock.mockReset();
  createTinfoilSecureFetchMock.mockResolvedValue({
    verification: { securityVerified: true, codeFingerprint: 'verified-routstr-code' },
    fetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
  });
});

afterEach(() => {
  configureAppExtension(null);
  globalThis.fetch = realFetch;
  if (realLocationDescriptor) Object.defineProperty(globalThis, 'location', realLocationDescriptor);
  else delete (globalThis as { location?: Location }).location;
  clearProviderKeyCaches();
  clearLocalAiDiscovery();
  clearLocalAiRuntimeUse();
  vi.restoreAllMocks();
});

const providerContracts: ProviderContract[] = [
  {
    name: 'OpenRouter',
    key: 'sk-or-contract',
    setup() {
      setAIProvider('openrouter');
      updateKeyCache('labcharts-openrouter-key', this.key);
      setOpenRouterModel('openai/gpt-5.5');
    },
    options: { webSearch: true },
    assertRequest(request) {
      expect(request.proxied).toBe(false);
      expect(request.url).toBe('https://openrouter.ai/api/v1/chat/completions');
      expect(request.headers).toMatchObject({
        Authorization: `Bearer ${this.key}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'https://app.getbased.health',
        'X-Title': 'getbased',
      });
      expect(request.body).toMatchObject({
        model: 'openai/gpt-5.5',
        max_completion_tokens: 32,
        tools: [{ type: 'openrouter:web_search' }],
      });
      expect(request.body).not.toHaveProperty('plugins');
      expect(request.body).not.toHaveProperty('max_tokens');
    },
  },
  {
    name: 'Venice',
    key: 'sk-venice-contract',
    setup() {
      setAIProvider('venice');
      updateKeyCache('labcharts-venice-key', this.key);
      setVeniceE2EE(false);
      setVeniceModel('llama-3.3-70b');
      localStorage.setItem('labcharts-venice-models', JSON.stringify([{ id: 'llama-3.3-70b' }]));
      localStorage.setItem('labcharts-venice-e2ee-models', '[]');
    },
    options: { webSearch: true },
    assertRequest(request) {
      expect(request.proxied).toBe(false);
      expect(request.url).toBe('https://api.venice.ai/api/v1/chat/completions');
      expect(request.headers).toMatchObject({
        Authorization: `Bearer ${this.key}`,
        'Content-Type': 'application/json',
      });
      expect(request.body).toMatchObject({
        model: 'llama-3.3-70b',
        max_tokens: 32,
        venice_parameters: {
          enable_web_search: 'auto',
          enable_web_citations: true,
          include_search_results_in_stream: true,
        },
      });
    },
  },
  {
    name: 'Routstr',
    key: 'sk-routstr-contract',
    setup() {
      setAIProvider('routstr');
      updateKeyCache('labcharts-routstr-key', this.key);
      setRoutstrModel('llama-3.1-8b');
      localStorage.setItem('labcharts-routstr-node', 'https://node.example.com/');
    },
    assertRequest(request) {
      expect(request.proxied).toBe(false);
      expect(request.url).toBe('https://node.example.com/v1/chat/completions');
      expect(request.headers).toMatchObject({
        Authorization: `Bearer ${this.key}`,
        'Content-Type': 'application/json',
      });
      expect(request.body).toMatchObject({
        model: 'llama-3.1-8b',
        max_tokens: 32,
      });
    },
  },
  {
    name: 'PPQ',
    key: 'sk-ppq-contract',
    setup() {
      setAIProvider('ppq');
      updateKeyCache('labcharts-ppq-key', this.key);
      setPpqPrivateMode(false);
      setPpqModel('perplexity/sonar');
    },
    options: { webSearch: true },
    assertRequest(request) {
      expect(request.proxied).toBe(false);
      expect(request.url).toBe('https://api.ppq.ai/chat/completions');
      expect(request.headers).toMatchObject({
        Authorization: `Bearer ${this.key}`,
        'Content-Type': 'application/json',
      });
      expect(request.body).toMatchObject({
        model: 'perplexity/sonar',
        max_tokens: 32,
        plugins: [{ id: 'web' }],
      });
    },
  },
  {
    name: 'Custom remote',
    key: 'custom-contract-key',
    async setup() {
      setAIProvider('custom');
      await saveCustomApiConnection('https://custom.example/v1/', this.key);
      setCustomApiModel('custom-model');
    },
    assertRequest(request) {
      expect(request.proxied).toBe(false);
      expect(request.url).toBe('https://custom.example/v1/chat/completions');
      expect(request.headers).toMatchObject({
        Authorization: `Bearer ${this.key}`,
        'Content-Type': 'application/json',
      });
      expect(request).not.toHaveProperty('proxyEnvelope');
      expect(request.body).toMatchObject({
        model: 'custom-model',
        max_tokens: 32,
      });
    },
  },
  {
    name: 'Local AI',
    key: 'local-api-key',
    setup() {
      setAIProvider('ollama');
      setOllamaMainModel('llama3.2');
    },
    options: { jsonMode: true },
    assertRequest(request) {
      expect(request.proxied).toBe(false);
      expect(request.url).toBe('http://localhost:11434/v1/chat/completions');
      expect(request.headers).toMatchObject({
        Authorization: `Bearer ${this.key}`,
        'Content-Type': 'application/json',
      });
      expect(request.body).toMatchObject({
        model: 'llama3.2',
        max_tokens: 32,
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: 'structured_response',
            schema: { type: 'object' },
          },
        },
      });
    },
  },
];

describe('AI provider request contracts', () => {
  it('lets a trusted extension report a credentialless built-in provider as connected', () => {
    setAIProvider('openrouter');
    updateKeyCache('labcharts-openrouter-key', '');
    expect(hasAIProvider()).toBe(false);

    configureAppExtension({
      id: 'credentialless-provider-readiness-test',
      ai: { isProviderActive: provider => provider === 'openrouter' },
    });
    expect(hasAIProvider()).toBe(true);

    setAIPaused(true);
    expect(hasAIProvider()).toBe(false);
  });

  it('registers cohesive local provider adapters with normalized capabilities', () => {
    expect(LOCAL_AI_PROVIDER_ADAPTERS.map(adapter => adapter.id)).toEqual([
      'lmstudio',
      'ollama',
      'unsloth',
      'llamacpp',
      'vllm',
      'openai-compatible',
    ]);
    expect(getLocalAiProviderCapabilities('lmstudio')).toMatchObject({
      nativeModelDiscovery: true,
      contextOverride: true,
      performanceStats: 'native',
    });
    expect(getLocalAiProviderCapabilities('ollama')).toMatchObject({
      nativeStreaming: true,
      structuredOutput: true,
      modelUnload: true,
    });
    expect(getLocalAiProviderCapabilities('unsloth')).toMatchObject({
      providerIdentity: true,
      loadedModelState: true,
      performanceStats: 'native',
      modelUnload: true,
    });
    expect(getLocalAiProviderCapabilities('llamacpp')).toMatchObject({
      providerIdentity: true,
      loadedModelState: true,
      performanceStats: 'native',
    });
    expect(getLocalAiProviderCapabilities('vllm')).toMatchObject({
      providerIdentity: true,
      loadedModelState: true,
      structuredOutput: true,
    });
    expect(getLocalAiProviderCapabilities('unknown-provider')).toMatchObject({
      nativeModelDiscovery: false,
      performanceStats: 'endpoint-dependent',
    });
    expect(isLocalAiLoopbackUrl('http://[::1]:11434')).toBe(true);
    expect(getLocalAiExecutionLocation('http://[::1]:11434')).toBe('local');
  });

  it('shows CORS guidance only for the Local AI endpoint being tested', () => {
    const options = {
      origin: 'http://127.0.0.1:8000',
      userAgent: 'Linux',
      savedConfig: { url: 'http://old-server.test:9000', mode: 'openai-compatible' },
    };
    const ollama = getLocalAiCorsHelpText('http://ai-box.test:11434', options);
    const lmStudio = getLocalAiCorsHelpText('http://ai-box.test:1234', options);
    const unsloth = getLocalAiCorsHelpText('http://ai-box.test:8888', options);
    const llamaCpp = getLocalAiCorsHelpText('http://ai-box.test:8080', options);
    const vllm = getLocalAiCorsHelpText('http://ai-box.test:8000', options);
    const generic = getLocalAiCorsHelpText('http://ai-box.test:9000', options);

    expect(ollama).toContain('Ollama');
    expect(ollama).not.toMatch(/LM Studio|Unsloth|vLLM/);
    expect(lmStudio).toContain('LM Studio');
    expect(lmStudio).not.toMatch(/Ollama|Unsloth|vLLM/);
    expect(unsloth).toContain('UNSLOTH_CORS_ORIGINS');
    expect(unsloth).toContain('unsloth studio -H 0.0.0.0 -p 8888 --disable-tools');
    expect(unsloth).not.toMatch(/Ollama|LM Studio|vLLM/);
    expect(llamaCpp).toContain('llama.cpp');
    expect(llamaCpp).not.toMatch(/Ollama|LM Studio|Unsloth|vLLM/);
    expect(vllm).toContain('vLLM');
    expect(vllm).toContain('--allowed-origins \'["http://127.0.0.1:8000"]\'');
    expect(vllm).not.toMatch(/Ollama|LM Studio|Unsloth/);
    expect(generic).toContain('this Local AI endpoint');
    expect(generic).not.toMatch(/Ollama|LM Studio|Unsloth|vLLM/);
  });

  it('releases loaded models through each provider native lifecycle contract', async () => {
    globalThis.fetch = vi.fn(async () => jsonResponse({ ok: true }));
    const lmDiscovery = {
      provider: 'lmstudio',
      modelDetails: [
        {
          name: 'qwen/qwen3.6-27b',
          loaded: true,
          loadedInstanceId: 'qwen-instance-1',
          vramAllocated: 18_000_000_000,
          executionLocation: 'lan',
        },
        { name: 'other-model', loaded: false, executionLocation: 'lan' },
      ],
    };

    const lmResult = await releaseLocalAiModels({
      baseUrl: 'http://lmstudio.test/',
      apiKey: 'lm-key',
      discovery: lmDiscovery,
    });

    expect(getLocalAiReleasePlan(lmDiscovery)).toMatchObject({
      providerLabel: 'LM Studio',
      supported: true,
      allocatedVram: 18_000_000_000,
    });
    expect(lmResult).toMatchObject({
      complete: true,
      releasedModels: ['qwen/qwen3.6-27b'],
      failedModels: [],
    });
    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://lmstudio.test/api/v1/models/unload',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ instance_id: 'qwen-instance-1' }),
      }),
    );

    (globalThis.fetch as Mock<FixtureFetch>).mockClear();
    const ollamaResult = await releaseLocalAiModels({
      baseUrl: 'http://ollama.test',
      discovery: {
        provider: 'ollama',
        modelDetails: [{ name: 'qwen3.6:27b', loaded: true, executionLocation: 'lan' }],
      },
    });
    expect(ollamaResult.complete).toBe(true);
    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://ollama.test/api/generate',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ model: 'qwen3.6:27b', prompt: '', stream: false, keep_alive: 0 }),
      }),
    );

    expect(getLocalAiReleasePlan({
      provider: 'openai-compatible',
      modelDetails: [{ name: 'jan-model', loaded: true, executionLocation: 'local' }],
    }).supported).toBe(false);
    expect(localAiEndpointsShareMachine('http://localhost:1234', 'http://127.0.0.1:11434')).toBe(true);
    expect(localAiEndpointsShareMachine('http://[::1]:1234', 'http://localhost:11434')).toBe(true);
    expect(localAiEndpointsShareMachine('http://10.0.0.2:1234', 'http://10.0.0.3:11434')).toBe(false);
  });

  it('automatically releases the previous same-machine backend before the next Local AI task', async () => {
    setAIProvider('ollama');
    rememberLocalAiRuntimeUse({
      baseUrl: 'http://localhost:1234',
      providerId: 'lmstudio',
      model: 'lm-model',
    });
    updateKeyCache('labcharts-ollama', JSON.stringify({
      url: 'http://localhost:11434',
      model: 'ollama-model',
      apiKey: '',
    }));
    setOllamaMainModel('ollama-model');
    const lifecycleEvents: Array<{ action: string; body: unknown }> = [];
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      const href = String(url);
      if (href === 'http://localhost:1234/api/v1/models') {
        return jsonResponse({ models: [
          lmStudioModel('lm-model', [{ id: 'lm-instance', config: { context_length: 32768 } }]),
          lmStudioModel('other-app-model', [{ id: 'other-app-instance', config: { context_length: 8192 } }]),
        ] });
      }
      if (href === 'http://localhost:1234/v1/models') {
        return jsonResponse({ data: [{ id: 'lm-model' }, { id: 'other-app-model' }] });
      }
      if (href === 'http://localhost:1234/api/v1/models/unload') {
        lifecycleEvents.push({ action: 'release', body: JSON.parse(init.body!) });
        return jsonResponse({ ok: true });
      }
      if (href === 'http://localhost:11434/api/v1/models') return jsonResponse({}, { status: 404 });
      if (href === 'http://localhost:11434/v1/models') return jsonResponse({ data: [{ id: 'ollama-model' }] });
      if (href === 'http://localhost:11434/api/tags') {
        return jsonResponse({ models: [{ name: 'ollama-model', details: { context_length: 32768 } }] });
      }
      if (href === 'http://localhost:11434/api/ps') return jsonResponse({ models: [] });
      if (href === 'http://localhost:11434/api/chat') {
        lifecycleEvents.push({ action: 'infer', body: JSON.parse(init.body!) });
        return jsonResponse({
          message: { role: 'assistant', content: '{"markers":[]}' },
          done: true,
          done_reason: 'stop',
        });
      }
      throw new Error(`Unexpected Local AI handoff URL: ${href}`);
    });

    const taskOptions = baseChatOptions({
      jsonMode: true,
      reasoningEffort: 'none',
      preferNativeContext: true,
    });
    await callClaudeAPI(taskOptions);
    await callClaudeAPI(taskOptions);

    expect(lifecycleEvents.map(event => event.action)).toEqual(['release', 'infer', 'infer']);
    expect(lifecycleEvents[0]!.body).toEqual({ instance_id: 'lm-instance' });
    expect(sessionStorage.getItem('labcharts-local-ai-runtime-use')).toBeNull();
  });

  it.each(providerContracts)('routes $name through its expected chat-completion contract', async (contract) => {
    await contract.setup();

    const result = await callClaudeAPI(baseChatOptions(contract.options));
    expect(result).toMatchObject({
      text: 'contract ok',
      usage: { inputTokens: 11, outputTokens: 13 },
      finishReason: 'stop',
      truncated: false,
    });

    const postCalls = (globalThis.fetch as Mock<FixtureFetch>).mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(postCalls).toHaveLength(1);
    const request = providerRequestFromFetchCall();
    contract.assertRequest(request);
    expect(JSON.stringify(request.body)).not.toContain(contract.key);
  });

  it.each(providerContracts.filter(contract => contract.name !== 'Local AI'))(
    'keeps FocusCard reasoning controls compatible with $name',
    async (contract) => {
      await contract.setup();
      let postCount = 0;
      globalThis.fetch = vi.fn(async (_url, init = {}) => {
        if (init.method !== 'POST') return jsonResponse({}, { status: 404 });
        postCount++;
        if (postCount === 1) {
          return jsonResponse({
            error: { message: 'Reasoning is mandatory for this endpoint and cannot be disabled.' },
          }, { status: 400 });
        }
        return chatCompletionResponse('focus answer');
      });

      await expect(callClaudeAPI(baseChatOptions({
        ...contract.options,
        reasoningEffort: 'none',
      }))).resolves.toMatchObject({
        text: 'focus answer',
        diagnostics: { reasoningControlFallback: true },
      });

      const bodies = (globalThis.fetch as Mock<FixtureFetch>).mock.calls
        .filter(([, init]) => init?.method === 'POST')
        .map(([, init]) => JSON.parse(init.body!));
      expect(bodies).toHaveLength(2);
      if (contract.name === 'Venice') {
        expect(bodies[0].reasoning).toEqual({ enabled: false });
        expect(bodies[0]).not.toHaveProperty('reasoning_effort');
      } else if (contract.name === 'OpenRouter') {
        expect(bodies[0].reasoning).toEqual({ effort: 'none' });
        expect(bodies[0]).not.toHaveProperty('reasoning_effort');
      } else {
        expect(bodies[0].reasoning_effort).toBe('none');
      }
      expect(bodies[1]).not.toHaveProperty('reasoning');
      expect(bodies[1]).not.toHaveProperty('reasoning_effort');
    },
  );

  it('retries Local AI JSON requests without structured output when the server rejects it', async () => {
    setAIProvider('ollama');
    setOllamaMainModel('llama3.2');
    let postCount = 0;
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      if (init.method !== 'POST') {
        if (String(url).endsWith('/v1/models')) return jsonResponse({ data: [{ id: 'llama3.2' }] });
        return jsonResponse({}, { status: 404 });
      }
      postCount++;
      if (postCount === 1) {
        return jsonResponse({ error: { message: 'structured output is not supported by this model' } }, { status: 400 });
      }
      return chatCompletionResponse('{"ok":true}');
    });

    await expect(callClaudeAPI(baseChatOptions({ jsonMode: true }))).resolves.toMatchObject({
      text: '{"ok":true}',
      diagnostics: { structuredOutputFallback: true },
    });

    const postCalls = (globalThis.fetch as Mock<FixtureFetch>).mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(postCalls).toHaveLength(2);
    const firstBody = JSON.parse(postCalls[0]![1].body!);
    const fallbackBody = JSON.parse(postCalls[1]![1].body!);
    expect(firstBody.response_format.type).toBe('json_schema');
    expect(fallbackBody).not.toHaveProperty('response_format');
  });

  it('keeps the context-planned output cap for Local AI thinking models', async () => {
    setAIProvider('ollama');
    setOllamaMainModel('thinkingcap-qwen3.6-27b');
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      if (init.method !== 'POST') {
        if (String(url).endsWith('/v1/models')) return jsonResponse({ data: [{ id: 'thinkingcap-qwen3.6-27b' }] });
        return jsonResponse({}, { status: 404 });
      }
      return chatCompletionResponse('short answer');
    });

    await callClaudeAPI(baseChatOptions({ maxTokens: 512, reasoningEffort: 'none' }));

    const postCall = (globalThis.fetch as Mock<FixtureFetch>).mock.calls.find(([, init]) => init?.method === 'POST');
    const body = JSON.parse(postCall![1].body!);
    expect(body.max_tokens).toBe(512);
    expect(body.reasoning_effort).toBe('none');
  });

  it('keeps jsonMode reasoning disabled on Local AI even when a caller defaults to low reasoning', async () => {
    setAIProvider('ollama');
    setOllamaMainModel('qwen/qwen3.8-27b');
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      const href = String(url);
      if (init.method !== 'POST') {
        if (href.endsWith('/api/v1/models')) {
          return jsonResponse({
            models: [lmStudioModel(
              'qwen/qwen3.8-27b',
              [{ id: 'qwen/qwen3.8-27b', config: { context_length: 131072 } }],
              { max_context_length: 262144, capabilities: { reasoning: { allowed_options: ['off', 'low', 'medium', 'xhigh', 'on'], default: 'xhigh' } } },
            )],
          });
        }
        if (href.endsWith('/v1/models')) return jsonResponse({ data: [{ id: 'qwen/qwen3.8-27b' }] });
        return jsonResponse({}, { status: 404 });
      }
      return chatCompletionResponse('{"summary":"ok","explanation":"done"}');
    });

    await callClaudeAPI(baseChatOptions({
      jsonMode: true,
      jsonSchema: { type: 'object', properties: { summary: { type: 'string' } } },
      maxTokens: 700,
      reasoningEffort: 'low',
      strictTokenLimit: true,
      preferNativeContext: true,
      temperature: 0.7,
    }));

    const postCalls = (globalThis.fetch as Mock<FixtureFetch>).mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(postCalls).toHaveLength(1);
    const body = JSON.parse(postCalls[0]![1].body!);
    expect(body.reasoning_effort).toBe('none');
    expect(body.temperature).toBe(0);
    expect(body.max_tokens).toBe(700);
  });

  it('uses the lowest supported effort and expands Local AI output headroom for mandatory-reasoning LM Studio models', async () => {
    setAIProvider('ollama');
    setOllamaMainModel('meta/muse-glimmer');
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      const href = String(url);
      if (init.method !== 'POST') {
        if (href.endsWith('/api/v1/models')) {
          return jsonResponse({
            models: [lmStudioModel(
              'meta/muse-glimmer',
              [{ id: 'meta/muse-glimmer', config: { context_length: 131072 } }],
              { max_context_length: 131072, capabilities: { reasoning: { allowed_options: ['low', 'medium', 'high', 'xhigh'], default: 'high' } } },
            )],
          });
        }
        if (href.endsWith('/v1/models')) return jsonResponse({ data: [{ id: 'meta/muse-glimmer' }] });
        return jsonResponse({}, { status: 404 });
      }
      return chatCompletionResponse('{"summary":"ok","explanation":"done"}');
    });

    await callClaudeAPI(baseChatOptions({
      jsonMode: true,
      jsonSchema: { type: 'object', properties: { summary: { type: 'string' } } },
      maxTokens: 700,
      reasoningEffort: 'low',
      strictTokenLimit: true,
      preferNativeContext: true,
    }));

    const postCalls = (globalThis.fetch as Mock<FixtureFetch>).mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(postCalls).toHaveLength(1);
    const body = JSON.parse(postCalls[0]![1].body!);
    expect(body.reasoning_effort).toBe('low');
    expect(body.max_tokens).toBe(4096);
  });

  it('caps optional mandatory-reasoning headroom to model maxContextLength instead of rejecting fitting requests', async () => {
    setAIProvider('ollama');
    setOllamaMainModel('meta/muse-glimmer');
    let loadedCtx = 4096;
    const postUrls: string[] = [];
    const postBodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      const href = String(url);
      if (init.method === 'POST') {
        postUrls.push(href);
        const parsed = JSON.parse(init.body!);
        postBodies.push(parsed);
        if (href.endsWith('/api/v1/models/unload')) {
          loadedCtx = 0;
          return jsonResponse({ ok: true });
        }
        if (href.endsWith('/api/v1/models/load')) {
          loadedCtx = parsed.context_length;
          return jsonResponse({ ok: true });
        }
        return chatCompletionResponse('{"summary":"ok","explanation":"done"}');
      }
      if (href.endsWith('/api/v1/models')) {
        return jsonResponse({
          models: [lmStudioModel(
            'meta/muse-glimmer',
            loadedCtx > 0 ? [{ id: 'meta/muse-glimmer', config: { context_length: loadedCtx } }] : [],
            { max_context_length: 8192, capabilities: { reasoning: { allowed_options: ['low', 'medium', 'high', 'xhigh'], default: 'high' } } },
          )],
        });
      }
      if (href.endsWith('/v1/models')) return jsonResponse({ data: [{ id: 'meta/muse-glimmer' }] });
      return jsonResponse({}, { status: 404 });
    });

    await expect(callClaudeAPI(baseChatOptions({
      messages: [{ role: 'user', content: 'x'.repeat(17_500) }],
      jsonMode: true,
      maxTokens: 700,
      reasoningEffort: 'low',
      strictTokenLimit: true,
      preferNativeContext: true,
    }))).resolves.toMatchObject({ text: '{"summary":"ok","explanation":"done"}' });

    const loadIndex = postUrls.findIndex(href => href.endsWith('/api/v1/models/load'));
    expect(loadIndex).toBeGreaterThanOrEqual(0);
    expect(postBodies[loadIndex]).toMatchObject({ model: 'meta/muse-glimmer', context_length: 8192 });
    const chatBody = postBodies.at(-1)!;
    expect(chatBody.reasoning_effort).toBe('low');
    expect(chatBody.max_tokens).toBeGreaterThan(700);
    expect(chatBody.max_tokens).toBeLessThan(4096);
  });

  it('retries once with expanded Local AI output headroom when an endpoint ignores reasoning_effort and exhausts max_tokens on thinking', async () => {
    setAIProvider('ollama');
    setOllamaMainModel('unknown-thinker');
    const postBodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      const href = String(url);
      if (init.method !== 'POST') {
        if (href.endsWith('/v1/models')) return jsonResponse({ data: [{ id: 'unknown-thinker' }] });
        return jsonResponse({}, { status: 404 });
      }
      postBodies.push(JSON.parse(init.body!));
      if (postBodies.length === 1) {
        return jsonResponse({
          choices: [{ message: { content: '', reasoning_content: 'cut off mid-thought' }, finish_reason: 'length' }],
          usage: { prompt_tokens: 5200, completion_tokens: 700 },
        });
      }
      return chatCompletionResponse('{"summary":"ok","explanation":"done"}');
    });

    await expect(callClaudeAPI(baseChatOptions({
      jsonMode: true,
      maxTokens: 700,
      reasoningEffort: 'low',
      strictTokenLimit: true,
    }))).resolves.toMatchObject({
      text: '{"summary":"ok","explanation":"done"}',
      usage: { inputTokens: 5211, outputTokens: 713 },
    });

    expect(postBodies).toHaveLength(2);
    expect(postBodies[0]!.reasoning_effort).toBe('none');
    expect(postBodies[0]!.max_tokens).toBe(700);
    expect(postBodies[1]!.reasoning_effort).toBe('none');
    expect(postBodies[1]!.max_tokens).toBe(4096);
  });

  it('surfaces the reasoning-budget error if the Local AI retry still exhausts output on thinking', async () => {
    setAIProvider('ollama');
    setOllamaMainModel('endless-thinker');
    let postCount = 0;
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      const href = String(url);
      if (init.method !== 'POST') {
        if (href.endsWith('/v1/models')) return jsonResponse({ data: [{ id: 'endless-thinker' }] });
        return jsonResponse({}, { status: 404 });
      }
      postCount++;
      return jsonResponse({
        choices: [{ message: { content: '', reasoning_content: 'still thinking' }, finish_reason: 'length' }],
        usage: { prompt_tokens: 5200, completion_tokens: 700 },
      });
    });

    await expect(callClaudeAPI(baseChatOptions({
      jsonMode: true,
      maxTokens: 700,
      reasoningEffort: 'low',
      strictTokenLimit: true,
    }))).rejects.toThrow('Local AI returned reasoning but no final answer');
    expect(postCount).toBe(2);
  });

  it('can remove both unsupported schema and reasoning controls in validation-only retries', async () => {
    setAIProvider('ollama');
    setOllamaMainModel('llama3.2');
    let postCount = 0;
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      if (init.method !== 'POST') {
        if (String(url).endsWith('/v1/models')) return jsonResponse({ data: [{ id: 'llama3.2' }] });
        return jsonResponse({}, { status: 404 });
      }
      postCount++;
      if (postCount === 1) return jsonResponse({ error: { message: 'response_format json_schema unsupported' } }, { status: 400 });
      if (postCount === 2) return jsonResponse({
        error: { message: 'Reasoning is mandatory for this endpoint and cannot be disabled.' },
      }, { status: 422 });
      return chatCompletionResponse('{"ok":true}');
    });

    await expect(callClaudeAPI(baseChatOptions({ jsonMode: true, reasoningEffort: 'none' }))).resolves.toMatchObject({
      diagnostics: { structuredOutputFallback: true, reasoningControlFallback: true },
    });

    const bodies = (globalThis.fetch as Mock<FixtureFetch>).mock.calls
      .filter(([, init]) => init?.method === 'POST')
      .map(([, init]) => JSON.parse(init.body!));
    expect(bodies).toHaveLength(3);
    expect(bodies[0]).toHaveProperty('response_format');
    expect(bodies[1]).not.toHaveProperty('response_format');
    expect(bodies[1]).toHaveProperty('reasoning_effort');
    expect(bodies[2]).not.toHaveProperty('reasoning_effort');
  });

  it('budgets vision inputs and deduplicates LM Studio loaded-instance aliases', async () => {
    const imageEstimate = estimateLocalAiPromptTokens({
      system: 'extract',
      messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] }],
    });
    expect(imageEstimate).toBeGreaterThan(1600);

    // Dense numeric inputs (lab tables) opt into a lower chars-per-token ratio.
    const proseEstimate = estimateLocalAiPromptTokens({
      messages: [{ role: 'user', content: 'x'.repeat(3500) }],
    });
    const denseEstimate = estimateLocalAiPromptTokens({
      messages: [{ role: 'user', content: 'x'.repeat(3500) }],
      promptCharsPerToken: 3,
    });
    expect(proseEstimate).toBe(1006);
    expect(denseEstimate).toBe(1173);

    globalThis.fetch = vi.fn(async url => {
      if (String(url).endsWith('/api/v1/models')) {
        return jsonResponse({ models: [
          {
            type: 'llm',
            key: 'thinkingcap-qwen3.6-27b@q4_k_m',
            size_bytes: 17_741_858_944,
            quantization: { name: 'Q4_K_M' },
            loaded_instances: [{ id: 'thinkingcap-qwen3.6-27b', config: { context_length: 8192 } }],
            max_context_length: 262144,
          },
        ] });
      }
      return jsonResponse({ data: [
        { id: 'thinkingcap-qwen3.6-27b' },
        { id: 'thinkingcap-qwen3.6-27b@q4_k_m' },
      ] });
    });
    const discovery = await checkOpenAICompatible('http://lmstudio.test', '');
    expect(discovery.models).toEqual(['thinkingcap-qwen3.6-27b']);
    expect(discovery.modelDetails[0]).toMatchObject({ loaded: true, contextLength: 8192, maxContextLength: 262144 });
  });

  it('does not send Ollama-only discovery probes to an identified LM Studio server', async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = vi.fn(async url => {
      requestedUrls.push(String(url));
      if (String(url).endsWith('/api/v1/models')) {
        return jsonResponse({ models: [
          lmStudioModel('thinkingcap-qwen3.6-27b', [{ id: 'thinkingcap-qwen3.6-27b', config: { context_length: 8192 } }]),
        ] });
      }
      if (String(url).endsWith('/v1/models')) {
        return jsonResponse({ data: [{ id: 'thinkingcap-qwen3.6-27b' }] });
      }
      throw new Error(`Unexpected discovery URL: ${url}`);
    });

    const discovery = await discoverLocalAI('http://lmstudio.test', '', { force: true });

    expect(discovery.provider).toBe('lmstudio');
    expect(requestedUrls).toEqual([
      'http://lmstudio.test/api/v1/models',
      'http://lmstudio.test/v1/models',
    ]);
    expect(requestedUrls.some(url => url.endsWith('/api/tags') || url.endsWith('/api/ps'))).toBe(false);
  });

  it('identifies Unsloth Studio and reads loaded vision capability from its authenticated status API', async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = vi.fn(async (url, options = {}) => {
      const href = String(url);
      requestedUrls.push(href);
      expect(options.headers).toMatchObject({ Authorization: 'Bearer sk-unsloth-test' });
      if (href.endsWith('/api/v1/models')) return jsonResponse({}, { status: 404 });
      if (href.endsWith('/v1/models')) return jsonResponse({ data: [{
        id: 'unsloth/gemma-4-12b-it-GGUF',
        owned_by: 'unsloth-studio',
        loaded: true,
        context_length: 32768,
      }] });
      if (href.endsWith('/api/inference/status')) return jsonResponse({
        active_model: 'unsloth/gemma-4-12b-it-GGUF',
        is_vision: true,
        context_length: 16384,
      });
      throw new Error(`Unexpected discovery URL: ${href}`);
    });

    const discovery = await discoverLocalAI('http://unsloth.test', 'sk-unsloth-test', { force: true });

    expect(discovery.provider).toBe('unsloth');
    expect(discovery.modelDetails[0]).toMatchObject({
      name: 'unsloth/gemma-4-12b-it-GGUF',
      source: 'unsloth',
      loaded: true,
      vision: true,
      contextLength: 16384,
    });
    expect(requestedUrls).toEqual([
      'http://unsloth.test/api/v1/models',
      'http://unsloth.test/v1/models',
      'http://unsloth.test/api/inference/status',
    ]);
    expect(requestedUrls.some(url => url.endsWith('/api/tags') || url.endsWith('/api/ps'))).toBe(false);
  });

  it('identifies llama.cpp metadata, vision, context, timings, and skips Ollama probes', async () => {
    const requestedUrls: string[] = [];
    const ggufPath = '/home/user/.models/ThinkingCap-Qwen3.8-27B-Q4_K_M.gguf';
    globalThis.fetch = vi.fn(async url => {
      const href = String(url);
      requestedUrls.push(href);
      if (href.endsWith('/api/v1/models')) return jsonResponse({}, { status: 404 });
      if (href.endsWith('/v1/models')) return jsonResponse({
        data: [
          {
            id: ggufPath,
            owned_by: 'llamacpp',
            architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
            meta: { n_ctx: 16384, n_ctx_train: 262144, n_params: 27_320_000_000, size: 17_431_404_544, ftype: 'Q4_K - Medium' },
          },
          { id: 'mmwillet2/Kokoro_GGUF', owned_by: 'llamacpp', task: 'text-to-speech' },
        ],
      });
      if (href.endsWith('/v1/chat/completions')) return jsonResponse({
        choices: [{ message: { content: '<think>checking numbers</think>\nFinal answer' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 120, completion_tokens: 14 },
        timings: { prompt_ms: 820.4, predicted_per_second: 38.5, predicted_n: 14 },
      });
      throw new Error(`Unexpected URL: ${href}`);
    });

    const discovery = await discoverLocalAI('http://localhost:8080', '', { force: true });
    expect(discovery.provider).toBe('llamacpp');
    expect(discovery.models).toEqual([ggufPath]);
    expect(discovery.modelDetails[0]).toMatchObject({
      name: ggufPath,
      displayName: 'ThinkingCap-Qwen3.8-27B-Q4_K_M',
      source: 'llamacpp',
      loaded: true,
      vision: true,
      contextLength: 16384,
      maxContextLength: 262144,
      size: 17_431_404_544,
      sizeSource: 'reported',
      paramSize: '27B',
      quantLevel: 'Q4_K_M',
    });
    expect(requestedUrls.some(url => url.endsWith('/api/tags') || url.endsWith('/api/ps'))).toBe(false);

    await saveOllamaConfig({ url: 'http://localhost:8080', mode: 'llamacpp', model: ggufPath, apiKey: '' });
    setOllamaMainModel(ggufPath);
    const response = await callOpenAICompatibleLocalAPI({
      messages: [{ role: 'user', content: 'hi' }],
      maxTokens: 256,
    });
    expect(response.text).toBe('Final answer');
    expect(response.diagnostics?.performance).toMatchObject({
      tokensPerSecond: 38.5,
      timeToFirstTokenMs: 820,
    });
  });

  it('identifies vLLM max_model_len, alias root metadata, skips Ollama probes, and falls back when tool flags are absent', async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = vi.fn(async url => {
      const href = String(url);
      requestedUrls.push(href);
      if (href.endsWith('/api/v1/models')) return jsonResponse({}, { status: 404 });
      if (href.endsWith('/v1/models')) return jsonResponse({
        object: 'list',
        data: [
          {
            id: 'clinic-chat',
            object: 'model',
            owned_by: 'vllm',
            root: 'Qwen/Qwen3-32B-FP8',
            parent: null,
            max_model_len: 16384,
          },
          {
            id: 'BAAI/bge-m3',
            object: 'model',
            owned_by: 'vllm',
            root: 'BAAI/bge-m3',
            max_model_len: 8192,
          },
        ],
      });
      if (href.endsWith('/v1/chat/completions')) {
        return jsonResponse({
          error: {
            message: '"auto" tool choice requires --enable-auto-tool-choice and --tool-call-parser to be set',
            type: 'BadRequestError',
            code: 400,
          },
        }, { status: 400 });
      }
      throw new Error(`Unexpected URL: ${href}`);
    });

    const discovery = await discoverLocalAI('http://localhost:8000', '', { force: true });
    expect(discovery.provider).toBe('vllm');
    expect(discovery.models).toEqual(['clinic-chat']);
    expect(discovery.modelDetails[0]).toMatchObject({
      name: 'clinic-chat',
      displayName: 'clinic-chat',
      source: 'vllm',
      loaded: true,
      runningStatusKnown: true,
      contextLength: 16384,
      maxContextLength: 16384,
      paramSize: '32B',
      quantLevel: 'FP8',
      size: 32_000_000_000,
      sizeSource: 'estimated',
    });
    expect(requestedUrls.some(url => url.endsWith('/api/tags') || url.endsWith('/api/ps'))).toBe(false);

    await saveOllamaConfig({ url: 'http://localhost:8000', mode: 'vllm', model: 'clinic-chat', apiKey: '' });
    setOllamaMainModel('clinic-chat');
    await expect(callOpenAICompatibleLocalAPI({
      messages: [{ role: 'user', content: 'Check my labs' }],
      maxTokens: 256,
      tools: [{ type: 'function', function: { name: 'lookup', description: 'Look up labs', parameters: { type: 'object', properties: {} } } }],
    })).rejects.toMatchObject({ code: 'ai_tools_unsupported' });
  });

  it('trims output instead of rejecting ordinary Ollama chat at maxContextLength and strips empty think tags', async () => {
    const requestBodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      const href = String(url);
      if (href.endsWith('/api/v1/models') || href.endsWith('/v1/models')) return jsonResponse({}, { status: 404 });
      if (href.endsWith('/api/tags')) return jsonResponse({ models: [{ name: 'qwen3:4b', size: 3e9 }] });
      if (href.endsWith('/api/ps')) return jsonResponse({ models: [{ name: 'qwen3:4b', context_length: 4096 }] });
      if (href.endsWith('/api/show')) return jsonResponse({
        capabilities: ['completion', 'thinking'],
        model_info: { 'qwen3.context_length': 4096 },
      });
      if (href.endsWith('/v1/chat/completions')) {
        const body = JSON.parse(String(init.body || '{}'));
        requestBodies.push(body);
        if (body.stream) {
          return new Response([
            'data: {"choices":[{"delta":{"content":"<think></think>Streamed answer"}}]}',
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":20,"completion_tokens":5}}',
            'data: [DONE]',
          ].join('\n') + '\n', { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
        }
        return jsonResponse({
          choices: [{ message: { content: '<think></think>Direct answer' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 20, completion_tokens: 5 },
        });
      }
      throw new Error(`Unexpected URL: ${href}`);
    });

    await saveOllamaConfig({ url: 'http://localhost:11434', mode: 'ollama', model: 'qwen3:4b', apiKey: '' });
    setOllamaMainModel('qwen3:4b');
    await discoverLocalAI('http://localhost:11434', '', { force: true, probeCapabilities: true });

    const direct = await callOpenAICompatibleLocalAPI({
      messages: [{ role: 'user', content: 'Summarize my glucose.' }],
      maxTokens: 4096,
      reasoningEffort: 'none',
    });
    expect(direct.text).toBe('Direct answer');
    expect(Number(requestBodies[0]!.max_tokens)).toBeLessThan(4096);

    const streamedChunks: string[] = [];
    const streamed = await callOpenAICompatibleLocalAPI({
      messages: [{ role: 'user', content: 'Summarize my glucose.' }],
      maxTokens: 4096,
      reasoningEffort: 'none',
      onStream: chunk => streamedChunks.push(chunk),
    });
    expect(streamed.text).toBe('Streamed answer');
    expect(streamedChunks.at(-1)).toBe('Streamed answer');
  });

  it('filters Unsloth non-chat models, reads resident GPU VRAM, and supports Unsloth unload', async () => {
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      const href = String(url);
      calls.push({ url: href, method: init.method, body: typeof init.body === 'string' ? init.body : undefined });
      if (href.endsWith('/api/v1/models')) return jsonResponse({}, { status: 404 });
      if (href.endsWith('/v1/models')) return jsonResponse({
        data: [
          { id: 'unsloth/Qwen4-35B-A3B-GGUF', owned_by: 'unsloth-studio', quant: 'UD-Q5_K_S', loaded: true },
          { id: 'mmwillet2/Kokoro_GGUF', owned_by: 'unsloth-studio', task: 'text-to-speech', loaded: false },
        ],
      });
      if (href.endsWith('/api/inference/status')) return jsonResponse({
        active_model: 'unsloth/Qwen4-35B-A3B-GGUF',
        context_length: 32768,
        is_vision: true,
        resident_mib: 22528,
        resident_on_gpu: true,
      });
      if (href.endsWith('/models/unload')) return jsonResponse({ status: 'unloaded' });
      throw new Error(`Unexpected URL: ${href}`);
    });

    const discovery = await discoverLocalAI('http://localhost:8888', 'sk-unsloth', { force: true });
    expect(discovery.models).toEqual(['unsloth/Qwen4-35B-A3B-GGUF']);
    expect(discovery.modelDetails[0]).toMatchObject({
      quantLevel: 'UD-Q5_K_S',
      size: Math.round(35 * 0.65 * 1e9),
      vramAllocated: 22528 * 1024 * 1024,
      vision: true,
      loaded: true,
    });

    const release = await releaseLocalAiModels({ baseUrl: 'http://localhost:8888', apiKey: 'sk-unsloth', discovery });
    expect(release.complete).toBe(true);
    expect(calls.find(c => c.url.endsWith('/models/unload'))).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ model: 'unsloth/Qwen4-35B-A3B-GGUF' }),
    });
  });

  it('extracts Ollama maxContextLength from /api/show, honors mandatory reasoning on native Ollama, and retries thinking-only exhaustion', async () => {
    const chatBodies: Array<Record<string, unknown>> = [];
    let chatCall = 0;
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      const href = String(url);
      if (href.endsWith('/api/v1/models') || href.endsWith('/v1/models')) return jsonResponse({}, { status: 404 });
      if (href.endsWith('/api/tags')) return jsonResponse({ models: [{ name: 'gpt-oss:20b', size: 12e9 }] });
      if (href.endsWith('/api/ps')) return jsonResponse({ models: [] });
      if (href.endsWith('/api/show')) return jsonResponse({
        capabilities: ['completion', 'thinking'],
        model_info: { 'gptoss.context_length': 131072 },
      });
      if (href.endsWith('/api/chat')) {
        chatBodies.push(JSON.parse(String(init.body || '{}')));
        chatCall += 1;
        if (chatCall === 1) {
          return jsonResponse({
            message: { content: '', thinking: 'working through lab values' },
            done: true,
            done_reason: 'length',
            prompt_eval_count: 100,
            eval_count: 512,
          });
        }
        return jsonResponse({
          message: { content: '{"testType":"blood"}' },
          done: true,
          done_reason: 'stop',
          prompt_eval_count: 100,
          eval_count: 18,
        });
      }
      throw new Error(`Unexpected URL: ${href}`);
    });

    const discovery = await discoverLocalAI('http://localhost:11434', '', { force: true, probeCapabilities: true });
    expect(discovery.modelDetails[0]).toMatchObject({
      name: 'gpt-oss:20b',
      maxContextLength: 131072,
      reasoning: { allowedOptions: ['low', 'medium', 'high'], default: 'medium' },
    });

    await saveOllamaConfig({ url: 'http://localhost:11434', mode: 'ollama', model: 'gpt-oss:20b', apiKey: '' });
    setOllamaMainModel('gpt-oss:20b');
    const result = await callOpenAICompatibleLocalAPI({
      messages: [{ role: 'user', content: 'classify' }],
      maxTokens: 512,
      jsonMode: true,
      preferNativeContext: true,
      reasoningEffort: 'none',
    });
    expect(result.text).toBe('{"testType":"blood"}');
    expect(chatBodies).toHaveLength(2);
    expect(chatBodies[0]!.think).toBe('low');
    expect((chatBodies[1]!.options as { num_predict: number }).num_predict).toBeGreaterThan((chatBodies[0]!.options as { num_predict: number }).num_predict);
  });

  it('strips rejected stream_options on OpenAI-compatible local servers and recognizes Local AI vision metadata', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = vi.fn(async (_url, init = {}) => {
      const body = JSON.parse(String(init.body || '{}'));
      bodies.push(body);
      if (bodies.length === 1) {
        return jsonResponse({ error: { message: 'Unknown field: stream_options' } }, { status: 400 });
      }
      const sse = 'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    });

    const chunks: string[] = [];
    const res = await callOpenAICompatibleAPI(
      'http://localhost:9000/v1/chat/completions',
      '',
      'local-model',
      'Local AI',
      { messages: [{ role: 'user', content: 'hi' }], onStream: text => chunks.push(text) },
      {},
      { useProxy: false },
    );
    expect(res.text).toBe('OK');
    expect(bodies).toHaveLength(2);
    expect(bodies[0]!.stream_options).toEqual({ include_usage: true });
    expect(bodies[1]!.stream_options).toBeUndefined();

    expect(modelMetadataSupportsVision({ id: 'local-vlm', vision: true } as Parameters<typeof modelMetadataSupportsVision>[0])).toBe(true);
    await saveOllamaConfig({ url: 'http://localhost:11434', mode: 'ollama', model: 'text-only', apiKey: '' });
    const { cacheLocalAiModelDetails } = await import('../js/provider-local-ai-runtime.js');
    cacheLocalAiModelDetails([
      { name: 'text-only', vision: false, contextLength: 8192, maxContextLength: 32768 },
      { name: 'vision-ok', vision: true, contextLength: 16384, maxContextLength: 65536 },
    ], true);
    clearLocalAiDiscovery('http://localhost:11434');
    expect(supportsVision('ollama', 'text-only')).toBe(false);
    expect(supportsVision('ollama', 'vision-ok')).toBe(true);
    expect(supportsVision('ollama', 'unknown-model')).toBe(true);
    expect(getCachedLocalAiModelDetail('http://localhost:11434', 'vision-ok')).toMatchObject({
      name: 'vision-ok',
      vision: true,
      contextLength: 16384,
      maxContextLength: 65536,
    });
    // Switching to another server URL invalidates the persisted catalog for both readers.
    await saveOllamaConfig({ url: 'http://other-local.test:8000', mode: 'vllm', model: 'text-only', apiKey: '' });
    expect(supportsVision('ollama', 'text-only')).toBe(true);
    expect(getCachedLocalAiModelDetail('http://other-local.test:8000', 'vision-ok')).toBeNull();
  });

  it('includes native LM Studio downloads when the OpenAI model list contains only loaded models', async () => {
    globalThis.fetch = vi.fn(async url => {
      if (String(url).endsWith('/api/v1/models')) {
        return jsonResponse({ models: [lmStudioModel('vendor/unloaded-model@q4_k_m', [], { max_context_length: 32768 })] });
      }
      if (String(url).endsWith('/v1/models')) return jsonResponse({ data: [] });
      throw new Error(`Unexpected discovery URL: ${url}`);
    });

    const discovery = await checkOpenAICompatible('http://lmstudio.test', '');

    expect(discovery.provider).toBe('lmstudio');
    expect(discovery.models).toEqual(['vendor/unloaded-model@q4_k_m']);
    expect(discovery.modelDetails[0]).toMatchObject({
      loaded: false,
      maxContextLength: 32768,
      source: 'lmstudio',
    });
  });

  it('reloads LM Studio with expanded context then streams a large import request', async () => {
    setAIProvider('ollama');
    setOllamaMainModel('thinkingcap-qwen3.6-27b');
    let loadedCtx = 8192;
    const lifecycle: Array<[action: string, body: unknown]> = [];
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      const href = String(url);
      if (init.method === 'POST') {
        if (href.endsWith('/api/v1/models/unload')) {
          lifecycle.push(['unload', JSON.parse(init.body!)]);
          return jsonResponse({ ok: true });
        }
        if (href.endsWith('/api/v1/models/load')) {
          const body = JSON.parse(init.body!);
          lifecycle.push(['load', body]);
          loadedCtx = body.context_length;
          return jsonResponse({ ok: true });
        }
        if (href.endsWith('/v1/chat/completions')) {
          lifecycle.push(['chat', JSON.parse(init.body!)]);
          return chatCompletionResponse('{"markers":[]}');
        }
        throw new Error(`Unexpected POST URL: ${href}`);
      }
      if (href.endsWith('/api/v1/models')) {
        return jsonResponse({ models: [lmStudioModel('thinkingcap-qwen3.6-27b@q4_k_m',
          [{ id: 'thinkingcap-qwen3.6-27b', config: { context_length: loadedCtx } }],
          { max_context_length: 262144, capabilities: { reasoning: { allowed_options: ['off', 'on'], default: 'on' } } })] });
      }
      if (href.endsWith('/v1/models')) {
        return jsonResponse({ data: [{ id: 'thinkingcap-qwen3.6-27b' }] });
      }
      return jsonResponse({}, { status: 404 });
    });

    const result = await callClaudeAPI(baseChatOptions(largeLocalImportOptions()));

    // Unload the small-context instance, reload at the planned context, then
    // generate over the streaming-capable compatible endpoint.
    expect(lifecycle.map(([action]) => action)).toEqual(['unload', 'load', 'chat']);
    expect(lifecycle[0]![1]).toEqual({ instance_id: 'thinkingcap-qwen3.6-27b' });
    expect(lifecycle[1]![1]).toEqual({
      model: 'thinkingcap-qwen3.6-27b@q4_k_m',
      context_length: 16384,
    });
    expect(lifecycle[2]![1]).toMatchObject({ model: 'thinkingcap-qwen3.6-27b' });
    expect(result).toMatchObject({
      text: '{"markers":[]}',
      diagnostics: {
        providerApi: 'openai-compatible',
        localPlan: { contextLength: 16384 },
      },
    });
  });

  it('falls back to LM Studio native chat when the load endpoint is missing', async () => {
    setAIProvider('ollama');
    setOllamaMainModel('thinkingcap-qwen3.6-27b');
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      const href = String(url);
      if (init.method === 'POST') {
        if (href.endsWith('/api/v1/models/unload')) return jsonResponse({ ok: true });
        if (href.endsWith('/api/v1/models/load')) return jsonResponse({ error: { message: 'Not found' } }, { status: 404 });
        expect(href).toBe('http://localhost:11434/api/v1/chat');
        return jsonResponse({
          output: [{ type: 'message', content: '{"markers":[]}' }],
          stats: {
            input_tokens: 7200,
            total_output_tokens: 24,
            tokens_per_second: 31.5,
            reasoning_output_tokens: 0,
          },
        });
      }
      if (href.endsWith('/api/v1/models')) {
        return jsonResponse({ models: [lmStudioModel('thinkingcap-qwen3.6-27b@q4_k_m',
          [{ id: 'thinkingcap-qwen3.6-27b', config: { context_length: 8192 } }],
          { max_context_length: 262144, capabilities: { reasoning: { allowed_options: ['off', 'on'], default: 'on' } } })] });
      }
      if (href.endsWith('/v1/models')) {
        return jsonResponse({ data: [{ id: 'thinkingcap-qwen3.6-27b' }] });
      }
      return jsonResponse({}, { status: 404 });
    });

    const result = await callClaudeAPI(baseChatOptions(largeLocalImportOptions()));

    const chatCall = (globalThis.fetch as Mock<FixtureFetch>).mock.calls.find(([url, init]) => init?.method === 'POST' && String(url).endsWith('/api/v1/chat'));
    const body = JSON.parse(chatCall![1].body!);
    expect(body).toMatchObject({
      model: 'thinkingcap-qwen3.6-27b',
      context_length: 16384,
      max_output_tokens: 4096,
      reasoning: 'off',
      stream: false,
      store: false,
    });
    expect(result).toMatchObject({
      text: '{"markers":[]}',
      truncated: false,
      diagnostics: {
        nativeContextOverride: true,
        contextLength: 16384,
        performance: { tokensPerSecond: 31.5 },
        localPlan: { contextLength: 16384 },
      },
    });
  });

  it('refuses inference when LM Studio cannot verify the context after loading', async () => {
    setAIProvider('ollama');
    setOllamaMainModel('thinkingcap-qwen3.6-27b');
    let nativeDiscoveryCalls = 0;
    let loaded = false;
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      const href = String(url);
      if (init.method === 'POST') {
        if (href.endsWith('/api/v1/models/unload')) return jsonResponse({ ok: true });
        if (href.endsWith('/api/v1/models/load')) { loaded = true; return jsonResponse({ ok: true }); }
        if (href.endsWith('/v1/chat/completions')) throw new Error('Inference must not run with an unverified context.');
      }
      if (href.endsWith('/api/v1/models')) {
        nativeDiscoveryCalls++;
        if (nativeDiscoveryCalls > 1) return jsonResponse({ error: 'unavailable' }, { status: 503 });
        return jsonResponse({ models: [lmStudioModel('thinkingcap-qwen3.6-27b@q4_k_m',
          [{ id: 'thinkingcap-qwen3.6-27b', config: { context_length: 8192 } }],
          { max_context_length: 262144 })] });
      }
      if (href.endsWith('/v1/models')) return jsonResponse({ data: [{ id: 'thinkingcap-qwen3.6-27b' }] });
      return jsonResponse({}, { status: 404 });
    });

    await expect(callClaudeAPI(baseChatOptions(largeLocalImportOptions()))).rejects.toThrow(/could not verify its active context length/i);
    expect(loaded).toBe(true);
  });

  it('refuses to load a second copy when the prior LM Studio instance cannot be unloaded', async () => {
    const loadedDetail = { loaded: true, loadedInstanceId: 'big-model-1', nativeModelKey: 'big-model@q4' };
    const modelsBody = (loaded: boolean) => ({ models: [
      lmStudioModel('big-model@q4',
        loaded ? [{ id: 'big-model-1', config: { context_length: 8192 } }] : [],
        { max_context_length: 131072 }),
    ] });

    // Unload fails and the server still reports the instance loaded → refuse.
    globalThis.fetch = vi.fn(async (url, _init = {}) => {
      if (String(url).endsWith('/api/v1/models/unload')) return jsonResponse({ error: 'busy' }, { status: 500 });
      if (String(url).endsWith('/api/v1/models/load')) throw new Error('Load must not run while the old instance is resident.');
      if (String(url).endsWith('/api/v1/models')) return jsonResponse(modelsBody(true));
      return jsonResponse({}, { status: 404 });
    });
    await expect(loadLMStudioModelWithContext(lmStudioLoadFixture(loadedDetail))).rejects.toThrow(/could not unload big-model/i);

    // Unload fails but the instance is already gone (stale state) → proceed.
    globalThis.fetch = vi.fn(async (url, _init = {}) => {
      if (String(url).endsWith('/api/v1/models/unload')) return jsonResponse({ error: 'not found' }, { status: 404 });
      if (String(url).endsWith('/api/v1/models/load')) return jsonResponse({ ok: true });
      if (String(url).endsWith('/api/v1/models')) return jsonResponse(modelsBody(false));
      return jsonResponse({}, { status: 404 });
    });
    await expect(loadLMStudioModelWithContext(lmStudioLoadFixture(loadedDetail))).resolves.toBe(true);

    // Unload fails and discovery cannot verify residency → fail closed.
    globalThis.fetch = vi.fn(async (url, _init = {}) => {
      if (String(url).endsWith('/api/v1/models/unload')) return jsonResponse({ error: 'busy' }, { status: 500 });
      if (String(url).endsWith('/api/v1/models/load')) throw new Error('Load must not run without an authoritative residency check.');
      if (String(url).endsWith('/api/v1/models')) return jsonResponse({ error: 'unavailable' }, { status: 503 });
      return jsonResponse({}, { status: 404 });
    });
    await expect(loadLMStudioModelWithContext(lmStudioLoadFixture(loadedDetail))).rejects.toThrow(/could not verify that big-model was unloaded/i);
  });

  it('flags a native LM Studio response that stopped at the output or context cap as truncated', async () => {
    globalThis.fetch = vi.fn(async () => jsonResponse({
      output: [{ type: 'message', content: '{"markers":[{"rawName":"Potas' }],
      stats: { input_tokens: 11057, total_output_tokens: 1854 },
    }));
    const result = await inferWithLMStudioNativeProvider(lmStudioInferenceFixture(4096, 12912));
    expect(result.truncated).toBe(true);
    expect(result.finishReason).toBe('length');

    const atOutputCap = await inferWithLMStudioNativeProvider(lmStudioInferenceFixture(1854, 65536));
    expect(atOutputCap.truncated).toBe(true);

    const finishedNaturally = await inferWithLMStudioNativeProvider(lmStudioInferenceFixture(4096, 65536));
    expect(finishedNaturally.truncated).toBe(false);
    expect(finishedNaturally.finishReason).toBe(null);
  });

  it('loads sufficient LM Studio context when switching to an unloaded model', async () => {
    setAIProvider('ollama');
    setOllamaMainModel('new-model-q4');
    let loadedCtx = 0;
    const lifecycle: Array<[action: string, body: unknown]> = [];
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      const href = String(url);
      if (init.method === 'POST') {
        if (href.endsWith('/api/v1/models/unload')) {
          lifecycle.push(['unload', JSON.parse(init.body!)]);
          return jsonResponse({ ok: true });
        }
        if (href.endsWith('/api/v1/models/load')) {
          const body = JSON.parse(init.body!);
          lifecycle.push(['load', body]);
          loadedCtx = body.context_length;
          return jsonResponse({ ok: true });
        }
        if (href.endsWith('/v1/chat/completions')) {
          lifecycle.push(['chat', JSON.parse(init.body!)]);
          return chatCompletionResponse('{"markers":[]}');
        }
        throw new Error(`Unexpected POST URL: ${href}`);
      }
      if (href.endsWith('/api/v1/models')) {
        return jsonResponse({ models: [lmStudioModel('new-model-q4',
          loadedCtx > 0 ? [{ id: 'new-model-q4', config: { context_length: loadedCtx } }] : [],
          { max_context_length: 131072, capabilities: { reasoning: { allowed_options: ['on'], default: 'on' } } })] });
      }
      if (href.endsWith('/v1/models')) {
        return jsonResponse({ data: [] });
      }
      return jsonResponse({}, { status: 404 });
    });

    const result = await callClaudeAPI(baseChatOptions(largeLocalImportOptions()));

    // Nothing was loaded, so no unload call precedes the load.
    expect(lifecycle.map(([action]) => action)).toEqual(['load', 'chat']);
    expect(lifecycle[0]![1]).toEqual({
      model: 'new-model-q4',
      context_length: 16384,
    });
    expect(result).toMatchObject({
      text: '{"markers":[]}',
      diagnostics: {
        providerApi: 'openai-compatible',
        localPlan: { contextLength: 16384 },
      },
    });
  });

  it('rejects an unloaded LM Studio model when its maximum context cannot fit the import', async () => {
    setAIProvider('ollama');
    setOllamaMainModel('small-unloaded-model');
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      if (init.method === 'POST') throw new Error('Inference must not start with insufficient context.');
      if (String(url).endsWith('/api/v1/models')) {
        return jsonResponse({ models: [lmStudioModel('small-unloaded-model', [], { max_context_length: 8192 })] });
      }
      if (String(url).endsWith('/v1/models')) return jsonResponse({ data: [] });
      return jsonResponse({}, { status: 404 });
    });

    await expect(callClaudeAPI(baseChatOptions(largeLocalImportOptions()))).rejects.toThrow(/context is too small.*supports up to 8,192/i);
    expect((globalThis.fetch as Mock<FixtureFetch>).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('redacts configured secrets from LM Studio and Ollama native errors', async () => {
    const secret = 'private-local-token-123';
    const commonOptions = {
      messages: [{ role: 'user', content: 'hello' }],
      requestTimeoutMs: 1000,
    };
    globalThis.fetch = vi.fn(async () => jsonResponse({
      error: { message: `provider echoed ${secret}` },
    }, { status: 500 }));
    const lmStudioError = await inferWithLMStudioNativeProvider({
      config: { url: 'http://lmstudio.test', apiKey: secret },
      model: 'local-model',
      opts: commonOptions,
      plan: { maxTokens: 32 },
      contextLength: 4096,
      modelDetail: null,
    }).catch(error => error);
    expect(lmStudioError).toBeInstanceOf(Error);
    expect(lmStudioError.message).toContain('[redacted]');
    expect(lmStudioError.message).not.toContain(secret);

    globalThis.fetch = vi.fn(async () => jsonResponse({ error: `provider echoed ${secret}` }, { status: 500 }));
    const ollamaError = await inferWithOllamaNativeProvider({
      config: { url: 'http://ollama.test', apiKey: secret },
      model: 'local-model',
      opts: commonOptions,
      plan: { maxTokens: 32 },
      contextLength: 4096,
    }).catch(error => error);
    expect(ollamaError).toBeInstanceOf(Error);
    expect(ollamaError.message).toContain('[redacted]');
    expect(ollamaError.message).not.toContain(secret);

    globalThis.fetch = vi.fn(async () => streamResponse([
      `${JSON.stringify({ error: `stream echoed ${secret}` })}\n`,
    ]));
    const ollamaStreamError = await inferWithOllamaNativeProvider({
      config: { url: 'http://ollama.test', apiKey: secret },
      model: 'local-model',
      opts: { ...commonOptions, onStream: vi.fn() },
      plan: { maxTokens: 32 },
      contextLength: 4096,
    }).catch(error => error);
    expect(ollamaStreamError).toBeInstanceOf(Error);
    expect(ollamaStreamError.message).toContain('[redacted]');
    expect(ollamaStreamError.message).not.toContain(secret);
  });

  it.each(['cancelled', 'retired'] as const)('does not dispatch an Ollama request that is already %s', async cause => {
    globalThis.fetch = vi.fn();
    const controller = new AbortController();
    if (cause === 'cancelled') controller.abort(new DOMException('Cancelled', 'AbortError'));
    await expect(inferWithOllamaNativeProvider({
      config: { url: 'http://ollama.test', apiKey: 'synthetic-private-key' },
      model: 'local-model',
      opts: { messages: [{ role: 'user', content: 'synthetic input' }], signal: controller.signal, requestCurrent: () => cause !== 'retired' },
    })).rejects.toMatchObject({ name: 'AbortError' });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('does not retry a rejected Ollama schema after its recipient retires', async () => {
    let current = true;
    globalThis.fetch = vi.fn(async () => {
      current = false;
      return jsonResponse({ error: 'format schema is unsupported' }, { status: 400 });
    });
    await expect(inferWithOllamaNativeProvider({
      config: { url: 'http://ollama.test' },
      model: 'local-model',
      opts: { messages: [{ role: 'user', content: 'synthetic input' }], jsonMode: true, jsonSchema: { type: 'object' }, requestCurrent: () => current },
    })).rejects.toMatchObject({ name: 'AbortError' });
    expect(globalThis.fetch).toHaveBeenCalledOnce();
  });

  it('reports an Ollama streaming response without a readable body', async () => {
    globalThis.fetch = vi.fn(async () => new Response(null, { status: 200 }));

    await expect(inferWithOllamaNativeProvider({
      config: { url: 'http://ollama.test', apiKey: '' },
      model: 'local-model',
      opts: {
        messages: [{ role: 'user', content: 'hello' }],
        onStream: vi.fn(),
        requestTimeoutMs: 1000,
      },
      plan: { maxTokens: 32 },
      contextLength: 4096,
    })).rejects.toThrow('streaming response without a readable body');
  });

  it('uses the native Ollama adapter for imports and normalizes runtime metrics', async () => {
    setAIProvider('ollama');
    setOllamaMainModel('qwen3.6:27b');
    const jsonSchema = {
      type: 'object',
      properties: { markers: { type: 'array' } },
      required: ['markers'],
    };
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      const href = String(url);
      if (init.method === 'POST') {
        expect(href).toBe('http://localhost:11434/api/chat');
        return jsonResponse({
          message: { role: 'assistant', content: '{"markers":[]}' },
          done: true,
          done_reason: 'stop',
          load_duration: 200_000_000,
          prompt_eval_count: 100,
          prompt_eval_duration: 300_000_000,
          eval_count: 50,
          eval_duration: 1_000_000_000,
        });
      }
      if (href.endsWith('/api/v1/models')) return jsonResponse({}, { status: 404 });
      if (href.endsWith('/v1/models')) return jsonResponse({ data: [{ id: 'qwen3.6:27b' }] });
      if (href.endsWith('/api/tags')) {
        return jsonResponse({ models: [{
          name: 'qwen3.6:27b',
          size: 17_420_432_739,
          details: {
            family: 'qwen35',
            format: 'gguf',
            parameter_size: '27.8B',
            quantization_level: 'Q4_K_M',
            context_length: 262144,
          },
          capabilities: ['vision', 'completion', 'thinking'],
        }] });
      }
      if (href.endsWith('/api/ps')) {
        return jsonResponse({ models: [{
          name: 'qwen3.6:27b',
          size_vram: 18_658_487_172,
          context_length: 8192,
        }] });
      }
      return jsonResponse({}, { status: 404 });
    });

    const result = await callClaudeAPI(baseChatOptions({
      jsonMode: true,
      jsonSchema,
      reasoningEffort: 'none',
      preferNativeContext: true,
      maxTokens: 4096,
    }));

    const postCall = (globalThis.fetch as Mock<FixtureFetch>).mock.calls.find(([, init]) => init?.method === 'POST');
    const body = JSON.parse(postCall![1].body!);
    expect(body).toMatchObject({
      model: 'qwen3.6:27b',
      stream: false,
      think: false,
      format: jsonSchema,
      options: {
        num_predict: 4096,
        num_ctx: 8192,
        temperature: 0,
      },
    });
    expect(result).toMatchObject({
      text: '{"markers":[]}',
      usage: { inputTokens: 100, outputTokens: 50 },
      diagnostics: {
        providerApi: 'native',
        nativeContextOverride: false,
        contextLength: 8192,
        performance: {
          tokensPerSecond: 50,
          timeToFirstTokenMs: 500,
          modelLoadMs: 200,
        },
        localPlan: {
          contextLength: 8192,
          maxContextLength: 262144,
        },
      },
    });
    expect((globalThis.fetch as Mock<FixtureFetch>).mock.calls.some(([url]) => String(url).endsWith('/v1/chat/completions'))).toBe(false);
  });

  it('passes a supported reasoning level to Ollama native chat', async () => {
    globalThis.fetch = vi.fn(async () => jsonResponse({
      message: { role: 'assistant', content: 'thoughtful answer' },
      done: true,
      done_reason: 'stop',
    }));

    await inferWithOllamaNativeProvider({
      config: { url: 'http://localhost:11434', apiKey: '' },
      model: 'gpt-oss:20b',
      opts: baseChatOptions({ reasoningEffort: 'high' }),
      plan: { maxTokens: 64 },
      contextLength: 8192,
    });

    expect(requestFromLastFetch().body).toMatchObject({
      model: 'gpt-oss:20b',
      think: 'high',
    });
  });

  it('passes a catalog-supported reasoning level to LM Studio native chat', async () => {
    globalThis.fetch = vi.fn(async () => jsonResponse({
      output: [{ type: 'message', content: 'thoughtful answer' }],
      stats: { input_tokens: 5, total_output_tokens: 7 },
    }));

    await inferWithLMStudioNativeProvider({
      config: { url: 'http://localhost:1234', apiKey: '' },
      model: 'reasoning-model',
      opts: baseChatOptions({ reasoningEffort: 'high' }),
      plan: { maxTokens: 64 },
      contextLength: 8192,
      modelDetail: {
        reasoning: { allowedOptions: ['off', 'low', 'medium', 'high'], default: 'medium' },
      },
    });

    expect(requestFromLastFetch().body).toMatchObject({
      model: 'reasoning-model',
      reasoning: 'high',
    });
  });

  it('selects the lowest supported native LM Studio reasoning effort for mandatory-reasoning JSON requests', async () => {
    globalThis.fetch = vi.fn(async () => jsonResponse({
      output: [{ type: 'message', content: '{"summary":"ok"}' }],
      stats: { input_tokens: 5, total_output_tokens: 7 },
    }));

    await inferWithLMStudioNativeProvider({
      config: { url: 'http://localhost:1234', apiKey: '' },
      model: 'meta/muse-glimmer',
      opts: baseChatOptions({ jsonMode: true, reasoningEffort: 'none' }),
      plan: { maxTokens: 4096 },
      contextLength: 16384,
      modelDetail: {
        reasoning: { allowedOptions: ['low', 'medium', 'high', 'xhigh'], default: 'high' },
      },
    });

    expect(requestFromLastFetch().body).toMatchObject({
      model: 'meta/muse-glimmer',
      reasoning: 'low',
    });
  });

  it('keeps native Ollama imports compatible when schema and thinking controls are unsupported', async () => {
    setAIProvider('ollama');
    setOllamaMainModel('legacy-ollama:8b');
    const postBodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      const href = String(url);
      if (init.method === 'POST') {
        postBodies.push(JSON.parse(init.body!));
        if (postBodies.length === 1) return jsonResponse({ error: 'format schema is unsupported' }, { status: 400 });
        if (postBodies.length === 2) return jsonResponse({ error: 'unknown field think' }, { status: 422 });
        return jsonResponse({
          message: { role: 'assistant', content: '{"markers":[]}' },
          done: true,
          done_reason: 'stop',
        });
      }
      if (href.endsWith('/api/v1/models')) return jsonResponse({}, { status: 404 });
      if (href.endsWith('/v1/models')) return jsonResponse({ data: [{ id: 'legacy-ollama:8b' }] });
      if (href.endsWith('/api/tags')) {
        return jsonResponse({ models: [{
          name: 'legacy-ollama:8b',
          details: { context_length: 32768 },
        }] });
      }
      if (href.endsWith('/api/ps')) {
        return jsonResponse({ models: [{ name: 'legacy-ollama:8b', context_length: 8192 }] });
      }
      return jsonResponse({}, { status: 404 });
    });

    const result = await callClaudeAPI(baseChatOptions({
      jsonMode: true,
      jsonSchema: { type: 'object', properties: { markers: { type: 'array' } } },
      reasoningEffort: 'none',
      preferNativeContext: true,
    }));

    expect(postBodies).toHaveLength(3);
    expect(postBodies[0]!.format).toMatchObject({ type: 'object' });
    expect(postBodies[0]!.think).toBe(false);
    expect(postBodies[1]!.format).toBe('json');
    expect(postBodies[1]!.think).toBe(false);
    expect(postBodies[2]!.format).toBe('json');
    expect(postBodies[2]).not.toHaveProperty('think');
    expect(result).toMatchObject({
      text: '{"markers":[]}',
      diagnostics: {
        providerApi: 'native',
        structuredOutputFallback: true,
        reasoningControlFallback: true,
      },
    });
  });

  it('parses OpenAI-compatible SSE streams without changing provider headers', async () => {
    setAIProvider('openrouter');
    updateKeyCache('labcharts-openrouter-key', 'sk-or-stream');
    setOpenRouterModel('openai/gpt-4o');
    globalThis.fetch = vi.fn(async () => streamResponse([
      'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"lo"},"finish_reason":"max_tokens"}],"usage":{"prompt_tokens":7,"completion_tokens":8}}\n\n',
      'data: [DONE]\n\n',
    ]));
    const onStream = vi.fn();

    await expect(callClaudeAPI({
      messages: [{ role: 'user', content: 'stream please' }],
      maxTokens: 16,
      onStream,
      requestTimeoutMs: 1000,
    })).resolves.toEqual({
      text: 'Hello',
      usage: { inputTokens: 7, outputTokens: 8 },
      finishReason: 'max_tokens',
      truncated: true,
    });

    const request = providerRequestFromFetchCall();
    expect(request.url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(request.headers.Authorization).toBe('Bearer sk-or-stream');
    expect(request.body).toMatchObject({
      model: 'openai/gpt-4o',
      max_tokens: 16,
      stream: true,
      stream_options: { include_usage: true },
    });
    expect(onStream).toHaveBeenNthCalledWith(1, 'Hel');
    expect(onStream).toHaveBeenNthCalledWith(2, 'Hello');
  });

  it('does not let a Venice model override downgrade enabled E2EE', async () => {
    setAIProvider('venice');
    updateKeyCache('labcharts-venice-key', 'sk-venice-e2ee-override');
    setVeniceE2EE(true);
    setVeniceModel('e2ee-private-contract');
    localStorage.setItem('labcharts-venice-models', JSON.stringify([{ id: 'regular-vision-model' }]));
    localStorage.setItem('labcharts-venice-e2ee-models', JSON.stringify([{ id: 'e2ee-private-contract' }]));
    localStorage.setItem('labcharts-venice-models-fetched-at', String(Date.now()));

    await expect(callClaudeAPI(baseChatOptions({
      modelOverride: 'regular-vision-model',
    }))).rejects.toThrow('Venice E2EE is enabled');
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(veniceE2EEMocks.createSession).not.toHaveBeenCalled();
  });

  it('retries transient Venice E2EE attestation gateway failures before sending the completion', async () => {
    vi.useFakeTimers();
    try {
      configureVeniceE2EEFixture('sk-venice-attestation-retry', 'e2ee-retry-contract');
      veniceE2EEMocks.createSession
        .mockRejectedValueOnce(new Error('TEE attestation failed (502)'))
        .mockRejectedValueOnce(new Error('GPU attestation failed: NRAS rejected the GPU evidence (503)'))
        .mockResolvedValueOnce(veniceE2EEMocks.session);

      const expectation = expect(callClaudeAPI(baseChatOptions())).resolves.toMatchObject({ text: 'decrypted:contract ok' });
      await vi.runAllTimersAsync();
      await expectation;

      expect(veniceE2EEMocks.createSession).toHaveBeenCalledTimes(3);
      expect(veniceDcapMocks.createVerifier).toHaveBeenCalledTimes(1);
      expect(veniceNvidiaMocks.createTokenVerifier).toHaveBeenCalledTimes(1);
      expect(veniceNvidiaMocks.createGpuVerifier).toHaveBeenCalledWith({
        tokenVerifier: veniceNvidiaMocks.tokenVerifier,
        fetchImpl: expect.any(Function),
      });
      expect(veniceE2EEMocks.createClient).toHaveBeenCalledWith({
        apiKey: 'sk-venice-attestation-retry',
        dcapVerifier: veniceDcapMocks.verifier,
        requireDcap: true,
        gpuVerifier: veniceNvidiaMocks.gpuVerifier,
        requireGpu: true,
      });
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);

      const nrasFetch = veniceNvidiaMocks.createGpuVerifier.mock.calls[0]![0].fetchImpl;
      (globalThis.fetch as Mock<FixtureFetch>).mockClear();
      await nrasFetch('https://nras.attestation.nvidia.com/v3/attest/gpu', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"evidence":"fixture"}',
      });
      expect(requestFromLastFetch()).toMatchObject({
        url: '/api/proxy',
        init: { method: 'POST' },
        body: {
          url: 'https://nras.attestation.nvidia.com/v3/attest/gpu',
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: '{"evidence":"fixture"}',
        },
      });
      await expect(nrasFetch('https://example.com/not-nras', {
        method: 'POST',
        body: '{"evidence":"fixture"}',
      })).rejects.toThrow('Blocked unexpected NVIDIA NRAS proxy request');
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails closed when client-side Venice DCAP verification is rejected', async () => {
    configureVeniceE2EEFixture('sk-venice-dcap-rejected', 'e2ee-dcap-rejected');
    veniceE2EEMocks.createSession.mockRejectedValueOnce(
      new Error('Attestation verification failed: Full DCAP verification did not complete successfully')
    );

    await expect(callClaudeAPI(baseChatOptions())).rejects.toThrow(
      'Venice E2EE setup failed: Attestation verification failed: Full DCAP verification did not complete successfully'
    );

    expect(veniceE2EEMocks.createSession).toHaveBeenCalledTimes(1);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('fails closed when NVIDIA NRAS verification is rejected', async () => {
    configureVeniceE2EEFixture('sk-venice-nras-rejected', 'e2ee-nras-rejected');
    veniceE2EEMocks.createSession.mockRejectedValueOnce(
      new Error('Attestation verification failed: GPU attestation did not complete successfully')
    );

    await expect(callClaudeAPI(baseChatOptions())).rejects.toThrow(
      'Venice E2EE setup failed: Attestation verification failed: GPU attestation did not complete successfully'
    );

    expect(veniceE2EEMocks.createSession).toHaveBeenCalledTimes(1);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('reports a persistent Venice E2EE attestation outage after bounded retries', async () => {
    vi.useFakeTimers();
    try {
      configureVeniceE2EEFixture('sk-venice-attestation-down', 'e2ee-down-contract');
      veniceE2EEMocks.createSession.mockRejectedValue(new Error('TEE attestation failed (502)'));

      const expectation = expect(callClaudeAPI(baseChatOptions())).rejects.toThrow(
        'Venice E2EE attestation stayed unavailable (502) after 3 attempts. Retry shortly or choose another E2EE model.'
      );
      await vi.runAllTimersAsync();
      await expectation;

      expect(veniceE2EEMocks.createSession).toHaveBeenCalledTimes(3);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('surfaces redacted Venice E2EE SSE provider errors', async () => {
    const secret = 'sk-venice-stream-secret';
    configureVeniceE2EEFixture(secret, 'e2ee-contract-model');
    globalThis.fetch = vi.fn(async () => streamResponse([
      `data: {"error":{"message":"provider echoed ${secret}"}}\n\n`,
    ]));

    let caught;
    try {
      await callClaudeAPI({
        messages: [{ role: 'user', content: 'stream through e2ee' }],
        maxTokens: 16,
        onStream: vi.fn(),
        requestTimeoutMs: 1000,
      });
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain('[redacted]');
    expect((caught as Error).message).not.toContain(secret);
    const request = providerRequestFromFetchCall();
    expect(request.url).toBe('https://api.venice.ai/api/v1/chat/completions');
    expect(request.headers.Authorization).toBe(`Bearer ${secret}`);
    expect(request.body).toMatchObject({
      model: 'e2ee-contract-model',
      max_tokens: 16,
      stream: true,
      stream_options: { include_usage: true },
    });
  });

  it('rejects a Venice E2EE streaming response without a body', async () => {
    configureVeniceE2EEFixture('sk-venice-no-stream', 'e2ee-no-stream-contract');
    globalThis.fetch = vi.fn(async () => new Response(null, { status: 200 }));

    await expect(callClaudeAPI({
      messages: [{ role: 'user', content: 'stream through e2ee' }],
      maxTokens: 16,
      reasoningEffort: 'none',
      onStream: vi.fn(),
      requestTimeoutMs: 1000,
    })).rejects.toThrow('Venice E2EE returned no response stream');
    expect(providerRequestFromFetchCall().body).toMatchObject({
      reasoning: { enabled: false },
      venice_parameters: { disable_thinking: true, strip_thinking_response: true },
    });
  });

  it('returns encrypted Venice reasoning when a reasoning model emits no final content', async () => {
    configureVeniceE2EEFixture('sk-venice-reasoning', 'e2ee-glm-5-2-p');
    globalThis.fetch = vi.fn(async () => streamResponse([
      'data: {"choices":[{"delta":{"reasoning_content":"encrypted-reasoning"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":20,"completion_tokens":12}}\n\n',
      'data: [DONE]\n\n',
    ]));
    const onStream = vi.fn();

    await expect(callClaudeAPI({
      messages: [{ role: 'user', content: 'reason carefully' }],
      maxTokens: 64,
      reasoningEffort: 'high',
      onStream,
      requestTimeoutMs: 1000,
    })).resolves.toEqual({
      text: 'decrypted:encrypted-reasoning',
      usage: { inputTokens: 20, outputTokens: 12 },
      finishReason: 'stop',
      truncated: false,
    });
    expect(onStream).toHaveBeenCalledWith('decrypted:encrypted-reasoning');
    const request = providerRequestFromFetchCall();
    expect(request.body).toMatchObject({
      reasoning_effort: 'high',
      venice_parameters: { enable_e2ee: true },
    });
    expect(request.body).not.toHaveProperty('reasoning');
    expect(request.body).not.toHaveProperty('venice_parameters.disable_thinking');
    expect(request.body).not.toHaveProperty('venice_parameters.strip_thinking_response');
  });

  it.each(['e2ee-glm-5-3-p', 'e2ee-glm-5-2-p'])('omits thinking-disable controls for always-reasoning %s even when reasoningEffort is none', async modelId => {
    configureVeniceE2EEFixture('sk-venice-glm-always-reasoning', modelId);
    globalThis.fetch = vi.fn(async () => streamResponse([
      'data: {"choices":[{"delta":{"content":"encrypted-glm-reply"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
      'data: [DONE]\n\n',
    ]));

    await expect(callClaudeAPI({
      messages: [{ role: 'user', content: 'hi' }],
      maxTokens: 64,
      reasoningEffort: 'none',
      requestTimeoutMs: 1000,
    })).resolves.toMatchObject({ text: 'decrypted:encrypted-glm-reply' });
    const request = providerRequestFromFetchCall();
    expect(request.body).toMatchObject({ venice_parameters: { enable_e2ee: true } });
    expect(request.body).not.toHaveProperty('reasoning');
    expect(request.body).not.toHaveProperty('reasoning_effort');
    expect(request.body).not.toHaveProperty('venice_parameters.disable_thinking');
    expect(request.body).not.toHaveProperty('venice_parameters.strip_thinking_response');
  });

  it.each([
    { reasoningEffort: undefined, expectReasoningDisabled: false },
    { reasoningEffort: 'none', expectReasoningDisabled: true },
    { reasoningEffort: 'low', expectReasoningDisabled: false },
  ])('keeps thinking-disable controls enabled for e2ee-glm-5-3-flash without contradictory reasoning_effort (reasoningEffort=$reasoningEffort)', async ({ reasoningEffort, expectReasoningDisabled }) => {
    configureVeniceE2EEFixture('sk-venice-glm53-flash', 'e2ee-glm-5-3-flash');
    globalThis.fetch = vi.fn(async () => streamResponse([
      'data: {"choices":[{"delta":{"content":"encrypted-glm53-flash-reply"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
      'data: [DONE]\n\n',
    ]));

    await expect(callClaudeAPI({
      messages: [{ role: 'user', content: 'hi' }],
      maxTokens: 64,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      requestTimeoutMs: 1000,
    })).resolves.toMatchObject({ text: 'decrypted:encrypted-glm53-flash-reply' });
    const request = providerRequestFromFetchCall();
    expect(request.body).toMatchObject({
      venice_parameters: { enable_e2ee: true, disable_thinking: true, strip_thinking_response: true },
    });
    expect(request.body).not.toHaveProperty('reasoning_effort');
    if (expectReasoningDisabled) expect(request.body).toMatchObject({ reasoning: { enabled: false } });
    else expect(request.body).not.toHaveProperty('reasoning');
  });

  it('reports an empty Venice E2EE stream instead of silently rendering a blank answer', async () => {
    configureVeniceE2EEFixture('sk-venice-empty', 'e2ee-empty-contract');
    globalThis.fetch = vi.fn(async () => streamResponse([
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
      'data: [DONE]\n\n',
    ]));

    await expect(callClaudeAPI({
      messages: [{ role: 'user', content: 'empty response' }],
      maxTokens: 64,
      onStream: vi.fn(),
      requestTimeoutMs: 1000,
    })).rejects.toThrow('stream ended without encrypted response content');
  });

  it('allows long Venice reasoning streams to reach their final answer', async () => {
    configureVeniceE2EEFixture('sk-venice-runaway', 'e2ee-glm-runaway');
    const reasoningEvents = Array.from({ length: 160 }, (_, index) =>
      `data: {"choices":[{"delta":{"reasoning_content":"encrypted-r${index}"}}]}\n\n`
    );
    reasoningEvents.push(
      'data: {"choices":[{"delta":{"content":"encrypted-final-answer"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":120,"completion_tokens":240}}\n\n',
      'data: [DONE]\n\n'
    );
    globalThis.fetch = vi.fn(async () => streamResponse(reasoningEvents));

    await expect(callClaudeAPI({
      messages: [{ role: 'user', content: 'runaway reasoning' }],
      maxTokens: 16384,
      onStream: vi.fn(),
      requestTimeoutMs: 1000,
    })).resolves.toMatchObject({
      text: 'decrypted:encrypted-final-answer',
      usage: { inputTokens: 120, outputTokens: 240 },
      finishReason: 'stop',
    });
    expect((globalThis as ProviderTestGlobals)._veniceLastStreamDiagnostics).toMatchObject({
      contentChunks: 1,
      reasoningChunks: 160,
      status: 'complete',
    });
  });

  it('routes advertised Routstr Tinfoil models through attested EHBP with a plaintext model hint', async () => {
    const secret = 'sk-routstr-private-contract';
    setAIProvider('routstr');
    updateKeyCache('labcharts-routstr-key', secret);
    localStorage.setItem('labcharts-routstr-node', 'https://private-node.example/');
    localStorage.setItem('labcharts-routstr-private-models', JSON.stringify([{ id: 'tinfoil-glm-5-2' }]));
    setRoutstrModel('tinfoil-glm-5-2');

    await expect(callClaudeAPI(baseChatOptions({ webSearch: true, reasoningEffort: 'high' }))).resolves.toMatchObject({
      text: 'contract ok',
      usage: { inputTokens: 11, outputTokens: 13 },
    });

    expect(createTinfoilSecureFetchMock).toHaveBeenCalledWith({ baseUrl: 'https://private-node.example' });
    const request = providerRequestFromFetchCall();
    expect(request.url).toBe('https://private-node.example/v1/chat/completions');
    expect(request.headers).toMatchObject({
      Authorization: `Bearer ${secret}`,
      'Content-Type': 'application/json',
      'X-Routstr-Model': 'tinfoil-glm-5-2',
    });
    expect(request.body).toMatchObject({ model: 'glm-5-2', max_tokens: 32, reasoning_effort: 'high' });
    expect(request.body).not.toHaveProperty('plugins');
    expect((globalThis as ProviderTestGlobals)._routstrAttestation).toMatchObject({ securityVerified: true });
    expect(isRoutstrPrivateModeActive()).toBe(true);
    expect(supportsVision()).toBe(false);
  });

  it('caps Routstr private output reservations and extends only the default request timeout', async () => {
    setAIProvider('routstr');
    updateKeyCache('labcharts-routstr-key', 'sk-routstr-reservation-contract');
    localStorage.setItem('labcharts-routstr-node', 'https://private-node.example');
    setRoutstrModel('tinfoil-glm-5-2');
    const timeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const options = baseChatOptions({ maxTokens: 16384 });
    delete (options as Partial<typeof options>).requestTimeoutMs;

    await callClaudeAPI(options);

    expect(providerRequestFromFetchCall().body).toMatchObject({ max_tokens: 4096 });
    expect(timeoutSpy).toHaveBeenCalledWith(expect.any(Function), 180000);
    timeoutSpy.mockRestore();
  });

  it('reports failed private requests so visible Routstr balances can settle automatically', async () => {
    setAIProvider('routstr');
    updateKeyCache('labcharts-routstr-key', 'sk-routstr-failed-contract');
    localStorage.setItem('labcharts-routstr-node', 'https://private-node.example');
    setRoutstrModel('tinfoil-glm-5-2');
    createTinfoilSecureFetchMock.mockResolvedValue({
      verification: { securityVerified: true },
      fetch: vi.fn(async () => { throw new TypeError('connection dropped'); }),
    });
    let settledDetail: unknown = null;
    const listener = (event: Event) => { settledDetail = (event as CustomEvent<unknown>).detail; };
    globalThis.addEventListener('labcharts-routstr-request-settled', listener);

    await expect(callClaudeAPI(baseChatOptions())).rejects.toThrow('temporary reservation');

    globalThis.removeEventListener('labcharts-routstr-request-settled', listener);
    expect(settledDetail).toMatchObject({ failed: true, modelId: 'tinfoil-glm-5-2' });
  });

  it('explains a long encrypted connection failure without retrying the billable request', async () => {
    setAIProvider('routstr');
    updateKeyCache('labcharts-routstr-key', 'sk-routstr-slow-contract');
    localStorage.setItem('labcharts-routstr-node', 'https://private-node.example');
    setRoutstrModel('tinfoil-glm-5-2');
    let now = 1000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const secureFetch = vi.fn(async () => {
      now = 62000;
      throw new TypeError('Failed to fetch');
    });
    createTinfoilSecureFetchMock.mockResolvedValue({
      verification: { securityVerified: true },
      fetch: secureFetch,
    });

    await expect(callClaudeAPI(baseChatOptions())).rejects.toThrow(
      'encrypted Routstr connection ended after 61s before tinfoil-glm-5-2 returned a response'
    );
    expect(secureFetch).toHaveBeenCalledOnce();
  });

  it('separates node-advertised Routstr Tinfoil models from the regular catalog', async () => {
    localStorage.setItem('labcharts-routstr-node', 'https://catalog.example');
    globalThis.fetch = vi.fn(async () => jsonResponse({ data: [
      { id: 'claude-sonnet-5', name: 'Claude', enabled: true, pricing: { prompt: '0.000001', completion: '0.000002' } },
      { id: 'tinfoil-glm-5-2', name: 'Private GLM', enabled: true, pricing: { prompt: '0.000003', completion: '0.000004' } },
      { id: 'tinfoil-disabled', name: 'Disabled', enabled: false },
    ] }));

    await expect(fetchRoutstrModels()).resolves.toEqual([
      expect.objectContaining({ id: 'claude-sonnet-5' }),
    ]);
    expect(JSON.parse(localStorage.getItem('labcharts-routstr-private-models')!)).toEqual([
      expect.objectContaining({ id: 'tinfoil-glm-5-2' }),
    ]);
    expect(JSON.parse(localStorage.getItem('labcharts-routstr-pricing')!)).toMatchObject({
      'claude-sonnet-5': { input: 1, output: 2 },
      'tinfoil-glm-5-2': { input: 3, output: 4 },
    });
  });

  it('fails before fetch for missing keys and redacts configured secrets from provider errors', async () => {
    setAIProvider('openrouter');
    setOpenRouterModel('openai/gpt-4o');

    await expect(callClaudeAPI(baseChatOptions())).rejects.toThrow('No OpenRouter API key configured');
    expect(globalThis.fetch).not.toHaveBeenCalled();

    const secret = 'sk-or-contract-secret';
    updateKeyCache('labcharts-openrouter-key', secret);
    globalThis.fetch = vi.fn(async () => jsonResponse({
      error: { message: `upstream echoed ${secret}` },
    }, { status: 500 }));

    let caught;
    try {
      await callClaudeAPI(baseChatOptions());
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain('[redacted]');
    expect((caught as Error).message).not.toContain(secret);
    const request = providerRequestFromFetchCall();
    expect(request.headers.Authorization).toBe(`Bearer ${secret}`);
  });

  it('lets a trusted edition replace the OpenRouter transport after authorization', async () => {
    const secret = 'sk-managed-transport-contract';
    const callProvider = vi.fn(async () => ({
      text: 'edition transport',
      usage: { inputTokens: 2, outputTokens: 3 },
      finishReason: 'stop',
      truncated: false,
    }));
    configureAppExtension({
      id: 'managed-transport-test',
      ai: {
        isCredentialOwned: provider => provider === 'openrouter',
        requestProcessingApproval: async () => true,
        authorizeRequest: async () => true,
        isProviderCallOwned: ({ provider }) => provider === 'openrouter',
        callProvider,
      },
    });
    setAIProvider('openrouter');
    setOpenRouterModel('reviewed/model');
    updateKeyCache('labcharts-openrouter-key', secret);

    await expect(callClaudeAPI(baseChatOptions())).resolves.toMatchObject({ text: 'edition transport' });
    expect(callProvider).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'openrouter',
      credential: secret,
      model: 'reviewed/model',
    }));
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('lets a trusted edition own an OpenRouter-shaped call without a browser credential', async () => {
    const callProvider = vi.fn(async ({ credential }) => ({
      text: credential ? 'unexpected credential' : 'credentialless edition transport',
      usage: { inputTokens: 2, outputTokens: 3 },
      finishReason: 'stop',
      truncated: false,
    }));
    configureAppExtension({
      id: 'credentialless-managed-transport-test',
      ai: {
        isCredentialOwned: provider => provider === 'openrouter',
        requestProcessingApproval: async () => true,
        authorizeRequest: async () => true,
        isProviderCallOwned: ({ provider }) => provider === 'openrouter',
        callProvider,
      },
    });
    setAIProvider('openrouter');
    setOpenRouterModel('reviewed/model');

    await expect(callClaudeAPI(baseChatOptions())).resolves.toMatchObject({ text: 'credentialless edition transport' });
    expect(callProvider).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'openrouter',
      credential: '',
      model: 'reviewed/model',
    }));
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('does not invoke an edition-owned transport when extension authorization fails', async () => {
    const callProvider = vi.fn();
    configureAppExtension({
      id: 'denied-managed-transport-test',
      ai: {
        authorizeRequest: async () => false,
        isProviderCallOwned: ({ provider }) => provider === 'openrouter',
        callProvider,
      },
    });
    setAIProvider('openrouter');
    setOpenRouterModel('reviewed/model');

    await expect(callClaudeAPI(baseChatOptions())).rejects.toThrow(/not authorized/i);
    expect(callProvider).not.toHaveBeenCalled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('merges OpenRouter server web_search with client tools, extracts citations, and falls back when unsupported', async () => {
    setAIProvider('openrouter');
    updateKeyCache('labcharts-openrouter-key', 'sk-or-web-tools');
    setOpenRouterModel('openai/gpt-5.5');
    const clientTool = {
      type: 'function' as const,
      function: { name: 'getbased_read_labs', description: 'Read labs', parameters: { type: 'object', properties: {} } },
    };
    const sse = [
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'Vitamin D guidance ', annotations: [{ type: 'url_citation', url_citation: { url: 'https://endocrine.org/guidelines', title: 'Endocrine Society', content: '2024 guideline excerpt' } }, { type: 'url_citation', url_citation: { url: 'javascript:alert(1)', title: 'Bad' } }] } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'is updated.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 6 } })}`,
      'data: [DONE]',
    ].join('\n');
    const bodies: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(sse));
          controller.close();
        },
      }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    });

    const streamed: string[] = [];
    const result = await callClaudeAPI({
      ...baseChatOptions({ webSearch: true, tools: [clientTool], forceNonStream: false, onStream: (text: string) => streamed.push(text) }),
    });
    expect(result).toMatchObject({
      text: 'Vitamin D guidance is updated.',
      webCitations: [{ url: 'https://endocrine.org/guidelines', title: 'Endocrine Society', content: '2024 guideline excerpt' }],
    });
    expect(bodies[0]).toMatchObject({
      tools: [clientTool, { type: 'openrouter:web_search' }],
      tool_choice: 'auto',
    });

    // When an OpenRouter endpoint rejects web_search via parameter-routing 404,
    // strip only the server web_search tool and retain client function tools.
    const fallbackBodies: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, 'fetch')
      .mockImplementationOnce(async (_url, init) => {
        fallbackBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
        return new Response(JSON.stringify({ error: { message: 'No endpoints found that can handle the requested parameters' } }), { status: 404 });
      })
      .mockImplementationOnce(async (_url, init) => {
        fallbackBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
        return new Response(JSON.stringify({ choices: [{ message: { content: 'Answered without web search.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 4, completion_tokens: 5 } }), { status: 200 });
      });

    const fallback = await callClaudeAPI(baseChatOptions({ webSearch: true, tools: [clientTool] }));
    expect(fallback).toMatchObject({
      text: 'Answered without web search.',
      diagnostics: expect.objectContaining({ webSearchFallback: true }),
    });
    expect(fallbackBodies).toHaveLength(2);
    expect(fallbackBodies[0]!.tools).toEqual([clientTool, { type: 'openrouter:web_search' }]);
    expect(fallbackBodies[1]!.tools).toEqual([clientTool]);
  });

  it('extracts Venice web_search_citations and strips venice web search on 400 rejection', async () => {
    setAIProvider('venice');
    updateKeyCache('labcharts-venice-key', 'sk-venice-web');
    setVeniceE2EE(false);
    setVeniceModel('llama-3.3-70b');
    localStorage.setItem('labcharts-venice-models', JSON.stringify([{ id: 'llama-3.3-70b' }]));
    localStorage.setItem('labcharts-venice-e2ee-models', '[]');

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
      choices: [{ message: { content: 'Cited answer^1^' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 4 },
      venice_parameters: {
        web_search_citations: [
          { url: 'https://pubmed.ncbi.nlm.nih.gov/12345/', title: 'PubMed Study', content: 'Abstract snippet' },
          { url: 'https://pubmed.ncbi.nlm.nih.gov/12345/', title: 'Duplicate' },
        ],
      },
    }), { status: 200 }));

    const cited = await callClaudeAPI(baseChatOptions({ webSearch: true }));
    expect(cited).toMatchObject({
      text: 'Cited answer^1^',
      webCitations: [{ url: 'https://pubmed.ncbi.nlm.nih.gov/12345/', title: 'PubMed Study', content: 'Abstract snippet' }],
    });

    const retryBodies: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, 'fetch')
      .mockImplementationOnce(async (_url, init) => {
        retryBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
        return new Response(JSON.stringify({ error: { message: 'enable_web_search is not supported for this model' } }), { status: 400 });
      })
      .mockImplementationOnce(async (_url, init) => {
        retryBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
        return new Response(JSON.stringify({ choices: [{ message: { content: 'Fallback ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 4, completion_tokens: 3 } }), { status: 200 });
      });

    const retried = await callClaudeAPI(baseChatOptions({ webSearch: true }));
    expect(retried).toMatchObject({
      text: 'Fallback ok',
      diagnostics: expect.objectContaining({ webSearchFallback: true }),
    });
    expect(retryBodies[1]).not.toHaveProperty('venice_parameters');
  });

  it('passes normalized webSearch: false to both edition authorization and callProvider in jsonMode', async () => {
    const authorizeRequest = vi.fn(async () => true);
    const callProvider = vi.fn(async () => ({
      text: '{"ok":true}',
      usage: { inputTokens: 3, outputTokens: 2 },
      finishReason: 'stop',
      truncated: false,
    }));
    configureAppExtension({
      id: 'json-mode-websearch-sync-test',
      ai: {
        isCredentialOwned: provider => provider === 'openrouter',
        requestProcessingApproval: async () => true,
        authorizeRequest,
        isProviderCallOwned: ({ provider }) => provider === 'openrouter',
        callProvider,
      },
    });
    setAIProvider('openrouter');
    setOpenRouterModel('reviewed/model');

    await expect(callClaudeAPI(baseChatOptions({ jsonMode: true, webSearch: true }))).resolves.toMatchObject({ text: '{"ok":true}' });
    expect(authorizeRequest).toHaveBeenCalledWith(expect.objectContaining({
      webSearch: false,
      request: expect.objectContaining({ webSearch: false }),
    }));
    expect(callProvider).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({ webSearch: false }),
    }));
  });
});
