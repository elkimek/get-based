// @vitest-environment jsdom
import { EventEmitter } from 'node:events';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { VoiceGpu, VoiceReply, VoiceRequest } from '../types/voice-local.js';
import type { Recognizer, TransformersModule } from '../js/voice-local-stt-worker.js';
import type { KokoroModule, Synthesizer } from '../js/voice-local-tts-worker.js';
import type { HermesGatewaySocket } from '../lib/hermes-gateway-client.js';
import type { OpenRouterSettingsSnapshot, OpenRouterSettingsView } from '../js/openrouter-settings-contract.js';
import type { OpenRouterKeyServices } from '../js/openrouter-key-controller.js';
import type { BenchmarkView } from '../js/import-benchmark-contract.js';
import type { BenchmarkRun, BenchmarkRunState } from '../js/import-benchmark-run.js';

interface TinfoilClientFixture {
  options: { baseURL?: unknown; attestationBundleURL?: unknown };
  ready: Mock<() => Promise<void>>;
  reset: Mock<() => void>;
}

const hoisted = vi.hoisted(() => ({
  sttPipeline: vi.fn<TransformersModule['pipeline']>(),
  sttEnv: {
    backends: {
      onnx: {
        wasm: {} as Partial<TransformersModule['env']['backends']['onnx']['wasm']>,
        webgpu: {} as NonNullable<TransformersModule['env']['backends']['onnx']['webgpu']>,
      },
    },
  },
  ttsLoad: vi.fn<KokoroModule['KokoroTTS']['from_pretrained']>(),
  ttsPush: vi.fn(),
  ttsClose: vi.fn(),
  tinfoilClients: [] as TinfoilClientFixture[],
  tinfoilVerification: { securityVerified: true, hpkePublicKey: 'hpke-key-1' },
  tinfoilReadyImpl: null as (() => Promise<void>) | null,
  tinfoilEncrypt: vi.fn(async (request: Request) => ({ request, context: { sender: true } })),
  tinfoilDecrypt: vi.fn(async (response: Response) => response),
  tinfoilExtractToken: vi.fn(async () => ({ token: true })),
  tinfoilFromPublicKeyHex: vi.fn(),
  verifyRoutstrAnnouncement: vi.fn((_event?: unknown) => true),
  hasAssistantFeatureProvider: vi.fn(() => true),
  getAssistantFeatureIdentity: vi.fn(() => ({
    provider: 'codex-agent',
    modelId: 'cli-default',
    modelDisplay: 'CLI default',
    providerDisplay: 'Codex',
    agentId: 'codex',
    subscription: true,
  })),
  callAssistantFeatureAI: vi.fn(),
  extractPDFText: vi.fn(async () => 'Glucose 92 mg/dL'),
  parseLabPDFWithAI: vi.fn(),
}));

vi.mock('https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.0', () => ({
  pipeline: hoisted.sttPipeline,
  env: hoisted.sttEnv,
}));

vi.mock('https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/dist/kokoro.web.js', () => ({
  KokoroTTS: { from_pretrained: hoisted.ttsLoad },
  TextSplitterStream: class { push = hoisted.ttsPush; close = hoisted.ttsClose; },
}));

vi.mock('../vendor/tinfoil-browser.js', () => ({
  SecureClient: class SecureClient {
    constructor(options: TinfoilClientFixture['options']) {
      (this as unknown as TinfoilClientFixture).options = options;
      (this as unknown as TinfoilClientFixture).ready = vi.fn(async () => {
        if (hoisted.tinfoilReadyImpl) await hoisted.tinfoilReadyImpl();
      });
      (this as unknown as TinfoilClientFixture).reset = vi.fn();
      hoisted.tinfoilClients.push(this as unknown as TinfoilClientFixture);
    }
    getVerificationDocument() { return hoisted.tinfoilVerification; }
    getBaseURL() { return (this as unknown as TinfoilClientFixture).options.baseURL; }
    getEnclaveURL() { return 'https://verified-enclave.example'; }
  },
}));

vi.mock('../vendor/ehbp-browser.js', () => {
  class KeyConfigMismatchError extends Error {}
  return {
    Identity: { fromPublicKeyHex: hoisted.tinfoilFromPublicKeyHex },
    KeyConfigMismatchError,
    PROTOCOL: {
      PROBLEM_JSON_MEDIA_TYPE: 'application/problem+json',
      KEY_CONFIG_PROBLEM_TYPE: 'urn:ietf:params:ehbp:error:key-config',
      RESPONSE_NONCE_HEADER: 'Ehbp-Response-Nonce',
    },
    decryptResponseWithToken: hoisted.tinfoilDecrypt,
    extractSessionRecoveryToken: hoisted.tinfoilExtractToken,
  };
});

vi.mock('../js/routstr-validation.js', () => ({
  canonicalRoutstrUrl: (url: string) => url.replace(/\/+$/, ''),
  verifyRoutstrAnnouncement: hoisted.verifyRoutstrAnnouncement,
}));

vi.mock('../js/ai-feature-routing.js', () => ({
  hasAssistantFeatureProvider: hoisted.hasAssistantFeatureProvider,
  getAssistantFeatureIdentity: hoisted.getAssistantFeatureIdentity,
  callAssistantFeatureAI: hoisted.callAssistantFeatureAI,
}));

vi.mock('../js/import-loader.js', () => ({
  loadPdfImport: async () => ({
    extractPDFText: hoisted.extractPDFText,
    parseLabPDFWithAI: hoisted.parseLabPDFWithAI,
  }),
}));

vi.mock('../js/context-card-editor-ui.js', () => ({
  loadContextEditorStylesheet: async () => {},
}));

vi.mock('../js/image-utils.js', () => ({
  isValidImageType: () => true,
  resizeImage: async () => ({ base64: 'AAAA', mediaType: 'image/png' }),
  formatImageBlock: (base64: string, mediaType: string) => ({ type: 'image', base64, mediaType }),
  buildVisionContent: (_blocks: unknown[], text: string) => text,
}));

