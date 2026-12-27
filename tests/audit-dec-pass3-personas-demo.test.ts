// @vitest-environment jsdom
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { state } from '../js/state.js';
import { createDefaultProfileData } from '../js/profile.js';
import { withPublicDemoSeeding } from '../js/public-demo-mode.js';
import { createDashboardPageView, configureDashboardPageRuntimeDeps } from '../js/dashboard-page-view.js';
import { configureChatOnboarding, startContextInterview, useChatPrompt } from '../js/chat-onboarding.js';
import { configureChatEmptyStateDeps, renderEmptyChatState } from '../js/chat-empty-state.js';
import { sendChatMessage } from '../js/chat-send.js';
import { ownChatHeader } from '../js/chat-header-view.js';
import { refreshChatHeaderWebSearch } from '../js/chat-header-presentation.js';
import {
  AssistantPreferenceConflict,
  assistantWebSearchAvailable,
  commitAssistantPreferences,
  readAssistantPreferences,
} from '../js/assistant-preferences.js';
import { SUN_ENGINE_VERSION } from '../js/sun-sessions-store.js';
import { DEVICE_ENGINE_VERSION } from '../js/light-device-session-engine.js';
import { runPostProfileStartupMaintenance, startConnectedWearableServices } from '../js/startup-maintenance.js';
import { initFolderBackup, scheduleAutoBackup } from '../js/backup.js';
import { installShellActionDelegates } from '../js/shell-actions.js';
import { configureSettingsModuleBridge } from '../js/settings-runtime-bridge.js';
import { setChatPersonality } from '../js/chat-personalities.js';
import {
  closePersonalityEditor,
  generateCustomPersonality,
  openCustomPersonaDeletionReview,
  saveCustomPersonality,
} from '../js/chat-personality-editing.js';
import {
  clearNutritionMeals,
  deleteActiveProfileMeal,
  deleteNutritionDB,
  deleteNutritionMeal,
  putNutritionMeal,
  restoreNutritionArchive,
  saveActiveProfileMeal,
  setLocalNutritionComparison,
} from '../js/nutrition-store.js';
import {
  clearCycleDB,
  clearCycleSource,
  deleteCycleDB,
  setCycleMeta,
  upsertCycleObservation,
  upsertCycleObservationBatch,
} from '../js/cycle-store.js';
import {
  deleteAllManualMetrics,
  deleteBodyMeasurement,
  deleteManualMetric,
  ensureManualConnection,
  logBodyMeasurement,
  logManualBP,
  logManualMetric,
  migrateBiometricsToManual,
  reconcileManualMetricTombstones,
} from '../js/wearables-manual.js';
import * as crypto from '../js/crypto.js';
import { deleteBlob, getBlob } from '../js/blob-storage.js';
import { personaJournalFence, personaJournalKey } from '../js/persona-storage-transaction.js';
import {
  customPersonalityStorageKey,
  customPersonalityTombstoneStorageKey,
  loadCustomPersonalitiesFromStorage,
  mergeCustomPersonalitiesFromReplica,
} from '../js/chat-personality-storage.js';
import { loadChatPersonality, pickPersonaIcon } from '../js/chat-personality-models.js';
import { mountPublicDemoBanner } from '../js/public-demo-bootstrap.js';
import { buildPublicDemoAppDeploy } from '../scripts/build-public-demo-deploy.mjs';
import { installPersonaCommandTestLocks } from './helpers/persona-command-locks.js';

const ORIGINAL_STATE = {
  profile: state.currentProfile,
  thread: state.currentThreadId,
  root: state.importedData,
  threads: state.chatThreads,
  history: state.chatHistory,
  persona: state.currentChatPersonality,
};

function makeEmptyDashboardView() {
  return createDashboardPageView({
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
    startTour: () => {},
  });
}

