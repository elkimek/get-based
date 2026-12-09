import {tsStateStyles} from './ts-state-ui-inline-style-map.generated.js';
import { isChatOptionalSetupActionCurrent } from './chat-optional-setup-component.js';
// chat-onboarding.js — Chat-first onboarding handlers and render helpers

import type { ProfileData } from '../types/app-state.js';
import type { ActiveData } from './data-view-types.js';
import { state } from './state.js';
import { projectOnboardingProgress } from './chat-onboarding-presentation.js';
import { renderHTML as renderProgressHTML } from './components/ChatOnboardingProgress.svelte.html.js';
import { renderHTML as renderProviderHTML } from './components/ChatProviderQuiz.svelte.html.js';
import { isChatProviderSetupActionCurrent } from './chat-provider-setup-component.js';
import { createChatProfileOnboarding } from './chat-profile-onboarding.js';
import { hasCardContent, showNotification } from './utils.js';
import { healthGoalList } from './health-goals-utils.js';
import { actionAttributes } from './action-attributes.js';
import { saveImportedData } from './data.js';
import { appendImportedArrayItem, deleteImportedArrayItem } from './data-merge.js';
import { isAIPaused } from './api.js';
import { hasChatResponseBackend } from './chat-backend-selection.js';
import { isChatControlEnabled } from './chat-control-settings.js';
import { handleAppExtensionOnboardingAction, renderAppExtensionOnboardingSlot } from './app-extension-runtime.js';
import { isPublicDemoMode, notifyPublicDemoBlocked } from './public-demo-mode.js';

interface ChatOnboardingCallbacks {
  closeChatPanel(): void; getActiveData(): ActiveData | ProfileData | null;
  navigate(route: string, data?: unknown): void;
  openChatProviderQuiz: (() => void) | null;
  openSettingsModal(tab?: string): unknown; recordChange(field: string): void;
  renderChatMessages(options?: { preserveScroll?: boolean }): void;
  renderMenstrualCycleSection: typeof import('./cycle.js').renderMenstrualCycleSection | null;
  renderProfileButton(): void; renderSupplementsSection: (() => string) | null;
  sendChatMessage(): void; setChatNudge(mode?: string): void;
  setProfileHeight: ((profileId: string, height: number, unit: string) => Promise<boolean> | boolean | void) | null;
  startOpenRouterOAuth(): void; switchAIProvider(provider: string): void; updateChatNudge(): void;
}

const onboardingCallbacks: ChatOnboardingCallbacks = {
  closeChatPanel: () => {},
  getActiveData: () => state.importedData,
  navigate: () => {},
  openChatProviderQuiz: null,
  openSettingsModal: () => {},
  recordChange: () => {},
  renderChatMessages: () => {},
  renderMenstrualCycleSection: null,
  renderProfileButton: () => {},
  renderSupplementsSection: null,
  sendChatMessage: () => {},
  setChatNudge: () => {},
  setProfileHeight: null,
  startOpenRouterOAuth: () => {},
  switchAIProvider: () => {},
  updateChatNudge: () => {},
};

let chatOnboardingDelegatesInstalled = false;
const CHAT_ONBOARDING_SETTING_PROVIDERS = new Set(['openrouter', 'ollama', 'routstr', 'ppq']);

export function chatOnboardingActionAttrs(action: string, attrs: Parameters<typeof actionAttributes>[2] = {}) {
  return actionAttributes("chat-onboarding", action, attrs, "chat");
}

function isChatOnboardingActionScope(actionEl: Element) {
  return !!actionEl.closest('#chat-panel, .chat-provider-quiz') && isChatProviderSetupActionCurrent(actionEl) && isChatOptionalSetupActionCurrent(actionEl);
}

function openAiSettings(current: () => boolean) {
  clearForcedOnboardingStep();
  try { sessionStorage.setItem('chat-onboard-settings-return', state.currentProfile); } catch {}
  closeChatPanel();
  setTimeout(() => {
    if (current()) openSettingsModal('ai');
  }, 300);
}

