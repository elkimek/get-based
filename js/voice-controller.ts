import type { VoiceSynthesisResult } from '../types/voice-provider.js';
import type { VoiceKind } from '../types/voice-local.js';
import type { ChatCaptureMode, ChatSpeechMode as SpeechButtonMode } from './chat-voice-contract.js';
import { publishChatCapture, submitOwnedChatVoice } from './chat-voice-view.js';
import { captureChatComposerInput } from './chat-composer-input-port.js';

// voice-controller.js — chat microphone and per-message speech orchestration.

import { state } from './state.js';
import { getErrorMessage } from './caught-error.js';
import { publishChatSpeech } from './chat-speech-component.js';
import { showNotification } from './utils.js';
import { VoiceCaptureSession } from './voice-capture.js';
import { voicePlayer } from './voice-player.js';
import { getLocalModel } from './voice-model-catalog.js';
import {
  isLocalVoiceModelReady,
  verifyLocalVoiceModelReady,
  warmLocalVoiceModel,
} from './voice-local-engine.js';
import { getVoiceProviderDefinition } from './voice-provider-catalog.js';
import {
  createVoiceSynthesizer,
  ensureVoiceRequestPrivacy,
  getVoiceProviderId,
  transcribeVoice,
} from './voice-service.js';
import { getSettingsModuleFunction } from './settings-runtime-bridge.js';
import { getVoiceSettings } from './voice-settings-storage.js';
import { formatSpeechForTts, splitSpeechText } from './voice-text.js';
import { getAppExtensionVoicePlaybackPolicy } from './app-extension-runtime.js';

const MAX_RECORDING_MS = 5 * 60 * 1000;
const LOCAL_STT_TIMEOUT_MS = 3 * 60 * 1000;
// Kokoro's own TextSplitterStream emits sentence-sized audio progressively.
// Keep the outer request large to avoid restarting playback between paragraphs.
const BROWSER_LOCAL_SPEECH_CHUNK_CHARACTERS = 3500;
const REMOTE_SPEECH_CHUNK_CHARACTERS = 3500;
const WAVEFORM_BARS = 14;
const IDLE_LEVELS: readonly number[] = Array.from({ length: WAVEFORM_BARS }, () => 0.14);
const WHISPER_SILENCE_ARTIFACT = /^[\s.…,!?-]*(?:thank you(?:\s+(?:very\s+much|so\s+much|for\s+watching))?|thanks\s+for\s+watching|you|bye|subtitles\s+by[\s\S]*?)[\s.…,!?-]*$/i;
function shouldFilterWhisperSilence(settings: ReturnType<typeof getVoiceSettings>): boolean {
  if (settings.inputProvider !== 'browser-local') return true;
  const family = getLocalModel('stt', settings.localSttModel).family;
  return !family || family === 'whisper';
}
function isFastFullPolishModel(settings: ReturnType<typeof getVoiceSettings>): boolean {
  if (settings.inputProvider !== 'browser-local') return false;
  const family = getLocalModel('stt', settings.localSttModel).family;
  return family === 'parakeet-tdt' || family === 'moonshine';
}
function cleanStreamedChunk(text: unknown, filterWhisperArtifacts = true): string {
  const cleaned = String(text || '').replace(/\s+/g, ' ').trim();
  if (!cleaned || (filterWhisperArtifacts && WHISPER_SILENCE_ARTIFACT.test(cleaned))) return '';
  return cleaned;
}
function updateMediaSession(playing: boolean): void {
  const session = typeof navigator !== 'undefined' ? navigator.mediaSession : undefined;
  if (!session) return;
  try {
    session.playbackState = playing ? 'playing' : 'none';
    if (playing) {
      if (typeof MediaMetadata === 'function') {
        session.metadata = new MediaMetadata({ title: 'Assistant reply', artist: 'getbased' });
      }
      session.setActionHandler?.('stop', () => stopSpeechPlayback());
      session.setActionHandler?.('pause', () => stopSpeechPlayback());
    } else {
      session.setActionHandler?.('stop', null);
      session.setActionHandler?.('pause', null);
    }
  } catch { }
}
interface CaptureOperation {
  input: HTMLTextAreaElement;
  originCurrent(): boolean;
  settings: ReturnType<typeof getVoiceSettings>;
  session: VoiceCaptureSession | null;
  controller: AbortController;
  startedAt: number;
  privacy: string;
  levels: number[];
  liveParts: string[];
  segmentFailed: boolean;
  segmentChain: Promise<void>;
  ticker: ReturnType<typeof setInterval> | null;
  errorTimer: ReturnType<typeof setTimeout> | null;
  removeKeyListener?: () => void;
}
let capture: CaptureOperation | null = null;
let captureState: ChatCaptureMode = 'idle';
let speechAbortController: AbortController | null = null;
let autoReadActivationNoticeShown = false;
let speakingMessageIndex: number | null = null;
let speechButtonMode: SpeechButtonMode = 'idle';
let voiceActivityEpoch = 0;

