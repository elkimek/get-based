import { parseAgentDataPatch } from '../shared/agent-data-contract.js';
import { captureChatControlAuthorization } from './chat-control-settings.js';
import { releaseKnowledgeImportFiles } from './knowledge-file-inputs.js';
// chat-actions.js — message action bar rendering and handlers

import { state } from './state.js';
import { configureChatSpeechAction } from './chat-speech-component.js';
import { escapeHTML, showNotification } from './utils.js';
import { renderChatMessageActions, ensureChatMessageActions } from './chat-message-actions-component.js';
import { captureChatMessageCopyFeedback, isChatMessageActionCurrent, toggleOwnedChatMessageContext } from './chat-message-actions-view.js';
import { saveChatHistory } from './chat-history.js';
import {
  CHAT_MESSAGE_ACTION_ATTR,
  CHAT_MESSAGE_ACTION_SELECTOR,
  CHAT_MESSAGE_INDEX_ATTR,
  chatMessageActionAttrs,
} from './chat-message-action-attrs.js';
import { getChatRegenerateCallbacks, isChatRuntimeStreaming } from './chat-runtime.js';
import { openEMFAssessmentEditor } from './emf-runtime.js';
import { getMessageAttachments } from './chat-images.js';
import { stopKnowledgeImport, subscribeKnowledgeImports } from './knowledge-import-jobs.js';
import { normalizeAgentContextProposal } from '../shared/agent-tool-contract.js';
import { normalizeAgentDataProposal } from '../shared/agent-data-contract.js';
import { chatDataPatchAllowed, CHAT_NATIVE_UI_NOTICE } from '../shared/chat-control-policy.js';
import { applyAgentDraft, undoAgentDraft } from './agent-drafts.js';
import { agentContextCardModel, projectContextChanges } from './agent-context-fields.js';
import { draftNavigationTarget } from './agent-draft-presentation.js';
import { navigateFromAgent, revealDashboardFromChat } from './agent-tool-bindings.js';
import { isLegacyAgentDraft, prepareLegacyAgentDraftReview } from './agent-draft-upgrade.js';
import { claimAgentDraft } from './agent-draft-claims.js';
import { getAIOutputAttribution } from './cli-agent-brand-assets.js';

// Configuration snapshots remain opaque; private calls describe the original
// consumed callback operation and retain raw results/errors and method receivers.
type ActionTargetRead = { closest?: (selector: string) => HTMLElement | null };
const chatMessageActionDeps: Record<string, unknown> = {
  closeSummaryModal: (() => {}),
  continueDiscussion: (() => {}),
  copySummary: (() => {}),
  deleteSavedSummary: (() => {}),
  downloadSummary: (() => {}),
  endDiscussion: (() => {}),
  editUserMessage: (() => {}),
  forkMessage: (() => {}),
  jumpToSearchResult: (() => {}),
  openEMFAssessmentEditor,
  openImageLightbox: (() => {}),
  pauseDiscussion: (() => {}),
  printSummary: (() => {}),
  cancelMessageEdit: (() => {}),
  removeImageAttachment: (() => {}),
  resumeDiscussion: (() => {}),
  retryDiscussionParticipant: (() => {}),
  showEarlierMessages: (() => {}),
  submitMessageEdit: (() => {}),
  switchThread: (() => {}),
  startDiscussionFromPicker: (() => {}),
  toggleMessageSpeech: (() => {}),
  viewSavedSummary: (() => {}),
  renderChatMessages: (() => {}),
};

export function configureChatMessageActionDeps(deps: unknown = {}) {
  const previous = { ...chatMessageActionDeps };
  for (const name of Object.keys(chatMessageActionDeps)) {
    const candidate = (deps as Record<string, unknown>)[name];
    if (typeof candidate === 'function') {
      (chatMessageActionDeps)[name] = candidate;
    }
  }
  return previous;
}

let chatMessageDelegatesInstalled = false;
export { chatMessageActionAttrs } from './chat-message-action-attrs.js';

function closestChatMessageAction(target: ActionTargetRead | null | undefined) {
  return (
    target && typeof target.closest === 'function'
      ? target.closest(CHAT_MESSAGE_ACTION_SELECTOR)
      : null
  );
}

function readMessageIndex(actionEl: HTMLElement) {
  const raw = actionEl.getAttribute(CHAT_MESSAGE_INDEX_ATTR);
  const index = raw == null ? NaN : Number(raw);
  return Number.isInteger(index) ? index : null;
}

