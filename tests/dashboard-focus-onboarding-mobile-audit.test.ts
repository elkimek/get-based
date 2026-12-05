// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  mobileRenderer: null as null | {
    renderMobileDashboardPage: ReturnType<typeof vi.fn>;
    hydrateMobileDashboardPage: ReturnType<typeof vi.fn>;
  },
  mobileLoad: vi.fn<() => Promise<{
    renderMobileDashboardPage: ReturnType<typeof vi.fn>;
    hydrateMobileDashboardPage: ReturnType<typeof vi.fn>;
  }>>(),
  mobileViewport: false,
  providerAvailable: true,
  callAI: vi.fn<(...args: unknown[]) => Promise<{ text: string; usage?: unknown }>>(),
  canQueryLens: false,
  queryLens: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  ensureSNPTable: vi.fn<() => Promise<unknown>>(),
  ensureHaplogroupTable: vi.fn<() => Promise<unknown>>(),
  loadDnaModule: vi.fn<() => Promise<unknown>>(),
  dnaHelpers: null as Record<string, (...args: unknown[]) => unknown> | null,
  snpTableCache: null as Record<string, unknown> | null,
  haplogroupTableCache: null as Record<string, unknown> | null,
}));

vi.mock('../js/dashboard-renderer-loader.js', () => ({
  getLoadedDesktopDashboardRenderer: () => ({
    renderDesktopDashboardPage: () => '<section class="dashboard-widgets">Desktop</section>',
    hydrateDesktopDashboardPage: vi.fn(),
  }),
  loadDesktopDashboardRenderer: vi.fn(),
  getLoadedMobileDashboardRenderer: () => hoisted.mobileRenderer,
  loadMobileDashboardRenderer: () => hoisted.mobileLoad(),
}));

vi.mock('../js/mobile-dashboard-runtime.js', () => ({
  addMobileDashboardBreakpointListener: vi.fn(),
  addMobileDashboardVisualViewportListener: vi.fn(),
  addMobileDashboardWindowListener: vi.fn(),
  getMobileDashboardVisualBottomOffset: () => 0,
  isMobileDashboardRuntimeViewport: () => hoisted.mobileViewport,
  scrollMobileDashboardToTop: vi.fn(),
}));

vi.mock('../js/ai-feature-routing.js', async importOriginal => ({
  ...await importOriginal<typeof import('../js/ai-feature-routing.js')>(),
  hasAssistantFeatureProvider: () => hoisted.providerAvailable,
  callAssistantFeatureAI: (...args: unknown[]) => hoisted.callAI(...args),
  getAssistantFeatureIdentity: () => ({ subscription: true }),
}));

vi.mock('../js/lens.js', async importOriginal => ({
  ...await importOriginal<typeof import('../js/lens.js')>(),
  canQueryLens: () => hoisted.canQueryLens,
  queryLens: (...args: unknown[]) => hoisted.queryLens(...args),
}));

vi.mock('../js/health-data-loader.js', async importOriginal => ({
  ...await importOriginal<typeof import('../js/health-data-loader.js')>(),
  loadCatalog: vi.fn().mockResolvedValue(null),
  loadContextCardTips: vi.fn(),
  loadContextHealthDots: vi.fn(),
  ensureSNPTable: () => hoisted.ensureSNPTable(),
  ensureHaplogroupTable: () => hoisted.ensureHaplogroupTable(),
  loadDnaModule: () => hoisted.loadDnaModule(),
}));

vi.mock('../js/dna-runtime-bridge.js', async importOriginal => ({
  ...await importOriginal<typeof import('../js/dna-runtime-bridge.js')>(),
  getDnaModuleFunction: (name: string) => hoisted.dnaHelpers?.[name] ?? null,
}));

vi.mock('../js/dashboard-widget-runtime.js', async importOriginal => ({
  ...await importOriginal<typeof import('../js/dashboard-widget-runtime.js')>(),
  getDashboardSnpTableCache: () => hoisted.snpTableCache,
  getDashboardHaplogroupTableCache: () => hoisted.haplogroupTableCache,
}));

