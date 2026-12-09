import { getChatTurnRecovery } from './chat-turn-recovery.js';
import { normalizeChatToolActivity, type ChatToolActivity } from '../shared/chat-tool-activity.js';
import { callDirectChatWithTools } from './direct-chat-tools.js';
// chat-send.js — direct chat send, streaming, stop button, and typewriter state

import { state } from './state.js';
import type {ActiveChatGenerationUI,ChatSendOptions,ChatSendMessage,TypewriterTarget,VisionMessages,RawImageFormatter,RawVisionBuilder,RawAgentCaller,RawDirectCaller,RawSendError,EMFAssessmentOperations,RawAttachments} from '../types/chat-send.js';
import { CHAT_SYSTEM_PROMPT } from './chat-system-prompt.js';
import { trackUsage } from './schema.js';
import { showNotification } from './utils.js';
import {
  getActiveModelDisplay, getActiveModelId, getAIProvider,
  isPpqPrivateModeActive, isRoutstrPrivateModeActive, isVeniceE2EEActive, supportsAutoWebSearch, supportsWebSearch,
} from './api.js';
import { buildVisionContent, formatImageBlock } from './image-utils.js';
import {
  consumeAttachments, configureChatImages, getPendingAttachments, hasPendingAttachments,
  rememberMessageAttachments,
} from './chat-images.js';
import {
  configureChatComposer, initChatComposer, resetChatComposer,
} from './chat-composer.js';
import { autoNameThread, createNewThread } from './chat-threads.js';
import { injectLensChunks } from './lab-context-output.js';
import { canQueryLens, queryLensMulti } from './lens.js';
import { createChatLiveMessage, completeChatLiveMessage, publishChatLiveText } from './chat-live-message-component.js';
import type { ChatLiveMessageHandle } from './chat-live-message-component.js';
import { setIconButtonContent } from './chat-icons.js';
import { renderChatMessages } from './chat-render.js';
import {
  CHAT_RESPONSE_MAX_TOKENS,
  isAIResponseTruncated,
} from './chat-continuation.js';
import {
  attachLensSources, buildChatLabContext, buildChatSystemPrompt, buildMultiPersonaInstruction,
  buildPersonalityPrompt, buildTaggedChatMessages, buildWebSearchHint,
} from './chat-prompt-context.js';
import {
  getActivePersonality, getCustomPersonality, updateChatHeaderTitle,
} from './chat-personalities.js';
import { canSaveChatHistory, saveChatHistory } from './chat-history.js';
import { getChatWebSearchEnabled, isChatThreadInputBlocked } from './chat-panel.js';
import {
  getCurrentDiscussionState, sendDiscussionUserTurn, updateDiscussButton,
} from './chat-discussion.js';
import {
  detectChatSendSupplementSlots,
  getChatSendProviderAttestation,
  getChatSendRecommendationRuntime,
  isChatSendEMFRelevant,
  isChatSendProductRecsEnabled,
} from './chat-send-runtime.js';
import { maybeAutoReadAssistantMessage } from './voice-loader.js';
import {
  initChatScrollControls, notifyChatContentAdded,
} from './chat-scroll.js';
import {
  getRecommendationDisclosureState,
} from './chat-recommendation-disclosure.js';
import {
  getPendingChatMessageEditText,
  prepareChatMessageEditSend,
} from './chat-message-edit.js';
import { setChatStreamStatus } from './chat-stream-status.js';
import { callCodexAgent } from './agent-chat-backend.js';
import {
  getChatBackendDisplay, hasChatResponseBackend, isCodexChatBackend,
} from './chat-backend-selection.js';
import { getAssistantExecutionRoute } from './ai-execution-routing.js';
import { getAgentModelDisplay, getCachedAgentModelCatalog } from './agent-model-catalog.js';
import { getAgentHostAgent, getAgentHostTarget } from './agent-chat-settings.js';
import { isPersonalAgentTarget } from './agent-chat-context.js';
import { mergeAgentContextReceipts } from './agent-tool-runtime.js';
import { getDirectChatReasoningEffort } from './chat-model-preferences.js';
import {
  shouldShowChatPersonaLabel,
} from './chat-message-avatars.js';
import {
  createChatThinkingIndicator, stopChatThinkingStatus,
} from './chat-thinking-status.js';
import { configureChatRuntimeCallbacks } from './chat-runtime.js';
import { isPublicDemoMode, notifyPublicDemoBlocked } from './public-demo-mode.js';

// ═══════════════════════════════════════════════
// ABORT CONTROLLER (stop streaming)
// ═══════════════════════════════════════════════
let _chatAbortController: AbortController|null = null;
let _chatAbortProfile: string|null = null;
let chatSendRevision = 0;
let chatSavePending = false;

let _activeChatGenerationUI: ActiveChatGenerationUI|null = null;

