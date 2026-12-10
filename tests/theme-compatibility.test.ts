import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { expect, it } from 'vitest';
import { dispatchRuntimeCustomEvent } from '../js/utils-runtime.js';

it('dispatches with the original constructor lookup order, receiver and detail identity', () => {
  const trace: string[] = [];
  const detail = { theme: 'glass' };
  const target = {
    get CustomEvent() {
      trace.push('constructor lookup');
      return class {
        constructor(publicType: string, init: CustomEventInit) {
          trace.push(publicType);
          expect(init.detail).toBe(detail);
        }
      } as unknown as typeof CustomEvent;
    },
    get dispatchEvent() {
      trace.push('dispatch lookup');
      return function (this: unknown, _event: Event) {
        expect(this).toBe(target);
        trace.push('dispatch');
        return true;
      };
    },
  };
  dispatchRuntimeCustomEvent(target, 'labcharts-themechange', detail);
  expect(trace).toEqual(['constructor lookup', 'dispatch lookup', 'labcharts-themechange', 'dispatch']);
});

it('does not read dispatch when the event constructor is unavailable', () => {
  dispatchRuntimeCustomEvent({
    get dispatchEvent(): (event: Event) => boolean { throw new Error('dispatch must remain unread'); },
  }, 'labcharts-themechange', {});
  dispatchRuntimeCustomEvent(null, 'labcharts-themechange', {});
});

it('retains the original missing-dispatch exception when a constructor is available', () => {
  const target = { CustomEvent: class {} } as unknown as Parameters<typeof dispatchRuntimeCustomEvent>[0];
  expect(() => dispatchRuntimeCustomEvent(target, 'labcharts-themechange', {})).toThrow(TypeError);
});

it('runs early theme paint as a blocking classic script with original non-strict writes', () => {
  class Meta { content = ''; }
  const meta = new Meta();
  const style = Object.defineProperty({ colorScheme: 'host-control' }, 'colorScheme', { value: 'host-control', writable: false });
  const root = { dataset: {} as Record<string, string>, style };
  const context = {
    localStorage: { getItem: (key: string) => key === 'labcharts-theme' ? 'light' : null },
    document: { documentElement: root, querySelectorAll: () => [meta] },
    HTMLMetaElement: Meta,
  };
  const source = readFileSync(new URL('../js/theme-bootstrap.js', import.meta.url), 'utf8');
  expect(() => vm.runInNewContext(source, context)).not.toThrow();
  expect(root.dataset.theme).toBe('light');
  expect(style.colorScheme).toBe('host-control');
  expect(meta.content).toBe('#ffffff');
});

it('keeps the dark startup paint available when browser storage throws', () => {
  class Meta { content = ''; }
  const meta = new Meta();
  const root = { dataset: { theme: 'old' } as Record<string, string>, style: { colorScheme: '' } };
  vm.runInNewContext(readFileSync(new URL('../js/theme-bootstrap.js', import.meta.url), 'utf8'), {
    localStorage: { getItem: () => { throw new Error('storage unavailable'); } },
    document: { documentElement: root, querySelectorAll: () => [meta] },
    HTMLMetaElement: Meta,
  });
  expect(root.dataset.theme).toBeUndefined();
  expect(root.style.colorScheme).toBe('dark');
  expect(meta.content).toBe('#0a0a12');
});

it('applies scheme-appropriate accent overrides in theme-bootstrap before first paint and skips them in sunset mode', () => {
  class Meta { content = ''; }
  const source = readFileSync(new URL('../js/theme-bootstrap.js', import.meta.url), 'utf8');
  const run = (storage: Record<string, string>) => {
    const props: Record<string, string> = {};
    const root = {
      dataset: {} as Record<string, string>,
      style: { colorScheme: '', setProperty: (k: string, v: string) => { props[k] = v; } },
    };
    vm.runInNewContext(source, {
      localStorage: { getItem: (key: string) => storage[key] ?? null },
      document: { documentElement: root, querySelectorAll: () => [new Meta()] },
      HTMLMetaElement: Meta,
    });
    return { root, props };
  };
  const lightGreen = run({ 'labcharts-theme': 'light', 'labcharts-accent-override': 'green' });
  expect(lightGreen.props['--accent']).toBe('#047857');
  expect(lightGreen.props['--on-accent']).toBe('#ffffff');
  const darkGreen = run({ 'labcharts-theme': 'dark', 'labcharts-accent-override': 'green' });
  expect(darkGreen.props['--accent']).toBe('#34d399');
  expect(darkGreen.props['--on-accent']).toBe('#030712');
  const sunsetGreen = run({ 'labcharts-theme': 'light', 'labcharts-accent-override': 'green', 'labcharts-sunset-mode': 'true' });
  expect(sunsetGreen.props['--accent']).toBeUndefined();
  expect(sunsetGreen.root.style.colorScheme).toBe('dark');
});

