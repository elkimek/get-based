import { createRetryingStylesheetLoader, findStylesheet } from './retrying-module-loader.js';
import { getTimeFormat } from './display-preferences.js';
export { getTimeFormat, setTimeFormat } from './display-preferences.js';
// Theme management, chart colors, and time format.

import { showNotification } from './utils.js';
import { dispatchRuntimeCustomEvent } from './utils-runtime.js';
import type { ThemeRuntimeDependents, ThemeRefreshOptions } from './theme-runtime.js';

interface AccentPalette { color: string; light: string; onAccent?: string; fill: string; gradient: string; }
type AccentId = 'blue' | 'green' | 'amber' | 'rose' | 'cyan';
type AccentChoice = { id: ''; label: string } | (AccentPalette & { id: AccentId; label: string });
interface ThemeRuntimeHooks {
  dispatchThemeChange(detail: Record<string, unknown>): void;
  refreshThemeDependentsFromRuntime(options?: ThemeRefreshOptions): void;
}

const VALID_THEMES = ['dark', 'light', 'cyberterm', 'glass', 'synth-sunrise', 'neuromancer'];
const EXTRA_THEMES = new Set(['cyberterm', 'glass', 'synth-sunrise', 'neuromancer']);
const EXTRA_THEMES_STYLESHEET_URL = new URL('../themes-extra.css', import.meta.url).href;
const CRT_EFFECT_THEMES = new Set(['cyberterm', 'synth-sunrise', 'neuromancer']);
const SUNSET_MODE_KEY = 'labcharts-sunset-mode';
const CRT_EFFECTS_KEY = 'labcharts-crt-effects';
const SUNSET_THEME_COLOR = '#120504';
const THEME_BAR_COLORS: Record<string, string> & { dark: string } = {
  dark: '#0a0a12',
  light: '#ffffff',
  cyberterm: '#0b0d0b',
  glass: '#0a0817',
  'synth-sunrise': '#0d0524',
  neuromancer: '#050608',
};
const ACCENT_STORAGE_KEY = 'labcharts-accent-override';
const THEME_DEFAULT_ACCENTS: Record<string, AccentPalette> & { dark: AccentPalette } = {
  dark: { color: '#4f8cff', light: '#6ba0ff', onAccent: '#030712', fill: 'rgba(79, 140, 255, 0.10)', gradient: 'linear-gradient(135deg, #4f8cff 0%, #6366f1 100%)' },
  light: { color: '#2563eb', light: '#1d4ed8', onAccent: '#ffffff', fill: 'rgba(37, 99, 235, 0.10)', gradient: 'linear-gradient(135deg, #2563eb 0%, #4f46e5 100%)' },
  cyberterm: { color: '#4ade80', light: '#6df09a', onAccent: '#0b0d0b', fill: 'rgba(74,222,128,0.10)', gradient: 'linear-gradient(135deg, #4ade80 0%, #4ade80 100%)' },
  glass: { color: '#c986ff', light: '#e0a5ff', onAccent: '#1a0a2c', fill: 'rgba(201,134,255,0.10)', gradient: 'linear-gradient(135deg, #c986ff 0%, #6ec4ff 100%)' },
  'synth-sunrise': { color: '#ff2bd6', light: '#ff6ce0', onAccent: '#0d0524', fill: 'rgba(255,43,214,0.10)', gradient: 'linear-gradient(135deg, #ff7a18 0%, #ff2bd6 50%, #7c3aed 100%)' },
  neuromancer: { color: '#00e5ff', light: '#5cf2ff', onAccent: '#050608', fill: 'rgba(0,229,255,0.10)', gradient: 'linear-gradient(135deg, #00e5ff 0%, #ff2bd6 100%)' },
};
const LIGHT_TWEAK_ACCENTS: Record<AccentId, AccentPalette> = {
  blue: { color: '#2563eb', light: '#1d4ed8', onAccent: '#ffffff', fill: 'rgba(37, 99, 235, 0.10)', gradient: 'linear-gradient(135deg, #2563eb 0%, #4f46e5 100%)' },
  green: { color: '#047857', light: '#065f46', onAccent: '#ffffff', fill: 'rgba(4, 120, 87, 0.10)', gradient: 'linear-gradient(135deg, #047857 0%, #0f766e 100%)' },
  amber: { color: '#b45309', light: '#92400e', onAccent: '#ffffff', fill: 'rgba(180, 83, 9, 0.10)', gradient: 'linear-gradient(135deg, #b45309 0%, #c2410c 100%)' },
  rose: { color: '#be123c', light: '#9f1239', onAccent: '#ffffff', fill: 'rgba(190, 18, 60, 0.10)', gradient: 'linear-gradient(135deg, #be123c 0%, #a21caf 100%)' },
  cyan: { color: '#0e7490', light: '#155e75', onAccent: '#ffffff', fill: 'rgba(14, 116, 144, 0.10)', gradient: 'linear-gradient(135deg, #0e7490 0%, #1d4ed8 100%)' },
};
const extraThemesStylesheetPromiseCache = createRetryingStylesheetLoader({
  existing: existingExtraThemesStylesheet,
  createLink: (_retry, existing) => {
    const link = existing || document.createElement('link');
    link.rel = 'stylesheet';
    link.href = extraThemesStylesheetUrl();
    link.dataset.extraThemesStylesheet = '';
    return link;
  },
  insertLink: link => {
    if (!link.isConnected) {
      const anchor = document.querySelector('[data-extra-themes-stylesheet-anchor]');
      const parent = anchor?.parentNode || document.head;
      parent.insertBefore(link, anchor || null);
    }
  },
  requireDocument: "Extra themes stylesheet requires a document",
  failedLoad: "Extra themes stylesheet could not be loaded",
});

