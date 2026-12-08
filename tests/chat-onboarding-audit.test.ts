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
import {
  _countFilledCards, buildContextInterviewPrompt, getUnfilledContextAreas, goToOnboardingStep,
  skipProviderSetup, startContextInterview, configureChatOnboarding,
} from '../js/chat-onboarding.js';
import { configureChatEmptyStateDeps, renderEmptyChatState } from '../js/chat-empty-state.js';
import { closeModalOverlay } from '../js/modal-lifecycle.js';
import { CHAT_TOOL_INSTRUCTIONS, requestsChatProposal } from '../shared/chat-tool-instructions.js';
import { getVeniceModel, setVeniceModel, syncVeniceModelSelection } from '../js/api-provider-storage.js';
import { projectContextRecord } from '../js/agent-context-records.js';
import { projectAgentDraftCards } from '../js/agent-draft-presentation.js';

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

  it('does not auto-start empty tour on first visit and defers desktop guided chat until legal-consent-accepted', async () => {
    vi.useFakeTimers();
    state.currentProfile = 'fresh_user';
    state.importedData = createDefaultProfileData();
    state.chatHistory = [];
    document.body.innerHTML = `
      <main id="main-content"></main>
      <div id="chat-panel"></div>
      <div id="legal-consent-overlay"></div>
    `;
    const startEmptyTour = vi.fn();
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
        startEmptyTour,
        startTour: () => {},
      });

      view.showDashboard({ dates: [], categories: {} });
      await vi.advanceTimersByTimeAsync(1000);
      expect(startEmptyTour).not.toHaveBeenCalled();
      expect(openChatPanel).not.toHaveBeenCalled();

      document.getElementById('legal-consent-overlay')?.remove();
      globalThis.dispatchEvent(new Event('legal-consent-accepted'));
      await vi.advanceTimersByTimeAsync(900);
      expect(startEmptyTour).not.toHaveBeenCalled();
      expect(openChatPanel).toHaveBeenCalledOnce();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: prevInnerWidth });
      configureDashboardPageRuntimeDeps(prevDeps);
    }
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

  it('builds a tailored conversational intake prompt that skips filled areas and does not trip Turn 1 proposal repair', () => {
    const empty = createDefaultProfileData();
    expect(getUnfilledContextAreas(empty)).toHaveLength(9);
    const fullPrompt = buildContextInterviewPrompt(empty);
    expect(fullPrompt).toContain('2–3 quick questions');
    expect(fullPrompt).toContain('starter blood tests');
    expect(requestsChatProposal(fullPrompt)).toBe(false);

    const partial = createDefaultProfileData();
    partial.healthGoals = [{ text: 'Better energy' }];
    (partial as Record<string, unknown>).diet = { style: 'Mediterranean' };
    const remaining = getUnfilledContextAreas(partial);
    expect(remaining).toHaveLength(7);
    expect(remaining).not.toContain('health goals');
    expect(remaining).not.toContain('diet & digestion');
    const partialPrompt = buildContextInterviewPrompt(partial);
    expect(partialPrompt).not.toContain('health goals');
    expect(partialPrompt).toContain('medical & family history');
    expect(requestsChatProposal(partialPrompt)).toBe(false);

    expect(CHAT_TOOL_INSTRUCTIONS).toContain('When the user asks to be interviewed to build their health context');
  });

  it('starts conversational context intake cleanly when AI is connected and sends the interview prompt', () => {
    state.currentProfile = 'interview_user';
    state.importedData = createDefaultProfileData();
    localStorage.setItem('labcharts-ai-provider', 'ollama');
    localStorage.setItem('labcharts-ollama', JSON.stringify({ url: 'http://127.0.0.1:11434', model: 'llama3' }));
    sessionStorage.setItem('chat-onboard-force-step-interview_user', 'cards');
    localStorage.setItem('labcharts-onboard-context-cards-skipped-interview_user', '1');
    document.body.innerHTML = '<textarea id="chat-input"></textarea>';
    const sendChatMessage = vi.fn();
    configureChatOnboarding({ sendChatMessage });

    startContextInterview();
    expect(sendChatMessage).toHaveBeenCalledOnce();
    expect((document.getElementById('chat-input') as HTMLTextAreaElement).value).toContain('Interview me step by step');
    expect(sessionStorage.getItem('chat-onboard-force-step-interview_user')).toBeNull();
    expect(localStorage.getItem('labcharts-onboard-extras-done-interview_user')).toBe('1');
    expect(localStorage.getItem('labcharts-onboard-context-cards-skipped-interview_user')).toBeNull();
  });

  it('reopens Chat back to Step 3 when an optional add-on modal closes', async () => {
    vi.useFakeTimers();
    state.currentProfile = 'step3_return';
    state.importedData = createDefaultProfileData();
    state.profileSex = 'female';
    state.chatHistory = [];
    state.profiles = [{ id: 'step3_return', name: 'Ada', created: '2026-01-01' }];
    localStorage.setItem('labcharts-ai-provider', 'ollama');
    localStorage.setItem('labcharts-ollama', JSON.stringify({ url: 'http://127.0.0.1:11434', model: 'llama3' }));

    document.body.innerHTML = `
      <div id="chat-panel" class="open"><div id="chat-messages"></div></div>
      <div id="settings-modal-overlay" class="modal-overlay"></div>
    `;
    const panel = document.getElementById('chat-panel')!;
    const container = document.getElementById('chat-messages')!;
    const openChatPanel = vi.fn(() => { panel.classList.add('open'); });
    const prevEmptyDeps = configureChatEmptyStateDeps({
      closeChatPanel: () => { panel.classList.remove('open'); },
      openChatPanel,
    });
    try {
      renderEmptyChatState(container, panel);
      const wearablesBtn = container.querySelector<HTMLButtonElement>('[data-chat-empty-action="open-wearables-settings"]')!;
      expect(wearablesBtn).not.toBeNull();
      wearablesBtn.click();
      expect(panel.classList.contains('open')).toBe(false);

      const settingsOverlay = document.getElementById('settings-modal-overlay')!;
      settingsOverlay.classList.add('show');
      closeModalOverlay(settingsOverlay);
      await vi.advanceTimersByTimeAsync(200);
      expect(openChatPanel).toHaveBeenCalledOnce();
    } finally {
      configureChatEmptyStateDeps(prevEmptyDeps);
    }
  });

  it('defaults new Venice connections to GLM 5.3 Flash -> DeepSeek Flash -> Grok 4.1 Fast/Grok 4 while preserving explicit choices', () => {
    // 1. Primary: GLM 5.3 Flash wins over llama-3.3-70b when no model is explicitly saved
    localStorage.removeItem('labcharts-venice-model');
    localStorage.removeItem('labcharts-venice-model-regular');
    syncVeniceModelSelection([
      { id: 'llama-3.3-70b', name: 'Llama 3.3 70B' },
      { id: 'grok-41-fast', name: 'Grok 4.1 Fast' },
      { id: 'deepseek-v4-1-flash', name: 'DeepSeek V4.1 Flash' },
      { id: 'z-ai-glm-5-3-flash', name: 'GLM 5.3 Flash' },
    ], []);
    expect(getVeniceModel()).toBe('z-ai-glm-5-3-flash');

    // 2. Fallback 1: DeepSeek Flash when GLM 5.3 Flash is unavailable
    localStorage.removeItem('labcharts-venice-model');
    localStorage.removeItem('labcharts-venice-model-regular');
    syncVeniceModelSelection([
      { id: 'llama-3.3-70b', name: 'Llama 3.3 70B' },
      { id: 'grok-41-fast', name: 'Grok 4.1 Fast' },
      { id: 'deepseek-v4-1-flash', name: 'DeepSeek V4.1 Flash' },
    ], []);
    expect(getVeniceModel()).toBe('deepseek-v4-1-flash');

    // 3. Fallback 2: Grok 4.1 Fast / Grok 4 when GLM + DeepSeek Flash are unavailable
    localStorage.removeItem('labcharts-venice-model');
    localStorage.removeItem('labcharts-venice-model-regular');
    syncVeniceModelSelection([
      { id: 'llama-3.3-70b', name: 'Llama 3.3 70B' },
      { id: 'grok-41-fast', name: 'Grok 4.1 Fast' },
    ], []);
    expect(getVeniceModel()).toBe('grok-41-fast');

    // 4. Explicit user selection is never overridden
    setVeniceModel('llama-3.3-70b');
    syncVeniceModelSelection([
      { id: 'llama-3.3-70b', name: 'Llama 3.3 70B' },
      { id: 'z-ai-glm-5-3-flash', name: 'GLM 5.3 Flash' },
    ], []);
    expect(getVeniceModel()).toBe('llama-3.3-70b');
  });

  it('lists allowed enum options in context record errors and keeps add proposal cards compact', () => {
    expect(() => projectContextRecord('diagnoses', null, {
      field: 'familyHistory',
      operation: 'add',
      record: { relative: 'grandfather', condition: 'Alzheimers' },
    })).toThrow(/maternal_grandfather.*paternal_grandfather/);

    const cards = projectAgentDraftCards({
      agentDrafts: [{
        id: 'draft-1',
        profileId: 'p1',
        kind: 'context',
        status: 'pending',
        summary: 'Update Health Goals: Health goals (2 additions)',
        payload: {
          card: 'healthGoals',
          baseline: 'null',
          changes: [
            { field: 'goals', operation: 'add', record: { text: 'Improve sleep', severity: 'major' } },
            { field: 'goals', operation: 'add', record: { text: 'Better energy', severity: 'mild' } },
          ],
          evidence: 'Looks good, save it',
          reason: 'Confirmed interview summary.',
        },
      }],
    });
    expect(cards).toHaveLength(1);
    expect(cards[0]!.title).toBe('Health Goals');
    expect(cards[0]!.summary).toBe('Health goals (2 additions)');
    const primary = cards[0]!.rows.filter(r => !r.secondary);
    const secondary = cards[0]!.rows.filter(r => r.secondary);
    expect(primary.some(r => r.label === 'Destination')).toBe(false);
    expect(primary.some(r => r.label.includes('current'))).toBe(false);
    expect(primary.filter(r => r.label === 'Health goals · add')).toHaveLength(2);
    expect(secondary.map(r => r.label)).toEqual(['You said', 'Reason']);

    const scalarCards = projectAgentDraftCards({
      agentDrafts: [{
        id: 'd2',
        profileId: 'p1',
        kind: 'context',
        status: 'pending',
        summary: 'Update Stress: Stress level',
        payload: {
          card: 'stress',
          baseline: 'null',
          changes: [{ field: 'level', value: 'high' }],
          evidence: 'Looks good, save it',
          reason: 'Confirmed interview summary.',
        },
      }],
    });
    expect(scalarCards[0]!.title).toBe('Stress');
    expect(scalarCards[0]!.rows.some(r => r.label.includes('current'))).toBe(false);
    expect(scalarCards[0]!.rows.some(r => r.label === 'Stress level · proposed' && r.value === 'high')).toBe(true);
  });
});