function containChatMessageEvent(event: Event) {
  event.stopPropagation();
  if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
}

/** Context is an unvalidated extension; this view describes the existing display reader.
 * @typedef {Array<{ label: unknown, detail?: unknown }>} ChatContextDisplay
 */
const pendingDraftActions = new WeakSet<object>();
subscribeKnowledgeImports(() => { (chatMessageActionDeps.renderChatMessages as (...args: unknown[]) => unknown)(); });
async function checkSavedAgentDraft(_actionEl: HTMLElement) {
  showNotification(CHAT_NATIVE_UI_NOTICE, 'info');
  return true;
}

async function updateAgentDraftById(index: number | null, draftId: string, apply: boolean, quiet = false): Promise<'ok' | 'skipped' | 'failed'> {
  const message = index == null ? null : state.chatHistory[index];
  const draft = message?.agentDrafts?.find(item => item.id === draftId);
  if (!draft || draft.status !== 'pending' || pendingDraftActions.has(draft)) return 'skipped';
  if (apply) { try { captureChatControlAuthorization(draft.id).assert(); } catch (error) { if (!quiet) showNotification((error as Error).message, 'info'); return 'failed'; } }
  pendingDraftActions.add(draft);
  const profile = state.currentProfile;
  const thread = state.currentThreadId;
  const history = state.chatHistory;
  const isCurrent = () => profile === state.currentProfile && thread === state.currentThreadId && history === state.chatHistory
    && state.chatThreads.some(item => item.id === thread)
    && history.includes(message!) && message!.agentDrafts?.some(item => item === draft) === true;
  const refresh = () => { if (isCurrent()) (chatMessageActionDeps.renderChatMessages as (...args: unknown[]) => unknown)(); };
  let claimAttempted = false;
  let mutationStarted = false;
  let mutationCompleted = false;
  try {
    if (!isCurrent()) return 'skipped';
    const fileProposal=draft.kind==='data'?normalizeAgentDataProposal(draft.payload):null;
    if (apply && fileProposal && !chatDataPatchAllowed(fileProposal.resource, fileProposal.operation, parseAgentDataPatch(fileProposal.patch))) throw Object.assign(new Error(CHAT_NATIVE_UI_NOTICE), { noChangeApplied: true });
    if (apply && isLegacyAgentDraft(draft)) {
      const original = history.slice(0, index!).findLast(item => item.role === 'user' && !item.auto && !item.hidden && !item.discussionPersonaId);
      const replacements = await prepareLegacyAgentDraftReview(draft, original?.content || '');
      if (!isCurrent() || draft.status !== 'pending') return 'skipped';
      const previous = message!.agentDrafts!;
      draft.status = 'superseded'; previous.push(...replacements); refresh();
      try {
        if (!await saveChatHistory()) throw new Error('Could not save the refreshed proposal. Nothing was applied.');
      } catch (error) {
        const ids = new Set<string>(replacements.map(item => item.id));
        for (let offset = previous.length - 1; offset >= 0; offset--) if (ids.has(previous[offset]!.id)) previous.splice(offset, 1);
        draft.status = 'pending'; throw error;
      }
      if (!quiet && isCurrent()) showNotification('Review the refreshed proposal before applying it. Nothing was changed.', 'info');
      return 'ok';
    }
    // Save the still-pending proposal before taking an irreversible claim.
    // The in-memory guard rejects duplicate clicks during this preparatory save.
    // A failure or navigation here leaves no persisted in-flight status.
    if (!apply) {draft.status = 'discarded';if(fileProposal?.resource==='knowledgeImports'){try{releaseKnowledgeImportFiles(fileProposal);}catch{/* No selected source belongs to this invalid proposal. */}}}
    refresh();
    if (!await saveChatHistory()) throw new Error('Could not save the proposal status. No change was applied.');
    if (!isCurrent()) return 'skipped';
    // Saving also retires older overlapping proposals, including stale controls.
    if (apply && ['superseded'].includes(draft.status)) return 'skipped';
    if (!apply) {
      if (!quiet) showNotification('Proposed change discarded', 'info');
      return 'ok';
    }
    if (draft.kind === 'context' && typeof document !== 'undefined') {
      const ctxProposal = normalizeAgentContextProposal(draft.payload);
      if (ctxProposal && document.querySelector('[data-context-form-view]')?.getAttribute('data-context-form-view') === ctxProposal.card) {
        const editor = await import('./context-lifestyle-form-view.js');
        if (editor?.hasLifestyleFormDraft(ctxProposal.card)) {
          throw Object.assign(new Error('Save or close the open context editor before applying this proposal.'), { retryablePrecondition: true });
        }
      }
    }
    if (!isCurrent()) return 'skipped';
    draft.status = 'applying';
    refresh();
    claimAttempted = true;
    await claimAgentDraft(profile as string, draftId);
    if (!isCurrent()) { draft.status = 'failed'; return 'failed'; }
    mutationStarted = true;
    const notice = await applyAgentDraft({ ...draft, status: 'pending' }, () => isCurrent() && draft.status === 'applying');
    mutationCompleted = true;
    draft.status = 'applied';
    draft.appliedAt = new Date().toISOString();
    // The origin retains its durable claim if the user navigated away. Never
    // save the captured proposal into a different active conversation.
    if (!isCurrent()) return 'ok';
    if (!await saveChatHistory()) throw new Error('The change was saved, but its conversation status could not be saved. Check your data before making another proposal.');
    if (!quiet && isCurrent()) showNotification(notice, 'success');
    return 'ok';
  } catch (error) {
    const contextConflict = error instanceof Error && 'noChangeApplied' in error && error.noChangeApplied === true;
    const retryablePrecondition = !mutationStarted && error instanceof Error && 'retryablePrecondition' in error && error.retryablePrecondition === true;
    // Mutators can fail after a partial commit. Keep ambiguous outcomes out of
    // the retry path; the durable applying claim provides the same protection.
    draft.status = error instanceof Error && 'cancelledBeforeSave' in error && error.cancelledBeforeSave === true ? 'discarded' : retryablePrecondition ? 'pending' : contextConflict ? 'conflict' : mutationCompleted ? 'applied' : claimAttempted ? 'failed' : 'pending';
    if (!retryablePrecondition && (contextConflict || claimAttempted || mutationCompleted) && isCurrent()) {
      try { await saveChatHistory(); } catch { /* The durable claim still prevents another apply. */ }
    }
    if (!quiet && isCurrent()) {
      showNotification(mutationStarted && !contextConflict
        ? 'Check your data before trying this change again. The proposal could not be fully confirmed.'
        : error instanceof Error ? error.message : 'The proposal status could not be saved.', 'error');
    }
    return 'failed';
  } finally {
    pendingDraftActions.delete(draft);
    refresh();
  }
}