import { state } from '../js/state.js';
import { createDefaultProfileData, profileStorageKey } from '../js/profile.js';
import { getActiveData, getFocusCardFingerprint, invalidateActiveDataCache } from '../js/data.js';
import { recordLabPanelState } from '../js/lab-panel-deletions.js';
import { setMarkerPlacement } from '../js/marker-placement.js';
import {
  setGroupInAIContext,
  setInsightContextCardsEnabled,
  setLabMarkersContextEnabled,
  setLightSunContextEnabled,
} from '../js/lab-context-settings.js';
import { analyzeOnboardingAI, buildOnboardingContext, getDefaultsFingerprint } from '../js/sun-onboarding-ai.js';
import {
  analyzeDayAI,
  buildDayContext,
  getDayFingerprint,
  getLightTodayDashboardView,
  getLightTodayHeroView,
} from '../js/light-today-ai.js';
import { createLensPageHandlers } from '../js/lens-pages.js';
import { loadFocusCard, projectFocusCard } from '../js/focus-card.js';
import { createDashboardLabWidgetRenderers } from '../js/dashboard-lab-widget-renderers.js';
import { configureMobileDashboardView, renderMobileDashboard } from '../js/mobile-dashboard.js';
import { createDashboardPageView } from '../js/dashboard-page-view.js';
import { createDashboardQuickMarkerCore } from '../js/dashboard-quick-marker-core.js';
import { configureDashboardWidgetRuntimeDeps } from '../js/dashboard-widget-runtime.js';
import { createDashboardRecommendationWidget } from '../js/dashboard-recommendation-widget.js';
import { configureRecommendationModuleBridge, setRecommendationsCatalogCache } from '../js/recommendations-runtime.js';
import { createDashboardWidgetRenderers } from '../js/dashboard-widget-renderers.js';
import { createDashboardWidgetControls } from '../js/dashboard-widget-controls.js';
import { setOnboardingFocus } from '../js/onboarding-view.js';
import { configureOnboardingViewRuntimeDeps } from '../js/onboarding-view-runtime.js';
import { configureChatRuntimeCallbacks } from '../js/chat-runtime.js';
import { retireDashboardRenderRequests } from '../js/dashboard-render-request.js';
import { createDashboardViewComposition } from '../js/dashboard-view-composition.js';
import { createProductionDashboardShell } from '../js/dashboard-view-shell.js';
import type { LabContext } from '../types/dashboard-lab-widget-renderers.js';
import type { MobileCallbacks } from '../types/mobile-dashboard.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const savedState = {
  currentProfile: state.currentProfile,
  currentView: state.currentView,
  importedData: state.importedData,
  profileSex: state.profileSex,
  profileDob: state.profileDob,
  unitSystem: state.unitSystem,
  rangeMode: state.rangeMode,
  chatHistory: state.chatHistory,
  nutritionSummary: state.nutritionSummary,
  _activeDetailMarkerId: state._activeDetailMarkerId,
};

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  document.body.innerHTML = '';
  document.body.className = '';
  document.documentElement.className = '';
  Object.assign(state, {
    currentProfile: 'audit-t34',
    currentView: 'dashboard',
    importedData: createDefaultProfileData(),
    profileSex: 'female',
    profileDob: '1990-01-01',
    unitSystem: 'SI',
    rangeMode: 'reference',
    chatHistory: [],
    nutritionSummary: null,
    _activeDetailMarkerId: null,
  });
  invalidateActiveDataCache();
  setRecommendationsCatalogCache(null);
  hoisted.mobileRenderer = null;
  hoisted.mobileLoad.mockReset();
  hoisted.mobileViewport = false;
  hoisted.providerAvailable = true;
  hoisted.callAI.mockReset();
  hoisted.canQueryLens = false;
  hoisted.queryLens.mockReset();
  hoisted.ensureSNPTable.mockReset().mockResolvedValue({});
  hoisted.ensureHaplogroupTable.mockReset().mockResolvedValue({});
  hoisted.loadDnaModule.mockReset().mockResolvedValue({});
  hoisted.dnaHelpers = null;
  hoisted.snpTableCache = null;
  hoisted.haplogroupTableCache = null;
});

afterEach(() => {
  vi.useRealTimers();
  retireDashboardRenderRequests();
  Object.assign(state, savedState);
  invalidateActiveDataCache();
  setRecommendationsCatalogCache(null);
  localStorage.clear();
  sessionStorage.clear();
  document.body.innerHTML = '';
  document.body.className = '';
  document.documentElement.className = '';
  vi.restoreAllMocks();
});

describe('P0: Light onboarding & Light Today AI disclosure controls', () => {
  function seedSunAndVitD() {
    state.importedData.sunDefaults = {
      fitzpatrick: 'III',
      completedAt: Date.now(),
    };
    state.importedData.healthGoals = [{ severity: 'major', text: 'Sleep deeper' }];
    state.importedData.sleepRest = { qualityScore: 6, bedtime: '23:00', wakeup: '07:00' };
    state.importedData.entries = [
      {
        date: '2026-06-01',
        panelId: 'panel-vitd',
        markers: { 'vitamins.vitaminD': 72 },
      },
    ];
  }

  it('gates sun-onboarding-ai context, fingerprint, and analysis on Light & Sun toggle', async () => {
    seedSunAndVitD();
    setLightSunContextEnabled(false);

    expect(buildOnboardingContext()).toBe('');
    expect(getDefaultsFingerprint()).toBe('');
    const result = await analyzeOnboardingAI();
    expect(result).toBeNull();
    expect(hoisted.callAI).not.toHaveBeenCalled();

    setLightSunContextEnabled(true);
    expect(buildOnboardingContext()).toContain('Fitzpatrick III');
    expect(getDefaultsFingerprint()).not.toBe('');
  });

  it('omits healthGoals and sleepRest from sun-onboarding-ai when Insight Cards are disabled', () => {
    seedSunAndVitD();
    setInsightContextCardsEnabled(false);

    const ctx = buildOnboardingContext();
    expect(ctx).not.toContain('Sleep deeper');
    expect(ctx).not.toContain('Sleep quality');
    expect(ctx).not.toContain('Reported bedtime');

    setInsightContextCardsEnabled(true);
    const enabledCtx = buildOnboardingContext();
    expect(enabledCtx).toContain('Sleep deeper');
    expect(enabledCtx).toContain('Sleep quality (self-rated): 6/10');
  });

  it('gates light-today-ai context, fingerprint, analysis, views, and healthGoals on Light & Sun and Insight Cards toggles', async () => {
    seedSunAndVitD();
    const today = new Date();
    state.importedData.sunSessions = [
      { id: 'sun-today-1', startedAt: today.getTime() - 120000, endedAt: today.getTime() - 60000, durationMin: 1 } as never,
    ];

    const fpAllOn = getDayFingerprint({ date: today });
    expect(fpAllOn).not.toBe('');
    expect(buildDayContext({ date: today })).toContain('Sleep deeper');

    // Insight Cards off -> omits healthGoals and changes fingerprint
    setInsightContextCardsEnabled(false);
    expect(buildDayContext({ date: today })).not.toContain('Sleep deeper');
    expect(getDayFingerprint({ date: today })).not.toBe(fpAllOn);
    setInsightContextCardsEnabled(true);

    // Light & Sun off -> blocks context, fingerprint, manual analysis, and auto-fire/views
    setLightSunContextEnabled(false);
    expect(buildDayContext({ date: today })).toBe('');
    expect(getDayFingerprint({ date: today })).toBe('');
    expect(await analyzeDayAI(today)).toBeNull();
    expect(getLightTodayHeroView()).toBeNull();
    expect(getLightTodayDashboardView()).toBeNull();
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(hoisted.callAI).not.toHaveBeenCalled();

    setLightSunContextEnabled(true);
    expect(buildDayContext({ date: today })).toContain('Sun sessions (1)');
  });

  it('filters Vitamin D through lab disclosure controls and tombstones in both sun-onboarding-ai and light-today-ai', () => {
    seedSunAndVitD();
    expect(buildOnboardingContext()).toContain('72 nmol/l');
    expect(buildDayContext({ date: new Date('2026-06-01T12:00:00Z') })).toContain('72 nmol/l');

    // Lab Markers master toggle off
    setLabMarkersContextEnabled(false);
    expect(buildOnboardingContext()).not.toContain('25-OH-D');
    expect(buildDayContext({ date: new Date('2026-06-01T12:00:00Z') })).not.toContain('25-OH-D');
    setLabMarkersContextEnabled(true);

    // Vitamins group toggle off
    setGroupInAIContext('Vitamins', false);
    expect(buildOnboardingContext()).not.toContain('25-OH-D');
    expect(buildDayContext({ date: new Date('2026-06-01T12:00:00Z') })).not.toContain('25-OH-D');
    setGroupInAIContext('Vitamins', true);

    // Panel tombstone
    recordLabPanelState(state.importedData, state.importedData.entries[0]!, true);
    expect(buildOnboardingContext()).not.toContain('25-OH-D');
    expect(buildDayContext({ date: new Date('2026-06-01T12:00:00Z') })).not.toContain('25-OH-D');
    state.importedData.labPanelTombstones = {};

    // Date tombstone (_deleted)
    state.importedData._deleted = { entries: ['2026-06-01'] };
    expect(buildOnboardingContext()).not.toContain('25-OH-D');
    expect(buildDayContext({ date: new Date('2026-06-01T12:00:00Z') })).not.toContain('25-OH-D');
    state.importedData._deleted = {};

    // Per-marker tombstone
    state.importedData.entries[0]!.deletedMarkers = { 'vitamins.vitaminD': Date.now() };
    expect(buildOnboardingContext()).not.toContain('25-OH-D');
    expect(buildDayContext({ date: new Date('2026-06-01T12:00:00Z') })).not.toContain('25-OH-D');
  });
});

