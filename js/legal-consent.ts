// legal-consent.js — first-launch Terms/Privacy gate and re-consent on document updates.

import { dispatchUtilsRuntimeEvent, getAppVersionRuntime } from './utils-runtime.js';
import { showNotification } from './utils.js';
import { getDeploymentOperatorPolicy } from './deployment-policy.js';
import { renderFirstLaunchLegal } from './legal-first-launch-presentation.js';
import { isPublicDemoMode } from './public-demo-mode.js';
import { TERMS_VERSION, PRIVACY_VERSION } from './legal-first-launch-view.js';
export { TERMS_VERSION, PRIVACY_VERSION } from './legal-first-launch-view.js';

export interface LegalAcceptanceReader {
  accepted?: unknown;
  termsVersion?: unknown;
  privacyVersion?: unknown;
  policyScope?: unknown;
  appVersion?: unknown;
  [key: string]: unknown;
}
type LegalConsentOptions = { update?: boolean | undefined };
interface LegalConsentClickTarget { closest?: (selector: string) => Element | null; }
interface LegalConsentClickRoot { contains?: (element: Element) => boolean; }

const LEGAL_ACCEPTANCE_KEY = 'labcharts-legal-acceptance';

const LEGAL_ACTION_ATTR = 'data-legal-consent-action';
let bootstrapNotificationBound = false;
let legalKeydownGuard: ((event: KeyboardEvent) => void) | null = null;
let legalFocusTimer: ReturnType<typeof setTimeout> | null = null;

function nowIso() {
  try { return new Date().toISOString(); } catch { return ''; }
}

function parseAcceptanceRecord(raw: string | null | undefined): LegalAcceptanceReader | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as LegalAcceptanceReader
      : null;
  } catch {
    return null;
  }
}

export function getLegalAcceptance(): LegalAcceptanceReader | null {
  try {
    return parseAcceptanceRecord(localStorage.getItem(LEGAL_ACCEPTANCE_KEY));
  } catch {
    return null;
  }
}

function getSessionLegalAcceptance(): LegalAcceptanceReader | null {
  if (typeof document === 'undefined') return null;
  return parseAcceptanceRecord(document.documentElement?.dataset?.legalConsentSessionAcceptance);
}

function setSessionLegalAcceptance(payload: LegalAcceptanceReader | null) {
  if (typeof document === 'undefined' || !document.documentElement?.dataset) return;
  if (!payload) {
    delete document.documentElement.dataset.legalConsentSessionAcceptance;
    return;
  }
  document.documentElement.dataset.legalConsentSessionAcceptance = JSON.stringify(payload);
}

function matchesCurrentLegal(accepted: LegalAcceptanceReader | null): boolean {
  return accepted?.termsVersion === TERMS_VERSION
    && accepted?.privacyVersion === PRIVACY_VERSION
    && accepted?.policyScope === currentPolicyScope()
    && accepted?.accepted === true;
}

export function hasAcceptedCurrentLegal() {
  return matchesCurrentLegal(getLegalAcceptance()) || matchesCurrentLegal(getSessionLegalAcceptance());
}

export function isLegalConsentGateVisible() {
  return !!document.getElementById('legal-consent-overlay');
}

function buildLegalAcceptancePayload() {
  return {
    accepted: true,
    termsVersion: TERMS_VERSION,
    privacyVersion: PRIVACY_VERSION,
    policyScope: currentPolicyScope(),
    acceptedAt: nowIso(),
    appVersion: getAppVersionRuntime() || null,
    location: typeof location !== 'undefined' ? location.origin + location.pathname : null,
  };
}

function storeLegalAcceptance() {
  const payload = buildLegalAcceptancePayload();
  localStorage.setItem(LEGAL_ACCEPTANCE_KEY, JSON.stringify(payload));
  setSessionLegalAcceptance(null);
  return payload;
}

function currentPolicy() {
  return getDeploymentOperatorPolicy();
}

function currentPolicyScope() {
  const policy = currentPolicy();
  return policy.name || policy.termsUrl || policy.privacyUrl
    ? [policy.name, policy.termsUrl, policy.privacyUrl].join('|')
    : 'self-hosted-notice';
}

function renderLegalConsentModal({ update = false }: LegalConsentOptions = {}) {
  return renderFirstLaunchLegal(currentPolicy(), update);
}

function clearLegalFocusTimer() {
  if (legalFocusTimer !== null) {
    clearTimeout(legalFocusTimer);
    legalFocusTimer = null;
  }
}