async function updateAgentDraft(actionEl: HTMLElement, apply: boolean) {
  const index = readMessageIndex(actionEl);
  const draftId = actionEl.dataset.chatMessageDraftId || '';
  return (await updateAgentDraftById(index, draftId, apply)) !== 'skipped';
}

const pendingBatchMessages = new WeakSet<object>();
async function updateAllAgentDrafts(actionEl: HTMLElement, apply: boolean) {
  const index = readMessageIndex(actionEl);
  const message = index == null ? null : state.chatHistory[index];
  if (!message || !Array.isArray(message.agentDrafts) || pendingBatchMessages.has(message)) return false;
  const profile = state.currentProfile;
  const thread = state.currentThreadId;
  const history = state.chatHistory;
  const isCurrent = () => profile === state.currentProfile && thread === state.currentThreadId && history === state.chatHistory
    && state.chatThreads.some(item => item.id === thread) && history.includes(message);
  const targets = message.agentDrafts.filter(draft => {
    if (!draft || draft.status !== 'pending' || !draft.id || isLegacyAgentDraft(draft)) return false;
    if (draft.kind === 'data') {
      const proposal = normalizeAgentDataProposal(draft.payload);
      if (proposal && !chatDataPatchAllowed(proposal.resource, proposal.operation, parseAgentDataPatch(proposal.patch))) return false;
    }
    return true;
  });
  if (!targets.length) return false;
  if (apply) {
    try { captureChatControlAuthorization(targets[0]!.id).assert(); }
    catch (error) { showNotification((error as Error).message, 'info'); return true; }
  }
  pendingBatchMessages.add(message);
  let succeeded = 0, failed = 0;
  try {
    let appliedContextCards = 0;
    for (const draft of targets) {
      if (!isCurrent()) break;
      if (draft.status !== 'pending') continue;
      const outcome = await updateAgentDraftById(index, draft.id, apply, true);
      if (outcome === 'ok') {
        succeeded++;
        if (apply && draft.kind === 'context') appliedContextCards++;
      } else if (outcome === 'failed') failed++;
    }
    if (isCurrent() && (succeeded || failed)) {
      if (apply) {
        showNotification(failed
          ? `Applied ${succeeded} of ${succeeded + failed} proposed changes (${failed} need review).`
          : `Applied ${succeeded} ${succeeded === 1 ? 'proposed change' : 'proposed changes'}.`, failed ? 'error' : 'success');
        if (appliedContextCards >= 2 && typeof document !== 'undefined') {
          // Reveal the Profile Context cards on the left-hand Dashboard so the
          // user sees their newly saved cards fill in live and learns where they live.
          try { sessionStorage.setItem('welcome-details-open', '1'); } catch {}
          const revealed = revealDashboardFromChat(isCurrent);
          if (revealed.changed && isCurrent()) {
            requestAnimationFrame(() => {
              const section = document.querySelector('#main-content [data-context-cards-view], #main-content .context-cards-grid');
              if (section instanceof HTMLElement && typeof section.scrollIntoView === 'function') {
                section.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
              }
            });
          }
        }
      } else {
        showNotification(`Discarded ${succeeded} ${succeeded === 1 ? 'proposed change' : 'proposed changes'}.`, 'info');
      }
    }
  } finally {
    pendingBatchMessages.delete(message);
    if (isCurrent()) (chatMessageActionDeps.renderChatMessages as (...args: unknown[]) => unknown)();
  }
  return true;
}

