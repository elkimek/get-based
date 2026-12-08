// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createChatProfileOnboardingController, isValidOnboardingProfileName } from '../js/chat-profile-onboarding-controller.js';
import type { ChatProfileDraft, ChatProfileOrigin, ChatProfileSavePorts } from '../js/chat-profile-onboarding-contract.js';
import { createCustomSettingsController } from '../js/custom-settings-controller.js';
import type { CustomSettingsServices } from '../js/custom-settings-controller.js';
import type { CustomSettingsView } from '../js/custom-settings-contract.js';
import { createCliAgentSettingsController } from '../js/cli-agent-settings-controller.js';
import { buildCliAgentSettingsSnapshot } from '../js/cli-agent-settings-presentation.js';
import { normalizeDiscoveredAgent } from '../js/agent-host-discovery.js';
import type { CliAgentSettingsView } from '../js/cli-agent-settings-contract.js';
import { createDefaultProfileData } from '../js/profile.js';
import { initChatScrollControls, resetChatScrollToTop } from '../js/chat-scroll.js';
import { createDashboardPageView, configureDashboardPageRuntimeDeps } from '../js/dashboard-page-view.js';
import { state } from '../js/state.js';
import { _countFilledCards, goToOnboardingStep, skipProviderSetup, configureChatOnboarding } from '../js/chat-onboarding.js';