function openAiProviderSettings(provider: string, current: () => boolean) {
  clearForcedOnboardingStep();
  try { sessionStorage.setItem('chat-onboard-settings-return', state.currentProfile); } catch {}
  closeChatPanel();
  setTimeout(async () => {
    if (!current()) return;
    await openSettingsModal('ai');
    if (!current()) return;
    if (provider === 'cli') {
      const cliButton = (document.querySelector('[data-settings-action="show-cli-agent-provider"]') as HTMLElement | null);
      cliButton?.click();
    } else if (CHAT_ONBOARDING_SETTING_PROVIDERS.has(provider)) switchAIProvider(provider);
  }, 300);
}

async function handleChatOnboardingClick(event: MouseEvent) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  const actionEl = (target.closest('[data-chat-onboarding-action]') as HTMLElement | null);
  if (!actionEl || !isChatOnboardingActionScope(actionEl)) return;
  const action = actionEl.dataset.chatOnboardingAction || '';
  const profile = state.currentProfile;
  const thread = state.currentThreadId;
  const history = state.chatHistory;
  const current = () => profile === state.currentProfile && thread === state.currentThreadId
    && history === state.chatHistory && actionEl.isConnected && isChatProviderSetupActionCurrent(actionEl) && isChatOptionalSetupActionCurrent(actionEl);
  event.preventDefault();
  if (isPublicDemoMode()) {
    notifyPublicDemoBlocked(action === 'start-openrouter-oauth' ? 'AI provider sign-in' : 'AI setup and onboarding');
    return;
  }

  const extensionHandled = handleAppExtensionOnboardingAction({
    action,
    actionEl,
    currentProfile: state.currentProfile,
    openSettingsModal,
    renderChatMessages,
    setProviderQuizBranch,
  });
  if (extensionHandled === true
    || (extensionHandled instanceof Promise && await extensionHandled)) return;
  if (!current()) return;

  if (action === 'back-to-provider-quiz') {
    backToProviderQuiz();
  } else if (action === 'start-openrouter-oauth') {
    clearForcedOnboardingStep();
    startOpenRouterOAuth();
  } else if (action === 'open-ai-settings') {
    openAiSettings(current);
  } else if (action === 'open-provider-settings') {
    openAiProviderSettings(actionEl.dataset.chatProvider || '', current);
  } else if (action === 'set-provider-branch') {
    setProviderQuizBranch(actionEl.dataset.chatProviderBranch || '');
  } else if (action === 'start-file-import') {
    startOnboardingFileImport();
  } else if (action === 'skip-provider-setup') {
    skipProviderSetup();
  } else if (action === 'go-onboarding-step') {
    goToOnboardingStep(Number(actionEl.dataset.chatStep || ''));
  }
}

function initChatOnboardingDelegates() {
  if (chatOnboardingDelegatesInstalled || typeof document === 'undefined') return;
  chatOnboardingDelegatesInstalled = true;
  document.addEventListener('click', handleChatOnboardingClick);
}

export function configureChatOnboarding(callbacks: Partial<ChatOnboardingCallbacks> = {}) {
  Object.assign(onboardingCallbacks, callbacks);
}

function textControlById(id: string) {
  return (document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement | null);
}

function inputById(id: string) {
  return (document.getElementById(id) as HTMLInputElement | null);
}

function selectById(id: string) {
  return (document.getElementById(id) as HTMLSelectElement | null);
}

function buttonById(id: string) {
  return (document.getElementById(id) as HTMLButtonElement | null);
}

function closeChatPanel() {
  onboardingCallbacks.closeChatPanel?.();
}

function getActiveData() {
  return onboardingCallbacks.getActiveData?.() || state.importedData;
}

function navigate(route: string, data?: unknown) {
  onboardingCallbacks.navigate?.(route, data);
}

function openChatProviderQuiz() {
  if (typeof onboardingCallbacks.openChatProviderQuiz !== 'function') return false;
  onboardingCallbacks.openChatProviderQuiz();
  return true;
}

function openSettingsModal(tab?: string) {
  return onboardingCallbacks.openSettingsModal?.(tab);
}

function recordChange(field: string) {
  onboardingCallbacks.recordChange?.(field);
}

function renderChatMessages(options?: { preserveScroll?: boolean }) {
  onboardingCallbacks.renderChatMessages?.(options);
}