async function undoAgentDraftAction(actionEl: HTMLElement) {
  const index = readMessageIndex(actionEl);
  const draftId = actionEl.dataset.chatMessageDraftId || '';
  const message = index == null ? null : state.chatHistory[index];
  const draft = message?.agentDrafts?.find(item => item.id === draftId);
  if (!draft || draft.status !== 'applied' || pendingDraftActions.has(draft)) return false;
  pendingDraftActions.add(draft);
  const profile = state.currentProfile;
  const thread = state.currentThreadId;
  const history = state.chatHistory;
  const isCurrent = () => profile === state.currentProfile && thread === state.currentThreadId && history === state.chatHistory
    && state.chatThreads.some(item => item.id === thread)
    && history.includes(message!) && message!.agentDrafts?.some(item => item === draft) === true;
  const refresh = () => { if (isCurrent()) (chatMessageActionDeps.renderChatMessages as (...args: unknown[]) => unknown)(); };
  try {
    const notice = await undoAgentDraft(draft, isCurrent);
    draft.status = 'undone';
    if (!isCurrent()) return true;
    if (!await saveChatHistory()) {
      showNotification('The change was undone, but its conversation status could not be saved.', 'info');
      return true;
    }
    if (isCurrent()) showNotification(notice, 'info');
  } catch (error) {
    if (isCurrent()) showNotification(error instanceof Error ? error.message : 'Could not undo this change.', 'error');
  } finally {
    pendingDraftActions.delete(draft);
    refresh();
  }
  return true;
}

async function omitContextDraftChange(actionEl: HTMLElement) {
  const index = readMessageIndex(actionEl);
  const draftId = actionEl.dataset.chatMessageDraftId || '';
  const rawChangeIndex = actionEl.dataset.chatChangeIndex;
  const changeIndex = rawChangeIndex == null ? NaN : Number(rawChangeIndex);
  const message = index == null ? null : state.chatHistory[index];
  const draft = message?.agentDrafts?.find(item => item.id === draftId);
  if (!draft || draft.kind !== 'context' || draft.status !== 'pending' || pendingDraftActions.has(draft) || !Number.isInteger(changeIndex)) return false;
  const proposal = normalizeAgentContextProposal(draft.payload);
  if (!proposal || proposal.changes.length < 2 || changeIndex < 0 || changeIndex >= proposal.changes.length) return false;
  const remaining = proposal.changes.filter((_, offset) => offset !== changeIndex);
  const nextProposal = normalizeAgentContextProposal({ ...proposal, changes: remaining });
  if (!nextProposal) return false;
  let nextSummary: string;
  try {
    const rows = projectContextChanges(nextProposal.card, JSON.parse(nextProposal.baseline), nextProposal.changes);
    nextSummary = `Update ${agentContextCardModel(nextProposal.card).title}: ${rows.map(row => row.label).join(', ')}`;
  } catch {
    return false;
  }
  pendingDraftActions.add(draft);
  const profile = state.currentProfile;
  const thread = state.currentThreadId;
  const history = state.chatHistory;
  const isCurrent = () => profile === state.currentProfile && thread === state.currentThreadId && history === state.chatHistory
    && state.chatThreads.some(item => item.id === thread)
    && history.includes(message!) && message!.agentDrafts?.some(item => item === draft) === true;
  const previousPayload = draft.payload;
  const previousSummary = draft.summary;
  try {
    draft.payload = nextProposal as typeof draft.payload;
    draft.summary = nextSummary;
    if (!await saveChatHistory()) throw new Error('Could not update the proposal.');
  } catch (error) {
    draft.payload = previousPayload;
    if (previousSummary === undefined) delete draft.summary;
    else draft.summary = previousSummary;
    if (isCurrent()) showNotification(error instanceof Error ? error.message : 'Could not update the proposal.', 'error');
  } finally {
    pendingDraftActions.delete(draft);
    if (isCurrent()) (chatMessageActionDeps.renderChatMessages as (...args: unknown[]) => unknown)();
  }
  return true;
}