function existingExtraThemesStylesheet() {
  return findStylesheet("link[data-extra-themes-stylesheet]", "/themes-extra.css");
}

function extraThemesStylesheetUrl() {
  if (!extraThemesStylesheetPromiseCache.retry) return EXTRA_THEMES_STYLESHEET_URL;
  const retryUrl = new URL(EXTRA_THEMES_STYLESHEET_URL);
  retryUrl.searchParams.set('lazy-retry', '1');
  return retryUrl.href;
}

export function isExtraThemesStylesheetLoaded() {
  return extraThemesStylesheetPromiseCache.loaded || !!existingExtraThemesStylesheet()?.sheet;
}

export function loadExtraThemesStylesheet() {
  return extraThemesStylesheetPromiseCache.load();
}

export const TWEAK_ACCENTS: AccentChoice[] = [
  { id: '', label: 'Theme default' },
  { id: 'blue', label: 'Blue', ...THEME_DEFAULT_ACCENTS.dark },
  { id: 'green', label: 'Green', color: '#34d399', light: '#6ee7b7', onAccent: '#030712', fill: 'rgba(52, 211, 153, 0.12)', gradient: 'linear-gradient(135deg, #34d399 0%, #14b8a6 100%)' },
  { id: 'amber', label: 'Amber', color: '#f59e0b', light: '#fbbf24', onAccent: '#030712', fill: 'rgba(245, 158, 11, 0.12)', gradient: 'linear-gradient(135deg, #f59e0b 0%, #f97316 100%)' },
  { id: 'rose', label: 'Rose', color: '#f43f5e', light: '#fb7185', onAccent: '#030712', fill: 'rgba(244, 63, 94, 0.12)', gradient: 'linear-gradient(135deg, #f43f5e 0%, #d946ef 100%)' },
  { id: 'cyan', label: 'Cyan', color: '#06b6d4', light: '#22d3ee', onAccent: '#030712', fill: 'rgba(6, 182, 212, 0.12)', gradient: 'linear-gradient(135deg, #06b6d4 0%, #2563eb 100%)' },
];

export const THEMES = [
  { id: 'dark',          label: 'Modern Minimal' },
  { id: 'light',         label: 'Soft Warm Light' },
  { id: 'cyberterm',     label: 'Cypherpunk Terminal' },
  { id: 'glass',         label: 'Glass / Liquid' },
  { id: 'synth-sunrise', label: 'Synth Sunrise' },
  { id: 'neuromancer',   label: 'Neuromancer' },
];

export function accentSwatchSpec(accent: AccentChoice | null | undefined, theme = getTheme()) {
  if (!accent?.id) return THEME_DEFAULT_ACCENTS[theme] || THEME_DEFAULT_ACCENTS.dark;
  return theme === 'light' ? LIGHT_TWEAK_ACCENTS[accent.id] : accent;
}

export function getAccentOverride() {
  if (typeof localStorage === 'undefined') return '';
  const value = localStorage.getItem(ACCENT_STORAGE_KEY) || '';
  return TWEAK_ACCENTS.some(accent => accent.id === value) ? value : '';
}