function resetStaleChatGenerationUI() {
  if (_activeChatGenerationUI && !_activeChatGenerationUI.isCurrent()) {
    _chatAbortController?.abort();
    stopChatThinkingStatus(_activeChatGenerationUI.typingEl);
    _activeChatGenerationUI.typingEl.remove();
    _activeChatGenerationUI.dispose();
    _activeChatGenerationUI = null;
    _chatAbortController = null;
    _chatAbortProfile = null;
    setSendButtonMode(document.getElementById('chat-send-btn'), 'idle');
    setChatStreamStatus('', { busy: false });
  }
}

export function isChatStreaming() {
  resetStaleChatGenerationUI();
  return !!_chatAbortController;
}

export function getChatAbortController() {
  return _chatAbortController;
}

export function setChatAbortController(controller: AbortController|null) {
  _chatAbortController = controller;
  _chatAbortProfile = controller ? (state.currentProfile || null) : null;
}

export function stopChatGeneration() {
  _chatAbortController?.abort();
}

configureChatRuntimeCallbacks({ stopChatGeneration });

if (typeof globalThis.addEventListener === 'function') {
  globalThis.addEventListener('labcharts-profile-switched', event => {
    const nextProfile = (event as CustomEvent<{ profileId?: unknown }>).detail?.profileId;
    const targetProfile = typeof nextProfile === 'string' && nextProfile ? nextProfile : (state.currentProfile || null);
    resetStaleChatGenerationUI();
    if (_chatAbortController && _chatAbortProfile !== targetProfile) {
      chatSendRevision++;
      _chatAbortController.abort();
      _chatAbortController = null;
      _chatAbortProfile = null;
      setSendButtonMode(document.getElementById('chat-send-btn'), 'idle');
      setChatStreamStatus('', { busy: false });
    }
  });
}

// Closing the panel deliberately does not stop generation. If reopening (or
// another transcript render) displaced the live placeholder, reconnect the
// same DOM nodes and restore the Stop affordance without restarting or
// duplicating the billable request.
export function restoreChatGenerationUI() {
  if (!isChatStreaming()) return false;
  const sendBtn = (document.getElementById('chat-send-btn') as HTMLButtonElement|null);
  setSendButtonMode(sendBtn, 'streaming');

  const active = _activeChatGenerationUI;
  if (!active) return true; // Discussion rounds own their live message UI.
  if (!active.isCurrent()) return false;
  const container = (document.getElementById('chat-messages') as HTMLElement|null) || active.container;
  active.container = container;
  active.restore(container);
  if (!active.hasToolActivity() && !active.aiMsgEl?.textContent && !active.typingEl.isConnected) container.appendChild(active.typingEl);
  setChatStreamStatus(`${active.personalityName} is responding.`, { busy: true });
  notifyChatContentAdded(container);
  return true;
}

// ═══════════════════════════════════════════════
// TYPEWRITER — smooth character trickle for streaming
// ═══════════════════════════════════════════════
export function createTypewriter(el: HTMLElement, typingEl: HTMLElement, container: HTMLElement, isCurrent: ()=>unknown = () => true) {
  let target: unknown = '';
  let displayed = 0;
  let frameId: number | null = null;
  let timer: ReturnType<typeof setTimeout>|null = null;
  const schedule = (fn: () => void) => {
    if (typeof requestAnimationFrame === 'function') frameId = requestAnimationFrame(fn);
    else timer = setTimeout(fn, 16);
  };
  const cancel = () => {
    if (frameId !== null && typeof cancelAnimationFrame === 'function') { cancelAnimationFrame(frameId); frameId = null; }
    if (timer !== null) { clearTimeout(timer); timer = null; }
  };

  function tick() {
    frameId = null; timer = null;
    if (!isCurrent()) { stopChatThinkingStatus(typingEl); return; }
    if (displayed >= (target as TypewriterTarget).length) return;
    const behind = (target as TypewriterTarget).length - displayed;
    const batch = Math.max(1, Math.ceil(behind * 0.3));
    displayed = Math.min(displayed + batch, (target as TypewriterTarget).length);
    stopChatThinkingStatus(typingEl);
    if (typingEl.parentNode) typingEl.remove();
    if (!el.parentNode) container.appendChild(el);
    publishChatLiveText(el, (target as TypewriterTarget).slice(0, displayed));
    notifyChatContentAdded(container);
    if (displayed < (target as TypewriterTarget).length) schedule(tick);
  }

  return {
    update(text: unknown) {
      if (!isCurrent()) return;
      if (typeof text === 'string' && typeof target === 'string' && !text.startsWith(target.slice(0, displayed))) { displayed = 0; publishChatLiveText(el, ''); }
      target = text;
      if (globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        cancel();
        displayed = (target as TypewriterTarget).length;
        stopChatThinkingStatus(typingEl);
        if (typingEl.parentNode) typingEl.remove();
        if (!el.parentNode) container.appendChild(el);
        publishChatLiveText(el, target);
        notifyChatContentAdded(container);
        return;
      }
      if (frameId === null && timer === null) tick();
    },
    stop() {
      cancel();
      displayed = (target as TypewriterTarget).length;
      stopChatThinkingStatus(typingEl);
    },
    getTarget() {
      return typeof target === 'string' ? target : '';
    },
  };
}