async function openDraftDestination(actionEl: HTMLElement) {
  const index = readMessageIndex(actionEl);
  const draftId = actionEl.dataset.chatMessageDraftId || '';
  const message = index == null ? null : state.chatHistory[index];
  const draft = message?.agentDrafts?.find(item => item.id === draftId);
  const target = draftNavigationTarget(draft);
  if (!target) return false;
  const profile = state.currentProfile;
  const thread = state.currentThreadId;
  const isCurrent = () => profile === state.currentProfile && thread === state.currentThreadId;
  try {
    const result = await navigateFromAgent({ view: target.view, marker: target.marker || '', ...(target.card ? { card: target.card } : {}) }, isCurrent);
    if (isCurrent() && !result.changed && 'reason' in result && result.reason) {
      showNotification(String(result.reason), 'info');
    }
  } catch {
    if (isCurrent()) showNotification('Could not open this view right now.', 'info');
  }
  return true;
}

function runChatMessageAction(actionEl: HTMLElement, event: Event) {
  if (!isChatMessageActionCurrent(actionEl)) ensureChatMessageActions();
  if (!isChatMessageActionCurrent(actionEl)) return false;
  const action = actionEl.getAttribute(CHAT_MESSAGE_ACTION_ATTR);

  if (action === 'contain-click') {
    containChatMessageEvent(event);
    return true;
  }

  if (action === 'apply-app-control' || action === 'discard-app-control' || action === 'undo-app-control') {
    if (!actionEl.closest('[data-chat-message-actions-view]')) return false;
    const index = readMessageIndex(actionEl), id = actionEl.dataset.chatControlId;
    if (index == null || !id) return false;
    const current = () => isChatMessageActionCurrent(actionEl);
    void import('./chat-app-controls.js').then(module => {
      if (!current()) return;
      return module.handleChatAppControl(index, id, action === 'apply-app-control' ? 'apply' : action === 'undo-app-control' ? 'undo' : 'discard',
        () => (chatMessageActionDeps.renderChatMessages as () => void)());
    }).catch(() => showNotification('The app control could not be opened. Check Display settings.', 'error'));
  } else if (action === 'regenerate-last-message') {
    regenerateLastMessage();
  } else if (action === 'continue-truncated') {
    if (isChatRuntimeStreaming()) return false;
    const callbacks = getChatRegenerateCallbacks();
    if (!callbacks) return false;
    void callbacks.sendChatMessage({ retry: { content: 'Continue', attachments: [] } });
  } else if (action === 'copy-message') {
    const index = readMessageIndex(actionEl);
    if (index == null) return false;
    copyMessage(index);
  } else if (action === 'edit-user-message') {
    const index = readMessageIndex(actionEl);
    if (index == null) return false;
    (chatMessageActionDeps.editUserMessage as (...args: unknown[]) => unknown)(index);
  } else if (action === 'fork-message') {
    const index = readMessageIndex(actionEl);
    if (index == null) return false;
    void (chatMessageActionDeps.forkMessage as (...args: unknown[]) => unknown)(index);
  } else if (action === 'cancel-message-edit') {
    (chatMessageActionDeps.cancelMessageEdit as (...args: unknown[]) => unknown)();
  } else if (action === 'submit-message-edit') {
    void (chatMessageActionDeps.submitMessageEdit as (...args: unknown[]) => unknown)();
  } else if (action === 'switch-fork-source') {
    const threadId = actionEl.dataset.chatMessageThreadId || '';
    if (!threadId) return false;
    void (chatMessageActionDeps.switchThread as (...args: unknown[]) => unknown)(threadId);
  } else if (action === 'toggle-context-details') {
    const index = readMessageIndex(actionEl);
    if (index == null) return false;
    toggleContextDetails(index);
  } else if (action === 'toggle-message-speech') {
    const index = readMessageIndex(actionEl);
    if (index == null) return false;
    void (chatMessageActionDeps.toggleMessageSpeech as (...args: unknown[]) => unknown)(index);
  } else if (action === 'remove-image-attachment') {
    const index = readMessageIndex(actionEl);
    if (index == null) return false;
    (chatMessageActionDeps.removeImageAttachment as (...args: unknown[]) => unknown)(index);
  } else if (action === 'open-image-lightbox') {
    const src = actionEl instanceof HTMLImageElement ? actionEl.src : actionEl.dataset.chatMessageSrc;
    if (!src) return false;
    (chatMessageActionDeps.openImageLightbox as (...args: unknown[]) => unknown)(src);
  } else if (action === 'open-emf-assessment') {
    void (chatMessageActionDeps.openEMFAssessmentEditor as (...args: unknown[]) => unknown)();
  } else if (action === 'open-conversation-result') {
    if (!(actionEl instanceof HTMLAnchorElement) || !actionEl.closest('#chat-messages')) return false;
    void import('./conversation-search.js').then(owner => owner.openConversationSearchLink(actionEl.getAttribute('href') || '')).catch(() => showNotification('This conversation source could not be opened. Search again.', 'info'));
  } else if (action === 'jump-search-result') {
    const index = readMessageIndex(actionEl);
    const threadId = actionEl.dataset.chatMessageThreadId || '';
    if (!threadId || index == null) return false;
    void (chatMessageActionDeps.jumpToSearchResult as (...args: unknown[]) => unknown)(threadId, index, actionEl.dataset.chatMessagePrefix || '');
  } else if (action === 'view-summary') {
    const id = actionEl.dataset.chatMessageSummaryId || '';
    if (!id) return false;
    (chatMessageActionDeps.viewSavedSummary as (...args: unknown[]) => unknown)(id);
  } else if (action === 'close-summary') {
    (chatMessageActionDeps.closeSummaryModal as (...args: unknown[]) => unknown)();
  } else if (action === 'copy-summary') {
    (chatMessageActionDeps.copySummary as (...args: unknown[]) => unknown)();
  } else if (action === 'download-summary') {
    (chatMessageActionDeps.downloadSummary as (...args: unknown[]) => unknown)();
  } else if (action === 'print-summary') {
    (chatMessageActionDeps.printSummary as (...args: unknown[]) => unknown)();
  } else if (action === 'delete-summary') {
    const id = actionEl.dataset.chatMessageSummaryId || '';
    if (!id) return false;
    void (chatMessageActionDeps.deleteSavedSummary as (...args: unknown[]) => unknown)(id);
  } else if (action === 'start-discussion-from-picker') {
    void (chatMessageActionDeps.startDiscussionFromPicker as (...args: unknown[]) => unknown)();
  } else if (action === 'continue-discussion') {
    void (chatMessageActionDeps.continueDiscussion as (...args: unknown[]) => unknown)();
  } else if (action === 'end-discussion') {
    (chatMessageActionDeps.endDiscussion as (...args: unknown[]) => unknown)();
  } else if (action === 'resume-discussion') {
    void (chatMessageActionDeps.resumeDiscussion as (...args: unknown[]) => unknown)();
  } else if (action === 'retry-discussion-participant') {
    const personaId = actionEl.dataset.chatMessagePersonaId || '';
    if (!personaId) return false;
    void (chatMessageActionDeps.retryDiscussionParticipant as (...args: unknown[]) => unknown)(personaId);
  } else if (action === 'pause-discussion') {
    (chatMessageActionDeps.pauseDiscussion as (...args: unknown[]) => unknown)();
  } else if (action === 'show-earlier-messages') {
    (chatMessageActionDeps.showEarlierMessages as (...args: unknown[]) => unknown)();
  } else if (action === 'apply-agent-draft') {
    void updateAgentDraft(actionEl, true);
  } else if (action === 'discard-agent-draft') {
    void updateAgentDraft(actionEl, false);
  } else if (action === 'apply-all-agent-drafts') {
    void updateAllAgentDrafts(actionEl, true);
  } else if (action === 'discard-all-agent-drafts') {
    void updateAllAgentDrafts(actionEl, false);
  } else if (action === 'start-blood-tests-next-step') {
    const input = document.getElementById('chat-input') as HTMLTextAreaElement | null;
    const sendBtn = document.getElementById('chat-send-btn') as HTMLButtonElement | null;
    if (!isChatRuntimeStreaming()) {
      if (!input || !sendBtn || input.disabled || sendBtn.disabled) {
        showNotification('Chat composer is currently unavailable.', 'info');
      } else if (input.value.trim()) {
        showNotification('Send or clear your current draft before starting the blood-test prompt.', 'info');
        input.focus();
      } else {
        input.value = 'My health context cards are saved. Recommend a prioritized starter blood test panel for my profile (Core, Targeted, Optional), include fasting or cycle timing tips, and let me know how you can help me find where and how to get them.';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        sendBtn.click();
      }
    }
  } else if (action === 'import-health-file-from-draft') {
    (document.getElementById('pdf-input') as HTMLInputElement | null)?.click();
  } else if (action === 'undo-agent-draft') {
    void undoAgentDraftAction(actionEl);
  } else if (action === 'omit-context-change') {
    void omitContextDraftChange(actionEl);
  } else if (action === 'open-draft-destination') {
    void openDraftDestination(actionEl);
  } else if(action==='preview-knowledge-files'){
    showNotification(CHAT_NATIVE_UI_NOTICE, 'info');
  } else if (action === 'stop-knowledge-import') {
    const index = readMessageIndex(actionEl), draft = index == null ? null : state.chatHistory[index]?.agentDrafts?.find(item => item.id === actionEl.dataset.chatMessageDraftId);
    const proposal = draft?.kind === 'data' && ['pending','applying'].includes(String(draft.status)) ? normalizeAgentDataProposal(draft.payload) : null;
    if (proposal?.resource === 'knowledgeImports') stopKnowledgeImport(proposal);
  } else if (action === 'check-agent-draft') {
    void checkSavedAgentDraft(actionEl);
  } else {
    return false;
  }

  event.preventDefault();
  return true;
}