export function setAccentOverride(id: string) {
  const next = TWEAK_ACCENTS.some(accent => accent.id === id) ? id : '';
  if (next) localStorage.setItem(ACCENT_STORAGE_KEY, next);
  else localStorage.removeItem(ACCENT_STORAGE_KEY);
  applyAccentOverride(next);
  return next;
}

export function applyAccentOverride(id = getAccentOverride()) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const props = ['--accent', '--accent-light', '--on-accent', '--accent-fill', '--accent-gradient', '--shadow-glow', '--ref-band', '--ref-border'];
  const setProp = (prop: string, value: string) => {
    if (root.style?.setProperty) root.style.setProperty(prop, value);
    else if (root.style) (root.style as CSSStyleDeclaration & Record<string, unknown>)[prop] = value;
  };
  const removeProp = (prop: string) => {
    if (root.style?.removeProperty) root.style.removeProperty(prop);
    else if (root.style) delete (root.style as CSSStyleDeclaration & Record<string, unknown>)[prop];
  };
  if (isSunsetMode()) {
    props.forEach(removeProp);
    return;
  }
  const accent = TWEAK_ACCENTS.find(option => option.id === id);
  if (!accent || !accent.id) {
    props.forEach(removeProp);
    return;
  }
  const palette = getTheme() === 'light' ? LIGHT_TWEAK_ACCENTS[accent.id] : accent;
  setProp('--accent', palette.color);
  setProp('--accent-light', palette.light);
  if (palette.onAccent) setProp('--on-accent', palette.onAccent);
  setProp('--accent-fill', palette.fill || 'rgba(79, 140, 255, 0.10)');
  setProp('--accent-gradient', palette.gradient);
  setProp('--shadow-glow', `0 0 0 1px ${palette.color}, 0 4px 12px ${palette.fill}`);
  setProp('--ref-band', palette.fill);
  setProp('--ref-border', palette.color);
}

function getFallbackThemeRuntimeGlobal(): (typeof globalThis & ThemeRuntimeDependents) | null {
  return typeof globalThis !== 'undefined'
    ? (globalThis as typeof globalThis & ThemeRuntimeDependents)
    : null;
}

const fallbackThemeRuntime: ThemeRuntimeHooks = {
  dispatchThemeChange(detail) {
    const runtime = getFallbackThemeRuntimeGlobal();
    dispatchRuntimeCustomEvent(runtime, 'labcharts-themechange', detail);
  },
  refreshThemeDependentsFromRuntime(options = {}) {
    const runtime = getFallbackThemeRuntimeGlobal();
    if (!runtime) return;
    runtime.applyAccentOverride?.();
    runtime.updateSettingsUI?.();
    runtime.updateTweaksUI?.();
    if (typeof runtime.scheduleChartThemeRefresh === 'function') runtime.scheduleChartThemeRefresh();
    else runtime.refreshChartThemeColors?.({ batchSize: 4 });
    if (options.settingsModalOpen) runtime.refreshSettingsWearables?.();
  },
};

let themeRuntimeHooks: ThemeRuntimeHooks = fallbackThemeRuntime;

// Static imports of newly-added modules can break already-installed service
// worker clients during cache transitions. Use the split runtime when it is
// fetchable, but keep this module evaluable with the fallback above.
if (typeof globalThis !== 'undefined') {
  import('./theme-runtime.js')
    .then(runtime => {
      themeRuntimeHooks = {
        dispatchThemeChange: typeof runtime.dispatchThemeChange === 'function'
          ? runtime.dispatchThemeChange
          : fallbackThemeRuntime.dispatchThemeChange,
        refreshThemeDependentsFromRuntime: typeof runtime.refreshThemeDependentsFromRuntime === 'function'
          ? runtime.refreshThemeDependentsFromRuntime
          : fallbackThemeRuntime.refreshThemeDependentsFromRuntime,
      };
    })
    .catch(() => {});
}

function dispatchThemeChange(detail: Record<string, unknown>) {
  themeRuntimeHooks.dispatchThemeChange(detail);
}

function refreshThemeDependentsFromRuntime(options: ThemeRefreshOptions) {
  themeRuntimeHooks.refreshThemeDependentsFromRuntime(options);
}


export function formatTime(time24: string) {
  if (!time24) return '';
  if (getTimeFormat() === '24h') return time24;
  const [h, m] = time24.split(':').map(Number) as [number, ...number[]];
  const period = h >= 12 ? 'PM' : 'AM';
  const h12 = h === 0 ? 12 : h > 12 ? h - 12 : h;
  return `${h12}:${String(m).padStart(2, '0')} ${period}`;
}

