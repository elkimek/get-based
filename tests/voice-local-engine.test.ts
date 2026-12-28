// @vitest-environment jsdom
import type { VoiceKind, VoiceReply, VoiceRequest } from '../types/voice-local.js';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';

import {
  configureVoiceLocalEngine,
  getLocalVoiceModelStatus,
  installLocalVoiceModel,
  isLocalVoiceModelReady,
  listInstalledLocalVoiceModels,
  removeLocalVoiceModel,
  removeUnusedLocalVoiceModels,
  terminateLocalVoiceWorkers,
  transcribeLocalAudio,
  synthesizeLocalSpeech,
  streamLocalSpeech,
  verifyLocalVoiceModelReady,
  warmLocalVoiceModel,
} from '../js/voice-local-engine.js';
import { VoiceCaptureSession } from '../js/voice-capture.js';

type VoiceResponder = ((worker: RespondingVoiceWorker, request: VoiceRequest) => void) & { respondAfterTermination?: boolean };
class RespondingVoiceWorker extends EventTarget {
  declare kind: VoiceKind;
  declare respondToRequest: VoiceResponder;
  declare requests: VoiceRequest[];
  declare terminated: boolean;
  constructor(kind: VoiceKind, respond: VoiceResponder) {
    super();
    this.kind = kind;
    this.respondToRequest = respond;
    this.requests = [];
    this.terminated = false;
  }

  postMessage(request: VoiceRequest) {
    this.requests.push(request);
    queueMicrotask(() => {
      if (!this.terminated || this.respondToRequest.respondAfterTermination) {
        this.respondToRequest(this, request);
      }
    });
  }

  respond(data: VoiceReply) {
    const event = new Event('message');
    Object.defineProperty(event, 'data', { value: data });
    this.dispatchEvent(event);
  }

  terminate() {
    this.terminated = true;
  }
}

function workerKind(url: URL) {
  return String(url).includes('voice-local-tts-worker') ? 'tts' : 'stt';
}

