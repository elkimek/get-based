// legal-consent-bootstrap.js — make the first-launch deployment-policy gate
// interactive before the main application bundle finishes loading.

(() => {
  type PreviousAcceptance = Pick<import('./legal-consent.js').LegalAcceptanceReader,
    'accepted' | 'termsVersion' | 'privacyVersion' | 'policyScope'> | null | undefined;

  const overlay = document.getElementById('legal-consent-overlay');
  if (!(overlay instanceof HTMLElement)) return;

  const acceptanceKey = 'labcharts-legal-acceptance';
  const termsVersion = overlay.dataset.termsVersion || '';
  const privacyVersion = overlay.dataset.privacyVersion || '';
  const hostname = String(location.hostname || '').toLowerCase().replace(/\.$/, '');
  const publicDemoHost = document.documentElement?.dataset?.publicDemo === 'true'
    || hostname === 'getbased-demo.vercel.app'
    || hostname === 'demo.getbased.health';
  if (publicDemoHost) {
    overlay.remove();
    return;
  }
  const officialHost = hostname === 'getbased.health'
    || hostname.endsWith('.getbased.health')
    || hostname === 'get-based.vercel.app'
    || hostname === 'get-based-managed-subscription-v2.vercel.app';
  const meta = (name: string) => String(document.querySelector(`meta[name="${name}"]`)?.getAttribute('content') || '').trim();
  const cleanUrl = (value: unknown) => {
    const raw = String(value || '').trim();
    if (!raw) return '';
    try {
      const url = new URL(raw, location.origin);
      return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : '';
    } catch {
      return '';
    }
  };
  const runtimeOperator = (globalThis as typeof globalThis & {
    GETBASED_DEPLOYMENT_CONFIG?: { operator?: { name?: unknown; privacyUrl?: unknown; termsUrl?: unknown } };
  }).GETBASED_DEPLOYMENT_CONFIG?.operator || {};
  const configured = {
    name: String(runtimeOperator.name || meta('getbased-operator-name') || '').trim(),
    privacyUrl: cleanUrl(runtimeOperator.privacyUrl || meta('getbased-operator-privacy-url')),
    termsUrl: cleanUrl(runtimeOperator.termsUrl || meta('getbased-operator-terms-url')),
  };
  const operator = configured.name || configured.privacyUrl || configured.termsUrl
    ? configured
    : officialHost
      ? {
          name: 'getbased',
          privacyUrl: 'https://getbased.health/privacy',
          termsUrl: 'https://getbased.health/terms',
        }
      : configured;
  const hasPolicies = !!(operator.termsUrl || operator.privacyUrl);
  const policyScope = operator.name || operator.termsUrl || operator.privacyUrl
    ? [operator.name, operator.termsUrl, operator.privacyUrl].join('|')
    : 'self-hosted-notice';
  overlay.dataset.policyScope = policyScope;

  let previous: PreviousAcceptance = null;
  try {
    const raw = localStorage.getItem(acceptanceKey);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    previous = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as PreviousAcceptance
      : null;
  } catch {
    previous = null;
  }

  const hasPreviousAcceptance = previous?.accepted === true;
  const acceptedCurrent = hasPreviousAcceptance
    && previous?.termsVersion === termsVersion
    && previous?.privacyVersion === privacyVersion
    && previous?.policyScope === policyScope;
  if (acceptedCurrent) {
    overlay.remove();
    return;
  }

  const kicker = overlay.querySelector('.legal-consent-kicker');
  const title = document.getElementById('legal-consent-title');
  const description = document.getElementById('legal-consent-desc');
  const summary = overlay.querySelector('.legal-consent-summary');
  const statement = overlay.querySelector('.legal-consent-check span');
  const acceptButton = (overlay.querySelector('[data-legal-consent-action="accept"]') as HTMLButtonElement | null);

  if (!officialHost) summary?.remove();
  if (kicker) kicker.textContent = hasPolicies ? `${operator.name || 'Deployment'} legal` : 'Self-hosted getbased';
  if (title) title.textContent = hasPreviousAcceptance
    ? (hasPolicies ? 'Review updated Terms & Privacy' : 'Review updated app notice')
    : (hasPolicies ? 'Accept Terms & Privacy' : 'Review self-hosted app notice');
  if (description) {
    description.textContent = hasPreviousAcceptance
      ? (hasPolicies
        ? 'The deployment policy identity or links changed since this browser last accepted them. Please review the current documents before continuing.'
        : 'The self-hosted app notice changed since this browser last acknowledged it. Please review it before continuing.')
      : (hasPolicies
        ? `Before using getbased, please review ${operator.name ? `${operator.name}'s` : 'the deployment operator\'s'} policies.`
        : 'This independent self-hosted deployment has not configured operator Terms or Privacy links.');
  }
  if (statement) {
    statement.replaceChildren();
    if (!hasPolicies) {
      statement.textContent = 'I acknowledge that this self-hosted getbased deployment is operated independently and that optional network features send data to the destinations disclosed at activation.';
    } else {
      statement.append(`I have read and agree to ${operator.name ? `${operator.name}'s ` : 'the deployment operator\'s '}`);
      const documents: Array<{ label: string; url: string }> = [];
      if (operator.termsUrl) documents.push({ label: 'Terms of Service', url: operator.termsUrl });
      if (operator.privacyUrl) documents.push({ label: 'Privacy Policy', url: operator.privacyUrl });
      documents.forEach((policyDocument, index) => {
        if (index) statement.append(' and ');
        const link = document.createElement('a');
        link.href = policyDocument.url;
        link.target = '_blank';
        link.rel = 'noopener';
        link.textContent = policyDocument.label;
        statement.appendChild(link);
      });
      statement.append('.');
    }
  }
  if (acceptButton) acceptButton.textContent = hasPolicies ? 'Accept & continue' : 'Acknowledge & continue';

  const checkbox = (overlay.querySelector('#legal-consent-checkbox') as HTMLInputElement | null);
  if (!checkbox || !acceptButton) return;

  let accepted = false;
  let focusTimer: ReturnType<typeof setTimeout> | null = null;
  const onKeydown = (event: KeyboardEvent) => {
    if (!overlay.isConnected) {
      document.removeEventListener('keydown', onKeydown, true);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (event.key === 'Tab') {
      const focusables = Array.from(
        overlay.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'),
      );
      if (focusables.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      if (!overlay.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  };

  const syncAcceptButton = () => {
    acceptButton.disabled = !checkbox.checked;
  };
  const accept = () => {
    if (accepted || !overlay.isConnected || !checkbox.checked) return;
    accepted = true;
    if (focusTimer !== null) {
      clearTimeout(focusTimer);
      focusTimer = null;
    }
    document.removeEventListener('keydown', onKeydown, true);
    const payload = {
      accepted: true,
      termsVersion,
      privacyVersion,
      policyScope,
      acceptedAt: new Date().toISOString(),
      appVersion: (globalThis as typeof globalThis & { APP_VERSION?: unknown }).APP_VERSION || null,
      location: location.origin + location.pathname,
    };
    let persisted = true;
    try {
      localStorage.setItem(acceptanceKey, JSON.stringify(payload));
      delete document.documentElement.dataset.legalConsentSessionAcceptance;
    } catch (error) {
      persisted = false;
      document.documentElement.dataset.legalConsentSessionAcceptance = JSON.stringify(payload);
      console.warn('[legal-consent] Failed to persist acceptance:', error);
    }
    document.documentElement.dataset.legalConsentBootstrapResult = persisted ? 'persisted' : 'session';
    overlay.remove();
    document.body.classList.remove('legal-consent-visible');
    globalThis.dispatchEvent(new Event('legal-consent-accepted'));
  };

  overlay.setAttribute('data-modal-dismiss-protected', '');
  document.addEventListener('keydown', onKeydown, true);
  checkbox.addEventListener('change', syncAcceptButton);
  acceptButton.addEventListener('click', accept);
  overlay.dataset.legalConsentBootstrapBound = 'true';
  document.body.classList.add('legal-consent-visible');
  syncAcceptButton();
  focusTimer = setTimeout(() => {
    focusTimer = null;
    if (!overlay.isConnected || overlay.contains(document.activeElement)) return;
    checkbox.focus();
  }, 30);
})();