function handleChatMessageClick(event: Event) {
  const actionEl = closestChatMessageAction(event.target as ActionTargetRead | null);
  if (!actionEl || actionEl.hasAttribute('data-chat-speech-owned')) return;
  runChatMessageAction(actionEl, event);
}

function handleChatMessageKeydown(event: Event & Partial<Pick<KeyboardEvent, 'key'>>) {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  if (event.key === 'Enter' && target.dataset.chatMessageKeyAction === 'continue-discussion') {
    event.preventDefault();
    void (chatMessageActionDeps.continueDiscussion as (...args: unknown[]) => unknown)();
    return;
  }

  if (event.key !== 'Enter' && event.key !== ' ') return;
  const actionEl = closestChatMessageAction(target);
  if (!actionEl || actionEl.getAttribute('role') !== 'button') return;
  runChatMessageAction(actionEl, event);
}

function handleChatRecommendationToggle(event: Event) {
  const details = event.target;
  if (!(details instanceof HTMLDetailsElement) || !details.classList.contains('rec-chat-wrapper') || details.hasAttribute('data-chat-recommendations-view')) return;
  const index = readMessageIndex(details);
  if (index == null) return;
  const message = state.chatHistory[index];
  if (!message?.recSlots?.length) return;

  const nextOpen = details.open;
  const clearsNewCue = nextOpen && message.recNew;
  if (message.recOpen === nextOpen && !clearsNewCue) return;
  message.recOpen = nextOpen;
  if (clearsNewCue) {
    message.recNew = false;
    details.querySelector('.rec-chat-new')?.remove();
    details.classList.remove('rec-chat-unseen', 'rec-chat-attention');
  }
  void saveChatHistory();
}

