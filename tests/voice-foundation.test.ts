import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  configureApiProviderStorageRuntimeDeps,
} from '../js/api-provider-storage-runtime.js';
import { clearKeyCache } from '../js/crypto-key-cache.js';
import { updateKeyCache } from '../js/crypto-key-cache.js';
import {
  getAutomaticVoiceStatus,
  resolveVoiceProviderId,
} from '../js/voice-ai-provider.js';
import {
  VOICE_STORAGE_KEYS,
  getVoiceProviderKey,
  getVoiceSettings,
  normalizeLocalVoiceServerUrl,
  saveVoiceProviderKey,
  setVoiceSetting,
} from '../js/voice-settings-storage.js';
import {
  VOICE_BACKUP_KEYS,
  VOICE_ENCRYPTED_SYNC_KEYS,
  VOICE_SYNC_KEYS,
} from '../js/voice-settings-schema.js';
import { audioSamplesToWavBlob, decodeAudioBlob, decodePcmWavBuffer, encodeWav, resampleAudio } from '../js/voice-audio.js';
import {
  LOCAL_STT_MODELS,
  getLocalModel,
  getLocalModelStorageCopy,
  hasSeparateBackendWeights,
  resolveLocalSttLanguage,
} from '../js/voice-model-catalog.js';
import {
  initialLocalVoiceBackend,
  isLocalVoiceModelReady,
  isAndroidDevice,
  isMobileVoiceDevice,
  preferredLocalVoiceBackend,
  removeLocalVoiceModel,
  resolveLocalBackend,
  verifyLocalVoiceModelReady,
} from '../js/voice-local-engine.js';
import {
  localModelStatusText,
  getHardwareOptions,
} from '../js/settings-voice-hardware.js';
import { formatSpeechForTts, normalizeSpeechText, splitSpeechText } from '../js/voice-text.js';
import { readVoiceCatalog, writeVoiceCatalog } from '../js/voice-catalog-storage.js';

