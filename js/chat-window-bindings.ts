// chat-window-bindings.js — chat callback wiring

import { configureChatThreadDeps } from './chat-threads.js';
import { renderChatMessages } from './chat-render.js';
import {
  createTypewriter, getChatAbortController, isChatStreaming,
  restoreChatGenerationUI, sendChatMessage,
  setChatAbortController, stopChatGeneration,
  setSendButtonMode,
} from './chat-send.js';
import { renderSavedSummaries } from './chat-summaries.js';
import {
  getActivePersonality, updateChatHeaderTitle, updatePersonalityBar,
} from './chat-personalities.js';
import {
  loadChatHistory, saveChatHistory, waitForPendingChatHistoryWrite,
} from './chat-history.js';
import { closeChatPanel, configureChatPanel } from './chat-panel.js';
import { setChatNudge, updateChatNudge } from './chat-nudge.js';
import {
  cleanupDiscussionState, configureChatDiscussion, restoreDiscussionContinuePrompt,
} from './chat-discussion.js';
import { configureChatOnboarding } from './chat-onboarding.js';
import { stopVoiceActivity } from './voice-loader.js';
import { deleteAttachmentDraft, refreshAttachmentDraft } from './chat-images.js';

configureChatDiscussion({
  createTypewriter,
  getChatAbortController,
  renderChatMessages,
  setChatAbortController,
  setSendButtonMode,
});
configureChatOnboarding({
  closeChatPanel,
  renderChatMessages,
  sendChatMessage,
  setChatNudge,
  updateChatNudge,
});
configureChatPanel({
  isChatStreaming,
  restoreChatGenerationUI,
  restoreDiscussionContinuePrompt,
});
configureChatThreadDeps({
  cleanupDiscussionState,
  deleteAttachmentDraft,
  getActivePersonality,
  loadChatHistory,
  renderChatMessages,
  renderSavedSummaries,
  refreshAttachmentDraft,
  restoreDiscussionContinuePrompt,
  saveChatHistory,
  stopChatGeneration,
  stopVoiceActivity,
  updateChatHeaderTitle,
  updatePersonalityBar,
  waitForPendingChatHistoryWrite,
});
