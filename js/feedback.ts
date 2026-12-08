// feedback.js — Bug report / feedback modal (opens GitHub issue)

import { showNotification } from './utils.js';
import { renderFeedbackForm } from './feedback-rendering.js';
import { feedbackClasses } from './feedback-classes.js';
import { getTheme } from './theme.js';
import { getAIProvider } from './api.js';
import { closeModalOverlay, openModalOverlay } from './modal-lifecycle.js';
import { getAppVersionRuntime, openUtilsRuntimeWindow } from './utils-runtime.js';
import { state } from './state.js';
import { getUnitProfileLabel } from './unit-profiles.js';

const FEEDBACK_TYPES = [
  { value: 'bug', label: 'Bug Report', prefix: '[Bug]', ghLabel: 'bug', placeholder: 'Brief description of the bug' },
  { value: 'feature', label: 'Feature Request', prefix: '[Feature]', ghLabel: 'enhancement', placeholder: 'What feature would you like?' },
  { value: 'idea', label: 'Idea / Suggestion', prefix: '[Idea]', ghLabel: 'enhancement', placeholder: 'Describe your idea' },
  { value: 'other', label: 'Other', prefix: '', ghLabel: '', placeholder: 'What\'s on your mind?' },
];

const appWindow = (typeof window !== 'undefined' ? window : {}) as Window & typeof globalThis & { __feedbackActionDelegatesBound?: boolean };
const bugPrompt = 'What happened? What did you expect? Include steps to reproduce it.';
const FEEDBACK_MAX_TITLE_LENGTH = 160;
const FEEDBACK_MAX_DESC_LENGTH = 10000;
const FEEDBACK_DOUBLE_SUBMIT_WINDOW_MS = 500;
const VALID_RANGE_MODES = new Set(['reference', 'optimal', 'both']);
const PROVIDER_LABELS: Record<string, string> = {
  none: 'none',
  openrouter: 'OpenRouter',
  routstr: 'Routstr',
  ppq: 'PPQ',
  venice: 'Venice',
  ollama: 'Local AI',
  custom: 'Custom API',
};
let lastSubmitSignature = '';
let lastSubmitAt = 0;

function resetFeedbackSubmitDebounce() {
  lastSubmitSignature = '';
  lastSubmitAt = 0;
}

type FeedbackElements = {
  type: HTMLSelectElement; title: HTMLInputElement; desc: HTMLTextAreaElement;
  draft: HTMLTextAreaElement; status: HTMLSpanElement; result: HTMLDivElement;
};
const feedbackInput = <K extends keyof FeedbackElements>(id: K) => document.getElementById(`feedback-${id}`) as FeedbackElements[K] | null;
const feedbackType = () => FEEDBACK_TYPES.find(t => t.value === feedbackInput('type')?.value) || FEEDBACK_TYPES[3]!;

async function copyFeedbackDraft() {
  const draft = feedbackInput('draft');
  if (!draft || !draft.value) return;
  try {
    await navigator.clipboard.writeText(draft.value);
    if (!draft.isConnected || feedbackInput('result')?.hidden) return;
    showNotification('Report copied. Paste it into GitHub.', 'success');
  } catch {
    if (!draft.isConnected || feedbackInput('result')?.hidden) return;
    draft.focus(); draft.select();
    showNotification('Copy the selected report, then paste it into GitHub.', 'info');
  }
}

function handleFeedbackEvent(event: Event) {
  const target = event.target as HTMLElement | null;
  const action = target?.closest?.('[data-feedback-action]')?.getAttribute('data-feedback-action');
  if (event.type === 'click' && action === 'close') closeFeedbackModal();
  else if (event.type === 'click' && action === 'copy') void copyFeedbackDraft();
  else if (event.type === 'submit' && action === 'submit') submitFeedback();
  else if (['input', 'change'].includes(event.type) && target?.closest('.feedback-form') && target.id !== 'feedback-draft') {
    if (target.id === 'feedback-type') updatePlaceholders();
    resetFeedbackSubmitDebounce();
    const result = feedbackInput('result');
    if (result) {
      result.hidden = true;
      result.querySelector('a')?.removeAttribute('href');
    }
    const draft = feedbackInput('draft');
    if (draft) draft.value = '';
    return;
  } else return;
  event.preventDefault();
}

export function installFeedbackActionDelegates(root: EventTarget | null = typeof document !== 'undefined' ? document : null) {
  if (!root || appWindow.__feedbackActionDelegatesBound) return;
  appWindow.__feedbackActionDelegatesBound = true;
  // Capture validated submits before SvelteKit's bubbling form navigation handler.
  for (const event of ['click', 'submit', 'change', 'input']) {
    root.addEventListener(event, handleFeedbackEvent, event === 'submit');
  }
  if (typeof appWindow.addEventListener === 'function') {
    appWindow.addEventListener('labcharts-profile-switched', () => {
      resetFeedbackSubmitDebounce();
      closeFeedbackModal();
      document.getElementById('feedback-modal')?.replaceChildren();
    });
  }
}