function formatElapsed(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
function setCaptureUi(mode: ChatCaptureMode, text = '', extras?: { elapsed?: string; levels?: readonly number[]; preview?: string }) {
  captureState = mode;
  publishChatCapture(mode, text, extras);
}
function isCaptureCurrent(operation: CaptureOperation): boolean {
  return capture === operation && operation.originCurrent();
}
function cancelCapture(): void {
  const previous = capture; capture = null;
  if (previous) {
    previous.removeKeyListener?.();
    previous.controller.abort(new DOMException('Voice input cancelled', 'AbortError'));
    previous.session?.cancel();
    if (previous.ticker) clearInterval(previous.ticker);
    if (previous.errorTimer) clearTimeout(previous.errorTimer);
  }
  setCaptureUi('idle');
}
function captureError(operation: CaptureOperation, message: string): void {
  if (!isCaptureCurrent(operation)) return;
  if (operation.ticker) clearInterval(operation.ticker);
  operation.ticker = null;
  operation.session?.cancel(); operation.session = null;
  setCaptureUi('error', message);
  showNotification(message, 'error', 6000);
  operation.errorTimer = setTimeout(() => {
    if (isCaptureCurrent(operation)) cancelCapture();
  }, 5000);
}
function tickCapture(operation: CaptureOperation): void {
  if (!isCaptureCurrent(operation)) {
    if (capture === operation) cancelCapture();
    return;
  }
  const elapsed = formatElapsed(Date.now() - operation.startedAt);
  const preview = operation.liveParts.join(' ');
  if (captureState === 'recording') {
    setCaptureUi('recording', `Listening · ${elapsed} · ${operation.privacy}`, {
      elapsed, levels: [...operation.levels], ...(preview ? { preview } : {}),
    });
  } else if (captureState === 'transcribing') {
    const local = operation.settings.inputProvider === 'browser-local';
    setCaptureUi('transcribing', `${local ? 'Transcribing on this device' : 'Transcribing'} · ${elapsed}`, {
      elapsed, ...(preview ? { preview } : {}),
    });
  }
}

async function guideToLocalModelDownload(kind: VoiceKind, modelId: string, { automatic = false } = {}) {
  const model = getLocalModel(kind, modelId);
  const purpose = kind === 'tts' ? 'speech playback' : 'voice input';
  const message = `${model.label} must be downloaded for the selected processing mode before ${purpose} can run locally.`;
  if (kind === 'stt') setCaptureUi('error', 'Download the selected transcription model first');
  if (automatic) return false;
  showNotification(message, 'info', 7000);
  try {
    const openSettingsModal = getSettingsModuleFunction('openSettingsModal');
    await openSettingsModal?.('voice');
    requestAnimationFrame(() => {
      const row = document.querySelector(`[data-voice-model-kind="${kind}"]`);
      const button = row?.querySelector(
        `[data-voice-action="install-model"][data-kind="${kind}"]`,
      );
      if (!(row instanceof HTMLElement)) return;
      row.classList.add('voice-model-attention');
      row.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (button instanceof HTMLButtonElement) button.focus();
      setTimeout(() => row.classList.remove('voice-model-attention'), 3500);
    });
  } catch { }
  return false;
}

function insertTranscript(input: HTMLTextAreaElement, text: unknown) {
  const transcript = String(text || '').trim();
  if (!transcript) throw new Error('No speech was detected.');
  const start = Number.isInteger(input.selectionStart) ? input.selectionStart : input.value.length;
  const end = Number.isInteger(input.selectionEnd) ? input.selectionEnd : start;
  const before = input.value.slice(0, start);
  const after = input.value.slice(end);
  const prefix = before && !/\s$/.test(before) ? ' ' : '';
  const suffix = after && !/^\s/.test(after) ? ' ' : '';
  input.value = `${before}${prefix}${transcript}${suffix}${after}`;
  const caret = before.length + prefix.length + transcript.length + suffix.length;
  input.setSelectionRange(caret, caret);
  input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: transcript }));
  input.focus();
}

