// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import vm from 'node:vm';

const hoisted = vi.hoisted(() => ({
  notify: vi.fn(),
  confirm: vi.fn(),
  dispatchRuntimeEvent: vi.fn(),
  openWindow: vi.fn((_url: string, _target: string, _features: string) => null),
  appVersion: '1.28.0',
  theme: vi.fn(() => 'dark'),
  provider: vi.fn(() => 'openrouter'),
  saveImportedDataForProfile: vi.fn(),
  updateProfileMeta: vi.fn(),
  profiles: [{ id: 'audit-profile', name: 'Audit User', sex: null, dob: null }] as Array<{ id: string; name: string; sex: string | null; dob: string | null }>,
  hasChatBackend: false,
  useRealChatBackend: false,
  startupNudgeBlocked: false,
}));

vi.mock('../js/utils.js', async importOriginal => ({
  ...await importOriginal<typeof import('../js/utils.js')>(),
  showNotification: hoisted.notify,
  showConfirmDialog: hoisted.confirm,
  isStartupNudgeBlocked: () => hoisted.startupNudgeBlocked,
}));

vi.mock('../js/utils-runtime.js', async importOriginal => ({
  ...await importOriginal<typeof import('../js/utils-runtime.js')>(),
  dispatchUtilsRuntimeEvent: hoisted.dispatchRuntimeEvent,
  getAppVersionRuntime: (fallback = '') => hoisted.appVersion || fallback,
  openUtilsRuntimeWindow: hoisted.openWindow,
}));

vi.mock('../js/theme.js', async importOriginal => ({
  ...await importOriginal<typeof import('../js/theme.js')>(),
  getTheme: () => hoisted.theme(),
}));

vi.mock('../js/api.js', async importOriginal => ({
  ...await importOriginal<typeof import('../js/api.js')>(),
  getAIProvider: () => hoisted.provider(),
}));

vi.mock('../js/chat-backend-selection.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../js/chat-backend-selection.js')>();
  return {
    ...actual,
    hasChatResponseBackend: () => (hoisted.useRealChatBackend ? actual.hasChatResponseBackend() : hoisted.hasChatBackend),
  };
});

vi.mock('../js/profile.js', async importOriginal => ({
  ...await importOriginal<typeof import('../js/profile.js')>(),
  getProfiles: () => hoisted.profiles,
  updateProfileMeta: (...args: unknown[]) => hoisted.updateProfileMeta(...args),
}));

vi.mock('../js/data.js', async importOriginal => ({
  ...await importOriginal<typeof import('../js/data.js')>(),
  saveImportedDataForProfile: async (profile: string, draft: object, options: unknown) => {
    const saved = await hoisted.saveImportedDataForProfile(profile, draft, options);
    if (saved && profile === state.currentProfile) Object.assign(state.importedData, draft);
    return saved;
  },
}));

