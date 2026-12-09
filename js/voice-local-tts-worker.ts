import type { VoiceGpu, VoiceProgress, VoiceReady, VoiceReply, VoiceRequest, VoiceRequestId } from '../types/voice-local.js';
declare const self: {
  location: { search: string; origin: string };
  navigator: { gpu?: VoiceGpu };
  postMessage(message: VoiceReply, transfer?: Transferable[]): void;
  addEventListener(type: 'message', handler: (event: MessageEvent<VoiceRequest>) => unknown): void;
};
interface SpeechSplitter { push(text: string): void; close(): void }
interface SpeechChunk { audio?: { audio?: Float32Array<ArrayBuffer> | number[]; data?: Float32Array<ArrayBuffer> | number[]; sampling_rate?: number; sampleRate?: number } }
export interface Synthesizer {
  model?: { dispose?(): Promise<void> };
  stream(splitter: SpeechSplitter, options: { voice: string; speed: number }): AsyncIterable<SpeechChunk | null>;
}
export interface KokoroModule {
  KokoroTTS: { from_pretrained(model: string, options: { device: string; dtype: string; progress_callback(progress: VoiceProgress): void }): Promise<Synthesizer> };
  TextSplitterStream: new () => SpeechSplitter;
}
type SpeechResult = VoiceReady & { sampleRate: number; inferenceMs: number; audioSeconds: number } &
  ({ streamed: true } | { streamed?: false; samples: Float32Array<ArrayBuffer> });
// voice-local-tts-worker.js — Kokoro inference in a dedicated module worker.

import { getErrorMessage } from './caught-error.js';

const DEFAULT_MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';


let synthesizer: Synthesizer | null = null;
let activeModel = '';
let activeBackend = '';
let activeFallbackReason = '';
let kokoroModule: KokoroModule | null = null;
let workQueue: Promise<void> = Promise.resolve();
let loadGeneration = 0;
let consoleFilterDepth = 0;
let originalConsoleWarn: typeof console.warn | null = null;
let originalConsoleError: typeof console.error | null = null;

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = workQueue.then(task, task);
  workQueue = run.then(() => {}, () => {});
  return run;
}

function isMockMode() {
  return new URLSearchParams(self.location.search || '').has('mock');
}

function postProgress(id: VoiceRequestId, progress: VoiceProgress) {
  const safe: Record<string, string | number> = {};
  for (const key of ['status', 'name', 'file', 'progress', 'loaded', 'total']) {
    const value = progress?.[key];
    if (typeof value === 'string' || typeof value === 'number') safe[key] = value;
  }
  self.postMessage({ type: 'progress', id, kind: 'tts', progress: safe });
}

async function ensureKokoro() {
  if (!kokoroModule) {
    // @ts-expect-error Browser module workers can import the pinned HTTPS module.
    kokoroModule = (await import('https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/dist/kokoro.web.js')) as KokoroModule;
  }
  return kokoroModule;
}

async function withoutUnknownLengthWarning<T>(operation: () => Promise<T>) {
  if (consoleFilterDepth === 0) {
    const previous = console.warn;
    const previousError = console.error;
    originalConsoleWarn = previous;
    originalConsoleError = previousError;
    const expected = (args: unknown[]) => args.map(value => String(value)).join(' ');
    console.warn = (...args) => {
      const message = expected(args);
      if (message.includes('Unable to determine content-length from response headers')) return;
      previous(...args);
    };
    console.error = (...args) => {
      const message = expected(args);
      if (message.includes('VerifyEachNodeIsAssignedToAnEp')) return;
      previousError(...args);
    };
  }
  consoleFilterDepth += 1;
  try {
    return await operation();
  } finally {
    consoleFilterDepth -= 1;
    if (consoleFilterDepth === 0) {
      if (originalConsoleWarn) console.warn = originalConsoleWarn;
      if (originalConsoleError) console.error = originalConsoleError;
      originalConsoleWarn = null;
      originalConsoleError = null;
    }
  }
}

function normalizeBackend(value: string | undefined) {
  return ['auto', 'webgpu', 'wasm'].includes(value!) ? value! : 'auto';
}

async function prepareWebGpu() {
  if (!self.navigator?.gpu) throw new Error('Graphics processing is not available in this browser.');
  const adapter = await self.navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('The browser could not access a graphics processor.');
}