it('refreshes multi-series, bar, and wearable charts without clobbering specialized datasets', async () => {
  const prevDoc = globalThis.document;
  const prevGetComputedStyle = globalThis.getComputedStyle;
  const prevStorage = globalThis.localStorage;
  const props: Record<string, string> = {
    '--bg-card': '#21100a', '--text-primary': '#ffe8bb', '--text-secondary': '#f7b46a',
    '--border': '#663014', '--text-muted': '#c9793f', '--chart-grid': 'rgba(102,48,20,0.55)',
    '--accent': '#ffb000', '--accent-fill': 'rgba(255,176,0,0.16)', '--chart-tooltip-bg': 'rgba(21,5,3,0.96)',
    '--green': '#ffd166', '--green-bg': 'rgba(255,209,102,0.13)', '--red': '#ff5a2e',
    '--yellow': '#ffb000', '--orange': '#ff7a1a', '--purple': '#ff9b54', '--cyan': 'rgba(255,200,87,0.68)', '--on-accent': '#180500',
  };
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (k: string) => k === 'labcharts-sunset-mode' ? 'true' : null, setItem() {}, removeItem() {} },
  });
  const swatch = { style: { borderColor: '#007da8' } };
  const pill = { querySelector: (sel: string) => sel === 'i' ? swatch : null };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      documentElement: {
        dataset: { sunsetMode: 'on' },
        style: { colorScheme: 'dark', setProperty() {}, removeProperty() {} },
      },
      querySelectorAll: (sel: string) => sel === '[data-corr-series]' ? [pill] : [],
    },
  });
  Object.defineProperty(globalThis, 'getComputedStyle', {
    configurable: true,
    value: () => ({ getPropertyValue: (k: string) => props[k] || '' }),
  });
  try {
    const { state } = await import('../js/state.js');
    const { refreshChartThemeColors } = await import('../js/chart-theme-refresh.js');
    const faBar = {
      data: {
        datasets: [
          { label: 'Value', _gbBarStatuses: ['normal', 'high'], borderColor: ['#000', '#000'], backgroundColor: ['#000', '#000'] },
          { label: 'Ref Min', _gbRefLine: true, borderColor: '#000' },
        ],
      },
      options: { plugins: {}, scales: { x: { ticks: { color: '' } }, y: { ticks: { color: '' }, grid: { color: '' } } } },
      update: () => {},
    };
    const corrScatter = {
      data: { datasets: [{ label: 'Pair', type: 'scatter', _gbSeriesIndex: 0, borderColor: '#007da8', backgroundColor: '#007da8' }] },
      options: { plugins: {}, scales: { x: { title: { color: '' }, ticks: { color: '' } }, dose: { title: { color: '' }, ticks: { color: '' }, grid: { color: '' } } } },
      update: () => {},
    };
    const bpModal = {
      data: {
        datasets: [
          { label: 'Systolic (Oura)', _kind: 'primary', _gbPartialMask: [false, true], borderColor: '#4f8cff', backgroundColor: 'transparent', pointBackgroundColor: ['transparent', '#b45309'], pointBorderColor: ['transparent', '#b45309'] },
          { label: 'Diastolic (Oura)', _kind: 'primary', borderColor: '#a78bfa', backgroundColor: 'transparent' },
          { label: 'Manual systolic', _kind: 'manual', type: 'scatter', borderColor: '#f59e0b', backgroundColor: '#f59e0b' },
          { label: 'Manual diastolic', _kind: 'manual', type: 'scatter', borderColor: '#f43f5e', backgroundColor: '#f43f5e' },
        ],
      },
      options: { plugins: { legend: { display: true } }, scales: { x: { ticks: { color: '' } }, y: { ticks: { color: '' }, grid: { color: '' } } } },
      update: () => {},
    };
    state.chartInstances = { 'fa-bar': faBar, 'correlation-therapy-scatter': corrScatter, modal: bpModal } as typeof state.chartInstances;
    refreshChartThemeColors();
    expect(swatch.style.borderColor).toBe('#ffb000');
    expect(faBar.data.datasets[0]!.borderColor).toEqual(['#ffd166', '#ff5a2e']);
    expect(faBar.data.datasets[0]!.backgroundColor).toEqual(['#ffd16699', '#ff5a2e99']);
    expect(faBar.data.datasets[1]!.borderColor).toBe('#ffb00080');
    expect(corrScatter.data.datasets[0]!.backgroundColor).toBe('#ffb000');
    expect(corrScatter.options.scales.dose.title.color).toBe('#c9793f');
    expect((bpModal.options.plugins.legend as { labels?: { color?: string } }).labels?.color).toBe('#f7b46a');
    expect(bpModal.data.datasets[0]!.backgroundColor).toBe('transparent');
    expect(bpModal.data.datasets[0]!.pointBackgroundColor).toEqual(['transparent', '#ffb000']);
    expect(bpModal.data.datasets[0]!.pointBorderColor).toEqual(['transparent', '#ffb000']);
    expect(bpModal.data.datasets[1]!.borderColor).toBe('#ff7a1a');
    expect(bpModal.data.datasets[2]!.backgroundColor).toBe('#ffb000');
    expect(bpModal.data.datasets[2]!.borderColor).toBe('#ffb000');
    expect(bpModal.data.datasets[3]!.backgroundColor).toBe('#ff5a2e');
    expect(bpModal.data.datasets[3]!.borderColor).toBe('#ff5a2e');
    state.chartInstances = {};
  } finally {
    Object.defineProperty(globalThis, 'document', { configurable: true, value: prevDoc });
    Object.defineProperty(globalThis, 'getComputedStyle', { configurable: true, value: prevGetComputedStyle });
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevStorage });
  }
});