import { state } from '../js/state.js';
import { createDefaultProfileData } from '../js/profile.js';
import {
  getLegalAcceptance,
  hasAcceptedCurrentLegal,
  maybeShowLegalConsentGate,
  PRIVACY_VERSION,
  TERMS_VERSION,
} from '../js/legal-consent.js';
import { renderFirstLaunchLegalBoot } from '../js/legal-first-launch-presentation.js';
import {
  completeOnboardingProfile,
  completeOnboardingSex,
  dismissAIReminder,
  dismissOnboarding,
  openChatProviderQuiz,
  projectAIConnectionReminder,
  projectOnboardingBanner,
  setOnboardingFocus,
} from '../js/onboarding-view.js';
import {
  configureOnboardingViewRuntimeDeps,
  openOnboardingChatPanelRuntime,
} from '../js/onboarding-view-runtime.js';
import {
  endTour,
  goToTourStep,
  startEmptyTour,
  startTour,
} from '../js/tour.js';
import { configureTourRuntimeDeps } from '../js/tour-runtime.js';
import { _semverGt, getSeenVersion, markChangelogSeen } from '../js/changelog-state.js';
import { closeChangelog, maybeShowChangelog, openChangelog } from '../js/changelog.js';
import { deleteNote, openNoteEditor, saveNote } from '../js/notes.js';
import { configureNotesRuntimeDeps } from '../js/notes-runtime.js';
import { closeFeedbackModal, openFeedbackModal, submitFeedback } from '../js/feedback.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function mockVisibleRect(el: Element, rect: Partial<DOMRect> = {}) {
  const full = {
    left: rect.left ?? 100,
    top: rect.top ?? 100,
    width: rect.width ?? 120,
    height: rect.height ?? 40,
    right: rect.right ?? ((rect.left ?? 100) + (rect.width ?? 120)),
    bottom: rect.bottom ?? ((rect.top ?? 100) + (rect.height ?? 40)),
    x: rect.left ?? 100,
    y: rect.top ?? 100,
    toJSON: () => ({}),
  } as DOMRect;
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(full);
  return full;
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  document.body.innerHTML = '';
  document.body.className = '';
  delete document.documentElement.dataset.legalConsentBootstrapResult;
  delete document.documentElement.dataset.legalConsentSessionAcceptance;
  delete document.documentElement.dataset.publicDemo;
  vi.stubGlobal('GETBASED_DEPLOYMENT_CONFIG', { operator: {} });
  hoisted.appVersion = '1.28.0';
  hoisted.theme.mockReturnValue('dark');
  hoisted.provider.mockReturnValue('openrouter');
  hoisted.hasChatBackend = false;
  hoisted.startupNudgeBlocked = false;
  hoisted.saveImportedDataForProfile.mockResolvedValue(true);
  hoisted.updateProfileMeta.mockResolvedValue(true);
  hoisted.confirm.mockResolvedValue(true);
  hoisted.profiles = [{ id: 'audit-profile', name: 'Audit User', sex: null, dob: null }];
  state.currentProfile = 'audit-profile';
  state.importedData = createDefaultProfileData();
  state.profileSex = null;
  state.profileDob = null;
  state.chatHistory = [];
  state.unitSystem = 'SI';
  state.rangeMode = 'reference';
});

afterEach(() => {
  endTour({ openEmptyChat: false });
  closeFeedbackModal();
  document.getElementById('legal-consent-overlay')?.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.legalConsentBootstrapResult;
  delete document.documentElement.dataset.legalConsentSessionAcceptance;
  delete document.documentElement.dataset.publicDemo;
});