import { bodyMeasurementRecords } from '../js/body-measurement-model.js';
import { fetchGoogleHealthDailyRange } from '../js/wearables-google-health.js';
import { fetchPolarDailyRange } from '../js/wearables-polar.js';
import { fetchWithingsDailyRange } from '../js/wearables-withings.js';
import { deleteWearablesDB, getDaily, upsertDailyBatch } from '../js/wearables-store.js';
import {
  clearPendingSupplementImport,
  fetchSupplementFromURL,
  getPendingSupplementImport,
  scanSupplementLabel,
} from '../js/supplement-import-controller.js';
import { buildCompactSupplementContextRecords, buildSupplementAIContext } from '../js/supplement-context.js';
import { clearTinfoilSecureFetchCache, createTinfoilSecureFetch } from '../js/tinfoil-secure-fetch.js';
import { clearNodeCache, discoverNodes } from '../js/nostr-discovery.js';
import { HermesGatewayClient } from '../lib/hermes-gateway-client.js';
import { saveOpenRouterSettingsKey } from '../js/openrouter-key-controller.js';
import {
  runBundledImportReferenceBenchmark,
  scoreReferenceImport,
} from '../js/import-reference-benchmark.js';
import { formatBenchmarkDuration, importBenchmarkView } from '../js/import-benchmark-data.js';
import { deleteImportBenchmarks, finishImportBenchmark, persistImportBenchmarks, startImportBenchmark } from '../js/import-benchmarks.js';
import { createImportBenchmarksController } from '../js/import-benchmark-controller.js';
import { state } from '../js/state.js';
import { createDefaultProfileData } from '../js/profile.js';
import { profileStorageKey } from '../js/profile-storage-key.js';
import { saveImportedData } from '../js/data.js';
import { encryptedGetItem } from '../js/crypto.js';

const realFetch = globalThis.fetch;

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  document.body.replaceChildren();
  clearPendingSupplementImport();
  clearTinfoilSecureFetchCache();
  clearNodeCache();
  hoisted.tinfoilClients.length = 0;
  hoisted.tinfoilVerification = { securityVerified: true, hpkePublicKey: 'hpke-key-1' };
  hoisted.tinfoilReadyImpl = null;
  hoisted.tinfoilFromPublicKeyHex.mockResolvedValue({
    encryptRequestWithContext: hoisted.tinfoilEncrypt,
  });
  hoisted.verifyRoutstrAnnouncement.mockReturnValue(true);
  hoisted.hasAssistantFeatureProvider.mockReturnValue(true);
  hoisted.getAssistantFeatureIdentity.mockReturnValue({
    provider: 'codex-agent',
    modelId: 'cli-default',
    modelDisplay: 'CLI default',
    providerDisplay: 'Codex',
    agentId: 'codex',
    subscription: true,
  });
});

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
  clearPendingSupplementImport();
  clearTinfoilSecureFetchCache();
  clearNodeCache();
});

describe('1. body-measurement-model tombstone timestamp comparison', () => {
  it('keeps newer re-added readings visible over older tombstones and hides readings covered by newer .all deletions even when exact === 0', () => {
    const field = 'waist_standing_midpoint';
    const d1 = '2026-09-20';
    const d2 = '2026-09-21';
    const d3 = '2026-09-22';
    const rows = bodyMeasurementRecords({
      manualBodyReadings: {
        // Re-added after older exact tombstone (2000 > 1000) -> visible
        [`${field}.${d1}`]: { value: 84, updatedAt: 2000 },
        // Earlier exact === 0 clear, then newer .all tombstone (3000 >= 2500) -> hidden
        [`${field}.${d2}`]: { value: 86, updatedAt: 2500 },
        // Newer reading after .all tombstone (3500 > 3000) -> visible
        [`${field}.${d3}`]: { value: 85, updatedAt: 3500 },
      },
      manualMetricTombstones: {
        [`${field}.${d1}`]: 1000,
        [`${field}.${d2}`]: 0,
        [`${field}.all`]: 3000,
      },
    }, 'waist');
    expect(rows.map(row => row.date)).toEqual([d3]);

    // Reading newer than older exact tombstone with no .all tombstone stays visible.
    const readdedOnly = bodyMeasurementRecords({
      manualBodyReadings: {
        [`${field}.${d1}`]: { value: 84, updatedAt: 2000 },
      },
      manualMetricTombstones: {
        [`${field}.${d1}`]: 1000,
      },
    }, 'waist');
    expect(readdedOnly).toHaveLength(1);
    expect(readdedOnly[0]!.valueCm).toBe(84);
  });
});