describe('P1: Focus Card fingerprint, disabled-labs prefill bypass, and concurrency', () => {
  it('invalidates getFocusCardFingerprint on tombstones, customMarkers, placements, unitSystem, rangeMode, and disclosure toggles', () => {
    const base = getFocusCardFingerprint();

    state.importedData.labPanelTombstones = { 'p1.2026-06-01': { deletedAt: 100, restoredAt: 0, updatedAt: 100 } };
    expect(getFocusCardFingerprint()).not.toBe(base);
    state.importedData.labPanelTombstones = {};

    state.importedData._deleted = { entries: ['2026-01-01'] };
    expect(getFocusCardFingerprint()).not.toBe(base);
    state.importedData._deleted = {};

    state.importedData._deletedAt = { entries: { '2026-01-01': 100 } };
    expect(getFocusCardFingerprint()).not.toBe(base);
    state.importedData._deletedAt = {};

    state.importedData._deletedClearedAt = { entries: { '2026-01-01': 200 } };
    expect(getFocusCardFingerprint()).not.toBe(base);
    state.importedData._deletedClearedAt = {};

    state.importedData.customMarkers = { 'custom.x': { name: 'X', unit: 'mg/L', category: 'custom', categoryLabel: 'Custom' } };
    expect(getFocusCardFingerprint()).not.toBe(base);
    state.importedData.customMarkers = {};

    state.importedData.markerPlacements = { 'vitamins.vitaminD': { categoryKey: 'custom' } };
    expect(getFocusCardFingerprint()).not.toBe(base);
    state.importedData.markerPlacements = {};

    state.unitSystem = 'US';
    expect(getFocusCardFingerprint()).not.toBe(base);
    state.unitSystem = 'SI';

    state.rangeMode = 'optimal';
    expect(getFocusCardFingerprint()).not.toBe(base);
    state.rangeMode = 'reference';

    setLabMarkersContextEnabled(false);
    const disabledFp = getFocusCardFingerprint();
    expect(disabledFp).not.toBe(base);
    setLabMarkersContextEnabled(true);
    expect(getFocusCardFingerprint()).not.toBe(disabledFp);
  });

  it('blocks cached and un-fingerprinted demo prefills when Lab Markers context is disabled', async () => {
    const cacheKey = profileStorageKey(state.currentProfile, 'focusCard');
    // Demo prefill without fingerprint
    localStorage.setItem(cacheKey, JSON.stringify({ text: 'Demo prefill labs summary.' }));
    setLabMarkersContextEnabled(false);

    expect(projectFocusCard()).toEqual({ body: { kind: 'message', text: 'No insight available' } });

    document.body.innerHTML = '<div id="focus-card-body"></div>';
    await loadFocusCard({ refreshStale: false });
    expect(document.getElementById('focus-card-body')?.textContent).toContain('No insight available');
    expect(document.getElementById('focus-card-body')?.textContent).not.toContain('Demo prefill');
    expect(hoisted.callAI).not.toHaveBeenCalled();
  });

  it('aborts prior in-flight loadFocusCard request and ignores stale results', async () => {
    state.importedData.entries = [{ date: '2026-06-01', markers: { 'vitamins.vitaminD': 35 } }];
    document.body.innerHTML = '<div id="focus-card-body"></div>';
    hoisted.canQueryLens = true;

    const firstLens = deferred<null>();
    const secondLens = deferred<null>();
    const lensSignals: AbortSignal[] = [];
    hoisted.queryLens
      .mockImplementationOnce((_hint, opts) => {
        lensSignals.push((opts as { signal?: AbortSignal })?.signal as AbortSignal);
        return firstLens.promise;
      })
      .mockImplementationOnce((_hint, opts) => {
        lensSignals.push((opts as { signal?: AbortSignal })?.signal as AbortSignal);
        return secondLens.promise;
      });

    const firstAI = deferred<{ text: string }>();
    const secondAI = deferred<{ text: string }>();
    const aiSignals: AbortSignal[] = [];
    hoisted.callAI
      .mockImplementationOnce((opts) => {
        aiSignals.push((opts as { signal?: AbortSignal })?.signal as AbortSignal);
        return firstAI.promise;
      })
      .mockImplementationOnce((opts) => {
        aiSignals.push((opts as { signal?: AbortSignal })?.signal as AbortSignal);
        return secondAI.promise;
      });

    const p1 = loadFocusCard({ userInitiated: true });
    await vi.waitFor(() => expect(hoisted.queryLens).toHaveBeenCalledTimes(1));
    expect(lensSignals[0]?.aborted).toBe(false);

    // Start second concurrent load before first finishes
    const p2 = loadFocusCard({ userInitiated: true });
    expect(lensSignals[0]?.aborted).toBe(true);
    await vi.waitFor(() => expect(hoisted.queryLens).toHaveBeenCalledTimes(2));

    // Resolve first lens and second lens; only second should reach AI and update DOM
    firstLens.resolve(null);
    secondLens.resolve(null);
    await vi.waitFor(() => expect(hoisted.callAI).toHaveBeenCalledTimes(1));
    expect(aiSignals[0]?.aborted).toBe(false);

    // First call was aborted before reaching AI; resolve the second AI call
    firstAI.resolve({ text: 'Fresh winning insight.' });
    await Promise.all([p1, p2]);
    expect(document.getElementById('focus-card-body')?.textContent).toContain('Fresh winning insight.');

    // Verify abort also cancels an in-flight callAssistantFeatureAI call
    localStorage.removeItem(profileStorageKey(state.currentProfile, 'focusCard'));
    hoisted.canQueryLens = false;
    const reqA = deferred<{ text: string }>();
    const reqB = deferred<{ text: string }>();
    const signals: AbortSignal[] = [];
    hoisted.callAI.mockReset()
      .mockImplementationOnce(opts => { signals.push((opts as { signal: AbortSignal }).signal); return reqA.promise; })
      .mockImplementationOnce(opts => { signals.push((opts as { signal: AbortSignal }).signal); return reqB.promise; });

    const runA = loadFocusCard({ userInitiated: true });
    await vi.waitFor(() => expect(hoisted.callAI).toHaveBeenCalledTimes(1));
    const runB = loadFocusCard({ userInitiated: true });
    expect(signals[0]?.aborted).toBe(true);
    await vi.waitFor(() => expect(hoisted.callAI).toHaveBeenCalledTimes(2));

    reqB.resolve({ text: 'Second call wins cleanly.' });
    await runB;
    reqA.resolve({ text: 'Stale first call must be ignored.' });
    await runA;

    expect(document.getElementById('focus-card-body')?.textContent).toContain('Second call wins cleanly.');
    expect(document.getElementById('focus-card-body')?.textContent).not.toContain('Stale first call');
  });
});