async function createSynthesizer(KokoroTTS: KokoroModule['KokoroTTS'], model: string, backend: string, id: VoiceRequestId) {
  if (backend === 'webgpu') await prepareWebGpu();
  return withoutUnknownLengthWarning(() => (
    KokoroTTS.from_pretrained(model, {
      device: backend,
      dtype: backend === 'webgpu' ? 'fp32' : 'q8',
      progress_callback: progress => postProgress(id, progress),
    })
  ));
}

async function loadSynthesizer(
  model: string | undefined,
  id: VoiceRequestId,
  backendPreference = 'auto',
  preferredBackend = 'wasm',
  allowWebGpuFallback = true,
  generation = loadGeneration,
): Promise<VoiceReady> {
  const requestedModel = String(model || DEFAULT_MODEL);
  const requestedBackend = normalizeBackend(backendPreference);
  const autoPreference = ['webgpu', 'wasm'].includes(preferredBackend) ? preferredBackend : 'wasm';
  const effectivePreference = allowWebGpuFallback ? autoPreference : 'wasm';
  const activeMatches = requestedBackend === 'auto'
    ? activeBackend === effectivePreference || (allowWebGpuFallback && !!activeFallbackReason)
    : activeBackend === requestedBackend;
  if (synthesizer && activeModel === requestedModel && activeMatches) {
    return {
      model: activeModel,
      backend: activeBackend,
      fallbackReason: activeFallbackReason || undefined,
    };
  }
  const previous = synthesizer;
  synthesizer = null;
  activeModel = '';
  activeBackend = '';
  activeFallbackReason = '';
  await previous?.model?.dispose?.().catch?.(() => {});
  if (loadGeneration !== generation) throw new Error('Speech model loading was cancelled.');

  if (isMockMode()) {
    activeModel = requestedModel;
    activeBackend = 'mock';
    activeFallbackReason = '';
    return { model: activeModel, backend: activeBackend };
  }

  const { KokoroTTS } = await ensureKokoro();
  if (loadGeneration !== generation) throw new Error('Speech model loading was cancelled.');
  const candidates = requestedBackend === 'auto'
    ? allowWebGpuFallback
      ? [autoPreference, autoPreference === 'webgpu' ? 'wasm' : 'webgpu']
      : ['wasm']
    : [requestedBackend];
  let fallbackReason = '';
  for (const backend of candidates) {
    let created: Synthesizer | null = null;
    try {
      created = await createSynthesizer(KokoroTTS, requestedModel, backend, id);
      if (loadGeneration !== generation) {
        await created.model?.dispose?.().catch?.(() => {});
        throw new Error('Speech model loading was cancelled.');
      }
      synthesizer = created;
      activeModel = requestedModel;
      activeBackend = backend;
      activeFallbackReason = fallbackReason;
      return {
        model: activeModel,
        backend: activeBackend,
        fallbackReason: fallbackReason || undefined,
      };
    } catch (error) {
      if (loadGeneration !== generation) throw error;
      if (requestedBackend !== 'auto' || backend === candidates.at(-1)) throw error;
      fallbackReason = getErrorMessage(error, 'Graphics initialization failed');
      await created?.model?.dispose?.().catch?.(() => {});
      synthesizer = null;
    }
  }
  throw new Error('No local speech backend is available.');
}

