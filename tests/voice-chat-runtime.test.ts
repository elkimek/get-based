// @vitest-environment jsdom

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {Mock} from 'vitest';
import type {VoicePlayerOptions} from '../js/voice-player.js';
import type {LocalVoiceWorker} from '../js/voice-local-engine.js';
type VoicePlayerFixtureOptions = Omit<VoicePlayerOptions, 'audioFactory' | 'audioContextFactory' | 'mediaSourceFactory' | 'createObjectURL'> & {audioFactory?: () => FakeAudio; audioContextFactory?: () => FakeAudioContext; mediaSourceFactory?: () => FakeMediaSource; createObjectURL?: (value: Blob) => string};
type CaptureFixtureOptions = {mediaDevices: {getUserMedia: () => Promise<{getTracks(): {stop(): void}[]}>}; MediaRecorderClass: typeof FakeMediaRecorder; maxDurationMs: number};
type PendingVoiceFetch = {resolve(value: Response): void; signal: AbortSignal | null | undefined};
type FakeAudioBuffer = {duration: number; getChannelData(): Float32Array};

import { state } from '../js/state.js';
import { configureAppExtension } from '../js/app-extension-runtime.js';
import {
  AI_TRANSPARENCY_KEY,
  AI_TRANSPARENCY_VERSION,
  CLOUD_AI_CONSENT_KEY,
  CLOUD_AI_CONSENT_VERSION,
} from '../js/cloud-ai-consent.js';
import { clearKeyCache, updateKeyCache } from '../js/crypto-key-cache.js';
import {
  buildActionBar,
  configureChatMessageActionDeps,
} from '../js/chat-actions.js';
import { closeChatPanel, configureChatPanel } from '../js/chat-panel.js';
import { ensureChatMessageActions } from '../js/chat-message-actions-component.js';
import {
  installVoiceSettingsPanel,
  renderVoiceSettingsPanel,
} from '../js/settings-voice-panel.js';
import { disposeVoiceSettingsPanel } from '../js/settings-voice-component.js';
import { voiceProviderKeyStatus } from '../js/settings-voice-view.js';
import { VoiceCaptureSession, preferredMimeType } from '../js/voice-capture.js';
import { getVoiceSettings, setVoiceSetting } from '../js/voice-settings-storage.js';
import {
  configureVoiceLocalEngine,
  terminateLocalVoiceWorker,
  transcribeLocalAudio,
} from '../js/voice-local-engine.js';
import { VoicePlayer, trimPcmEdgeSilence, voicePlayer } from '../js/voice-player.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const realFetch = globalThis.fetch;

function approveCloudAIProvider(provider: string) {
  localStorage.setItem(AI_TRANSPARENCY_KEY, JSON.stringify({
    version: AI_TRANSPARENCY_VERSION,
    acknowledged: true,
  }));
  localStorage.setItem(CLOUD_AI_CONSENT_KEY, JSON.stringify({
    version: CLOUD_AI_CONSENT_VERSION,
    approvals: { [provider]: { accepted: true, provider } },
  }));
}

class FakeMediaRecorder extends EventTarget {
  declare mimeType: string;
  declare state: string;
  static isTypeSupported(type: string) {
    return type === 'audio/webm;codecs=opus';
  }

  constructor(_stream: unknown, options: {mimeType?: string} = {}) {
    super();
    this.mimeType = options.mimeType || 'audio/webm';
    this.state = 'inactive';
  }

  start() {
    this.state = 'recording';
  }

  stop() {
    const dataEvent = new Event('dataavailable');
    Object.defineProperty(dataEvent, 'data', {
      value: new Blob(['voice'], { type: this.mimeType }),
    });
    this.dispatchEvent(dataEvent);
    this.state = 'inactive';
    this.dispatchEvent(new Event('stop'));
  }
}

class FakeAudio extends EventTarget {
  declare paused: boolean;
  declare src: string;
  declare playbackRate: number;
  constructor() {
    super();
    this.paused = true;
    this.src = '';
    this.playbackRate = 1;
  }

  play() {
    this.paused = false;
    return Promise.resolve();
  }

  pause() {
    this.paused = true;
  }

  removeAttribute() {}
  load() {}
}

class FakeSourceBuffer extends EventTarget {
  declare updating: boolean;
  declare appended: Uint8Array[];
  constructor() {
    super();
    this.updating = false;
    this.appended = [];
  }

  appendBuffer(bytes: ArrayBuffer) {
    this.updating = true;
    this.appended.push(new Uint8Array(bytes));
    queueMicrotask(() => {
      this.updating = false;
      this.dispatchEvent(new Event('updateend'));
    });
  }

  abort() {
    this.updating = false;
  }
}

class FakeMediaSource extends EventTarget {
  declare readyState: string;
  declare sourceBuffer: FakeSourceBuffer;
  constructor() {
    super();
    this.readyState = 'closed';
    this.sourceBuffer = new FakeSourceBuffer();
  }

  open() {
    this.readyState = 'open';
    this.dispatchEvent(new Event('sourceopen'));
  }

  addSourceBuffer() {
    return this.sourceBuffer;
  }

  endOfStream() {
    this.readyState = 'ended';
  }
}

class FakeBufferSource {
  declare buffer: unknown;
  declare playbackRate: {value: number};
  declare onended: (() => unknown) | null;
  declare connected: boolean;
  declare startTime: number | null;
  declare finish: (() => unknown) | undefined;
  constructor() {
    this.buffer = null;
    this.playbackRate = { value: 1 };
    this.onended = null;
    this.connected = false;
    this.startTime = null;
  }

  connect() { this.connected = true; }
  disconnect() { this.connected = false; }
  stop() {}
  start(time: number) {
    this.startTime = time;
    queueMicrotask(() => this.onended?.());
  }
}

class FakeAudioContext {
  declare state: string;
  declare destination: object;
  declare source: FakeBufferSource | null;
  declare sources: FakeBufferSource[];
  declare currentTime: number;
  declare createdBuffers: FakeAudioBuffer[];
  constructor() {
    this.state = 'suspended';
    this.destination = {};
    this.source = null;
    this.sources = [];
    this.currentTime = 0;
    this.createdBuffers = [];
  }

  async resume() { this.state = 'running'; }
  async decodeAudioData() { return {}; }
  createBuffer(_channels: number, length: number, sampleRate: number) {
    const channel = new Float32Array(length);
    const buffer = {
      duration: length / sampleRate,
      getChannelData: () => channel,
    };
    this.createdBuffers.push(buffer);
    return buffer;
  }
  createBufferSource() {
    this.source = new FakeBufferSource();
    this.sources.push(this.source);
    return this.source;
  }
}

class ManualAudioContext extends FakeAudioContext {
  constructor() {
    super();
    this.sources = [];
  }

  override createBufferSource() {
    const source = new FakeBufferSource();
    source.start = () => {};
    source.finish = () => source.onended?.();
    this.source = source;
    this.sources.push(source);
    return source;
  }
}

class ControlledVoiceWorker extends EventTarget {
  declare request: Parameters<LocalVoiceWorker['postMessage']>[0] | null;
  constructor() {
    super();
    this.request = null;
  }

  postMessage(request: Parameters<LocalVoiceWorker['postMessage']>[0]) {
    this.request = request;
  }

  respond(data: unknown) {
    const event = new Event('message');
    Object.defineProperty(event, 'data', { value: data });
    this.dispatchEvent(event);
  }