afterEach(() => {
  terminateLocalVoiceWorkers();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('local voice worker memory safety', () => {
  it('terminates the resident Whisper worker before allocating Kokoro', async () => {
    const workers: RespondingVoiceWorker[] = [];
    const previous = configureVoiceLocalEngine({
      workerFactory: url => {
        const kind = workerKind(url);
        const worker = new RespondingVoiceWorker(kind, (instance, request) => {
          instance.respond({
            type: 'ready',
            id: request.id,
            kind,
            model: request.model,
            backend: 'wasm',
          });
        });
        workers.push(worker);
        return worker;
      },
    });
    try {
      await installLocalVoiceModel('stt', 'test-whisper-exclusive', undefined, 'wasm');
      expect(workers).toHaveLength(1);
      expect(workers[0]!.terminated).toBe(false);

      await installLocalVoiceModel('tts', 'test-kokoro-exclusive', undefined, 'wasm');
      expect(workers).toHaveLength(2);
      expect(workers[0]!.kind).toBe('stt');
      expect(workers[0]!.terminated).toBe(true);
      expect(workers[1]!.kind).toBe('tts');
    } finally {
      terminateLocalVoiceWorkers();
      configureVoiceLocalEngine(previous);
    }
  });

  it('retries a recoverable Whisper GPU error on CPU with an intact audio buffer', async () => {
    const model = 'test-whisper-gpu-fallback';
    const marker = `labcharts-voice-model-installed-stt-${encodeURIComponent(model)}`;
    localStorage.setItem(marker, JSON.stringify({
      version: '2',
      model,
      backend: 'webgpu',
      availableBackends: ['webgpu'],
    }));
    const workers: RespondingVoiceWorker[] = [];
    const previous = configureVoiceLocalEngine({
      workerFactory: url => {
        const worker = new RespondingVoiceWorker(workerKind(url), (instance, request) => {
          if (request.backend === 'webgpu') {
            instance.respond({
              type: 'error',
              id: request.id,
              backend: 'webgpu',
              message: 'WebGPU device was lost',
            });
            return;
          }
          instance.respond({
            type: 'transcript',
            id: request.id,
            model,
            backend: 'wasm',
            text: 'CPU fallback worked',
            inferenceMs: 25,
          });
        });
        workers.push(worker);
        return worker;
      },
    });
    try {
      const samples = new Float32Array([0, 0.25, -0.25, 0.5]);
      const result = await transcribeLocalAudio(samples, {
        model,
        language: 'en',
        backend: 'webgpu',
      });

      expect(result).toMatchObject({
        text: 'CPU fallback worked',
        backend: 'wasm',
        fallbackReason: 'WebGPU device was lost',
      });
      expect(workers).toHaveLength(2);
      expect(workers[0]!.terminated).toBe(true);
      expect(workers[1]!.requests[0]!.backend).toBe('wasm');
      expect((workers[1]!.requests[0]!.audio as ArrayBuffer).byteLength).toBe(samples.byteLength);
      expect(getLocalVoiceModelStatus('stt', model)).toMatchObject({
        backend: 'wasm',
        availableBackends: expect.arrayContaining(['webgpu', 'wasm']),
      });
    } finally {
      terminateLocalVoiceWorkers();
      configureVoiceLocalEngine(previous);
    }
  });
});

it.each(['buffered', 'stream-before', 'stream-after'] as const)('keeps TTS CPU retry before the first audio chunk (%s)', async mode => {
  const model = 'test-kokoro-cpu-retry';
  localStorage.setItem(`labcharts-voice-model-installed-tts-${encodeURIComponent(model)}`, JSON.stringify({
    version: '2', model, backend: 'webgpu', availableBackends: ['wasm', 'webgpu'],
  }));
  const workers: RespondingVoiceWorker[] = [];
  const samples = new Float32Array([0.25, -0.25]);
  const previous = configureVoiceLocalEngine({
    workerFactory: url => {
      const worker = new RespondingVoiceWorker(workerKind(url), (instance, request) => {
        const chunk = { type: 'audio-chunk', id: request.id, samples: samples.slice().buffer, sampleRate: 24000 };
        if (request.backend === 'webgpu') {
          if (mode === 'stream-after') instance.respond(chunk);
          instance.respond({ type: 'error', id: request.id, backend: 'webgpu', message: 'GPU inference failed' });
          return;
        }
        if (mode !== 'buffered') instance.respond(chunk);
        instance.respond({
          type: mode === 'buffered' ? 'audio' : 'audio-done', id: request.id, model, backend: 'wasm',
          samples: samples.slice().buffer, sampleRate: 24000, inferenceMs: 5, audioSeconds: samples.length / 24000,
        });
      });
      workers.push(worker);
      return worker;
    },
  });
  try {
    const options = { model, backend: 'webgpu' };
    if (mode === 'buffered') {
      const result = await synthesizeLocalSpeech('Hello', options);
      expect([...result.samples]).toEqual([...samples]);
      expect(result).toMatchObject({ backend: 'wasm', fallbackReason: 'GPU inference failed' });
    } else {
      const reader = streamLocalSpeech('Hello', options).getReader();
      const first = await reader.read();
      expect(first.done).toBe(false);
      expect([...first.value!.samples]).toEqual([...samples]);
      if (mode === 'stream-after') {
        await expect(reader.read()).rejects.toMatchObject({ message: 'GPU inference failed', voiceBackend: 'webgpu' });
      } else {
        await expect(reader.read()).resolves.toEqual({ done: true, value: undefined });
      }
    }
    expect(workers).toHaveLength(mode === 'stream-after' ? 1 : 2);
    if (mode !== 'stream-after') {
      expect(workers[0]!.terminated).toBe(true);
      expect(workers[1]!.requests[0]!.backend).toBe('wasm');
      expect(getLocalVoiceModelStatus('tts', model)).toMatchObject({ backend: 'wasm', fallbackReason: 'GPU inference failed' });
    }
  } finally {
    terminateLocalVoiceWorkers();
    configureVoiceLocalEngine(previous);
  }
});

describe('Parakeet IndexedDB cache verification and idle worker unload', () => {
  async function seedParakeetCache(idb: IDBFactory, keys: string[]) {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = idb.open('parakeet-cache-db', 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains('file-store')) {
          req.result.createObjectStore('file-store');
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['file-store'], 'readwrite');
      const store = tx.objectStore('file-store');
      for (const key of keys) store.put(new Uint8Array([1, 2, 3]), key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }

  it('verifies and removes Parakeet TDT v3 weights in IndexedDB per backend', async () => {
    const idb = new IDBFactory();
    vi.stubGlobal('indexedDB', idb);
    const model = 'ysdede/parakeet-tdt-0.6b-v3-onnx';
    const marker = `labcharts-voice-model-installed-stt-${encodeURIComponent(model)}`;

    // Missing DB invalidates stale marker without leaving an empty DB behind.
    localStorage.setItem(marker, JSON.stringify({
      version: '2',
      model,
      backend: 'wasm',
      availableBackends: ['wasm'],
    }));
    await expect(verifyLocalVoiceModelReady('stt', model, 'wasm')).resolves.toBe(false);
    expect(localStorage.getItem(marker)).toBeNull();

    // Seed CPU int8 weights and verify CPU passes while GPU does not.
    await seedParakeetCache(idb, [
      `hf-${model}-main--encoder-model.int8.onnx`,
      `hf-${model}-main--decoder_joint-model.int8.onnx`,
      `hf-${model}-main--vocab.txt`,
      'hf-other/model-main--encoder-model.int8.onnx',
    ]);
    localStorage.setItem(marker, JSON.stringify({
      version: '2',
      model,
      backend: 'wasm',
      availableBackends: ['wasm', 'webgpu'],
    }));
    await expect(verifyLocalVoiceModelReady('stt', model, 'wasm')).resolves.toBe(true);
    await expect(verifyLocalVoiceModelReady('stt', model, 'webgpu')).resolves.toBe(false);
    // Pruning missing GPU weights must preserve the intact CPU marker.
    expect(isLocalVoiceModelReady('stt', model, 'wasm')).toBe(true);
    expect(isLocalVoiceModelReady('stt', model, 'webgpu')).toBe(false);
    expect(getLocalVoiceModelStatus('stt', model)?.availableBackends).toEqual(['wasm']);

    // Removing deletes only this model's keys from parakeet-cache-db.
    await expect(removeLocalVoiceModel('stt', model)).resolves.toBe(3);
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = idb.open('parakeet-cache-db', 1);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const remaining = await new Promise<IDBValidKey[]>((resolve, reject) => {
      const tx = db.transaction(['file-store'], 'readonly');
      const req = tx.objectStore('file-store').getAllKeys();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    db.close();
    expect(remaining).toEqual(['hf-other/model-main--encoder-model.int8.onnx']);
  });

  it('terminates an idle STT worker after 5 minutes to release model memory', async () => {
    vi.useFakeTimers();
    const workers: RespondingVoiceWorker[] = [];
    const previous = configureVoiceLocalEngine({
      workerFactory: url => {
        const worker = new RespondingVoiceWorker(workerKind(url), (instance, request) => {
          instance.respond({
            type: 'ready',
            id: request.id,
            kind: 'stt',
            model: request.model,
            backend: 'wasm',
          });
        });
        workers.push(worker);
        return worker;
      },
    });
    try {
      await installLocalVoiceModel('stt', 'ysdede/parakeet-tdt-0.6b-v3-onnx', undefined, 'wasm');
      expect(workers).toHaveLength(1);
      expect(workers[0]!.terminated).toBe(false);

      await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
      expect(workers[0]!.terminated).toBe(true);
    } finally {
      terminateLocalVoiceWorkers();
      configureVoiceLocalEngine(previous);
    }
  });

  it('pre-warms an installed local STT worker without throwing on failure', async () => {
    const model = 'ysdede/parakeet-tdt-0.6b-v3-onnx';
    const workers: RespondingVoiceWorker[] = [];
    const previous = configureVoiceLocalEngine({
      workerFactory: url => {
        const worker = new RespondingVoiceWorker(workerKind(url), (instance, request) => {
          instance.respond({ type: 'ready', id: request.id, kind: 'stt', model: request.model, backend: 'wasm' });
        });
        workers.push(worker);
        return worker;
      },
    });
    try {
      await expect(warmLocalVoiceModel('stt', model, 'wasm')).resolves.toBe(false);
      expect(workers).toHaveLength(0);

      localStorage.setItem(`labcharts-voice-model-installed-stt-${encodeURIComponent(model)}`, JSON.stringify({
        version: '2', model, backend: 'wasm', availableBackends: ['wasm'],
      }));
      await expect(warmLocalVoiceModel('stt', model, 'wasm')).resolves.toBe(true);
      expect(workers).toHaveLength(1);
      expect(workers[0]!.requests[0]).toMatchObject({ type: 'init', model, backend: 'wasm' });
    } finally {
      terminateLocalVoiceWorkers();
      configureVoiceLocalEngine(previous);
    }
  });
});

describe('VoiceCaptureSession AudioWorklet and pre-speech lookback', () => {
  it('captures via AudioWorklet, retains pre-speech lookback, and flushes on natural pauses', async () => {
    let workletPortHandler: ((event: { data: Float32Array }) => void) | null = null;
    const addModule = vi.fn().mockResolvedValue(undefined);
    const closePort = vi.fn();
    class StubWorkletNode {
      port = {
        close: closePort,
        set onmessage(fn: typeof workletPortHandler) { workletPortHandler = fn; },
        get onmessage() { return workletPortHandler; },
      };
      connect() {}
      disconnect() {}
    }
    class StubAudioContext {
      sampleRate = 16_000;
      destination = {};
      audioWorklet = { addModule };
      close = vi.fn();
      createMediaStreamSource() { return { connect() {} }; }
      createAnalyser() { return { fftSize: 128, smoothingTimeConstant: 0.72, getByteTimeDomainData() {} }; }
      createGain() { return { gain: { value: 1 }, connect() {} }; }
    }
    class StubRecorder extends EventTarget {
      static isTypeSupported = () => true;
      state = 'inactive';
      mimeType = 'audio/webm';
      start() { this.state = 'recording'; }
      stop() { this.state = 'inactive'; this.dispatchEvent(new Event('stop')); }
    }
    vi.stubGlobal('AudioContext', StubAudioContext);
    vi.stubGlobal('AudioWorkletNode', StubWorkletNode);
    const segments: Blob[] = [];
    const session = new VoiceCaptureSession({
      mediaDevices: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] }) } as unknown as MediaDevices,
      MediaRecorderClass: StubRecorder as unknown as typeof MediaRecorder,
      onSegment: blob => segments.push(blob),
    });
    await session.start();
    await vi.waitFor(() => expect(workletPortHandler).toBeTypeOf('function'));
    expect(addModule).toHaveBeenCalledOnce();

    // Feed 2.5s of silence -> trimmed to ~0.3s lookback ring (4800 samples).
    for (let i = 0; i < 20; i += 1) {
      workletPortHandler!({ data: new Float32Array(2048).fill(0.002) });
    }
    expect(segments).toHaveLength(0);

    // Feed 1.0s of speech + 0.5s of pause -> should flush with lookback included (>1.5s WAV).
    for (let i = 0; i < 8; i += 1) {
      workletPortHandler!({ data: new Float32Array(2048).fill(0.12) });
    }
    for (let i = 0; i < 4; i += 1) {
      workletPortHandler!({ data: new Float32Array(2048).fill(0.002) });
    }
    expect(segments).toHaveLength(1);
    // 44-byte WAV header + >24,000 samples * 2 bytes (lookback + 1.0s speech + 0.5s pause)
    expect(segments[0]!.size).toBeGreaterThan(44 + 24_000 * 2);
    const fullWav = session.getFullPcmWavBlob();
    expect(fullWav).toBeInstanceOf(Blob);
    expect(fullWav!.size).toBeGreaterThan(segments[0]!.size);

    session.cancel();
    expect(closePort).toHaveBeenCalledOnce();
  });

  it('awaits AudioWorklet setup before recorder.start() and flushes buffered tail samples on flushCapture()', async () => {
    const order: string[] = [];
    let workletPortHandler: ((event: { data: Float32Array | string }) => void) | null = null;
    let resolveAddModule!: () => void;
    const addModule = vi.fn(() => new Promise<void>(resolve => {
      resolveAddModule = () => {
        order.push('addModule-done');
        resolve();
      };
    }));
    const postMessage = vi.fn((message: unknown) => {
      if (message === 'flush') {
        order.push('worklet-flush');
        workletPortHandler?.({ data: new Float32Array(4_800).fill(0.15) });
        workletPortHandler?.({ data: 'flushed' });
      }
    });
    class StubWorkletNode {
      port = {
        close: vi.fn(),
        postMessage,
        set onmessage(fn: typeof workletPortHandler) { workletPortHandler = fn; },
        get onmessage() { return workletPortHandler; },
      };
      connect() {}
      disconnect() {}
    }
    class StubAudioContext {
      sampleRate = 16_000;
      destination = {};
      audioWorklet = { addModule };
      close = vi.fn();
      createMediaStreamSource() { return { connect() {} }; }
      createAnalyser() { return { fftSize: 128, smoothingTimeConstant: 0.72, getByteTimeDomainData() {} }; }
      createGain() { return { gain: { value: 1 }, connect() {} }; }
    }
    class StubRecorder extends EventTarget {
      static isTypeSupported = () => true;
      state = 'inactive';
      mimeType = 'audio/webm';
      start() { order.push('recorder-start'); this.state = 'recording'; }
      stop() { this.state = 'inactive'; this.dispatchEvent(new Event('stop')); }
    }
    vi.stubGlobal('AudioContext', StubAudioContext);
    vi.stubGlobal('AudioWorkletNode', StubWorkletNode);
    const session = new VoiceCaptureSession({
      mediaDevices: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] }) } as unknown as MediaDevices,
      MediaRecorderClass: StubRecorder as unknown as typeof MediaRecorder,
      onSegment: () => {},
    });
    const starting = session.start();
    await vi.waitFor(() => expect(addModule).toHaveBeenCalledOnce());
    expect(order).toEqual([]);
    resolveAddModule();
    await starting;
    expect(order).toEqual(['addModule-done', 'recorder-start']);

    expect(session.getFullPcmWavBlob()).toBeNull();
    await session.flushCapture();
    expect(postMessage).toHaveBeenCalledWith('flush');
    const flushedWav = session.getFullPcmWavBlob();
    expect(flushedWav).toBeInstanceOf(Blob);
    expect(flushedWav!.size).toBe(44 + 4_800 * 2);
    session.cancel();
  });

  it('lists installed local models and removes only unused models', async () => {
    const idb = new IDBFactory();
    vi.stubGlobal('indexedDB', idb);
    vi.stubGlobal('caches', {
      keys: vi.fn().mockResolvedValue([]),
    });
    const parakeet = 'ysdede/parakeet-tdt-0.6b-v3-onnx';
    const moonshine = 'onnx-community/moonshine-base-ONNX';
    localStorage.setItem(`labcharts-voice-model-installed-stt-${encodeURIComponent(parakeet)}`, JSON.stringify({
      version: '2', model: parakeet, backend: 'wasm', availableBackends: ['wasm'],
    }));
    localStorage.setItem(`labcharts-voice-model-installed-stt-${encodeURIComponent(moonshine)}`, JSON.stringify({
      version: '2', model: moonshine, backend: 'wasm', availableBackends: ['wasm'],
    }));

    const installed = listInstalledLocalVoiceModels();
    expect(installed.map(m => ({ id: m.id, approxMB: m.approxMB }))).toEqual([
      { id: parakeet, approxMB: 670 },
      { id: moonshine, approxMB: 65 },
    ]);

    const cleanup = await removeUnusedLocalVoiceModels(parakeet, 'onnx-community/Kokoro-82M-v1.0-ONNX');
    expect(cleanup).toEqual({ removedModels: 1, freedMB: 65 });
    expect(listInstalledLocalVoiceModels().map(m => m.id)).toEqual([parakeet]);
  });
});