describe('2. local voice STT & TTS workers serialization, validation, and cache matching', () => {
  type ReceiveVoiceRequest = (event: { origin: string; data: VoiceRequest }) => Promise<void>;

  it('STT worker disposes in-flight recognizer on concurrent dispose, validates audio, and reuses WASM cache when allowWebGpuFallback is false', async () => {
    vi.resetModules();
    const dispose = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const createdRecognizer: Recognizer = Object.assign(
      vi.fn<Recognizer>().mockResolvedValue({ text: 'ok' }),
      { dispose },
    );
    const loadGate = deferred<Recognizer>();
    hoisted.sttPipeline.mockReset()
      .mockReturnValueOnce(loadGate.promise)
      .mockResolvedValue(createdRecognizer);
    hoisted.sttEnv.backends.onnx = { wasm: {}, webgpu: {} };

    let receive!: ReceiveVoiceRequest;
    const post = vi.fn<(message: VoiceReply, transfer?: Transferable[]) => void>();
    vi.stubGlobal('self', {
      location: { search: '', origin: 'https://app.test' },
      navigator: {} as { gpu?: VoiceGpu },
      postMessage: post,
      addEventListener: (_type: string, handler: ReceiveVoiceRequest) => { receive = handler; },
    });
    await import('../js/voice-local-stt-worker.js');
    const send = (data: VoiceRequest) => receive({ origin: '', data: { id: 'req', ...data } });

    // Concurrent init + dispose must dispose the late-created recognizer rather than leaking/caching it.
    const initPending = send({ type: 'init', id: 'init-1', backend: 'wasm' });
    await vi.waitFor(() => expect(hoisted.sttPipeline).toHaveBeenCalledTimes(1));
    const disposePending = send({ type: 'dispose', id: 'disp-1' });
    loadGate.resolve(createdRecognizer);
    await Promise.all([initPending, disposePending]);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(post.mock.calls.some(([m]) => m.type === 'disposed' && m.id === 'disp-1')).toBe(true);

    // effectivePreference cache matching when allowWebGpuFallback is false: loads once and reuses.
    await send({ type: 'init', id: 'w1', backend: 'auto', preferredBackend: 'webgpu', allowWebGpuFallback: false });
    await send({ type: 'init', id: 'w2', backend: 'auto', preferredBackend: 'webgpu', allowWebGpuFallback: false });
    expect(hoisted.sttPipeline).toHaveBeenCalledTimes(2);

    // Rejects non-ArrayBuffer and non-finite samples cleanly.
    post.mockClear();
    await send({ type: 'transcribe', id: 'bad-type', backend: 'wasm', audio: 12345 as unknown as ArrayBuffer });
    expect(post.mock.calls[0]?.[0]).toMatchObject({ type: 'error', id: 'bad-type' });

    post.mockClear();
    const badSamples = new Float32Array([0.1, Number.NaN]);
    await send({ type: 'transcribe', id: 'bad-nan', backend: 'wasm', audio: badSamples.buffer });
    expect(post.mock.calls[0]?.[0]).toMatchObject({ type: 'error', id: 'bad-nan' });

    // 0-length ArrayBuffer returns empty transcript cleanly without invoking recognizer.
    post.mockClear();
    await send({ type: 'transcribe', id: 'empty-buf', backend: 'wasm', audio: new ArrayBuffer(0) });
    expect(post.mock.calls[0]?.[0]).toMatchObject({ type: 'transcript', id: 'empty-buf', text: '' });
    expect(createdRecognizer).not.toHaveBeenCalled();
  });

  it('TTS worker disposes in-flight synthesizer on concurrent dispose, validates speed/sampleRate/empty chunks, and reuses WASM cache when allowWebGpuFallback is false', async () => {
    vi.resetModules();
    const dispose = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const stream = vi.fn<Synthesizer['stream']>();
    const createdSynth: Synthesizer = { model: { dispose }, stream };
    const loadGate = deferred<Synthesizer>();
    hoisted.ttsLoad.mockReset()
      .mockReturnValueOnce(loadGate.promise)
      .mockResolvedValue(createdSynth);

    let receive!: ReceiveVoiceRequest;
    const post = vi.fn<(message: VoiceReply, transfer?: Transferable[]) => void>();
    vi.stubGlobal('self', {
      location: { search: '', origin: 'https://app.test' },
      navigator: {} as { gpu?: VoiceGpu },
      postMessage: post,
      addEventListener: (_type: string, handler: ReceiveVoiceRequest) => { receive = handler; },
    });
    await import('../js/voice-local-tts-worker.js');
    const send = (data: VoiceRequest) => receive({ origin: '', data: { id: 'req', ...data } });

    const initPending = send({ type: 'init', id: 'init-1', backend: 'wasm' });
    await vi.waitFor(() => expect(hoisted.ttsLoad).toHaveBeenCalledTimes(1));
    const disposePending = send({ type: 'dispose', id: 'disp-1' });
    loadGate.resolve(createdSynth);
    await Promise.all([initPending, disposePending]);
    expect(dispose).toHaveBeenCalledTimes(1);

    // effectivePreference cache matching with allowWebGpuFallback: false.
    await send({ type: 'init', id: 'w1', backend: 'auto', preferredBackend: 'webgpu', allowWebGpuFallback: false });
    await send({ type: 'init', id: 'w2', backend: 'auto', preferredBackend: 'webgpu', allowWebGpuFallback: false });
    expect(hoisted.ttsLoad).toHaveBeenCalledTimes(2);

    // Invalid rate falls back to 1, invalid sampleRate keeps 24000, zero-length chunks skipped.
    stream.mockImplementationOnce(async function* () {
      yield { audio: { audio: new Float32Array(0), sampling_rate: -500 } };
      yield { audio: { audio: new Float32Array([0.25, -0.25]), sampling_rate: Number.POSITIVE_INFINITY } };
    });
    post.mockClear();
    await send({ type: 'synthesize', id: 'syn-1', backend: 'wasm', text: 'Hi', rate: -3 });
    expect(stream).toHaveBeenCalledWith(expect.anything(), { voice: 'af_heart', speed: 1 });
    const audioMsg = post.mock.calls.find(([m]) => m.type === 'audio')?.[0];
    expect(audioMsg).toMatchObject({ sampleRate: 24_000, audioSeconds: 2 / 24_000 });

    // Only zero-length chunks produces an error instead of empty audio success.
    stream.mockImplementationOnce(async function* () {
      yield { audio: { audio: new Float32Array(0), sampling_rate: 24_000 } };
    });
    post.mockClear();
    await send({ type: 'synthesize', id: 'syn-empty', backend: 'wasm', text: 'Hi', streaming: true });
    expect(post.mock.calls.some(([m]) => m.type === 'error' && m.message === 'Kokoro returned no audio.')).toBe(true);
    expect(post.mock.calls.some(([m]) => m.type === 'audio-chunk')).toBe(false);
  });
});