async function finishVoiceRecording({ sendAfter = false }: { sendAfter?: boolean } = {}) {
  const operation = capture;
  if (!operation?.session || captureState !== 'recording') return false;
  if (!isCaptureCurrent(operation)) { cancelCapture(); return false; }
  const session = operation.session;
  const existingPreview = operation.liveParts.join(' ');
  setCaptureUi('transcribing', 'Preparing transcription…', {
    elapsed: '0:00',
    ...(existingPreview ? { preview: existingPreview } : {}),
  });
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  try {
    await session.flushCapture();
    if (!isCaptureCurrent(operation) || operation.controller.signal.aborted) return false;
    const hadStreamedSegments = session.hasEmittedSegments();
    const fullPcmBlob = session.getFullPcmWavBlob();
    const tailSegment = hadStreamedSegments ? session.flushRemainingSegment() : null;
    const audio = await session.stop();
    operation.session = null;
    if (!isCaptureCurrent(operation) || operation.controller.signal.aborted) return false;
    const local = operation.settings.inputProvider === 'browser-local';
    const fastFullPolish = isFastFullPolishModel(operation.settings);
    operation.startedAt = Date.now();
    tickCapture(operation);
    if (local) timeoutId = setTimeout(() => operation.controller.abort(new DOMException(
      'Local transcription took longer than 3 minutes. Try the graphics processor, a shorter recording, or a hosted service.', 'TimeoutError',
    )), LOCAL_STT_TIMEOUT_MS);
    let finalText = '';
    let resultProviderId = '';
    let resultInferenceMs: number | undefined;
    let resultBackend: string | undefined;
    if (hadStreamedSegments) {
      await operation.segmentChain;
      if (!isCaptureCurrent(operation)) return false;
      if (operation.controller.signal.aborted) throw operation.controller.signal.reason;
      if (fastFullPolish && !operation.segmentFailed && fullPcmBlob && fullPcmBlob.size > 44) {
        try {
          const polished = await transcribeVoice(fullPcmBlob, { settings: operation.settings, signal: operation.controller.signal });
          if (!isCaptureCurrent(operation)) return false;
          if (operation.controller.signal.aborted) throw operation.controller.signal.reason;
          const polishedText = String(polished.text || '').trim();
          if (polishedText) {
            finalText = polishedText;
            resultProviderId = polished.providerId;
            resultInferenceMs = polished.inferenceMs;
            resultBackend = polished.backend;
          }
        } catch (err) {
          if (operation.controller.signal.aborted) throw operation.controller.signal.reason;
          if (err instanceof DOMException && err.name === 'AbortError') throw err;
        }
      }
      if (!finalText && !operation.segmentFailed && tailSegment && tailSegment.size > 44) {
        try {
          const tailResult = await transcribeVoice(tailSegment, { settings: operation.settings, signal: operation.controller.signal });
          if (!isCaptureCurrent(operation)) return false;
          if (operation.controller.signal.aborted) throw operation.controller.signal.reason;
          const tailText = cleanStreamedChunk(tailResult.text, shouldFilterWhisperSilence(operation.settings));
          if (tailText) operation.liveParts.push(tailText);
          resultProviderId = tailResult.providerId;
          resultInferenceMs = tailResult.inferenceMs;
          resultBackend = tailResult.backend;
        } catch (err) {
          if (operation.controller.signal.aborted) throw operation.controller.signal.reason;
          if (err instanceof DOMException && err.name === 'AbortError') throw err;
          operation.segmentFailed = true;
        }
      }
      if (!finalText && !operation.segmentFailed) finalText = operation.liveParts.join(' ').trim();
    }
    if (!finalText || operation.segmentFailed) {
      const preferredBlob = local && fullPcmBlob && fullPcmBlob.size > 44 ? fullPcmBlob : audio;
      if (!preferredBlob.size) throw new Error('The recording was empty.');
      const result = await transcribeVoice(preferredBlob, { settings: operation.settings, signal: operation.controller.signal });
      if (!isCaptureCurrent(operation)) return false;
      if (operation.controller.signal.aborted) throw operation.controller.signal.reason;
      finalText = String(result.text || '').trim();
      resultProviderId = result.providerId;
      resultInferenceMs = result.inferenceMs;
      resultBackend = result.backend;
    }
    if (!isCaptureCurrent(operation)) return false;
    if (operation.controller.signal.aborted) throw operation.controller.signal.reason;
    insertTranscript(operation.input, finalText);
    const shouldSubmit = sendAfter && isCaptureCurrent(operation);
    cancelCapture();
    if (resultProviderId === 'browser-local' && Number.isFinite(resultInferenceMs)) {
      const execution = resultBackend === 'webgpu' ? 'GPU' : 'CPU';
      showNotification(`Transcribed in ${(resultInferenceMs as number / 1000).toFixed(1)}s using ${execution}.`, 'success', 4500);
    }
    if (shouldSubmit) submitOwnedChatVoice();
    return true;
  } catch (error) {
    if (!isCaptureCurrent(operation)) return false;
    if (error instanceof DOMException && error.name === 'AbortError') cancelCapture();
    else captureError(operation, getErrorMessage(error, 'Voice transcription failed'));
    return false;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
    // Old results never clear a new recording's ticker or status.
    if (capture === operation && !operation.originCurrent()) cancelCapture();
  }
}