  terminate() {}
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(AI_TRANSPARENCY_KEY, JSON.stringify({
    version: AI_TRANSPARENCY_VERSION,
    acknowledged: true,
  }));
  document.body.innerHTML = '<div id="notification-container"></div>';
});

afterEach(() => {
  disposeVoiceSettingsPanel();
  configureAppExtension(null);
  globalThis.fetch = realFetch;
  clearKeyCache();
  vi.restoreAllMocks();
});

describe('voice capture and playback primitives', () => {
  it('chooses an available compressed microphone format', () => {
    expect(preferredMimeType(FakeMediaRecorder)).toBe('audio/webm;codecs=opus');
  });

  it('returns an audio blob and always stops microphone tracks', async () => {
    const stopTrack = vi.fn();
    const stream = {
      getTracks: () => [{ stop: stopTrack }],
    };
    const session = new (VoiceCaptureSession as unknown as new (options: CaptureFixtureOptions) => VoiceCaptureSession)({
      mediaDevices: { getUserMedia: vi.fn().mockResolvedValue(stream) },
      MediaRecorderClass: FakeMediaRecorder,
      maxDurationMs: 30_000,
    });

    await session.start();
    const blob = await session.stop();

    expect(blob.type).toBe('audio/webm;codecs=opus');
    expect(blob.size).toBeGreaterThan(0);
    expect(stopTrack).toHaveBeenCalledOnce();
  });

  it('revokes each object URL after playback and rejects stopped playback', async () => {
    const audio = new FakeAudio();
    const revoke = vi.fn();
    const player = new (VoicePlayer as unknown as new (options: VoicePlayerFixtureOptions) => VoicePlayer)({
      audioFactory: () => audio,
      createObjectURL: () => 'blob:voice',
      revokeObjectURL: revoke,
    });
    const first = player.play(new Blob(['first']));
    audio.dispatchEvent(new Event('ended'));
    await expect(first).resolves.toBe(true);
    expect(revoke).toHaveBeenCalledWith('blob:voice');

    const secondAudio = new FakeAudio();
    const secondPlayer = new (VoicePlayer as unknown as new (options: VoicePlayerFixtureOptions) => VoicePlayer)({
      audioFactory: () => secondAudio,
      createObjectURL: () => 'blob:second',
      revokeObjectURL: revoke,
    });
    const second = secondPlayer.play(new Blob(['second']));
    secondPlayer.stop();
    await expect(second).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('unlocks Web Audio during the user action and plays after delayed synthesis', async () => {
    const context = new FakeAudioContext();
    const player = new (VoicePlayer as unknown as new (options: VoicePlayerFixtureOptions) => VoicePlayer)({
      audioContextFactory: () => context,
    });

    expect(player.unlock()).toBe(true);
    expect(player.hasPlaybackActivation).toBe(true);
    await Promise.resolve();
    expect(context.state).toBe('running');
    await expect(player.play(new Blob(['speech']), { rate: 1.2 })).resolves.toBe(true);
    expect(context.source!.playbackRate.value).toBe(1.2);
    expect(context.source!.connected).toBe(false);
    expect(player.isPlaying).toBe(false);
  });

  it('reports a useful error when the browser rejects audio activation', async () => {
    const context = new FakeAudioContext();
    context.resume = vi.fn().mockRejectedValue(new Error('NotAllowedError'));
    const player = new (VoicePlayer as unknown as new (options: VoicePlayerFixtureOptions) => VoicePlayer)({
      audioContextFactory: () => context,
    });

    expect(player.unlock()).toBe(true);
    const stream = new ReadableStream({
      start(controller) { controller.close(); },
    });
    await expect(player.playPcmStream(stream)).rejects.toThrow(
      'Audio playback could not be enabled. Tap Listen again and check this site’s sound permission.',
    );
    expect(player.hasPlaybackActivation).toBe(false);
  });

  it('buffers a provider stream only when MediaSource playback is unavailable', async () => {
    const audio = new FakeAudio();
    const player = new (VoicePlayer as unknown as new (options: VoicePlayerFixtureOptions) => VoicePlayer)({
      audioFactory: () => audio,
      isMediaSourceTypeSupported: () => false,
      createObjectURL: blob => `blob:stream-${blob.size}`,
      revokeObjectURL: vi.fn(),
    });
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        controller.enqueue(new Uint8Array([3, 4]));
        controller.close();
      },
    });

    const playback = player.playStream(stream, { contentType: 'audio/mpeg' });
    await vi.waitFor(() => expect(audio.src).toBe('blob:stream-4'));
    audio.dispatchEvent(new Event('ended'));

    await expect(playback).resolves.toBe(true);
  });

  it('buffers automatic provider playback through the user-unlocked audio context', async () => {
    const context = new FakeAudioContext();
    const player = new (VoicePlayer as unknown as new (options: VoicePlayerFixtureOptions) => VoicePlayer)({
      audioContextFactory: () => context,
      mediaSourceFactory: () => new FakeMediaSource(),
      isMediaSourceTypeSupported: () => true,
    });
    expect(player.unlock()).toBe(true);
    await Promise.resolve();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3, 4]));
        controller.close();
      },
    });

    await expect(player.playStream(stream, {
      contentType: 'audio/mpeg',
      progressive: false,
    })).resolves.toBe(true);
    expect(context.source).not.toBeNull();
  });

  it('primes media playback and appends provider bytes progressively', async () => {
    const audio = new FakeAudio();
    const mediaSource = new FakeMediaSource();
    const player = new (VoicePlayer as unknown as new (options: VoicePlayerFixtureOptions) => VoicePlayer)({
      audioFactory: () => audio,
      mediaSourceFactory: () => mediaSource,
      isMediaSourceTypeSupported: type => type === 'audio/mpeg',
      createObjectURL: () => 'blob:media-source',
      revokeObjectURL: vi.fn(),
    });
    let releaseSecondChunk: (() => void) | undefined;
    const secondChunkReady = new Promise<void>(resolve => { releaseSecondChunk = resolve; });
    const stream = new ReadableStream({
      async start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        await secondChunkReady;
        controller.enqueue(new Uint8Array([3, 4]));
        controller.close();
      },
    });

    expect(player.primeStreamPlayback('audio/mpeg')).toBe(true);
    expect(audio.paused).toBe(false);
    const playback = player.playStream(stream, { contentType: 'audio/mpeg' });
    mediaSource.open();
    await vi.waitFor(() => expect(mediaSource.sourceBuffer.appended).toHaveLength(1));
    expect(mediaSource.sourceBuffer.appended[0]).toEqual(new Uint8Array([1, 2]));
    releaseSecondChunk!();
    await vi.waitFor(() => expect(mediaSource.sourceBuffer.appended).toHaveLength(2));
    audio.dispatchEvent(new Event('ended'));

    await expect(playback).resolves.toBe(true);
    expect(mediaSource.readyState).toBe('ended');
  });

  it('cancels and releases a failed provider stream before clearing session state', async () => {
    const audio = new FakeAudio();
    const mediaSource = new FakeMediaSource();
    mediaSource.sourceBuffer.appendBuffer = () => {
      throw new Error('decoder rejected bytes');
    };
    const cancel = vi.fn();
    const revoke = vi.fn();
    const pause = vi.spyOn(audio, 'pause');
    const player = new (VoicePlayer as unknown as new (options: VoicePlayerFixtureOptions) => VoicePlayer)({
      audioFactory: () => audio,
      mediaSourceFactory: () => mediaSource,
      isMediaSourceTypeSupported: () => true,
      createObjectURL: () => 'blob:failed-stream',
      revokeObjectURL: revoke,
    });
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
      },
      cancel,
    });

    expect(player.primeStreamPlayback('audio/mpeg')).toBe(true);
    const playback = player.playStream(stream, { contentType: 'audio/mpeg' });
    mediaSource.open();

    await expect(playback).rejects.toThrow('decoder rejected bytes');
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
    expect(pause).toHaveBeenCalled();
    expect(revoke).toHaveBeenCalledWith('blob:failed-stream');
    expect(player.audio).toBeNull();
    expect(player.streamReader).toBeNull();
    expect(player.sourceBuffer).toBeNull();
  });

  it('schedules local PCM chunks as Kokoro emits them', async () => {
    const context = new FakeAudioContext();
    const player = new (VoicePlayer as unknown as new (options: VoicePlayerFixtureOptions) => VoicePlayer)({
      audioContextFactory: () => context,
    });
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue({
          samples: new Float32Array([0, 0.25, -0.25]),
          sampleRate: 24_000,
        });
        controller.enqueue({
          samples: new Float32Array([0.1, -0.1]),
          sampleRate: 24_000,
        });
        controller.close();
      },
    });

    await expect(player.playPcmStream(stream)).resolves.toBe(true);
    expect(context.createdBuffers).toHaveLength(2);
    expect(context.createdBuffers[0]!.getChannelData()).toEqual(
      new Float32Array([0, 0.25, -0.25]),
    );
    expect(player.scheduledAudioSources.size).toBe(0);
  });

  it('starts Kokoro playback immediately after the first chunk', async () => {
    const context = new FakeAudioContext();
    const player = new (VoicePlayer as unknown as new (options: VoicePlayerFixtureOptions) => VoicePlayer)({
      audioContextFactory: () => context,
    });
    let streamController: ReadableStreamDefaultController<unknown> | undefined;
    const stream = new ReadableStream({
      start(controller) { streamController = controller; },
    });

    const onPlaybackStart = vi.fn();
    const playback = player.playPcmStream(stream, {
      onPlaybackStart,
    });
    streamController!.enqueue({
      samples: new Float32Array(8_000).fill(0.1),
      sampleRate: 8_000,
    });
    await vi.waitFor(() => expect(context.createdBuffers).toHaveLength(1));
    expect(onPlaybackStart).toHaveBeenCalledOnce();
    streamController!.close();

    await expect(playback).resolves.toBe(true);
  });

  it('reports when local playback underruns and when speech resumes', async () => {
    const context = new ManualAudioContext();
    const player = new (VoicePlayer as unknown as new (options: VoicePlayerFixtureOptions) => VoicePlayer)({ audioContextFactory: () => context });
    let streamController: ReadableStreamDefaultController<unknown> | undefined;
    const stream = new ReadableStream({
      start(controller) { streamController = controller; },
    });
    const onPlaybackStart = vi.fn();
    const onPlaybackWaiting = vi.fn();
    const playback = player.playPcmStream(stream, {
      onPlaybackStart,
      onPlaybackWaiting,
    });

    streamController!.enqueue({ samples: new Float32Array(8_000).fill(0.1), sampleRate: 8_000 });
    await vi.waitFor(() => expect(context.sources).toHaveLength(1));
    expect(onPlaybackStart).toHaveBeenCalledOnce();
    context.sources[0]!.finish!();
    expect(onPlaybackWaiting).toHaveBeenCalledOnce();

    streamController!.enqueue({ samples: new Float32Array(8_000).fill(0.1), sampleRate: 8_000 });
    await vi.waitFor(() => expect(context.sources).toHaveLength(2));
    expect(onPlaybackStart).toHaveBeenCalledTimes(2);
    streamController!.close();
    await Promise.resolve();
    context.sources[1]!.finish!();

    await expect(playback).resolves.toBe(true);
  });

  it('aborts a stalled local transcription worker', async () => {
    const worker = new ControlledVoiceWorker();
    const terminate = vi.spyOn(worker, 'terminate');
    const previous = configureVoiceLocalEngine({ workerFactory: () => worker });
    const controller = new AbortController();
    try {
      const pending = transcribeLocalAudio(new Float32Array(160), {
        model: 'onnx-community/whisper-small',
        backend: 'wasm',
        signal: controller.signal,
      });
      await vi.waitFor(() => expect(worker.request?.type).toBe('transcribe'));
      controller.abort(new DOMException('Cancelled in test', 'AbortError'));

      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      expect(terminate).toHaveBeenCalledOnce();
    } finally {
      terminateLocalVoiceWorker('stt');
      configureVoiceLocalEngine(previous);
    }
  });

  it('keeps a short natural pause while trimming excessive PCM edge silence', () => {
    const samples = new Float32Array(24_000);
    samples.fill(0.2, 8_000, 16_000);
    const trimmed = trimPcmEdgeSilence(samples, 24_000);
    expect(trimmed.length).toBe(8_000 + (2 * 1_440));
    expect(trimmed[1_440]).toBeCloseTo(0.2);
  });
});