describe('P1: dashboardPearson skips null/empty values', () => {
  it('does not coerce null or empty draw values to 0 when computing dashboard correlations', () => {
    const lab = createDashboardLabWidgetRenderers({
      markerHasData: (m: { values?: unknown[] }) => Array.isArray(m?.values) && m.values.some(v => v != null && v !== ''),
      rerenderDashboardFromWidgetChange: vi.fn(),
    });
    const sparseData = {
      dates: ['2026-01-01', '2026-02-01', '2026-03-01', '2026-04-01'],
      categories: {
        lipids: {
          label: 'Lipids',
          markers: {
            apoB: { name: 'ApoB', unit: 'mg/dL', values: [100, 120, null, ''] },
            hdl: { name: 'HDL', unit: 'mg/dL', values: [50, 60, null, ''] },
          },
        },
      },
    };
    const ctx: LabContext = { data: sparseData, filteredData: sparseData, keyMarkers: [], trendAlerts: [], criticalFlags: [] };
    // Only 2 real overlapping points — must be empty, NOT r=1.00 from coerced 0s!
    expect(lab.projectDashboardCorrelationWidget(ctx)).toEqual({ kind: 'correlation-empty' });

    // With 3 real negatively correlated points + null dates, null dates are skipped cleanly
    const validData = {
      dates: ['2026-01-01', '2026-02-01', '2026-03-01', '2026-04-01', '2026-05-01'],
      categories: {
        lipids: {
          label: 'Lipids',
          markers: {
            apoB: { name: 'ApoB', unit: 'mg/dL', values: [100, 110, 120, null, null] },
            hdl: { name: 'HDL', unit: 'mg/dL', values: [70, 60, 50, null, null] },
          },
        },
      },
    };
    const validView = lab.projectDashboardCorrelationWidget({ data: validData, filteredData: validData, keyMarkers: [], trendAlerts: [], criticalFlags: [] });
    expect(validView.kind).toBe('correlations');
    if (validView.kind === 'correlations') {
      expect(validView.pairs[0]?.coefficient).toBe('-1.00');
    }
  });
});