describe('Legal Consent & First-Launch audit fixes', () => {
  it('remembers session-only acceptance when localStorage throws, but re-prompts if deployment policy changes', () => {
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'QuotaExceededError');
    });

    expect(maybeShowLegalConsentGate()).toBe(true);
    const overlay = document.getElementById('legal-consent-overlay')!;
    expect(overlay.hasAttribute('data-modal-dismiss-protected')).toBe(true);

    const checkbox = overlay.querySelector<HTMLInputElement>('#legal-consent-checkbox')!;
    const acceptBtn = overlay.querySelector<HTMLButtonElement>('[data-legal-consent-action="accept"]')!;
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    acceptBtn.click();

    expect(document.getElementById('legal-consent-overlay')).toBeNull();
    expect(hasAcceptedCurrentLegal()).toBe(true);
    // Subsequent check in the same session must NOT reopen the gate for the same policy.
    expect(maybeShowLegalConsentGate()).toBe(false);

    // Changing operator policy MUST invalidate session-only acceptance and reopen the gate!
    vi.stubGlobal('GETBASED_DEPLOYMENT_CONFIG', {
      operator: { name: 'Clinic X', termsUrl: 'https://clinic.example/terms', privacyUrl: '' },
    });
    expect(hasAcceptedCurrentLegal()).toBe(false);
    expect(maybeShowLegalConsentGate()).toBe(true);
    expect(document.getElementById('legal-consent-overlay')).not.toBeNull();

    setItemSpy.mockRestore();
  });

  it('does not bypass the consent gate when bootstrap session marker has no matching policy scope', () => {
    document.documentElement.dataset.legalConsentBootstrapResult = 'session';
    document.documentElement.dataset.legalConsentSessionAcceptance = JSON.stringify({
      accepted: true,
      termsVersion: TERMS_VERSION,
      privacyVersion: PRIVACY_VERSION,
      policyScope: 'self-hosted-notice',
    });
    vi.stubGlobal('GETBASED_DEPLOYMENT_CONFIG', {
      operator: { name: 'Strict Operator', termsUrl: 'https://strict.example/terms', privacyUrl: '' },
    });

    expect(hasAcceptedCurrentLegal()).toBe(false);
    expect(maybeShowLegalConsentGate()).toBe(true);
    expect(document.getElementById('legal-consent-overlay')).not.toBeNull();
    expect(document.documentElement.dataset.legalConsentBootstrapResult).toBeUndefined();
  });

  it('blocks Escape dismissal, traps Tab inside the consent gate, and ignores corrupt acceptance records', () => {
    localStorage.setItem('labcharts-legal-acceptance', JSON.stringify(['corrupt']));
    expect(getLegalAcceptance()).toBeNull();
    expect(hasAcceptedCurrentLegal()).toBe(false);

    expect(maybeShowLegalConsentGate()).toBe(true);
    const title = document.getElementById('legal-consent-title')!;
    // Corrupt non-acceptance must NOT show "Review updated..." copy.
    expect(title.textContent).toBe('Review self-hosted app notice');

    const underlyingEsc = vi.fn();
    document.addEventListener('keydown', underlyingEsc);
    try {
      const escEvent = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      document.dispatchEvent(escEvent);
      expect(escEvent.defaultPrevented).toBe(true);
      expect(underlyingEsc).not.toHaveBeenCalled();
      expect(document.getElementById('legal-consent-overlay')).not.toBeNull();

      // Tab from outside focuses inside the consent modal.
      const outside = document.createElement('button');
      document.body.appendChild(outside);
      outside.focus();
      const tabEvent = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
      document.dispatchEvent(tabEvent);
      expect(tabEvent.defaultPrevented).toBe(true);
      expect(document.getElementById('legal-consent-overlay')!.contains(document.activeElement)).toBe(true);
    } finally {
      document.removeEventListener('keydown', underlyingEsc);
    }
  });

  it('legal-consent-bootstrap respects data-public-demo, GETBASED_DEPLOYMENT_CONFIG, and scoped session fallback', () => {
    const bootstrapCode = fs.readFileSync('js/legal-consent-bootstrap.js', 'utf8');

    // Case 1: data-public-demo="true" removes overlay immediately
    document.documentElement.dataset.publicDemo = 'true';
    document.body.innerHTML = renderFirstLaunchLegalBoot();
    vm.runInThisContext(bootstrapCode);
    expect(document.getElementById('legal-consent-overlay')).toBeNull();
    delete document.documentElement.dataset.publicDemo;

    // Case 2: GETBASED_DEPLOYMENT_CONFIG + blocked storage records scoped session acceptance
    vi.stubGlobal('GETBASED_DEPLOYMENT_CONFIG', {
      operator: { name: 'Custom Clinic', termsUrl: 'https://clinic.test/terms', privacyUrl: '' },
    });
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    document.body.innerHTML = renderFirstLaunchLegalBoot();
    vm.runInThisContext(bootstrapCode);

    const overlay = document.getElementById('legal-consent-overlay')!;
    expect(overlay).not.toBeNull();
    expect(overlay.dataset.policyScope).toBe('Custom Clinic|https://clinic.test/terms|');
    expect(overlay.hasAttribute('data-modal-dismiss-protected')).toBe(true);

    const checkbox = overlay.querySelector<HTMLInputElement>('#legal-consent-checkbox')!;
    const acceptBtn = overlay.querySelector<HTMLButtonElement>('[data-legal-consent-action="accept"]')!;
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    acceptBtn.click();

    expect(document.getElementById('legal-consent-overlay')).toBeNull();
    expect(document.documentElement.dataset.legalConsentBootstrapResult).toBe('session');
    expect(hasAcceptedCurrentLegal()).toBe(true);
    expect(maybeShowLegalConsentGate()).toBe(false);
    setItemSpy.mockRestore();
  });
});

