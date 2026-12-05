// @vitest-environment jsdom
import type { Mock } from 'vitest';
import type { VoiceKind, VoiceReply, VoiceRequest } from '../types/voice-local.js';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AI_TRANSPARENCY_KEY,
  AI_TRANSPARENCY_VERSION,
  CLOUD_AI_CONSENT_KEY,
  CLOUD_AI_CONSENT_VERSION,
} from '../js/cloud-ai-consent.js';
import { configureApiProviderStorageRuntimeDeps } from '../js/api-provider-storage-runtime.js';
import { clearKeyCache, updateKeyCache } from '../js/crypto-key-cache.js';
import { disposeVoiceSettingsPanel } from '../js/settings-voice-component.js';
import { installVoiceSettingsPanel, renderVoiceSettingsPanel } from '../js/settings-voice-panel.js';
import { state } from '../js/state.js';
import { VoiceCaptureSession } from '../js/voice-capture.js';
import {
  configureVoiceLocalEngine,
  streamLocalSpeech,
  synthesizeLocalSpeech,
  terminateLocalVoiceWorkers,
  transcribeLocalAudio,
} from '../js/voice-local-engine.js';
import { fetchOpenRouterVoiceModels } from '../js/voice-openrouter-catalog.js';
import { MAX_AUDIO_STREAM_BYTES, VoicePlayer, voicePlayer } from '../js/voice-player.js';
import { fetchVeniceKokoroVoices, xaiVoiceProvider } from '../js/voice-provider-ai-cloud.js';
import {
  directSynthesis,
  directTranscription,
  directVoices,
  testDirectProvider,
} from '../js/voice-provider-cloud-shared.js';
import { elevenLabsVoiceProvider } from '../js/voice-provider-elevenlabs.js';
import { localServerVoiceProvider } from '../js/voice-provider-local-server.js';
import {
  expectVoiceAudioResponse,
  expectVoiceResponseOk,
  redactVoiceErrorText,
  voiceResponseError,
} from '../js/voice-response-utils.js';
import {
  VOICE_STORAGE_KEYS,
  getVoiceSettings,
  normalizeLocalVoiceServerUrl,
  setVoiceSetting,
} from '../js/voice-settings-storage.js';
import { normalizeSpeechText } from '../js/voice-text.js';

const realFetch = globalThis.fetch;