describe('3. Google Health asNumber and bounded pagination', () => {
  it('ignores null/empty/whitespace/boolean fields and stops on repeated nextPageToken', async () => {
    const callsByPath = new Map<string, number>();
    globalThis.fetch = vi.fn(async (_url, init) => {
      const relay = JSON.parse(String(init?.body || '{}')) as { url: string };
      const path = new URL(relay.url).pathname;
      callsByPath.set(path, (callsByPath.get(path) || 0) + 1);
      if (path.includes('/steps/')) {
        return new Response(JSON.stringify({
          rollupDataPoints: [{ civilStartTime: { date: { year: 2026, month: 7, day: 31 } }, steps: { countSum: 5000 } }],
          nextPageToken: 'stuck-rollup-token',
        }), { status: 200 });
      }
      if (path.includes('/weight/')) {
        return new Response(JSON.stringify({
          rollupDataPoints: [{ civilStartTime: { date: { year: 2026, month: 7, day: 31 } }, weight: { weightGramsAvg: '' } }],
        }), { status: 200 });
      }
      if (path.includes('/daily-resting-heart-rate/')) {
        return new Response(JSON.stringify({
          dataPoints: [{ dailyRestingHeartRate: { date: { year: 2026, month: 7, day: 31 }, beatsPerMinute: '   ' } }],
          nextPageToken: 'stuck-reconcile-token',
        }), { status: 200 });
      }
      if (path.includes('/daily-oxygen-saturation/')) {
        return new Response(JSON.stringify({
          dataPoints: [{ dailyOxygenSaturation: { date: { year: 2026, month: 7, day: 31 }, averagePercentage: false } }],
        }), { status: 200 });
      }
      if (path.includes('/daily-heart-rate-variability/')) {
        return new Response(JSON.stringify({
          dataPoints: [{ dailyHeartRateVariability: { date: { year: 2026, month: 7, day: 31 }, averageHeartRateVariabilityMilliseconds: null } }],
        }), { status: 200 });
      }
      if (path.includes('/daily-sleep-temperature-derivations/')) {
        return new Response(JSON.stringify({
          dataPoints: [{ dailySleepTemperatureDerivations: { date: { year: 2026, month: 7, day: 31 }, nightlyTemperatureCelsius: true, baselineTemperatureCelsius: 34.1 } }],
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ rollupDataPoints: [], dataPoints: [] }), { status: 200 });
    }) as typeof fetch;

    const rows = await fetchGoogleHealthDailyRange('token', '2026-07-31', '2026-07-31');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      steps: 5000,
      weight: null,
      rhr: null,
      spo2_avg: null,
      hrv_rmssd: null,
      body_temp_delta: null,
    });
    expect(callsByPath.get('/v4/users/me/dataTypes/steps/dataPoints:dailyRollUp')).toBe(2);
    expect(callsByPath.get('/v4/users/me/dataTypes/daily-resting-heart-rate/dataPoints:reconcile')).toBe(2);
  });
});

describe('4. Polar transaction listing, origin checks, and 401 propagation', () => {
  it('fetches transaction listing when POST omits inline lists and blocks cross-origin item URLs', async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = vi.fn(async (_url, init) => {
      const relay = JSON.parse(String(init?.body || '{}')) as { url: string; method: string };
      requestedUrls.push(`${relay.method} ${relay.url}`);
      if (relay.url.endsWith('/nights/sleep')) return new Response(JSON.stringify({ nights: [] }), { status: 200 });
      if (relay.url.endsWith('/activity-transactions') && relay.method === 'POST') {
        return new Response(JSON.stringify({
          'transaction-id': 'tx-1',
          'resource-uri': 'https://www.polaraccesslink.com/v3/users/u1/activity-transactions/tx-1',
        }), { status: 200 });
      }
      if (relay.url.endsWith('/activity-transactions/tx-1') && relay.method === 'GET') {
        return new Response(JSON.stringify({
          'activity-log': ['https://www.polaraccesslink.com/v3/users/u1/activity-transactions/tx-1/activities/a1'],
        }), { status: 200 });
      }
      if (relay.url.endsWith('/activities/a1')) {
        return new Response(JSON.stringify({ date: '2026-08-01', 'active-steps': 4321 }), { status: 200 });
      }
      if (relay.url.endsWith('/exercise-transactions') && relay.method === 'POST') {
        return new Response(JSON.stringify({
          'transaction-id': 'tx-evil',
          exercises: ['https://attacker.example/steal-token'],
        }), { status: 200 });
      }
      return new Response(null, { status: 204 });
    }) as typeof fetch;

    const rows = await fetchPolarDailyRange('secret-token', '2026-08-01', '2026-08-01', { userId: 'u1' });
    expect(rows).toContainEqual(expect.objectContaining({ date: '2026-08-01', steps: 4321 }));
    expect(rows._polarTransactions).toEqual([{ kind: 'activity', userId: 'u1', id: 'tx-1' }]);
    expect(requestedUrls.some(entry => entry.includes('attacker.example'))).toBe(false);
  });

  it('rethrows 401 errors from Polar transaction sub-requests', async () => {
    globalThis.fetch = vi.fn(async (_url, init) => {
      const relay = JSON.parse(String(init?.body || '{}')) as { url: string; method: string };
      if (relay.url.endsWith('/nights/sleep')) return new Response(JSON.stringify({ nights: [] }), { status: 200 });
      if (relay.url.endsWith('/activity-transactions') && relay.method === 'POST') {
        return new Response(JSON.stringify({
          'transaction-id': 'tx-401',
          'activity-log': ['https://www.polaraccesslink.com/v3/users/u1/activity-transactions/tx-401/activities/a1'],
        }), { status: 200 });
      }
      if (relay.url.endsWith('/activities/a1')) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
      }
      return new Response(null, { status: 204 });
    }) as typeof fetch;

    await expect(fetchPolarDailyRange('expired', '2026-08-01', '2026-08-01', { userId: 'u1' }))
      .rejects.toMatchObject({ status: 401 });
  });
});

