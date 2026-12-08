// app-event-listeners.js - app-wide DOM event and refresh wiring

import { state } from './state.js';
import { registerRefreshCallback } from './data.js';
import { buildSidebar } from './nav.js';
import { endTour } from './tour.js';
import { getModalFocusables } from './modal-focusable.js';

export interface AppEventListenerDependencies {
  closeChangelog: () => unknown; closeChatPanel: () => unknown; closeClientList: () => unknown;
  closeEMFInterpretation: () => unknown; closeFeedbackModal: () => unknown; closeImportModal: () => unknown;
  closeLightEnvironmentAssessment: () => unknown; closeMobileSidebar: () => unknown; closeModal: () => unknown;
  closeReportBuilder: () => unknown; closeRestoreMnemonicDialog: () => unknown; closeSettingsModal: () => unknown;
  closeSummaryModal: () => unknown; closeSyncSetup: () => unknown; closeTweaksPanel: () => unknown;
  navigate: (route: string) => unknown; toggleChatPanel: () => unknown; updateChatNudge: () => unknown;
}
type EscapeCloseAction = Exclude<keyof AppEventListenerDependencies, 'navigate' | 'toggleChatPanel' | 'updateChatNudge'>;

let globalEventsBound = false;
let mouseDownInsideModal = false;
const APP_MODAL_OVERLAY_SELECTOR = '.modal-overlay.show,.confirm-overlay.show,.tweaks-overlay.show,[data-modal-focus-trap]';
const appEventListenerDeps: AppEventListenerDependencies = {
  closeChangelog: () => {},
  closeChatPanel: () => {},
  closeClientList: () => {},
  closeEMFInterpretation: () => {},
  closeFeedbackModal: () => {},
  closeImportModal: () => {},
  closeLightEnvironmentAssessment: () => {},
  closeMobileSidebar: () => {},
  closeModal: () => {},
  closeReportBuilder: () => {},
  closeRestoreMnemonicDialog: () => {},
  closeSettingsModal: () => {},
  closeSummaryModal: () => {},
  closeSyncSetup: () => {},
  closeTweaksPanel: () => {},
  navigate: (..._args: unknown[]) => {},
  toggleChatPanel: () => {},
  updateChatNudge: () => {},
};
const ESCAPE_CLOSE_ACTIONS: [string, EscapeCloseAction][] = [
  ['sync-restore-overlay', 'closeRestoreMnemonicDialog'],
  ['sync-setup-overlay', 'closeSyncSetup'],
  ['summary-modal-overlay', 'closeSummaryModal'],
  ['chat-panel', 'closeChatPanel'],
  ['import-modal-overlay', 'closeImportModal'],
  ['changelog-modal-overlay', 'closeChangelog'],
  ['report-builder-overlay', 'closeReportBuilder'],
  ['client-list-overlay', 'closeClientList'],
  ['feedback-modal-overlay', 'closeFeedbackModal'],
  ['settings-modal-overlay', 'closeSettingsModal'],
  ['tweaks-panel-overlay', 'closeTweaksPanel'],
  ['light-env-assessment-overlay', 'closeLightEnvironmentAssessment'],
  ['modal-overlay', 'closeModal'],
];

export function configureAppEventListeners(deps: Partial<AppEventListenerDependencies> | null = {}) {
  const previous = { ...appEventListenerDeps };
  for (const [name, value] of Object.entries(deps || {})) {
    if (Object.prototype.hasOwnProperty.call(appEventListenerDeps, name) && typeof value === 'function') {
      (appEventListenerDeps as { [Name in keyof AppEventListenerDependencies]: unknown })[name as keyof AppEventListenerDependencies] = value;
    }
  }
  return previous;
}

function nudgeModal(overlay: Element) {
  const modal = overlay.firstElementChild;
  if (!modal) return;
  modal.classList.add("modal-nudge");
  modal.addEventListener("animationend", () => modal.classList.remove("modal-nudge"), { once: true });
}

function modalDismissProtected(overlay: Element | null | undefined) {
  return !!overlay?.hasAttribute('data-modal-dismiss-protected');
}

function topmostModalOverlay() {
  const overlays = document.querySelectorAll(APP_MODAL_OVERLAY_SELECTOR);
  return (overlays[overlays.length - 1] || null) as HTMLElement | null;
}

function clickTopmostModalClose(overlay: Element | null | undefined) {
  const closeButton = (overlay?.querySelector('.modal-close:not([disabled])')) as HTMLElement | null | undefined;
  closeButton?.click();
  return !!closeButton;
}