// Image-attachment flow (paste/drop/picker handlers, HD-mode toggle,
// pending-queue, thumbnail generation) lives in chat-images.js.
export function updateSendButtonState() {
  const input = (document.getElementById('chat-input') as HTMLTextAreaElement|null);
  const sendBtn = (document.getElementById('chat-send-btn') as HTMLButtonElement|null);
  if (!sendBtn) return;
  const hasContent = (input && input.value.trim()) || hasPendingAttachments();
  if (input?.disabled && !_chatAbortController) {
    sendBtn.disabled = true;
    return;
  }
  sendBtn.disabled = !hasContent && !_chatAbortController;
}
configureChatImages({ updateSendButtonState });
configureChatComposer({ updateSendButtonState });
initChatComposer();
initChatScrollControls();

// ═══════════════════════════════════════════════
// SEND BUTTON STATE
// ═══════════════════════════════════════════════
export function setSendButtonMode(btn: (HTMLElement&{disabled?:boolean})|null|undefined, mode: unknown) {
  if (!btn) return;
  // Editing the latest prompt would replace the response that is currently
  // arriving. Keep the action out of sight until the active request settles,
  // including after a close/reopen cycle.
  document.querySelectorAll('.chat-edit-retry-action').forEach(action => {
    const button = action as HTMLButtonElement;
    button.hidden = mode === 'streaming';
    button.disabled = mode === 'streaming';
  });
  if (mode === 'streaming') {
    btn.disabled = false;
    setIconButtonContent(btn, 'stop');
    btn.classList.add('streaming');
    btn.setAttribute('aria-label', 'Stop generating');
    btn.title = 'Stop generating';
  } else {
    setIconButtonContent(btn, 'send');
    btn.classList.remove('streaming');
    btn.setAttribute('aria-label', 'Send message');
    btn.title = 'Send message';
    updateSendButtonState();
  }
}