describe('Pass 3 audit regressions: Custom Personas & Public Demo / Hosted Transition', () => {
  beforeEach(() => {
    delete document.documentElement.dataset.publicDemo;
    localStorage.clear();
    sessionStorage.clear();
    document.body.innerHTML = '';
    document.body.className = '';
    state.currentProfile = 'pass3_profile';
    state.currentThreadId = 'pass3_thread';
    state.importedData = createDefaultProfileData();
    state.chatThreads = [];
    state.chatHistory = [];
    state.currentChatPersonality = 'default';
  });

  afterEach(async () => {
    delete document.documentElement.dataset.publicDemo;
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    closePersonalityEditor({ returnToPicker: false });
    (window as unknown as Record<string, unknown>).__WEARABLES_TEST = true;
    await crypto._setTestSessionKey(null);
    delete (window as unknown as Record<string, unknown>).__WEARABLES_TEST;
    localStorage.clear();
    sessionStorage.clear();
    document.body.innerHTML = '';
    document.body.className = '';
    state.currentProfile = ORIGINAL_STATE.profile;
    state.currentThreadId = ORIGINAL_STATE.thread;
    (state as { importedData: unknown }).importedData = ORIGINAL_STATE.root;
    state.chatThreads = ORIGINAL_STATE.threads;
    state.chatHistory = ORIGINAL_STATE.history;
    state.currentChatPersonality = ORIGINAL_STATE.persona;
    configureChatOnboarding({
      renderChatMessages: () => {},
      openSettingsModal: () => {},
      closeChatPanel: () => {},
      sendChatMessage: () => {},
      startOpenRouterOAuth: () => {},
    });
  });

  // ── 1. Public Demo Mode & Tour vs Onboarding Chat / Web Search ──

  it('suppresses desktop chat autostart when #tour-overlay is visible or Public Demo Mode is active', async () => {
    vi.useFakeTimers();
    const openChatPanel = vi.fn();
    const prevDeps = configureDashboardPageRuntimeDeps({ openChatPanel });
    const prevInnerWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    try {
      // Case A: Active tour overlay blocks autostart
      document.body.innerHTML = '<main id="main-content"></main><div id="chat-panel"></div><div id="tour-overlay"></div>';
      const view = makeEmptyDashboardView();
      view.showDashboard();
      expect(document.body.classList.contains('chat-autostart-reserved')).toBe(false);
      await vi.advanceTimersByTimeAsync(1000);
      expect(openChatPanel).not.toHaveBeenCalled();

      // Case B: Public Demo Mode returns early in scheduleDesktopChatAutostart
      document.body.innerHTML = '<main id="main-content"></main><div id="chat-panel"></div>';
      document.documentElement.dataset.publicDemo = 'true';
      view.showDashboard();
      expect(document.body.classList.contains('chat-autostart-reserved')).toBe(false);
      await vi.advanceTimersByTimeAsync(1000);
      expect(openChatPanel).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: prevInnerWidth });
      configureDashboardPageRuntimeDeps(prevDeps);
    }
  });

  it('blocks chat onboarding actions, prompts, interviews, and direct chat sends in Public Demo Mode', async () => {
    document.documentElement.dataset.publicDemo = 'true';
    const startOAuth = vi.fn();
    const openSettings = vi.fn();
    const sendCb = vi.fn();
    configureChatOnboarding({
      startOpenRouterOAuth: startOAuth,
      openSettingsModal: openSettings,
      sendChatMessage: sendCb,
    });

    document.body.innerHTML = `
      <div id="chat-panel">
        <div id="chat-messages"></div>
        <textarea id="chat-input">Hello</textarea>
        <button id="chat-send-btn"></button>
        <button id="oauth-btn" data-chat-onboarding-action="start-openrouter-oauth">Connect</button>
      </div>
    `;

    (document.getElementById('oauth-btn') as HTMLButtonElement).click();
    expect(startOAuth).not.toHaveBeenCalled();
    expect(openSettings).not.toHaveBeenCalled();

    useChatPrompt('Summarize my labs');
    startContextInterview();
    expect(sendCb).not.toHaveBeenCalled();
    expect(localStorage.getItem(`labcharts-onboard-extras-done-${state.currentProfile}`)).toBeNull();

    await sendChatMessage();
    expect(state.chatHistory).toHaveLength(0);
    expect(state.chatThreads).toHaveLength(0);

    // Delegated chat-empty-state click/change/input actions are blocked in Public Demo Mode
    const openProviderQuiz = vi.fn();
    const prevEmptyDeps = configureChatEmptyStateDeps({ openChatProviderQuiz: openProviderQuiz });
    try {
      const container = document.getElementById('chat-messages') as HTMLElement;
      const panel = document.getElementById('chat-panel') as HTMLElement;
      renderEmptyChatState(container, panel);
      const quizBtn = document.createElement('button');
      quizBtn.type = 'button';
      quizBtn.dataset.chatEmptyAction = 'open-provider-quiz';
      container.appendChild(quizBtn);
      quizBtn.click();
      expect(openProviderQuiz).not.toHaveBeenCalled();

      const promptBtn = document.createElement('button');
      promptBtn.type = 'button';
      promptBtn.dataset.chatEmptyAction = 'use-prompt';
      promptBtn.dataset.prompt = 'Test prompt';
      container.appendChild(promptBtn);
      promptBtn.click();
      expect(sendCb).not.toHaveBeenCalled();
    } finally {
      configureChatEmptyStateDeps(prevEmptyDeps);
    }
  });

  it('hides web search in chat header and blocks web-search / assistant preference writes in Public Demo Mode', async () => {
    document.documentElement.dataset.publicDemo = 'true';
    localStorage.setItem('labcharts-chat-websearch', 'on');

    const root = document.createElement('div');
    root.dataset.chatHeaderView = '1';
    document.body.appendChild(root);
    const rendered: Array<Record<string, unknown>> = [];
    const handle = ownChatHeader(root, next => { rendered.push(next as Record<string, unknown>); }, () => {});
    try {
      refreshChatHeaderWebSearch();
      expect(rendered.at(-1)).toEqual({
        webSearchVisible: false,
        webSearchEnabled: false,
        webSearchTitle: '',
      });
    } finally {
      handle.destroy();
    }

    expect(assistantWebSearchAvailable()).toBe(false);
    expect(readAssistantPreferences().webSearch).toBe(false);
    await expect(commitAssistantPreferences({ webSearch: false })).rejects.toThrow(AssistantPreferenceConflict);
    expect(localStorage.getItem('labcharts-chat-websearch')).toBe('on');

    vi.resetModules();
    const loader = await import('../js/chat-loader.js');
    expect(await loader.setChatWebSearchEnabled(true)).toBe(false);
    expect(loader.isChatModuleLoaded()).toBe(false);
  });

  // ── 2. Demo fixture engineVersion & startup-maintenance ──

  it('stamps current sun and device engine versions on both demo fixtures and skips startup maintenance in Public Demo Mode', async () => {
    for (const rel of ['data/demo-male.json', 'data/demo-female.json']) {
      const fixture = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8')) as {
        sunSessions: Array<{ engineVersion?: number }>;
        deviceSessions: Array<{ engineVersion?: number }>;
      };
      expect(fixture.sunSessions.length).toBeGreaterThan(0);
      expect(fixture.deviceSessions.length).toBeGreaterThan(0);
      expect(fixture.sunSessions.every(s => s.engineVersion === SUN_ENGINE_VERSION)).toBe(true);
      expect(fixture.deviceSessions.every(s => s.engineVersion === DEVICE_ENGINE_VERSION)).toBe(true);
    }

    document.documentElement.dataset.publicDemo = 'true';
    vi.useFakeTimers();
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    state.importedData.sunSessions = [{ id: 's1', startedAt: Date.now() }] as unknown as NonNullable<typeof state.importedData.sunSessions>;
    state.importedData.wearableConnections = {
      oura: { connectedAt: '2026-01-01', accessToken: 'tok' } as never,
    };
    runPostProfileStartupMaintenance();
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    expect(await startConnectedWearableServices()).toBe(false);
  });

  // ── 3. Public Demo Mode backup suppression ──

  it('suppresses auto-backups and folder-backup IDB initialization in Public Demo Mode', async () => {
    document.documentElement.dataset.publicDemo = 'true';
    vi.useFakeTimers();
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const idbOpen = vi.fn();
    vi.stubGlobal('indexedDB', { open: idbOpen });
    (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker = vi.fn();

    try {
      scheduleAutoBackup();
      expect(setTimeoutSpy).not.toHaveBeenCalled();

      await initFolderBackup();
      expect(idbOpen).not.toHaveBeenCalled();

      vi.resetModules();
      const initFolderBackupMock = vi.fn();
      vi.doMock('../js/crypto.js', () => ({
        initEncryption: vi.fn(async () => {}),
        initBroadcastChannel: vi.fn(),
        initFolderBackup: initFolderBackupMock,
      }));
      vi.doMock('../js/sun-uvdata-config.js', () => ({
        initMeteoConfigCache: vi.fn(async () => {}),
      }));
      const foundation = await import('../js/startup-foundation.js');
      await foundation.initializeStartupFoundation();
      expect(initFolderBackupMock).not.toHaveBeenCalled();
      vi.doUnmock('../js/crypto.js');
      vi.doUnmock('../js/sun-uvdata-config.js');
    } finally {
      delete (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker;
    }
  });

  // ── 4. Public Demo Mode unguarded write paths ──

  it('blocks Settings shell action, persona mutations, and nutrition/cycle/manual writes in Public Demo Mode while permitting seeding', async () => {
    document.documentElement.dataset.publicDemo = 'true';
    installShellActionDelegates();
    const openSettingsModal = vi.fn();
    const prevBridge = configureSettingsModuleBridge({ openSettingsModal });
    try {
      document.body.innerHTML = '<button id="settings-btn" data-shell-action="open-settings">Settings</button>';
      (document.getElementById('settings-btn') as HTMLButtonElement).click();
      expect(openSettingsModal).not.toHaveBeenCalled();
    } finally {
      configureSettingsModuleBridge(prevBridge);
    }

    await setChatPersonality('coach');
    expect(state.currentChatPersonality).toBe('default');

    await saveCustomPersonality();
    const delReview = await openCustomPersonaDeletionReview('custom_1');
    expect(delReview.opened).toBe(false);
    expect(await delReview.completion).toEqual({ status: 'conflict', selection: 'unchanged' });
    await generateCustomPersonality();

    const idbOpen = vi.fn();
    vi.stubGlobal('indexedDB', { open: idbOpen, deleteDatabase: vi.fn() });

    await expect(putNutritionMeal('demo-p', { id: 'm1', eatenAt: '2026-08-01T12:00:00Z' })).rejects.toThrow(/public demo/i);
    await expect(saveActiveProfileMeal({ id: 'm1', eatenAt: '2026-08-01T12:00:00Z' })).rejects.toThrow(/public demo/i);
    await expect(deleteActiveProfileMeal('m1')).rejects.toThrow(/public demo/i);
    await deleteNutritionMeal('demo-p', 'm1');
    await clearNutritionMeals('demo-p');
    expect(await setLocalNutritionComparison('demo-p', { ok: true })).toBeNull();
    expect(await restoreNutritionArchive('demo-p', { version: 1, meals: [] })).toBe(0);
    await deleteNutritionDB('demo-p');

    await upsertCycleObservation('demo-p', { source: 'manual', date: '2026-08-01' });
    await upsertCycleObservationBatch('demo-p', [{ source: 'manual', date: '2026-08-01' }]);
    await clearCycleSource('demo-p', 'manual');
    await setCycleMeta('demo-p', 'k', 'v');
    await clearCycleDB('demo-p');
    await deleteCycleDB('demo-p');

    expect(await ensureManualConnection()).toBe(false);
    expect(await migrateBiometricsToManual(state.currentProfile, { weight: [{ date: '2026-08-01', value: 70, unit: 'kg' }] }))
      .toEqual({ skipped: 'public-demo' });
    expect(await reconcileManualMetricTombstones(state.currentProfile)).toEqual({ skipped: 'public-demo' });
    await expect(logManualMetric(state.currentProfile, 'weight', { date: '2026-08-01', value: 70 })).rejects.toThrow(/public demo/i);
    await expect(logManualBP(state.currentProfile, { date: '2026-08-01', systolic: 120, diastolic: 80 })).rejects.toThrow(/public demo/i);
    await expect(logBodyMeasurement(state.currentProfile, { kind: 'waist', field: 'waist_navel', date: '2026-08-01', value: 80, unit: 'cm' } as never)).rejects.toThrow(/public demo/i);
    await expect(deleteManualMetric(state.currentProfile, 'weight', '2026-08-01')).rejects.toThrow(/public demo/i);
    await expect(deleteBodyMeasurement(state.currentProfile, 'waist_navel', '2026-08-01')).rejects.toThrow(/public demo/i);
    await expect(deleteAllManualMetrics(state.currentProfile)).rejects.toThrow(/public demo/i);
    expect(idbOpen).not.toHaveBeenCalled();

    // During withPublicDemoSeeding(), seeding writes are not short-circuited by the public-demo guard.
    const seedingResult = await withPublicDemoSeeding(() => migrateBiometricsToManual('', null));
    expect(seedingResult).toEqual({ skipped: 'no-profile' });
  });

  // ── 5. Custom Persona import & edge-case fixes ──

  it('protects populated local personas from incoming import tombstones, clones only persona fields, and normalizes legacy single-object imports', async () => {
    installPersonaCommandTestLocks();
    (window as unknown as { __WEARABLES_TEST: boolean }).__WEARABLES_TEST = true;
    const profileId = 'pass3-persona-import';
    state.currentProfile = profileId;
    const catalogKey = customPersonalityStorageKey(profileId);
    const deletedKey = customPersonalityTombstoneStorageKey(profileId);
    await deleteBlob(personaJournalKey(profileId));

    const existing = {
      id: 'custom_local',
      name: 'Local Coach',
      icon: '🌿',
      promptText: 'Keep me intact',
      updatedAt: '2026-08-01T00:00:00.000Z',
    };
    localStorage.setItem(catalogKey, JSON.stringify([existing]));
    expect(localStorage.getItem(deletedKey)).toBeNull();

    // A) Populated local catalog with null rawDeleted must NOT apply incoming.customPersonalityDeleted in import mode
    const skipResult = await mergeCustomPersonalitiesFromReplica(
      {
        customPersonalities: [],
        customPersonalityDeleted: { custom_local: Date.parse('2099-01-01T00:00:00.000Z') },
        // Uncloneable extra field on caller object must not cause DataCloneError
        uncloneableExtra: () => 'ignored',
      } as { customPersonalities?: unknown; customPersonalityDeleted?: unknown },
      profileId,
      'import',
    );
    expect(skipResult).toEqual({ changed: false, recoveryPending: false });
    expect(JSON.parse(localStorage.getItem(catalogKey)!)).toEqual([existing]);
    expect(localStorage.getItem(deletedKey)).toBeNull();

    // B) Legacy single-object customPersonalities imports gracefully into empty storage
    localStorage.removeItem(catalogKey);
    localStorage.removeItem(deletedKey);
    const legacyResult = await mergeCustomPersonalitiesFromReplica(
      {
        customPersonalities: { name: 'Legacy Mentor', promptText: 'Be direct', opaqueMeta: { keep: 1 } },
      },
      profileId,
      'import',
    );
    expect(legacyResult.changed).toBe(true);
    const imported = JSON.parse(localStorage.getItem(catalogKey)!) as Array<Record<string, unknown>>;
    expect(imported).toHaveLength(1);
    expect(imported[0]).toMatchObject({
      id: 'custom_migrated',
      name: 'Legacy Mentor',
      promptText: 'Be direct',
      opaqueMeta: { keep: 1 },
    });
    expect(await getBlob(personaJournalKey(profileId))).toBeNull();
    expect(localStorage.getItem(personaJournalFence(profileId))).toBeNull();
  });

  it('migrates legacy "custom" preference to the first usable persona and falls back to "default" when none are usable', async () => {
    installPersonaCommandTestLocks();
    const profileId = 'pass3-legacy-pref';
    state.currentProfile = profileId;
    const prefKey = `labcharts-${profileId}-chatPersonality`;
    const catalogKey = customPersonalityStorageKey(profileId);
    vi.stubGlobal('location', { origin: 'https://app.getbased.health', hostname: 'app.getbased.health' });

    const unusable = { id: 'custom_no_agreement', name: 'Unusable', icon: 'A', promptText: 'Needs agreement' };
    const usable = {
      id: 'custom_agreed',
      name: 'Usable',
      icon: 'B',
      promptText: 'Has agreement',
      personaAgreement: { accepted: true, version: 1, acceptedAt: '2026-08-01T00:00:00.000Z', host: 'app.getbased.health', statement: 'ok' },
    };

    // Picks second persona because first is unusable
    localStorage.setItem(catalogKey, JSON.stringify([unusable, usable]));
    await loadCustomPersonalitiesFromStorage(profileId);
    localStorage.setItem(prefKey, 'custom');
    loadChatPersonality();
    expect(state.currentChatPersonality).toBe('custom_agreed');
    expect(localStorage.getItem(prefKey)).toBe('custom_agreed');

    // Falls back to 'default' when none are usable
    localStorage.setItem(catalogKey, JSON.stringify([unusable]));
    await loadCustomPersonalitiesFromStorage(profileId);
    localStorage.setItem(prefKey, 'custom');
    loadChatPersonality();
    expect(state.currentChatPersonality).toBe('default');
    expect(localStorage.getItem(prefKey)).toBe('default');
  });

  it('resets _generatedPersonaIcon when regenerating a draft with no leading emoji', async () => {
    vi.resetModules();
    installPersonaCommandTestLocks();
    (window as unknown as { __WEARABLES_TEST: boolean }).__WEARABLES_TEST = true;
    const generateReplies = [
      { text: '☀️\n\nSolar persona instructions.' },
      { text: 'Plain instructions without a leading emoji.' },
    ];
    vi.doMock('../js/ai-feature-routing.js', () => ({
      hasAssistantFeatureProvider: () => true,
      callAssistantFeatureAI: vi.fn(async () => generateReplies.shift() ?? { text: 'Fallback' }),
    }));
    try {
      const { state: freshState } = await import('../js/state.js');
      const editing = await import('../js/chat-personality-editing.js');
      const storage = await import('../js/chat-personality-storage.js');
      const profileId = 'pass3-icon-reset';
      freshState.currentProfile = profileId;
      freshState.currentThreadId = 't1';
      freshState.chatHistory = [];
      freshState.importedData = createDefaultProfileData();
      vi.stubGlobal('location', { origin: 'http://127.0.0.1:8000', hostname: '127.0.0.1' });

      editing.startNewCustomPersonality({ hostname: '127.0.0.1' });
      const nameInput = document.getElementById('chat-personality-custom-name') as HTMLInputElement;
      const textarea = document.querySelector('.chat-personality-custom-textarea') as HTMLTextAreaElement;
      nameInput.value = 'Plain Coach';

      await editing.generateCustomPersonality();
      expect(textarea.value).toBe('Solar persona instructions.');

      await editing.generateCustomPersonality();
      expect(textarea.value).toBe('Plain instructions without a leading emoji.');

      await editing.saveCustomPersonality();
      const stored = JSON.parse(localStorage.getItem(storage.customPersonalityStorageKey(profileId))!) as Array<{ icon: string; name: string }>;
      expect(stored).toHaveLength(1);
      expect(stored[0]!.icon).toBe(pickPersonaIcon('Plain Coach'));
      expect(stored[0]!.icon).not.toBe('☀️');
      editing.closePersonalityEditor({ returnToPicker: false });
      await deleteBlob(personaJournalKey(profileId));
    } finally {
      vi.doUnmock('../js/ai-feature-routing.js');
    }
  });

  it('continues importing nutrition data when chat.customPersonalities is malformed in JSON import', async () => {
    vi.resetModules();
    const restoreNutritionArchive = vi.fn(async () => 2);
    vi.doMock('../js/nutrition-store.js', () => ({ restoreNutritionArchive }));
    vi.doMock('../js/data.js', () => ({
      saveImportedData: vi.fn(async () => true),
      saveImportedDataForProfile: vi.fn(async () => true),
      invalidateActiveDataCache: vi.fn(),
    }));
    vi.doMock('../js/export-runtime.js', () => ({
      clearDemoLoadingProfile: vi.fn(),
      isDemoLoadingProfile: vi.fn(() => false),
      refreshImportRuntimeShell: vi.fn(async () => {}),
    }));
    installPersonaCommandTestLocks();
    try {
      const { state: freshState } = await import('../js/state.js');
      const { importDataJSON } = await import('../js/export-import.js');
      freshState.currentProfile = 'pass3-malformed-import';
      freshState.importedData = createDefaultProfileData();
      const backup = {
        entries: [{ date: '2026-07-01', markers: { 'biochemistry.glucose': 5.0 } }],
        chat: {
          threads: [],
          messages: {},
          customPersonalities: { malformedLegacy: true },
        },
        nutrition: { version: 1, meals: [{ id: 'm1', eatenAt: '2026-07-01T12:00:00Z' }] },
      };
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      await importDataJSON(new File([JSON.stringify(backup)], 'legacy.json', { type: 'application/json' }));
      expect(warnSpy).toHaveBeenCalled();
      expect(restoreNutritionArchive).toHaveBeenCalledTimes(1);
    } finally {
      vi.doUnmock('../js/nutrition-store.js');
      vi.doUnmock('../js/data.js');
      vi.doUnmock('../js/export-runtime.js');
    }
  });

  // ── 6. Public Demo Banner & Deploy Config ──

  it('points "Move hosted data" to app.getbased.health on public demo origins and stays relative on hosted origins', () => {
    vi.stubGlobal('location', { origin: 'https://demo.getbased.health', hostname: 'demo.getbased.health' });
    mountPublicDemoBanner();
    const demoLinks = [...document.querySelectorAll<HTMLAnchorElement>('#public-demo-banner a')];
    const demoMove = demoLinks.find(a => a.textContent === 'Move hosted data');
    expect(demoMove?.getAttribute('href')).toBe('https://app.getbased.health/app/migration.html');

    document.getElementById('public-demo-banner')?.remove();
    document.documentElement.dataset.publicDemo = 'true';
    vi.stubGlobal('location', { origin: 'https://app.getbased.health', hostname: 'app.getbased.health' });
    mountPublicDemoBanner();
    const hostedLinks = [...document.querySelectorAll<HTMLAnchorElement>('#public-demo-banner a')];
    const hostedMove = hostedLinks.find(a => a.textContent === 'Move hosted data');
    expect(hostedMove?.getAttribute('href')).toBe('/app/migration.html');
  });

  it('includes no-cache route for version.js and service-worker.js in the public demo deploy config', async () => {
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'getbased-pass3-demo-deploy-'));
    try {
      const sourceDir = path.join(tempRoot, 'dist');
      const outputDir = path.join(tempRoot, 'out');
      await fsp.mkdir(sourceDir, { recursive: true });
      await fsp.writeFile(path.join(sourceDir, 'index.html'), '<!doctype html><title>demo</title>');
      await buildPublicDemoAppDeploy(sourceDir, outputDir);
      const vercelConfig = JSON.parse(await fsp.readFile(path.join(outputDir, 'vercel.json'), 'utf8')) as {
        routes: Array<{ src: string; headers?: Record<string, string>; continue?: boolean }>;
      };
      const noCacheRoute = vercelConfig.routes.find(r => r.src === '^/(?:version|service-worker)\\.js$');
      expect(noCacheRoute).toEqual({
        src: '^/(?:version|service-worker)\\.js$',
        headers: { 'Cache-Control': 'no-cache' },
        continue: true,
      });
    } finally {
      await fsp.rm(tempRoot, { recursive: true, force: true });
    }
  });

  it('links to https://demo.getbased.health from MigrationRecovery only in hosted recovery mode', async () => {
    const { default: MigrationRecovery, mount, unmount, flushSync } = await import('../js/components/MigrationRecovery.svelte.native.js');
    const { initialMigrationView } = await import('../js/migration-view.js');
    const noopActions = {
      transfer: async () => {},
      restoreHandoff: async () => {},
      export: async () => {},
      inspect: async () => {},
      restore: async () => {},
      download: () => {},
      cancel: () => {},
      snapshot: async () => {},
      recoveryWords: async () => {},
    };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const mounted = mount(MigrationRecovery, {
      target: host,
      props: { initial: { ...initialMigrationView(), recoveryOnly: true }, actions: noopActions },
    });
    flushSync();
    try {
      const recoveryLinks = [...host.querySelectorAll<HTMLAnchorElement>('a[href="https://demo.getbased.health"]')];
      expect(recoveryLinks.length).toBeGreaterThanOrEqual(2);
      expect(recoveryLinks.some(a => a.textContent?.includes('Try public demo'))).toBe(true);

      mounted.update({ ...initialMigrationView(), recoveryOnly: false });
      flushSync();
      expect(host.querySelectorAll('a[href="https://demo.getbased.health"]').length).toBe(0);
    } finally {
      unmount(mounted);
      host.remove();
    }
  });
});