afterEach(() => {
  for (const key of (Object.values(VOICE_STORAGE_KEYS) as string[])) localStorage.removeItem(key);
  localStorage.removeItem('labcharts-ai-provider');
  localStorage.removeItem('labcharts-chat-backend');
  clearKeyCache();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('voice settings storage', () => {
  it('defaults to one linked automatic service for input and output', () => {
    expect(getVoiceSettings()).toMatchObject({
      inputProvider: 'auto',
      outputProvider: 'auto',
      providersLinked: true,
      inputLanguage: 'auto',
      outputLanguage: 'en',
      localSttBackend: 'auto',
      localTtsBackend: 'auto',
      localVoice: 'af_heart',
      openRouterSttModel: 'openai/whisper-large-v3',
      openRouterTtsModel: 'hexgrad/kokoro-82m',
      openRouterVoice: 'af_heart',
      veniceVoice: 'af_sky',
      autoRead: false,
      rate: 1,
    });
    expect(getVoiceSettings().localSttModel).toBe('onnx-community/whisper-small');
  });

  it('reuses supported AI keys automatically and falls back locally otherwise', () => {
    localStorage.setItem('labcharts-ai-provider', 'ppq');
    expect(resolveVoiceProviderId('stt', 'auto')).toBe('browser-local');
    expect(getAutomaticVoiceStatus().text).toContain('PPQ is not connected yet');

    updateKeyCache('labcharts-ppq-key', 'ppq-secret');
    expect(resolveVoiceProviderId('stt', 'auto')).toBe('ppq');
    expect(resolveVoiceProviderId('tts', 'auto')).toBe('ppq');
    expect(getAutomaticVoiceStatus()).toMatchObject({
      providerId: 'ppq',
      state: 'connected',
    });

    localStorage.setItem('labcharts-ai-provider', 'routstr');
    expect(resolveVoiceProviderId('tts', 'auto')).toBe('browser-local');
    expect(getAutomaticVoiceStatus().text).toContain('does not offer live voice endpoints');
  });

  it('keeps automatic voice independent from a selected CLI chat agent', () => {
    localStorage.setItem('labcharts-chat-backend', 'codex');
    localStorage.setItem('labcharts-ai-provider', 'ollama');

    expect(resolveVoiceProviderId('stt', 'auto')).toBe('browser-local');
    expect(getAutomaticVoiceStatus()).toMatchObject({
      providerId: 'browser-local',
      state: 'fallback',
    });
    expect(getAutomaticVoiceStatus().text).toContain('CLI agent');

    localStorage.setItem('labcharts-ai-provider', 'ppq');
    updateKeyCache('labcharts-ppq-key', 'ppq-secret');
    expect(resolveVoiceProviderId('stt', 'auto')).toBe('browser-local');
    expect(resolveVoiceProviderId('tts', 'auto')).toBe('browser-local');
    expect(getAutomaticVoiceStatus().text).toContain('stays on this device');

    expect(resolveVoiceProviderId('stt', 'ppq')).toBe('ppq');
    expect(resolveVoiceProviderId('tts', 'venice')).toBe('venice');
  });

  it('migrates removed legacy Whisper selections to Small', () => {
    localStorage.setItem(
      VOICE_STORAGE_KEYS.localSttModel,
      'onnx-community/whisper-tiny',
    );
    expect(getVoiceSettings().localSttModel).toBe('onnx-community/whisper-small');

    setVoiceSetting('localSttModel', 'onnx-community/whisper-tiny');
    expect(getVoiceSettings().localSttModel).toBe('onnx-community/whisper-small');
  });

  it('preserves Whisper Medium as an explicit local model choice', () => {
    setVoiceSetting('localSttModel', 'onnx-community/whisper-medium-ONNX');

    expect(getVoiceSettings().localSttModel).toBe('onnx-community/whisper-medium-ONNX');
  });

  it('preserves existing split providers and can link them explicitly', () => {
    localStorage.setItem(VOICE_STORAGE_KEYS.inputProvider, 'browser-local');
    localStorage.setItem(VOICE_STORAGE_KEYS.outputProvider, 'elevenlabs');
    expect(getVoiceSettings().providersLinked).toBe(false);

    setVoiceSetting('providersLinked', true);
    expect(getVoiceSettings()).toMatchObject({
      providersLinked: true,
      inputProvider: 'browser-local',
      outputProvider: 'browser-local',
    });
  });

  it('keeps hardware-specific choices device-local from sync but includes them in backups', () => {
    expect(VOICE_SYNC_KEYS).toContain(VOICE_STORAGE_KEYS.xaiKey);
    expect(VOICE_SYNC_KEYS).not.toContain(VOICE_STORAGE_KEYS.inputProvider);
    expect(VOICE_SYNC_KEYS).not.toContain(VOICE_STORAGE_KEYS.localSttBackend);
    expect(VOICE_SYNC_KEYS).not.toContain(VOICE_STORAGE_KEYS.localServerUrl);
    expect(VOICE_ENCRYPTED_SYNC_KEYS).toEqual(expect.arrayContaining([
      VOICE_STORAGE_KEYS.xaiKey,
      VOICE_STORAGE_KEYS.elevenlabsKey,
    ]));
    expect(VOICE_BACKUP_KEYS).toEqual(expect.arrayContaining([
      VOICE_STORAGE_KEYS.inputProvider,
      VOICE_STORAGE_KEYS.localSttBackend,
      VOICE_STORAGE_KEYS.localServerUrl,
    ]));
  });

  it('normalizes providers, speed, language, and local server URLs', () => {
    setVoiceSetting('providersLinked', false);
    setVoiceSetting('inputProvider', 'xai');
    setVoiceSetting('outputProvider', 'untrusted');
    setVoiceSetting('inputLanguage', 'cs');
    setVoiceSetting('localSttBackend', 'wasm');
    setVoiceSetting('localTtsBackend', 'webgpu');
    setVoiceSetting('rate', 9);
    setVoiceSetting('localServerUrl', 'http://localhost:8000/v1/');

    expect(getVoiceSettings()).toMatchObject({
      inputProvider: 'xai',
      outputProvider: 'browser-local',
      inputLanguage: 'cs',
      localSttBackend: 'wasm',
      localTtsBackend: 'webgpu',
      rate: 2,
      localServerUrl: 'http://localhost:8000',
    });
    expect(normalizeLocalVoiceServerUrl('javascript:alert(1)')).toBe('');
    expect(normalizeLocalVoiceServerUrl('not a url')).toBe('');
  });

  it('preserves explicit Android GPU choices while Automatic stays CPU-safe', () => {
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 8a) AppleWebKit/537.36',
    });
    localStorage.setItem(VOICE_STORAGE_KEYS.localSttBackend, 'webgpu');
    localStorage.setItem(VOICE_STORAGE_KEYS.localTtsBackend, 'webgpu');

    expect(getVoiceSettings()).toMatchObject({
      localSttBackend: 'webgpu',
      localTtsBackend: 'webgpu',
    });
    expect(getHardwareOptions()).toContainEqual({ id: 'webgpu', label: 'Graphics processor (GPU · experimental)' });
    expect(resolveLocalBackend('auto', {}, { android: true })).toBe('wasm');
  });

  it('routes provider credentials through encrypted storage and the memory cache', async () => {
    const encryptedSetItem = vi.fn().mockResolvedValue(undefined);
    const previous = configureApiProviderStorageRuntimeDeps({ encryptedSetItem });
    try {
      await saveVoiceProviderKey('elevenlabs', ' secret ');
      expect(encryptedSetItem).toHaveBeenCalledWith(
        VOICE_STORAGE_KEYS.elevenlabsKey,
        'secret',
      );
      expect(getVoiceProviderKey('elevenlabs')).toBe('secret');
    } finally {
      configureApiProviderStorageRuntimeDeps(previous);
    }
  });
});