function reportAppEventListenerError(label: string, err: unknown) {
  console.error(`[app-event-listeners] ${label} failed:`, err);
}

function runAppEventListener(label: string, action: () => unknown) {
  try {
    const result = action();
    if (!result) return;
    const maybePromise = (result as { catch?: unknown });
    if (typeof maybePromise.catch === 'function') {
      (maybePromise.catch as (onRejected: (err: unknown) => unknown) => unknown)((err) => reportAppEventListenerError(label, err));
    }
  } catch (err) {
    reportAppEventListenerError(label, err);
  }
}

function handleModalWheel(e: WheelEvent) {
  const target = e.target instanceof Element ? e.target : null;
  if (!target) return;
  const overlay = target.closest(".modal-overlay.show, .chat-backdrop.open");
  if (!overlay) return;
  if (!e.deltaY) return;
  // Let the nearest eligible surface that can move in this direction consume
  // the wheel. A non-scrolling child (or a child at its edge) must not trap the
  // wheel before a scrollable modal ancestor gets it.
  const selector = ".chat-personality-custom-textarea, .light-setup-focus-body, .settings-content, .import-benchmarks-body, .dashboard-marker-widget-grid, .dashboard-biometric-widget-grid, .report-builder-scroll, .report-ai-summary-text, .nutrition-comparison-models, .legal-consent-modal, .modal, .chat-messages, .chat-thread-list, .cl-list, .cl-form-body, .cl-form, .pii-diff-left, .pii-diff-right, .dna-preview-body";
  let scrollable = target.closest(selector);
  while (scrollable && overlay.contains(scrollable)) {
    const hasOverflow = scrollable.scrollHeight > scrollable.clientHeight + 1;
    const canScrollUp = hasOverflow && e.deltaY < 0 && scrollable.scrollTop > 0;
    const canScrollDown = hasOverflow && e.deltaY > 0
      && scrollable.scrollTop + scrollable.clientHeight < scrollable.scrollHeight - 1;
    if (canScrollUp || canScrollDown) return;
    scrollable = scrollable.parentElement?.closest(selector) || null;
  }
  e.preventDefault();
}

function handleMouseDown(e: MouseEvent) {
  mouseDownInsideModal = e.target instanceof Element
    && !!e.target.closest('.modal, .confirm-dialog, #chat-panel, .emf-interp-modal');
}

function handleDocumentClick(e: MouseEvent) {
  // If mousedown started inside a modal, don't close on backdrop click (#87)
  if (mouseDownInsideModal) {
    mouseDownInsideModal = false;
    return;
  }
  // Read-only modals close on backdrop click. Editors with unsaved or costly
  // work can opt out and provide their own explicit close flow.
  if ((e.target as HTMLElement).id === "modal-overlay") {
    if ((e.target as HTMLElement).querySelector('.supp-form')) clickTopmostModalClose(e.target as Element);
    else if (modalDismissProtected(e.target as Element) && (e.target as HTMLElement).hasAttribute('data-modal-background-dismissible')) clickTopmostModalClose(e.target as Element);
    else if (modalDismissProtected(e.target as Element)) nudgeModal(e.target as Element);
    else appEventListenerDeps.closeModal();
    return;
  }
  if ((e.target as HTMLElement).id === "light-env-assessment-overlay") { appEventListenerDeps.closeLightEnvironmentAssessment(); return; }
  if ((e.target as HTMLElement).id === "changelog-modal-overlay") { appEventListenerDeps.closeChangelog(); return; }
  if ((e.target as HTMLElement).id === "report-builder-overlay") { appEventListenerDeps.closeReportBuilder(); return; }
  // Auto-save modals close on backdrop click.
  if ((e.target as HTMLElement).id === "settings-modal-overlay") { appEventListenerDeps.closeSettingsModal(); return; }
  // Work-in-progress modals nudge instead of closing.
  const nudgeIds = ["import-modal-overlay", "feedback-modal-overlay"];
  if (nudgeIds.includes((e.target as HTMLElement).id)) { nudgeModal(e.target as Element); return; }
  // Client List nudges if editing form, closes if browsing list.
  if ((e.target as HTMLElement).id === "client-list-overlay") {
    if (document.querySelector('.cl-form')) nudgeModal(e.target as Element);
    else appEventListenerDeps.closeClientList();
    return;
  }
  // Feature overlays that are not part of the original shell registry still
  // get consistent backdrop behavior through their own visible close action.
  const genericOverlay = e.target instanceof HTMLElement
    && e.target.matches('.modal-overlay.show,.confirm-overlay.show,.tweaks-overlay.show')
    ? e.target
    : null;
  if (genericOverlay && genericOverlay === topmostModalOverlay()) {
    if (genericOverlay.hasAttribute('data-modal-lifecycle-managed')) return;
    if (modalDismissProtected(genericOverlay)) nudgeModal(genericOverlay);
    else clickTopmostModalClose(genericOverlay);
    return;
  }
  // Chat backdrop is pointer-events: none; clicks never reach it.
  const dd = document.getElementById("corr-options");
  const si = document.getElementById("corr-search");
  if (dd && si && !dd.contains(e.target as Node) && e.target !== si) dd.classList.remove("show");
}

