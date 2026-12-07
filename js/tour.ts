// tour.js — Generic spotlight tour engine + app tours + cycle tour

import { state } from './state.js';

type TourPosition = 'center' | 'bottom' | 'top' | 'right' | 'left';
interface TourStep { target: string | null; title: string; text: string; position: TourPosition }
interface ActiveTour { steps: TourStep[]; storageKey: string; currentStep: number }
type TourActionTarget = EventTarget & { closest?: (selector: string) => HTMLElement | null };

import { profileStorageKey } from './profile.js';
import { isStartupNudgeBlocked } from './utils.js';
import { isPublicDemoMode } from './public-demo-mode.js';
import { renderHTML as renderTourPresentation } from './components/TourPresentation.svelte.html.js';
import { projectTourPresentation } from './tour-presentation.js';
import { tourClasses } from './tour-classes.js';
import { getTourComputedStyle, getTourViewportSize, openTourChatPanel, scheduleTourTask } from './tour-runtime.js';
import { bindTourViewportListeners, cancelTourFrame, cancelTourTask, scheduleTourFrame } from './tour-runtime.js';

const EMPTY_TOUR_STEPS: TourStep[] = [
  { target: null, title: 'Welcome to getbased', text: 'This quick tour is for a fresh profile. After the tour, guided chat will help you decide what to add first.', position: 'center' },
  { target: '.welcome-primary-panel', title: 'Start Guided Chat', text: 'Chat is the main path for new profiles. It asks for context only when useful and routes you to import or setup when needed.', position: 'bottom' },
  { target: '.demo-cards', title: 'Try a Populated Profile', text: 'Demo profiles show the full dashboard without adding your own data.', position: 'top' },
  { target: '.profile-compact-btn', title: 'Profiles Stay Separate', text: 'Switch or manage profiles here. Each profile keeps its own data, settings, and tour progress.', position: 'bottom' },
  { target: '.settings-btn', title: 'Settings & Connections', text: 'Configure privacy, AI providers, wearables, sync, and data controls here.', position: 'bottom' },
];

const TOUR_STEPS: TourStep[] = [
  { target: null, title: 'Welcome to getbased', text: 'Health intelligence that\'s actually yours \u2014 five lenses on your biology, one private dashboard. Let\'s take a quick look around.', position: 'center' },
  { target: '.header-import-btn, #drop-zone', title: 'Import Health Data', text: 'Import lab PDFs, report photos, DNA raw data, or getbased JSON. You can also drop files directly onto the page.', position: 'bottom' },
  { target: '.profile-compact-btn', title: 'Profiles & Demo Data', text: 'Switch profiles, manage clients, or load demo data from here. Each profile keeps its own data, settings, and tour progress.', position: 'bottom' },
  { target: '.nav-item[data-category="labs"], #sidebar-toggle, .m-tabbar', title: 'Five Lenses', text: 'Move between Dashboard, Labs, Genome, Body, Light, Insight, and Tips. Desktop uses the sidebar; smaller screens use tabs and the menu.', position: 'right' },
  { target: '.dashboard-greeting', title: 'Dashboard Overview', text: 'The dashboard summarizes the current profile. After import, widgets surface focus areas, priorities, general-information tips, body data, and light context.', position: 'bottom' },
  { target: '.dashboard-sticky-actions', title: 'Customize Widgets', text: 'Use Customize and Add widget to choose the sections that matter for this profile.', position: 'bottom' },
  { target: '.tweaks-btn', title: 'Display Tweaks', text: 'Adjust theme, accent color, density, and motion effects without leaving the current screen.', position: 'bottom' },
  { target: '.settings-btn', title: 'Settings & Connections', text: 'Configure demographics, privacy, AI providers, wearables, sync, and data controls here.', position: 'bottom' },
  { target: '#chat-fab, #chat-panel.open', title: 'Ask AI', text: 'Use chat for guided interpretation, import setup, and follow-up questions. It uses the current profile context when an AI provider is connected.', position: 'left' },
];