function renderMenstrualCycleSection(data: ActiveData | ProfileData | null, opts?: { variant?: string; showHeader?: boolean }) {
  return onboardingCallbacks.renderMenstrualCycleSection?.(data, opts) || '';
}

function renderProfileButton() {
  onboardingCallbacks.renderProfileButton?.();
}

function renderSupplementsSection() {
  return onboardingCallbacks.renderSupplementsSection?.() || '';
}

function sendChatMessage() {
  onboardingCallbacks.sendChatMessage?.();
}

function setChatNudge(mode?: string) {
  onboardingCallbacks.setChatNudge?.(mode);
}

async function setProfileHeight(profileId: string, height: number, unit: string) {
  if (!onboardingCallbacks.setProfileHeight) return false;
  return await onboardingCallbacks.setProfileHeight(profileId, height, unit) !== false;
}

function startOpenRouterOAuth() {
  if (isPublicDemoMode()) {
    notifyPublicDemoBlocked('AI provider sign-in');
    return;
  }
  onboardingCallbacks.startOpenRouterOAuth?.();
}

function switchAIProvider(provider: string) {
  onboardingCallbacks.switchAIProvider?.(provider);
}

function updateChatNudge() {
  onboardingCallbacks.updateChatNudge?.();
}

function forcedStepKey() {
  return `chat-onboard-force-step-${state.currentProfile}`;
}

function clearForcedOnboardingStep() {
  sessionStorage.removeItem(forcedStepKey());
}

export function useChatPrompt(text: string) {
  if (isPublicDemoMode()) {
    notifyPublicDemoBlocked('Live AI chat');
    return;
  }
  if (!hasChatResponseBackend()) {
    showNotification('Connect an AI provider first to start chatting.', 'info');
    if (!openChatProviderQuiz()) {
      sessionStorage.setItem(`chat-onboard-provider-requested-${state.currentProfile}`, '1');
      renderChatMessages();
    }
    return;
  }
  const input = textControlById('chat-input');
  if (input) { input.value = text; sendChatMessage(); }
}

export function requestOnboardingLabImportProvider() {
  showNotification('Lab PDFs and photos need an AI provider first. Connect AI, then import the file.', 'info');
  if (openChatProviderQuiz()) {
    return;
  }
  sessionStorage.setItem(`chat-onboard-provider-requested-${state.currentProfile}`, '1');
  renderChatMessages();
}

export function startOnboardingLabImport() {
  if (isAIPaused()) {
    showNotification('AI features are paused. Re-enable AI to import lab PDFs or report photos.', 'info');
    closeChatPanel();
    openSettingsModal('ai');
    return;
  }
  if (!hasChatResponseBackend()) {
    requestOnboardingLabImportProvider();
    return;
  }
  const input = inputById('pdf-input');
  if (!input) {
    showNotification('Import control is not available on this screen.', 'error');
    return;
  }
  closeChatPanel();
  input.value = '';
  input.click();
}

export function startOnboardingFileImport() {
  const input = inputById('pdf-input');
  if (!input) {
    showNotification('Import control is not available on this screen.', 'error');
    return;
  }
  closeChatPanel();
  input.value = '';
  input.click();
}

function hasOnboardingLabData(): boolean {
  return (state.importedData?.entries?.length || 0) > 0;
}

const profileOnboarding = createChatProfileOnboarding({
  height: setProfileHeight,
  saved(advance) {
    renderProfileButton();
    _updateOnboardNextBtn();
    if (!advance) return;
    if (!hasOnboardingLabData() && !isAIPaused()) {
      goToOnboardingStep(hasChatResponseBackend() ? 3 : 2);
      return;
    }
    clearForcedOnboardingStep();
    updateChatNudge();
    renderChatMessages();
  },
});

export function _updateOnboardNextBtn() { profileOnboarding.updateNext(); }
export function setChatProfileSex(sex: string | null, source?: Element) { return profileOnboarding.setSex(sex, source); }
export function onboardHeightUnitChanged(source?: Element) { profileOnboarding.heightUnitChanged(source); }
export function saveChatLocation(source?: Element) { return profileOnboarding.saveLocation(source); }
export function saveChatProfile(advance?: boolean, source?: Element) { return profileOnboarding.saveProfile(advance, source); }

