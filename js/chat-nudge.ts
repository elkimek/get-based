// chat-nudge.js — Chat FAB nudge badge state

import { state } from './state.js';
import { getProfiles } from './profile.js';
import { isAIPaused } from './api.js';
import { hasChatResponseBackend } from './chat-backend-selection.js';
import { healthGoalList } from './health-goals-utils.js';
import { hasCardContent } from './utils.js';

const NUDGE_LABELS: Record<string, string> = {
  profile: 'Ask AI — finish setting up your profile',
  api: 'Ask AI — connect an AI provider',
  data: 'Ask AI — import lab data to get started',
  context: 'Ask AI — add lifestyle context for better insights',
};

function chatNudgeStorageKey() {
  return `labcharts-chat-nudge-${state.currentProfile || 'default'}`;
}

/**
 * Show/hide the unread badge + gentle pulse on the chat FAB.
 * Stages:
 *   'profile' — no name/sex set yet (first visit)
 *   'api'     — no AI provider connected
 *   'data'    — API connected but no lab data imported
 *   'context' — data imported, nudge to fill context cards
 *   null      — clear the nudge
 */
export function setChatNudge(stage: string | null | undefined) {
  const fab = document.getElementById('chat-fab');
  if (!fab) return;
  let badge = fab.querySelector('.chat-fab-badge');
  const key = chatNudgeStorageKey();
  if (stage) {
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'chat-fab-badge';
      badge.setAttribute('aria-hidden', 'true');
      fab.appendChild(badge);
    }
    fab.classList.add('chat-fab-nudge');
    const label = NUDGE_LABELS[stage] || 'Ask AI';
    fab.setAttribute('aria-label', label);
    fab.setAttribute('title', label);
    localStorage.setItem(key, stage);
    localStorage.setItem('labcharts-chat-nudge', stage);
  } else {
    if (badge) badge.remove();
    fab.classList.remove('chat-fab-nudge');
    fab.setAttribute('aria-label', 'Ask AI');
    fab.setAttribute('title', 'Ask AI');
    localStorage.removeItem(key);
    localStorage.removeItem('labcharts-chat-nudge');
  }
}

export function dismissCurrentChatNudge() {
  const currentNudge = localStorage.getItem(chatNudgeStorageKey()) || localStorage.getItem('labcharts-chat-nudge');
  if (currentNudge && currentNudge !== 'profile') {
    localStorage.setItem(`labcharts-chat-nudge-dismissed-${state.currentProfile}`, currentNudge);
    setChatNudge(null);
  }
}

/** Check state and show appropriate nudge if user hasn't dismissed it. */
export function updateChatNudge() {
  if (isAIPaused()) {
    setChatNudge(null);
    return;
  }
  const dismissed = localStorage.getItem(`labcharts-chat-nudge-dismissed-${state.currentProfile}`);
  const hasData = state.importedData?.entries?.length! > 0;
  const currentP = getProfiles().find(p => p.id === state.currentProfile);
  const hasProfile = currentP?.name && currentP.name !== 'Default' && state.profileSex;

  if (!hasProfile) {
    // Stage 0: no profile — always nudge (can't dismiss)
    setChatNudge('profile');
  } else if (!hasChatResponseBackend()) {
    if (dismissed !== 'api') setChatNudge('api');
    else setChatNudge(null);
  } else if (!hasData) {
    if (dismissed !== 'data') setChatNudge('data');
    else setChatNudge(null);
  } else {
    const contextCardsSkipped = localStorage.getItem(`labcharts-onboard-context-cards-skipped-${state.currentProfile}`) === '1';
    const contextCardsDone = localStorage.getItem(`labcharts-onboard-context-cards-done-${state.currentProfile}`) === '1';
    const data = state.importedData as Record<string, unknown> | null | undefined;
    const filledCards = ['diagnoses', 'diet', 'exercise', 'sleepRest', 'lightCircadian', 'stress', 'loveLife', 'environment', 'healthGoals']
      .filter(k => {
        if (!data) return false;
        if (k === 'healthGoals') return healthGoalList(data.healthGoals).length > 0;
        if (k === 'environment') {
          const assessments = data.emfAssessments;
          return hasCardContent(data.environment)
            || (Array.isArray(assessments) && assessments.length > 0)
            || hasCardContent(data.emfAssessment);
        }
        return hasCardContent(data[k]);
      }).length;
    if (!contextCardsSkipped && !contextCardsDone && filledCards < 3 && dismissed !== 'context') setChatNudge('context');
    else setChatNudge(null);
  }
}