const CYCLE_TOUR_STEPS: TourStep[] = [
  { target: null, title: 'Cycle-Aware Lab Interpretation', text: 'getbased tracks your menstrual cycle so AI can interpret hormones, iron, and inflammation in the right context. Here\u2019s what\u2019s available.', position: 'center' },
  { target: '.cycle-summary-card', title: 'Your Cycle at a Glance', text: 'Cycle length, regularity, flow, and contraceptive info \u2014 auto-calculated from your period log when possible.', position: 'bottom' },
  { target: '.cycle-draw-date', title: 'Cycle-Aware Blood Draw Timing', text: 'See cycle-aware timing tips for blood work \u2014 early follicular phase (days 3\u20135) gives the most consistent baseline.', position: 'bottom' },
  { target: '.cycle-draw-phases', title: 'Phase Labels on Lab Dates', text: 'Each lab date is tagged with its cycle phase so you can see how timing may have affected your results.', position: 'bottom' },
  { target: '.cycle-period-log', title: 'Period Log & Symptoms', text: 'Log each period with flow, symptoms, and notes. More entries = better auto-calculated stats and smarter alerts.', position: 'bottom' },
  { target: '.cycle-alert', title: 'Smart Alerts', text: 'Perimenopause pattern detection and heavy-flow iron alerts \u2014 cross-referencing your cycle with your lab results.', position: 'bottom' },
  { target: '.chart-layers-wrapper', title: 'Phase Bands on Charts', text: 'Toggle cycle phase bands in the Layers dropdown to see menstrual, follicular, ovulatory, and luteal shading on your charts.', position: 'bottom' },
  { target: '#chat-fab', title: 'AI Knows Your Cycle', text: 'The AI chat factors in your cycle phase when interpreting every marker \u2014 ask it about any result for phase-aware insights.', position: 'left' },
];

const CYCLE_SURFACE_TARGETS = [
  '.cycle-summary-card',
  '.cycle-draw-date',
  '.cycle-draw-phases',
  '.cycle-period-log',
  '.cycle-alert',
];

// Active tour state
let activeTour: ActiveTour | null = null;
let pendingFrameId: number | null = null;
let pendingEmptyChatTimer: number | ReturnType<typeof setTimeout> | null = null;
let unbindViewportListeners: (() => void) | null = null;
let tourKeydownHandler: ((event: KeyboardEvent) => void) | null = null;
let tourReturnFocusTarget: HTMLElement | null = null;
let currentRepositionStep: (() => void) | null = null;
const completedToursInSession = new Set<string>();

const TOUR_ACTION_ATTR = 'data-tour-action';
const TOUR_ACTION_SELECTOR = `[${TOUR_ACTION_ATTR}]`;

function closestTourAction(target: TourActionTarget | null) {
  return (
    target && typeof target.closest === 'function'
      ? target.closest(TOUR_ACTION_SELECTOR)
      : null
  );
}

function handleTourActionClick(event: Event) {
  const actionEl = closestTourAction(event.target);
  if (!actionEl) return;
  const action = actionEl.getAttribute(TOUR_ACTION_ATTR);
  if (action === 'end') {
    endTour();
  } else if (action === 'go') {
    const index = Number(actionEl.dataset.tourIndex);
    if (!Number.isInteger(index)) return;
    goToStep(index);
  } else {
    return;
  }
  event.preventDefault();
}

function profileKey(suffix: string) {
  return profileStorageKey(state.currentProfile, suffix);
}

function isTourCompleted(storageKey: string) {
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(storageKey);
  } catch (_) {
    return completedToursInSession.has(storageKey);
  }
  if (stored === 'completed') return true;
  // Older encrypted installs could leave UI-only tour flags as ciphertext.
  // Tour keys only ever persist the completed marker, so normalize the
  // legacy wrapper instead of reopening the walkthrough after encryption is
  // disabled.
  if (typeof stored === 'string' && stored.startsWith('v1:')) {
    try { localStorage.setItem(storageKey, 'completed'); } catch (_) {}
    return true;
  }
  return completedToursInSession.has(storageKey);
}

function _isActiveProfileDemo() {
  try {
    const profiles = JSON.parse(localStorage.getItem('labcharts-profiles') || '[]') as unknown;
    if (!Array.isArray(profiles)) return false;
    const activeId = state.currentProfile || localStorage.getItem('labcharts-active-profile');
    const active = profiles.find((p: { id?: unknown; tags?: unknown }) => p && p.id === activeId);
    return Array.isArray(active?.tags) && active.tags.includes('demo');
  } catch (_) { return false; }
}

