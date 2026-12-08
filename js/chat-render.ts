// chat-render.js — chat transcript rendering

import { state } from './state.js';
import { renderChatTranscript, disposeChatTranscript } from './chat-transcript-component.js';
import { projectChatTranscript } from './chat-transcript-presentation.js';
import { hydrateChatRecommendationCatalog } from './chat-render-runtime.js';
import { updateChatHeaderTitle } from './chat-personalities.js';
import { updateChatInputState } from './chat-panel.js';
import { updateDiscussButton } from './chat-discussion.js';
import { disposeChatOptionalSetup } from './chat-optional-setup-component.js';
import { disposeChatProfileSetup } from './chat-profile-setup-component.js';
import { disposeChatProviderSetup } from './chat-provider-setup-component.js';
import { renderEmptyChatState } from './chat-empty-state.js';
import { renderChatCitations } from './chat-message-content.js';
import {
  captureChatScrollPosition, followChatLatest, initChatScrollControls, resetChatScrollToTop, restoreChatScrollPosition,
} from './chat-scroll.js';
import {
  expandChatRenderWindow,
  getChatRenderStart,
  resetChatRenderWindow,
  revealChatRenderIndex,
} from './chat-render-range.js';
export { _getNoDataPrompts } from './chat-empty-state.js';

/**
 * Render the collapsible "Sources" block under an assistant message.
 * Shows the excerpts the lens returned for this question — filename, score,
 * and the actual chunk text. Lets users verify what the AI was grounded on
 * (or not, if its answer drifts from the cited sources). Collapsed by
 * default so the chat stays scannable.
 */
export function _renderLensSources(chunks: unknown, sourceName?: unknown) {
  return renderChatCitations(chunks, sourceName);
}

const renderedConversations = new WeakMap<HTMLElement, {
  profile: typeof state.currentProfile; thread: typeof state.currentThreadId; count: number; latestContent: string; start: number;
}>();

export function renderChatMessages({ preserveScroll, attentionMessage, disposeLiveMessage }: {preserveScroll?:boolean; attentionMessage?: object; disposeLiveMessage?: () => void} = {}) {
  const container = document.getElementById('chat-messages');
  if (!container) { disposeLiveMessage?.(); return; }
  initChatScrollControls();
  const previous = renderedConversations.get(container);
  const sameConversation = previous?.profile === state.currentProfile && previous?.thread === state.currentThreadId;
  const position = sameConversation && preserveScroll !== false ? captureChatScrollPosition(container) : null;
  const current = { profile: state.currentProfile, thread: state.currentThreadId,
    count: state.chatHistory.length, latestContent: state.chatHistory.at(-1)?.content || '', start: 0 };
  const hasNewContent = !!previous && (current.count > previous.count
    || current.count === previous.count && current.latestContent !== previous.latestContent);
  // Dispose the service-owned reply only after capturing its visible position.
  disposeLiveMessage?.();
  const panel = document.getElementById('chat-panel');
  panel?.classList.remove('chat-onboarding-active');

  if (state.chatHistory.length === 0) {
    disposeChatTranscript();
    resetChatRenderWindow(state.currentThreadId);
    renderEmptyChatState(container, panel);
    renderedConversations.set(container, current);
    resetChatScrollToTop(container, preserveScroll === true && position ? position.top : 0);
    updateDiscussButton();
    return;
  }
  disposeChatProviderSetup();
  disposeChatProfileSetup();
  disposeChatOptionalSetup();
  const renderStart = getChatRenderStart(state.currentThreadId, state.chatHistory.length,
    position && !position.followingLatest ? previous?.start : undefined);
  current.start = renderStart;
  renderChatTranscript(container, projectChatTranscript(renderStart, attentionMessage));
  if (state.chatHistory.some(m => m.role === 'assistant' && Array.isArray(m.recSlots) && m.recSlots.length > 0)) {
    const profile = state.currentProfile;
    const thread = state.currentThreadId;
    const history = state.chatHistory;
    hydrateChatRecommendationCatalog(() => {
      if (state.currentProfile === profile && state.currentThreadId === thread && state.chatHistory === history) {
        renderChatMessages({ preserveScroll: true });
      }
    });
  }
  renderedConversations.set(container, current);
  if (position) restoreChatScrollPosition(container, position, hasNewContent);
  else followChatLatest(container, { behavior: 'auto' });
  updateDiscussButton();
  updateChatHeaderTitle();
  updateChatInputState();
}

export function showEarlierChatMessages() {
  const container = document.getElementById('chat-messages');
  if (!container || !state.currentThreadId) return false;
  const previousHeight = container.scrollHeight;
  const previousTop = container.scrollTop;
  const rendered = renderedConversations.get(container);
  const visibleStart = rendered?.profile === state.currentProfile && rendered?.thread === state.currentThreadId ? rendered.start : undefined;
  const nextStart = expandChatRenderWindow(state.currentThreadId, state.chatHistory.length, visibleStart);
  renderChatMessages({ preserveScroll: true });
  // Restore scroll position synchronously so newly prepended messages never flash at scrollTop = 0,
  // and keep focus changes from yanking the scroll container back to the top.
  container.scrollTop = previousTop + Math.max(0, container.scrollHeight - previousHeight);
  if (nextStart > 0) {
    container.querySelector<HTMLElement>('.chat-history-earlier')?.focus({ preventScroll: true });
  } else {
    const firstMsg = container.querySelector<HTMLElement>('.chat-msg');
    if (firstMsg) {
      if (!firstMsg.hasAttribute('tabindex')) firstMsg.setAttribute('tabindex', '-1');
      firstMsg.focus({ preventScroll: true });
    }
  }
  return true;
}

export function revealChatMessage(index: number) {
  if (!state.currentThreadId) return false;
  const changed = revealChatRenderIndex(state.currentThreadId, index, state.chatHistory.length);
  if (changed) renderChatMessages({ preserveScroll: true });
  return changed;
}