export function showCycleNoMensesOptions() {
  const options = document.getElementById('chat-onboard-cycle-options');
  const noMenses = document.getElementById('chat-onboard-cycle-no-menses');
  if (options) options.style.display = 'none';
  if (noMenses) noMenses.style.display = 'block';
}

export function showCyclePeriodEntry() {
  const options = document.getElementById('chat-onboard-cycle-options');
  const entry = document.getElementById('chat-onboard-cycle-entry');
  if (options) options.style.display = 'none';
  if (entry) entry.style.display = 'block';
}

export function saveCycleStatus(status: string) {
  if (!state.importedData!.menstrualCycle) state.importedData!.menstrualCycle = {};
  state.importedData!.menstrualCycle.cycleStatus = status;
  if (!state.importedData!.menstrualCycle.periods) state.importedData!.menstrualCycle.periods = [];
  recordChange('menstrualCycle');
  saveImportedData();
  const labels: Record<string, string> = { perimenopause: 'Perimenopause noted', postmenopause: 'Noted — postmenopause', pregnant: 'Noted — pregnant', breastfeeding: 'Noted — breastfeeding', absent: 'Noted — no active cycle' };
  showNotification(labels[status] || 'Cycle status saved', 'success');
  _refreshDashboardCycle();
  renderChatMessages();
}

function _inferPeriodDates(startDay: number, endDay: number) {
  const now = new Date();
  let year = now.getFullYear(), month = now.getMonth();
  if (startDay > now.getDate()) month--;
  if (month < 0) { month = 11; year--; }
  const pad = (n: number) => String(n).padStart(2, '0');
  const startDate = `${year}-${pad(month + 1)}-${pad(startDay)}`;
  let eMonth = month, eYear = year;
  if (endDay < startDay) { eMonth++; if (eMonth > 11) { eMonth = 0; eYear++; } }
  const endDate = `${eYear}-${pad(eMonth + 1)}-${pad(endDay)}`;
  return { startDate, endDate };
}

export function _updatePeriodBtn() {
  const startVal = textControlById('chat-onboard-period-start')?.value;
  const endVal = textControlById('chat-onboard-period-end')?.value;
  const btn = buttonById('chat-onboard-period-btn');
  const preview = document.getElementById('chat-onboard-period-preview');
  const startDay = parseInt(startVal || '', 10);
  const endDay = parseInt(endVal || '', 10);
  if (btn) btn.disabled = !(startDay && endDay);
  if (preview && startDay && endDay) {
    const { startDate, endDate } = _inferPeriodDates(startDay, endDay);
    const s = new Date(startDate + 'T00:00:00');
    const e = new Date(endDate + 'T00:00:00');
    const days = Math.max(1, Math.round((e.getTime() - s.getTime()) / 86400000));
    const fmt = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    if (days <= 10) {
      preview.textContent = `→ ${fmt(s)} – ${fmt(e)} (${days} day${days !== 1 ? 's' : ''})`;
      preview.style.color = tsStateStyles.mutedColor;
    } else {
      preview.textContent = `→ ${fmt(s)} – ${fmt(e)} (${days} days) — that seems long, double-check?`;
      preview.style.color = tsStateStyles.cautionColor;
    }
  } else if (preview) {
    preview.textContent = '';
  }
}

export function saveChatPeriod() {
  const startDay = parseInt(textControlById('chat-onboard-period-start')?.value || '');
  const endDay = parseInt(textControlById('chat-onboard-period-end')?.value || '');
  if (!startDay || !endDay) return;
  const { startDate, endDate } = _inferPeriodDates(startDay, endDay);
  const periodDays = Math.max(1, Math.round((new Date(endDate).getTime() - new Date(startDate).getTime()) / 86400000));
  if (!state.importedData!.menstrualCycle) state.importedData!.menstrualCycle = {};
  const mc = state.importedData!.menstrualCycle;
  if (!mc.periods) mc.periods = [];
  mc.periods.push({ startDate, endDate, flow: 'moderate' });
  mc.cycleStatus = 'regular';
  if (!mc.cycleLength) mc.cycleLength = 28;
  mc.periodLength = periodDays;
  recordChange('menstrualCycle');
  saveImportedData();
  showNotification('Cycle tracking set up!', 'success');
  _refreshDashboardCycle();
  renderChatMessages();
}