function concatenateAudio(parts: readonly Float32Array<ArrayBuffer>[]) {
  const length = parts.reduce((total, part) => total + part.length, 0);
  const output = new Float32Array(length);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

async function synthesize(message: VoiceRequest, generation: number): Promise<SpeechResult> {
  const ready = await loadSynthesizer(
    message.model,
    message.id,
    message.backend,
    message.preferredBackend,
    message.allowWebGpuFallback,
    generation,
  );
  if (isMockMode()) {
    const sampleRate = 24_000;
    const samples = new Float32Array(Math.round(sampleRate * 0.12));
    for (let index = 0; index < samples.length; index += 1) {
      samples[index] = Math.sin(2 * Math.PI * 440 * index / sampleRate) * 0.08;
    }
    if (message.streaming) {
      self.postMessage({
        type: 'audio-chunk',
        id: message.id,
        kind: 'tts',
        sampleRate,
        samples: samples.buffer,
      }, [samples.buffer]);
      return { ...ready, streamed: true, sampleRate, inferenceMs: 0, audioSeconds: 0.12 };
    }
    return { ...ready, samples, sampleRate, inferenceMs: 0, audioSeconds: 0.12 };
  }

  const startedAt = performance.now();
  const { TextSplitterStream } = await ensureKokoro();
  const activeSynthesizer = synthesizer;
  if (!activeSynthesizer || loadGeneration !== generation) {
    throw new Error('Local speech generation was cancelled.');
  }
  const splitter = new TextSplitterStream();
  splitter.push(String(message.text || ''));
  splitter.close();
  const parts: Float32Array<ArrayBuffer>[] = [];
  let emittedParts = 0;
  let emittedSamples = 0;
  let sampleRate = 24_000;
  const requestedRate = Number(message.rate);
  const speed = Number.isFinite(requestedRate) && requestedRate > 0 ? requestedRate : 1;
  for await (const chunk of activeSynthesizer.stream(splitter, {
    voice: message.voice || 'af_heart',
    speed,
  })) {
    if (loadGeneration !== generation) {
      throw new Error('Local speech generation was cancelled.');
    }
    const raw = chunk?.audio;
    const samples = raw?.audio || raw?.data;
    const candidateRate = Number(raw?.sampling_rate || raw?.sampleRate);
    if (Number.isFinite(candidateRate) && candidateRate > 0) sampleRate = candidateRate;
    if (!samples) continue;
    const part = samples instanceof Float32Array ? samples : new Float32Array(samples);
    if (part.length === 0) continue;
    emittedSamples += part.length;
    if (message.streaming) {
      const transferable = part.slice();
      self.postMessage({
        type: 'audio-chunk',
        id: message.id,
        kind: 'tts',
        sampleRate,
        samples: transferable.buffer,
      }, [transferable.buffer]);
      emittedParts += 1;
    } else {
      parts.push(part);
    }
  }
  if (message.streaming) {
    if (!emittedParts) throw new Error('Kokoro returned no audio.');
    return {
      ...ready,
      streamed: true,
      sampleRate,
      inferenceMs: performance.now() - startedAt,
      audioSeconds: emittedSamples / sampleRate,
    };
  }
  if (!parts.length) throw new Error('Kokoro returned no audio.');
  return {
    ...ready,
    samples: concatenateAudio(parts),
    sampleRate,
    inferenceMs: performance.now() - startedAt,
    audioSeconds: emittedSamples / sampleRate,
  };
}

self.addEventListener('message', async event => {
  if (event.origin && event.origin !== self.location.origin) return;
  const message = event.data || {};
  const id = message.id;
  try {
    if (message.type === 'init') {
      const ready = await enqueue(() => loadSynthesizer(
        message.model,
        id,
        message.backend,
        message.preferredBackend,
        message.allowWebGpuFallback,
        loadGeneration,
      ));
      self.postMessage({ type: 'ready', id, kind: 'tts', ...ready });
      return;
    }
    if (message.type === 'synthesize') {
      const result = await enqueue(() => synthesize(message, loadGeneration));
      if (!('samples' in result)) {
        self.postMessage({
          type: 'audio-done',
          id,
          kind: 'tts',
          model: result.model,
          backend: result.backend,
          fallbackReason: result.fallbackReason,
          sampleRate: result.sampleRate,
          inferenceMs: result.inferenceMs,
          audioSeconds: result.audioSeconds,
        });
        return;
      }
      self.postMessage(
        { type: 'audio', id, kind: 'tts', ...result, samples: result.samples.buffer },
        [result.samples.buffer],
      );
      return;
    }
    if (message.type === 'dispose') {
      loadGeneration += 1;
      const previousSynthesizer = await enqueue(async () => {
        const previous = synthesizer;
        synthesizer = null;
        activeModel = '';
        activeBackend = '';
        activeFallbackReason = '';
        return previous;
      });
      await previousSynthesizer?.model?.dispose?.();
      self.postMessage({ type: 'disposed', id, kind: 'tts' });
      return;
    }
    throw new Error(`Unknown TTS worker message: ${message.type}`);
  } catch (error) {
    self.postMessage({
      type: 'error',
      id,
      kind: 'tts',
      backend: activeBackend || undefined,
      message: getErrorMessage(error, 'Local speech generation failed'),
    });
  }
});