export function installChatMessageActionDelegates(root: Document | HTMLElement | null = typeof document !== 'undefined' ? document : null) {
  if (!root || chatMessageDelegatesInstalled) return;
  chatMessageDelegatesInstalled = true;
  root.addEventListener('click', handleChatMessageClick);
  root.addEventListener('keydown', handleChatMessageKeydown);
  root.addEventListener('toggle', handleChatRecommendationToggle, true);
}

installChatMessageActionDelegates();

export function buildActionBar(msgIndex: number) { return renderChatMessageActions(msgIndex, 'assistant'); }
export function buildUserActionBar(msgIndex: number) { return renderChatMessageActions(msgIndex, 'user'); }

export function buildForkSourceNotice() {
  const thread = state.chatThreads.find(item => item.id === state.currentThreadId);
  if (!thread?.forkedFromThreadId) return '';
  const source = state.chatThreads.find(item => item.id === thread.forkedFromThreadId);
  if (!source) return '<div class="chat-fork-notice" role="note">Forked from another conversation</div>';
  return `<div class="chat-fork-notice" role="note"><span>Forked from <strong>${escapeHTML(source.name || 'conversation')}</strong></span><button type="button" ${chatMessageActionAttrs('switch-fork-source', { threadId: source.id })}>View original</button></div>`;
}