export function addChatSupplement() {
  const nameEl = textControlById('chat-onboard-supp-name');
  const doseEl = textControlById('chat-onboard-supp-dose');
  const typeEl = selectById('chat-onboard-supp-type');
  const name = nameEl?.value?.trim();
  if (!name) { nameEl?.focus(); return; }
  appendImportedArrayItem(state.importedData, 'supplements', {
    name,
    dosage: doseEl?.value?.trim() || '',
    type: typeEl?.value || 'supplement',
    startDate: new Date().toISOString().slice(0, 10),
    endDate: null,
    updatedAt: Date.now(),
  });
  saveImportedData();
  _refreshDashboardSupps();
  renderChatMessages();
}

export function removeChatSupplement(idx: number) {
  if (!state.importedData!.supplements?.[idx]) return;
  deleteImportedArrayItem(state.importedData, 'supplements', idx);
  saveImportedData();
  _refreshDashboardSupps();
  renderChatMessages();
}

function _refreshDashboardSupps() {
  const el = document.querySelector('.supp-timeline-section');
  if (el && onboardingCallbacks.renderSupplementsSection) el.outerHTML = renderSupplementsSection();
}

function _refreshDashboardCycle() {
  // Ensure the lifestyle details section is open so the cycle section is visible
  const details = (document.querySelector('.welcome-context-details') as HTMLDetailsElement | null);
  if (details && !details.open) { details.setAttribute('open', ''); sessionStorage.setItem('welcome-details-open', '1'); }
  const el = document.querySelector('.cycle-section');
  if (el && onboardingCallbacks.renderMenstrualCycleSection) {
    const inDashboardCycleWidget = !!el.closest('.dashboard-widget[data-widget-id="cycle"]');
    el.outerHTML = renderMenstrualCycleSection(
      getActiveData(),
      inDashboardCycleWidget ? { variant: 'dashboard', showHeader: false } : {}
    );
  } else if (!el && state.profileSex === 'female' && onboardingCallbacks.renderMenstrualCycleSection) {
    // Cycle section doesn't exist yet — insert it after context cards
    const supps = document.querySelector('.supp-timeline-section');
    if (supps) supps.insertAdjacentHTML('beforebegin', renderMenstrualCycleSection(getActiveData()));
  }
}

/** Displayed progress skips provider setup when a response backend is already connected. */
export function _renderOnboardCrumbs(currentStep: number) {
  return renderProgressHTML({ progress: projectOnboardingProgress(currentStep, hasChatResponseBackend()) });
}

/** Extension-owned quiz HTML keeps its established slot/action contract. */
export function _renderProviderQuiz(branch: string, name: string) {
  const extensionQuiz = renderAppExtensionOnboardingSlot('provider-quiz', { actionAttrs: chatOnboardingActionAttrs, branch, name });
  return extensionQuiz || renderProviderHTML({ branch, name });
}

export function setProviderQuizBranch(branch: string) {
  sessionStorage.setItem(`chat-onboard-provider-requested-${state.currentProfile}`, '1');
  sessionStorage.setItem(`chat-onboard-provider-branch-${state.currentProfile}`, branch);
  renderChatMessages();
}

export function backToProviderQuiz() {
  sessionStorage.setItem(`chat-onboard-provider-requested-${state.currentProfile}`, '1');
  sessionStorage.removeItem(`chat-onboard-provider-branch-${state.currentProfile}`);
  renderChatMessages();
}

export function skipProviderSetup() {
  localStorage.setItem(`labcharts-onboard-provider-skipped-${state.currentProfile}`, '1');
  localStorage.removeItem(`labcharts-onboard-provider-pending-${state.currentProfile}`);
  sessionStorage.removeItem(`chat-onboard-provider-requested-${state.currentProfile}`);
  sessionStorage.removeItem(`chat-onboard-provider-branch-${state.currentProfile}`);
  goToOnboardingStep(3);
}