describe('P1: Mobile Dashboard focus loading, bottom-nav dedupe, and deferred active class', () => {
  it('calls loadFocusCard, removes duplicate #mobile-bottom-tabs, and defers mobile-dashboard-active until mount', async () => {
    hoisted.mobileViewport = true;
    document.body.innerHTML = '<main id="main-content"></main><nav id="mobile-bottom-tabs" class="m-tabbar"></nav>';
    document.body.classList.add('mobile-tabs-active');

    const loadFocusCardSpy = vi.fn();
    const pending = deferred<{ renderMobileDashboardPage: ReturnType<typeof vi.fn>; hydrateMobileDashboardPage: ReturnType<typeof vi.fn> }>();
    hoisted.mobileLoad.mockReturnValue(pending.promise);

    const mobileDeps: MobileCallbacks = {
      buildDashboardWidgetContext: (d) => ({ data: d, filteredData: d }),
      getDashboardWidgetPrefs: () => ({ order: [], hidden: [] }),
      getVisibleDashboardWidgetViews: () => [],
      projectDashboardControlButtons: () => ({ organizeLabel: 'Customize', showReset: false }),
      isDashboardOrganizeMode: () => false,
      projectDashboardWidget: () => null,
      setupDropZone: vi.fn(),
      loadCommitHash: vi.fn(),
      navigate: vi.fn(),
      toggleMobileSidebar: vi.fn(),
      loadFocusCard: loadFocusCardSpy,
      loadContextCardTips: vi.fn(),
      loadCatalog: async () => { throw new Error('network down'); },
      cacheCatalog: vi.fn(),
    };
    configureMobileDashboardView(mobileDeps);

    const data = { dates: ['2026-06-01'], dateLabels: ['Jun 2026'], categories: {} };
    const promise = renderMobileDashboard(data);

    // While renderer is still loading asynchronously, mobile-dashboard-active must NOT be set yet
    expect(document.body.classList.contains('mobile-dashboard-active')).toBe(false);
    expect(loadFocusCardSpy).not.toHaveBeenCalled();

    const renderer = {
      renderMobileDashboardPage: vi.fn(() => '<section class="m-shell"><nav class="m-tabbar"></nav></section>'),
      hydrateMobileDashboardPage: vi.fn(),
    };
    hoisted.mobileRenderer = renderer;
    pending.resolve(renderer);
    await promise;

    expect(document.body.classList.contains('mobile-dashboard-active')).toBe(true);
    expect(document.body.classList.contains('mobile-tabs-active')).toBe(false);
    expect(document.getElementById('mobile-bottom-tabs')).toBeNull();
    expect(loadFocusCardSpy).toHaveBeenCalledWith({ refreshStale: false });
  });

  it('wires loadFocusCard into mobile dashboard from both dashboard-view-composition and dashboard-view-shell', () => {
    const loadFocus = vi.fn();
    hoisted.mobileViewport = true;
    hoisted.mobileRenderer = {
      renderMobileDashboardPage: vi.fn(() => '<section class="m-shell"></section>'),
      hydrateMobileDashboardPage: vi.fn(),
    };
    document.body.innerHTML = '<main id="main-content"></main>';

    createDashboardViewComposition({
      navigate: vi.fn(),
      showRecommendations: vi.fn(),
      showEmojiPicker: vi.fn(),
      renderFocusCard: vi.fn(),
      loadFocusCard: loadFocus,
      projectOnboardingBanner: () => null,
      projectAIConnectionReminder: () => null,
    });
    // Avoid triggering unrelated lazy widget module imports in this wiring check
    configureMobileDashboardView({
      getVisibleDashboardWidgetViews: () => [],
    });
    renderMobileDashboard({ dates: ['2026-06-01'], dateLabels: ['Jun 2026'], categories: {} });
    expect(loadFocus).toHaveBeenCalledTimes(1);
    expect(loadFocus).toHaveBeenCalledWith({ refreshStale: false });

    const shellFocus = vi.fn();
    createProductionDashboardShell({
      navigate: vi.fn(),
      showRecommendations: vi.fn(),
      showEmojiPicker: vi.fn(),
      renderFocusCard: vi.fn(),
      loadFocusCard: shellFocus,
      projectOnboardingBanner: () => null,
      projectAIConnectionReminder: () => null,
    }, vi.fn());
    // Shell registers mobile dashboard deps pointing to shellFocus; render an empty-prefs mobile shell
    configureMobileDashboardView({
      buildDashboardWidgetContext: (d: unknown) => ({ data: d, filteredData: d }),
      getDashboardWidgetPrefs: () => ({ order: [], hidden: [] }),
      getVisibleDashboardWidgetViews: () => [],
      projectDashboardControlButtons: () => ({ organizeLabel: 'Customize', showReset: false }),
      isDashboardOrganizeMode: () => false,
      projectDashboardWidget: () => null,
    });
    renderMobileDashboard({ dates: ['2026-06-01'], dateLabels: ['Jun 2026'], categories: {} });
    expect(shellFocus).toHaveBeenCalledTimes(1);
    expect(shellFocus).toHaveBeenCalledWith({ refreshStale: false });
  });
});