describe('speech text normalization', () => {
  it('reads semantic text without speaking Markdown or URLs', () => {
    const normalized = normalizeSpeechText(`
## Result

- Ferritin is **42 ng/mL**.
- Read [the source](https://example.test/path).

\`\`\`js
alert('not spoken');
\`\`\`
`);
    expect(normalized).toContain('Result');
    expect(normalized).toContain('Ferritin is 42 ng/mL.');
    expect(normalized).toContain('Read the source.');
    expect(normalized).toContain('Code block omitted.');
    expect(normalized).not.toContain('https://');
    expect(normalized).not.toContain('```');
  });

  it('does not turn paragraph boundaries into doubled punctuation', () => {
    expect(normalizeSpeechText('First sentence.\n\nSecond sentence.')).toBe(
      'First sentence. Second sentence.',
    );
  });

  it('keeps an unpunctuated heading with the paragraph it introduces', () => {
    expect(normalizeSpeechText(
      'Thyroid panel explanation (male, 36)\n\n'
      + 'Your thyroid data is stale. Values may no longer reflect current status.',
    )).toBe(
      'Thyroid panel explanation (male, 36): '
      + 'Your thyroid data is stale. Values may no longer reflect current status.',
    );
  });

  it('skips a compact Markdown table with a concise spoken notice', () => {
    const normalized = normalizeSpeechText(`
| Marker | Result | Range |
| --- | ---: | :--- |
| Ferritin | 42 ng/mL | 30–300 |
| Iron | 85 µg/dL | 60–170 |
`);
    expect(normalized).toBe(
      'See the table in the message for details.',
    );
    expect(normalized).not.toContain('Ferritin');
    expect(normalized).not.toContain('Iron');
  });

  it('keeps surrounding prose while skipping every row in a long table', () => {
    const normalized = normalizeSpeechText(`
The notable results are shown below.

| Marker | Result | Status |
| --- | ---: | --- |
| A | 1 | Normal |
| B | 2 | Normal |
| C | 3 | Normal |
| D | 4 | Normal |
| E | 5 | Normal |
| F | 6 | Normal |
| G | 7 | High |
| H | 8 | Critical |

Retesting is recommended.
`);
    expect(normalized).toBe(
      'The notable results are shown below. '
      + 'See the table in the message for details. '
      + 'Retesting is recommended.',
    );
    expect(normalized).not.toContain('Normal');
    expect(normalized).not.toContain('Critical');
  });

  it('uses the same concise copy for a one-row table', () => {
    expect(normalizeSpeechText(`
| Marker | Result | Unit | Status |
| --- | ---: | --- | --- |
| Ferritin | 42 | ng/mL | Normal |
`)).toBe('See the table in the message for details.');
  });

  it('splits long speech on sentence boundaries', () => {
    const chunks = splitSpeechText(
      `${'First sentence. '.repeat(20)}${'Second sentence. '.repeat(20)}`,
      220,
    );
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every(chunk => chunk.length <= 225)).toBe(true);
    expect(chunks.join(' ')).toContain('Second sentence.');
  });

  it('expands clinical units, ranges, and biomarker abbreviations for TTS without altering normalizeSpeechText', () => {
    const sample = 'Ferritin 40–60 ng/mL, LDL <100 mg/dL, HDL >60 mg/dL, TSH 1.2 mIU/L, Iron 85 µg/dL, Homocysteine 7.5 μmol/L, Insulin 4.5 µIU/mL, eGFR 92 mL/min/1.73 m², hs-CRP, ApoB, and Lp(a).';
    expect(normalizeSpeechText(sample)).toBe(sample);
    const spoken = formatSpeechForTts(sample);
    expect(spoken).toContain('40 to 60 nanograms per milliliter');
    expect(spoken).toContain('under 100 milligrams per deciliter');
    expect(spoken).toContain('above 60 milligrams per deciliter');
    expect(spoken).toContain('milli international units per liter');
    expect(spoken).toContain('85 micrograms per deciliter');
    expect(spoken).toContain('7.5 micromoles per liter');
    expect(spoken).toContain('4.5 micro international units per milliliter');
    expect(spoken).toContain('92 milliliters per minute per 1.73 square meters');
    expect(spoken).toContain('high sensitivity C-R-P');
    expect(spoken).toContain('A-po-B');
    expect(spoken).toContain('L-p little a');
  });

  it('preserves only https preview URLs in normalized voice catalogues', () => {
    writeVoiceCatalog('elevenlabs', [
      { id: 'v1', name: 'Safe', language: 'en', descriptor: 'female', previewUrl: 'https://cdn.example.test/sample.mp3' },
      { id: 'v2', name: 'Unsafe', language: 'en', descriptor: 'male', previewUrl: 'javascript:alert(1)' },
      { id: 'v3', name: 'Http', language: 'en', descriptor: 'male', previewUrl: 'http://insecure.example.test/a.mp3' },
    ]);
    const rows = readVoiceCatalog('elevenlabs');
    expect(rows[0]!.previewUrl).toBe('https://cdn.example.test/sample.mp3');
    expect(rows[1]!.previewUrl).toBeUndefined();
    expect(rows[2]!.previewUrl).toBeUndefined();
    localStorage.removeItem('labcharts-voice-catalog-elevenlabs');
  });
});