function isTourTargetVisible(el: Element | null) {
  if (!el) return false;
  const rect = el.getBoundingClientRect();
  const style = getTourComputedStyle(el);
  const { width: viewportWidth } = getTourViewportSize();
  return rect.width > 0 &&
    rect.height > 0 &&
    rect.right > 0 &&
    rect.left < viewportWidth &&
    style.display !== 'none' &&
    style.visibility !== 'hidden' &&
    style.opacity !== '0';
}

function getTourTargetElement(target: string | null) {
  if (!target) return null;
  try {
    return Array.from(document.querySelectorAll(target)).find(isTourTargetVisible) || null;
  } catch (_) {
    return null;
  }
}

function isStartupTourKey(storageKey: string) {
  return storageKey === profileKey('emptyTour') || storageKey === profileKey('tour');
}

function cancelPendingTourFrame() {
  if (pendingFrameId !== null) {
    cancelTourFrame(pendingFrameId);
    pendingFrameId = null;
  }
}

function cancelPendingEmptyChatTimer() {
  if (pendingEmptyChatTimer !== null) {
    cancelTourTask(pendingEmptyChatTimer);
    pendingEmptyChatTimer = null;
  }
}

function cleanupTourListeners() {
  cancelPendingTourFrame();
  currentRepositionStep = null;
  if (unbindViewportListeners) {
    unbindViewportListeners();
    unbindViewportListeners = null;
  }
  if (tourKeydownHandler && typeof document !== 'undefined') {
    document.removeEventListener('keydown', tourKeydownHandler, true);
    tourKeydownHandler = null;
  }
}

function scheduleRepositionStep() {
  if (!activeTour || !currentRepositionStep) return;
  if (!document.getElementById('tour-overlay')) {
    cleanupTourListeners();
    activeTour = null;
    tourReturnFocusTarget = null;
    return;
  }
  cancelPendingTourFrame();
  pendingFrameId = scheduleTourFrame(() => {
    pendingFrameId = null;
    currentRepositionStep?.();
  });
}

function bindTourListeners() {
  cleanupTourListeners();
  unbindViewportListeners = bindTourViewportListeners(scheduleRepositionStep);
  if (typeof document === 'undefined') return;
  tourKeydownHandler = (event: KeyboardEvent) => {
    const overlay = document.getElementById('tour-overlay');
    const tooltip = document.getElementById('tour-tooltip');
    if (!activeTour || !overlay || !tooltip) {
      cleanupTourListeners();
      return;
    }
    if (document.getElementById('legal-consent-overlay') || document.querySelector('.modal-overlay.show, .confirm-overlay.show')) {
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      endTour();
      return;
    }
    if (event.key === 'Tab') {
      const focusables = Array.from(
        tooltip.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'),
      );
      if (focusables.length === 0) return;
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const active = document.activeElement;
      if (!tooltip.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    }
  };
  document.addEventListener('keydown', tourKeydownHandler, true);
}

function captureTourReturnFocus() {
  if (typeof document === 'undefined' || typeof HTMLElement === 'undefined') return null;
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || active === document.body || active === document.documentElement) return null;
  if (active.closest('#tour-tooltip')) return tourReturnFocusTarget;
  return active;
}