describe('P2: Empty tour timer guard, moved-marker pin refresh, recommendations catalog/devices, and Genome widget', () => {
  it('cancels 100ms startEmptyTour timer when profile, data, route, or main changes', () => {
    vi.useFakeTimers();
    const startEmptyTour = vi.fn();
    document.body.innerHTML = '<main id="main-content"></main>';
    const page = createDashboardPageView({
      setupDropZone: vi.fn(),
      markerHasData: () => false,
      buildDashboardWidgetContext: () => ({ data: { dates: [], categories: {} } }),
      getDashboardWidgetPrefs: () => ({ order: [], hidden: [] }),
      getVisibleDashboardWidgetViews: () => [],
      projectOnboardingBanner: () => null,
      projectAIConnectionReminder: () => null,
      projectDashboardControlButtons: () => null,
      projectDashboardWidget: () => null,
      isDashboardOrganizeMode: () => false,
      loadFocusCard: vi.fn(),
      loadContextCardTips: vi.fn(),
      startEmptyTour,
      startTour: vi.fn(),
    });

    // Profile switch cancels tour
    page.showDashboard({ dates: [], categories: {} });
    state.currentProfile = 'other-profile';
    vi.advanceTimersByTime(150);
    expect(startEmptyTour).not.toHaveBeenCalled();

    // Navigating away (removing empty-dashboard-active) cancels tour
    state.currentProfile = 'audit-t34';
    page.showDashboard({ dates: [], categories: {} });
    document.body.classList.remove('empty-dashboard-active');
    vi.advanceTimersByTime(150);
    expect(startEmptyTour).not.toHaveBeenCalled();

    // Staying on empty dashboard fires tour once
    page.showDashboard({ dates: [], categories: {} });
    vi.advanceTimersByTime(150);
    expect(startEmptyTour).toHaveBeenCalledTimes(1);
    expect(startEmptyTour).toHaveBeenCalledWith(true);
  });

  it('refreshes open Marker Detail modal when toggling pin for a moved/re-categorized marker', () => {
    state.importedData.customMarkers = {
      'customCat.customOne': { name: 'Custom', unit: 'mg/L', category: 'customCat', categoryLabel: 'Custom Cat' },
    };
    setMarkerPlacement(state.importedData, 'vitamins.vitaminD', 'customCat');
    state.importedData.entries = [{ date: '2026-06-01', markers: { 'vitamins.vitaminD': 60 } }];
    invalidateActiveDataCache();

    const showDetailModal = vi.fn();
    const prev = configureDashboardWidgetRuntimeDeps({ showDetailModal });
    try {
      state._activeDetailMarkerId = 'customCat_vitaminD';
      const core = createDashboardQuickMarkerCore(vi.fn());
      core.toggleDashboardQuickMarkerPin('customCat_vitaminD');
      expect(core.getDashboardQuickMarkerPins()).toEqual(['vitamins_vitaminD']);
      expect(showDetailModal).toHaveBeenCalledWith('customCat_vitaminD');
    } finally {
      configureDashboardWidgetRuntimeDeps(prev);
    }
  });

  it('transitions recommendations widget to empty on catalog fetch failure, recovers on retry, and respects deviceSessions', async () => {
    const loadCatalog = vi.fn().mockResolvedValueOnce(null);
    const prevBridge = configureRecommendationModuleBridge({
      isProductRecsEnabled: () => true,
      loadCatalog,
    });
    try {
      const widget = createDashboardRecommendationWidget({
        markerHasData: () => false,
        buildDashboardWidgetContext: (d: unknown) => ({ data: d, filteredData: d, trendAlerts: [], criticalFlags: [] }),
        showRecommendations: vi.fn(),
      });
      const ctx = { data: getActiveData(), filteredData: getActiveData(), trendAlerts: [], criticalFlags: [] };
      document.body.innerHTML = '<section class="dashboard-widget" data-widget-id="recommendations"><div class="dashboard-widget-body"></div></section>';

      expect(widget.projectDashboardRecommendationsWidget(ctx)).toEqual({ kind: 'loading' });
      expect(loadCatalog).toHaveBeenCalledTimes(1);

      await vi.waitFor(() => {
        const view = widget.projectDashboardRecommendationsWidget(ctx);
        expect(view.kind).toBe('empty');
      });
      // Must NOT loop loadCatalog on subsequent renders after failure
      expect(loadCatalog).toHaveBeenCalledTimes(1);

      // Explicit retry resets failure state and succeeds
      const catalog = {
        slots: {
          'light.morningLight': { label: 'Morning Light', freeActions: ['Get outdoor morning sunlight'] },
        },
      };
      loadCatalog.mockResolvedValueOnce(catalog);
      widget.refreshRecommendationsWhenCatalogReady();
      await vi.waitFor(() => expect(widget.getCachedRecommendationsCatalog()).toEqual(catalog));

      // deviceSessions counts as recent light session
      state.importedData.sunSessions = [];
      state.importedData.deviceSessions = [{ id: 'dev-1', startedAt: Date.now() - 1000, endedAt: Date.now() } as never];
      const candidates = widget.getGlobalRecommendationCandidates(ctx, catalog);
      expect(candidates.find(c => c.slotKey === 'light.morningLight')).toBeUndefined();

      // Without sun or device sessions, morning light candidate appears
      state.importedData.deviceSessions = [];
      const fallbackCandidates = widget.getGlobalRecommendationCandidates(ctx, catalog);
      expect(fallbackCandidates.find(c => c.slotKey === 'light.morningLight')).toBeDefined();
    } finally {
      configureRecommendationModuleBridge(prevBridge);
    }
  });

  it('does not enter an infinite loadCatalog retry loop when catalog fails while the Tips page is open', async () => {
    const loadCatalog = vi.fn().mockResolvedValue(null);
    const prevBridge = configureRecommendationModuleBridge({
      isProductRecsEnabled: () => true,
      loadCatalog,
    });
    try {
      state.currentView = 'recommendations';
      document.body.innerHTML = '<main id="main-content"><div id="recommendations-page"></div></main>';
      let showRecommendationsFn!: (preData?: unknown) => void;
      const widget = createDashboardRecommendationWidget({
        markerHasData: () => false,
        buildDashboardWidgetContext: (d: unknown) => ({ data: d, filteredData: d, trendAlerts: [], criticalFlags: [] }),
        showRecommendations: (data: unknown) => showRecommendationsFn(data),
      });
      const lens = createLensPageHandlers({
        setupDropZone: vi.fn(),
        buildDashboardWidgetContext: (d: unknown) => ({ data: d, filteredData: d, trendAlerts: [], criticalFlags: [] }),
        getDashboardWidgetPrefs: () => ({ hidden: [] }),
        getCachedRecommendationsCatalog: widget.getCachedRecommendationsCatalog,
        refreshRecommendationsWhenCatalogReady: widget.refreshRecommendationsWhenCatalogReady,
        getGlobalRecommendationCandidates: widget.getGlobalRecommendationCandidates,
        getLensContentGrid: () => ({ route: 'recommendations', orderKey: 'k', widgets: [] }),
        getLensWidgetChrome: () => ({}),
      });
      showRecommendationsFn = lens.showRecommendations;

      lens.showRecommendations(getActiveData());
      expect(document.getElementById('main-content')?.textContent).toContain('Loading tips');
      expect(loadCatalog).toHaveBeenCalledTimes(1);

      await new Promise(resolve => setTimeout(resolve, 25));
      // Must NOT re-invoke loadCatalog in a loop and must leave loading state
      expect(loadCatalog).toHaveBeenCalledTimes(1);
      expect(document.getElementById('main-content')?.textContent).not.toContain('Loading tips');
      expect(document.getElementById('main-content')?.textContent).toContain('Tips catalog is currently unavailable.');
    } finally {
      configureRecommendationModuleBridge(prevBridge);
    }
  });

  it('avoids unhandled rejections when dashboard-page-view catalog preload rejects', async () => {
    const prevBridge = configureRecommendationModuleBridge({
      loadCatalog: () => Promise.reject(new Error('offline catalog')),
    });
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      document.body.innerHTML = '<main id="main-content"></main>';
      const page = createDashboardPageView({
        setupDropZone: vi.fn(),
        markerHasData: () => false,
        buildDashboardWidgetContext: (d: unknown) => ({ data: d, filteredData: d }),
        getDashboardWidgetPrefs: () => ({ order: [], hidden: [] }),
        getVisibleDashboardWidgetViews: () => [],
        projectOnboardingBanner: () => null,
        projectAIConnectionReminder: () => null,
        projectDashboardControlButtons: () => ({ organizeLabel: 'Customize', showReset: false }),
        projectDashboardWidget: () => null,
        isDashboardOrganizeMode: () => false,
        loadFocusCard: vi.fn(),
        loadContextCardTips: vi.fn(),
        startEmptyTour: vi.fn(),
        startTour: vi.fn(),
      });
      page.showDashboard({ dates: ['2026-06-01'], dateLabels: ['Jun 2026'], categories: {} });
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
      configureRecommendationModuleBridge(prevBridge);
    }
  });

  it('returns empty immediately for zero genetics data, guards profile switches, and handles mid-load needsMtdna', async () => {
    const renderers = createDashboardWidgetRenderers({
      markerHasData: () => false,
      getMobileDashboardMarkers: () => [],
      getMobileDashboardInsights: () => [],
      getMobileWearableTiles: () => [],
      rerenderDashboardFromWidgetChange: vi.fn(),
    });

    // Zero genetics data & unloaded DNA module -> immediate empty without loading flash or module fetches
    state.importedData.genetics = null;
    expect(renderers.projectDashboardGenomeWidget()).toEqual({ kind: 'empty', contributionHref: null });
    expect(hoisted.loadDnaModule).not.toHaveBeenCalled();
    expect(hoisted.ensureSNPTable).not.toHaveBeenCalled();
    expect(hoisted.ensureHaplogroupTable).not.toHaveBeenCalled();

    // Mid-load needsMtdna + profile-switch DOM guard
    const snpLoad = deferred<Record<string, unknown>>();
    const evidenceLoad = deferred<Record<string, unknown>>();
    const mtdnaLoad = deferred<Record<string, unknown>>();
    hoisted.ensureSNPTable.mockReturnValue(snpLoad.promise);
    hoisted.loadDnaModule.mockReturnValue(evidenceLoad.promise);
    hoisted.ensureHaplogroupTable.mockReturnValue(mtdnaLoad.promise);

    document.body.innerHTML = '<section class="dashboard-widget" data-widget-id="genome"><div class="dashboard-widget-body">INITIAL</div></section>';
    state.importedData.genetics = { snps: { rs1: { genotype: 'AA', gene: 'MTHFR' } } } as never;
    expect(renderers.projectDashboardGenomeWidget()).toEqual({ kind: 'loading', count: '1', plural: '' });
    expect(hoisted.ensureSNPTable).toHaveBeenCalledTimes(1);
    expect(hoisted.ensureHaplogroupTable).not.toHaveBeenCalled();

    // mtDNA arrives while first load is still in flight
    state.importedData.genetics = { snps: { rs1: { genotype: 'AA', gene: 'MTHFR' } }, mtdna: { haplogroup: 'H' } } as never;
    renderers.projectDashboardGenomeWidget();

    // Switch profile before first load resolves -> DOM must not be overwritten for old profile
    state.currentProfile = 'switched-profile';
    snpLoad.resolve({});
    evidenceLoad.resolve({});
    await vi.waitFor(() => expect(hoisted.ensureHaplogroupTable).toHaveBeenCalledTimes(1));
    expect(document.querySelector('.dashboard-widget-body')?.innerHTML).toBe('INITIAL');

    mtdnaLoad.resolve({});
    await Promise.resolve();
    expect(document.querySelector('.dashboard-widget-body')?.innerHTML).toBe('INITIAL');
  });

  it('refreshes Profile B genome widget when switching from Profile A to Profile B while shared tables are loading', async () => {
    const renderers = createDashboardWidgetRenderers({
      markerHasData: () => false,
      getMobileDashboardMarkers: () => [],
      getMobileDashboardInsights: () => [],
      getMobileWearableTiles: () => [],
      rerenderDashboardFromWidgetChange: vi.fn(),
    });
    const snpLoad = deferred<Record<string, unknown>>();
    const evidenceLoad = deferred<Record<string, unknown>>();
    hoisted.ensureSNPTable.mockReturnValue(snpLoad.promise);
    hoisted.loadDnaModule.mockReturnValue(evidenceLoad.promise);

    document.body.innerHTML = '<section class="dashboard-widget" data-widget-id="genome"><div class="dashboard-widget-body">INITIAL</div></section>';

    // Profile A starts shared SNP + evidence load
    state.currentProfile = 'profile-a';
    state.importedData = createDefaultProfileData();
    state.importedData.genetics = { snps: { rs1: { genotype: 'AA', gene: 'MTHFR' } } } as never;
    expect(renderers.projectDashboardGenomeWidget()).toEqual({ kind: 'loading', count: '1', plural: '' });

    // Switch to Profile B which also needs the same shared SNP + evidence resources
    state.currentProfile = 'profile-b';
    state.importedData = createDefaultProfileData();
    state.importedData.genetics = { snps: { rs2: { genotype: 'GG', gene: 'VDR' } } } as never;
    expect(renderers.projectDashboardGenomeWidget()).toEqual({ kind: 'loading', count: '1', plural: '' });

    // Shared load resolves with tables populated
    hoisted.snpTableCache = { rs2: { gene: 'VDR', category: 'vitamins', variants: { GG: { impact: 'low', label: 'Normal' } } } };
    hoisted.dnaHelpers = {
      dnaStudyReferenceLabel: () => 'Study',
      mtdnaEvidenceIssueUrl: () => '',
      newSnpSuggestionIssueUrl: () => '',
      resolveSnpEvidenceProfile: () => ({ tier: 'low', label: 'Preliminary', summary: '', references: [] }),
      snpEvidenceIssueUrl: () => '',
      snpFindingPresentation: () => ({ shortLabel: 'Normal', tone: 'low' }),
      snpFindingRank: () => 3,
    };
    snpLoad.resolve({});
    evidenceLoad.resolve({});

    await vi.waitFor(() => {
      const html = document.querySelector('.dashboard-widget-body')?.innerHTML || '';
      expect(html).not.toBe('INITIAL');
      expect(html).toContain('VDR');
    });
  });
});