export function parseTimeInput(val: string) {
  if (!val) return '';
  const v = val.trim().toUpperCase();
  // 24h format: "14:30" or "8:00"
  const m24 = v.match(/^(\d{1,2}):(\d{2})$/);
  if (m24) {
    const h = parseInt(m24[1]!), m = parseInt(m24[2]!);
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}`;
  }
  // 12h format: "2:30 PM", "2:30PM", "2PM"
  const m12 = v.match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)$/);
  if (m12) {
    let h = parseInt(m12[1]!);
    const m = parseInt(m12[2] || '0');
    const p = m12[3];
    if (p === 'AM' && h === 12) h = 0;
    else if (p === 'PM' && h !== 12) h += 12;
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}`;
  }
  return '';
}

export function getTheme() {
  const theme = localStorage.getItem('labcharts-theme') || 'dark';
  return VALID_THEMES.includes(theme) ? theme : 'dark';
}

export function getThemeColor(theme = getTheme()) {
  if (isSunsetMode()) return SUNSET_THEME_COLOR;
  return THEME_BAR_COLORS[theme] || THEME_BAR_COLORS.dark;
}

export function getThemeColorScheme(theme = getTheme()) {
  return !isSunsetMode() && theme === 'light' ? 'light' : 'dark';
}

function applyThemeChrome(theme = getTheme()) {
  if (typeof document === 'undefined') return;
  document.querySelectorAll('meta[name="theme-color"]').forEach(meta => {
    if (meta instanceof HTMLMetaElement) meta.content = getThemeColor(theme);
  });
  document.documentElement.style.colorScheme = getThemeColorScheme(theme);
}

export function isSunsetMode() {
  return localStorage.getItem(SUNSET_MODE_KEY) === 'true';
}

export function isCrtEffectsEnabled() {
  return localStorage.getItem(CRT_EFFECTS_KEY) === 'true';
}

export function supportsCrtEffects(theme = getTheme()) {
  return CRT_EFFECT_THEMES.has(theme);
}

function applyCrtEffectsAttr(enabled = isCrtEffectsEnabled()) {
  if (typeof document === 'undefined') return;
  if (enabled) document.documentElement.dataset.crtEffects = 'on';
  else delete document.documentElement.dataset.crtEffects;
}

export function setSunsetMode(enabled: unknown) {
  const on = !!enabled;
  if (on) localStorage.setItem(SUNSET_MODE_KEY, 'true');
  else localStorage.removeItem(SUNSET_MODE_KEY);
  if (on) document.documentElement.dataset.sunsetMode = 'on';
  else delete document.documentElement.dataset.sunsetMode;
  applyThemeChrome(getTheme());
  applyAccentOverride();
  dispatchThemeChange({ theme: getTheme(), sunsetMode: on });
}

export function setCrtEffectsEnabled(enabled: unknown) {
  const on = !!enabled;
  if (on) localStorage.setItem(CRT_EFFECTS_KEY, 'true');
  else localStorage.removeItem(CRT_EFFECTS_KEY);
  applyCrtEffectsAttr(on);
  dispatchThemeChange({ theme: getTheme(), crtEffects: on });
}

export function setTheme(theme: string) {
  if (!VALID_THEMES.includes(theme)) theme = 'dark';
  const stylesheetReady = EXTRA_THEMES.has(theme) && !isExtraThemesStylesheetLoaded()
    ? loadExtraThemesStylesheet()
    : null;
  localStorage.setItem('labcharts-theme', theme);
  if (theme === 'dark') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  applyThemeChrome(theme);
  applyAccentOverride();
  dispatchThemeChange({ theme });
  if (stylesheetReady) {
    return stylesheetReady
      .then(function refreshLoadedExtraTheme() {
        if (getTheme() !== theme) return true;
        applyAccentOverride();
        dispatchThemeChange({ theme, extraThemesStylesheetLoaded: true });
        refreshThemeDependents();
        return true;
      })
      .catch(function recoverFromExtraThemeLoadFailure(err) {
        console.error('Failed to load extra theme presentation', err);
        if (getTheme() !== theme) return false;
        localStorage.setItem('labcharts-theme', 'dark');
        delete document.documentElement.dataset.theme;
        applyThemeChrome('dark');
        applyAccentOverride();
        dispatchThemeChange({ theme: 'dark', extraThemesStylesheetFailed: true });
        refreshThemeDependents();
        showNotification('That theme could not be loaded. Restored Modern Minimal.', 'error');
        return false;
      });
  }
  return true;
}