// ═══════════════════════════════════════════════
// SEND MESSAGE
// ═══════════════════════════════════════════════
export async function sendChatMessage({ prepareRetry = null, retry = null, submitOnly = false }: ChatSendOptions = {}) {
  if (isPublicDemoMode()) { notifyPublicDemoBlocked('Live AI chat'); return; }
  const useCodexAgent = isCodexChatBackend();
  if (!hasChatResponseBackend()) {
    renderChatMessages(); // Re-render to show setup guide
    return;
  }
  // If currently streaming, abort and return (toggle behavior) — unless a
  // voice transcribe-and-send action explicitly requested submit-only so a
  // spoken follow-up never cancels an in-flight answer.
  if (isChatStreaming()) {
    if (submitOnly) { showNotification('Transcript added to message — send it once the current reply finishes.', 'info', 4000); return; }
    stopChatGeneration();
    return;
  }
  if (chatSavePending || isChatThreadInputBlocked()) return;
  if (useCodexAgent && !getAssistantExecutionRoute().available) {
    showNotification('The selected CLI model is unavailable. Choose an available model in chat or AI settings.', 'info');
    return;
  }

  const input = (document.getElementById('chat-input') as HTMLTextAreaElement|null);
  const sendBtn = (document.getElementById('chat-send-btn') as HTMLButtonElement|null);
  const container = (document.getElementById('chat-messages') as HTMLElement|null);
  if (!input || !sendBtn || !container) return;
  const inputValue = input.value;
  const pendingEditText = getPendingChatMessageEditText();
  const isEditedRetry = !retry && pendingEditText != null;
  const text = ((retry?.content ?? pendingEditText ?? input.value) as {trim():string}).trim();
  const hasImages = retry ? (retry.attachments as RawAttachments).length > 0 : !isEditedRetry && hasPendingAttachments();
  if (!text && !hasImages) return;
  const revision = ++chatSendRevision;
  const profile = state.currentProfile;
  let threadId = state.currentThreadId;
  let generationHistory: typeof state.chatHistory | null = null;
  const scopeIsCurrent = () => (!generationHistory || generationHistory === state.chatHistory)
    && revision === chatSendRevision
    && profile === state.currentProfile
    && threadId === state.currentThreadId
    && (!threadId || state.chatThreads.some(t => t.id === threadId));
  if (useCodexAgent && hasImages && !getAssistantExecutionRoute().inputModalities?.includes('image')) {
    showNotification('The selected CLI model does not report image support.', 'info');
    return;
  }

  // Ask before mutating the conversation or preparing any provider request.
  // The shared gate separates AI transparency from endpoint-specific route
  // confirmation or remote sensitive-data approval.
  const _msgAgentTarget = useCodexAgent ? getAgentHostTarget() : 'local';
  const _msgAgentId = useCodexAgent ? getAgentHostAgent() : '';
  const _msgProvider = useCodexAgent
    ? (isPersonalAgentTarget(_msgAgentTarget) ? 'personal-agent-gateway' : 'codex-agent')
    : getAIProvider();
  const { requestAIProcessingApproval } = await import('./cloud-ai-consent.js');
  if (!await requestAIProcessingApproval(_msgProvider, { kind: hasImages ? 'image' : 'text', agentId: _msgAgentId, targetId: _msgAgentTarget })) return;
  if (!scopeIsCurrent() || isChatThreadInputBlocked() || useCodexAgent !== isCodexChatBackend()
    || (useCodexAgent ? _msgAgentId !== getAgentHostAgent() || _msgAgentTarget !== getAgentHostTarget() : _msgProvider !== getAIProvider())) return;

  // Capture attachments before clearing (they're ephemeral)
  const attachments = retry ? retry.attachments as RawAttachments : hasImages ? [...getPendingAttachments()] : [];

  // Ensure we have a thread
  if (!state.currentThreadId) {
    createNewThread();
    if (!state.currentThreadId) return;
    threadId = state.currentThreadId;
  }
  if (!canSaveChatHistory()) return;
  const previousHistory = state.chatHistory.slice();
  if (prepareRetry && !(prepareRetry as ()=>unknown)()) return;
  const editPreparation = retry ? null : prepareChatMessageEditSend();
  if (editPreparation === false) return;

  const discussionState = text && !hasImages ? getCurrentDiscussionState() : null;

  // Auto-name thread from first user message
  const isFirstMessage = state.chatHistory.length === 0;

  // Add user message — store tiny thumbnails for display, NOT full base64
  const userMsg: ChatSendMessage = { role: 'user', content: text || '(image)' };
  if (hasImages) {
    userMsg.hasImages = true;
    userMsg.imageCount = attachments.length;
    userMsg.thumbnails = attachments.map(a => a.thumbUrl).filter(Boolean);
    rememberMessageAttachments(userMsg, attachments);
  }
  (state.chatHistory.push as (...messages:unknown[])=>number)(userMsg);
  const sendingHistory = state.chatHistory;
  generationHistory = sendingHistory;
  renderChatMessages({ preserveScroll: false });
  let saved = false;
  chatSavePending = true;
  try { saved = await saveChatHistory(); }
  finally { chatSavePending = false; }
  if (!scopeIsCurrent()) return;
  if (!saved) {
    if (state.chatHistory === sendingHistory && sendingHistory.at(-1) === userMsg) {
      sendingHistory.splice(0, sendingHistory.length, ...previousHistory);
      renderChatMessages();
      if (editPreparation) editPreparation.restore();
    }
    showNotification('Your message could not be saved, so it was not sent. Please try again.', 'error', 6000);
    return;
  }
  if (!editPreparation && !retry) {
    if (input.value === inputValue) resetChatComposer();
    consumeAttachments(attachments);
  }

  if (isFirstMessage) {
    autoNameThread(state.currentThreadId, text);
  }

  if (discussionState && !isFirstMessage) {
    await sendDiscussionUserTurn(text, discussionState);
    return;
  }

  // Show typing indicator
  const pendingPersonality = getActivePersonality();
  const typingEl = createChatThinkingIndicator({
    personalityName: pendingPersonality.name,
    personalityIcon: pendingPersonality.icon,
    agentId: _msgAgentId,
  });
  container.appendChild(typingEl);
  notifyChatContentAdded(container);

  // Switch to stop mode
  const controller = new AbortController();
  _chatAbortController = controller;
  _chatAbortProfile = profile;
  const generationUI: ActiveChatGenerationUI = {
    container,
    typingEl,
    aiMsgEl: null,
    labelEl: null,
    personalityName: getActivePersonality().name,
    isCurrent: scopeIsCurrent,
    hasToolActivity: () => toolActivity.length > 0,
    restore: next => liveMessage?.restore(next),
    dispose: () => liveMessage?.dispose(),
  };
  _activeChatGenerationUI = generationUI;
  setSendButtonMode(sendBtn, 'streaming');
  setChatStreamStatus(`${getActivePersonality().name} is responding.`, { busy: true });
  let streamOutcome = 'complete';

  let _msgModelId = useCodexAgent ? 'codex' : getActiveModelId(_msgProvider);
  let _msgModelDisplay = useCodexAgent ? getChatBackendDisplay() : getActiveModelDisplay(_msgProvider);
  const _msgReasoningEffort = useCodexAgent ? '' : getDirectChatReasoningEffort(_msgProvider, _msgModelId);
  const _msgE2EE = !useCodexAgent && ((_msgProvider === 'venice' && isVeniceE2EEActive())
    || (_msgProvider === 'ppq' && isPpqPrivateModeActive())
    || (_msgProvider === 'routstr' && isRoutstrPrivateModeActive()));
  const _msgAttestation = useCodexAgent ? null : getChatSendProviderAttestation(_msgProvider);
  const webSearchSupported = !useCodexAgent && supportsWebSearch(_msgProvider, String(_msgModelId || ''));
  const webSearchEnabled = getChatWebSearchEnabled() && webSearchSupported;
  let aiMsgEl: HTMLElement|null = null;
  let liveMessage: ChatLiveMessageHandle | null = null;
  const toolActivity: ChatToolActivity[] = [];
  let typewriter: ReturnType<typeof createTypewriter>|null = null;

  try {
    let labContext = buildChatLabContext(text);
    let _lensResultForMsg: Awaited<ReturnType<typeof queryLensMulti>> = null;
    // Tool-capable chats retrieve only when the model requests document evidence.
    // Personal gateways cannot call local tools, so retain their baseline retrieval.
    if (useCodexAgent && isPersonalAgentTarget(_msgAgentTarget) && canQueryLens()) {
      const lensResult = await queryLensMulti(text, { signal: _chatAbortController ? _chatAbortController.signal : undefined });
      if (!scopeIsCurrent()) return;
      if (lensResult) {
        labContext = injectLensChunks(labContext, lensResult);
        _lensResultForMsg = lensResult;
      }
    }
    // Every provider receives the same user-enabled baseline projection.
    // Local CLI agents can additionally use bounded tools for exact lookups,
    // navigation, and reviewable drafts.
    const { getContextSummary } = await import('./chat-context-summary.js');
    if (!scopeIsCurrent()) return;
    controller.signal.throwIfAborted();
    let contextSnapshot = getContextSummary(labContext);
    const personality = getActivePersonality();
    const currentPersonaName = personality.name;
    const personalityPrompt = buildPersonalityPrompt(personality, getCustomPersonality());
    const multiPersonaInstruction = buildMultiPersonaInstruction(state.chatHistory, currentPersonaName);
    const webHint = buildWebSearchHint({ isE2EE: _msgE2EE, webSearchEnabled, webSearchSupported });
    const systemPrompt = buildChatSystemPrompt({
      basePrompt: CHAT_SYSTEM_PROMPT,
      labContext,
      personalityPrompt,
      multiPersonaInstruction,
      webHint,
    });

    // Send last 30 messages for context — tag messages from other personas
    const apiMessages: VisionMessages = buildTaggedChatMessages(state.chatHistory, currentPersonaName);

    // Inject vision content into the last user message if images were attached
    if (attachments.length > 0 && apiMessages.length > 0) {
      const lastUserIdx = apiMessages.length - 1;
      const imageBlocks = attachments.map(att => (formatImageBlock as RawImageFormatter)(att.base64, att.mediaType, _msgProvider));
      apiMessages[lastUserIdx] = {
        role: 'user',
        content: (buildVisionContent as RawVisionBuilder)(imageBlocks, (apiMessages[lastUserIdx]!.content as string|undefined), _msgProvider)
      };
    }

    const lastAiMsg = [...state.chatHistory].reverse().find(m => m.role === 'assistant');
    const label = shouldShowChatPersonaLabel({ personalityName: personality.name }) && (!lastAiMsg || lastAiMsg.personalityName !== personality.name)
      ? `${personality.icon || ''} ${personality.name}` : null;
    liveMessage = createChatLiveMessage(container, { personalityName: personality.name, personalityIcon: personality.icon, agentId: _msgAgentId }, scopeIsCurrent, label);
    aiMsgEl = liveMessage.element;
    generationUI.aiMsgEl = aiMsgEl;

    // Typewriter: trickle buffered text at a steady rate for smooth appearance
    typewriter = createTypewriter(aiMsgEl, typingEl, container, scopeIsCurrent);

    const getStreamSignal = () => controller.signal;
    const onStream = (streamedText: string) => {
      if (scopeIsCurrent() && !controller.signal.aborted) typewriter!.update(streamedText);
      else { typewriter!.stop(); controller.abort(); }
    };
    const onToolActivity = (step: ChatToolActivity) => {
      if (!scopeIsCurrent() || controller.signal.aborted) return;
      const index = toolActivity.findIndex(old => old.id === step.id);
      if (index < 0) toolActivity.push(step); else toolActivity[index] = step;
      stopChatThinkingStatus(typingEl); typingEl.remove();
      liveMessage?.setToolActivity([...toolActivity]);
      notifyChatContentAdded(container);
    };
    const onKnowledgeResult = (result: NonNullable<Awaited<ReturnType<typeof queryLensMulti>>>) => {
      if (!scopeIsCurrent() || controller.signal.aborted) return;
      if (!_lensResultForMsg) { _lensResultForMsg = result; return; }
      const existingChunks = Array.isArray(_lensResultForMsg.chunks) ? _lensResultForMsg.chunks : [];
      const nextChunks = Array.isArray(result.chunks) ? result.chunks : [];
      const seen = new Set(existingChunks.map(chunk => `${chunk.source || ''}\u0000${chunk.text || ''}`));
      const merged = existingChunks.slice();
      for (const chunk of nextChunks) {
        const key = `${chunk.source || ''}\u0000${chunk.text || ''}`;
        if (!seen.has(key)) { seen.add(key); merged.push(chunk); }
      }
      _lensResultForMsg = {
        ..._lensResultForMsg,
        ...result,
        chunks: merged,
      };
    };
    let aiResult;
    if (useCodexAgent) {
      const currentThread = state.chatThreads.find(thread => thread.id === state.currentThreadId);
      const selectedRoute = getAssistantExecutionRoute();
      const selectedAgentModel = selectedRoute.model;
      const requestedPersona = String(state.currentChatPersonality || personality.name || '');
      const ownerPersona = typeof currentThread?.agentPersonaId === 'string' && currentThread.agentPersonaId ? currentThread.agentPersonaId : '';
      const samePersona = ownerPersona ? ownerPersona === requestedPersona : !(Array.isArray(currentThread?.discussionPersonas) && currentThread.discussionPersonas.length >= 2);
      // A native backend may pin its session model. Keep the saved transcript,
      // but start a fresh backend session when the selected model or persona changed.
      const resumeAgentThread = currentThread?.chatBackend === 'codex' && selectedAgentModel && currentThread.agentModel === selectedAgentModel
        && currentThread.agentProvider === selectedRoute.provider && currentThread.agentTarget === selectedRoute.target
        && samePersona
        ? currentThread.agentThreadId : undefined;
      // The native sender serializes historical roles without validating their values.
      aiResult = await (callCodexAgent as RawAgentCaller)({
        prompt: text || 'Respond to the attached image.',
        instructions: `${CHAT_SYSTEM_PROMPT}${personalityPrompt}${multiPersonaInstruction}`,
        labContext,
        profileId: state.currentProfile || '',
        isCurrent: scopeIsCurrent,
        target: _msgAgentTarget,
        threadId: resumeAgentThread,
        history: apiMessages.slice(0, -1).filter(message => typeof message.content === 'string').map(message => ({
          role: message.role,
          content: (message.content as string),
        })),
        images: attachments.map(attachment => ({ base64: attachment.base64, mediaType: attachment.mediaType })),
        signal: getStreamSignal(),
        onStream, onToolActivity,
        onKnowledgeResult,
      });
      if (!scopeIsCurrent()) return;
      controller.signal.throwIfAborted();
      if (currentThread) {
        currentThread.agentThreadId = aiResult.threadId;
        currentThread.chatBackend = 'codex';
        currentThread.agentModel = aiResult.model;
        currentThread.agentProvider = _msgAgentId;
        currentThread.agentTarget = _msgAgentTarget;
        if (requestedPersona) currentThread.agentPersonaId = requestedPersona;
        else delete currentThread.agentPersonaId;
      }
      const agentToolCalls = Array.isArray(aiResult.toolCalls) ? aiResult.toolCalls : [];
      contextSnapshot = mergeAgentContextReceipts(agentToolCalls, contextSnapshot);
    } else {
      aiResult = await (callDirectChatWithTools as RawDirectCaller)({
        prompt: text || 'Respond to the attached image.', labContext, profileId: profile, isCurrent: scopeIsCurrent,
        modelOverride: _msgModelId,
        system: systemPrompt,
        messages: apiMessages,
        maxTokens: CHAT_RESPONSE_MAX_TOKENS,
        signal: getStreamSignal(),
        onStream, onToolActivity,
        onKnowledgeResult,
        webSearch: webSearchEnabled,
        provider: _msgProvider,
        reasoningEffort: _msgReasoningEffort,
      });
    }
    if (!scopeIsCurrent()) return;
    controller.signal.throwIfAborted();
    if (!useCodexAgent) {
      // An intervening API reply is part of the browser transcript, but not an
      // old CLI session. The next CLI turn must rehydrate the full history.
      const currentThread = state.chatThreads.find(thread => thread.id === state.currentThreadId);
      if (currentThread) { currentThread.chatBackend = 'direct'; delete currentThread.agentPersonaId; }
    }
    if (!useCodexAgent) contextSnapshot = mergeAgentContextReceipts(aiResult.toolCalls, contextSnapshot);
    if (useCodexAgent && 'model' in aiResult && aiResult.model) {
      _msgModelId = ((aiResult as Awaited<ReturnType<typeof callCodexAgent>>)).model;
      _msgModelDisplay = getAgentModelDisplay(((aiResult as Awaited<ReturnType<typeof callCodexAgent>>)).model, getCachedAgentModelCatalog(_msgAgentId || getAgentHostAgent(), _msgAgentTarget));
    }
    const fullText = aiResult.text;
    const usage = (aiResult.usage as {inputTokens?:number;outputTokens?:number}|undefined);
    const responseTruncated = (isAIResponseTruncated as (result:{truncated?:unknown;finishReason?:unknown})=>ReturnType<typeof isAIResponseTruncated>)(aiResult);

    typewriter.stop();
    stopChatThinkingStatus(typingEl);
    typingEl.remove();

    // Build assistant message object with context snapshot
    const assistantMsg: ChatSendMessage = { role: 'assistant', content: fullText, context: contextSnapshot, personalityName: personality.name, personalityIcon: personality.icon, provider: _msgProvider, agentId: _msgAgentId, modelId: _msgModelId, modelDisplay: _msgModelDisplay };
    assistantMsg.toolActivity = normalizeChatToolActivity(toolActivity);
    if (Array.isArray(aiResult.drafts) && aiResult.drafts.length) assistantMsg.agentDrafts = aiResult.drafts;
    if (responseTruncated) {
      assistantMsg.truncated = true;
      assistantMsg.finishReason = aiResult.finishReason || 'length';
    }
    const directRes = useCodexAgent ? null : aiResult as { webCitations?: unknown[]; webSearchExecuted?: boolean };
    if (directRes?.webCitations?.length) assistantMsg.webSources = directRes.webCitations;
    if (directRes?.webCitations?.length
      || (useCodexAgent && (aiResult as Awaited<ReturnType<typeof callCodexAgent>>).webSearches?.length)
      || (directRes?.webSearchExecuted && !supportsAutoWebSearch(_msgProvider, String(_msgModelId || '')))) {
      assistantMsg.webSearch = true;
    }
    if (_msgE2EE) { assistantMsg.e2ee = true; assistantMsg.attestation = getChatSendProviderAttestation(_msgProvider) || _msgAttestation || null; }
    attachLensSources(assistantMsg, _lensResultForMsg);
    if (usage && (usage.inputTokens || usage.outputTokens)) {
      assistantMsg.usage = { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens };
      if (!useCodexAgent) trackUsage(_msgProvider, _msgModelId, usage.inputTokens, usage.outputTokens);
    }
    (state.chatHistory.push as (...messages:unknown[])=>number)(assistantMsg);

    // Detect supplement slots synchronously when catalog is already warm so
    // cold-start catalog fetches never block saving, rendering, or restoring Send.
    const recommendationRuntime = getChatSendRecommendationRuntime();
    const _recSlots = (detectChatSendSupplementSlots as (...args:Parameters<typeof detectChatSendSupplementSlots>)=>unknown[])(fullText);
    if (_recSlots.length) {
      const disclosure = getRecommendationDisclosureState(state.chatHistory, _recSlots, assistantMsg);
      assistantMsg.recSlots = _recSlots;
      assistantMsg.recOpen = disclosure.open;
      assistantMsg.recNew = disclosure.isNew;
    }

    // EMF hint with profile-level 30-day cooldown. Fires only when (a) EMF is
    // explicitly on the user's mind in this turn AND (b) they haven't already
    // explored EMF (no fresh assessment) AND (c) we haven't surfaced this hint
    // for this profile in the last 30 days AND (d) the hint actually rendered
    // to the DOM (so a stop-mid-stream doesn't burn the cooldown).
    (function maybeInjectEMFHint() {
      try {
        const userText = state.chatHistory[state.chatHistory.length - 2]?.content || '';
        const turnText = `${userText}\n${fullText}`;
        if (!isChatSendEMFRelevant(turnText)) return;
        const assessments = (state.importedData as {emfAssessment?:{assessments?:EMFAssessmentOperations[]}|null}|null|undefined)?.emfAssessment?.assessments || [];
        if (assessments.length) {
          const latest = assessments.reduce((a, b) => (a.date > b.date ? a : b));
          const ageDays = (Date.now() - new Date(latest.date + 'T00:00:00').getTime()) / 86400000;
          if (ageDays < 120) return;
        }
        const profileId = state.currentProfile || 'default';
        const flagKey = `labcharts-emf-hint-last-${profileId}`;
        const lastShown = parseInt(localStorage.getItem(flagKey) || '0', 10);
        const COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000;
        if (lastShown && (Date.now() - lastShown) < COOLDOWN_MS) return;
        if (!aiMsgEl?.isConnected) return;
        assistantMsg.emfHint = true;
        completeChatLiveMessage(aiMsgEl, assistantMsg as (typeof state.chatHistory)[number]);
        if (aiMsgEl.querySelector('.chat-emf-hint')) localStorage.setItem(flagKey, String(Date.now()));
        else delete assistantMsg.emfHint;
      } catch {}
    })();

    completeChatLiveMessage(aiMsgEl, assistantMsg as (typeof state.chatHistory)[number]);
    await saveChatHistory();
    if (!scopeIsCurrent()) return;
    renderChatMessages({ preserveScroll: true, attentionMessage: assistantMsg, disposeLiveMessage: liveMessage.dispose });
    const msgIndex = state.chatHistory.length - 1;
    if (recommendationRuntime && isChatSendProductRecsEnabled()) {
      const messageHistory = state.chatHistory;
      const messageBelongsToActiveThread = () =>
        profile === state.currentProfile
        && threadId === state.currentThreadId
        && (!threadId || state.chatThreads.some(t => t.id === threadId))
        && state.chatHistory === messageHistory
        && messageHistory[msgIndex] === assistantMsg;
      void recommendationRuntime.loadCatalog().then(async () => {
        if (!messageBelongsToActiveThread()) return;
        if (!(Array.isArray(assistantMsg.recSlots) && assistantMsg.recSlots.length)) {
          const lateSlots = (detectChatSendSupplementSlots as (...args:Parameters<typeof detectChatSendSupplementSlots>)=>unknown[])(fullText);
          if (!lateSlots.length) return;
          const disclosure = getRecommendationDisclosureState(messageHistory, lateSlots, assistantMsg);
          assistantMsg.recSlots = lateSlots;
          assistantMsg.recOpen = disclosure.open;
          assistantMsg.recNew = disclosure.isNew;
          await saveChatHistory();
          if (!messageBelongsToActiveThread()) return;
        }
        // Only re-render immediately if no newer send is actively streaming in the DOM;
        // otherwise the persisted recSlots render automatically when that turn finishes.
        if (scopeIsCurrent()) {
          renderChatMessages({ preserveScroll: true, attentionMessage: assistantMsg });
        }
      }).catch(() => {});
    }

    notifyChatContentAdded(container);
    void maybeAutoReadAssistantMessage(msgIndex);
  } catch (err) {
    if (!scopeIsCurrent()) return;
    const error = err as RawSendError;
    stopChatThinkingStatus(typingEl);
    if (typingEl.parentNode) typingEl.remove();

    const recovery = getChatTurnRecovery(err);
    if (recovery) {
      streamOutcome = recovery.stopped ? 'stopped' : 'failed';
      (state.chatHistory.push as (...messages: unknown[]) => number)({
        role: 'assistant', ...recovery,
        ...(toolActivity.length ? { toolActivity: normalizeChatToolActivity(toolActivity) } : {}),
        personalityName: pendingPersonality.name, personalityIcon: pendingPersonality.icon,
        provider: _msgProvider, agentId: _msgAgentId, modelId: _msgModelId, modelDisplay: _msgModelDisplay,
      });
      await saveChatHistory();
      if (scopeIsCurrent()) renderChatMessages({ preserveScroll: true, ...(liveMessage ? { disposeLiveMessage: liveMessage.dispose } : {}) });
      return;
    }

    // Abort: save partial streamed text as a normal message
    if (error.name === 'AbortError') {
      streamOutcome = 'stopped';
      typewriter?.stop();
      // Prefer full received typewriter target so buffered tokens aren't lost on Stop
      const partialText = (typewriter?.getTarget() || liveMessage?.getText() || '').trim();
      if ((partialText || toolActivity.length) && aiMsgEl) {
        (state.chatHistory.push as (...messages:unknown[])=>number)({ role: 'assistant', content: partialText || 'Response stopped.', ...(toolActivity.length ? { toolActivity: normalizeChatToolActivity(toolActivity) } : {}), personalityName: pendingPersonality.name, personalityIcon: pendingPersonality.icon, provider: _msgProvider, agentId: _msgAgentId, modelId: _msgModelId, modelDisplay: _msgModelDisplay, stopped: true });
        await saveChatHistory();
        if (!scopeIsCurrent()) return;
        renderChatMessages({ preserveScroll: true, ...(liveMessage ? { disposeLiveMessage: liveMessage.dispose } : {}) });
      }
    } else {
      streamOutcome = 'failed';
      if (!error?._modalShown) {
        // Skip inline error rendering when a modal already surfaced the
        // condition (e.g., OpenRouter 402 → showInsufficientBalanceDialog),
        // to avoid double-notifying the user.
        const technicalMessage = error.message || 'AI request failed';
        const agentRestartRequired = error?.code === 'agent_host_upgrade_required';
        const errorMessage = agentRestartRequired
          ? technicalMessage
          : 'I couldn\'t complete this response. Check your provider connection and try again.';
        (state.chatHistory.push as (...messages:unknown[])=>number)({
          role: 'assistant',
          content: errorMessage,
          ...(toolActivity.length ? { toolActivity: normalizeChatToolActivity(toolActivity) } : {}),
          error: true,
          errorDetail: technicalMessage,
          personalityName: pendingPersonality.name,
          personalityIcon: pendingPersonality.icon,
          provider: _msgProvider,
          agentId: _msgAgentId,
          modelId: _msgModelId,
          modelDisplay: _msgModelDisplay,
        });
        await saveChatHistory();
        if (!scopeIsCurrent()) return;
        renderChatMessages({ preserveScroll: true, ...(liveMessage ? { disposeLiveMessage: liveMessage.dispose } : {}) });
        console.warn('[chat] AI request failed', technicalMessage);
        showNotification(agentRestartRequired
          ? technicalMessage
          : 'AI response failed. Check your provider connection and try again.', 'error', 10000);
      }
    }
  } finally {
    typewriter?.stop();
    stopChatThinkingStatus(typingEl);
    typingEl.remove();
    liveMessage?.dispose();
    if (_activeChatGenerationUI === generationUI) {
      _chatAbortController = null;
      _chatAbortProfile = null;
      _activeChatGenerationUI = null;
      setSendButtonMode(sendBtn, 'idle');
      updateDiscussButton();
      updateChatHeaderTitle();
      notifyChatContentAdded(container);
      setChatStreamStatus(
        !scopeIsCurrent() ? '' : streamOutcome === 'complete' ? 'Response complete.'
          : streamOutcome === 'stopped' ? 'Response stopped. Retry is available.'
            : 'Response failed. Retry is available.',
        { busy: false },
      );
    }
  }
}

export function handleChatKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Enter' && !event.shiftKey) {
    if (globalThis.matchMedia?.('(pointer: coarse)').matches) return;
    event.preventDefault();
    if (isChatStreaming()) return;
    sendChatMessage();
  }
}