export function skipOnboardingExtras() {
  localStorage.setItem(`labcharts-onboard-extras-done-${state.currentProfile}`, '1');
  localStorage.removeItem(`labcharts-onboard-provider-pending-${state.currentProfile}`);
  // Ensure the lifestyle details section is open so cycle/supplements are visible
  sessionStorage.setItem('welcome-details-open', '1');
  // Re-render dashboard to reflect cycle + supplement changes from onboarding
  navigate('dashboard');
  if (sessionStorage.getItem(forcedStepKey()) === 'extras') {
    goToOnboardingStep(4);
    return;
  }
  clearForcedOnboardingStep();
  renderChatMessages();
}

function finishContextCards(completed: boolean) {
  clearForcedOnboardingStep();
  localStorage.setItem(`labcharts-onboard-extras-done-${state.currentProfile}`, '1');
  localStorage.removeItem(`labcharts-onboard-provider-pending-${state.currentProfile}`);
  localStorage.setItem(`labcharts-onboard-context-cards-${completed ? 'done' : 'skipped'}-${state.currentProfile}`, '1');
  localStorage.removeItem(`labcharts-onboard-context-cards-${completed ? 'skipped' : 'done'}-${state.currentProfile}`);
  sessionStorage.removeItem(`chat-onboard-force-context-cards-${state.currentProfile}`);
  sessionStorage.setItem('welcome-details-open', '1');
  navigate('dashboard');
  updateChatNudge();
  renderChatMessages();
}

export function skipContextCards() {
  finishContextCards(false);
}

export function continueAfterContextCards() {
  finishContextCards(true);
}

export function goToOnboardingStep(step: number) {
  const target = Number(step);
  if (!Number.isFinite(target)) return;
  const profileId = state.currentProfile;
  if (target <= 1) {
    sessionStorage.setItem(forcedStepKey(), 'profile');
  } else if (target === 2) {
    sessionStorage.setItem(forcedStepKey(), 'provider');
    sessionStorage.setItem(`chat-onboard-provider-requested-${profileId}`, '1');
    sessionStorage.removeItem(`chat-onboard-provider-branch-${profileId}`);
    if (!hasChatResponseBackend()) {
      localStorage.setItem(`labcharts-onboard-provider-pending-${profileId}`, '1');
    }
  } else if (target === 3) {
    sessionStorage.setItem(forcedStepKey(), 'extras');
    localStorage.removeItem(`labcharts-onboard-provider-pending-${profileId}`);
    sessionStorage.removeItem(`chat-onboard-provider-requested-${profileId}`);
    sessionStorage.removeItem(`chat-onboard-provider-branch-${profileId}`);
    sessionStorage.removeItem(`chat-onboard-force-context-cards-${profileId}`);
  } else {
    sessionStorage.setItem(forcedStepKey(), 'cards');
    localStorage.removeItem(`labcharts-onboard-provider-pending-${profileId}`);
    sessionStorage.removeItem(`chat-onboard-provider-requested-${profileId}`);
    sessionStorage.removeItem(`chat-onboard-provider-branch-${profileId}`);
    sessionStorage.setItem(`chat-onboard-force-context-cards-${profileId}`, '1');
    localStorage.setItem(`labcharts-onboard-extras-done-${profileId}`, '1');
  }
  renderChatMessages();
}

export const CONTEXT_INTERVIEW_AREAS: readonly { key: string; label: string }[] = [
  { key: 'healthGoals', label: 'health goals' },
  { key: 'diagnoses', label: 'medical & family history' },
  { key: 'diet', label: 'diet & digestion' },
  { key: 'exercise', label: 'exercise & movement' },
  { key: 'sleepRest', label: 'sleep & recovery' },
  { key: 'lightCircadian', label: 'light & circadian routine' },
  { key: 'stress', label: 'stress & nervous system' },
  { key: 'loveLife', label: 'relationships & social support' },
  { key: 'environment', label: 'home & work environment' },
];

function isContextCardFilled(data: ProfileData | null | undefined, key: string): boolean {
  if (!data) return false;
  if (key === 'healthGoals') return healthGoalList(data.healthGoals).length > 0;
  if (key === 'environment') {
    const assessments = (data as Record<string, unknown>).emfAssessments;
    return hasCardContent(data.environment)
      || (Array.isArray(assessments) && assessments.length > 0)
      || hasCardContent(data.emfAssessment);
  }
  return hasCardContent((data as Record<string, unknown>)[key]);
}