describe('onboarding P1-P2 audit regression tests', () => {
  const savedProfile = state.currentProfile;
  const savedData = state.importedData;
  const savedHistory = state.chatHistory;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    document.body.innerHTML = '';
    document.body.className = '';
  });

  afterEach(() => {
    vi.useRealTimers();
    state.currentProfile = savedProfile;
    (state as { importedData: unknown }).importedData = savedData;
    state.chatHistory = savedHistory;
    document.body.innerHTML = '';
    document.body.className = '';
    configureChatOnboarding({ renderChatMessages: () => {}, openSettingsModal: () => {}, closeChatPanel: () => {} });
  });

  it('defers first-visit empty tour until legal-consent-accepted instead of dropping it behind the legal gate', async () => {
    vi.useFakeTimers();
    state.currentProfile = 'fresh_user';
    state.importedData = createDefaultProfileData();
    state.chatHistory = [];
    document.body.innerHTML = `
      <main id="main-content"></main>
      <div id="legal-consent-overlay"></div>
    `;
    const startEmptyTour = vi.fn();
    const view = createDashboardPageView({
      setupDropZone: () => {},
      markerHasData: () => false,
      buildDashboardWidgetContext: () => ({}),
      getDashboardWidgetPrefs: () => ({}),
      getVisibleDashboardWidgetViews: () => [],
      projectOnboardingBanner: () => null,
      projectAIConnectionReminder: () => null,
      projectDashboardControlButtons: () => null,
      projectDashboardWidget: () => null,
      isDashboardOrganizeMode: () => false,
      loadFocusCard: () => {},
      loadContextCardTips: () => {},
      startEmptyTour,
      startTour: () => {},
    });

    view.showDashboard({ dates: [], categories: {} });
    await vi.advanceTimersByTimeAsync(500);
    expect(startEmptyTour).not.toHaveBeenCalled();

    document.getElementById('legal-consent-overlay')?.remove();
    globalThis.dispatchEvent(new Event('legal-consent-accepted'));
    await vi.advanceTimersByTimeAsync(150);
    expect(startEmptyTour).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('defers returning desktop chat autostart while the legal re-consent overlay is blocking', async () => {
    vi.useFakeTimers();
    state.currentProfile = 'returning_user';
    state.importedData = createDefaultProfileData();
    state.chatHistory = [];
    localStorage.setItem('labcharts-returning_user-emptyTour', 'completed');
    document.body.innerHTML = `
      <main id="main-content"></main>
      <div id="chat-panel"></div>
      <div id="legal-consent-overlay"></div>
    `;
    const openChatPanel = vi.fn();
    const prevDeps = configureDashboardPageRuntimeDeps({ openChatPanel });
    const prevInnerWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    try {
      const view = createDashboardPageView({
        setupDropZone: () => {},
        markerHasData: () => false,
        buildDashboardWidgetContext: () => ({}),
        getDashboardWidgetPrefs: () => ({}),
        getVisibleDashboardWidgetViews: () => [],
        projectOnboardingBanner: () => null,
        projectAIConnectionReminder: () => null,
        projectDashboardControlButtons: () => null,
        projectDashboardWidget: () => null,
        isDashboardOrganizeMode: () => false,
        loadFocusCard: () => {},
        loadContextCardTips: () => {},
        startEmptyTour: () => {},
        startTour: () => {},
      });

      view.showDashboard({ dates: [], categories: {} });
      await vi.advanceTimersByTimeAsync(1000);
      expect(openChatPanel).not.toHaveBeenCalled();
      expect(document.body.classList.contains('chat-autostart-reserved')).toBe(false);

      document.getElementById('legal-consent-overlay')?.remove();
      globalThis.dispatchEvent(new Event('legal-consent-accepted'));
      await vi.advanceTimersByTimeAsync(900);
      expect(openChatPanel).toHaveBeenCalledOnce();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: prevInnerWidth });
      configureDashboardPageRuntimeDeps(prevDeps);
    }
  });

  it('resetChatScrollToTop resets scrollTop to top (or preserved offset) and hides jump-to-latest', () => {
    document.body.innerHTML = `
      <div id="chat-messages"></div>
      <button id="chat-jump-latest"><span class="chat-jump-latest-label">Jump to latest</span></button>
    `;
    const container = document.getElementById('chat-messages')!;
    const button = document.getElementById('chat-jump-latest') as HTMLButtonElement;
    Object.defineProperties(container, {
      scrollHeight: { configurable: true, value: 1400 },
      clientHeight: { configurable: true, value: 300 },
      scrollTop: { configurable: true, writable: true, value: 900 },
    });
    initChatScrollControls();
    resetChatScrollToTop(container);
    expect(container.scrollTop).toBe(0);
    expect(button.hidden).toBe(true);

    resetChatScrollToTop(container, 420);
    expect(container.scrollTop).toBe(420);
    expect(button.hidden).toBe(true);
  });

  it('persists provider-pending across session clears once Step 2 is entered and clears on skip or later steps', () => {
    state.currentProfile = 'step2_profile';
    localStorage.setItem('labcharts-ai-provider', 'custom');
    localStorage.removeItem('labcharts-custom-url');
    localStorage.removeItem('labcharts-custom-key');
    configureChatOnboarding({ renderChatMessages: () => {} });

    goToOnboardingStep(2);
    expect(localStorage.getItem('labcharts-onboard-provider-pending-step2_profile')).toBe('1');

    skipProviderSetup();
    expect(localStorage.getItem('labcharts-onboard-provider-pending-step2_profile')).toBeNull();
    expect(localStorage.getItem('labcharts-onboard-provider-skipped-step2_profile')).toBe('1');

    goToOnboardingStep(2);
    expect(localStorage.getItem('labcharts-onboard-provider-pending-step2_profile')).toBe('1');
    goToOnboardingStep(4);
    expect(localStorage.getItem('labcharts-onboard-provider-pending-step2_profile')).toBeNull();
  });

  it('validates height/weight bounds, clears DOB when emptied, and rejects Default as profile name', async () => {
    expect(isValidOnboardingProfileName('')).toBe(false);
    expect(isValidOnboardingProfileName('  Default  ')).toBe(false);
    expect(isValidOnboardingProfileName('Ada')).toBe(true);

    let currentDob: string | null = '1990-01-02';
    const draft: ChatProfileDraft = {
      name: 'Ada', sex: 'female', dob: '', height: '-10', heightUnit: 'cm', weight: '', weightUnit: 'kg', country: '',
    };
    const view = {
      readDraft: () => draft, setPending: vi.fn(), setError: vi.fn(),
      setSex: vi.fn(), setLatitude: vi.fn(), setContinueEnabled: vi.fn(), setHeight: vi.fn(),
    };
    const ports: ChatProfileSavePorts = {
      rename: vi.fn(async () => true), dob: vi.fn(async () => true), sex: vi.fn(async () => true),
      height: vi.fn(async () => true), location: vi.fn(async () => true), data: vi.fn(async () => true),
      weight: vi.fn(async () => true), latitude: vi.fn(() => ''), currentDob: () => currentDob,
      publishDob: vi.fn(v => { currentDob = v || null; }), publishSex: vi.fn(), saved: vi.fn(), today: () => '2026-10-07',
    };
    const origin: ChatProfileOrigin = { profileId: 'p1', data: createDefaultProfileData(), view, current: () => true };
    const controller = createChatProfileOnboardingController(ports);

    expect(await controller.saveProfile(origin, draft, true)).toBe(false);
    expect(view.setError).toHaveBeenLastCalledWith('Please enter a valid height.');
    expect(ports.height).not.toHaveBeenCalled();

    draft.height = '';
    draft.weight = '-5';
    expect(await controller.saveProfile(origin, draft, true)).toBe(false);
    expect(view.setError).toHaveBeenLastCalledWith('Please enter a valid weight.');
    expect(ports.weight).not.toHaveBeenCalled();

    draft.weight = '';
    expect(await controller.saveProfile(origin, draft, true)).toBe(true);
    expect(ports.dob).toHaveBeenCalledWith('p1', '');
    expect(ports.publishDob).toHaveBeenCalledWith('');
    expect(currentDob).toBeNull();
  });

  it('invokes connected callback on successful Custom API and CLI agent onboarding connects', async () => {
    const customConnected = vi.fn();
    let url = '', key = '';
    const customView: CustomSettingsView = {
      isCurrent: () => true,
      readConnection: () => ({ url: 'https://api.example.test/v1', key: 'sk-test' }),
      setConnection: () => {}, readManualModel: () => '', clearPrivateFields: vi.fn(),
      getModels: () => ({ selectedModel: '', modelDisplay: '', groups: [], pricing: { text: '', tone: 'secondary' } }),
      setModels: vi.fn(), refresh: vi.fn(), setSaveState: vi.fn(),
    };
    const customServices: CustomSettingsServices = {
      provider: () => 'custom', url: () => url, key: () => key,
      validate: vi.fn(async () => ({ valid: true })), activate: vi.fn(async () => true),
      persist: vi.fn(async (u, k) => { url = u; key = k; }), load: vi.fn(async () => {}),
      snapshot: () => ({ connected: true, models: customView.getModels() }),
      notify: vi.fn(), connected: customConnected,
    };
    await createCustomSettingsController().save(customView, customServices);
    expect(customConnected).toHaveBeenCalledOnce();

    const cliConnected = vi.fn();
    const context = { agent: 'codex', target: 'local', model: 'first', effort: 'high', backend: 'direct' };
    const connection = { endpoint: 'http://127.0.0.1:8324', token: 'TOKEN' };
    const companion = normalizeDiscoveredAgent({ id: 'codex', status: 'available', compatible: true, ...connection, controlAuthorized: true, runtimeMode: 'installed', capabilities: [] });
    const snapshot = buildCliAgentSettingsSnapshot([companion], { selectedAgent: 'codex', backend: 'direct', collapsed: new Set(), platform: 'linux', origin: 'http://localhost:8000', theme: 'dark' });
    const cliView: CliAgentSettingsView = { isCurrent: () => true, getSnapshot: () => snapshot, refresh: vi.fn(), setStatus: vi.fn(), setBusy: vi.fn(), getModelHost: () => null, resizeFrame: vi.fn() };
    const cliController = createCliAgentSettingsController({
      view: () => cliView, platform: () => 'linux', context: () => ({ ...context }), connection: () => ({ ...connection }),
      companion: () => ({ id: companion.id, endpoint: companion.endpoint, token: companion.token }),
      connect: vi.fn(async () => {}), discover: vi.fn(async () => [companion]),
      models: vi.fn(async () => [{ id: 'first', inputModalities: ['text'] }]),
      target: () => 'local', cacheModels: vi.fn(),
      save: vi.fn(async ({ agent }) => { context.agent = agent; }), control: vi.fn(async () => ({})),
      setBackend: vi.fn(v => { context.backend = v; }), notify: vi.fn(), confirm: vi.fn(async () => true),
      clipboard: vi.fn(async () => {}), refresh: vi.fn(async () => {}), onConnected: cliConnected,
      resetModels: vi.fn(), busyChanged: vi.fn(),
    });
    await cliController.toggle(true, 'codex');
    expect(cliConnected).toHaveBeenCalledOnce();
    await cliController.toggle(false, 'codex');
    expect(cliConnected).toHaveBeenCalledOnce();
  });

  it('leaves existing weight readings untouched when weightDirty is false (unchanged hydrated weight)', async () => {
    const data = createDefaultProfileData();
    data.biometrics = {
      weight: [{ date: '2026-09-01', value: 72, unit: 'kg', source: 'manual' }],
      bp: [],
      pulse: [],
    };
    const draft: ChatProfileDraft = {
      name: 'Ada', sex: 'female', dob: '', height: '', heightUnit: 'cm',
      weight: '72', weightUnit: 'kg', weightDirty: false, country: '',
    };
    const view = {
      readDraft: () => draft, setPending: vi.fn(), setError: vi.fn(),
      setSex: vi.fn(), setLatitude: vi.fn(), setContinueEnabled: vi.fn(), setHeight: vi.fn(),
    };
    const ports: ChatProfileSavePorts = {
      rename: vi.fn(async () => true), dob: vi.fn(async () => true), sex: vi.fn(async () => true),
      height: vi.fn(async () => true), location: vi.fn(async () => true), data: vi.fn(async () => true),
      weight: vi.fn(async () => true), latitude: vi.fn(() => ''), publishDob: vi.fn(), publishSex: vi.fn(),
      saved: vi.fn(), today: () => '2026-10-07',
    };
    const origin: ChatProfileOrigin = { profileId: 'p1', data, view, current: () => true };
    const controller = createChatProfileOnboardingController(ports);

    expect(await controller.saveProfile(origin, draft, true)).toBe(true);
    expect(ports.data).not.toHaveBeenCalled();
    expect(ports.weight).not.toHaveBeenCalled();
    expect(data.biometrics.weight).toEqual([{ date: '2026-09-01', value: 72, unit: 'kg', source: 'manual' }]);
  });

  it('counts filled context cards accurately using hasCardContent, healthGoalList, and EMF assessments', () => {
    const data = createDefaultProfileData();
    // Empty nested objects / false booleans should NOT be counted as filled
    (data as Record<string, unknown>).diet = { notes: '', tags: [], emptyNested: {} };
    (data as Record<string, unknown>).healthGoals = [];
    // EMF assessment alone SHOULD count toward the environment card
    (data as Record<string, unknown>).emfAssessments = [{ date: '2026-10-01', rooms: [{ name: 'Bedroom' }] }];
    (data as Record<string, unknown>).sleepRest = { quality: 'good' };
    state.importedData = data;
    expect(_countFilledCards()).toBe(2);
  });
});