function approveProviders(providers: string[]) {
  localStorage.setItem(AI_TRANSPARENCY_KEY, JSON.stringify({
    version: AI_TRANSPARENCY_VERSION,
    acknowledged: true,
  }));
  localStorage.setItem(CLOUD_AI_CONSENT_KEY, JSON.stringify({
    version: CLOUD_AI_CONSENT_VERSION,
    approvals: Object.fromEntries(providers.map(provider => [provider, { accepted: true, provider }])),
  }));
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

class FakeWorker extends EventTarget {
  kind: VoiceKind;
  requests: VoiceRequest[] = [];
  terminated = false;
  postMessageError: Error | null = null;
  onPost: ((worker: FakeWorker, request: VoiceRequest) => void) | undefined;

  constructor(kind: VoiceKind, onPost?: (worker: FakeWorker, request: VoiceRequest) => void) {
    super();
    this.kind = kind;
    this.onPost = onPost;
  }

  postMessage(message: VoiceRequest) {
    if (this.postMessageError) throw this.postMessageError;
    this.requests.push(message);
    this.onPost?.(this, message);
  }

  emitMessage(data: VoiceReply) {
    const event = new Event('message');
    Object.defineProperty(event, 'data', { value: data });
    this.dispatchEvent(event);
  }

  emitError(message = 'worker crashed', type: 'error' | 'messageerror' = 'error') {
    const event = new Event(type);
    Object.defineProperty(event, 'message', { value: message });
    this.dispatchEvent(event);
  }

  terminate() {
    this.terminated = true;
  }
}

beforeEach(() => {
  approveProviders(['openrouter', 'ppq', 'venice', 'xai', 'elevenlabs', 'local-server']);
});

afterEach(() => {
  disposeVoiceSettingsPanel();
  terminateLocalVoiceWorkers();
  voicePlayer.stop();
  globalThis.fetch = realFetch;
  document.body.innerHTML = '';
  localStorage.clear();
  clearKeyCache();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('P1 #1: speech text normalization preserves lab inequalities and polishes punctuation', () => {
  it('preserves < and > clinical lab inequalities while stripping real HTML tags and comments', () => {
    expect(normalizeSpeechText('Aim for LDL <100 mg/dL and HDL >60 mg/dL.'))
      .toBe('Aim for LDL <100 mg/dL and HDL >60 mg/dL.');
    expect(normalizeSpeechText('TSH <0.5 mIU/L<br><span>Ferritin >300 ng/mL</span><!-- hidden note --></p>'))
      .toBe('TSH <0.5 mIU/L Ferritin >300 ng/mL');
  });

  it('avoids double colons on headings ending in : or ; and preserves punctuation after bare URLs', () => {
    expect(normalizeSpeechText('Summary:\n\nYour ferritin is 42 ng/mL.'))
      .toBe('Summary: Your ferritin is 42 ng/mL.');
    expect(normalizeSpeechText('Note;\n\nRetest in 8 weeks.'))
      .toBe('Note; Retest in 8 weeks.');
    expect(normalizeSpeechText('See https://example.test/report. Next sentence.'))
      .toBe('See link. Next sentence.');
    expect(normalizeSpeechText('Check https://example.test/lab?id=42?'))
      .toBe('Check link?');
  });

  it('handles adversarial unclosed HTML tags and URL punctuation in linear time without ReDoS', () => {
    const start = performance.now();
    const unclosed = `<a${' '.repeat(50_000)}tail`;
    const urlNoise = `https://example.test/${'.'.repeat(50_000)}x`;
    expect(normalizeSpeechText(unclosed)).toBe('<a tail');
    expect(normalizeSpeechText(urlNoise)).toBe('link');
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe('P1 #2: API secret redaction and bounded error extraction', () => {
  it('redacts explicit secrets and common token patterns and caps JSON and plain-text errors to 300 chars', async () => {
    expect(redactVoiceErrorText('Rejected Bearer tok_123456 sk-abcdef123456 xi-987654321 custom-secret-key', ['custom-secret-key']))
      .toBe('Rejected Bearer [redacted] [redacted] [redacted] [redacted]');

    const longMessage = `${'A'.repeat(280)} custom-secret-key ${'B'.repeat(200)}`;
    const jsonRes = new Response(JSON.stringify({ error: { message: longMessage } }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
    const extracted = await voiceResponseError(jsonRes, 'Fallback', ['custom-secret-key']);
    expect(extracted.length).toBeLessThanOrEqual(300);
    expect(extracted).not.toContain('custom-secret-key');
    expect(extracted).toContain('[redacted]');

    // Secret straddling the 300-char boundary is redacted BEFORE slicing so no prefix leaks.
    const boundaryRes = new Response(JSON.stringify({ error: { message: `${'A'.repeat(295)} custom-secret-key` } }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
    const boundaryExtracted = await voiceResponseError(boundaryRes, 'Fallback', ['custom-secret-key']);
    expect(boundaryExtracted.length).toBeLessThanOrEqual(300);
    expect(boundaryExtracted).not.toContain('custom');

    const plainRes = new Response(`Invalid xi-secret999999 ${'Z'.repeat(500)}`, { status: 403 });
    await expect(expectVoiceResponseOk(plainRes, 'Failed', ['xi-secret999999'])).rejects.toThrow(/\[redacted\]/);
    try {
      await expectVoiceResponseOk(new Response(`Failed sk-abc123456 ${'X'.repeat(500)}`, { status: 500 }), 'Fallback');
    } catch (error) {
      const msg = (error as Error).message;
      expect(msg.length).toBeLessThanOrEqual(300);
      expect(msg).not.toContain('sk-abc123456');
    }

    // Oversized non-audio 200 body must stop reading and cancel the stream at <= 16 KB.
    let pulledChunks = 0;
    let cancelled = false;
    const hugeStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulledChunks++;
        controller.enqueue(new Uint8Array(8192).fill(65));
      },
      cancel() {
        cancelled = true;
      },
    });
    const hugeRes = new Response(hugeStream, {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
    await expect(expectVoiceAudioResponse(hugeRes, 'Bad audio')).rejects.toThrow(/^A+$/);
    expect(cancelled).toBe(true);
    expect(pulledChunks).toBeLessThanOrEqual(3);
  });

  it('passes provider apiKey into expectVoiceResponseOk for cloud and local-server providers', async () => {
    const secret = 'custom-provider-token-9876';
    const echoFailure = () => Promise.resolve(new Response(
      JSON.stringify({ error: { message: `Unauthorized token ${secret}` } }),
      { status: 401, headers: { 'Content-Type': 'application/json' } },
    ));
    globalThis.fetch = vi.fn().mockImplementation(echoFailure);

    await expect(directTranscription('xai', { audio: new Blob(['a']), apiKey: secret }))
      .rejects.toThrow('Unauthorized token [redacted]');
    await expect(directSynthesis('xai', { text: 'Hello', apiKey: secret }))
      .rejects.toThrow('Unauthorized token [redacted]');
    await expect(directVoices('xai', { apiKey: secret }))
      .rejects.toThrow('Unauthorized token [redacted]');
    await expect(localServerVoiceProvider.transcribe({
      audio: new Blob(['a']),
      baseUrl: 'http://127.0.0.1:8000',
      apiKey: secret,
    })).rejects.toThrow('Unauthorized token [redacted]');
    await expect(localServerVoiceProvider.synthesize({
      text: 'Hello',
      baseUrl: 'http://127.0.0.1:8000',
      apiKey: secret,
    })).rejects.toThrow('Unauthorized token [redacted]');
    await expect(localServerVoiceProvider.listModels('stt', {
      baseUrl: 'http://127.0.0.1:8000',
      apiKey: secret,
    })).rejects.toThrow('Unauthorized token [redacted]');
  });
});

describe('P1 #3: local-server URL validation, credential rejection, and credentials: omit', () => {
  it('rejects URLs containing embedded username or password and validates inside localServerVoiceProvider', async () => {
    expect(normalizeLocalVoiceServerUrl('http://user:pass@127.0.0.1:8000')).toBe('');
    expect(normalizeLocalVoiceServerUrl('http://user@127.0.0.1:8000')).toBe('');
    expect(normalizeLocalVoiceServerUrl('http://:pass@127.0.0.1:8000')).toBe('');
    expect(normalizeLocalVoiceServerUrl('http://127.0.0.1:8000/v1/')).toBe('http://127.0.0.1:8000');

    globalThis.fetch = vi.fn();
    for (const badUrl of ['javascript:alert(1)', 'file:///etc/passwd', 'http://user:pass@127.0.0.1:8000', '']) {
      await expect(localServerVoiceProvider.listModels('stt', { baseUrl: badUrl })).rejects.toThrow(/valid http\(s\)/i);
      await expect(localServerVoiceProvider.transcribe({ audio: new Blob(['a']), baseUrl: badUrl })).rejects.toThrow(/valid http\(s\)/i);
      await expect(localServerVoiceProvider.synthesize({ text: 'Hi', baseUrl: badUrl })).rejects.toThrow(/valid http\(s\)/i);
    }
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('sends credentials: omit on local-server, Venice catalogue, and OpenRouter catalogue fetch calls', async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ text: 'ok' }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2]), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

    await localServerVoiceProvider.transcribe({ audio: new Blob(['a']), baseUrl: 'http://127.0.0.1:8000' });
    await localServerVoiceProvider.synthesize({ text: 'Hi', baseUrl: 'http://127.0.0.1:8000' });
    await localServerVoiceProvider.listModels('stt', { baseUrl: 'http://127.0.0.1:8000' });
    await fetchVeniceKokoroVoices({ apiKey: 'venice-key' });
    await fetchOpenRouterVoiceModels('tts', { apiKey: 'or-key' });

    const calls = (globalThis.fetch as Mock<typeof fetch>).mock.calls;
    expect(calls).toHaveLength(5);
    for (const [, init] of calls) {
      expect(init?.credentials).toBe('omit');
    }
  });
});

describe('P1 #4: unconfigured direct providers fail testConnection before consent', () => {
  it('rejects testDirectProvider / xAI / ElevenLabs without an API key and never opens consent in Settings', async () => {
    globalThis.fetch = vi.fn();
    await expect(testDirectProvider('xai', {})).rejects.toThrow('Connect xAI in Settings → Voice.');
    await expect(xaiVoiceProvider.testConnection({ apiKey: '' })).rejects.toThrow('Connect xAI in Settings → Voice.');
    await expect(elevenLabsVoiceProvider.testConnection({})).rejects.toThrow('Connect ElevenLabs in Settings → Voice.');
    expect(globalThis.fetch).not.toHaveBeenCalled();

    // Clear consent approvals so any accidental consent prompt would open a modal.
    localStorage.clear();
    document.body.innerHTML = `<main>${renderVoiceSettingsPanel(true)}</main>`;
    installVoiceSettingsPanel(document);
    const btn = document.querySelector<HTMLButtonElement>('[data-voice-action="test-provider"][data-provider="elevenlabs"]')!;
    btn.click();
    const status = document.querySelector<HTMLElement>('[data-voice-test-status="elevenlabs"]')!;
    await vi.waitFor(() => expect(status.textContent).toContain('Connect ElevenLabs in Settings → Voice.'));
    expect(status.classList.contains('error')).toBe(true);
    expect(document.querySelector('.legal-consent-overlay')).toBeNull();
  });
});

describe('P1 #5 & P2 #7: VoicePlayer stream cancellation, 50MB limit, closed AudioContext, and controller prefetch cleanup', () => {
  it('cancels PCM streams when playPcmStream throws before getReader()', async () => {
    const cancelAborted = vi.fn();
    const abortedStream = new ReadableStream({ cancel: cancelAborted });
    const controller = new AbortController();
    controller.abort();
    const player = new VoicePlayer({ audioContextFactory: () => null });
    await expect(player.playPcmStream(abortedStream, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(cancelAborted).toHaveBeenCalledOnce();

    const cancelNoCtx = vi.fn();
    await expect(player.playPcmStream(new ReadableStream({ cancel: cancelNoCtx }))).rejects.toThrow('Web Audio is unavailable');
    expect(cancelNoCtx).toHaveBeenCalledOnce();

    const blockedCtx = { state: 'suspended', resume: vi.fn(async () => {}) };
    const blockedPlayer = new VoicePlayer({ audioContextFactory: () => blockedCtx as unknown as AudioContext });
    const cancelBlocked = vi.fn();
    await expect(blockedPlayer.playPcmStream(new ReadableStream({ cancel: cancelBlocked }))).rejects.toThrow('Audio playback could not be enabled');
    expect(cancelBlocked).toHaveBeenCalledOnce();
  });

  it('cancels MediaSource streams when aborted before entry or failing before getReader()', async () => {
    const cancelEntry = vi.fn();
    const aborted = new AbortController();
    aborted.abort();
    const player = new VoicePlayer();
    await expect(player.playStream(new ReadableStream({ cancel: cancelEntry }), { signal: aborted.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(cancelEntry).toHaveBeenCalledOnce();

    const media = Object.assign(new EventTarget(), {
      readyState: 'closed',
      addSourceBuffer: vi.fn(),
      endOfStream: vi.fn(),
    });
    const audio = Object.assign(new EventTarget(), {
      paused: true,
      play: vi.fn(() => Promise.resolve()),
      pause: vi.fn(),
      removeAttribute: vi.fn(),
      load: vi.fn(),
    });
    const msePlayer = new VoicePlayer({
      audioFactory: () => audio as unknown as HTMLAudioElement,
      mediaSourceFactory: () => media as unknown as MediaSource,
      isMediaSourceTypeSupported: () => true,
      createObjectURL: () => 'blob:mse',
      revokeObjectURL: vi.fn(),
    });
    const cancelPreReader = vi.fn();
    const stream = new ReadableStream({ cancel: cancelPreReader });
    const pending = msePlayer.playStream(stream).catch(err => err);
    media.dispatchEvent(new Event('sourceclose'));
    expect((await pending).message).toContain('could not be opened');
    expect(cancelPreReader).toHaveBeenCalledOnce();
    expect(stream.locked).toBe(false);
  });

  it('enforces the 50 MB stream cap in both bufferStream and progressive playStream', async () => {
    const bigChunk = () => new Uint8Array(MAX_AUDIO_STREAM_BYTES / 2 + 1024);

    // Buffered mode (bufferStream)
    const cancelBuf = vi.fn();
    let bufCount = 0;
    const bufStream = new ReadableStream<Uint8Array>({
      pull(ctrl) {
        bufCount += 1;
        ctrl.enqueue(bigChunk());
        if (bufCount >= 3) ctrl.close();
      },
      cancel: cancelBuf,
    });
    const bufPlayer = new VoicePlayer({ isMediaSourceTypeSupported: () => false });
    await expect(bufPlayer.playStream(bufStream, { progressive: false })).rejects.toThrow('50 MB size limit');
    expect(cancelBuf).toHaveBeenCalledOnce();

    // Progressive MediaSource mode (playStream)
    const sourceBuffer = Object.assign(new EventTarget(), {
      updating: false,
      abort: vi.fn(),
      appendBuffer: vi.fn(function (this: EventTarget & { updating: boolean }) {
        this.updating = true;
        queueMicrotask(() => { this.updating = false; this.dispatchEvent(new Event('updateend')); });
      }),
    });
    const media = Object.assign(new EventTarget(), {
      readyState: 'open',
      addSourceBuffer: vi.fn(() => sourceBuffer),
      endOfStream: vi.fn(),
    });
    const audio = Object.assign(new EventTarget(), {
      paused: true,
      play: vi.fn(() => Promise.resolve()),
      pause: vi.fn(),
      removeAttribute: vi.fn(),
      load: vi.fn(),
    });
    const msePlayer = new VoicePlayer({
      audioFactory: () => audio as unknown as HTMLAudioElement,
      mediaSourceFactory: () => media as unknown as MediaSource,
      isMediaSourceTypeSupported: () => true,
      createObjectURL: () => 'blob:oversize',
      revokeObjectURL: vi.fn(),
    });
    const cancelMse = vi.fn();
    let mseCount = 0;
    const mseStream = new ReadableStream<Uint8Array>({
      pull(ctrl) {
        mseCount += 1;
        ctrl.enqueue(bigChunk());
        if (mseCount >= 3) ctrl.close();
      },
      cancel: cancelMse,
    });
    await expect(msePlayer.playStream(mseStream, { progressive: true })).rejects.toThrow('50 MB size limit');
    expect(cancelMse).toHaveBeenCalledOnce();
    expect(sourceBuffer.appendBuffer).toHaveBeenCalledOnce();
  });

  it('recreates a closed AudioContext in unlock() and playPcmStream()', async () => {
    const created: Array<{ state: string; resume: Mock; currentTime: number; destination: object; createBuffer: Mock; createBufferSource: Mock }> = [];
    const makeCtx = (initialState: string) => {
      const ctx = {
        state: initialState,
        currentTime: 0,
        destination: {},
        resume: vi.fn(async () => { ctx.state = 'running'; }),
        createBuffer: vi.fn((_ch: number, len: number, sr: number) => ({
          duration: len / sr,
          getChannelData: () => new Float32Array(len),
        })),
        createBufferSource: vi.fn(() => {
          const src = {
            buffer: null,
            playbackRate: { value: 1 },
            connect: vi.fn(),
            disconnect: vi.fn(),
            onended: null as (() => void) | null,
            start: vi.fn(() => { queueMicrotask(() => src.onended?.()); }),
            stop: vi.fn(),
          };
          return src;
        }),
      };
      created.push(ctx);
      return ctx as unknown as AudioContext;
    };

    const player = new VoicePlayer({ audioContextFactory: () => makeCtx('suspended') });
    expect(player.unlock()).toBe(true);
    await player.audioUnlockPromise;
    expect(created).toHaveLength(1);
    created[0]!.state = 'closed';

    // unlock() recreates closed context
    expect(player.unlock()).toBe(true);
    await player.audioUnlockPromise;
    expect(created).toHaveLength(2);
    expect(created[1]!.resume).toHaveBeenCalledOnce();

    // playPcmStream() recreates closed context and clears stale unlock promise
    created[1]!.state = 'closed';
    const pcm = new ReadableStream({
      start(ctrl) {
        ctrl.enqueue({ samples: new Float32Array([0.2, -0.2]), sampleRate: 24_000 });
        ctrl.close();
      },
    });
    await expect(player.playPcmStream(pcm)).resolves.toBe(true);
    expect(created).toHaveLength(3);
    expect(created[2]!.resume).toHaveBeenCalledOnce();
  });

  it('rejects non-audio HTTP 200 TTS responses in cloud and local-server providers', async () => {
    const jsonError200 = () => Promise.resolve(new Response(
      JSON.stringify({ error: { message: 'Quota exceeded for key sk-secret123456' } }),
      { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' } },
    ));
    globalThis.fetch = vi.fn().mockImplementation(jsonError200);

    await expect(directSynthesis('xai', { text: 'Hello', apiKey: 'sk-secret123456' }))
      .rejects.toThrow('Quota exceeded for key [redacted]');
    await expect(localServerVoiceProvider.synthesize({ text: 'Hello', baseUrl: 'http://127.0.0.1:8000', apiKey: 'sk-secret123456' }))
      .rejects.toThrow('Quota exceeded for key [redacted]');

    for (const mime of ['text/html', 'text/plain', 'application/xml', 'application/xhtml+xml']) {
      await expect(expectVoiceAudioResponse(new Response('<html>oops</html>', {
        status: 200,
        headers: { 'Content-Type': mime },
      }), 'Non-audio fallback')).rejects.toThrow('<html>oops</html>');
    }
    const okAudio = new Response(new Uint8Array([1, 2]), { status: 200, headers: { 'Content-Type': 'application/octet-stream' } });
    await expect(expectVoiceAudioResponse(okAudio, 'Fallback')).resolves.toBe(okAudio);
  });

  it('cancels prefetched chunk streams on playback failure and still shows an error notification', async () => {
    const originalHistory = state.chatHistory;
    const originalThreadId = state.currentThreadId;
    document.body.innerHTML = '<div id="notification-container"></div>';
    localStorage.setItem('labcharts-ai-provider', 'openrouter');
    updateKeyCache('labcharts-openrouter-key', 'or-prefetch-test-key');
    state.currentThreadId = 'prefetch-cancel-test';
    state.chatHistory = [{ role: 'assistant', content: `${'First chunk sentence. '.repeat(220)}${'Second chunk sentence. '.repeat(50)}` }];

    const cancelChunk1 = vi.fn();
    let callCount = 0;
    globalThis.fetch = vi.fn().mockImplementation(() => {
      callCount += 1;
      const stream = new ReadableStream<Uint8Array>({
        start(ctrl) {
          if (callCount === 1) ctrl.enqueue(new Uint8Array([1, 2, 3]));
        },
        ...(callCount === 2 ? { cancel: cancelChunk1 } : {}),
      });
      return Promise.resolve(new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg' },
      }));
    });
    vi.spyOn(VoicePlayer.prototype, 'unlock').mockReturnValue(true);
    vi.spyOn(VoicePlayer.prototype, 'primeStreamPlayback').mockReturnValue(true);
    vi.spyOn(VoicePlayer.prototype, 'playStream').mockRejectedValueOnce(new Error('Playback hardware failed'));

    try {
      const { readAssistantMessage } = await import('../js/voice-controller.js');
      await expect(readAssistantMessage(0)).resolves.toBe(false);
      await vi.waitFor(() => expect(cancelChunk1).toHaveBeenCalledOnce());
      expect(document.getElementById('notification-container')!.textContent).toContain('Playback hardware failed');
    } finally {
      state.chatHistory = originalHistory;
      state.currentThreadId = originalThreadId;
    }
  });

  it('cancels a resolved stream when aborted before playback starts and suppresses error toast on user abort', async () => {
    const originalHistory = state.chatHistory;
    const originalThreadId = state.currentThreadId;
    document.body.innerHTML = '<div id="notification-container"></div>';
    localStorage.setItem('labcharts-ai-provider', 'openrouter');
    updateKeyCache('labcharts-openrouter-key', 'or-abort-resolve-key');
    state.currentThreadId = 'abort-resolve-test';
    state.chatHistory = [{ role: 'assistant', content: 'Short spoken reply.' }];

    const fetchGate = deferred<Response>();
    const cancelStream = vi.fn();
    globalThis.fetch = vi.fn().mockImplementation(() => fetchGate.promise);
    vi.spyOn(VoicePlayer.prototype, 'unlock').mockReturnValue(true);
    vi.spyOn(VoicePlayer.prototype, 'primeStreamPlayback').mockReturnValue(true);

    try {
      const { readAssistantMessage, stopVoiceActivity } = await import('../js/voice-controller.js');
      const pending = readAssistantMessage(0);
      await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalledOnce());
      stopVoiceActivity();
      fetchGate.resolve(new Response(new ReadableStream({ cancel: cancelStream }), {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg' },
      }));
      await expect(pending).resolves.toBe(false);
      await vi.waitFor(() => expect(cancelStream).toHaveBeenCalledOnce());
      expect(document.getElementById('notification-container')!.textContent).toBe('');
    } finally {
      state.chatHistory = originalHistory;
      state.currentThreadId = originalThreadId;
    }
  });
});

describe('P2 #6: browser-local worker lifecycle, stale-event guards, and per-stream cancellation', () => {
  it('ignores stale worker message/error/messageerror events and recovers on active messageerror', async () => {
    const workers: FakeWorker[] = [];
    const prev = configureVoiceLocalEngine({
      workerFactory: url => {
        const w = new FakeWorker(String(url).includes('tts') ? 'tts' : 'stt');
        workers.push(w);
        return w;
      },
    });
    try {
      const first = synthesizeLocalSpeech('First', { model: 'm1', backend: 'wasm' }).catch(e => e);
      await vi.waitFor(() => expect(workers).toHaveLength(1));
      const staleWorker = workers[0]!;
      const staleId = staleWorker.requests[0]!.id;

      // Active worker messageerror fails inflight and resets worker slot.
      staleWorker.emitError('deserialization failed', 'messageerror');
      expect((await first).message).toBe('deserialization failed');
      expect(staleWorker.terminated).toBe(true);

      // Next request spawns a replacement worker.
      const second = synthesizeLocalSpeech('Second', { model: 'm1', backend: 'wasm' });
      await vi.waitFor(() => expect(workers).toHaveLength(2));
      const activeWorker = workers[1]!;

      // Stale worker emitting late error/messageerror/message must NOT disrupt activeWorker!
      staleWorker.emitError('late stale crash', 'error');
      staleWorker.emitError('late stale messageerror', 'messageerror');
      staleWorker.emitMessage({ type: 'error', id: activeWorker.requests[0]!.id, message: 'spoofed' });
      staleWorker.emitMessage({ type: 'error', id: staleId, message: 'late' });
      expect(activeWorker.terminated).toBe(false);

      activeWorker.emitMessage({
        type: 'audio',
        id: activeWorker.requests[0]!.id,
        model: 'm1',
        backend: 'wasm',
        samples: new Float32Array([0.5]).buffer,
        sampleRate: 24_000,
      });
      const res = await second;
      expect([...res.samples]).toEqual([0.5]);
    } finally {
      terminateLocalVoiceWorkers();
      configureVoiceLocalEngine(prev);
    }
  });

  it('cleans up inflight state when postMessage throws and avoids terminating other worker on aborted queued request', async () => {
    const workers: FakeWorker[] = [];
    const prev = configureVoiceLocalEngine({
      workerFactory: url => {
        const kind: VoiceKind = String(url).includes('tts') ? 'tts' : 'stt';
        const w = new FakeWorker(kind, (inst, req) => {
          if (kind === 'stt') {
            queueMicrotask(() => inst.emitMessage({ type: 'transcript', id: req.id, model: req.model, backend: 'wasm', text: 'ok' }));
          }
        });
        workers.push(w);
        return w;
      },
    });
    try {
      // Establish an active STT worker.
      await expect(transcribeLocalAudio(new Float32Array([0.1]), { model: 'w1', backend: 'wasm' }))
        .resolves.toMatchObject({ text: 'ok' });
      expect(workers[0]!.terminated).toBe(false);

      // Already-aborted TTS request must NOT terminate the resident STT worker.
      const aborted = new AbortController();
      aborted.abort();
      await expect(synthesizeLocalSpeech('Skip', { model: 'k1', backend: 'wasm', signal: aborted.signal }))
        .rejects.toMatchObject({ name: 'AbortError' });
      expect(workers[0]!.terminated).toBe(false);

      // postMessage throw cleans up cleanly and next request still works.
      workers[0]!.postMessageError = new Error('clone failed');
      const sig = new AbortController();
      await expect(transcribeLocalAudio(new Float32Array([0.1]), { model: 'w1', backend: 'wasm', signal: sig.signal }))
        .rejects.toThrow('clone failed');
      workers[0]!.postMessageError = null;
      // Aborting the old signal after postMessage threw must NOT terminate the worker.
      sig.abort();
      expect(workers[0]!.terminated).toBe(false);
    } finally {
      terminateLocalVoiceWorkers();
      configureVoiceLocalEngine(prev);
    }
  });

  it('cancels a queued streamLocalSpeech without killing an active TTS stream', async () => {
    const workers: FakeWorker[] = [];
    const prev = configureVoiceLocalEngine({
      workerFactory: url => {
        const w = new FakeWorker(String(url).includes('tts') ? 'tts' : 'stt');
        workers.push(w);
        return w;
      },
    });
    try {
      const streamA = streamLocalSpeech('First', { model: 'k1', backend: 'wasm' });
      const streamB = streamLocalSpeech('Second', { model: 'k1', backend: 'wasm' });
      await vi.waitFor(() => expect(workers).toHaveLength(1));
      await vi.waitFor(() => expect(workers[0]!.requests).toHaveLength(1));

      // Cancel queued streamB: must NOT terminate workers[0] running streamA!
      await streamB.cancel();
      expect(workers[0]!.terminated).toBe(false);

      // streamA finishes cleanly.
      const readerA = streamA.getReader();
      const idA = workers[0]!.requests[0]!.id;
      workers[0]!.emitMessage({ type: 'audio-chunk', id: idA, samples: new Float32Array([0.25]).buffer, sampleRate: 24_000 });
      workers[0]!.emitMessage({ type: 'audio-done', id: idA, model: 'k1', backend: 'wasm', sampleRate: 24_000 });
      const chunk = await readerA.read();
      expect(chunk.done).toBe(false);
      await expect(readerA.read()).resolves.toEqual({ done: true, value: undefined });
      expect(workers[0]!.requests).toHaveLength(1);
    } finally {
      terminateLocalVoiceWorkers();
      configureVoiceLocalEngine(prev);
    }
  });
});

describe('P2 #8 & P3 #10: multi-chunk progressive mode, PPQ playback rate, and Safari unlock ordering', () => {
  it('uses progressive only for chunk 0 and passes settings.rate only for PPQ', async () => {
    const originalHistory = state.chatHistory;
    const originalThreadId = state.currentThreadId;
    localStorage.setItem('labcharts-ai-provider', 'ppq');
    updateKeyCache('labcharts-ppq-key', 'ppq-rate-key');
    setVoiceSetting('rate', 1.4);
    state.currentThreadId = 'ppq-multi-chunk-test';
    state.chatHistory = [{ role: 'assistant', content: `${'Sentence one here. '.repeat(120)}${'Sentence two here. '.repeat(40)}` }];

    globalThis.fetch = vi.fn().mockImplementation(() => Promise.resolve(new Response(new Uint8Array([1, 2, 3]), {
      status: 200,
      headers: { 'Content-Type': 'audio/mpeg' },
    })));
    vi.spyOn(VoicePlayer.prototype, 'unlock').mockReturnValue(true);
    const prime = vi.spyOn(VoicePlayer.prototype, 'primeStreamPlayback').mockReturnValue(true);
    const playStream = vi.spyOn(VoicePlayer.prototype, 'playStream').mockResolvedValue(true);

    try {
      const { readAssistantMessage } = await import('../js/voice-controller.js');
      await expect(readAssistantMessage(0)).resolves.toBe(true);

      expect(prime).toHaveBeenCalledWith('audio/mpeg', 1.4);
      expect(playStream).toHaveBeenCalledTimes(2);
      expect(playStream.mock.calls[0]![1]).toMatchObject({ progressive: true, rate: 1.4 });
      expect(playStream.mock.calls[1]![1]).toMatchObject({ progressive: false, rate: 1.4 });
    } finally {
      state.chatHistory = originalHistory;
      state.currentThreadId = originalThreadId;
    }
  });

  it('calls voicePlayer.unlock() before awaiting verifyLocalVoiceModelReady() for browser-local TTS', async () => {
    const originalHistory = state.chatHistory;
    const originalThreadId = state.currentThreadId;
    const model = 'onnx-community/Kokoro-82M-v1.0-ONNX';
    localStorage.setItem('labcharts-voice-output-provider', 'browser-local');
    localStorage.setItem('labcharts-voice-local-tts-backend', 'wasm');
    localStorage.setItem(
      `labcharts-voice-model-installed-tts-${encodeURIComponent(model)}`,
      JSON.stringify({ version: '2', model, backend: 'wasm', availableBackends: ['wasm'] }),
    );
    state.currentThreadId = 'safari-unlock-order-test';
    state.chatHistory = [{ role: 'assistant', content: 'Local speech reply.' }];

    const events: string[] = [];
    const cacheGate = deferred<string[]>();
    vi.stubGlobal('caches', {
      keys: vi.fn(() => { events.push('caches.keys'); return cacheGate.promise; }),
      open: vi.fn(async () => ({ keys: async () => [new Request(`https://models.test/${model}/model.onnx`)] })),
    });
    const unlock = vi.spyOn(VoicePlayer.prototype, 'unlock').mockImplementation(() => {
      events.push('unlock');
      return true;
    });
    vi.spyOn(VoicePlayer.prototype, 'playPcmStream').mockResolvedValue(true);
    const worker = new FakeWorker('tts', (inst, req) => {
      queueMicrotask(() => {
        inst.emitMessage({ type: 'audio-chunk', id: req.id, samples: new Float32Array([0.1]).buffer, sampleRate: 24_000 });
        inst.emitMessage({ type: 'audio-done', id: req.id, model, backend: 'wasm', sampleRate: 24_000 });
      });
    });
    const prev = configureVoiceLocalEngine({ workerFactory: () => worker });

    try {
      const { readAssistantMessage } = await import('../js/voice-controller.js');
      const reading = readAssistantMessage(0);
      await vi.waitFor(() => expect(events).toEqual(['unlock', 'caches.keys']));
      cacheGate.resolve(['transformers-cache']);
      await expect(reading).resolves.toBe(true);
      expect(unlock).toHaveBeenCalledOnce();
    } finally {
      terminateLocalVoiceWorkers();
      configureVoiceLocalEngine(prev);
      state.chatHistory = originalHistory;
      state.currentThreadId = originalThreadId;
    }
  });
});

describe('P2 #9: validated voice settings and stale secret sync in VoiceSettings', () => {
  it('validates localTtsModel, localVoice, and outputLanguage in getVoiceSettings and setVoiceSetting', () => {
    localStorage.setItem(VOICE_STORAGE_KEYS.localTtsModel, 'evil/model');
    localStorage.setItem(VOICE_STORAGE_KEYS.localVoice, 'nonexistent_voice');
    localStorage.setItem(VOICE_STORAGE_KEYS.outputLanguage, 'auto');
    expect(getVoiceSettings()).toMatchObject({
      localTtsModel: 'onnx-community/Kokoro-82M-v1.0-ONNX',
      localVoice: 'af_heart',
      outputLanguage: 'en',
    });

    setVoiceSetting('localTtsModel', 'bogus/model');
    setVoiceSetting('localVoice', 'bogus_voice');
    setVoiceSetting('outputLanguage', 'auto');
    expect(localStorage.getItem(VOICE_STORAGE_KEYS.localTtsModel)).toBe('onnx-community/Kokoro-82M-v1.0-ONNX');
    expect(localStorage.getItem(VOICE_STORAGE_KEYS.localVoice)).toBe('af_heart');
    expect(localStorage.getItem(VOICE_STORAGE_KEYS.outputLanguage)).toBe('en');

    setVoiceSetting('localVoice', 'bm_george');
    setVoiceSetting('outputLanguage', 'fr');
    expect(getVoiceSettings()).toMatchObject({ localVoice: 'bm_george', outputLanguage: 'fr' });
  });

  it('syncs externally cleared/updated keys in VoiceSettings.refresh while preserving unsaved drafts', () => {
    updateKeyCache(VOICE_STORAGE_KEYS.xaiKey, 'initial-xai-secret');
    document.body.innerHTML = `<main>${renderVoiceSettingsPanel(true)}</main>`;
    installVoiceSettingsPanel(document);

    const input = document.querySelector<HTMLInputElement>('[data-voice-key-input="xai"]')!;
    const status = document.querySelector<HTMLElement>('[data-voice-key-status="xai"]')!;
    expect(input.value).toBe('initial-xai-secret');
    expect(status.textContent).toContain('Saved encrypted');

    // User edits draft locally; an unrelated setting refresh preserves the draft.
    input.value = 'unsaved-draft-key';
    const rate = document.querySelector<HTMLInputElement>('[data-voice-setting="rate"]')!;
    rate.value = '1.25';
    rate.dispatchEvent(new Event('change', { bubbles: true }));
    expect(input.value).toBe('unsaved-draft-key');

    // External key wipe clears the input and updates status.
    clearKeyCache();
    globalThis.dispatchEvent(new Event('labcharts-ai-settings-local-changed'));
    expect(input.value).toBe('');
    expect(status.textContent).toBe('Not configured');
  });

  it('preserves newer key edits typed during a delayed save while still clearing removed keys', async () => {
    const saveGate = deferred<void>();
    const prevDeps = configureApiProviderStorageRuntimeDeps({
      encryptedSetItem: () => saveGate.promise,
    });
    try {
      updateKeyCache(VOICE_STORAGE_KEYS.xaiKey, 'key-A');
      document.body.innerHTML = `<main>${renderVoiceSettingsPanel(true)}</main>`;
      installVoiceSettingsPanel(document);

      const input = document.querySelector<HTMLInputElement>('[data-voice-key-input="xai"]')!;
      const saveBtn = document.querySelector<HTMLButtonElement>('[data-voice-action="save-key"][data-provider="xai"]')!;
      const status = document.querySelector<HTMLElement>('[data-voice-key-status="xai"]')!;

      // User types key-B and clicks Save, then immediately types key-C before the encrypted write settles.
      input.value = 'key-B';
      saveBtn.click();
      await vi.waitFor(() => expect(saveBtn.disabled).toBe(true));

      input.value = 'key-C';
      saveGate.resolve();
      await vi.waitFor(() => expect(saveBtn.disabled).toBe(false));

      expect(input.value).toBe('key-C');
      expect(status.textContent).toContain('Saved encrypted');

      // Clearing the stored key still clears the password input.
      clearKeyCache();
      globalThis.dispatchEvent(new Event('labcharts-ai-settings-local-changed'));
      expect(input.value).toBe('');
      expect(status.textContent).toBe('Not configured');
    } finally {
      configureApiProviderStorageRuntimeDeps(prevDeps);
    }
  });

  it('clears cached OpenRouter catalogue state when the OpenRouter key is removed', async () => {
    localStorage.setItem('labcharts-ai-provider', 'openrouter');
    updateKeyCache('labcharts-openrouter-key', 'or-cache-secret');
    globalThis.fetch = vi.fn().mockImplementation(url => Promise.resolve(new Response(JSON.stringify({
      data: String(url).includes('transcription')
        ? [{ id: 'openai/whisper-large-v3' }]
        : [{ id: 'hexgrad/kokoro-82m', supported_voices: ['af_heart'] }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })));

    document.body.innerHTML = `<main>${renderVoiceSettingsPanel(true)}</main>`;
    installVoiceSettingsPanel(document);
    await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(2));

    // Wipe OpenRouter key -> cache clears.
    clearKeyCache();
    globalThis.dispatchEvent(new Event('labcharts-ai-settings-local-changed'));

    // Re-add the SAME key -> must fetch again because cache was cleared on wipe.
    updateKeyCache('labcharts-openrouter-key', 'or-cache-secret');
    globalThis.dispatchEvent(new Event('labcharts-ai-settings-local-changed'));
    await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(4));
  });
});

describe('P3 #11: mid-recording MediaRecorder error and MediaStreamTrack ended cleanup', () => {
  function captureFixture() {
    const track = Object.assign(new EventTarget(), { stop: vi.fn() });
    const stream = { getTracks: () => [track] } as unknown as MediaStream;
    let recorderInstance!: EventTarget & { state: string; mimeType: string; start: Mock; stop: Mock };
    class StubRecorder extends EventTarget {
      static isTypeSupported = () => true;
      state = 'inactive';
      mimeType = 'audio/webm';
      start = vi.fn(() => { this.state = 'recording'; });
      stop = vi.fn(() => { this.state = 'inactive'; this.dispatchEvent(new Event('stop')); });
      constructor() {
        super();
        recorderInstance = this as unknown as typeof recorderInstance;
      }
    }
    const mediaDevices = { getUserMedia: vi.fn().mockResolvedValue(stream) } as unknown as MediaDevices;
    return { track, stream, getRecorder: () => recorderInstance, StubRecorder, mediaDevices };
  }

  it('cleans up tracks, timer, and reports error on mid-recording MediaRecorder error', async () => {
    vi.useFakeTimers();
    const { track, getRecorder, StubRecorder, mediaDevices } = captureFixture();
    const onLimit = vi.fn();
    const onError = vi.fn();
    const session = new VoiceCaptureSession({
      mediaDevices,
      MediaRecorderClass: StubRecorder as unknown as typeof MediaRecorder,
      maxDurationMs: 5000,
      onLimit,
      onError,
    });

    await session.start();
    const errEvent = new Event('error');
    Object.defineProperty(errEvent, 'error', { value: new Error('encoder failed') });
    getRecorder().dispatchEvent(errEvent);

    expect(onError).toHaveBeenCalledOnce();
    expect(onError.mock.calls[0]![0].message).toBe('encoder failed');
    expect(track.stop).toHaveBeenCalledOnce();
    expect(session.stream).toBeNull();
    expect(session.recorder).toBeNull();
    await vi.advanceTimersByTimeAsync(6000);
    expect(onLimit).not.toHaveBeenCalled();
  });

  it('cleans up tracks, timer, and reports error when mic MediaStreamTrack ends unexpectedly', async () => {
    vi.useFakeTimers();
    const { track, getRecorder, StubRecorder, mediaDevices } = captureFixture();
    const onLimit = vi.fn();
    const onError = vi.fn();
    const session = new VoiceCaptureSession({
      mediaDevices,
      MediaRecorderClass: StubRecorder as unknown as typeof MediaRecorder,
      maxDurationMs: 5000,
      onLimit,
      onError,
    });

    await session.start();
    track.dispatchEvent(new Event('ended'));

    expect(onError).toHaveBeenCalledOnce();
    expect(onError.mock.calls[0]![0].message).toContain('disconnected');
    expect(getRecorder().stop).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(session.stream).toBeNull();
    await vi.advanceTimersByTimeAsync(6000);
    expect(onLimit).not.toHaveBeenCalled();
  });

  it('detaches error/ended listeners on normal stop() so no spurious onError fires', async () => {
    const { track, StubRecorder, mediaDevices } = captureFixture();
    const onError = vi.fn();
    const session = new VoiceCaptureSession({
      mediaDevices,
      MediaRecorderClass: StubRecorder as unknown as typeof MediaRecorder,
      onError,
    });

    await session.start();
    await session.stop();
    track.dispatchEvent(new Event('ended'));
    expect(onError).not.toHaveBeenCalled();
  });
});

describe('P3 #12: voice-loader preserves in-flight speech when stopVoiceActivity({ preservePlayback: true }) is called', () => {
  it('keeps in-flight lazy speech alive on preservePlayback: true while cancelling capture and full stops', async () => {
    vi.resetModules();

    const toggleMessageSpeechSpy = vi.fn().mockResolvedValue(true);
    const toggleVoiceRecordingSpy = vi.fn().mockResolvedValue(true);
    const stopVoiceActivitySpy = vi.fn().mockReturnValue(false);
    const moduleLoad = deferred<{
      toggleMessageSpeech: typeof toggleMessageSpeechSpy;
      toggleVoiceRecording: typeof toggleVoiceRecordingSpy;
      stopVoiceActivity: typeof stopVoiceActivitySpy;
      readAssistantMessage: ReturnType<typeof vi.fn>;
      isVoicePlaybackActive: ReturnType<typeof vi.fn>;
      restoreVoicePlaybackUi: ReturnType<typeof vi.fn>;
    }>();

    vi.doMock('../js/voice-controller.js', () => moduleLoad.promise);

    try {
      const [{ state: freshState }, loader] = await Promise.all([
        import('../js/state.js'),
        import('../js/voice-loader.js'),
      ]);
      document.body.innerHTML = '<aside id="chat-panel" class="open"><textarea id="chat-input"></textarea></aside>';
      freshState.currentProfile = 'p1';
      freshState.currentThreadId = 't1';
      freshState.chatHistory = [{ role: 'assistant', content: 'Hello' }];

      const pendingSpeech = loader.toggleMessageSpeech(0);
      const pendingCapture = loader.toggleVoiceRecording();

      // preservePlayback: true cancels pending capture but NOT pending speech!
      loader.stopVoiceActivity({ preservePlayback: true });

      moduleLoad.resolve({
        toggleMessageSpeech: toggleMessageSpeechSpy,
        toggleVoiceRecording: toggleVoiceRecordingSpy,
        stopVoiceActivity: stopVoiceActivitySpy,
        readAssistantMessage: vi.fn().mockResolvedValue(true),
        isVoicePlaybackActive: vi.fn().mockReturnValue(false),
        restoreVoicePlaybackUi: vi.fn().mockReturnValue(false),
      });

      await expect(pendingSpeech).resolves.toBe(true);
      await expect(pendingCapture).resolves.toBe(false);
      expect(toggleMessageSpeechSpy).toHaveBeenCalledOnce();
      expect(toggleVoiceRecordingSpy).not.toHaveBeenCalled();
    } finally {
      vi.doUnmock('../js/voice-controller.js');
    }
  });
});
