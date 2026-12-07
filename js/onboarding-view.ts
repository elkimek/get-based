import {tsStateStyles} from './ts-state-ui-inline-style-map.generated.js';
// onboarding-view.js - Dashboard onboarding and AI connection reminders

import { state } from './state.js';
import { projectDashboardOnboardingBannerView, renderDashboardOnboardingHTML } from './dashboard-welcome-presentation.js';
import { getActiveData, updateHeaderDates } from './data.js';
import { getProfiles, profileStorageKey, updateProfileMeta } from './profile.js';
import { hasChatResponseBackend } from './chat-backend-selection.js';
import { showNotification } from './utils.js';
import type {DashboardOnboardingBannerView, DashboardOnboardingReminderView} from './dashboard-welcome-presentation.js';
import {
  createOnboardingChatThreadRuntime,
  navigateOnboardingRuntime,
  openOnboardingChatPanelRuntime,
  openOnboardingProviderChatRuntime,
  rebuildOnboardingSidebarRuntime,
  renderOnboardingChatMessagesRuntime,
} from './onboarding-view-runtime.js';

let _navigate: unknown = null;
const _onboardingActionRoots = new WeakSet<EventTarget>();
const pendingProfileSaves = new Set<string>();
let onboardingFocusEpoch = 0;

function safeLocalGet(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function safeLocalSet(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch {}
}
function safeLocalRemove(key: string): void {
  try { localStorage.removeItem(key); } catch {}
}
function safeSessionSet(key: string, value: string): void {
  try { sessionStorage.setItem(key, value); } catch {}
}
function safeSessionRemove(key: string): void {
  try { sessionStorage.removeItem(key); } catch {}
}

const ONBOARDING_ACTION_ATTR = 'data-onboarding-action';
const ONBOARDING_ACTION_SELECTOR = `[${ONBOARDING_ACTION_ATTR}]`;

function closestOnboardingAction(target: unknown) {
  return /** @type {HTMLElement | null} */ (
    target && typeof (target as { closest?: unknown }).closest === 'function'
      ? (target as { closest(selector: string): HTMLElement | null }).closest(ONBOARDING_ACTION_SELECTOR)
      : null
  );
}

function handleOnboardingActionClick(event: MouseEvent) {
  const actionEl = closestOnboardingAction(event.target);
  if (!actionEl) return;
  const action = actionEl.getAttribute(ONBOARDING_ACTION_ATTR);
  if (action === 'set-sex') {
    const sex = actionEl.dataset.onboardingSex;
    if (sex === 'male' || sex === 'female') completeOnboardingSex(sex);
    else return;
  } else if (action === 'save-profile') {
    void completeOnboardingProfile();
  } else if (action === 'dismiss-profile') {
    dismissOnboarding();
  } else if (action === 'import-file') {
    openOnboardingImportFilePicker();
  } else if (action === 'open-provider-quiz') {
    openChatProviderQuiz();
  } else if (action === 'dismiss-ai-reminder') {
    dismissAIReminder();
  } else {
    return;
  }
  event.preventDefault();
}

export function installOnboardingActionDelegates(root: EventTarget | null = typeof document !== 'undefined' ? document : null) {
  if (!root || _onboardingActionRoots.has(root)) return;
  _onboardingActionRoots.add(root);
  root.addEventListener('click', handleOnboardingActionClick as EventListener);
}

installOnboardingActionDelegates();

export function configureOnboardingView(options: { navigate?: unknown } = {}) {
  _navigate = typeof options.navigate === 'function' ? options.navigate : null;
}

export function projectOnboardingBanner(): DashboardOnboardingBannerView | null {
  const onboarded = safeLocalGet(profileStorageKey(state.currentProfile, 'onboarded'));
  if (onboarded) return null;
  if (state.profileSex && state.profileDob) {
    safeLocalSet(profileStorageKey(state.currentProfile, 'onboarded'), 'profile-set');
    return null;
  }
  return projectDashboardOnboardingBannerView({
    male: () => state.profileSex === 'male' ? ' active' : '',
    female: () => state.profileSex === 'female' ? ' active' : '',
    dob: () => state.profileDob || '',
  });
}

export function renderOnboardingBanner(): string {
  const view = projectOnboardingBanner();
  return view ? renderDashboardOnboardingHTML(view) : '';
}

export function openOnboardingImportFilePicker() {
  const input = document.getElementById('pdf-input') as HTMLInputElement | null;
  if (!input) {
    showNotification('Import control is not available on this screen.', 'error');
    return;
  }
  input.value = '';
  input.click();
}

export function completeOnboardingSex(sex: unknown) {
  const btns = Array.from(document.querySelectorAll<HTMLElement>('.onboarding-sex-btn'));
  btns.forEach(b => b.classList.remove('active'));
  if (sex !== 'male' && sex !== 'female') return;
  const matched = btns.find(b => b.dataset.onboardingSex === sex);
  if (matched) {
    matched.classList.add('active');
    return;
  }
  if (sex === 'male' && btns[0]) btns[0].classList.add('active');
  if (sex === 'female' && btns[1]) btns[1].classList.add('active');
}

export async function completeOnboardingProfile() {
  const activeSexBtn = document.querySelector<HTMLElement>('.onboarding-sex-btn.active');
  const rawSex = activeSexBtn
    ? (activeSexBtn.dataset.onboardingSex || activeSexBtn.textContent?.trim().toLowerCase() || '')
    : '';
  const sex = rawSex === 'male' || rawSex === 'female' ? rawSex : null;
  const dobInput = document.getElementById('onboarding-dob') as HTMLInputElement | null;
  const dob = dobInput ? dobInput.value.trim() || null : null;
  const profileId = state.currentProfile;
  const dataOwner = state.importedData;
  if (pendingProfileSaves.has(profileId)) return;
  const expected = getProfiles().find(profile => profile.id === profileId);
  const ownsView = () => state.currentProfile === profileId && state.importedData === dataOwner;
  if (!expected) return;
  pendingProfileSaves.add(profileId);
  try {
    if ((sex || dob) && !await updateProfileMeta(profileId, { ...(sex && {sex}), ...(dob && {dob}) }, {expected, canCommit: ownsView})) return;
  } catch {
    return;
  } finally {
    pendingProfileSaves.delete(profileId);
  }
  if (!ownsView()) return;
  safeLocalSet(profileStorageKey(profileId, 'onboarded'), 'profile-set');
  if (sex) state.profileSex = sex;
  if (dob) state.profileDob = dob;
  const data = getActiveData();
  rebuildOnboardingSidebarRuntime(data);
  updateHeaderDates(data);
  navigateOnboardingRuntime('dashboard', data, _navigate);
  showNotification("Profile set up \u2014 you're all set!", 'success');
}

export function dismissOnboarding() {
  safeLocalSet(profileStorageKey(state.currentProfile, 'onboarded'), 'dismissed');
  const banner = document.getElementById('onboarding-banner');
  if (banner) {
    banner.style.transition = tsStateStyles.bannerTransition;
    banner.style.opacity = tsStateStyles.fadeOpacity;
    banner.style.transform = tsStateStyles.bannerTransform;
    setTimeout(() => banner.remove(), 300);
  }
  showNotification('You can set sex and DOB anytime in Settings.', 'info');
}

export function projectAIConnectionReminder(): DashboardOnboardingReminderView | null {
  try {
    if (hasChatResponseBackend()) return null;
  } catch {
    return null;
  }
  const skipKey = `labcharts-onboard-provider-skipped-${state.currentProfile}`;
  const skipped = safeLocalGet(skipKey);
  if (!skipped) return null;
  const dismissKey = profileStorageKey(state.currentProfile, 'ai-reminder-dismissed');
  if (safeLocalGet(dismissKey)) return null;
  return {mode: 'reminder'};
}

export function renderAIConnectionReminder(): string {
  const view = projectAIConnectionReminder();
  return view ? renderDashboardOnboardingHTML(view) : '';
}

export function dismissAIReminder() {
  const dismissKey = profileStorageKey(state.currentProfile, 'ai-reminder-dismissed');
  safeLocalSet(dismissKey, '1');
  const banner = document.getElementById('ai-reminder-banner');
  if (banner) {
    banner.style.transition = tsStateStyles.bannerTransition;
    banner.style.opacity = tsStateStyles.fadeOpacity;
    banner.style.transform = tsStateStyles.bannerTransform;
    setTimeout(() => banner.remove(), 300);
  }
}

export function setOnboardingFocus(mode: unknown) {
  const epoch = ++onboardingFocusEpoch;
  const body = document.body;
  body.classList.remove('cards-focus', 'import-focus');
  if (!mode) return;
  if (mode === 'cards') {
    body.classList.add('cards-focus');
  } else if (mode === 'import') {
    body.classList.add('import-focus');
  }
  if (body.classList.contains('chat-fullscreen')) {
    body.classList.remove('chat-fullscreen');
    safeLocalSet('labcharts-chat-fullscreen', 'false');
  }
  const profileId = state.currentProfile;
  const dataOwner = state.importedData;
  const ownsView = () => epoch === onboardingFocusEpoch
    && state.currentProfile === profileId
    && state.importedData === dataOwner;
  if (mode === 'cards') {
    safeSessionSet(`chat-onboard-force-context-cards-${profileId}`, '1');
    const cards = document.querySelector('.profile-context-cards');
    if (cards) {
      setTimeout(() => { if (ownsView() && cards.isConnected) cards.scrollIntoView?.({ behavior: 'smooth', block: 'start' }); }, 100);
    } else {
      const openChatPanel = openOnboardingChatPanelRuntime();
      if (!openChatPanel) return;
      body.classList.remove('cards-focus');
      Promise.resolve(openChatPanel).then(() => {
        if (!ownsView()) return;
        if (!document.querySelector('#chat-panel .chat-context-cards') && state.chatHistory.length > 0 && createOnboardingChatThreadRuntime()) {
          // Thread creation re-renders the empty-state card set.
        } else {
          renderOnboardingChatMessagesRuntime();
        }
        setTimeout(() => {
          if (!ownsView()) return;
          document.querySelector('#chat-panel .chat-context-cards')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
        }, 100);
      }).catch(() => {});
    }
  } else if (mode === 'import') {
    setTimeout(() => {
      if (!ownsView()) return;
      document.querySelector('.welcome-direct-import-btn, .welcome-primary-panel')?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    }, 100);
  }
}

export function openChatProviderQuiz() {
  const skipKey = `labcharts-onboard-provider-skipped-${state.currentProfile}`;
  safeLocalRemove(skipKey);
  safeSessionSet(`chat-onboard-provider-requested-${state.currentProfile}`, '1');
  safeSessionRemove(`chat-onboard-provider-branch-${state.currentProfile}`);
  openOnboardingProviderChatRuntime();
  renderOnboardingChatMessagesRuntime();
}