function runTour(steps: TourStep[], storageKey: string, auto: boolean | undefined) {
  if (document.getElementById('legal-consent-overlay')) return false;
  if (auto && activeTour) return false;
  if (auto && document.querySelector('.modal-overlay.show')) return false;
  if (auto && document.querySelector('.confirm-overlay.show, [data-modal-focus-trap]')) return false;
  if (auto && isStartupTourKey(storageKey) && isStartupNudgeBlocked()) return false;
  if (auto && isTourCompleted(storageKey)) return false;
  // Demo profiles are exploration sandboxes — re-firing the welcome
  // tour every time the user picks a different demo is noise. Manual
  // tour invocation (auto=false) still works on demo profiles.
  if (auto && _isActiveProfileDemo()) return false;

  // Filter out steps whose target element is missing or hidden (except null/center steps).
  const filteredSteps = steps.filter(s => s.target === null || getTourTargetElement(s.target));
  if (filteredSteps.length === 0) return false;

  cancelPendingEmptyChatTimer();
  cleanupTourListeners();
  tourReturnFocusTarget = captureTourReturnFocus();

  // Remove any partial leftover tour DOM nodes so creation is atomic.
  const existingOverlay = document.getElementById('tour-overlay');
  const existingSpotlight = document.getElementById('tour-spotlight');
  const existingTooltip = document.getElementById('tour-tooltip');
  if (!(existingOverlay && existingSpotlight && existingTooltip)) {
    existingOverlay?.remove();
    existingSpotlight?.remove();
    existingTooltip?.remove();
  }

  activeTour = { steps: filteredSteps, storageKey, currentStep: 0 };

  // Create overlay elements if not already in DOM
  if (!document.getElementById('tour-overlay')) {
    const overlay = document.createElement('div');
    overlay.id = 'tour-overlay';
    overlay.className = tourClasses('tour-overlay');
    overlay.addEventListener('click', e => {
      if (e.target === overlay) endTour();
    });
    document.body.appendChild(overlay);

    const spotlight = document.createElement('div');
    spotlight.id = 'tour-spotlight';
    spotlight.className = tourClasses('tour-spotlight');
    document.body.appendChild(spotlight);

    const tooltip = document.createElement('div');
    tooltip.id = 'tour-tooltip';
    tooltip.className = tourClasses('tour-tooltip');
    tooltip.setAttribute('role', 'dialog');
    tooltip.setAttribute('aria-modal', 'true');
    tooltip.setAttribute('aria-labelledby', 'tour-tooltip-heading');
    tooltip.addEventListener('click', handleTourActionClick);
    document.body.appendChild(tooltip);
  }

  const overlay = document.getElementById('tour-overlay');
  const spotlight = document.getElementById('tour-spotlight');
  const tooltip = document.getElementById('tour-tooltip');
  if (!overlay || !spotlight || !tooltip) {
    activeTour = null;
    tourReturnFocusTarget = null;
    return false;
  }
  overlay.style.display = 'block';
  spotlight.style.display = 'block';
  tooltip.style.display = 'block';

  bindTourListeners();
  goToStep(0);
  return true;
}

function goToStep(index: number) {
  if (!activeTour) return;
  const steps = activeTour.steps;
  if (!Number.isInteger(index) || index < 0 || index >= steps.length) return;
  cancelPendingTourFrame();
  currentRepositionStep = null;
  activeTour.currentStep = index;
  const step = steps[index]!;
  const spotlight = document.getElementById('tour-spotlight');
  const tooltip = document.getElementById('tour-tooltip');
  if (!spotlight || !tooltip) return;

  const isLast = index === steps.length - 1;

  tooltip.innerHTML = renderTourPresentation(projectTourPresentation(step, index, steps.length));

  if (step.target === null) {
    // Welcome step — no spotlight, center tooltip
    spotlight.style.display = 'none';
    tooltip.style.left = '50%';
    tooltip.style.top = '50%';
    tooltip.style.transform = 'translate(-50%, -50%)';
    if (!tooltip.contains(document.activeElement)) {
      (tooltip.querySelector('.tour-btn-primary, button') as HTMLElement | null)?.focus?.();
    }
    return;
  }

  // Find target element
  const el = getTourTargetElement(step.target);
  if (!el) {
    // Target not found — skip to next or end
    if (!isLast) goToStep(index + 1);
    else endTour();
    return;
  }

  el.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });

  const positionTargetStep = () => {
    if (!activeTour || activeTour.steps[activeTour.currentStep] !== step) return;
    if (!el.isConnected || !isTourTargetVisible(el)) return;
    const rect = el.getBoundingClientRect();
    const pad = 8;

    // Position spotlight
    spotlight.style.display = 'block';
    spotlight.style.left = (rect.left - pad) + 'px';
    spotlight.style.top = (rect.top - pad) + 'px';
    spotlight.style.width = (rect.width + pad * 2) + 'px';
    spotlight.style.height = (rect.height + pad * 2) + 'px';

    // Position tooltip
    tooltip.style.transform = 'none';
    positionTooltip(rect, step.position);
  };

  currentRepositionStep = positionTargetStep;
  positionTargetStep();
  pendingFrameId = scheduleTourFrame(() => {
    pendingFrameId = null;
    positionTargetStep();
  });
  if (!tooltip.contains(document.activeElement)) {
    (tooltip.querySelector('.tour-btn-primary, button') as HTMLElement | null)?.focus?.();
  }
}

