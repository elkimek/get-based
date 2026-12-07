// tour-runtime.js - Browser runtime adapters for guided tour hooks.

import { configureRuntimeCallbacks, scheduleRuntimeTask } from './runtime-callbacks.js';
const tourRuntimeDeps: { openChatPanel: (() => unknown) | null } = {
  openChatPanel: null,
};

export function configureTourRuntimeDeps(deps: Partial<typeof tourRuntimeDeps> = {}) {
  return configureRuntimeCallbacks(tourRuntimeDeps, deps);
}

function getRuntimeWindow() {
  return typeof window !== 'undefined'
    ? window
    : null;
}

function getRuntimeFunction(name: 'getComputedStyle') {
  const runtime = getRuntimeWindow();
  return runtime && typeof runtime[name] === 'function' ? runtime[name].bind(runtime) : null;
}

function normalizeViewportDimension(value: unknown, fallback: number) {
  const dimension = Number(value);
  return Number.isFinite(dimension) ? dimension : fallback;
}

const DEFAULT_STYLE = Object.freeze({ display: '', visibility: '', opacity: '' });
const HIDDEN_STYLE = Object.freeze({ display: 'none', visibility: 'hidden', opacity: '0' });

export function getTourViewportSize() {
  const runtime = getRuntimeWindow();
  return {
    width: normalizeViewportDimension(runtime?.innerWidth, 1024),
    height: normalizeViewportDimension(runtime?.innerHeight, 768),
  };
}

export function getTourComputedStyle(element: Element | null) {
  if (!element) return HIDDEN_STYLE;
  const readStyle = getRuntimeFunction('getComputedStyle');
  if (!readStyle) return DEFAULT_STYLE;
  try {
    return readStyle(element) || DEFAULT_STYLE;
  } catch (_) {
    return DEFAULT_STYLE;
  }
}

export function openTourChatPanel() {
  tourRuntimeDeps.openChatPanel?.();
}

export function scheduleTourTask(callback: () => void, delayMs = 0): number | ReturnType<typeof setTimeout> | null {
  return scheduleRuntimeTask(callback, delayMs);
}

export function cancelTourTask(taskId: number | ReturnType<typeof setTimeout> | null | undefined): void {
  if (taskId === null || taskId === undefined) return;
  const runtime = getRuntimeWindow();
  if (runtime && typeof runtime.clearTimeout === 'function') {
    runtime.clearTimeout(taskId as number);
    return;
  }
  if (typeof clearTimeout === 'function') {
    clearTimeout(taskId as ReturnType<typeof setTimeout>);
  }
}

export function scheduleTourFrame(callback: () => void): number | null {
  const runtime = getRuntimeWindow();
  if (runtime && typeof runtime.requestAnimationFrame === 'function') {
    return runtime.requestAnimationFrame(callback);
  }
  if (typeof requestAnimationFrame === 'function') {
    return requestAnimationFrame(callback);
  }
  return null;
}

export function cancelTourFrame(frameId: number | null | undefined): void {
  if (frameId === null || frameId === undefined) return;
  const runtime = getRuntimeWindow();
  if (runtime && typeof runtime.cancelAnimationFrame === 'function') {
    runtime.cancelAnimationFrame(frameId);
    return;
  }
  if (typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(frameId);
  }
}

export function bindTourViewportListeners(onReposition: () => void): () => void {
  const runtime = getRuntimeWindow();
  if (!runtime || typeof runtime.addEventListener !== 'function') return () => {};
  runtime.addEventListener('resize', onReposition);
  runtime.addEventListener('scroll', onReposition, true);
  return () => {
    runtime.removeEventListener('resize', onReposition);
    runtime.removeEventListener('scroll', onReposition, true);
  };
}