async function startVoiceRecording() {
  cancelCapture();
  voiceActivityEpoch += 1;
  stopSpeechPlayback();
  const input = document.getElementById('chat-input') as HTMLTextAreaElement | null;
  if (!input) return false;
  const inputCurrent = captureChatComposerInput(input);
  const profile = state.currentProfile, thread = state.currentThreadId;
  const settings = getVoiceSettings();
  const inputProviderId = getVoiceProviderId('stt', settings);
  // Resolve linked providers once. Recording and transcription must use the
  // same disclosed destination even if the AI provider changes meanwhile.
  settings.inputProvider = inputProviderId;
  const provider = getVoiceProviderDefinition(inputProviderId);
  const operation: CaptureOperation = {
    input, settings, session: null, controller: new AbortController(), startedAt: 0,
    originCurrent: () => inputCurrent() && profile === state.currentProfile && thread === state.currentThreadId,
    privacy: provider.privacy === 'local'
      ? 'audio stays on this device'
      : provider.privacy === 'local-network'
        ? `audio goes to ${provider.label} live`
        : `audio streams live to ${provider.label}`,
    levels: [...IDLE_LEVELS],
    liveParts: [],
    segmentFailed: false,
    segmentChain: Promise.resolve(),
    ticker: null, errorTimer: null,
  };
  capture = operation;
  if (typeof document !== 'undefined') {
    const onCaptureKeydown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (!isCaptureCurrent(operation)) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        cancelCapture();
        return;
      }
      if (captureState === 'recording' && event.key === 'Enter' && !event.shiftKey && !event.altKey) {
        const active = document.activeElement;
        const inComposer = active === operation.input || Boolean(active?.closest?.('[data-chat-composer-view]'));
        if (event.ctrlKey || event.metaKey) {
          event.preventDefault();
          event.stopPropagation();
          void finishVoiceRecording({ sendAfter: true });
        } else if (inComposer) {
          event.preventDefault();
          event.stopPropagation();
          void finishVoiceRecording();
        }
      }
    };
    document.addEventListener('keydown', onCaptureKeydown, true);
    operation.removeKeyListener = () => document.removeEventListener('keydown', onCaptureKeydown, true);
  }
  setCaptureUi('preparing', 'Preparing voice input…');
  operation.ticker = setInterval(() => tickCapture(operation), 1000);
  try {
    if (inputProviderId === 'browser-local') {
      let modelReady = isLocalVoiceModelReady('stt', settings.localSttModel, settings.localSttBackend);
      if (modelReady) modelReady = await verifyLocalVoiceModelReady('stt', settings.localSttModel, settings.localSttBackend);
      if (!isCaptureCurrent(operation)) return false;
      if (!modelReady) {
        captureError(operation, 'Download the selected transcription model first');
        return guideToLocalModelDownload('stt', settings.localSttModel);
      }
    }
    await ensureVoiceRequestPrivacy('stt', inputProviderId, settings);
    if (!isCaptureCurrent(operation) || operation.controller.signal.aborted) return false;
    setCaptureUi('requesting', 'Requesting microphone access…');
    const session = new VoiceCaptureSession({
      maxDurationMs: MAX_RECORDING_MS,
      deviceId: settings.inputDeviceId,
      onLevel: level => {
        if (!isCaptureCurrent(operation) || captureState !== 'recording') return;
        operation.levels.shift();
        operation.levels.push(level);
        const elapsed = formatElapsed(Date.now() - operation.startedAt);
        const preview = operation.liveParts.join(' ');
        setCaptureUi('recording', `Listening · ${elapsed} · ${operation.privacy}`, {
          elapsed, levels: [...operation.levels], ...(preview ? { preview } : {}),
        });
      },
      onSegment: segment => {
        if (!isCaptureCurrent(operation) || operation.controller.signal.aborted || operation.segmentFailed) return;
        operation.segmentChain = operation.segmentChain.then(async () => {
          if (!isCaptureCurrent(operation) || operation.controller.signal.aborted || operation.segmentFailed) return;
          try {
            const chunk = await transcribeVoice(segment, { settings: operation.settings, signal: operation.controller.signal });
            if (!isCaptureCurrent(operation) || operation.controller.signal.aborted || operation.segmentFailed) return;
            const cleaned = cleanStreamedChunk(chunk.text, shouldFilterWhisperSilence(operation.settings));
            if (!cleaned) return;
            operation.liveParts.push(cleaned);
            if (captureState === 'recording') {
              const elapsed = formatElapsed(Date.now() - operation.startedAt);
              setCaptureUi('recording', `Listening · ${elapsed} · ${operation.privacy}`, {
                elapsed, levels: [...operation.levels], preview: operation.liveParts.join(' '),
              });
            }
          } catch {
            // Mark incomplete so finishVoiceRecording falls back to the full MediaRecorder blob.
            operation.segmentFailed = true;
          }
        });
      },
      onLimit: () => {
        if (isCaptureCurrent(operation)) void finishVoiceRecording();
        else if (capture === operation) cancelCapture();
      },
      onError: error => {
        if (isCaptureCurrent(operation)) captureError(operation, getErrorMessage(error, 'Microphone recording failed.'));
        else if (capture === operation) cancelCapture();
      },
    });
    operation.session = session;
    await session.start();
    if (!isCaptureCurrent(operation) || operation.controller.signal.aborted) { session.cancel(); return false; }
    if (inputProviderId === 'browser-local') {
      void warmLocalVoiceModel('stt', settings.localSttModel, settings.localSttBackend);
    }
    operation.startedAt = Date.now(); tickCapture(operation);
    setCaptureUi('recording', `Listening · 0:00 · ${operation.privacy}`, { elapsed: '0:00', levels: [...operation.levels] });
    return true;
  } catch (error) {
    if (!isCaptureCurrent(operation)) return false;
    if (error instanceof DOMException && error.name === 'AbortError') { cancelCapture(); return false; }
    const name = (error as { name?: unknown; } | null)?.name;
    const denied = name === 'NotAllowedError' || name === 'SecurityError';
    captureError(operation, denied ? 'Microphone access was denied. Allow it in your browser site settings and try again.' : getErrorMessage(error, 'Could not start the microphone'));
    return false;
  } finally {
    if (capture === operation && !operation.originCurrent()) cancelCapture();
  }
}