function positionTooltip(rect: DOMRect, position: TourPosition) {
  const tooltip = document.getElementById('tour-tooltip');
  if (!tooltip) return;
  const gap = 12;
  const pad = 8;
  const { width: vw, height: vh } = getTourViewportSize();

  // Temporarily make tooltip visible to measure it
  tooltip.style.left = '0';
  tooltip.style.top = '0';
  const tw = tooltip.offsetWidth;
  const th = tooltip.offsetHeight;

  let left, top;
  const spotLeft = rect.left - pad;
  const spotTop = rect.top - pad;
  const spotRight = rect.right + pad;
  const spotBottom = rect.bottom + pad;

  if (position === 'bottom' && spotBottom + gap + th <= vh) {
    top = spotBottom + gap;
    left = spotLeft + (rect.width + pad * 2 - tw) / 2;
  } else if (position === 'right' && spotRight + gap + tw <= vw) {
    left = spotRight + gap;
    top = spotTop + (rect.height + pad * 2 - th) / 2;
  } else if (position === 'left' && spotLeft - gap - tw >= 0) {
    left = spotLeft - gap - tw;
    top = spotTop + (rect.height + pad * 2 - th) / 2;
  } else if (position === 'top' && spotTop - gap - th >= 0) {
    top = spotTop - gap - th;
    left = spotLeft + (rect.width + pad * 2 - tw) / 2;
  } else {
    // Fallback: place below
    top = spotBottom + gap;
    left = spotLeft + (rect.width + pad * 2 - tw) / 2;
    // If still doesn't fit below, place above
    if (top + th > vh) top = spotTop - gap - th;
  }

  // Clamp within viewport
  left = Math.max(12, Math.min(left, vw - tw - 12));
  top = Math.max(12, Math.min(top, vh - th - 12));

  tooltip.style.left = left + 'px';
  tooltip.style.top = top + 'px';
}

export function startEmptyTour(auto?: boolean) {
  if (auto && isPublicDemoMode()) return false;
  return runTour(EMPTY_TOUR_STEPS, profileKey('emptyTour'), auto);
}

export function startTour(auto?: boolean) {
  if (auto && isPublicDemoMode()) return false;
  return runTour(TOUR_STEPS, profileKey('tour'), auto);
}

export function startGuidedTour(auto?: boolean) {
  if (auto && isPublicDemoMode()) return false;
  return getTourTargetElement('.welcome-primary-panel')
    ? startEmptyTour(auto)
    : startTour(auto);
}

export function startCycleTour(auto?: boolean) {
  if (auto && isPublicDemoMode()) return false;
  if (!CYCLE_SURFACE_TARGETS.some(target => getTourTargetElement(target))) return false;
  return runTour(CYCLE_TOUR_STEPS, profileKey('cycleTour'), auto);
}

export function goToTourStep(index: number) {
  goToStep(index);
}

export function endTour({ openEmptyChat = true }: { openEmptyChat?: boolean } = {}) {
  const shouldOpenEmptyChat = openEmptyChat && activeTour?.storageKey === profileKey('emptyTour') &&
    !state.importedData?.entries?.length &&
    state.chatHistory.length === 0;
  const finishedProfile = state.currentProfile;
  const finishedData = state.importedData;
  const returnFocusTarget = tourReturnFocusTarget;
  tourReturnFocusTarget = null;
  cancelPendingEmptyChatTimer();
  cleanupTourListeners();
  if (activeTour) {
    const key = activeTour.storageKey;
    try {
      localStorage.setItem(key, 'completed');
      completedToursInSession.delete(key);
    } catch (_) {
      completedToursInSession.add(key);
    }
  }
  activeTour = null;
  const overlay = document.getElementById('tour-overlay');
  const spotlight = document.getElementById('tour-spotlight');
  const tooltip = document.getElementById('tour-tooltip');
  if (overlay) overlay.remove();
  if (spotlight) spotlight.remove();
  if (tooltip) tooltip.remove();
  if (!shouldOpenEmptyChat && returnFocusTarget && returnFocusTarget.isConnected) {
    try { returnFocusTarget.focus(); } catch (_) {}
  }
  if (shouldOpenEmptyChat) {
    pendingEmptyChatTimer = scheduleTourTask(() => {
      pendingEmptyChatTimer = null;
      if (activeTour) return;
      if (state.currentProfile !== finishedProfile || state.importedData !== finishedData) return;
      if (state.importedData?.entries?.length || state.chatHistory.length > 0) return;
      if (document.getElementById('legal-consent-overlay') || document.querySelector('.modal-overlay.show')) return;
      const panel = document.getElementById('chat-panel');
      if (!panel?.classList.contains('open')) openTourChatPanel();
    }, 250);
  }
}