describe('voice settings and chat controls', () => {
  it('loads curated OpenRouter models and model-specific voices automatically', async () => {
    localStorage.setItem('labcharts-ai-provider', 'openrouter');
    updateKeyCache('labcharts-openrouter-key', 'or-ai-key');
    globalThis.fetch = vi.fn().mockImplementation(url => Promise.resolve(new Response(JSON.stringify({
      data: String(url).includes('transcription')
        ? [
            { id: 'openai/whisper-large-v3' },
            { id: 'openai/whisper-large-v3-turbo' },
            { id: 'openai/gpt-4o-mini-transcribe' },
            { id: 'obscure/stt' },
          ]
        : [
            {
              id: 'x-ai/grok-voice-tts-1.0',
              supported_voices: ['eve', 'ara', 'rex', 'sal', 'leo'],
            },
            {
              id: 'google/gemini-3.1-flash-tts-preview',
              supported_voices: ['Zephyr', 'Puck'],
            },
            {
              id: 'hexgrad/kokoro-82m',
              supported_voices: ['af_heart', 'bm_george'],
            },
          ],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })));

    document.body.innerHTML = `<main>${renderVoiceSettingsPanel(true)}</main>`;
    installVoiceSettingsPanel(document);
    const sttModel = document.querySelector<HTMLElement>('[data-voice-openrouter-model-label="stt"]');
    const ttsModel = document.querySelector<HTMLElement>('[data-voice-openrouter-model-label="tts"]');
    const voice = document.querySelector<HTMLSelectElement>('[data-voice-cloud-voices="openrouter"]');

    await vi.waitFor(() => expect(voice!.options).toHaveLength(2));
    expect(sttModel!.textContent).toBe('Whisper Large V3');
    expect(ttsModel!.textContent).toBe('Kokoro 82M');
    expect(voice!.value).toBe('af_heart');
    expect(voice!.options[0]!.textContent).toBe('Af Heart · en-US · female');
    expect(document.body.textContent).not.toContain('Grok Voice via OpenRouter');
  });

  it('keeps public BYOK OpenRouter TTS on progressive playback', async () => {
    const originalHistory = state.chatHistory;
    const originalThreadId = state.currentThreadId;
    localStorage.setItem('labcharts-ai-provider', 'openrouter');
    approveCloudAIProvider('openrouter');
    updateKeyCache('labcharts-openrouter-key', 'or-byok-voice-key');
    state.currentThreadId = 'openrouter-tts-progressive-test';
    state.chatHistory = [{ role: 'assistant', content: 'A spoken BYOK reply.' }];
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3]), {
      status: 200,
      headers: { 'Content-Type': 'audio/mpeg' },
    }));
    const unlock = vi.spyOn(VoicePlayer.prototype, 'unlock').mockReturnValue(true);
    const prime = vi.spyOn(VoicePlayer.prototype, 'primeStreamPlayback').mockReturnValue(true);
    const playStream = vi.spyOn(VoicePlayer.prototype, 'playStream').mockResolvedValue(true);

    try {
      const { readAssistantMessage } = await import('../js/voice-controller.js');
      await expect(readAssistantMessage(0)).resolves.toBe(true);

      expect(unlock).toHaveBeenCalledOnce();
      expect(prime).toHaveBeenCalledWith('audio/mpeg', 1);
      expect(playStream).toHaveBeenCalledWith(expect.any(ReadableStream), expect.objectContaining({
        contentType: 'audio/mpeg',
        progressive: true,
      }));
    } finally {
      state.chatHistory = originalHistory;
      state.currentThreadId = originalThreadId;
    }
  });

  it('keeps speech preparation cancellable while a provider is still responding', async () => {
    const originalHistory = state.chatHistory;
    const originalThreadId = state.currentThreadId;
    localStorage.setItem('labcharts-ai-provider', 'openrouter');
    approveCloudAIProvider('openrouter');
    updateKeyCache('labcharts-openrouter-key', 'or-cancellable-voice-key');
    state.currentThreadId = 'cancellable-voice-test';
    state.chatHistory = [{ role: 'assistant', content: 'A reply that is still preparing.' }];
    document.body.insertAdjacentHTML('beforeend', buildActionBar(0));
    let requestSignal: AbortSignal | null | undefined;
    globalThis.fetch = vi.fn<typeof realFetch>((_url, options) => new Promise<Response>((_resolve, reject) => {
      requestSignal = options?.signal;
      requestSignal?.addEventListener('abort', () => reject(
        requestSignal!.reason || new DOMException('Cancelled', 'AbortError'),
      ), { once: true });
    }));

    try {
      const { readAssistantMessage } = await import('../js/voice-controller.js');
      const pending = readAssistantMessage(0);
      const button = document.getElementById('chat-listen-btn-0') as HTMLButtonElement | null;
      await vi.waitFor(() => expect(button?.textContent).toContain('Preparing'));
      expect(button?.getAttribute('aria-label')).toContain('Cancel');
      await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalledOnce());
      expect(button?.disabled).toBe(false);

      await expect(readAssistantMessage(0)).resolves.toBe(false);
      await expect(pending).resolves.toBe(false);
      expect(requestSignal?.aborted).toBe(true);
      expect(button?.textContent).toContain('Listen');
    } finally {
      state.chatHistory = originalHistory;
      state.currentThreadId = originalThreadId;
    }
  });

  it('lets an edition buffer managed OpenRouter TTS instead of using MediaSource', async () => {
    const originalHistory = state.chatHistory;
    const originalThreadId = state.currentThreadId;
    configureAppExtension({
      id: 'managed-voice-buffer-test',
      voice: {
        getPlaybackPolicy: ({ providerId }) => providerId === 'openrouter'
          ? { progressive: false }
          : {},
      },
    });
    localStorage.setItem('labcharts-ai-provider', 'openrouter');
    approveCloudAIProvider('openrouter');
    updateKeyCache('labcharts-openrouter-key', 'or-managed-voice-key');
    state.currentThreadId = 'openrouter-tts-buffer-test';
    state.chatHistory = [{ role: 'assistant', content: 'A spoken subscription reply.' }];
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3]), {
      status: 200,
      headers: { 'Content-Type': 'audio/mpeg' },
    }));
    const unlock = vi.spyOn(VoicePlayer.prototype, 'unlock').mockReturnValue(true);
    const prime = vi.spyOn(VoicePlayer.prototype, 'primeStreamPlayback').mockReturnValue(true);
    const playStream = vi.spyOn(VoicePlayer.prototype, 'playStream').mockResolvedValue(true);

    try {
      const { readAssistantMessage } = await import('../js/voice-controller.js');
      await expect(readAssistantMessage(0)).resolves.toBe(true);

      expect(unlock).toHaveBeenCalled();
      expect(prime).not.toHaveBeenCalled();
      expect(playStream).toHaveBeenCalledWith(expect.any(ReadableStream), expect.objectContaining({
        contentType: 'audio/mpeg',
        progressive: false,
      }));
      expect((JSON.parse as (text: unknown) => unknown)((globalThis.fetch as Mock<typeof realFetch>).mock.calls[0]![1]!.body)).toMatchObject({
        model: 'hexgrad/kokoro-82m',
        voice: 'af_heart',
      });
    } finally {
      state.chatHistory = originalHistory;
      state.currentThreadId = originalThreadId;
    }
  });

  it('loads PPQ voice choices automatically when PPQ is the active AI provider', async () => {
    localStorage.setItem('labcharts-ai-provider', 'ppq');
    updateKeyCache('labcharts-ppq-key', 'ppq-ai-key');
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      data: [
        {
          id: 'aura-2-thalia-en',
          name: 'Thalia',
          model_id: 'deepgram_aura_2',
          language: 'en',
          gender: 'female',
        },
        {
          id: 'incompatible-eleven-voice',
          name: 'Other model',
          model_id: 'eleven_v3',
          language: 'multi',
        },
      ],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

    document.body.innerHTML = `<main>${renderVoiceSettingsPanel(true)}</main>`;
    installVoiceSettingsPanel(document);
    const row = document.querySelector<HTMLElement>('[data-voice-visible="output:ppq"]');
    const select = document.querySelector<HTMLSelectElement>('[data-voice-cloud-voices="ppq"]');

    await vi.waitFor(() => expect(select!.value).toBe('aura-2-thalia-en'));
    expect(select!.options).toHaveLength(1);
    expect(row!.hidden).toBe(false);
    expect(select!.options[0]!.textContent).toBe('Thalia · en · female');
    expect(localStorage.getItem('labcharts-ppq-voice')).toBe('aura-2-thalia-en');
  });

  it('does not let an older PPQ language request replace the current voice catalogue', async () => {
    localStorage.setItem('labcharts-ai-provider', 'ppq');
    updateKeyCache('labcharts-ppq-key', 'ppq-ai-key');
    const pending: PendingVoiceFetch[] = [];
    globalThis.fetch = vi.fn<typeof realFetch>((_url, options) => new Promise<Response>(resolve => {
      pending.push({ resolve, signal: options?.signal });
    }));

    document.body.innerHTML = `<main>${renderVoiceSettingsPanel(true)}</main>`;
    installVoiceSettingsPanel(document);
    await vi.waitFor(() => expect(pending).toHaveLength(1));

    const language = document.querySelector<HTMLSelectElement>('[data-voice-setting="outputLanguage"]');
    language!.value = 'fr';
    language!.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    expect(pending[0]!.signal!.aborted).toBe(true);

    pending[1]!.resolve(new Response(JSON.stringify({
      data: [{
        id: 'aura-2-agathe-fr',
        name: 'Agathe',
        model_id: 'deepgram_aura_2',
        language: 'fr',
        gender: 'female',
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const select = document.querySelector<HTMLSelectElement>('[data-voice-cloud-voices="ppq"]');
    await vi.waitFor(() => expect(select!.value).toBe('aura-2-agathe-fr'));

    pending[0]!.resolve(new Response(JSON.stringify({
      data: [{
        id: 'aura-2-thalia-en',
        name: 'Thalia',
        model_id: 'deepgram_aura_2',
        language: 'en',
        gender: 'female',
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(select!.value).toBe('aura-2-agathe-fr');
    expect([...select!.options].map(option => option.value)).toEqual(['aura-2-agathe-fr']);
    expect(localStorage.getItem('labcharts-ppq-voice')).toBe('aura-2-agathe-fr');
  });

  it.each([
    ['manual refresh', 'refresh-voices'],
    ['connection test', 'test-provider'],
  ])('does not let a stale PPQ %s overwrite a newer language catalogue', async (_label, action) => {
    localStorage.setItem('labcharts-ai-provider', 'ppq');
    if (action === 'test-provider') approveCloudAIProvider('ppq');
    updateKeyCache('labcharts-ppq-key', 'ppq-ai-key');
    const pending: PendingVoiceFetch[] = [];
    globalThis.fetch = vi.fn<typeof realFetch>((_url, options) => new Promise<Response>(resolve => {
      pending.push({ resolve, signal: options?.signal });
    }));
    const responseFor = (id: string, name: string, language: string) => new Response(JSON.stringify({
      data: [{
        id,
        name,
        model_id: 'deepgram_aura_2',
        language,
        gender: 'female',
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });

    document.body.innerHTML = `<main>${renderVoiceSettingsPanel(true)}</main>`;
    installVoiceSettingsPanel(document);
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    pending[0]!.resolve(responseFor('aura-2-thalia-en', 'Thalia', 'en'));
    const select = document.querySelector<HTMLSelectElement>('[data-voice-cloud-voices="ppq"]');
    await vi.waitFor(() => expect(select!.value).toBe('aura-2-thalia-en'));

    let button = document.querySelector<HTMLButtonElement>(`[data-voice-action="${action}"][data-provider="ppq"]`);
    if (!(button instanceof HTMLButtonElement)) {
      button = document.createElement('button');
      button.type = 'button';
      button.dataset.voiceAction = action;
      button.dataset.provider = 'ppq';
      document.querySelector<HTMLElement>('[data-tab-panel="voice"]')!.appendChild(button);
    }
    button.click();
    await vi.waitFor(() => expect(pending).toHaveLength(2));

    const language = document.querySelector<HTMLSelectElement>('[data-voice-setting="outputLanguage"]');
    language!.value = 'fr';
    language!.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => expect(pending).toHaveLength(3));
    pending[2]!.resolve(responseFor('aura-2-agathe-fr', 'Agathe', 'fr'));
    await vi.waitFor(() => expect(select!.value).toBe('aura-2-agathe-fr'));

    pending[1]!.resolve(responseFor('aura-2-thalia-en', 'Thalia', 'en'));
    await vi.waitFor(() => expect(button.disabled).toBe(false));

    expect(select!.value).toBe('aura-2-agathe-fr');
    expect([...select!.options].map(option => option.value)).toEqual(['aura-2-agathe-fr']);
    expect(localStorage.getItem('labcharts-ppq-voice')).toBe('aura-2-agathe-fr');
  });

  it('loads private Venice Kokoro voices automatically and saves the selection', async () => {
    localStorage.setItem('labcharts-ai-provider', 'venice');
    updateKeyCache('labcharts-venice-key', 'venice-ai-key');
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      data: [{
        id: 'tts-kokoro',
        type: 'tts',
        model_spec: {
          privacy: 'private',
          default_voice: 'af_sky',
          voices: ['af_sky', 'bm_george'],
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

    document.body.innerHTML = `<main>${renderVoiceSettingsPanel(true)}</main>`;
    installVoiceSettingsPanel(document);
    const inputRow = document.querySelector<HTMLElement>('[data-voice-visible="input:venice"]');
    const outputRows = document.querySelectorAll<HTMLElement>('[data-voice-visible="output:venice"]');
    const select = document.querySelector<HTMLSelectElement>('[data-voice-cloud-voices="venice"]');

    await vi.waitFor(() => expect(select!.options).toHaveLength(2));
    expect(inputRow!.hidden).toBe(false);
    expect(inputRow!.textContent).toContain('Whisper Large V3');
    expect(inputRow!.textContent).toContain('choose OpenRouter for dictation');
    expect([...outputRows].every(row => !row.hidden)).toBe(true);
    expect(select!.value).toBe('af_sky');
    expect(select!.options[0]!.textContent).toBe('Af Sky · en-US · female');
    expect(document.body.textContent).toContain('Private, zero-retention transcription');
    expect(document.body.textContent).toContain('separate from chat E2EE');

    select!.value = 'bm_george';
    select!.dispatchEvent(new Event('change', { bubbles: true }));
    expect(localStorage.getItem('labcharts-venice-voice')).toBe('bm_george');
  });

  it.each(['venice', 'openrouter'])('hydrates a remounted %s view independently and discards the old reply', async provider => {
    localStorage.setItem('labcharts-ai-provider', provider);
    updateKeyCache(`labcharts-${provider}-key`, 'first-test-key');
    const pending: { url: string; resolve(response: Response): void }[] = [];
    globalThis.fetch = vi.fn<typeof realFetch>(url => new Promise<Response>(resolve => { pending.push({ url: String(url), resolve }); }));
    const mountPanel = () => { document.body.innerHTML = `<main>${renderVoiceSettingsPanel(true)}</main>`; installVoiceSettingsPanel(document); };
    const responseFor = (url: string, voice: string) => new Response(JSON.stringify({ data: provider === 'venice'
      ? [{ id: 'tts-kokoro', type: 'tts', model_spec: { privacy: 'private', voices: [voice] } }]
      : url.includes('transcription') ? [{ id: 'openai/whisper-large-v3' }]
        : [{ id: 'hexgrad/kokoro-82m', supported_voices: [voice] }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    mountPanel();
    const requestsPerMount = provider === 'venice' ? 1 : 2;
    await vi.waitFor(() => expect(pending).toHaveLength(requestsPerMount));
    const oldView = document.querySelector('[data-tab-panel="voice"]');
    disposeVoiceSettingsPanel(); mountPanel();
    await vi.waitFor(() => expect(pending).toHaveLength(requestsPerMount * 2));
    for (const request of pending.slice(requestsPerMount)) request.resolve(responseFor(request.url, 'bm_george'));
    const picker = document.querySelector<HTMLSelectElement>(`[data-voice-cloud-voices="${provider}"]`)!;
    await vi.waitFor(() => expect(picker.value).toBe('bm_george'));
    for (const request of pending.slice(0, requestsPerMount)) request.resolve(responseFor(request.url, 'af_sky'));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(oldView?.isConnected).toBe(false);
    expect([...picker.options].map(option => option.value)).toEqual(['bm_george']);
    expect(localStorage.getItem(`labcharts-${provider}-voice`)).toBe('bm_george');
  });

  it('discards Venice catalogue results after the connection key changes', async () => {
    localStorage.setItem('labcharts-ai-provider', 'venice');
    updateKeyCache('labcharts-venice-key', 'old-test-key');
    let release!: (response: Response) => void;
    globalThis.fetch = vi.fn<typeof realFetch>(() => new Promise<Response>(resolve => { release = resolve; }));
    document.body.innerHTML = `<main>${renderVoiceSettingsPanel(true)}</main>`;
    installVoiceSettingsPanel(document);
    await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalledOnce());
    updateKeyCache('labcharts-venice-key', 'replacement-test-key');
    release(new Response(JSON.stringify({ data: [{ id: 'tts-kokoro', type: 'tts', model_spec: { voices: ['bm_george'] } }] }), { status: 200 }));
    await new Promise(resolve => setTimeout(resolve, 0));
    const picker = document.querySelector<HTMLSelectElement>('[data-voice-cloud-voices="venice"]')!;
    expect([...picker.options].map(option => option.value)).not.toContain('bm_george');
    expect(localStorage.getItem('labcharts-venice-voice')).toBeNull();
  });

  it('discloses encrypted sync for cloud keys without claiming local-server sync', () => {
    expect(voiceProviderKeyStatus('xai', true)).toContain('included in encrypted sync');
    expect(voiceProviderKeyStatus('elevenlabs', true)).toContain('encrypted in this browser');
    expect(voiceProviderKeyStatus('local-server', true)).toBe('Saved securely on this device');
    expect(voiceProviderKeyStatus('xai', false)).toBe('Not configured');
  });

  it('links providers by default and reveals independent choices on request', () => {
    document.body.innerHTML = `<main>${renderVoiceSettingsPanel(true)}</main>`;
    expect(installVoiceSettingsPanel(document)).toBe(true);
    const panel = document.querySelector<HTMLElement>('[data-tab-panel="voice"]');
    const inputProvider = panel!.querySelector<HTMLSelectElement>('[data-voice-setting="inputProvider"]');
    const outputProvider = panel!.querySelector<HTMLSelectElement>('[data-voice-setting="outputProvider"]');
    const sharedProvider = panel!.querySelector<HTMLSelectElement>('[data-voice-shared-provider]');
    const separateProviders = panel!.querySelector<HTMLInputElement>('[data-voice-setting="providersLinked"]');

    sharedProvider!.value = 'xai';
    sharedProvider!.dispatchEvent(new Event('change', { bubbles: true }));
    expect(localStorage.getItem('labcharts-voice-input-provider')).toBe('xai');
    expect(localStorage.getItem('labcharts-voice-output-provider')).toBe('xai');
    separateProviders!.checked = true;
    separateProviders!.dispatchEvent(new Event('change', { bubbles: true }));
    inputProvider!.value = 'xai';
    inputProvider!.dispatchEvent(new Event('change', { bubbles: true }));
    outputProvider!.value = 'elevenlabs';
    outputProvider!.dispatchEvent(new Event('change', { bubbles: true }));

    expect(localStorage.getItem('labcharts-voice-input-provider')).toBe('xai');
    expect(localStorage.getItem('labcharts-voice-output-provider')).toBe('elevenlabs');
    expect(localStorage.getItem('labcharts-voice-providers-linked')).toBe('false');
    expect(panel!.querySelector<HTMLElement>('[data-voice-visible="output:elevenlabs"]')!.hidden).toBe(false);
    expect(panel!.textContent).toContain('Use separate STT and TTS services');
    expect(panel!.querySelector<HTMLButtonElement>(
      '[data-voice-action="install-model"][data-kind="stt"]',
    )!.disabled).toBe(false);
    expect(panel!.querySelector<HTMLButtonElement>(
      '[data-voice-action="remove-model"][data-kind="stt"]',
    )!.disabled).toBe(true);
    expect(panel!.textContent).toContain('Speech-to-text');
    expect(panel!.textContent).toContain('Text-to-speech');
    expect(panel!.querySelector<HTMLDetailsElement>('.voice-advanced-connections')!.open).toBe(false);
  });

  it('keeps Kokoro playback immediate without exposing a buffering preference', () => {
    document.body.innerHTML = `<main>${renderVoiceSettingsPanel(true)}</main>`;
    installVoiceSettingsPanel(document);
    expect(document.querySelector<HTMLSelectElement>('[data-voice-setting="localTtsBuffering"]')).toBeNull();
    expect(getVoiceSettings()).not.toHaveProperty('localTtsBuffering');
    expect(document.body.textContent).not.toContain('Playback buffering');
  });

  it('requires the explicit Kokoro GPU weight download when processing changes', () => {
    localStorage.setItem('labcharts-voice-local-tts-backend', 'wasm');
    localStorage.setItem(
      'labcharts-voice-model-installed-tts-onnx-community%2FKokoro-82M-v1.0-ONNX',
      JSON.stringify({
        version: '2',
        model: 'onnx-community/Kokoro-82M-v1.0-ONNX',
        backend: 'wasm',
        availableBackends: ['wasm'],
      }),
    );
    document.body.innerHTML = `<main>${renderVoiceSettingsPanel(true)}</main>`;
    installVoiceSettingsPanel(document);
    const select = document.querySelector<HTMLSelectElement>('[data-voice-setting="localTtsBackend"]');
    select!.value = 'webgpu';
    select!.dispatchEvent(new Event('change', { bubbles: true }));
    const row = document.querySelector<HTMLElement>('[data-voice-model-kind="tts"]');
    expect(row!.textContent).toContain('GPU weights · about 330 MB');
    expect(row!.textContent).toContain('separate from the 95 MB CPU weights');
    expect(row!.textContent).toContain('GPU weights need a separate download');
    expect(row!.textContent).toContain('CPU weights remain stored');
    expect(row!.querySelector<HTMLButtonElement>('[data-voice-action="install-model"]')!.disabled).toBe(false);
  });

  it('reuses one Whisper download when switching between CPU and GPU', () => {
    const model = 'onnx-community/whisper-small';
    localStorage.setItem('labcharts-voice-local-stt-backend', 'wasm');
    localStorage.setItem(
      `labcharts-voice-model-installed-stt-${encodeURIComponent(model)}`,
      JSON.stringify({ version: '2', model, backend: 'wasm' }),
    );
    document.body.innerHTML = `<main>${renderVoiceSettingsPanel(true)}</main>`;
    installVoiceSettingsPanel(document);
    const select = document.querySelector<HTMLSelectElement>('[data-voice-setting="localSttBackend"]');
    select!.value = 'webgpu';
    select!.dispatchEvent(new Event('change', { bubbles: true }));

    const row = document.querySelector<HTMLElement>('[data-voice-model-kind="stt"]');
    expect(row!.textContent).toContain('One shared CPU/GPU file');
    expect(row!.querySelector<HTMLButtonElement>('[data-voice-action="install-model"]')!.disabled).toBe(true);
    expect(row!.querySelector<HTMLButtonElement>('[data-voice-action="install-model"]')!.textContent).toBe('Ready');
  });

  it('keeps model progress and completion attached to the selection that started them', async () => {
    const worker = new ControlledVoiceWorker();
    const previous = configureVoiceLocalEngine({ workerFactory: () => worker });
    try {
      document.body.innerHTML = `<main>${renderVoiceSettingsPanel(true)}</main>`;
      installVoiceSettingsPanel(document);
      const panel = document.querySelector<HTMLElement>('[data-tab-panel="voice"]');
      const modelSelect = panel!.querySelector<HTMLSelectElement>('[data-voice-setting="localSttModel"]');
      const backendSelect = panel!.querySelector<HTMLSelectElement>('[data-voice-setting="localSttBackend"]');
      const button = panel!.querySelector<HTMLButtonElement>(
        '[data-voice-action="install-model"][data-kind="stt"]',
      );
      button!.click();
      await vi.waitFor(() => expect(worker.request).not.toBeNull());
      expect(modelSelect!.disabled).toBe(true);
      expect(backendSelect!.disabled).toBe(true);

      modelSelect!.value = 'onnx-community/whisper-large-v3-turbo';
      modelSelect!.dispatchEvent(new Event('change', { bubbles: true }));
      const progress = panel!.querySelector<HTMLElement>('[data-voice-model-progress="stt"]');
      expect(progress!.hidden).toBe(true);
      worker.respond({
        type: 'progress',
        id: worker.request!.id,
        progress: { file: 'old-model.onnx' },
      });
      expect(progress!.hidden).toBe(true);

      worker.respond({
        type: 'ready',
        id: worker.request!.id,
        backend: 'wasm',
      });
      await vi.waitFor(() => expect(modelSelect!.disabled).toBe(false));
      const row = panel!.querySelector<HTMLElement>('[data-voice-model-kind="stt"]');
      expect(row!.querySelector<HTMLElement>('.settings-copy-title')!.textContent).toContain('Large v3 Turbo');
      expect(row!.querySelector<HTMLElement>('[data-voice-model-status="stt"]')!.textContent)
        .toBe('Not downloaded yet');
    } finally {
      terminateLocalVoiceWorker('stt');
      configureVoiceLocalEngine(previous);
    }
  });

  it('retains model progress across remount, clears busy labels and trusts current cache readiness', async () => {
    const worker = new ControlledVoiceWorker();
    const previous = configureVoiceLocalEngine({ workerFactory: () => worker });
    const mountPanel = () => { document.body.innerHTML = `<main>${renderVoiceSettingsPanel(true)}</main>`; installVoiceSettingsPanel(document); };
    try {
      mountPanel();
      document.querySelector<HTMLButtonElement>('[data-voice-action="install-model"][data-kind="stt"]')!.click();
      await vi.waitFor(() => expect(worker.request).not.toBeNull());
      worker.respond({ type: 'progress', id: worker.request!.id, progress: { file: 'model.onnx' } });
      disposeVoiceSettingsPanel(); mountPanel();
      const button = document.querySelector<HTMLButtonElement>('[data-voice-action="install-model"][data-kind="stt"]')!;
      const progress = document.querySelector<HTMLElement>('[data-voice-model-progress="stt"]')!;
      expect(button.disabled).toBe(true);
      expect(button.textContent).toBe('Downloading…');
      expect(progress.hidden).toBe(false);
      expect(progress.textContent).toContain('model.onnx');
      worker.respond({ type: 'ready', id: worker.request!.id, backend: 'wasm' });
      await vi.waitFor(() => expect(button.textContent).toBe('Ready'));
      expect(progress.textContent).toContain('Download complete');
      expect(document.querySelector<HTMLButtonElement>('[data-voice-action="remove-model"][data-kind="stt"]')!.disabled).toBe(false);
      const model = getVoiceSettings().localSttModel;
      localStorage.removeItem(`labcharts-voice-model-installed-stt-${encodeURIComponent(model)}`);
      installVoiceSettingsPanel(document);
      expect(button.disabled).toBe(false);
      expect(button.textContent).toBe('Download');
      expect(progress.hidden).toBe(true);
    } finally {
      terminateLocalVoiceWorker('stt');
      configureVoiceLocalEngine(previous);
    }
  });

  it('renders Listen only on assistant messages and delegates its exact index', () => {
    const original = state.chatHistory;
    const called: unknown[] = [];
    const previousDeps = configureChatMessageActionDeps({
      toggleMessageSpeech: (index: unknown) => called.push(index),
    });
    try {
      state.chatHistory = [
        { role: 'user', content: 'Question' },
        { role: 'assistant', content: 'Answer' },
      ];
      expect(buildActionBar(0)).toBe('');
      document.body.innerHTML = buildActionBar(1);
      const button = document.getElementById('chat-listen-btn-1');
      expect(button?.textContent).toContain('Listen');
      button!.click();
      expect(called).toEqual([1]);
    } finally {
      configureChatMessageActionDeps(previousDeps);
      state.chatHistory = original;
    }
  });

  it('preserves speech playback when the chat panel closes', () => {
    const stopVoiceActivity = vi.fn();
    const previous = configureChatPanel({ stopVoiceActivity });
    document.body.innerHTML = `
      <aside id="chat-panel" class="open"></aside>
      <div id="chat-backdrop" class="open"></div>
      <button id="chat-fab" class="hidden"></button>
    `;
    try {
      closeChatPanel();
      expect(stopVoiceActivity).toHaveBeenCalledWith({ preservePlayback: true });
      expect(document.getElementById('chat-panel')!.classList.contains('open')).toBe(false);
    } finally {
      configureChatPanel(previous);
    }
  });

  it('shows cancellable preparation until local Kokoro audio actually starts', async () => {
    const originalHistory = state.chatHistory;
    const originalThreadId = state.currentThreadId;
    const worker = new ControlledVoiceWorker();
    const previousEngine = configureVoiceLocalEngine({ workerFactory: () => worker });
    const model = 'onnx-community/Kokoro-82M-v1.0-ONNX';
    localStorage.setItem('labcharts-voice-output-provider', 'browser-local');
    localStorage.setItem('labcharts-voice-local-tts-backend', 'wasm');
    localStorage.setItem(
      `labcharts-voice-model-installed-tts-${encodeURIComponent(model)}`,
      JSON.stringify({
        version: '2',
        model,
        backend: 'wasm',
        availableBackends: ['wasm'],
      }),
    );
    state.currentThreadId = 'kokoro-loading-state-test';
    state.chatHistory = [{ role: 'assistant', content: 'Read this sentence.' }];
    document.body.innerHTML = buildActionBar(0);
    ensureChatMessageActions();
    const audioContext = new ManualAudioContext();
    const previousAudioContext = voicePlayer.audioContext;
    (voicePlayer as unknown as {audioContext: FakeAudioContext | null}).audioContext = audioContext;
    let controller;

    try {
      controller = await import('../js/voice-controller.js');
      const reading = controller.readAssistantMessage(0);
      let button = document.getElementById('chat-listen-btn-0') as HTMLButtonElement | null;
      expect(button!.getAttribute('data-chat-speech-owned')).toBe('');
      await vi.waitFor(() => expect(worker.request?.type).toBe('synthesize'));
      expect(document.getElementById('chat-listen-btn-0')).toBe(button);
      expect(button!.classList.contains('busy')).toBe(true);
      expect(button!.textContent).toContain('Preparing…');
      expect(button!.disabled).toBe(false);
      expect(button!.getAttribute('aria-label')).toBe('Cancel speech preparation');

      const samples = new Float32Array(8_000).fill(0.1);
      worker.respond({
        type: 'audio-chunk',
        id: worker.request!.id,
        sampleRate: 8_000,
        samples: samples.buffer,
      });
      await vi.waitFor(() => expect(button!.classList.contains('speaking')).toBe(true));
      expect(button!.textContent).toContain('Stop');

      audioContext.sources[0]!.finish!();
      await vi.waitFor(() => expect(button!.textContent).toContain('Still generating…'));
      expect(button!.classList.contains('busy')).toBe(true);
      expect(button!.getAttribute('aria-label')).toBe('Cancel speech generation');

      expect(controller.stopVoiceActivity({ preservePlayback: true })).toBe(true);
      expect(button!.textContent).toContain('Still generating…');

      document.body.innerHTML = buildActionBar(0);
      ensureChatMessageActions();
      button = document.getElementById('chat-listen-btn-0') as HTMLButtonElement | null;
      expect(button!.getAttribute('data-chat-speech-owned')).toBe('');
      expect(button!.textContent).toContain('Listen');
      expect(controller.isVoicePlaybackActive()).toBe(true);
      expect(controller.restoreVoicePlaybackUi()).toBe(true);
      expect(document.getElementById('chat-listen-btn-0')).toBe(button);
      expect(button!.textContent).toContain('Still generating…');
      expect(button!.getAttribute('aria-label')).toBe('Cancel speech generation');

      const nextSamples = new Float32Array(8_000).fill(0.1);
      worker.respond({
        type: 'audio-chunk',
        id: worker.request!.id,
        sampleRate: 8_000,
        samples: nextSamples.buffer,
      });
      await vi.waitFor(() => expect(button!.classList.contains('speaking')).toBe(true));
      worker.respond({
        type: 'audio-done',
        id: worker.request!.id,
        model,
        backend: 'wasm',
        sampleRate: 8_000,
        inferenceMs: 100,
        audioSeconds: 1,
      });
      await vi.waitFor(() => expect(audioContext.sources).toHaveLength(2));
      audioContext.sources[1]!.finish!();

      await expect(reading).resolves.toBe(true);
      expect(button!.textContent).toContain('Listen');
    } finally {
      controller?.stopVoiceActivity();
      terminateLocalVoiceWorker('tts');
      configureVoiceLocalEngine(previousEngine);
      voicePlayer.audioContext = previousAudioContext;
      state.chatHistory = originalHistory;
      state.currentThreadId = originalThreadId;
    }
  });

  it('keeps the heavy controller behind the first-use loader boundary', () => {
    const loader = fs.readFileSync(path.join(root, 'js/voice-loader.js'), 'utf8');
    const chatLoader = fs.readFileSync(path.join(root, 'js/chat-loader.js'), 'utf8');
    const shell = fs.readFileSync(path.join(root, 'js/app-shell-hooks.js'), 'utf8');
    expect(loader).toContain("import('./voice-controller.js')");
    expect(chatLoader).not.toContain("from './voice-controller.js'");
    expect(shell).not.toContain("from './voice-controller.js'");
  });

  it('refreshes local storage totals on install/remove and guards remove-unused against concurrent downloads', async () => {
    const worker = new ControlledVoiceWorker();
    const previous = configureVoiceLocalEngine({ workerFactory: () => worker });
    const moonshine = 'onnx-community/moonshine-base-ONNX';
    const small = 'onnx-community/whisper-small';
    localStorage.setItem('labcharts-voice-local-stt-model', small);
    localStorage.setItem(`labcharts-voice-model-installed-stt-${encodeURIComponent(moonshine)}`, JSON.stringify({
      version: '2', model: moonshine, backend: 'wasm', availableBackends: ['wasm'],
    }));
    const originalCaches = globalThis.caches;
    let releaseCleanup!: () => void;
    const cleanupGate = new Promise<void>(resolve => { releaseCleanup = resolve; });
    vi.stubGlobal('caches', {
      keys: vi.fn(async () => {
        await cleanupGate;
        return [];
      }),
    });
    document.body.innerHTML = `<main>${renderVoiceSettingsPanel(true)}</main>`;
    installVoiceSettingsPanel(document);
    try {
      const storageEl = () => document.querySelector<HTMLElement>('[data-voice-local-storage]');
      expect(storageEl()?.textContent).toContain('1 local model stored (~65 MB) · 1 unused (~65 MB)');

      const removeUnusedBtn = document.querySelector<HTMLButtonElement>('[data-voice-action="remove-unused-models"]')!;
      const installBtn = document.querySelector<HTMLButtonElement>('[data-voice-action="install-model"][data-kind="stt"]')!;
      removeUnusedBtn.click();
      await vi.waitFor(() => expect(installBtn.disabled).toBe(true));
      installBtn.click();
      expect(worker.request).toBeNull();

      releaseCleanup();
      await vi.waitFor(() => expect(storageEl()).toBeNull());
      expect(installBtn.disabled).toBe(false);

      installBtn.click();
      await vi.waitFor(() => expect(worker.request?.type).toBe('init'));
      worker.respond({ type: 'ready', id: worker.request!.id, backend: 'wasm' });
      await vi.waitFor(() => expect(storageEl()?.textContent).toContain('1 local model stored (~260 MB)'));

      const removeBtn = document.querySelector<HTMLButtonElement>('[data-voice-action="remove-model"][data-kind="stt"]')!;
      removeBtn.click();
      await vi.waitFor(() => expect(storageEl()).toBeNull());
    } finally {
      releaseCleanup();
      terminateLocalVoiceWorker('stt');
      configureVoiceLocalEngine(previous);
      if (originalCaches === undefined) {
        delete (globalThis as { caches?: CacheStorage }).caches;
      } else {
        vi.stubGlobal('caches', originalCaches);
      }
    }
  });

  it('aborts active voice previews and detaches devicechange listeners when Voice settings disposes', async () => {
    const deviceTarget = new EventTarget();
    let devices: Array<{ kind: string; deviceId: string; label: string }> = [
      { kind: 'audioinput', deviceId: 'mic-1', label: 'Built-in Mic' },
    ];
    const enumerateDevices = vi.fn(async () => devices);
    const originalMediaDevices = navigator.mediaDevices;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        enumerateDevices,
        addEventListener: deviceTarget.addEventListener.bind(deviceTarget),
        removeEventListener: deviceTarget.removeEventListener.bind(deviceTarget),
      },
    });
    const fetchSignals: AbortSignal[] = [];
    const originalFetch = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => {
      if (init?.signal) fetchSignals.push(init.signal);
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      });
    }));
    const stopSpy = vi.spyOn(voicePlayer, 'stop').mockImplementation(() => {});
    setVoiceSetting('providersLinked', false);
    setVoiceSetting('outputProvider', 'elevenlabs');
    setVoiceSetting('elevenlabsVoice', 'v-preview');
    localStorage.setItem('labcharts-voice-catalog-elevenlabs', JSON.stringify([
      { id: 'v-preview', name: 'Preview Voice', language: 'en', descriptor: 'female', previewUrl: 'https://cdn.example.test/preview.mp3' },
    ]));
    document.body.innerHTML = `<main>${renderVoiceSettingsPanel(true)}</main>`;
    installVoiceSettingsPanel(document);
    try {
      const micSelect = () => document.querySelector<HTMLSelectElement>('select[data-voice-setting="inputDeviceId"]')!;
      await vi.waitFor(() => expect(Array.from(micSelect().options).map(o => o.textContent)).toContain('Built-in Mic'));

      devices = [
        { kind: 'audioinput', deviceId: 'mic-1', label: 'Built-in Mic' },
        { kind: 'audioinput', deviceId: 'mic-2', label: 'USB Studio Mic' },
      ];
      deviceTarget.dispatchEvent(new Event('devicechange'));
      await vi.waitFor(() => expect(Array.from(micSelect().options).map(o => o.textContent)).toContain('USB Studio Mic'));

      const previewBtn = document.querySelector<HTMLButtonElement>('[data-voice-action="preview-voice"][data-provider="elevenlabs"]')!;
      previewBtn.click();
      await vi.waitFor(() => expect(fetchSignals).toHaveLength(1));
      expect(fetchSignals[0]!.aborted).toBe(false);

      disposeVoiceSettingsPanel();
      expect(fetchSignals[0]!.aborted).toBe(true);
      expect(stopSpy).toHaveBeenCalled();

      const countBefore = enumerateDevices.mock.calls.length;
      deviceTarget.dispatchEvent(new Event('devicechange'));
      await new Promise(resolve => setTimeout(resolve, 10));
      expect(enumerateDevices.mock.calls.length).toBe(countBefore);
    } finally {
      disposeVoiceSettingsPanel();
      stopSpy.mockRestore();
      vi.stubGlobal('fetch', originalFetch);
      Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: originalMediaDevices });
    }
  });
});