describe('Onboarding audit fixes', () => {
  it('survives blocked localStorage and sessionStorage without throwing', () => {
    const getSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    const remSpy = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    hoisted.useRealChatBackend = true;
    try {
      expect(() => projectOnboardingBanner()).not.toThrow();
      expect(projectAIConnectionReminder()).toBeNull();
      expect(() => dismissOnboarding()).not.toThrow();
      expect(() => dismissAIReminder()).not.toThrow();
      expect(() => setOnboardingFocus('import')).not.toThrow();
      expect(() => openChatProviderQuiz()).not.toThrow();
    } finally {
      hoisted.useRealChatBackend = false;
      getSpy.mockRestore();
      setSpy.mockRestore();
      remSpy.mockRestore();
    }
  });

  it('prevents concurrent completeOnboardingProfile double-submit and reads data-onboarding-sex safely', async () => {
    const pending = deferred<boolean>();
    hoisted.updateProfileMeta.mockReturnValue(pending.promise);

    document.body.innerHTML = `
      <button class="onboarding-sex-btn" data-onboarding-sex="female">♀ Female</button>
      <button class="onboarding-sex-btn" data-onboarding-sex="male">♂ Male</button>
      <input id="onboarding-dob" value="1990-05-15" />
    `;
    completeOnboardingSex('male');
    const activeBtn = document.querySelector<HTMLElement>('.onboarding-sex-btn.active')!;
    expect(activeBtn.dataset.onboardingSex).toBe('male');

    const first = completeOnboardingProfile();
    const second = completeOnboardingProfile();
    await second;
    expect(hoisted.updateProfileMeta).toHaveBeenCalledTimes(1);
    expect(hoisted.updateProfileMeta.mock.calls[0]?.[1]).toEqual({ sex: 'male', dob: '1990-05-15' });

    pending.resolve(true);
    await first;
    expect(state.profileSex).toBe('male');
    expect(state.profileDob).toBe('1990-05-15');
  });

  it('cancels stale setOnboardingFocus("import") scroll timer on clear/profile switch and handles sync throw in openChatPanel', async () => {
    vi.useFakeTimers();
    const btn = document.createElement('button');
    btn.className = 'welcome-direct-import-btn';
    btn.scrollIntoView = vi.fn();
    document.body.appendChild(btn);

    setOnboardingFocus('import');
    setOnboardingFocus(null);
    await vi.advanceTimersByTimeAsync(150);
    expect(btn.scrollIntoView).not.toHaveBeenCalled();

    setOnboardingFocus('import');
    state.currentProfile = 'switched-profile';
    await vi.advanceTimersByTimeAsync(150);
    expect(btn.scrollIntoView).not.toHaveBeenCalled();

    const prev = configureOnboardingViewRuntimeDeps({
      openChatPanel: () => { throw new Error('sync open failure'); },
    });
    try {
      await expect(openOnboardingChatPanelRuntime()).rejects.toThrow('sync open failure');
      expect(() => setOnboardingFocus('cards')).not.toThrow();
    } finally {
      configureOnboardingViewRuntimeDeps(prev);
    }
  });
});