let regenerationPending = false;

export function regenerateLastMessage() {
  if (regenerationPending || state.chatHistory.length < 2 || isChatRuntimeStreaming()) return undefined;
  const callbacks = getChatRegenerateCallbacks();
  if (!callbacks) return undefined;
  const history = state.chatHistory;
  const length = history.length;
  const lastUserMsg = history[length - 2];
  const lastResponse = history[length - 1];
  if (!lastUserMsg || lastUserMsg.joined || lastUserMsg.role !== 'user'
    || lastResponse?.role !== 'assistant') return undefined;
  const profile = state.currentProfile;
  const threadId = state.currentThreadId;
  const input = document.getElementById('chat-input') as HTMLTextAreaElement | null;
  const draft = input?.value;
  const prefix = history.slice(0, -2);
  let removed = false;
  regenerationPending = true;
  return (async () => {
    try {
      // Keep the original turn durable until Send accepts the replacement.
      if (!await saveChatHistory()) {
        showNotification('Could not save this conversation. Retry was cancelled to protect your messages.', 'error', 6000);
        return;
      }
      if (profile !== state.currentProfile || threadId !== state.currentThreadId
        || history !== state.chatHistory || history.length !== length
        || history[length - 2] !== lastUserMsg || history[length - 1] !== lastResponse
        || isChatRuntimeStreaming() || input?.value !== draft) return;
      const attachments = lastUserMsg.hasImages ? getMessageAttachments(lastUserMsg) : [];
      if (lastUserMsg.hasImages && !attachments.length) {
        showNotification(
          'The original images are no longer available. Attach them again to retry this response.',
          'info', 6000,
        );
        return;
      }
      await callbacks.sendChatMessage({
        retry: { content: lastUserMsg.content === '(image)' ? '' : lastUserMsg.content, attachments },
        prepareRetry: () => {
        // Send calls this only after approval and route validation. Navigation
        // during consent must never persist a temporarily shortened transcript.
        if (profile !== state.currentProfile || threadId !== state.currentThreadId
          || history !== state.chatHistory || history.length !== length
          || history[length - 2] !== lastUserMsg || history[length - 1] !== lastResponse) return false;
        state.chatHistory.pop();
        state.chatHistory.pop();
        removed = true;
        callbacks.renderChatMessages();
        return true;
      } });
    } catch {
      showNotification('The response could not be retried. Review the conversation and try again.', 'error', 6000);
    } finally {
      // Consent refusal, unavailable backends and synchronous send failures can
      // leave the replacement untouched. Restore only our own unchanged prefix.
      if (removed && profile === state.currentProfile && threadId === state.currentThreadId
        && history === state.chatHistory && history.length === prefix.length
        && prefix.every((message, index) => history[index] === message)) {
        history.push(lastUserMsg, lastResponse);
        callbacks.renderChatMessages();
      }
      regenerationPending = false;
    }
  })();
}

export function copyMessage(msgIndex: number) {
  const msg = state.chatHistory[msgIndex];
  if (!msg || msg.joined) return;
  ensureChatMessageActions();
  const feedback = captureChatMessageCopyFeedback(msgIndex);
  if (!navigator.clipboard) { feedback('unsupported'); return; }
  const attribution = msg.role === 'assistant' ? getAIOutputAttribution(msg) : '';
  const clipboardText = attribution ? `${msg.content}\n\n${attribution}` : msg.content;
  navigator.clipboard.writeText(clipboardText).then(() => { feedback('copied'); }).catch(() => { feedback('failed'); });
}

export function toggleContextDetails(msgIndex: number) {
  ensureChatMessageActions();
  return toggleOwnedChatMessageContext(msgIndex);
}

configureChatSpeechAction(index => (chatMessageActionDeps.toggleMessageSpeech as (index: number) => unknown)(index));