describe('5. Withings partial-stream 401 propagation and non-finite measure guard', () => {
  it('rethrows 401 when only one Withings stream fails and ignores non-finite scaled measures', async () => {
    globalThis.fetch = vi.fn(async (_url, init) => {
      const relay = JSON.parse(String(init?.body || '{}')) as { url: string };
      if (relay.url.endsWith('/measure')) {
        return new Response(JSON.stringify({ status: 100, error: 'Token expired' }), { status: 200 });
      }
      return new Response(JSON.stringify({ status: 0, body: { series: [] } }), { status: 200 });
    }) as typeof fetch;
    await expect(fetchWithingsDailyRange('expired', '2026-08-01', '2026-08-01'))
      .rejects.toMatchObject({ status: 401 });

    globalThis.fetch = vi.fn(async (_url, init) => {
      const relay = JSON.parse(String(init?.body || '{}')) as { url: string };
      if (relay.url.endsWith('/measure')) {
        return new Response(JSON.stringify({
          status: 0,
          body: {
            measuregrps: [{
              date: 1785542400,
              measures: [
                { type: 1, value: 10, unit: 400 },
                { type: 11, value: 65, unit: 0 },
              ],
            }],
          },
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ status: 0, body: { series: [] } }), { status: 200 });
    }) as typeof fetch;
    const rows = await fetchWithingsDailyRange('ok', '2026-08-01', '2026-08-01');
    expect(rows[0]!.weight).toBeNull();
    expect(rows[0]!.hr_day).toBe(65);
  });
});

describe('6. wearables-store upsertDailyBatch duplicate-key merge', () => {
  it('merges duplicate [source, date] rows within the same batch instead of overwriting', async () => {
    globalThis.indexedDB = new IDBFactory();
    const profileId = `dup-batch-${crypto.randomUUID()}`;
    try {
      await upsertDailyBatch(profileId, [
        { source: 'oura', date: '2026-08-01', hrv_rmssd: 52, rhr: null },
        { source: 'oura', date: '2026-08-01', hrv_rmssd: null, rhr: 54 },
      ]);
      const stored = await getDaily(profileId, 'oura', '2026-08-01');
      expect(stored).toMatchObject({ hrv_rmssd: 52, rhr: 54 });
    } finally {
      await deleteWearablesDB(profileId);
    }
  });
});

describe('7. supplement-import-controller async ownership guards', () => {
  it('discards stale URL fetch staging, DOM updates, and notifications on profile switch', async () => {
    state.currentProfile = 'profile-a';
    state.importedData = createDefaultProfileData();
    document.body.innerHTML = `
      <div id="notification-container"></div>
      <div id="supp-form-panel">
        <input id="supp-url" value="https://example.org/product" />
        <button class="supp-url-fetch"></button>
        <div id="supp-import-progress" hidden></div>
        <div id="supp-import-review-area"></div>
      </div>
    `;
    const fetchGate = deferred<Response>();
    globalThis.fetch = vi.fn(() => fetchGate.promise) as typeof fetch;

    const pending = fetchSupplementFromURL();
    await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalledOnce());

    // Switch profile while fetch is in flight.
    state.currentProfile = 'profile-b';
    state.importedData = createDefaultProfileData();
    globalThis.dispatchEvent(new CustomEvent('labcharts-profile-switched', { detail: { profileId: 'profile-b' } }));

    fetchGate.resolve(new Response(JSON.stringify({
      status: 200,
      html: '<html><body><h1>Stale Product</h1><p>Magnesium 200 mg per capsule</p>' + ' '.repeat(120) + '</body></html>',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    await pending;

    expect(getPendingSupplementImport()).toBeNull();
    expect(document.getElementById('supp-import-review-area')!.innerHTML).toBe('');
    expect(document.querySelectorAll('#notification-container .notification-toast')).toHaveLength(0);
  });

  it('discards stale label scan result after clearPendingSupplementImport', async () => {
    state.currentProfile = 'profile-a';
    state.importedData = createDefaultProfileData();
    document.body.innerHTML = `
      <div id="notification-container"></div>
      <div id="supp-form-panel">
        <button class="supp-url-fetch supp-scan-label"></button>
        <div id="supp-import-progress" hidden></div>
        <div id="supp-import-review-area"></div>
      </div>
    `;
    const aiGate = deferred<{ text: string }>();
    hoisted.callAssistantFeatureAI.mockReturnValueOnce(aiGate.promise);

    const file = new File([new Uint8Array([1, 2, 3])], 'label.png', { type: 'image/png' });
    const pending = scanSupplementLabel({ files: [file], value: 'label.png' });
    await vi.waitFor(() => expect(hoisted.callAssistantFeatureAI).toHaveBeenCalledOnce());

    clearPendingSupplementImport();
    aiGate.resolve({ text: JSON.stringify({ product: 'Stale Label', ingredients: [{ name: 'Zinc', amount: '15 mg' }] }) });
    await pending;

    expect(getPendingSupplementImport()).toBeNull();
    expect(document.querySelectorAll('#notification-container .notification-toast')).toHaveLength(0);
  });
});

describe('8. supplement-context current period selection and ingredientLabel amount fallback', () => {
  it('prefers ongoing/future-end period over period ending today and reuses structured amount fallback', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-29T12:00:00Z'));

    const record = {
      name: 'Magnesium',
      type: 'supplement',
      schedule: { mode: 'daily', timesPerDay: 2 },
      periods: [
        { start: '2026-08-01', end: '2026-09-29', dose: '200 mg/day' },
        { start: '2026-09-29', end: null, dose: '400 mg/day' },
      ],
    };
    const [compact] = buildCompactSupplementContextRecords([record]);
    expect(compact!.currentDose).toBe('400 mg/day (2026-09-29→ongoing)');

    const structuredIngredientOnly = {
      name: 'Zinc',
      type: 'supplement',
      startDate: '2026-01-01',
      schedule: { mode: 'daily' },
      ingredients: [{ name: 'Zinc bisglycinate', amountValue: 15, amountUnit: 'mg' }],
    };
    const context = buildSupplementAIContext([structuredIngredientOnly], { mode: 'compact' });
    expect(context).toContain('Zinc bisglycinate 15 mg');
  });
});

describe('9. tinfoil-secure-fetch replayable body buffering, single-flight re-attestation, and dynamic verification getter', () => {
  it('replays a ReadableStream body on 422 retry, serializes concurrent re-attestation, and exposes updated verification', async () => {
    const encoder = new TextEncoder();
    const seenBodies: string[] = [];
    hoisted.tinfoilEncrypt.mockImplementation(async (request: Request) => {
      seenBodies.push(await request.clone().text());
      return { request, context: { sender: true } };
    });
    const refreshGate = deferred<Response>();
    let chatAttempts = 0;
    globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === 'https://api.ppq.ai/private/attestation') return refreshGate.promise;
      chatAttempts += 1;
      if (chatAttempts <= 2) {
        return new Response(JSON.stringify({ type: 'urn:ietf:params:ehbp:error:key-config' }), {
          status: 422,
          headers: { 'Content-Type': 'application/problem+json' },
        });
      }
      return new Response('ciphertext', { status: 200, headers: { 'Ehbp-Response-Nonce': 'nonce' } });
    }) as typeof fetch;

    const secure = await createTinfoilSecureFetch({
      baseUrl: 'https://api.ppq.ai/private',
      attestationBundleURL: 'https://api.ppq.ai/private',
    });
    expect(secure.verification.hpkePublicKey).toBe('hpke-key-1');

    hoisted.tinfoilReadyImpl = async () => {
      hoisted.tinfoilVerification = { securityVerified: true, hpkePublicKey: 'hpke-key-2' };
    };

    const streamBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('{"msg":"streamed"}'));
        controller.close();
      },
    });
    const reqInput = new Request('https://api.ppq.ai/private/v1/chat/completions', {
      method: 'POST',
      body: '{"msg":"from-request"}',
    });

    const p1 = secure.fetch('https://api.ppq.ai/private/v1/chat/completions', { method: 'POST', body: streamBody });
    const p2 = secure.fetch(reqInput);
    await vi.waitFor(() => expect(chatAttempts).toBe(2));

    refreshGate.resolve(new Response('fresh-bundle', { status: 200 }));
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(hoisted.tinfoilClients[0]!.reset).toHaveBeenCalledTimes(1);
    expect(hoisted.tinfoilClients[0]!.ready).toHaveBeenCalledTimes(2);
    expect(secure.verification.hpkePublicKey).toBe('hpke-key-2');
    expect(seenBodies.filter(body => body === '{"msg":"streamed"}')).toHaveLength(2);
    expect(seenBodies.filter(body => body === '{"msg":"from-request"}')).toHaveLength(2);
  });

  it('evicts clientCache when attestation refresh fails due to oversized response and passes timeout AbortSignal to fetch', async () => {
    let attestationFetchSignal: AbortSignal | null | undefined;
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === 'https://api.ppq.ai/private/attestation') {
        attestationFetchSignal = init?.signal;
        return new Response('tiny', {
          status: 200,
          headers: { 'content-length': String(5 * 1024 * 1024) },
        });
      }
      return new Response(JSON.stringify({ type: 'urn:ietf:params:ehbp:error:key-config' }), {
        status: 422,
        headers: { 'Content-Type': 'application/problem+json' },
      });
    }) as typeof fetch;

    const opts = { baseUrl: 'https://api.ppq.ai/private', attestationBundleURL: 'https://api.ppq.ai/private' };
    const secure = await createTinfoilSecureFetch(opts);
    await expect(secure.fetch('https://api.ppq.ai/private/v1/chat', { method: 'POST', body: '{}' }))
      .rejects.toThrow('exceeded size limit');
    expect(attestationFetchSignal).toBeInstanceOf(AbortSignal);

    // Cache was evicted so a fresh createTinfoilSecureFetch creates a new SecureClient.
    await createTinfoilSecureFetch(opts);
    expect(hoisted.tinfoilClients).toHaveLength(2);
  });
});