describe('Guided Tour audit fixes', () => {
  it('closes cleanly even when localStorage throws, suppresses auto-replay in session, and restores focus', () => {
    const trigger = document.createElement('button');
    trigger.className = 'settings-btn';
    document.body.appendChild(trigger);
    mockVisibleRect(trigger);
    trigger.focus();

    const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'QuotaExceededError');
    });
    const getSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    try {
      expect(startTour(false)).toBe(true);
      expect(document.getElementById('tour-overlay')).not.toBeNull();

      // Escape dismisses tour without throwing even when storage is blocked
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      expect(document.getElementById('tour-overlay')).toBeNull();
      expect(document.getElementById('tour-spotlight')).toBeNull();
      expect(document.getElementById('tour-tooltip')).toBeNull();
      expect(document.activeElement).toBe(trigger);

      // Auto-start must not keep re-opening in the same session when storage is blocked
      expect(startTour(true)).toBe(false);
    } finally {
      setSpy.mockRestore();
      getSpy.mockRestore();
    }
  });

  it('cancels stale endTour empty-chat timer when tour restarts or profile switches', async () => {
    vi.useFakeTimers();
    const openChatPanel = vi.fn();
    const prev = configureTourRuntimeDeps({ openChatPanel });
    try {
      const panel = document.createElement('div');
      panel.className = 'welcome-primary-panel';
      document.body.appendChild(panel);
      mockVisibleRect(panel);

      // Restarting a tour cancels the pending empty-chat timer
      expect(startEmptyTour(false)).toBe(true);
      endTour({ openEmptyChat: true });
      expect(startEmptyTour(false)).toBe(true);
      await vi.advanceTimersByTimeAsync(300);
      expect(openChatPanel).not.toHaveBeenCalled();

      // Switching profile before timer fires prevents opening chat for the new profile
      endTour({ openEmptyChat: true });
      state.currentProfile = 'other-profile';
      await vi.advanceTimersByTimeAsync(300);
      expect(openChatPanel).not.toHaveBeenCalled();
    } finally {
      configureTourRuntimeDeps(prev);
    }
  });

  it('cleans up resize/scroll listeners on endTour and blocks auto-tour from clobbering active tour', () => {
    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');
    const target = document.createElement('button');
    target.className = 'settings-btn';
    document.body.appendChild(target);
    mockVisibleRect(target, { left: 100, top: 100 });

    expect(startTour(false)).toBe(true);
    // Auto tour must not clobber active manual tour
    expect(startTour(true)).toBe(false);

    goToTourStep(1);
    const resizeAdded = addSpy.mock.calls.filter(([type]) => type === 'resize').length;
    const scrollAdded = addSpy.mock.calls.filter(([type]) => type === 'scroll').length;
    expect(resizeAdded).toBe(1);
    expect(scrollAdded).toBe(1);

    endTour({ openEmptyChat: false });
    const resizeRemoved = removeSpy.mock.calls.filter(([type]) => type === 'resize').length;
    const scrollRemoved = removeSpy.mock.calls.filter(([type]) => type === 'scroll').length;
    expect(resizeRemoved).toBe(1);
    expect(scrollRemoved).toBe(1);
  });
});

describe('Changelog audit fixes', () => {
  it('handles blocked storage, rejects corrupt seen versions & negative semver parts, and avoids downgrade popups', () => {
    // Corrupt persisted versions return empty so maybeShowChangelog heals cleanly
    localStorage.setItem('labcharts-changelog-seen', 'v1:encrypted-ciphertext');
    expect(getSeenVersion()).toBe('');
    localStorage.setItem('labcharts-changelog-seen', 'not-a-version');
    expect(getSeenVersion()).toBe('');

    // Suffixed semver markers (e.g. prerelease/build tags) stay recognized and preserved
    localStorage.setItem('labcharts-changelog-seen', '1.28.0.pwa-seen-probe');
    expect(getSeenVersion()).toBe('1.28.0.pwa-seen-probe');
    hoisted.appVersion = '1.28.0';
    expect(maybeShowChangelog()).toBeUndefined();
    expect(localStorage.getItem('labcharts-changelog-seen')).toBe('1.28.0.pwa-seen-probe');

    // Negative / malformed semver parts are rejected
    expect(_semverGt('1.10.0', '1.-5.0')).toBe(false);
    expect(_semverGt('1.10.0', 'corrupt')).toBe(false);
    expect(_semverGt('1.13.1', '1.13.0')).toBe(true);

    // Downgrade (seen > appVersion) must NOT auto-open What's New — even when
    // FORCE_SHOW_VERSIONS contains a version newer than `seen` (e.g. 1.13.1).
    document.body.innerHTML = '<div id="changelog-modal-overlay"><div id="changelog-modal"></div></div>';
    localStorage.setItem('labcharts-changelog-seen', '1.12.0');
    hoisted.appVersion = '1.11.0';
    expect(maybeShowChangelog()).toBeUndefined();
    localStorage.setItem('labcharts-changelog-seen', '2.0.0');
    hoisted.appVersion = '1.28.0';
    maybeShowChangelog();
    expect(document.getElementById('changelog-modal-overlay')!.classList.contains('show')).toBe(false);

    // Blocked storage must not crash getSeenVersion, markChangelogSeen, maybeShowChangelog, or closeChangelog
    const getSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'QuotaExceededError');
    });
    try {
      expect(getSeenVersion()).toBe('');
      expect(() => markChangelogSeen()).not.toThrow();
      expect(() => maybeShowChangelog()).not.toThrow();
      expect(() => closeChangelog()).not.toThrow();
    } finally {
      getSpy.mockRestore();
      setSpy.mockRestore();
    }
  });

  it('invalidates in-flight openChangelog when closeChangelog is called before resolution', async () => {
    document.body.innerHTML = '<div id="changelog-modal-overlay"><div id="changelog-modal"></div></div>';
    const opening = openChangelog(false);
    closeChangelog();
    await opening;
    expect(document.getElementById('changelog-modal-overlay')!.classList.contains('show')).toBe(false);
  });
});

