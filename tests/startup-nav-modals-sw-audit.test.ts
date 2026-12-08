// @vitest-environment jsdom

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { executeClassicServiceWorker } from './helpers/classic-service-worker.js';
import { jsonResponse } from './helpers/http-responses.js';
import {
  closeModalOverlay,
  openModalOverlay,
  trapModalFocus,
  wireBackdropClose,
} from '../js/modal-lifecycle.js';
import { rememberModalTrigger, restoreModalTrigger } from '../js/modal-trigger-memory.js';
import {
  dismissAnalyticsConsentAndDisable,
  getRangePosition,
  hasCardContent,
  isAnalyticsEnabled,
  isDebugMode,
  isPIIReviewEnabled,
  linearRegression,
  loadScriptOnce,
  setAnalyticsEnabled,
  showNotification,
  showPromptDialog,
} from '../js/utils.js';
import { createNavigate, isKnownRoute } from '../js/views-router.js';
import { state } from '../js/state.js';
import { refreshThemeDependentsFromRuntime } from '../js/theme-runtime.js';

const realFetch = globalThis.fetch;
const realCaches = globalThis.caches;
const realImportScripts = (globalThis as { importScripts?: unknown }).importScripts;
const realSelf = globalThis.self;

afterEach(() => {
  if (realSelf === undefined) delete (globalThis as { self?: unknown }).self;
  else globalThis.self = realSelf;
  if (realImportScripts === undefined) delete (globalThis as { importScripts?: unknown }).importScripts;
  else (globalThis as { importScripts?: unknown }).importScripts = realImportScripts;
  if (realCaches === undefined) delete (globalThis as { caches?: unknown }).caches;
  else globalThis.caches = realCaches;
  (globalThis as unknown as { fetch: unknown }).fetch = realFetch;
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  document.body.style.overflow = '';
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.removeAttribute('data-sunset-mode');
  document.documentElement.removeAttribute('data-public-demo');
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// ─────────────────────────────────────────────────────────────────────────────
// 1. Service Worker & PWA Update Audit
// ─────────────────────────────────────────────────────────────────────────────
describe('service worker runtime & update audit', () => {
  function makeSWEnv(hostname = 'app.getbased.health', fetchImpl?: (req: string | Request) => Promise<Response>) {
    const listeners = new Map<string, (event: unknown) => void>();
    const matches = new Map<string, Response>();
    const cacheKey = (req: string | Request) => {
      if (typeof req === 'string') return req;
      const u = new URL(req.url);
      return `${u.pathname}${u.search}`;
    };
    const cache = {
      match: vi.fn(async (req: string | Request) => matches.get(cacheKey(req))),
      put: vi.fn(async (req: string | Request, res: Response) => { matches.set(cacheKey(req), res); }),
    };
    const caches = {
      open: vi.fn(async () => cache),
      keys: vi.fn(async () => ['labcharts-v9.9.9', 'labcharts-vold']),
      delete: vi.fn(async () => true),
    };
    const swSelf = {
      APP_VERSION: '9.9.9',
      location: { hostname, origin: `https://${hostname}` },
      skipWaiting: vi.fn(),
      clients: {
        claim: vi.fn(async () => {}),
        matchAll: vi.fn(async (): Promise<unknown[]> => []),
        get: vi.fn(async () => undefined),
      },
      addEventListener: vi.fn((type: string, fn: (event: unknown) => void) => { listeners.set(type, fn); }),
    };
    (globalThis as unknown as { self: unknown }).self = swSelf;
    (globalThis as { importScripts?: unknown }).importScripts = vi.fn(() => { swSelf.APP_VERSION = '9.9.9'; });
    (globalThis as unknown as { caches: unknown }).caches = caches;
    (globalThis as unknown as { fetch: unknown }).fetch = fetchImpl || vi.fn(async (req: string | Request) => {
      const href = typeof req === 'string' ? req : req.url;
      if (href === '/api/commit') return jsonResponse({ sha: 'abcdef123456' });
      return new Response(`net:${href}`, { status: 200 });
    });
    executeClassicServiceWorker(swSelf, () => { swSelf.APP_VERSION = '9.9.9'; });
    return { listeners, cache, caches, matches, swSelf };
  }

  function makeFetchEvent(url: string, init: RequestInit = {}) {
    const waited: Promise<unknown>[] = [];
    let responsePromise: Promise<Response> | null = null;
    return {
      request: new Request(url, init),
      waitUntil: (p: unknown) => { waited.push(Promise.resolve(p)); },
      respondWith: (p: Response | Promise<Response>) => { responsePromise = Promise.resolve(p); },
      response: () => responsePromise,
      done: () => Promise.all(waited),
    };
  }

  it('does not intercept or cache cross-origin or non-GET /version.js requests', async () => {
    const { listeners, cache } = makeSWEnv('preview.getbased.health');
    const crossOriginProbe = makeFetchEvent('https://evil.example/version.js?update-check=1');
    listeners.get('fetch')!(crossOriginProbe);
    expect(crossOriginProbe.response()).toBeNull();

    const crossOriginPreview = makeFetchEvent('https://evil.example/version.js');
    listeners.get('fetch')!(crossOriginPreview);
    expect(crossOriginPreview.response()).toBeNull();

    const postProbe = makeFetchEvent('https://preview.getbased.health/version.js?update-check=1', { method: 'POST' });
    listeners.get('fetch')!(postProbe);
    expect(postProbe.response()).toBeNull();

    expect(cache.put).not.toHaveBeenCalled();
  });

  it('refuses to cache cross-origin redirected or opaque responses', async () => {
    const crossOriginRedirect = new Response('poison', { status: 200 });
    Object.defineProperty(crossOriginRedirect, 'url', { value: 'https://attacker.example/evil.js' });
    const opaqueResponse = new Response('opaque-body', { status: 200 });
    Object.defineProperty(opaqueResponse, 'type', { value: 'opaque' });

    let call = 0;
    const { listeners, cache } = makeSWEnv('app.getbased.health', async () => (++call === 1 ? crossOriginRedirect : opaqueResponse));

    const first = makeFetchEvent('https://app.getbased.health/js/test-a.js');
    listeners.get('fetch')!(first);
    await first.response();
    await first.done();

    const second = makeFetchEvent('https://app.getbased.health/js/test-b.js');
    listeners.get('fetch')!(second);
    await second.response();
    await second.done();

    expect(cache.put).not.toHaveBeenCalled();
  });

  it('returns an explicit 503 Response instead of undefined when offline fallbacks miss cache', async () => {
    const offlineFetch = vi.fn(async () => { throw new Error('offline'); });
    const preview = makeSWEnv('preview.getbased.health', offlineFetch);

    const previewNav = makeFetchEvent('https://preview.getbased.health/deep');
    Object.defineProperty(previewNav.request, 'mode', { value: 'navigate' });
    preview.listeners.get('fetch')!(previewNav);
    const previewNavRes = await previewNav.response();
    expect(previewNavRes).toBeInstanceOf(Response);
    expect(previewNavRes!.status).toBe(503);
    expect(previewNavRes!.headers.get('cache-control')).toBe('no-store');

    const previewAsset = makeFetchEvent('https://preview.getbased.health/js/missing.js');
    preview.listeners.get('fetch')!(previewAsset);
    const previewAssetRes = await previewAsset.response();
    expect(previewAssetRes).toBeInstanceOf(Response);
    expect(previewAssetRes!.status).toBe(503);

    const prod = makeSWEnv('app.getbased.health', offlineFetch);
    const prodDeepNav = makeFetchEvent('https://app.getbased.health/unknown-route');
    Object.defineProperty(prodDeepNav.request, 'mode', { value: 'navigate' });
    prod.listeners.get('fetch')!(prodDeepNav);
    const prodDeepRes = await prodDeepNav.response();
    expect(prodDeepRes).toBeInstanceOf(Response);
    expect(prodDeepRes!.status).toBe(503);
  });

  it('tolerates invalid client URLs in requestClientBuild and throwing postMessage during cache cleanup', async () => {
    const { swSelf, listeners, caches } = makeSWEnv('app.getbased.health');
    const throwingClient = { id: 'dead-client', url: 'https://app.getbased.health/app', postMessage: vi.fn(() => { throw new Error('closed'); }) };
    const badUrlClient = { id: 'bad-url', url: '', postMessage: vi.fn() };
    swSelf.clients.matchAll = vi.fn(async () => [throwingClient]);
    swSelf.clients.get = vi.fn(async (id: string) => (id === 'bad-url' ? badUrlClient : undefined)) as unknown as typeof swSelf.clients.get;

    const api = Reflect.get(swSelf, 'GetBasedServiceWorkerRuntime') as {
      install(cfg: Record<string, unknown>): void;
    };
    api.install({
      scope: swSelf,
      appShell: ['/app'],
      buildId: 'a'.repeat(64),
      isProduction: true,
      resolveCacheName: async () => `labcharts-vbuild-${'a'.repeat(64)}`,
      shouldUseNetworkOnly: () => false,
    });
    caches.keys = vi.fn(async () => [`labcharts-vbuild-${'a'.repeat(64)}`, 'labcharts-vold']);

    const waited: Promise<unknown>[] = [];
    listeners.get('activate')!({ waitUntil: (p: unknown) => waited.push(Promise.resolve(p)) });
    await expect(Promise.all(waited)).resolves.toBeDefined();
    expect(throwingClient.postMessage).toHaveBeenCalledWith({ type: 'REQUEST_CLIENT_BUILD_ID' });

    // Stable CSS fetch with bad-url client must not throw unhandled rejection.
    const cssEvent = makeFetchEvent('https://app.getbased.health/styles.css');
    Object.assign(cssEvent, { clientId: 'bad-url' });
    listeners.get('fetch')!(cssEvent);
    const cssRes = await cssEvent.response();
    expect(cssRes).toBeInstanceOf(Response);
    expect(cssRes!.status).toBe(503);
  });

  it('recovers from future clock-skew timestamps in checkForAppVersionUpdate and treats IPv6 loopback as dev host', async () => {
    vi.resetModules();
    const swUpdate = await import('../js/service-worker-update.js');
    expect(swUpdate.isDevServiceWorkerHost('::1')).toBe(true);
    expect(swUpdate.isDevServiceWorkerHost('[::1]')).toBe(true);

    const futureTs = String(Date.now() + 365 * 24 * 60 * 60 * 1000);
    const store = new Map<string, string>([['labcharts-version-update-last-check', futureTs]]);
    const fetchImpl = vi.fn(async () => new Response("self.APP_VERSION = '2.0.0';"));
    const registration = { waiting: null, update: vi.fn(async () => {}) };
    const win = {
      APP_VERSION: '1.0.0',
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v); },
      },
    };
    const updated = await swUpdate.checkForAppVersionUpdate(registration, { controller: {} }, win, { fetchImpl });
    expect(updated).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(registration.update).toHaveBeenCalledTimes(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. Startup, OAuth Callbacks, Analytics & Public Demo Audit
// ─────────────────────────────────────────────────────────────────────────────
describe('startup, OAuth callbacks, analytics & public demo audit', () => {
  it('contains wearable OAuth errors without aborting startup or falling through to OpenRouter', async () => {
    vi.resetModules();
    const notifications: Array<[unknown, unknown]> = [];
    const openRouterExchange = vi.fn();

    vi.doMock('../js/wearables-connect-loader.js', () => ({
      loadWearablesConnectModule: vi.fn(async () => { throw new Error('chunk offline'); }),
    }));
    vi.doMock('../js/api.js', () => ({
      exchangeOpenRouterCode: openRouterExchange,
      saveOpenRouterKey: vi.fn(),
      setAIProvider: vi.fn(),
      fetchOpenRouterModels: vi.fn(),
      getOpenRouterBalance: vi.fn(),
      restoreOpenRouterOAuthPreviousProvider: vi.fn(),
      clearOpenRouterOAuthSession: vi.fn(),
      hasPendingOpenRouterOAuthSession: vi.fn(() => true),
      markOpenRouterOAuthSettingsLocal: vi.fn(),
    }));

    const oauth = await import('../js/startup-oauth-callbacks.js');

    const replaceState = vi.fn();
    const sessionData = new Map<string, string>([
      ['oura-oauth-pending', JSON.stringify({ state: 'wearable-state-123' })],
    ]);
    vi.stubGlobal('sessionStorage', {
      get length() { return sessionData.size; },
      key: (i: number) => [...sessionData.keys()][i] ?? null,
      getItem: (k: string) => sessionData.get(k) ?? null,
    });
    vi.stubGlobal('location', { pathname: '//evil.example/app', search: '?code=secret&state=wearable-state-123' });
    vi.stubGlobal('history', { replaceState });

    const prev = oauth.configureStartupOAuthCallbackDeps({
      showNotification: (msg: unknown, type: unknown) => notifications.push([msg, type]),
    });
    try {
      await expect(oauth.handleStartupOAuthCallbacks()).resolves.toBeUndefined();
      // Protocol-relative pathname is normalized to single leading slash.
      expect(replaceState).toHaveBeenCalledWith(null, '', '/evil.example/app');
      expect(openRouterExchange).not.toHaveBeenCalled();
      expect(notifications.some(([m, t]) => String(m).includes('Wearable connection failed') && t === 'error')).toBe(true);
    } finally {
      oauth.configureStartupOAuthCallbackDeps(prev);
      vi.doUnmock('../js/wearables-connect-loader.js');
      vi.doUnmock('../js/api.js');
    }
  });

  it('ignores non-object JSON in savedImported without corrupting state.importedData', async () => {
    vi.resetModules();
    vi.doMock('../js/profile-load-safety.js', () => ({
      readProfileForLoad: vi.fn(async () => 'null'),
    }));
    vi.doMock('../js/profile.js', () => ({
      saveProfiles: vi.fn(async () => {}),
      getActiveProfileId: vi.fn(() => 'default'),
      setActiveProfileId: vi.fn(),
      getProfileSex: vi.fn(() => null),
      getProfileDob: vi.fn(() => null),
      profileStorageKey: (id: string, key: string) => `labcharts-${id}-${key}`,
      migrateProfileData: vi.fn(),
      initProfilesCache: vi.fn(async () => {}),
    }));
    vi.doMock('../js/crypto.js', () => ({
      configureCryptoProfileDeps: vi.fn(),
      encryptedGetItem: vi.fn(async () => 'null'),
      encryptedSetItem: vi.fn(async () => {}),
    }));
    vi.doMock('../js/correlation-workspace-store.js', () => ({
      restoreCorrelationWorkspace: vi.fn(async () => {}),
    }));
    vi.doMock('../js/profile-data-writes.js', () => ({
      rememberProfileData: vi.fn(),
    }));

    const { state: modState } = await import('../js/state.js');
    const initialData = { entries: [] };
    (modState as { importedData: unknown }).importedData = initialData;
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('Blocked', 'SecurityError'); });

    const startupProfile = await import('../js/startup-profile.js');
    await expect(startupProfile.initializeProfileData()).resolves.toBeUndefined();
    expect(modState.importedData).toBe(initialData);
    expect(() => startupProfile.applyProfileDisplayState()).not.toThrow();

    vi.doUnmock('../js/profile-load-safety.js');
    vi.doUnmock('../js/profile.js');
    vi.doUnmock('../js/crypto.js');
    vi.doUnmock('../js/correlation-workspace-store.js');
    vi.doUnmock('../js/profile-data-writes.js');
  });

  it('preserves legacy labcharts-units when copying it to the default profile throws QuotaExceededError', async () => {
    vi.resetModules();
    vi.doMock('../js/profile-load-safety.js', () => ({
      readProfileForLoad: vi.fn(async () => null),
    }));
    vi.doMock('../js/profile.js', () => ({
      saveProfiles: vi.fn(async () => {}),
      getActiveProfileId: vi.fn(() => 'default'),
      setActiveProfileId: vi.fn(),
      getProfileSex: vi.fn(() => null),
      getProfileDob: vi.fn(() => null),
      profileStorageKey: (id: string, key: string) => `labcharts-${id}-${key}`,
      migrateProfileData: vi.fn(),
      initProfilesCache: vi.fn(async () => {}),
    }));
    vi.doMock('../js/crypto.js', () => ({
      configureCryptoProfileDeps: vi.fn(),
      encryptedGetItem: vi.fn(async () => null),
      encryptedSetItem: vi.fn(async () => {}),
    }));
    vi.doMock('../js/correlation-workspace-store.js', () => ({
      restoreCorrelationWorkspace: vi.fn(async () => {}),
    }));
    vi.doMock('../js/profile-data-writes.js', () => ({
      rememberProfileData: vi.fn(),
    }));

    localStorage.setItem('labcharts-units', 'US');
    const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });
    try {
      const startupProfile = await import('../js/startup-profile.js');
      await expect(startupProfile.initializeProfileData()).resolves.toBeUndefined();
      expect(localStorage.getItem('labcharts-units')).toBe('US');
    } finally {
      setSpy.mockRestore();
      vi.doUnmock('../js/profile-load-safety.js');
      vi.doUnmock('../js/profile.js');
      vi.doUnmock('../js/crypto.js');
      vi.doUnmock('../js/correlation-workspace-store.js');
      vi.doUnmock('../js/profile-data-writes.js');
    }
  });

  it('fails closed in analytics-bootstrap when localStorage throws SecurityError', () => {
    const src = fs.readFileSync(path.resolve('js/analytics-bootstrap.js'), 'utf8');
    const appended: unknown[] = [];
    const context = {
      document: {
        createElement: () => ({ dataset: {} }),
        head: { appendChild: (el: unknown) => appended.push(el) },
      },
      localStorage: {
        getItem: () => { throw new Error('SecurityError'); },
      },
      location: { hostname: 'app.getbased.health', protocol: 'https:' },
      navigator: { onLine: true },
      addEventListener: () => {},
    };
    expect(() => vm.runInNewContext(src, context)).not.toThrow();
    expect(appended).toEqual([]);
  });

  it('queues concurrent public demo profile switches (last-click-wins) and deduplicates listeners', async () => {
    vi.resetModules();
    let releaseSarah!: () => void;
    const sarahPending = new Promise<void>(resolve => { releaseSarah = resolve; });
    const switches: string[] = [];
    let activeId = 'demo-initial';
    const profiles = [
      { id: 'demo-female', sex: 'female', tags: ['demo'] },
      { id: 'demo-male', sex: 'male', tags: ['demo'] },
    ];
    vi.doMock('../js/public-demo-mode.js', () => ({ isPublicDemoMode: () => true }));
    vi.doMock('../js/profile.js', () => ({
      getActiveProfileId: () => activeId,
      getProfiles: () => profiles,
      switchProfile: vi.fn(async (id: string) => {
        switches.push(id);
        if (id === 'demo-female') await sarahPending;
        activeId = id;
      }),
    }));
    vi.doMock('../js/export-loader.js', () => ({ loadDemoData: vi.fn(async () => {}) }));

    const addListenerSpy = vi.spyOn(globalThis, 'addEventListener');
    const demo = await import('../js/public-demo-bootstrap.js');

    const p1 = demo.selectPublicDemoProfile('female');
    const p2 = demo.selectPublicDemoProfile('male');
    releaseSarah();
    await Promise.all([p1, p2]);
    expect(switches).toEqual(['demo-female', 'demo-male']);
    expect(activeId).toBe('demo-male');

    // A failing earlier switch must still process a queued newer selection.
    vi.resetModules();
    let rejectSarah!: (err: Error) => void;
    const sarahFailPending = new Promise<void>((_resolve, reject) => { rejectSarah = reject; });
    const switchesAfterError: string[] = [];
    let activeAfterError = 'demo-initial';
    vi.doMock('../js/public-demo-mode.js', () => ({ isPublicDemoMode: () => true }));
    vi.doMock('../js/profile.js', () => ({
      getActiveProfileId: () => activeAfterError,
      getProfiles: () => profiles,
      switchProfile: vi.fn(async (id: string) => {
        switchesAfterError.push(id);
        if (id === 'demo-female') await sarahFailPending;
        activeAfterError = id;
      }),
    }));
    vi.doMock('../js/export-loader.js', () => ({ loadDemoData: vi.fn(async () => {}) }));
    const demoRetry = await import('../js/public-demo-bootstrap.js');
    const q1 = demoRetry.selectPublicDemoProfile('female');
    const q2 = demoRetry.selectPublicDemoProfile('male');
    rejectSarah(new Error('transient load error'));
    await expect(Promise.all([q1, q2])).resolves.toBeDefined();
    expect(switchesAfterError).toEqual(['demo-female', 'demo-male']);
    expect(activeAfterError).toBe('demo-male');

    demo.mountPublicDemoBanner();
    document.getElementById('public-demo-banner')?.remove();
    demo.mountPublicDemoBanner();
    const profileSwitchedBindings = addListenerSpy.mock.calls.filter(([name]) => name === 'profile-switched');
    expect(profileSwitchedBindings).toHaveLength(1);

    vi.doUnmock('../js/public-demo-mode.js');
    vi.doUnmock('../js/profile.js');
    vi.doUnmock('../js/export-loader.js');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. Navigation, Router & App Event Listeners Audit
// ─────────────────────────────────────────────────────────────────────────────
describe('navigation, router & app event listeners audit', () => {
  it('rejects Object.prototype keys in isKnownRoute', () => {
    const data = { categories: { lipids: { label: 'Lipids' } } };
    expect(isKnownRoute('lipids', data)).toBe(true);
    expect(isKnownRoute('toString', data)).toBe(false);
    expect(isKnownRoute('valueOf', data)).toBe(false);
    expect(isKnownRoute('hasOwnProperty', data)).toBe(false);
    expect(isKnownRoute('constructor', data)).toBe(false);
  });

  it('tolerates malformed scrollAnchor selectors and cancels scroll-anchor RAF loop on cross-view navigation', () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', vi.fn((cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    }));
    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');

    document.body.innerHTML = '<div data-id="room-1">Room</div>';
    const room = document.querySelector('[data-id="room-1"]')!;
    room.getBoundingClientRect = () => ({ top: 120, bottom: 220, left: 0, right: 100, width: 100, height: 100, x: 0, y: 120, toJSON: () => ({}) });

    state.currentView = 'light';
    const nav = createNavigate({
      routeHandlers: {
        light: vi.fn(),
        dashboard: vi.fn(),
      },
    });

    // Malformed scrollAnchor must not throw.
    expect(() => nav('light', { scrollAnchor: '[invalid===selector' })).not.toThrow();

    // Valid same-view anchor starts RAF loop and attaches wheel/touchstart/keydown listeners.
    nav('light', { scrollAnchor: '[data-id="room-1"]' });
    expect(rafCallbacks.length).toBe(1);
    const addedCount = addSpy.mock.calls.filter(([t]) => t === 'wheel' || t === 'touchstart' || t === 'keydown').length;
    expect(addedCount).toBe(3);

    // Cross-view navigation must invalidate the active anchor token so the RAF loop cleans up immediately.
    nav('dashboard');
    rafCallbacks[0]!(16);
    const removedCount = removeSpy.mock.calls.filter(([t]) => t === 'wheel' || t === 'touchstart' || t === 'keydown').length;
    expect(removedCount).toBe(3);
    expect(rafCallbacks.length).toBe(1);
  });

  it('prevents a stale earlier async route load from overwriting a newer same-route navigation even without productionDashboard', async () => {
    vi.resetModules();
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    let loadCount = 0;
    const rendered: unknown[] = [];

    vi.doMock('../js/health-data-loader.js', async () => {
      const actual = await vi.importActual<typeof import('../js/health-data-loader.js')>('../js/health-data-loader.js');
      return {
        ...actual,
        isInsightHealthDataReady: () => false,
        loadInsightHealthDataModules: vi.fn(() => {
          loadCount += 1;
          return loadCount === 1
            ? new Promise<void>(resolve => { releaseFirst = resolve; })
            : new Promise<void>(resolve => { releaseSecond = resolve; });
        }),
      };
    });

    const navViews = await import('../js/navigation-views.js');
    navViews.retireProductionDashboard();
    navViews.viewsComposition.lensPageHandlers = {
      showInsightLens: (payload: unknown) => { rendered.push(payload); },
    } as unknown as typeof navViews.viewsComposition.lensPageHandlers;

    document.body.innerHTML = '<main id="main-content"></main>';
    const firstNav = navViews.navigate('insight', { tag: 'stale-first' }) as Promise<unknown>;
    const secondNav = navViews.navigate('insight', { tag: 'fresh-second' }) as Promise<unknown>;

    // Second navigation finishes first, then the slower first navigation resolves later.
    releaseSecond();
    await expect(secondNav).resolves.toBe(true);
    releaseFirst();
    await expect(firstNav).resolves.toBe(false);
    expect(rendered).toEqual([{ tag: 'fresh-second' }]);

    vi.doUnmock('../js/health-data-loader.js');
  });

  it('blocks global c and / shortcuts while a modal overlay is open and keeps Tab trapped on empty modals', async () => {
    vi.resetModules();
    const toggleChatPanel = vi.fn();
    const closeModal = vi.fn();

    const appEvents = await import('../js/app-event-listeners.js');
    appEvents.configureAppEventListeners({ toggleChatPanel, closeModal });
    appEvents.installGlobalEventListeners();

    const search = document.createElement('input');
    search.id = 'sidebar-search';
    document.body.appendChild(search);

    const overlay = document.createElement('div');
    overlay.id = 'modal-overlay';
    overlay.className = 'modal-overlay show';
    overlay.innerHTML = '<div class="modal" role="dialog"><p>Loading…</p></div>';
    document.body.appendChild(overlay);

    // Global shortcuts must not leak out while modal is open.
    const cEvent = new KeyboardEvent('keydown', { key: 'c', bubbles: true, cancelable: true });
    document.dispatchEvent(cEvent);
    expect(toggleChatPanel).not.toHaveBeenCalled();

    const slashEvent = new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true });
    document.dispatchEvent(slashEvent);
    expect(document.activeElement).not.toBe(search);

    // Tab on a modal with 0 focusables must be prevented so focus cannot escape behind the modal.
    const tabEvent = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    document.dispatchEvent(tabEvent);
    expect(tabEvent.defaultPrevented).toBe(true);

    // Non-Element targets on wheel/mousedown must not throw.
    const textNode = document.createTextNode('hello');
    overlay.appendChild(textNode);
    expect(() => textNode.dispatchEvent(new WheelEvent('wheel', { deltaY: 10, bubbles: true }))).not.toThrow();
    expect(() => textNode.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))).not.toThrow();

    overlay.remove();

    // handleRoleButtonKeydown must not double-click role="button" controls already handled or wired via data-category-page-action.
    const roleBtn = document.createElement('span');
    roleBtn.setAttribute('role', 'button');
    roleBtn.tabIndex = 0;
    roleBtn.dataset.categoryPageAction = 'rename-category';
    const clicks = vi.fn();
    roleBtn.addEventListener('click', clicks);
    document.body.appendChild(roleBtn);
    roleBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(clicks).not.toHaveBeenCalled();

    const customRoleBtn = document.createElement('span');
    customRoleBtn.setAttribute('role', 'button');
    customRoleBtn.tabIndex = 0;
    const customClicks = vi.fn();
    customRoleBtn.addEventListener('click', customClicks);
    customRoleBtn.addEventListener('keydown', ev => { ev.preventDefault(); });
    document.body.appendChild(customRoleBtn);
    customRoleBtn.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    expect(customClicks).not.toHaveBeenCalled();
    roleBtn.remove();
    customRoleBtn.remove();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. Modals, Focus Traps, Prompt Dialog & Core Utils Audit
// ─────────────────────────────────────────────────────────────────────────────
describe('modals, focus traps, prompt dialog & core utils audit', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    document.body.style.overflow = '';
  });

  it('serializes overlapping showPromptDialog calls, settles on external removal, respects Cancel Enter & backdrop drag, and isolates Escape', async () => {
    vi.resetModules();
    const closeParentModal = vi.fn();
    const appEvents = await import('../js/app-event-listeners.js');
    appEvents.configureAppEventListeners({ closeModal: closeParentModal });
    appEvents.installGlobalEventListeners();

    // Parent modal open underneath prompt dialog.
    const parent = document.createElement('div');
    parent.id = 'modal-overlay';
    parent.className = 'modal-overlay show';
    parent.innerHTML = '<div class="modal" role="dialog"></div>';
    document.body.appendChild(parent);

    // Fire two overlapping prompts.
    const first = showPromptDialog('First prompt', { defaultValue: 'one' });
    const second = showPromptDialog('Second prompt', { defaultValue: 'two' });

    const overlay = document.getElementById('prompt-dialog-overlay')!;
    expect(overlay).not.toBeNull();
    // Stacked after parent modal.
    expect(document.body.lastElementChild).toBe(overlay);

    // Dragging from inside .confirm-dialog out onto backdrop must NOT close prompt.
    overlay.querySelector('.confirm-dialog')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    overlay.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(overlay.classList.contains('show')).toBe(true);

    // Pressing Enter while focused on Cancel must cancel (return null), not submit OK.
    const cancelBtn = overlay.querySelector<HTMLButtonElement>('#prompt-cancel')!;
    cancelBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await expect(first).resolves.toBeNull();

    // Second prompt now opens automatically from the queue.
    const input2 = overlay.querySelector<HTMLInputElement>('#prompt-dialog-input')!;
    expect(input2.value).toBe('two');

    // Escape closes ONLY the prompt, NOT the parent modal behind it.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await expect(second).resolves.toBeNull();
    expect(closeParentModal).not.toHaveBeenCalled();

    // External DOM removal must settle the prompt promise instead of hanging forever.
    const third = showPromptDialog('Third prompt', { defaultValue: 'three' });
    document.getElementById('prompt-dialog-overlay')!.remove();
    await expect(third).resolves.toBeNull();

    parent.remove();
  });

  it('prevents trapModalFocus delayed autofocus from stealing focus from a foreground child modal and prunes scroll locks on external removal', async () => {
    vi.useFakeTimers();
    const launcher = document.createElement('button');
    launcher.id = 'launcher';
    document.body.appendChild(launcher);
    launcher.focus();

    const parent = document.createElement('div');
    parent.className = 'modal-overlay show';
    parent.innerHTML = '<div role="dialog"><button id="parent-btn">Parent</button></div>';
    document.body.appendChild(parent);
    const releaseTrap = trapModalFocus(parent, { autoFocus: true });

    // Foreground child confirmation opens within the 30ms window and focuses its cancel button.
    const child = document.createElement('div');
    child.className = 'confirm-overlay';
    child.innerHTML = '<div role="dialog"><button id="child-btn">Child</button></div>';
    document.body.appendChild(child);
    openModalOverlay(child, { initialFocus: '#child-btn', focusDelay: 0 });
    vi.advanceTimersByTime(0);
    expect(document.activeElement).toBe(document.getElementById('child-btn'));

    // When parent's 30ms timer fires, focus MUST remain on child-btn!
    vi.advanceTimersByTime(30);
    expect(document.activeElement).toBe(document.getElementById('child-btn'));

    closeModalOverlay(child);
    child.remove();
    releaseTrap(false);
    parent.remove();

    // External DOM removal of an openModalOverlay scroll-locked node restores body overflow.
    document.body.style.overflow = 'auto';
    const scrollOverlay = document.createElement('div');
    scrollOverlay.className = 'modal-overlay';
    document.body.appendChild(scrollOverlay);
    openModalOverlay(scrollOverlay, { scrollLock: true, autoFocus: false });
    expect(document.body.style.overflow).toBe('hidden');
    scrollOverlay.remove();
    await Promise.resolve();
    expect(document.body.style.overflow).toBe('auto');

    // Empty trapped modal prevents Tab escape.
    const emptyOverlay = document.createElement('div');
    emptyOverlay.className = 'modal-overlay show';
    emptyOverlay.innerHTML = '<div role="dialog"><p>No controls</p></div>';
    document.body.appendChild(emptyOverlay);
    const releaseEmpty = trapModalFocus(emptyOverlay, { autoFocus: false });
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    document.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(true);
    releaseEmpty(false);
    emptyOverlay.remove();

    // wireBackdropClose safely ignores non-Element mousedown targets.
    const backdropOverlay = document.createElement('div');
    const txt = document.createTextNode('raw');
    backdropOverlay.appendChild(txt);
    wireBackdropClose(backdropOverlay, vi.fn());
    expect(() => txt.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))).not.toThrow();

    // rememberModalTrigger ignores document.documentElement.
    rememberModalTrigger(document.documentElement);
    expect(() => restoreModalTrigger()).not.toThrow();
  });

  it('guards NaN/Infinity in numeric utils, prototype keys/duration in showNotification, cyclic objects, blocked storage, and failed loadScriptOnce retries', async () => {
    // getRangePosition
    expect(getRangePosition(Number.NaN, 10, 20)).toBeNull();
    expect(getRangePosition(Number.POSITIVE_INFINITY, 10, 20)).toBeNull();
    expect(getRangePosition(15, Number.NaN, 20)).toBe(50);
    expect(getRangePosition(15, 10, Number.POSITIVE_INFINITY)).toBe(50);

    // linearRegression guards non-finite inputs
    expect(linearRegression([1, Number.NaN, 3])).toEqual({ slope: 0, intercept: 0, r2: 0 });

    // hasCardContent survives circular references
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(hasCardContent(cyclic)).toBe(false);
    cyclic.note = 'real value';
    expect(hasCardContent(cyclic)).toBe(true);

    // showNotification guards prototype icon lookup & invalid duration
    vi.useFakeTimers();
    const container = document.createElement('div');
    container.id = 'notification-container';
    document.body.appendChild(container);
    showNotification('hello', 'toString', -50);
    const toast = container.querySelector('.notification-toast')!;
    expect(toast.querySelector('span')!.textContent).toBe('\u2139');
    expect(toast.className).toBe('notification-toast toString');
    // Still present after 50ms because invalid negative duration fell back to 3000ms.
    vi.advanceTimersByTime(100);
    expect(container.contains(toast)).toBe(true);
    vi.advanceTimersByTime(3300);
    expect(container.contains(toast)).toBe(false);
    vi.useRealTimers();

    // loadScriptOnce removes failed element so retry attaches a fresh <script> and resolves
    const p1 = loadScriptOnce('/vendor/test-retry.js');
    const firstScript = document.head.querySelector('script[src="/vendor/test-retry.js"]') as HTMLScriptElement;
    expect(firstScript).not.toBeNull();
    firstScript.onerror!(new Event('error'));
    await expect(p1).rejects.toThrow('Failed to load /vendor/test-retry.js');
    expect(firstScript.isConnected).toBe(false);

    const p2 = loadScriptOnce('/vendor/test-retry.js');
    const secondScript = document.head.querySelector('script[src="/vendor/test-retry.js"]') as HTMLScriptElement;
    expect(secondScript).not.toBeNull();
    expect(secondScript).not.toBe(firstScript);
    secondScript.onload!(new Event('load'));
    await expect(p2).resolves.toBe(secondScript);

    // Storage read helpers survive blocked localStorage
    const getSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('Blocked', 'SecurityError'); });
    expect(isDebugMode()).toBe(false);
    expect(isPIIReviewEnabled()).toBe(true);
    expect(isAnalyticsEnabled()).toBe(false);
    getSpy.mockRestore();

    // Analytics opt-out writes survive QuotaExceededError, disable for the session, remove the banner, and warn the user
    const banner = document.createElement('div');
    banner.id = 'analytics-consent-banner';
    document.body.appendChild(banner);
    document.body.classList.add('analytics-consent-visible');
    const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });
    try {
      expect(() => dismissAnalyticsConsentAndDisable()).not.toThrow();
      expect(document.getElementById('analytics-consent-banner')).toBeNull();
      expect(document.body.classList.contains('analytics-consent-visible')).toBe(false);
      expect(isAnalyticsEnabled()).toBe(false);
      expect(container.querySelector('.notification-toast.error')?.textContent).toContain('Could not save analytics opt-out');
    } finally {
      setSpy.mockRestore();
      setAnalyticsEnabled(true);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. Theme Bootstraps & Runtime Audit
// ─────────────────────────────────────────────────────────────────────────────
describe('theme bootstraps & runtime audit', () => {
  it('ignores invalid themes, falls back to document.head, avoids stale error clobbering, and resets theme-color on error', () => {
    const src = fs.readFileSync(path.resolve('js/extra-theme-bootstrap.js'), 'utf8');

    // Invalid theme name does not inject stylesheet.
    document.documentElement.dataset.theme = 'invalid-theme';
    vm.runInThisContext(src);
    expect(document.querySelector('link[data-extra-themes-stylesheet]')).toBeNull();

    // Valid extra theme without anchor falls back to document.head.
    const meta = document.createElement('meta');
    meta.name = 'theme-color';
    meta.content = '#0b0d0b';
    document.head.appendChild(meta);
    document.documentElement.dataset.theme = 'cyberterm';
    vm.runInThisContext(src);
    const link1 = document.querySelector('link[data-extra-themes-stylesheet]') as HTMLLinkElement;
    expect(link1).not.toBeNull();
    expect(link1.parentNode).toBe(document.head);

    // If user already switched themes before link1 fails, stale error must NOT clobber the new theme.
    document.documentElement.dataset.theme = 'light';
    link1.dispatchEvent(new Event('error'));
    expect(link1.isConnected).toBe(false);
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(meta.content).toBe('#0b0d0b');

    // If theme is still selected when error fires, reset theme, colorScheme, and meta theme-color.
    document.documentElement.dataset.theme = 'cyberterm';
    vm.runInThisContext(src);
    const link2 = document.querySelector('link[data-extra-themes-stylesheet]') as HTMLLinkElement;
    link2.dispatchEvent(new Event('error'));
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(meta.content).toBe('#0a0a12');
  });

  it('safely ignores non-function chart/wearable theme refresh globals', () => {
    const win = window as unknown as Record<string, unknown>;
    const prevSchedule = win.scheduleChartThemeRefresh;
    const prevRefresh = win.refreshChartThemeColors;
    const prevWearables = win.refreshSettingsWearables;
    win.scheduleChartThemeRefresh = 'not-a-fn';
    win.refreshChartThemeColors = 42;
    win.refreshSettingsWearables = {};
    try {
      expect(() => refreshThemeDependentsFromRuntime({ settingsModalOpen: true })).not.toThrow();
    } finally {
      win.scheduleChartThemeRefresh = prevSchedule;
      win.refreshChartThemeColors = prevRefresh;
      win.refreshSettingsWearables = prevWearables;
    }
  });
});