function handleRoleButtonKeydown(e: KeyboardEvent) {
  if (e.key !== "Enter" && e.key !== " ") return;
  if (e.defaultPrevented) return;
  const t = e.target;
  if (!(t instanceof HTMLElement)) return;
  if (t.getAttribute('role') !== 'button') return;
  if (t.tabIndex < 0) return;
  // Skip native interactives; they handle Space/Enter themselves.
  const tag = t.tagName;
  if (tag === 'BUTTON' || tag === 'A' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
  // Don't fire twice if the element already has its own keydown wiring.
  if (t.hasAttribute('onkeydown') || t.hasAttribute('data-category-page-action') || t.hasAttribute('data-chat-key-action') || t.hasAttribute('data-chat-message-action') || t.hasAttribute('data-cl-key-action') || t.hasAttribute('data-dna-action')) return;
  e.preventDefault();
  t.click();
}

function handleAppKeydown(e: KeyboardEvent) {
  if (e.key === "Escape") {
    // A local dialog handler owns an Escape it has already consumed.
    if (e.defaultPrevented) return;
    // Passphrase overlay should not be dismissible via Escape.
    const passphraseOverlay = document.getElementById("passphrase-overlay");
    if (passphraseOverlay && passphraseOverlay.style.display === 'flex') return;
    const topOverlay = topmostModalOverlay();
    // Appended workflows install their own Escape handler so their cleanup
    // callback (camera tracks, live listeners, draft confirmation, etc.) runs.
    if (topOverlay?.hasAttribute('data-modal-lifecycle-managed')) return;
    const aiDecisionOverlay = [
      'cloud-ai-consent-overlay',
      'ai-route-confirmation-overlay',
      'ai-transparency-overlay',
    ].map(id => document.getElementById(id)).find(overlay => overlay?.classList.contains('show'));
    if (aiDecisionOverlay) {
      const cancel = aiDecisionOverlay.querySelector(
        '[data-ai-processing-action="cancel"], [data-cloud-ai-consent-action="cancel"]',
      );
      if (cancel instanceof HTMLElement) cancel.click();
      return;
    }
    const tourOverlay = document.getElementById("tour-overlay");
    if (tourOverlay) { endTour(); return; }
    const sidebarNav = document.getElementById("sidebar-nav");
    if (sidebarNav && sidebarNav.classList.contains("mobile-open")) { appEventListenerDeps.closeMobileSidebar(); return; }
    // Prefer the visible dialog's own close/back action. This keeps nested
    // workflows (preview -> editor, detail -> parent) on their intended route
    // and also covers feature overlays that are newer than this shell file.
    if (topOverlay && clickTopmostModalClose(topOverlay)) {
      // Keep one Escape from closing both a child and its parent modal.
      e.stopImmediatePropagation();
      return;
    }
    // A focus-trap owner may deliberately make Escape non-dismissable (for
    // example an in-progress privacy review), or may need to run teardown in
    // its own later key listener. Never fall through and close a dialog behind
    // that topmost surface.
    if (topOverlay?.hasAttribute('data-modal-focus-trap')) {
      nudgeModal(topOverlay);
      return;
    }
    const emfInterpOverlay = document.getElementById('emf-interp-overlay');
    if (emfInterpOverlay && emfInterpOverlay.classList.contains("show")) { appEventListenerDeps.closeEMFInterpretation(); return; }
    const promptOverlay = document.getElementById("prompt-dialog-overlay");
    if (promptOverlay && promptOverlay.classList.contains("show")) {
      if (promptOverlay.dataset.escapeOwner) return;
      promptOverlay.classList.remove("show");
      return;
    }
    const confirmOverlay = document.getElementById("confirm-dialog-overlay");
    if (confirmOverlay && confirmOverlay.classList.contains("show")) {
      if (confirmOverlay.dataset.escapeOwner) return;
      confirmOverlay.classList.remove("show");
      return;
    }
    const activeEl = document.activeElement;
    if (activeEl instanceof HTMLInputElement && activeEl.id === 'chat-thread-search' && activeEl.value) {
      e.preventDefault();
      activeEl.value = '';
      activeEl.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    for (const [id, actionName] of ESCAPE_CLOSE_ACTIONS) {
      const overlay = document.getElementById(id);
      const openClass = id === 'chat-panel' ? 'open' : 'show';
      if (!overlay?.classList.contains(openClass)) continue;
      if (id === 'import-modal-overlay' && document.getElementById('import-modal')?.innerHTML.trim()) return;
      const action = appEventListenerDeps[actionName];
      runAppEventListener(actionName, action);
      return;
    }
    const anonymousOverlays = document.querySelectorAll('.modal-overlay.show:not([id])');
    if (anonymousOverlays.length > 0) {
      anonymousOverlays[anonymousOverlays.length - 1]!.remove();
      return;
    }
    return;
  }

  // Focus trap for open modals. Sync overlays use `.confirm-overlay` too.
  if (e.key === "Tab") {
    const ov = topmostModalOverlay();
    if (ov?.hasAttribute('data-modal-lifecycle-managed')) return;
    if (ov) {
        const modal = ov.querySelector('[role="dialog"]') || ov.querySelector('.modal') || ov.querySelector('.confirm-dialog') || ov;
        const focusable = getModalFocusables(modal);
        if (focusable.length === 0) {
          e.preventDefault();
          return;
        }
        const first = (focusable[0] as HTMLElement);
        const last = (focusable[focusable.length - 1] as HTMLElement);
        if (!modal.contains(document.activeElement)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        } else if (e.shiftKey) { if (document.activeElement === first) { e.preventDefault(); last.focus(); } }
        else if (document.activeElement === last) { e.preventDefault(); first.focus(); }
        return;
    }
  }
  // Skip shortcuts when typing in an input/textarea, when modifier keys are
  // held, or while a modal/blocking overlay owns keyboard interaction.
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const active = document.activeElement;
  const tag = active?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (active instanceof HTMLElement && active.isContentEditable)) return;
  if (topmostModalOverlay()) return;
  const blockingPassphrase = document.getElementById("passphrase-overlay");
  if (blockingPassphrase && blockingPassphrase.style.display === 'flex') return;
  if (document.getElementById("legal-consent-overlay") || document.getElementById("tour-overlay")) return;
  const openChatPanel = document.getElementById('chat-panel')?.classList.contains('open') ? document.getElementById('chat-panel') : null;
  if (e.key === "c" || e.key === "C") {
    if (openChatPanel && active instanceof Node && openChatPanel.contains(active)) return;
    e.preventDefault();
    appEventListenerDeps.toggleChatPanel();
  }
  if (e.key === "/") {
    e.preventDefault();
    if (openChatPanel) {
      const railOpen = document.getElementById('chat-thread-rail')?.classList.contains('open');
      const target = (railOpen ? document.getElementById('chat-thread-search') : document.getElementById('chat-input')) as HTMLInputElement | HTMLTextAreaElement | null;
      if (target && !target.disabled) { target.focus(); if ('select' in target && railOpen) target.select(); return; }
    }
    const sb = (document.getElementById("sidebar-search") as HTMLInputElement | null);
    if (sb) { sb.focus(); sb.select(); }
  }
}

export function installGlobalEventListeners() {
  if (globalEventsBound) return;
  globalEventsBound = true;
  document.addEventListener("wheel", handleModalWheel, { passive: false });
  document.addEventListener("mousedown", handleMouseDown);
  document.addEventListener("click", handleDocumentClick);
  document.addEventListener("keydown", handleRoleButtonKeydown);
  document.addEventListener("keydown", handleAppKeydown);
}

export function registerAppRefreshCallback() {
  registerRefreshCallback(() => {
    buildSidebar();
    // buildSidebar resets the sidebar's .active class to Dashboard by default.
    // Source the target view from state.currentView so refresh preserves place.
    appEventListenerDeps.navigate(state.currentView || 'dashboard');
    appEventListenerDeps.updateChatNudge();
  });
}