describe('Notes audit fixes', () => {
  beforeEach(() => {
    configureNotesRuntimeDeps({ closeModal: vi.fn(), navigate: vi.fn(), rememberModalTrigger: vi.fn() });
    document.body.innerHTML = '<div id="modal-overlay"><div id="detail-modal"></div></div>';
    state.importedData.notes = [{ date: '2026-04-01', text: 'Existing note' }];
  });

  it('rejects prototype-pollution keys and non-integer indices in openNoteEditor and deleteNote', async () => {
    for (const badIndex of ['constructor', 'toString', '__proto__', -1, 1.5, Number.NaN]) {
      openNoteEditor(null, badIndex);
      expect(document.getElementById('note-textarea')).toBeNull();
      await expect(deleteNote(badIndex)).resolves.toBe(false);
    }
    expect(hoisted.confirm).not.toHaveBeenCalled();
    expect(hoisted.saveImportedDataForProfile).not.toHaveBeenCalled();
  });

  it('rejects invalid calendar dates on save and falls back safely on Invalid Date in openNoteEditor', async () => {
    openNoteEditor(new Date('not-a-valid-date'));
    const dateInput = document.getElementById('note-date-input') as HTMLInputElement;
    expect(dateInput.value).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    // Note: jsdom <input type="date"> rejects non-YYYY-MM-DD strings when assigned to .value,
    // so test both impossible calendar date & raw mocked input value.
    const textarea = document.getElementById('note-textarea') as HTMLTextAreaElement;
    textarea.value = 'Checkup note';
    Object.defineProperty(dateInput, 'value', { value: '2026-02-31', configurable: true });
    await expect(saveNote(null)).resolves.toBe(false);
    expect(hoisted.saveImportedDataForProfile).not.toHaveBeenCalled();
    expect(hoisted.notify).toHaveBeenCalledWith(expect.stringContaining('valid date'), 'error');
    expect(textarea.value).toBe('Checkup note');
  });

  it('catches storage rejection cleanly without mutating live notes, blocks duplicate delete confirms, and clears session on close', async () => {
    const before = structuredClone(state.importedData.notes);
    hoisted.saveImportedDataForProfile.mockRejectedValueOnce(new Error('disk full'));
    openNoteEditor(null, 0);
    (document.getElementById('note-textarea') as HTMLTextAreaElement).value = 'Will fail first';
    await expect(saveNote(0)).resolves.toBe(false);
    expect(state.importedData.notes).toEqual(before);
    expect(hoisted.notify).toHaveBeenCalledWith('Could not save note changes. Try again.', 'error');

    // Retry succeeds after transient failure
    hoisted.saveImportedDataForProfile.mockResolvedValueOnce(true);
    await expect(saveNote(0)).resolves.toBe(true);
    expect(state.importedData.notes[0]!.text).toBe('Will fail first');

    // Session was cleared after save -> stale save without reopening is rejected
    await expect(saveNote(0)).resolves.toBe(false);

    // Concurrent deleteNote calls for the same note must not open two confirm dialogs
    const confirmPending = deferred<boolean>();
    hoisted.confirm.mockReturnValueOnce(confirmPending.promise);
    const del1 = deleteNote(0);
    const del2 = deleteNote(0);
    await expect(del2).resolves.toBe(false);
    expect(hoisted.confirm).toHaveBeenCalledTimes(1);
    confirmPending.resolve(false);
    await expect(del1).resolves.toBe(false);
  });
});