if (typeof window !== 'undefined') installFeedbackActionDelegates();

export function openFeedbackModal() {
  const modal = document.getElementById('feedback-modal');
  const overlay = document.getElementById('feedback-modal-overlay');
  if (!modal || !overlay) return;
  resetFeedbackSubmitDebounce();
  // Keep a draft when dismissed or when a new tab is blocked. It lives only in
  // this page until a profile switch, never in profile storage, backups, or sync.
  if (!modal.querySelector('.feedback-form')) {
    modal.className = feedbackClasses('modal gb-form-modal feedback-redesign-modal', 'panel');
    modal.replaceChildren(renderFeedbackForm());
    updatePlaceholders();
  }
  openModalOverlay(overlay, { initialFocus: '#feedback-title', focusDelay: 50 });
}

export function closeFeedbackModal() {
  closeModalOverlay('feedback-modal-overlay');
}

export function submitFeedback() {
  const titleInput = feedbackInput('title'), descInput = feedbackInput('desc');
  const title = (titleInput?.value || '').trim().slice(0, FEEDBACK_MAX_TITLE_LENGTH);
  const desc = (descInput?.value || '').trim().slice(0, FEEDBACK_MAX_DESC_LENGTH);
  if (!title || !desc) {
    showNotification(!title ? 'Please enter a title' : 'Describe the problem or suggestion before opening GitHub.', 'error');
    (!title ? titleInput : descInput)?.focus();
    return;
  }
  const typeDef = feedbackType();
  const submitSignature = `${typeDef.value}\u0000${title}\u0000${desc}`;
  const now = Date.now();
  if (submitSignature === lastSubmitSignature && now - lastSubmitAt < FEEDBACK_DOUBLE_SUBMIT_WINDOW_MS) {
    return;
  }
  lastSubmitSignature = submitSignature;
  lastSubmitAt = now;

  const issueTitle = `${typeDef.prefix} ${title}`.trim();

  // Collect system info safely without crashing on blocked storage or leaking arbitrary values.
  const ua = typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string' ? navigator.userAgent : 'unknown';
  const browserSnippet = ua.length > 120 ? ua.slice(0, 120) + '...' : ua;
  const screenSize = Number.isFinite(appWindow.innerWidth) && Number.isFinite(appWindow.innerHeight)
    ? `${appWindow.innerWidth}x${appWindow.innerHeight}`
    : 'unknown';
  let theme = 'unknown';
  try { theme = getTheme() || 'unknown'; } catch { theme = 'unknown'; }
  let providerKey = 'none';
  try { providerKey = String(getAIProvider() || 'none'); } catch { providerKey = 'none'; }
  const provider = Object.hasOwn(PROVIDER_LABELS, providerKey) ? PROVIDER_LABELS[providerKey]! : 'other';
  const rangeMode = VALID_RANGE_MODES.has(String(state.rangeMode)) ? state.rangeMode : 'unknown';

  // Build issue body
  let body = `## Description\n${desc}\n`;
  body += `\n## System Info\n- App version: ${getAppVersionRuntime('unknown')}\n- Units: ${getUnitProfileLabel(state.unitSystem)}\n- Ranges: ${rangeMode}\n- Browser: ${browserSnippet}\n- Viewport: ${screenSize}\n- Theme: ${theme}\n- AI Provider: ${provider}\n`;

  const issue = new URL('https://github.com/elkimek/get-based/issues/new');
  issue.searchParams.set('title', issueTitle);
  issue.searchParams.set('body', body);
  if (typeDef.ghLabel) issue.searchParams.set('labels', typeDef.ghLabel);
  // Keep complete long reports through a copy/paste handoff, never truncate.
  const needsCopy = issue.href.length > 7500;
  if (needsCopy) issue.searchParams.delete('body');
  const url = issue.href;
  const result = document.getElementById('feedback-result');
  const status = feedbackInput('status'), draft = feedbackInput('draft');
  const link = result?.querySelector('a'), details = result?.querySelector('details');
  if (result && status && draft && link && details) {
    result.hidden = false;
    status.textContent = needsCopy
      ? 'This report is too long for a prefilled link. Copy it below, then paste it into GitHub.'
      : 'Draft ready. Tab did not open?';
    link.href = url;
    details.open = needsCopy;
    draft.value = body;
  }
  if (!needsCopy) {
    try { openUtilsRuntimeWindow(url, '_blank', 'noopener,noreferrer'); }
    catch { /* The visible link and complete draft remain available. */ }
  }
}

function updatePlaceholders() {
  const type = feedbackType();
  const title = feedbackInput('title'), description = feedbackInput('desc');
  if (title) title.placeholder = type.placeholder;
  if (description) description.placeholder = type.value === 'bug' ? bugPrompt : 'What would you like to change, and how would it help?';
}