describe('local transcription language', () => {
  it('offers Whisper, Parakeet TDT v3, and Moonshine local models with accurate metadata', () => {
    expect(LOCAL_STT_MODELS.map(model => model.id)).toEqual([
      'onnx-community/whisper-small',
      'ysdede/parakeet-tdt-0.6b-v3-onnx',
      'onnx-community/moonshine-base-ONNX',
      'onnx-community/whisper-medium-ONNX',
      'onnx-community/whisper-large-v3-turbo',
    ]);
    expect(LOCAL_STT_MODELS[0]).toMatchObject({
      id: 'onnx-community/whisper-small',
      optionLabel: 'Recommended · Whisper Small',
      runtime: 'transformers',
      family: 'whisper',
      cacheBackend: 'cache-api',
    });
    expect(getLocalModel('stt', 'ysdede/parakeet-tdt-0.6b-v3-onnx')).toMatchObject({
      runtime: 'parakeet',
      family: 'parakeet-tdt',
      languageAutoOnly: true,
      downloadMB: 670,
      gpuDownloadMB: 1260,
      cacheBackend: 'indexeddb',
      multilingual: true,
    });
    expect(getLocalModel('stt', 'onnx-community/moonshine-base-ONNX')).toMatchObject({
      runtime: 'transformers',
      family: 'moonshine',
      dtype: 'q8',
      downloadMB: 65,
      multilingual: false,
      cacheBackend: 'cache-api',
    });
    expect(getLocalModel('stt', 'onnx-community/whisper-medium-ONNX')).toMatchObject({
      optionLabel: 'Balanced · Whisper Medium',
      dtype: 'q4',
      downloadMB: 690,
      multilingual: true,
    });
    expect(hasSeparateBackendWeights('stt', 'ysdede/parakeet-tdt-0.6b-v3-onnx')).toBe(true);
    expect(hasSeparateBackendWeights('stt', 'onnx-community/moonshine-base-ONNX')).toBe(false);
    expect(getLocalModelStorageCopy('stt', 'ysdede/parakeet-tdt-0.6b-v3-onnx', 'webgpu')).toContain('1260 MB');
    expect(getLocalModelStorageCopy('stt', 'ysdede/parakeet-tdt-0.6b-v3-onnx', 'wasm')).toContain('670 MB');
    expect(getLocalModelStorageCopy('stt', 'onnx-community/moonshine-base-ONNX', 'auto')).toContain('One shared CPU/GPU file');
  });

  it('resolves language constraints per local STT model family', () => {
    expect(resolveLocalSttLanguage('onnx-community/whisper-small', 'cs')).toBe('cs');
    expect(resolveLocalSttLanguage('onnx-community/whisper-small', 'auto')).toBe('auto');
    expect(resolveLocalSttLanguage('onnx-community/whisper-medium-ONNX', 'pl')).toBe('pl');
    expect(resolveLocalSttLanguage('onnx-community/whisper-large-v3-turbo', 'de')).toBe('de');
    expect(resolveLocalSttLanguage('ysdede/parakeet-tdt-0.6b-v3-onnx', 'cs')).toBe('auto');
    expect(resolveLocalSttLanguage('ysdede/parakeet-tdt-0.6b-v3-onnx', 'auto')).toBe('auto');
    expect(resolveLocalSttLanguage('onnx-community/moonshine-base-ONNX', 'cs')).toBe('en');
    expect(resolveLocalSttLanguage('onnx-community/moonshine-base-ONNX', 'auto')).toBe('en');
  });

  it('requires separate downloads for Parakeet TDT v3 CPU and GPU weights', () => {
    const model = 'ysdede/parakeet-tdt-0.6b-v3-onnx';
    const key = `labcharts-voice-model-installed-stt-${encodeURIComponent(model)}`;
    localStorage.setItem(key, JSON.stringify({
      version: '2',
      model,
      backend: 'wasm',
      availableBackends: ['wasm'],
    }));
    expect(isLocalVoiceModelReady('stt', model, 'wasm')).toBe(true);
    expect(isLocalVoiceModelReady('stt', model, 'webgpu')).toBe(false);
    localStorage.removeItem(key);
  });

  it('reports the actual backend and last inference time', () => {
    expect(localModelStatusText({ backend: 'webgpu', lastInferenceMs: 20_140 })).toBe(
      'Ready to use · Graphics processor · last transcription 20.1s',
    );
    expect(localModelStatusText({
      backend: 'wasm',
      fallbackReason: 'No adapter',
      lastInferenceMs: 16_050,
    })).toBe('Ready to use · Main processor (graphics unavailable) · last transcription 16.1s');
    expect(localModelStatusText({
      backend: 'wasm',
      lastInferenceMs: 7_500,
    }, 'tts')).toBe('Ready to use · Main processor · last speech generation 7.5s');
  });

  it('chooses the fastest measured backend without assuming GPU is faster', () => {
    expect(resolveLocalBackend('auto')).toBe('wasm');
    expect(resolveLocalBackend('auto', { wasm: null, webgpu: null })).toBe('wasm');
    expect(resolveLocalBackend('auto', { wasm: 2_100 })).toBe('wasm');
    expect(resolveLocalBackend('auto', { webgpu: 9_800 })).toBe('webgpu');
    expect(resolveLocalBackend('auto', { wasm: 2_100, webgpu: 9_800 })).toBe('wasm');
    expect(resolveLocalBackend('auto', { wasm: 16_000, webgpu: 10_000 })).toBe('webgpu');
    expect(resolveLocalBackend('auto', {
      wasm: { realtimeFactor: 0.8 },
      webgpu: { realtimeFactor: 0.5 },
    })).toBe('webgpu');
    expect(resolveLocalBackend('webgpu', { wasm: 1 })).toBe('webgpu');
  });

  it('starts with WebGPU on capable non-Android mobile browsers and CPU elsewhere', () => {
    const gpu = { requestAdapter: () => Promise.resolve({}) };
    const mobile = { userAgentData: { mobile: true }, gpu };
    const desktop = { userAgentData: { mobile: false }, gpu };
    const android = { userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 8a)', gpu };

    expect(isMobileVoiceDevice(mobile)).toBe(true);
    expect(isMobileVoiceDevice(android)).toBe(true);
    expect(initialLocalVoiceBackend(mobile)).toBe('webgpu');
    expect(initialLocalVoiceBackend(android)).toBe('wasm');
    expect(initialLocalVoiceBackend(desktop)).toBe('wasm');
    expect(initialLocalVoiceBackend({ userAgentData: { mobile: true } })).toBe('wasm');
    expect(resolveLocalBackend('auto', {}, 'webgpu')).toBe('webgpu');
  });

  it('keeps a successful CPU fallback for Automatic on a mobile device', () => {
    const model = 'onnx-community/Kokoro-82M-v1.0-ONNX';
    localStorage.setItem(
      'labcharts-voice-model-installed-tts-onnx-community%2FKokoro-82M-v1.0-ONNX',
      JSON.stringify({
        version: '2',
        model,
        backend: 'wasm',
        fallbackReason: 'No compatible graphics adapter',
        availableBackends: ['wasm'],
      }),
    );

    expect(preferredLocalVoiceBackend('tts', model, 'auto')).toBe('wasm');
    expect(isLocalVoiceModelReady('tts', model, 'auto')).toBe(true);
  });

  it('keeps Automatic on CPU for Android even when an older GPU result was faster', () => {
    const androidNavigator = {
      userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 8a) AppleWebKit/537.36',
    };
    expect(isAndroidDevice(androidNavigator)).toBe(true);
    expect(resolveLocalBackend('auto', {
      wasm: { realtimeFactor: 1.2 },
      webgpu: { realtimeFactor: 0.4 },
    }, { android: true })).toBe('wasm');
    expect(resolveLocalBackend('webgpu', {}, { android: true })).toBe('webgpu');
  });

  it('does not synthesize a hidden Kokoro sentence while initializing WebGPU', () => {
    const workerSource = readFileSync(
      new URL('../js/voice-local-tts-worker.js', import.meta.url),
      'utf8',
    );
    expect(workerSource).not.toContain('This is a voice test.');
    expect(workerSource).toContain("requestAdapter({ powerPreference: 'high-performance' })");
  });

  it('requires an explicit Kokoro download for each weight variant', () => {
    const key = 'labcharts-voice-model-installed-tts-onnx-community%2FKokoro-82M-v1.0-ONNX';
    localStorage.setItem(key, JSON.stringify({
      version: '2',
      model: 'onnx-community/Kokoro-82M-v1.0-ONNX',
      backend: 'wasm',
      availableBackends: ['wasm'],
    }));
    expect(isLocalVoiceModelReady('tts', 'onnx-community/Kokoro-82M-v1.0-ONNX', 'wasm')).toBe(true);
    expect(isLocalVoiceModelReady('tts', 'onnx-community/Kokoro-82M-v1.0-ONNX', 'webgpu')).toBe(false);
    localStorage.removeItem(key);
  });

  it('invalidates a ready marker when the browser evicted its model files', async () => {
    const model = 'onnx-community/whisper-small';
    const key = 'labcharts-voice-model-installed-stt-onnx-community%2Fwhisper-small';
    localStorage.setItem(key, JSON.stringify({
      version: '2',
      model,
      backend: 'wasm',
    }));
    vi.stubGlobal('caches', {
      keys: vi.fn().mockResolvedValue(['transformers-cache']),
      open: vi.fn().mockResolvedValue({ keys: vi.fn().mockResolvedValue([]) }),
    });

    await expect(verifyLocalVoiceModelReady('stt', model, 'wasm')).resolves.toBe(false);
    expect(localStorage.getItem(key)).toBeNull();
  });

  it('matches every encoded slash when removing nested model cache paths', async () => {
    const deleteEntry = vi.fn().mockResolvedValue(true);
    vi.stubGlobal('caches', {
      keys: vi.fn().mockResolvedValue(['transformers-cache']),
      open: vi.fn().mockResolvedValue({
        keys: vi.fn().mockResolvedValue([
          new Request('https://models.test/org%2Ffamily%2Fmodel/config.json'),
        ]),
        delete: deleteEntry,
      }),
    });

    await expect(removeLocalVoiceModel('stt', 'org/family/model')).resolves.toBe(1);
    expect(deleteEntry).toHaveBeenCalledOnce();
  });
});