function removeLegalKeydownGuard() {
  if (!legalKeydownGuard || typeof document === 'undefined') return;
  document.removeEventListener('keydown', legalKeydownGuard, true);
  legalKeydownGuard = null;
}

function getLegalFocusables(overlay: HTMLElement): HTMLElement[] {
  return Array.from(
    overlay.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'),
  );
}

function installLegalKeydownGuard(overlay: HTMLElement) {
  removeLegalKeydownGuard();
  if (typeof document === 'undefined') return;
  legalKeydownGuard = (event: KeyboardEvent) => {
    if (!overlay.isConnected) {
      removeLegalKeydownGuard();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (event.key === 'Tab') {
      const focusables = getLegalFocusables(overlay);
      if (focusables.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const active = document.activeElement;
      if (!overlay.contains(active)) {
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
  document.addEventListener('keydown', legalKeydownGuard, true);
}

function unbindBootstrapAcceptanceNotification() {
  if (!bootstrapNotificationBound) return;
  bootstrapNotificationBound = false;
  globalThis.removeEventListener('legal-consent-accepted', notifyBootstrapAcceptance);
}

function closeLegalConsentGate() {
  clearLegalFocusTimer();
  removeLegalKeydownGuard();
  unbindBootstrapAcceptanceNotification();
  document.getElementById('legal-consent-overlay')?.remove();
  document.body.classList.remove('legal-consent-visible');
}

function backfillBootstrapAcceptanceMetadata() {
  const accepted = getLegalAcceptance();
  if (!accepted?.accepted || accepted.appVersion) return;
  try {
    localStorage.setItem(LEGAL_ACCEPTANCE_KEY, JSON.stringify({
      ...accepted,
      appVersion: getAppVersionRuntime() || null,
    }));
  } catch {
    // Acceptance already succeeded. Metadata backfill must not reopen the gate
    // when storage becomes unavailable between bootstrap and app startup.
  }
}

function showAcceptanceNotification(persisted: boolean) {
  if (persisted) {
    showNotification('Terms and Privacy accepted.', 'success', 3000);
  } else {
    showNotification('Terms accepted for this session. Your browser blocked saving the acceptance record, so you may be asked again next visit.', 'warning', 6000);
  }
}

function consumeBootstrapAcceptanceResult() {
  const result = document.documentElement.dataset.legalConsentBootstrapResult;
  if (result !== 'persisted' && result !== 'session') return null;
  delete document.documentElement.dataset.legalConsentBootstrapResult;
  return result;
}

function notifyBootstrapAcceptance() {
  bootstrapNotificationBound = false;
  const result = consumeBootstrapAcceptanceResult();
  if (result) showAcceptanceNotification(result === 'persisted');
}

function bindBootstrapAcceptanceNotification() {
  if (bootstrapNotificationBound) return;
  bootstrapNotificationBound = true;
  globalThis.addEventListener('legal-consent-accepted', notifyBootstrapAcceptance, { once: true });
}

function prepareLegalConsentOverlay(overlay: HTMLElement, { update = false }: LegalConsentOptions = {}) {
  if (update) {
    const title = overlay.querySelector('#legal-consent-title');
    const description = overlay.querySelector('#legal-consent-desc');
    const policy = currentPolicy();
    const hasPolicies = !!(policy.termsUrl || policy.privacyUrl);
    if (title) title.textContent = hasPolicies ? 'Review updated Terms & Privacy' : 'Review updated app notice';
    if (description) {
      description.textContent = hasPolicies
        ? 'The deployment policy identity or links changed since this browser last accepted them. Please review the current documents before continuing.'
        : 'The self-hosted app notice changed since this browser last acknowledged it. Please review it before continuing.';
    }
  }
}

function applyDeploymentPolicyFooter() {
  const group = document.querySelector('[data-deployment-policy-footer]');
  if (!group) return;
  const policy = currentPolicy();
  const privacy = (group.querySelector('[data-footer-policy-kind="privacy"]') as HTMLAnchorElement | null);
  const terms = (group.querySelector('[data-footer-policy-kind="terms"]') as HTMLAnchorElement | null);
  if (!policy.privacyUrl && !policy.termsUrl) {
    group.remove();
    return;
  }
  if (privacy) {
    if (policy.privacyUrl) privacy.href = policy.privacyUrl;
    else privacy.remove();
  }
  if (terms) {
    if (policy.termsUrl) terms.href = policy.termsUrl;
    else terms.remove();
  }
}

function bindLegalConsentOverlay(overlay: HTMLElement) {
  if (overlay.dataset.legalConsentModuleBound === 'true') return;
  overlay.dataset.legalConsentModuleBound = 'true';
  overlay.addEventListener('click', handleLegalConsentClick);
  overlay.addEventListener('change', handleLegalConsentChange);
  const checkbox = (
    overlay.querySelector('#legal-consent-checkbox') as HTMLInputElement | null
  );
  const acceptButton = (
    overlay.querySelector(`[${LEGAL_ACTION_ATTR}="accept"]`) as HTMLButtonElement | null
  );
  if (acceptButton) acceptButton.disabled = !checkbox?.checked;
}

function handleLegalConsentClick(event: Event) {
  const overlay = event.currentTarget as HTMLElement | null;
  if (!overlay || !overlay.isConnected) return;
  const target = event.target as LegalConsentClickTarget | null;
  if (!target || typeof target.closest !== 'function') return;
  const actionEl = target.closest(`[${LEGAL_ACTION_ATTR}]`);
  if (!actionEl || !(overlay as LegalConsentClickRoot).contains?.(actionEl)) return;
  const action = actionEl.getAttribute(LEGAL_ACTION_ATTR);
  if (action !== 'accept') return;
  event.preventDefault();
  const checkbox = (overlay.querySelector('#legal-consent-checkbox') as HTMLInputElement | null);
  if (!checkbox?.checked) return;
  let persisted = true;
  try {
    storeLegalAcceptance();
  } catch (err) {
    persisted = false;
    setSessionLegalAcceptance(buildLegalAcceptancePayload());
    console.warn('[legal-consent] Failed to persist acceptance:', err);
  }
  closeLegalConsentGate();
  dispatchUtilsRuntimeEvent('legal-consent-accepted');
  showAcceptanceNotification(persisted);
}

function handleLegalConsentChange(event: Event) {
  const overlay = event.currentTarget as HTMLElement | null;
  const target = event.target;
  if (!(target instanceof HTMLInputElement) || target.id !== 'legal-consent-checkbox') return;
  const acceptBtn = (overlay?.querySelector('[data-legal-consent-action="accept"]') as HTMLButtonElement | null);
  if (acceptBtn) acceptBtn.disabled = !target.checked;
}

export function maybeShowLegalConsentGate() {
  applyDeploymentPolicyFooter();
  if (isPublicDemoMode()) {
    closeLegalConsentGate();
    return false;
  }
  const bootstrapResult = document.documentElement.dataset.legalConsentBootstrapResult;
  if (hasAcceptedCurrentLegal()) {
    if (bootstrapResult === 'persisted') backfillBootstrapAcceptanceMetadata();
    closeLegalConsentGate();
    notifyBootstrapAcceptance();
    return false;
  }
  if (bootstrapResult === 'session' || bootstrapResult === 'persisted') {
    consumeBootstrapAcceptanceResult();
  }
  const previous = getLegalAcceptance();
  const hasPreviousAcceptance = previous?.accepted === true;
  let overlay = (document.getElementById('legal-consent-overlay') as HTMLElement | null);
  const prerenderMatchesCurrent = overlay?.dataset.termsVersion === TERMS_VERSION
    && overlay?.dataset.privacyVersion === PRIVACY_VERSION
    && overlay?.dataset.policyScope === currentPolicyScope();
  if (overlay && !prerenderMatchesCurrent) {
    unbindBootstrapAcceptanceNotification();
    overlay.remove();
    overlay = null;
  }
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'legal-consent-overlay';
    overlay.className = 'modal-overlay legal-consent-overlay show';
    overlay.dataset.termsVersion = TERMS_VERSION;
    overlay.dataset.privacyVersion = PRIVACY_VERSION;
    overlay.dataset.policyScope = currentPolicyScope();
    overlay.innerHTML = renderLegalConsentModal({ update: hasPreviousAcceptance });
    document.body.appendChild(overlay);
  }
  overlay.setAttribute('data-modal-dismiss-protected', '');
  prepareLegalConsentOverlay(overlay, { update: hasPreviousAcceptance });
  if (overlay.dataset.legalConsentBootstrapBound === 'true') {
    bindBootstrapAcceptanceNotification();
  } else {
    bindLegalConsentOverlay(overlay);
  }
  installLegalKeydownGuard(overlay);
  document.body.classList.add('legal-consent-visible');
  clearLegalFocusTimer();
  const currentOverlay = overlay;
  legalFocusTimer = setTimeout(() => {
    legalFocusTimer = null;
    if (!currentOverlay.isConnected) return;
    if (currentOverlay.contains(document.activeElement)) return;
    (currentOverlay.querySelector('#legal-consent-checkbox') as HTMLInputElement | null)?.focus();
  }, 30);
  return true;
}