describe('P3: dragend cleanup and setOnboardingFocus ownership/rejection guard', () => {
  it('clears draggingWidgetId on document dragend so cancelled drags cannot reorder on a later drop', () => {
    const saveDashboardWidgetPrefs = vi.fn();
    const controls = createDashboardWidgetControls({
      state,
      getActiveData,
      getAvailableDashboardFixedWidgets: () => [],
      getAvailableDashboardFixedWidgetIds: () => ['focus', 'alerts'],
      getDashboardWidgetPrefs: () => ({ order: ['focus', 'alerts'], hidden: [] }),
      saveDashboardWidgetPrefs,
      resetDashboardWidgetPrefs: vi.fn(),
      dashboardMarkerWidgetId: () => '',
      dashboardMarkerIdFromWidgetId: () => '',
      isDashboardMarkerWidgetId: () => false,
      getDashboardMarkerById: () => null,
      markerHasData: () => false,
      getLatestValueIndex: () => -1,
      getEffectiveRangeForDate: () => ({ min: null, max: null }),
      canonicalMetric: () => null,
      getDashboardBiometricSelection: () => [],
      saveDashboardBiometricSelection: vi.fn(),
      getDashboardBiometricMetricOrder: () => [],
      getDashboardBiometricTile: () => null,
      rerenderDashboardFromWidgetChange: vi.fn(),
    });
    controls.toggleDashboardOrganizeMode(true);
    controls.startDashboardWidgetDrag({ preventDefault: vi.fn() }, 'focus', null);

    // Cancel drag via document dragend
    document.dispatchEvent(new Event('dragend', { bubbles: true }));

    // Subsequent drop with empty dataTransfer must NOT use stale draggingWidgetId
    controls.dropDashboardWidget({ preventDefault: vi.fn(), dataTransfer: { getData: () => '' } }, 'alerts');
    expect(saveDashboardWidgetPrefs).not.toHaveBeenCalled();
  });

  it('guards setOnboardingFocus("cards") on profile/data ownership and handles rejected openChatPanel', async () => {
    vi.useFakeTimers();
    const createNewThread = vi.fn();
    const renderChatMessages = vi.fn();
    const openPending = deferred<void>();
    const prevOnboarding = configureOnboardingViewRuntimeDeps({
      openChatPanel: () => openPending.promise,
      createNewThread,
    });
    const prevChat = configureChatRuntimeCallbacks({ renderChatMessages });
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);

    try {
      state.chatHistory = [{ role: 'user', content: 'hi' }];
      setOnboardingFocus('cards');

      // Switch profile before openChatPanel resolves
      state.currentProfile = 'different-profile';
      openPending.resolve();
      await vi.advanceTimersByTimeAsync(200);
      expect(createNewThread).not.toHaveBeenCalled();
      expect(renderChatMessages).not.toHaveBeenCalled();

      // Rejected openChatPanel causes no unhandled rejection
      configureOnboardingViewRuntimeDeps({
        openChatPanel: () => Promise.reject(new Error('chat module failed')),
        createNewThread,
      });
      setOnboardingFocus('cards');
      await vi.advanceTimersByTimeAsync(200);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
      configureOnboardingViewRuntimeDeps(prevOnboarding);
      configureChatRuntimeCallbacks(prevChat);
    }
  });
});