describe('10. nostr-discovery WS framing/dedup guards, model size cap, and bounded concurrency', () => {
  it('filters non-EVENT/wrong-subId before verification, closes at 50 events, avoids double verification, caps model response, and bounds concurrency', async () => {
    let closedAt50 = false;
    class FakeRelayWebSocket {
      onopen: (() => void) | null = null;
      onmessage: ((event: { data: unknown }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      closed = false;
      private url: string;
      constructor(url: string) {
        this.url = url;
        queueMicrotask(() => this.onopen?.());
      }
      send(raw: string) {
        const [, subId] = JSON.parse(raw) as [string, string];
        if (!this.url.includes('relay.damus.io')) {
          queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(['EOSE', subId]) }));
          return;
        }
        queueMicrotask(() => {
          // Oversized frame -> ignored before JSON.parse / verification
          this.onmessage?.({ data: 'x'.repeat(300_000) });
          // Wrong subId & NOTICE -> must not call verifyRoutstrAnnouncement
          this.onmessage?.({ data: JSON.stringify(['NOTICE', 'hi']) });
          this.onmessage?.({ data: JSON.stringify(['EVENT', 'other-sub', { kind: 38421, pubkey: 'bad', tags: [], content: '{}', created_at: 1 }]) });
          // 55 valid events -> should stop and close at 50
          for (let i = 0; i < 55; i += 1) {
            if (this.closed) break;
            this.onmessage?.({
              data: JSON.stringify(['EVENT', subId, {
                kind: 38421,
                pubkey: `pk-${i}`,
                created_at: 100 + i,
                content: JSON.stringify({ name: `Node ${i}` }),
                tags: [['d', `node-${i}`], ['u', `https://node-${i}.example`]],
              }]),
            });
          }
          closedAt50 = this.closed;
        });
      }
      close() { this.closed = true; this.onclose?.(); }
    }
    vi.stubGlobal('WebSocket', FakeRelayWebSocket);

    let activeFetches = 0;
    let maxConcurrentFetches = 0;
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      activeFetches += 1;
      maxConcurrentFetches = Math.max(maxConcurrentFetches, activeFetches);
      await new Promise(resolve => setTimeout(resolve, 1));
      activeFetches -= 1;
      if (url.includes('node-0.example')) {
        return new Response('x', { status: 200, headers: { 'content-length': String(3 * 1024 * 1024) } });
      }
      return new Response(JSON.stringify({ data: [{ id: 'm1', name: 'Model 1' }] }), { status: 200 });
    }) as typeof fetch;

    const nodes = await discoverNodes(true);
    expect(closedAt50).toBe(true);
    expect(nodes).toHaveLength(50);
    // Verified once per accepted event (50), not after hitting the 50-event cap and not re-verified in _deduplicateNodes.
    const objectVerifyCalls = hoisted.verifyRoutstrAnnouncement.mock.calls.filter(
      ([ev]) => ev != null && typeof ev === 'object',
    );
    expect(objectVerifyCalls.length).toBeLessThanOrEqual(52);
    expect(objectVerifyCalls.filter(([ev]) => (ev as { pubkey?: string }).pubkey?.startsWith('pk-'))).toHaveLength(50);
    expect(maxConcurrentFetches).toBeLessThanOrEqual(10);
    expect(nodes.find(n => n.urls[0] === 'https://node-0.example')?.online).toBe(false);
  });
});