export function toggleVoiceRecording() {
  if (captureState === 'recording') return finishVoiceRecording();
  if (['preparing', 'requesting', 'transcribing'].includes(captureState)) {
    cancelCapture(); return Promise.resolve(false);
  }
  return startVoiceRecording();
}

export function finishAndSendVoiceRecording() {
  if (captureState === 'recording') return finishVoiceRecording({ sendAfter: true });
  return Promise.resolve(false);
}

function speechButton(messageIndex: number) {
  return (
    document.getElementById(`chat-listen-btn-${messageIndex}`)
  ) as HTMLButtonElement | null;
}

function setSpeechButton(messageIndex: number, mode: SpeechButtonMode) {
  if (speakingMessageIndex === messageIndex || mode === 'idle') speechButtonMode = mode;
  publishChatSpeech(messageIndex, mode);
}

function stopSpeechPlayback() {
  const previousIndex = speakingMessageIndex;
  speechAbortController?.abort();
  speechAbortController = null;
  voicePlayer.stop();
  updateMediaSession(false);
  speakingMessageIndex = null;
  if (previousIndex !== null) setSpeechButton(previousIndex, 'idle');
}

function cancelSynthesisStream(result: VoiceSynthesisResult | null | undefined) {
  if (result?.stream instanceof ReadableStream && !result.stream.locked) {
    void result.stream.cancel().catch(() => {});
  }
  if (result?.pcmStream instanceof ReadableStream && !result.pcmStream.locked) {
    void result.pcmStream.cancel().catch(() => {});
  }
}

