// voice-loader.js — tiny first-use boundary for microphone and speech features.

import { createRetryingModuleLoader } from './retrying-module-loader.js';
import { state } from './state.js';
import { configureChatVoiceCancellation } from './chat-voice-view.js';
import { captureChatComposerInput } from './chat-composer-input-port.js';

type VoiceModule = typeof import('./voice-controller.js');

const voiceModuleLoader = createRetryingModuleLoader<VoiceModule>(
  retry => retry ? loadRetryModule() : import('./voice-controller.js'),
);

let captureActivityEpoch = 0;
let playbackActivityEpoch = 0;

function captureMessageContext(messageIndex: number) {
  const panel = document.getElementById('chat-panel');
  const message = state.chatHistory[messageIndex];
  if (!panel || !panel.classList.contains('open') || !message) return null;
  return {
    epoch: playbackActivityEpoch,
    message,
    messageIndex,
    panel,
    threadId: state.currentThreadId,
    profile: state.currentProfile,
  };
}

function isMessageContextCurrent(context: NonNullable<ReturnType<typeof captureMessageContext>>) {
  return context.epoch === playbackActivityEpoch
    && context.panel.isConnected
    && document.getElementById('chat-panel') === context.panel
    && context.panel.classList.contains('open')
    && state.currentProfile === context.profile
    && state.currentThreadId === context.threadId
    && state.chatHistory[context.messageIndex] === context.message;
}

function loadRetryModule(): Promise<VoiceModule> {
  // @ts-expect-error TypeScript resolves only the query-free module URL.
  return import('./voice-controller.js?lazy-retry=1');
}

export function loadVoiceModule() {
  return voiceModuleLoader.load();
}

export function toggleVoiceRecording() {
  const epoch = captureActivityEpoch;
  const panel = document.getElementById('chat-panel');
  const profile = state.currentProfile, thread = state.currentThreadId;
  const input = document.getElementById('chat-input') as HTMLTextAreaElement | null;
  const inputCurrent = input ? captureChatComposerInput(input) : () => false;
  return loadVoiceModule().then(module => {
    if (
      epoch !== captureActivityEpoch
      || profile !== state.currentProfile || thread !== state.currentThreadId || !inputCurrent()
      || !panel?.isConnected
      || document.getElementById('chat-panel') !== panel
      || !panel.classList.contains('open')
    ) {
      return false;
    }
    return module.toggleVoiceRecording();
  });
}

export function toggleMessageSpeech(messageIndex: number) {
  const context = captureMessageContext(messageIndex);
  if (!context) return Promise.resolve(false);
  return loadVoiceModule().then(module => (
    isMessageContextCurrent(context)
      ? module.toggleMessageSpeech(messageIndex)
      : false
  ));
}

export function stopVoiceActivity(options?: Parameters<VoiceModule['stopVoiceActivity']>[0]) {
  captureActivityEpoch += 1;
  if (!options?.preservePlayback) playbackActivityEpoch += 1;
  return voiceModuleLoader.module?.stopVoiceActivity(options) || false;
}

export function isVoicePlaybackActive() {
  return voiceModuleLoader.module?.isVoicePlaybackActive() || false;
}

export function restoreVoicePlaybackUi() {
  return voiceModuleLoader.module?.restoreVoicePlaybackUi() || false;
}

export function maybeAutoReadAssistantMessage(messageIndex: number) {
  try {
    if (localStorage.getItem('labcharts-voice-auto-read') !== 'true') return false;
  } catch {
    return false;
  }
  const context = captureMessageContext(messageIndex);
  if (!context) return false;
  return loadVoiceModule().then(module => (
    isMessageContextCurrent(context)
      ? module.readAssistantMessage(messageIndex, { automatic: true })
      : false
  ));
}

configureChatVoiceCancellation(() => stopVoiceActivity({ preservePlayback: true }));