describe('voice audio utilities', () => {
  it('resamples audio and emits a valid mono PCM WAV header', () => {
    const samples = new Float32Array([0, 0.5, -0.5, 1]);
    const resampled = resampleAudio(samples, 4, 8);
    expect(resampled).toHaveLength(8);
    const wav = encodeWav(samples, 16_000);
    const view = new DataView(wav);
    expect(String.fromCharCode(...new Uint8Array(wav.slice(0, 4)))).toBe('RIFF');
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint16(22, true)).toBe(1);
  });

  it('decodes uncompressed 16-bit PCM WAV blobs without requiring AudioContext', async () => {
    vi.stubGlobal('AudioContext', undefined);
    vi.stubGlobal('webkitAudioContext', undefined);
    const source = new Float32Array([0, 0.5, -0.5, 0.25]);
    const wavBlob = audioSamplesToWavBlob(source, 16_000);
    const decoded = await decodeAudioBlob(wavBlob, 16_000);
    expect(decoded).toHaveLength(4);
    expect(decoded[1]).toBeCloseTo(0.5, 3);
    expect(decoded[2]).toBeCloseTo(-0.5, 3);

    const resampledBlob = audioSamplesToWavBlob(new Float32Array(240), 24_000);
    const resampled = await decodeAudioBlob(resampledBlob, 16_000);
    expect(resampled).toHaveLength(160);

    expect(decodePcmWavBuffer(new Uint8Array([1, 2, 3, 4]).buffer, 16_000)).toBeNull();
  });
});