describe('Feedback audit fixes', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="feedback-modal-overlay"><div id="feedback-modal"></div></div>';
    openFeedbackModal();
  });

  it('never leaks unallowlisted or prototype-pollution AI provider strings and survives blocked storage', () => {
    const title = document.getElementById('feedback-title') as HTMLInputElement;
    const desc = document.getElementById('feedback-desc') as HTMLTextAreaElement;
    title.value = 'Privacy check';
    desc.value = 'Testing allowlisted provider output.';

    // Sensitive-looking custom value in provider slot must be scrubbed to 'other'
    hoisted.provider.mockReturnValueOnce('sk-secret-api-token-xyz');
    submitFeedback();
    let draft = (document.getElementById('feedback-draft') as HTMLTextAreaElement).value;
    expect(draft).not.toContain('sk-secret-api-token-xyz');
    expect(draft).toContain('- AI Provider: other');

    // Prototype key must not resolve to Function.prototype.toString
    title.value = 'Prototype check';
    title.dispatchEvent(new Event('input', { bubbles: true }));
    hoisted.provider.mockReturnValueOnce('toString');
    submitFeedback();
    draft = (document.getElementById('feedback-draft') as HTMLTextAreaElement).value;
    expect(draft).not.toContain('[native code]');
    expect(draft).toContain('- AI Provider: other');

    // Throwing getTheme / getAIProvider must not crash submitFeedback
    title.value = 'Blocked storage check';
    title.dispatchEvent(new Event('input', { bubbles: true }));
    hoisted.theme.mockImplementationOnce(() => { throw new DOMException('blocked', 'SecurityError'); });
    hoisted.provider.mockImplementationOnce(() => { throw new DOMException('blocked', 'SecurityError'); });
    expect(() => submitFeedback()).not.toThrow();
    draft = (document.getElementById('feedback-draft') as HTMLTextAreaElement).value;
    expect(draft).toContain('- Theme: unknown');
    expect(draft).toContain('- AI Provider: none');
  });

  it('prevents rapid double-submit, clamps programmatic long titles, and clears stale drafts on edit', () => {
    const title = document.getElementById('feedback-title') as HTMLInputElement;
    const desc = document.getElementById('feedback-desc') as HTMLTextAreaElement;
    title.value = 'A'.repeat(300);
    desc.value = 'Reproducible issue description.';

    submitFeedback();
    submitFeedback(); // Immediate duplicate must be debounced
    expect(hoisted.openWindow).toHaveBeenCalledTimes(1);

    const [openedUrl] = hoisted.openWindow.mock.calls[0]!;
    const parsed = new URL(openedUrl);
    // '[Bug] ' (6 chars) + 160-char clamped title = 166 chars max
    expect(parsed.searchParams.get('title')!.length).toBeLessThanOrEqual(166);

    // Editing resets stale result link and draft
    desc.value = 'Updated description.';
    desc.dispatchEvent(new Event('input', { bubbles: true }));
    const result = document.getElementById('feedback-result')!;
    expect(result.hidden).toBe(true);
    expect(result.querySelector('a')!.getAttribute('href')).toBeNull();
    expect((document.getElementById('feedback-draft') as HTMLTextAreaElement).value).toBe('');
  });
});