export async function readAssistantMessage(messageIndex: number, { automatic = false } = {}) {
  const message = state.chatHistory[messageIndex];
  if (!message || message.role !== 'assistant' || message.error) return false;
  if (speakingMessageIndex === messageIndex) {
    voiceActivityEpoch += 1;
    stopSpeechPlayback();
    return false;
  }
  voiceActivityEpoch += 1;
  const activityEpoch = voiceActivityEpoch;
  const threadId = state.currentThreadId, profile = state.currentProfile;
  const isCurrentRequest = () => (
    voiceActivityEpoch === activityEpoch
    && state.currentProfile === profile
    && state.currentThreadId === threadId
    && state.chatHistory[messageIndex] === message
  );
  stopSpeechPlayback();
  cancelCapture();
  const settings = getVoiceSettings();
  const outputProviderId = getVoiceProviderId('tts', settings);
  settings.outputProvider = outputProviderId;
  let unlocked = false;
  if (outputProviderId === 'browser-local') {
    let modelReady = isLocalVoiceModelReady(
      'tts',
      settings.localTtsModel,
      settings.localTtsBackend,
    );
    if (modelReady) {
      if (!automatic) {
        voicePlayer.unlock();
        unlocked = true;
      }
      modelReady = await verifyLocalVoiceModelReady(
        'tts',
        settings.localTtsModel,
        settings.localTtsBackend,
      );
    }
    if (!isCurrentRequest()) return false;
    if (!modelReady) {
      return guideToLocalModelDownload(
        'tts',
        settings.localTtsModel,
        { automatic },
      );
    }
  }
  const text = formatSpeechForTts(message.content);
  const chunks = splitSpeechText(
    text,
    outputProviderId === 'browser-local'
      ? BROWSER_LOCAL_SPEECH_CHUNK_CHARACTERS
      : outputProviderId === 'ppq'
        ? 1800
        : REMOTE_SPEECH_CHUNK_CHARACTERS,
  );
  if (!chunks.length) {
    if (!automatic) showNotification('This message has no readable text.', 'info');
    return false;
  }
  const providerDefinition = getVoiceProviderDefinition(outputProviderId);
  const playbackPolicy = getAppExtensionVoicePlaybackPolicy({
    kind: 'tts',
    providerId: outputProviderId,
    settings,
  });
  const streamsProgressiveAudio = providerDefinition.execution !== 'browser'
    && providerDefinition.capabilities.streamingTts
    && playbackPolicy.progressive !== false;
  if (automatic && !voicePlayer.hasPlaybackActivation) {
    if (!autoReadActivationNoticeShown) {
      autoReadActivationNoticeShown = true;
      showNotification('Tap Listen once to enable automatic reading in this browser.', 'info', 6000);
    }
    return false;
  }
  const playbackRate = outputProviderId === 'ppq' ? settings.rate : 1;
  if (!automatic) {
    autoReadActivationNoticeShown = false;
    if (!unlocked) voicePlayer.unlock();
    if (streamsProgressiveAudio) voicePlayer.primeStreamPlayback('audio/mpeg', playbackRate);
  }
  const controller = new AbortController();
  speechAbortController = controller;
  speakingMessageIndex = messageIndex;
  setSpeechButton(messageIndex, 'busy');
  let userAborted = false;
  let playbackFailed = false;
  try {
    const voice = await createVoiceSynthesizer({
      settings,
      signal: controller.signal,
    });
    if (!isCurrentRequest()) {
      controller.abort();
      return false;
    }
    const synthesize = (chunk: string) => voice.synthesize(chunk);
    let pendingSynthesis = synthesize(chunks[0]!);
    for (let index = 0; index < chunks.length; index += 1) {
      const result = await pendingSynthesis;
      if (!isCurrentRequest()) controller.abort();
      if (controller.signal.aborted) {
        cancelSynthesisStream(result);
        throw controller.signal.reason || new DOMException('Voice operation aborted', 'AbortError');
      }
      const hasStream = result?.stream instanceof ReadableStream;
      const hasPcmStream = result?.pcmStream instanceof ReadableStream;
      const emptyWav = result?.audio instanceof Blob
        && result.audio.type === 'audio/wav'
        && result.audio.size <= 44;
      const hasAudioBlob = result?.audio instanceof Blob
        && !!result.audio.size
        && !emptyWav;
      if (!hasStream && !hasPcmStream && !hasAudioBlob) {
        throw new Error('The voice model returned empty audio. Try another voice or restart the model.');
      }
      const nextSynthesis = index + 1 < chunks.length
        ? synthesize(chunks[index + 1]!)
        : null;
      // Mark an early prefetch failure as observed while preserving the
      // original promise so the loop still reports it after playback.
      if (nextSynthesis) void nextSynthesis.catch(() => undefined);
      try {
        if (hasPcmStream) {
          await voicePlayer.playPcmStream(result.pcmStream as NonNullable<VoiceSynthesisResult['pcmStream']>, {
            signal: controller.signal,
            rate: 1,
            onPlaybackStart: () => { if (isCurrentRequest() && !controller.signal.aborted) { updateMediaSession(true); setSpeechButton(messageIndex, 'speaking'); } },
            onPlaybackWaiting: () => { if (isCurrentRequest() && !controller.signal.aborted) setSpeechButton(messageIndex, 'waiting'); },
          });
        } else if (hasStream) {
          updateMediaSession(true);
          setSpeechButton(messageIndex, 'speaking');
          await voicePlayer.playStream(result.stream as NonNullable<VoiceSynthesisResult['stream']>, {
            contentType: result.contentType,
            signal: controller.signal,
            rate: playbackRate,
            progressive: streamsProgressiveAudio && !automatic && index === 0,
          });
        } else {
          updateMediaSession(true);
          setSpeechButton(messageIndex, 'speaking');
          await voicePlayer.play(result.audio as Blob, {
            signal: controller.signal,
            rate: playbackRate,
          });
        }
      } catch (error) {
        userAborted = controller.signal.aborted;
        playbackFailed = true;
        if (!controller.signal.aborted) controller.abort();
        // Cancel any prefetched segment so playback failure never leaves a
        // network stream or local Kokoro worker running in the background.
        cancelSynthesisStream(await nextSynthesis?.catch(() => undefined));
        throw error;
      }
      if (nextSynthesis) pendingSynthesis = nextSynthesis;
    }
    return true;
  } catch (error) {
    const caught = error as { name?: unknown; } | null | undefined;
    const wasUserAbort = userAborted || (!playbackFailed && controller.signal.aborted);
    if (!wasUserAbort && caught?.name !== 'AbortError' && isCurrentRequest()) {
      const detail = getErrorMessage(error, 'Speech generation failed');
      showNotification(detail, 'error', 6000);
    }
    return false;
  } finally {
    if (speechAbortController === controller) {
      speechAbortController = null;
      if (speakingMessageIndex === messageIndex) {
        voicePlayer.stop();
        updateMediaSession(false);
        speakingMessageIndex = null;
      }
      setSpeechButton(messageIndex, 'idle');
    }
  }
}

export function toggleMessageSpeech(messageIndex: number) {
  return readAssistantMessage(messageIndex);
}

export function isVoicePlaybackActive() {
  return speakingMessageIndex !== null
    && !!speechAbortController
    && !speechAbortController.signal.aborted;
}

export function restoreVoicePlaybackUi() {
  if (!isVoicePlaybackActive() || speakingMessageIndex === null) return false;
  setSpeechButton(
    speakingMessageIndex,
    speechButtonMode === 'idle' ? (voicePlayer.isPlaying ? 'speaking' : 'busy') : speechButtonMode,
  );
  return !!speechButton(speakingMessageIndex);
}

export function stopVoiceActivity({ preservePlayback = false } = {}) {
  const hadActivity = captureState !== 'idle' || speakingMessageIndex !== null;
  const hadCaptureActivity = captureState !== 'idle';
  if (!preservePlayback || hadCaptureActivity) voiceActivityEpoch += 1;
  if (hadCaptureActivity) cancelCapture();
  if (!preservePlayback) stopSpeechPlayback();
  return hadActivity;
}

if (typeof globalThis.addEventListener === 'function') {
  globalThis.addEventListener('pagehide', () => stopVoiceActivity());
}