export function getUnfilledContextAreas(data: ProfileData | null | undefined = state.importedData): string[] {
  return CONTEXT_INTERVIEW_AREAS
    .filter(area => !isContextCardFilled(data, area.key))
    .map(area => area.label);
}

export function buildContextInterviewPrompt(data: ProfileData | null | undefined = state.importedData): string {
  const remaining = getUnfilledContextAreas(data);
  const includeCycle = state.profileSex === 'female' && !(data?.menstrualCycle?.periods?.length || data?.menstrualCycle?.cycleLength || data?.menstrualCycle?.cycleStatus);
  const includeSupplements = !(Array.isArray(data?.supplements) && data.supplements.length > 0);
  const extras = [
    ...(includeSupplements ? ['supplements & medications'] : []),
    ...(includeCycle ? ['menstrual cycle'] : []),
  ];
  const extrasPhrase = extras.length ? `, plus my ${extras.join(' and ')}` : '';
  if (remaining.length === 0 && !extras.length) {
    return 'Review my saved health context with me briefly, check if anything important is missing, and recommend the best blood tests for me to get and why.';
  }
  if (remaining.length === CONTEXT_INTERVIEW_AREAS.length) {
    return `Interview me step by step to build my health context — ask 2–3 quick questions at a time across my goals, medical & family history, diet & digestion, exercise, sleep, light/circadian habits, stress, relationships (including optional private health details I can skip), and environment${extrasPhrase}. Do not draft cards while we are still talking; clarify anything unclear, summarize everything at the end so I can confirm or tweak it, and once I confirm, prepare my reviewable context cards first — then we can move on to starter blood tests as the next step.`;
  }
  const areaList = [...remaining, ...extras].join(', ');
  return `Interview me step by step to finish my remaining health context (${areaList}) — ask 2–3 quick questions at a time, clarify anything unclear without drafting cards yet, summarize everything at the end for my confirmation, and once I confirm, prepare my reviewable context cards first — then we can move on to starter blood tests as the next step.`;
}

export function startContextInterview() {
  if (isPublicDemoMode()) {
    notifyPublicDemoBlocked('Live AI chat');
    return;
  }
  if (!hasChatResponseBackend()) {
    showNotification('Connect an AI provider first to fill your context by chat.', 'info');
    if (!openChatProviderQuiz()) {
      sessionStorage.setItem(`chat-onboard-provider-requested-${state.currentProfile}`, '1');
      renderChatMessages();
    }
    return;
  }
  const profileId = state.currentProfile;
  clearForcedOnboardingStep();
  localStorage.setItem(`labcharts-onboard-extras-done-${profileId}`, '1');
  localStorage.removeItem(`labcharts-onboard-provider-pending-${profileId}`);
  localStorage.removeItem(`labcharts-onboard-context-cards-skipped-${profileId}`);
  sessionStorage.removeItem(`chat-onboard-force-context-cards-${profileId}`);
  if (!isChatControlEnabled()) {
    showNotification('Health updates through chat are off in Settings → AI — we can still chat, or turn them on anytime for 1-click Apply cards.', 'info');
  }
  useChatPrompt(buildContextInterviewPrompt(state.importedData));
}

/** Called by context-cards.js after saving a card. Nudges or advances the onboarding. */
export function _countFilledCards() {
  const data = state.importedData;
  if (!data) return 0;
  return CONTEXT_INTERVIEW_AREAS.filter(area => isContextCardFilled(data, area.key)).length;
}

export function onContextCardSaved() {
  localStorage.removeItem(`labcharts-onboard-context-cards-skipped-${state.currentProfile}`);
  localStorage.removeItem(`labcharts-onboard-context-cards-done-${state.currentProfile}`);
  const filled = _countFilledCards();
  const hasData = hasOnboardingLabData();
  if (!hasData) {
    setChatNudge(filled >= 9 ? 'ready' : 'context');
  }
  // Re-render chat if open so progress bar / nudge updates. Preserve scroll while
  // staying on Step 4's card list; reset to top once all 9 cards complete.
  const panel = document.getElementById('chat-panel');
  if (panel?.classList.contains('open') && state.chatHistory.length === 0) {
    renderChatMessages({ preserveScroll: filled < 9 });
  }
}

initChatOnboardingDelegates();