describe('11. HermesGatewayClient signal propagation and abort without reconnect', () => {
  it('propagates AbortSignal into createSession/configureSession and never calls connect() on abort with closed socket', async () => {
    let socketsOpened = 0;
    let lastSocket: FakeSocket | null = null;
    class FakeSocket extends EventEmitter implements HermesGatewaySocket {
      readyState = 0;
      sent: Array<{ method: string; id: string }> = [];
      constructor(_url: string) {
        super();
        socketsOpened += 1;
        lastSocket = this;
        queueMicrotask(() => { this.readyState = 1; this.emit('open', {}); });
      }
      addEventListener(type: string, listener: (event: { data: unknown }) => void) { this.on(type, listener); }
      send(raw: string) {
        const frame = JSON.parse(raw) as { method: string; id: string };
        this.sent.push(frame);
        // Intentionally never reply to session.create so abort cancels it.
      }
      close() { this.readyState = 3; this.emit('close', {}); }
    }

    const client = new HermesGatewayClient({
      baseUrl: 'https://hermes.example',
      token: 'tok',
      WebSocketImpl: FakeSocket,
    });
    const ac1 = new AbortController();
    const pendingCreate = client.prompt({
      sessionId: 's1',
      prompt: [{ type: 'text', text: 'hello' }],
      instructions: '',
      onEvent: () => {},
      signal: ac1.signal,
    });
    await vi.waitFor(() => expect(lastSocket?.sent.some(f => f.method === 'session.create')).toBe(true));
    ac1.abort(new Error('cancelled-create'));
    await expect(pendingCreate).rejects.toThrow('cancelled-create');

    // Now test abort during active turn when socket is already closed: must NOT open a second socket.
    client.sessions.set('s2', { runtimeSessionId: 'rt-2', model: '', effort: '' });
    const ac2 = new AbortController();
    const pendingTurn = client.prompt({
      sessionId: 's2',
      prompt: [{ type: 'text', text: 'hello' }],
      instructions: '',
      onEvent: () => {},
      signal: ac2.signal,
    });
    await vi.waitFor(() => expect(lastSocket?.sent.some(f => f.method === 'prompt.submit')).toBe(true));
    // Simulate socket transitioning out of OPEN without triggering close event yet
    lastSocket!.readyState = 3;
    client.socket = null;
    const beforeAbortSockets = socketsOpened;
    ac2.abort();
    await expect(pendingTurn).rejects.toMatchObject({ name: 'AbortError' });
    expect(socketsOpened).toBe(beforeAbortSockets);
    await client.close();
  });
});

describe('12. provider-key-controller & openrouter-key-controller clearOAuth after close', () => {
  const initial: OpenRouterSettingsSnapshot = {
    connected: false,
    models: { selectedModel: 'm', modelDisplay: 'M', groups: [], pricing: { text: 'Free', tone: 'success' } },
  };
  it('runs clearOAuth after save when currentKey still matches even if modal closed during save', async () => {
    const ctrlState = { current: true, provider: 'openrouter', key: '' };
    const view: OpenRouterSettingsView = {
      isCurrent: () => ctrlState.current,
      getModels: () => initial.models,
      refresh: vi.fn(),
      setModels: vi.fn(),
      setSaveState: vi.fn(),
      setBalance: vi.fn(),
      setModelCheck: vi.fn(),
      readKey: () => 'sk-manual-key',
      setStoredKey: vi.fn(),
      clearKey: vi.fn(),
    };
    const saveGate = deferred<void>();
    const services: OpenRouterKeyServices = {
      currentProvider: () => ctrlState.provider,
      currentKey: () => ctrlState.key,
      validate: vi.fn(async () => ({ valid: true })),
      activate: vi.fn(async () => true),
      save: vi.fn(async key => { await saveGate.promise; ctrlState.key = key; }),
      loadModels: vi.fn(async () => []),
      snapshot: () => ({ ...initial, connected: !!ctrlState.key }),
      clearOAuth: vi.fn(),
      committed: vi.fn(),
    };

    const op = saveOpenRouterSettingsKey(view, services);
    await vi.waitFor(() => expect(services.save).toHaveBeenCalledOnce());
    ctrlState.current = false; // modal closed during save
    saveGate.resolve();
    await op;

    expect(services.clearOAuth).toHaveBeenCalledOnce();
    expect(services.loadModels).not.toHaveBeenCalled();
    expect(services.committed).not.toHaveBeenCalled();
  });
});