function refreshThemeDependents() {
  // If the Settings modal is open, the wearables list uses theme-aware
  // iconLight/iconDark assets, so refresh that panel in place.
  const settingsModalOpen = document.getElementById('settings-modal')?.classList.contains('show') || false;
  refreshThemeDependentsFromRuntime({ settingsModalOpen });
}

let toggleReturnTheme = 'dark';

export function toggleTheme() {
  const current = getTheme();
  const next = current === 'light' ? (VALID_THEMES.includes(toggleReturnTheme) ? toggleReturnTheme : 'dark') : 'light';
  if (current !== 'light') toggleReturnTheme = current;
  setTheme(next);
  refreshThemeDependents();
}

applyCrtEffectsAttr();
applyThemeChrome();
applyAccentOverride();

const DARK_CORRELATION_SERIES_COLORS = ['#38bdf8', '#a78bfa', '#fbbf24', '#34d399', '#fb7185', '#22d3ee', '#e879f9', '#a3e635'];
const LIGHT_CORRELATION_SERIES_COLORS = ['#007da8', '#7651b9', '#a45300', '#007f5b', '#b52c4b', '#007786', '#963dad', '#567500'];
const SUNSET_CORRELATION_SERIES_COLORS = ['#ffb000', '#ff5a2e', '#ffd166', '#ff7a1a', '#ff9b54', '#ffe8bb', '#f7b46a', '#e66a2c'];

export function getCorrelationSeriesColors() {
  if (typeof document !== 'undefined') {
    if (document.documentElement.dataset.sunsetMode === 'on') return SUNSET_CORRELATION_SERIES_COLORS;
    if (document.documentElement.dataset.theme === 'light') return LIGHT_CORRELATION_SERIES_COLORS;
  }
  return DARK_CORRELATION_SERIES_COLORS;
}

export function canvasAlpha(color: string, alpha: number, fallback: string) {
  const c = (color || '').trim();
  const hex = c.match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    const n = parseInt(hex[1]!, 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
  }
  const rgb = c.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (rgb) return `rgba(${rgb[1]}, ${rgb[2]}, ${rgb[3]}, ${alpha})`;
  return c || fallback;
}

export function getPhaseBadgeTheme() {
  const sunset = typeof document !== 'undefined' && document.documentElement.dataset.sunsetMode === 'on';
  const tc = getChartColors();
  const colors: Record<string, string> = sunset
    ? {
        menstrual: canvasAlpha(tc.red, 0.92, 'rgba(255, 90, 46, 0.92)'),
        follicular: canvasAlpha(tc.orange, 0.92, 'rgba(255, 122, 26, 0.92)'),
        ovulatory: canvasAlpha(tc.yellow, 0.92, 'rgba(255, 176, 0, 0.92)'),
        luteal: canvasAlpha(tc.green, 0.92, 'rgba(255, 209, 102, 0.92)'),
      }
    : {
        menstrual: 'rgba(239, 68, 68, 0.88)',
        follicular: 'rgba(59, 130, 246, 0.88)',
        ovulatory: 'rgba(168, 85, 247, 0.88)',
        luteal: 'rgba(245, 158, 11, 0.9)',
      };
  return { colors, textColor: sunset ? (tc.onAccent || '#180500') : '#fff' };
}

export function getChartColors() {
  const s = getComputedStyle(document.documentElement);
  const g = (v: string) => s.getPropertyValue(v).trim();
  return {
    tooltipBg: g('--bg-card'), tooltipTitle: g('--text-primary'),
    tooltipBody: g('--text-secondary'), tooltipBorder: g('--border'),
    tickColor: g('--text-muted'), gridColor: g('--chart-grid'),
    legendColor: g('--text-secondary'), lineColor: g('--accent'),
    lineFill: g('--accent-fill') || 'rgba(79, 140, 255, 0.10)',
    canvasTooltipBg: g('--chart-tooltip-bg'), canvasTooltipText: g('--text-primary'),
    chronoLineColor: g('--text-muted'),
    green: g('--green'), greenBg: g('--green-bg'), red: g('--red'), yellow: g('--yellow'),
    orange: g('--orange'), purple: g('--purple'), cyan: g('--cyan'), onAccent: g('--on-accent'),
  };
}
