// light-sun-loader.js — lazy initialization for Light & Sun analysis hooks

import { state } from './state.js';
import { configureLightSunAnalysisRuntime } from './light-sun-analysis-runtime.js';

const LIGHT_SUN_STYLESHEET_URLS = [
  '../css/light-sun.css',
  '../css/light-channels.css',
  '../css/light-devices.css',
  '../css/light-conditions-now.css',
  '../css/light-setup.css',
  '../css/light-tools.css',
  '../css/light-env.css',
].map(path => new URL(path, import.meta.url).href);

type LightSunModules = typeof import('./app-light-sun-modules.js');
type RawConditionsRenderer = (options?: unknown) => ReturnType<LightSunModules['renderLightConditionsWidgetBody']>;
type RawLiveSessionRenderer = (options?: unknown) => ReturnType<LightSunModules['renderLightLiveSession']>;
let _lightSunModulesLoad: Promise<LightSunModules> | null = null;
let _lightSunModules: LightSunModules | null = null;
let _lightSunStylesheetsLoad: Promise<HTMLLinkElement[]> | null = null;
let _lightSunUILoad: Promise<LightSunModules> | null = null;
let _lightSunModulesLoaded = false;
let _lightSunUILoaded = false;
let _lightSunStylesheetRetryAttempt = 0;
const _lightEnvironmentLoaderDeps: Record<string, unknown> = {};
const _lightSunShellLoaderDeps: Record<string, unknown> = {};

configureLightSunAnalysisRuntime({
  analyzeSunSession(session) {
    void loadLightSunModules()
      .then(() => import('./sun-ai-analysis.js'))
      .then(module => module.maybeAnalyzeSessionAfterFinish(session))
      .catch(() => {});
  },
  analyzeDeviceSession(session) {
    void loadLightSunModules()
      .then(() => import('./light-device-ai-analysis.js'))
      .then(module => module.maybeAnalyzeDeviceSessionAfterFinish(session))
      .catch(() => {});
  },
});

function applyLightEnvironmentLoaderDeps(module: LightSunModules) {
  if (
    Object.keys(_lightEnvironmentLoaderDeps).length > 0
    && typeof module.configureLightEnv === 'function'
  ) {
    module.configureLightEnv(_lightEnvironmentLoaderDeps);
  }
  return module;
}

export function configureLightEnvironmentLoaderDeps(deps: unknown = {}) {
  for (const [key, value] of Object.entries(deps || {})) {
    if (typeof value === 'function') _lightEnvironmentLoaderDeps[key] = value;
  }
  if (_lightSunModulesLoad) {
    void _lightSunModulesLoad.then(applyLightEnvironmentLoaderDeps).catch(() => {});
  }
}

function applyLightSunShellLoaderDeps(module: LightSunModules) {
  if (
    Object.keys(_lightSunShellLoaderDeps).length > 0
    && typeof module.configureLightSunShell === 'function'
  ) {
    module.configureLightSunShell(_lightSunShellLoaderDeps);
  }
  return module;
}

export function configureLightSunShellLoaderDeps(deps: unknown = {}) {
  for (const [key, value] of Object.entries(deps || {})) {
    if (typeof value === 'function') _lightSunShellLoaderDeps[key] = value;
  }
  if (_lightSunModulesLoad) {
    void _lightSunModulesLoad.then(applyLightSunShellLoaderDeps).catch(() => {});
  }
}

export function isLightSunModulesLoaded() {
  return _lightSunModulesLoaded;
}

export function isLightSunUILoaded() {
  return _lightSunUILoaded;
}

export function getLoadedLightSunModule() {
  return _lightSunModules;
}

/** Typed first-party ports; exported HTML renderers below remain legacy injection APIs. */
export function getLoadedLightTodayHeroView() {
  return _lightSunModules?.getLightTodayHeroView?.() || null;
}
export function getLoadedLightConditionsWidgetView(options?:import('./light-conditions-now.js').ConditionsNowOptions) {
  return _lightSunModules?.getLightConditionsWidgetView?.(options) || null;
}
export function getLoadedDashboardLightChannelsWidgetView(totalSessions:number) {
  return _lightSunModules?.getDashboardLightChannelsWidgetView?.(totalSessions) || null;
}
export function getLoadedLightSessionLogActionsView() {
  return _lightSunModules?.getLightSessionLogActionsView?.() || null;
}
export function getLoadedLightLiveSessionView(options?:{includeEmptyState?:unknown}) {
  return _lightSunModules?.getLightLiveSessionView?.(options) || null;
}

export function renderLoadedLightTodayHero() {
  return _lightSunModules?.renderLightTodayHero?.() || '';
}

export function renderLoadedLightConditionsWidgetBody(options?: unknown) {
  return (_lightSunModules?.renderLightConditionsWidgetBody as RawConditionsRenderer | undefined)?.(options) || '';
}