describe('13. import benchmarks profile scoping, assistant routing, scoring, formatting, and timer cleanup', () => {
  it('gates runBundledImportReferenceBenchmark on hasAssistantFeatureProvider', async () => {
    hoisted.hasAssistantFeatureProvider.mockReturnValueOnce(false);
    await expect(runBundledImportReferenceBenchmark()).rejects.toThrow('Choose an AI provider');
  });

  it('persists reference benchmark to initiating profile without mutating active profile after switch, and records result.modelId', async () => {
    const profileA = 'bench-profile-a';
    const profileB = 'bench-profile-b';
    state.currentProfile = profileA;
    state.importedData = createDefaultProfileData();
    expect(await saveImportedData()).toBe(true);

    const aiGate = deferred<{
      date: string;
      testType: string;
      provider: string;
      modelId: string;
      markers: Array<{ rawName: string; mappedKey: string; value: number; unit: string; refMin: number; refMax: number }>;
      usage: { inputTokens: number; outputTokens: number };
    }>();
    hoisted.parseLabPDFWithAI.mockReturnValueOnce(aiGate.promise);

    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.endsWith('.gold.json')) {
        return new Response(JSON.stringify({
          id: 'getbased-reference-us-v2',
          version: 2,
          label: 'Reference',
          fileName: 'ref.pdf',
          sourcePath: '/data/ref.pdf',
          pageCount: 1,
          expected: {
            date: '2026-01-01',
            testType: 'blood',
            markers: [{ rawName: 'Glucose', mappedKey: 'biochemistry.glucose', value: 90, unit: 'mg/dL', refMin: 70, refMax: 99 }],
          },
        }), { status: 200 });
      }
      return new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 });
    }) as typeof fetch;

    const runPromise = runBundledImportReferenceBenchmark();
    await vi.waitFor(() => expect(hoisted.parseLabPDFWithAI).toHaveBeenCalledOnce());

    // Switch to Profile B while benchmark is still running.
    state.currentProfile = profileB;
    state.importedData = createDefaultProfileData();

    aiGate.resolve({
      date: '2026-01-01',
      testType: 'blood',
      provider: 'codex-agent',
      modelId: 'gpt-5-codex-resolved',
      markers: [{ rawName: 'Glucose', mappedKey: 'biochemistry.glucose', value: 90, unit: 'mg/dL', refMin: 70, refMax: 99 }],
      usage: { inputTokens: 100, outputTokens: 50 },
    });
    const completed = await runPromise;

    // Profile B must not receive Profile A's benchmark.
    expect((state.importedData as unknown as { importBenchmarks?: unknown[] }).importBenchmarks).toBeUndefined();

    // Profile A storage must contain the completed benchmark with resolved modelId.
    const rawStoredA = await encryptedGetItem(profileStorageKey(profileA, 'imported'));
    const storedA = JSON.parse(rawStoredA || '{}') as {
      importBenchmarks?: Array<{ id?: string; status?: string; modelId?: string; provider?: string }>;
    };
    const savedRecord = storedA.importBenchmarks?.find(item => item.id === completed.benchmarkId);
    expect(savedRecord).toMatchObject({
      status: 'reference-passed',
      provider: 'codex-agent',
      modelId: 'gpt-5-codex-resolved',
    });
  });

  it('rejects empty strings, whitespace, and booleans in scoreReferenceImport numeric checks', () => {
    const expected = {
      date: '2026-01-01',
      testType: 'blood',
      markers: [
        { rawName: 'M0', mappedKey: 'k.m0', value: 0, unit: 'mg/dL', refMin: 0, refMax: 1 },
        { rawName: 'M1', mappedKey: 'k.m1', value: 0, unit: 'mg/dL', refMin: 0, refMax: 1 },
        { rawName: 'M2', mappedKey: 'k.m2', value: 1, unit: 'mg/dL', refMin: 0, refMax: 1 },
      ],
    };
    const actual = {
      date: '2026-01-01',
      testType: 'blood',
      markers: [
        { rawName: 'M0', mappedKey: 'k.m0', value: '', unit: 'mg/dL', refMin: '   ', refMax: true },
        { rawName: 'M1', mappedKey: 'k.m1', value: false, unit: 'mg/dL', refMin: false, refMax: 1 },
        { rawName: 'M2', mappedKey: 'k.m2', value: true, unit: 'mg/dL', refMin: '', refMax: true },
      ],
    };
    const score = scoreReferenceImport(actual, expected);
    expect(score.referenceValueAccuracyPercent).toBe(0);
    expect(score.referenceRangeAccuracyPercent).toBe(0);
    expect(score.referenceExactMarkerCount).toBe(0);
  });

  it('prevents "1m 60s" in formatBenchmarkDuration and preserves fallback when analysisMs/piiMs are null or empty', () => {
    expect(formatBenchmarkDuration(119_600)).toBe('2m 0s');
    expect(formatBenchmarkDuration(59_400)).toBe('59 s');
    const view = importBenchmarkView({
      id: 'b1',
      timings: { analysisMs: null, analysis: 12, piiMs: '', pii: 3 },
    });
    expect(view.analysisMs).toBe(12_000);
    expect(view.piiMs).toBe(3_000);
  });

  it('clears the refresh interval timer when view.isCurrent() becomes false', () => {
    vi.useFakeTimers();
    let isCurrent = true;
    const refreshSpy = vi.fn();
    const view: BenchmarkView = {
      isCurrent: () => isCurrent,
      refresh: refreshSpy,
      scrollReview: vi.fn(),
      dispose: vi.fn(),
      getSnapshot: vi.fn(),
    } as unknown as BenchmarkView;

    const runState: BenchmarkRunState = {
      id: 1,
      running: true,
      completion: null,
      progress: { value: 25, label: 'Running', indeterminate: true, startedAt: 0 },
    };
    const run: BenchmarkRun = {
      getSnapshot: () => runState,
      subscribe: () => () => true,
      start: async () => null,
    };

    const controller = createImportBenchmarksController(view, {
      read: () => [],
      context: () => ({ model: 'm', provider: 'p', sampleUrl: '/s.pdf', running: false }),
      fixtureId: 'f1',
      run,
      confirm: async () => true,
      remove: async () => 0,
      notify: () => {},
      now: () => 5000,
      close: () => {},
    });
    expect(vi.getTimerCount()).toBe(1);
    isCurrent = false;
    vi.advanceTimersByTime(1000);
    expect(vi.getTimerCount()).toBe(0);
    controller.dispose();
  });

  it('does not resurrect a running benchmark deleted before it finishes saving', async () => {
    state.currentProfile = 'bench-delete-profile';
    state.importedData = createDefaultProfileData();
    const id = startImportBenchmark({ provider: 'codex-agent', modelId: 'm1', fileName: 'ref.pdf' });
    expect(await deleteImportBenchmarks([id])).toBe(1);
    expect(finishImportBenchmark(id, 'reference-passed', { stage: 'complete' }, { persist: false })).toBeNull();
    await persistImportBenchmarks(state.currentProfile, id);
    const benchmarks = (state.importedData as unknown as { importBenchmarks?: Array<{ id?: string }> }).importBenchmarks || [];
    expect(benchmarks.some(item => item.id === id)).toBe(false);
  });
});