export function renderLoadedDashboardLightChannelsWidget(totalSessions: number) {
  return _lightSunModules?.renderDashboardLightChannelsWidget?.(totalSessions) || '';
}

export function renderLoadedDashboardLightChannelPills() {
  return _lightSunModules?.renderDashboardLightChannelPills?.() || '';
}

export function renderLoadedLightSessionLogActions() {
  return _lightSunModules?.renderLightSessionLogActions?.() || '';
}

export function renderLoadedLightLiveSession(options?: unknown) {
  return (_lightSunModules?.renderLightLiveSession as RawLiveSessionRenderer | undefined)?.(options) || '';
}

export function ensureLoadedActiveDeviceTicker() {
  if (_lightSunModules) return _lightSunModules.ensureActiveDeviceTicker?.();
  const hasActiveDeviceSession = state.importedData?.deviceSessions
    ?.some(session => session && !session.endedAt);
  if (!hasActiveDeviceSession) return undefined;
  return loadLightSunModules().then(module => module.ensureActiveDeviceTicker?.());
}

export function resumeLoadedActiveSunTickerIfNeeded() {
  if (_lightSunModules) return _lightSunModules.resumeActiveTickerIfNeeded?.();
  const hasActiveSunSession = state.importedData?.sunSessions
    ?.some(session => session && !session.endedAt);
  if (!hasActiveSunSession) return undefined;
  return loadLightSunModules().then(module => module.resumeActiveTickerIfNeeded?.());
}

export function getLoadedRollingChannelTotals(days?: unknown) {
  return _lightSunModules?.rollingChannelTotals?.(days) || null;
}

export function hasPersistedLightSunState() {
  const data = state.importedData;
  if (!data) return false;
  if (data.sunSessions?.length || data.deviceSessions?.length || data.lightDevices?.length || data.lightMeasurements?.length) return true;
  if (data.sunDefaults && Object.keys(data.sunDefaults).length > 0) return true;
  if (data.lightCircadian && Object.keys(data.lightCircadian).length > 0) return true;
  const environment = data.lightEnvironment;
  return Boolean(environment?.rooms?.length || environment?.screens?.length);
}

export function loadLightSunModulesForPersistedState() {
  return hasPersistedLightSunState()
    ? loadLightSunModules()
    : Promise.resolve(null);
}

export function loadLightSunModules(): Promise<LightSunModules> {
  if (!_lightSunModulesLoad) {
    _lightSunModulesLoad = import('./app-light-sun-modules.js')
      .then(module => {
        applyLightSunShellLoaderDeps(module);
        applyLightEnvironmentLoaderDeps(module);
        _lightSunModules = module;
        _lightSunModulesLoaded = true;
        return module;
      })
      .catch(err => {
        _lightSunModulesLoad = null;
        _lightSunModules = null;
        _lightSunModulesLoaded = false;
        throw err;
      });
  }
  return _lightSunModulesLoad;
}

function lightSunStylesheetUrl(stylesheetUrl: string) {
  if (_lightSunStylesheetRetryAttempt <= 0) return stylesheetUrl;
  const retryUrl = new URL(stylesheetUrl);
  retryUrl.searchParams.set('lazy-retry', String(_lightSunStylesheetRetryAttempt));
  return retryUrl.href;
}

function loadLightSunStylesheets(): Promise<HTMLLinkElement[]> {
  if (!_lightSunStylesheetsLoad) {
    if (typeof document === 'undefined') {
      return Promise.reject(new Error('Light & Sun stylesheets require a document'));
    }
    const anchor = document.querySelector('[data-light-sun-stylesheet-anchor]');
    const parent = anchor?.parentNode || document.head;
    const links = LIGHT_SUN_STYLESHEET_URLS.map((stylesheetUrl, index) => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = lightSunStylesheetUrl(stylesheetUrl);
      link.dataset.lightSunStylesheet = String(index);
      return link;
    });
    const loads = links.map(link => new Promise<HTMLLinkElement>((resolve, reject) => {
      link.addEventListener('load', () => resolve(link), { once: true });
      link.addEventListener('error', () => {
        reject(new Error(`Light & Sun stylesheet could not be loaded: ${link.href}`));
      }, { once: true });
      parent.insertBefore(link, anchor || null);
    }));
    _lightSunStylesheetsLoad = Promise.all(loads)
      .catch(err => {
        links.forEach(link => link.remove());
        _lightSunStylesheetsLoad = null;
        _lightSunStylesheetRetryAttempt += 1;
        throw err;
      });
  }
  return _lightSunStylesheetsLoad;
}

export function loadLightSunUI(): Promise<LightSunModules> {
  if (!_lightSunUILoad) {
    _lightSunUILoad = Promise.all([
      loadLightSunModules(),
      loadLightSunStylesheets(),
    ])
      .then(([module]) => {
        _lightSunUILoaded = true;
        return module;
      })
      .catch(err => {
        _lightSunUILoad = null;
        _lightSunUILoaded = false;
        throw err;
      });
  }
  return _lightSunUILoad;
}
