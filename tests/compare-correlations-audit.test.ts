// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { state, resetCorrelationSelection } from '../js/state.js';
import { createDefaultProfileData } from '../js/profile.js';
import { invalidateActiveDataCache } from '../js/data.js';
import { setGroupInAIContext } from '../js/lab-context-settings.js';
import {
  correlationDay,
  parseCorrelationDose,
  pearson,
  prepareCorrelationSelection,
  prepareTherapyComparison,
  prepareTherapyHistory,
  therapyExposure,
  therapySegments,
} from '../js/therapy-correlations.js';
import { computeSunCorrelations } from '../js/sun-correlations.js';
import {
  applyCorrelationPreset,
  configureCompareCorrelationViews,
  installCompareCorrelationDelegates,
  renderCompareTable,
  showCorrelations,
} from '../js/compare-correlations.js';
import { inspectCorrelationChoices } from '../js/correlation-view-state.js';
import { projectCorrelationTherapyChip } from '../js/correlations-selection-presentation.js';
import { installCategoryRendererDelegates } from '../js/category-view-renderers.js';
import { renderCorrelationWorkspace } from '../js/therapy-correlation-view.js';

const savedSnapshot = () => ({
  currentProfile: state.currentProfile,
  importedData: state.importedData,
  selectedCorrelationMarkers: [...state.selectedCorrelationMarkers],
  selectedCorrelationSupplements: [...state.selectedCorrelationSupplements],
  correlationView: structuredClone(state.correlationView),
  compareDate1: state.compareDate1,
  compareDate2: state.compareDate2,
  rangeMode: state.rangeMode,
  chartInstances: { ...state.chartInstances },
  chatThreads: [...state.chatThreads],
  chatHistory: [...state.chatHistory],
  currentThreadId: state.currentThreadId,
});

let original: ReturnType<typeof savedSnapshot>;

beforeEach(() => {
  original = savedSnapshot();
  localStorage.clear();
  state.currentProfile = 'audit-compare-corr';
  state.importedData = createDefaultProfileData();
  state.selectedCorrelationMarkers = [];
  state.selectedCorrelationSupplements = [];
  state.correlationView = {};
  state.compareDate1 = null;
  state.compareDate2 = null;
  state.rangeMode = 'reference';
  state.chartInstances = {};
  invalidateActiveDataCache();
  document.body.replaceChildren();
});

afterEach(() => {
  state.currentProfile = original.currentProfile;
  state.importedData = original.importedData;
  state.selectedCorrelationMarkers = original.selectedCorrelationMarkers;
  state.selectedCorrelationSupplements = original.selectedCorrelationSupplements;
  state.correlationView = original.correlationView;
  state.compareDate1 = original.compareDate1;
  state.compareDate2 = original.compareDate2;
  state.rangeMode = original.rangeMode;
  state.chartInstances = original.chartInstances;
  state.chatThreads = original.chatThreads;
  state.chatHistory = original.chatHistory;
  state.currentThreadId = original.currentThreadId;
  localStorage.clear();
  invalidateActiveDataCache();
  document.body.replaceChildren();
  delete (window as unknown as { Chart?: unknown }).Chart;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('Tier 2.3 Compare Dates & Correlations audit fixes', () => {
  // ── P1-1 ──
  describe('P1-1: pearson stability and parseCorrelationDose mcg/g canonicalization', () => {
    it('returns null for < 2 rows, non-finite values, and floating-point-noisy constant series', () => {
      expect(pearson([])).toBeNull();
      expect(pearson([{ value: 5, exposure: { value: 10 } }])).toBeNull();
      expect(pearson([
        { value: 1, exposure: { value: Number.NaN } },
        { value: 2, exposure: { value: 3 } },
      ])).toBeNull();
      // 0.1 + 0.1 + 0.1 = 0.30000000000000004 => non-zero rounding residual in x - mx
      const noisyConstantX = [0.1, 0.1, 0.1, 0.1, 0.1, 0.1].map((x, i) => ({
        value: i + 1,
        exposure: { value: x },
      }));
      expect(pearson(noisyConstantX)).toBeNull();
      const noisySumConstantY = [0.3, 0.1 + 0.2, 0.3, 0.3, 0.3, 0.3].map((y, i) => ({
        value: y,
        exposure: { value: i + 1 },
      }));
      expect(pearson(noisySumConstantY)).toBeNull();
      // Genuinely tiny-scale varying series still correlates cleanly
      const tinyVarying = [1e-9, 2e-9, 3e-9, 4e-9].map((x, i) => ({
        value: (i + 1) * 10,
        exposure: { value: x },
      }));
      expect(pearson(tinyVarying)).toBeCloseTo(1, 10);
    });

    it('normalizes -0 to +0 in therapy pearson', () => {
      const symmetric = [
        { exposure: { value: -2 }, value: 4 },
        { exposure: { value: -1 }, value: 1 },
        { exposure: { value: 1 }, value: 1 },
        { exposure: { value: 2 }, value: 4 },
      ];
      const r = pearson(symmetric);
      expect(r).toBe(0);
      expect(Object.is(r, -0)).toBe(false);
    });

    it('skips floating-point-noisy constant channel doses in sun-correlations', () => {
      const now = Date.now();
      const W = 7 * 86400 * 1000;
      state.importedData = {
        ...createDefaultProfileData(),
        sunSessions: [0, 1, 2, 3, 4, 5].map(w => ({
          id: `s-${w}`,
          endedAt: now - w * W - 5000,
          doses: { vitamin_d: w % 2 === 0 ? 0.3 : 0.1 + 0.2 },
        })),
        deviceSessions: [],
        entries: [0, 1, 2, 3, 4, 5].map(w => ({
          date: new Date(now - w * W - 86400 * 1000).toISOString().slice(0, 10),
          markers: { 'vitamins.vitaminD': 30 + w * 10 },
        })),
      } as never;
      const res = computeSunCorrelations({ weeks: 12 });
      expect(res.pairs.find(p => p.channel === 'vitamin_d')).toBeUndefined();
    });

    it('canonicalizes mcg via division and toPrecision(12) without IEEE-754 drift', () => {
      expect(parseCorrelationDose('300 mcg')?.value).toBe(0.3);
      expect(parseCorrelationDose('0.3 mg')?.value).toBe(0.3);
      expect(parseCorrelationDose({ value: 300, unit: 'mcg', text: '0.3 mg' })?.value).toBe(0.3);
      expect(parseCorrelationDose('0.14 g')?.value).toBe(140);
      expect(parseCorrelationDose('25 mcg')?.value).toBe(0.025);
    });
  });

  // ── P1-2 ──
  describe('P1-2: preset cap/hidden filtering and showCorrelations ingredient pruning', () => {
    it('never exceeds 8 items when supplements >= 8 and removes old markers from hidden', () => {
      document.body.innerHTML = '<div id="main-content"></div>';
      state.importedData = {
        ...createDefaultProfileData(),
        entries: [
          { date: '2026-01-01', markers: { 'biochemistry.glucose': 5.1, 'diabetes.hba1c': 5.2, 'diabetes.insulin': 6, 'lipids.ldl': 2.5 } },
          { date: '2026-02-01', markers: { 'biochemistry.glucose': 5.4, 'diabetes.hba1c': 5.3, 'diabetes.insulin': 7, 'lipids.ldl': 2.7 } },
        ],
        supplements: Array.from({ length: 9 }, (_, i) => ({ id: `sup-${i}`, name: `Sup ${i}` })),
      } as never;
      invalidateActiveDataCache();
      showCorrelations();

      // Overflowed supplements (>8) must slice to 0 markers, never negative slice
      state.selectedCorrelationSupplements = Array.from({ length: 9 }, (_, i) => `sup-${i}`);
      state.selectedCorrelationMarkers = ['lipids.ldl'];
      state.correlationView = { hidden: ['lipids.ldl', 'sup-0'] };
      applyCorrelationPreset(2); // Blood Sugar preset
      expect(state.selectedCorrelationMarkers).toEqual([]);
      expect(state.correlationView.hidden).toEqual(['sup-0']);

      // 7 supplements + 4-marker preset -> caps markers at 1 (total 8) and drops stale marker from hidden
      state.selectedCorrelationSupplements = Array.from({ length: 7 }, (_, i) => `sup-${i}`);
      state.selectedCorrelationMarkers = ['lipids.ldl'];
      state.correlationView = { hidden: ['lipids.ldl', 'sup-1', 'biochemistry.glucose'] };
      applyCorrelationPreset(2);
      expect(state.selectedCorrelationMarkers).toHaveLength(1);
      expect(state.selectedCorrelationMarkers.length + state.selectedCorrelationSupplements.length).toBeLessThanOrEqual(8);
      expect(state.correlationView.hidden).toEqual(['sup-1']);
    });

    it('prunes deleted supplement IDs from correlationView.ingredients in showCorrelations', () => {
      document.body.innerHTML = '<div id="main-content"></div>';
      state.importedData = {
        ...createDefaultProfileData(),
        entries: [{ date: '2026-01-01', markers: { 'biochemistry.glucose': 5.1 } }],
        supplements: [{ id: 'live-sup', name: 'Live Sup' }],
      } as never;
      invalidateActiveDataCache();
      state.selectedCorrelationSupplements = ['live-sup', 'deleted-sup'];
      state.correlationView = {
        hidden: ['live-sup', 'deleted-sup'],
        ingredients: { 'live-sup': 'Magnesium', 'deleted-sup': 'Zinc', 'unselected-sup': 'Iron' },
      };
      showCorrelations();
      expect(state.selectedCorrelationSupplements).toEqual(['live-sup']);
      expect(state.correlationView.hidden).toEqual(['live-sup']);
      expect(state.correlationView.ingredients).toEqual({ 'live-sup': 'Magnesium' });
    });
  });

  // ── P1-3 ──
  describe('P1-3: askAIAboutCorrelations enforces lab context disclosure', () => {
    it('excludes disabled lab marker groups and derived markers with hidden inputs from correlation AI prompts', async () => {
      vi.resetModules();
      const openChatPanel = vi.fn<(prompt?: string) => Promise<void>>(async () => {});
      vi.doMock('../js/chat-panel.js', () => ({ openChatPanel }));
      vi.doMock('../js/chat-threads.js', () => ({
        createNewThread: vi.fn(),
        ensureActiveThread: vi.fn(),
        loadChatThreads: vi.fn(async () => true),
        renameThread: vi.fn(),
      }));
      vi.doMock('../js/chat-history.js', () => ({
        loadChatHistory: vi.fn(async () => {}),
        saveChatHistory: vi.fn(async () => {}),
      }));
      try {
        const { state: modState } = await import('../js/state.js');
        const { createDefaultProfileData: makeProfile } = await import('../js/profile.js');
        const { invalidateActiveDataCache: invalidate } = await import('../js/data.js');
        const { setGroupInAIContext: setGroup } = await import('../js/lab-context-settings.js');
        const { askAIAboutCorrelations } = await import('../js/chat-marker-prompts.js');

        modState.currentProfile = 'audit-disclosure-test';
        modState.importedData = {
          ...makeProfile(),
          entries: [
            {
              date: '2026-01-01',
              markers: {
                'biochemistry.glucose': 5.0,
                'diabetes.insulin': 6.0,
                'diabetes.homaIR': 1.33,
                'hormones.testosterone': 20,
              },
              markerSources: {
                'diabetes.homaIR': { derivedFrom: ['biochemistry.glucose', 'diabetes.insulin'] },
              },
            },
            {
              date: '2026-02-01',
              markers: {
                'biochemistry.glucose': 5.4,
                'diabetes.insulin': 7.0,
                'diabetes.homaIR': 1.68,
                'hormones.testosterone': 22,
              },
              markerSources: {
                'diabetes.homaIR': { derivedFrom: ['biochemistry.glucose', 'diabetes.insulin'] },
              },
            },
          ],
        } as never;
        invalidate();

        // Disable Hormones and Biochemistry groups -> hormones.testosterone is excluded AND diabetes.homaIR's glucose input is hidden
        setGroup('Hormones', false);
        setGroup('Biochemistry', false);
        modState.selectedCorrelationMarkers = ['hormones.testosterone', 'diabetes.homaIR', 'diabetes.insulin'];
        modState.selectedCorrelationSupplements = [];

        await askAIAboutCorrelations();
        await Promise.resolve();
        // Only diabetes.insulin remains with disclosed values (testosterone excluded, homaIR values stripped),
        // so either no prompt opens or any opened prompt must exclude testosterone and homaIR values!
        if (openChatPanel.mock.calls.length > 0) {
          const prompt = String(openChatPanel.mock.calls[0]![0]);
          expect(prompt).not.toContain('Testosterone');
          expect(prompt).not.toContain('1.33');
          expect(prompt).not.toContain('1.68');
        } else {
          expect(openChatPanel).not.toHaveBeenCalled();
        }

        // Now add a second allowed marker (diabetes.hba1c) alongside the disabled hormones.testosterone -> prompt opens with ONLY allowed markers
        openChatPanel.mockClear();
        (modState.importedData.entries[0]!.markers as Record<string, number>)['diabetes.hba1c'] = 5.1;
        (modState.importedData.entries[1]!.markers as Record<string, number>)['diabetes.hba1c'] = 5.3;
        invalidate();
        modState.selectedCorrelationMarkers = ['hormones.testosterone', 'diabetes.insulin', 'diabetes.hba1c'];
        await askAIAboutCorrelations();
        await vi.waitFor(() => expect(openChatPanel).toHaveBeenCalledTimes(1));
        const prompt2 = String(openChatPanel.mock.calls[0]![0]);
        expect(prompt2).toContain('diabetes.insulin');
        expect(prompt2).toContain('diabetes.hba1c');
        expect(prompt2).not.toContain('hormones.testosterone');
        expect(prompt2).not.toContain('Testosterone');
      } finally {
        vi.doUnmock('../js/chat-panel.js');
        vi.doUnmock('../js/chat-threads.js');
        vi.doUnmock('../js/chat-history.js');
        vi.resetModules();
      }
    });
  });

  // ── P2-4 ──
  describe('P2-4: inspectCorrelationChoices uses canonical marker storage identity', () => {
    it('keeps moved markers canonical in choices, presets, and selectedAllowed', () => {
      state.importedData = {
        ...createDefaultProfileData(),
        entries: [
          { date: '2026-01-01', markers: { 'biochemistry.glucose': 5.0, 'diabetes.hba1c': 5.1 } },
          { date: '2026-02-01', markers: { 'biochemistry.glucose': 5.4, 'diabetes.hba1c': 5.3 } },
        ],
        markerPlacements: { 'gb:marker:glucose': { categoryKey: 'diabetes' } },
      } as never;
      invalidateActiveDataCache();
      setGroupInAIContext('Biochemistry', true);
      setGroupInAIContext('Diabetes', true);
      state.selectedCorrelationMarkers = ['biochemistry.glucose', 'diabetes.hba1c'];

      const choices = inspectCorrelationChoices();
      expect(choices.markers.some(m => m.id === 'biochemistry.glucose')).toBe(true);
      expect(choices.markers.some(m => m.id === 'diabetes.glucose')).toBe(false);
      expect(choices.selectedAllowed).toBe(true);
      const bloodSugar = choices.presets.find(p => p.id === 'native:2');
      expect(bloodSugar?.markers).toContain('biochemistry.glucose');
    });
  });

  // ── P2-5 ──
  describe('P2-5: resetCorrelationSelection clears compare dates', () => {
    it('resets compareDate1 and compareDate2 to null', () => {
      state.compareDate1 = '2026-01-01';
      state.compareDate2 = '2026-02-01';
      state.selectedCorrelationMarkers = ['biochemistry.glucose'];
      resetCorrelationSelection();
      expect(state.compareDate1).toBeNull();
      expect(state.compareDate2).toBeNull();
    });
  });

  // ── P2-6 & P3-11 ──
  describe('P2-6 & P3-11: chart onClick bounds/clamping and right-endpoint dose tooltip', () => {
    it('ignores out-of-chartArea clicks, clamps right-edge day to end-1, and uses p.raw.label on dose tooltips', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-05-01T12:00:00Z'));

      let capturedConfig: Record<string, unknown> | null = null;
      const fakeChart = {
        chartArea: { left: 50, right: 250, top: 10, bottom: 110 },
        width: 300,
        ctx: { save() {}, restore() {}, setLineDash() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {} },
        scales: {
          x: {
            getValueForPixel: (px: number) => {
              const startDay = correlationDay('2026-01-01')!;
              const endDay = correlationDay('2026-05-02')!;
              return startDay + ((px - 50) / 200) * (endDay - startDay);
            },
            getPixelForValue: () => -999,
          },
        },
        draw: vi.fn(),
        destroy: vi.fn(),
      };
      (window as unknown as { Chart: unknown }).Chart = function MockChart(_canvas: unknown, config: unknown) {
        capturedConfig = config as Record<string, unknown>;
        return fakeChart;
      };

      const therapy = {
        id: 'sup-tooltip',
        name: 'Magnesium',
        type: 'supplement',
        periods: [
          { start: '2026-01-01', end: '2026-02-28', dose: '200 mg', schedule: { mode: 'daily' } },
          { start: '2026-03-01', end: null, dose: '400 mg', schedule: { mode: 'daily' } },
        ],
      };
      const selection = prepareCorrelationSelection(
        {
          dates: ['2026-01-15', '2026-03-15'],
          categories: { test: { markers: { m: { name: 'M', unit: 'u', values: [1, 2] } } } },
        },
        { supplements: [therapy], entries: [] },
        ['test.m'],
        ['sup-tooltip'],
      );
      const container = document.createElement('div');
      document.body.appendChild(container);
      renderCorrelationWorkspace(selection as never, container, () => {});

      expect(capturedConfig).not.toBeNull();
      const configObj = capturedConfig as unknown as {
        options: {
          onClick: (e: { x: number; y?: number }) => void;
          plugins: { tooltip: { callbacks: { label: (p: unknown) => string } } };
        };
        data: {
          datasets: Array<{ therapyId?: string; label: string; data: Array<{ x: number; y: number | null; label?: string }> }>;
        };
      };
      const opts = configObj.options;

      // Out-of-bounds clicks do not persist inspectDate
      opts.onClick({ x: 10, y: 50 });
      expect(state.correlationView.inspectDate).toBeUndefined();
      opts.onClick({ x: 260, y: 50 });
      expect(state.correlationView.inspectDate).toBeUndefined();
      opts.onClick({ x: 100, y: 5 });
      expect(state.correlationView.inspectDate).toBeUndefined();

      // Right-edge click maps to `end` (2026-05-02), must clamp to `end - 1` (2026-05-01)
      opts.onClick({ x: 250, y: 50 });
      expect(state.correlationView.inspectDate).toBe('2026-05-01');

      // Right-endpoint of first dose segment (x = 2026-03-01, raw.label = '200 mg') must display '200 mg', not '400 mg'
      const datasets = configObj.data.datasets;
      const doseDataset = datasets.find(d => d.therapyId === 'sup-tooltip')!;
      const rightEndpoint = doseDataset.data.find(p => p.x === correlationDay('2026-03-01') && p.y === 200)!;
      expect(rightEndpoint).toBeDefined();
      const tooltipText = opts.plugins.tooltip.callbacks.label({
        parsed: { x: rightEndpoint.x, y: rightEndpoint.y },
        raw: rightEndpoint,
        dataset: doseDataset,
      });
      expect(tooltipText).toContain('200 mg');
      expect(tooltipText).not.toContain('400 mg');
    });
  });

  // ── P2-7 ──
  describe('P2-7: reviewCorrelationTherapy prunes deleted supplement on modal close', () => {
    it('prunes deleted therapy from selectedCorrelationSupplements, hidden, and ingredients and refreshes chips/options', async () => {
      vi.resetModules();
      vi.doMock('../js/supplements.js', () => ({
        openSupplementsEditor: () => {
          document.getElementById('modal-overlay')?.classList.add('show');
        },
      }));
      try {
        const { state: modState } = await import('../js/state.js');
        const { createDefaultProfileData: makeProfile } = await import('../js/profile.js');
        const { invalidateActiveDataCache: invalidate } = await import('../js/data.js');
        const compareMod = await import('../js/compare-correlations.js');

        const doc = document.implementation.createHTMLDocument('Review therapy test');
        vi.stubGlobal('document', doc);
        doc.body.innerHTML = '<div id="modal-overlay"></div><div id="main-content"></div>';
        compareMod.installCompareCorrelationDelegates(doc);

        modState.currentProfile = 'audit-review-therapy';
        modState.importedData = {
          ...makeProfile(),
          entries: [{ date: '2026-01-10', markers: { 'biochemistry.glucose': 5.0 } }],
          supplements: [{ id: 'del-me', name: 'Delete Me', periods: [{ start: '2026-01-01', end: null }] }],
        } as never;
        invalidate();
        modState.selectedCorrelationMarkers = ['biochemistry.glucose'];
        modState.selectedCorrelationSupplements = ['del-me'];
        modState.correlationView = { hidden: ['del-me'], ingredients: { 'del-me': 'A' } };
        compareMod.showCorrelations();

        // Trigger review-therapy action
        const btn = doc.createElement('button');
        btn.setAttribute('data-compare-action', 'review-therapy');
        btn.setAttribute('data-compare-key', 'del-me');
        doc.body.appendChild(btn);
        btn.click();

        // Wait for dynamic import of supplements.js and modal opening
        await vi.waitFor(() => expect(doc.getElementById('modal-overlay')!.classList.contains('show')).toBe(true));

        // Simulate user deleting the supplement inside the modal and closing it
        modState.importedData.supplements = [];
        doc.getElementById('modal-overlay')!.classList.remove('show');

        await vi.waitFor(() => expect(modState.selectedCorrelationSupplements).toEqual([]));
        expect(modState.correlationView.hidden).toEqual([]);
        expect(modState.correlationView.ingredients).toEqual({});
        expect(doc.getElementById('corr-chips')!.textContent).not.toContain('Delete Me');
        expect(doc.getElementById('corr-options')!.textContent).not.toContain('Delete Me');
      } finally {
        vi.unstubAllGlobals();
        vi.doUnmock('../js/supplements.js');
        vi.resetModules();
      }
    });
  });

  // ── P2-8 ──
  describe('P2-8: shared table scroll sync delegate works on Compare Dates before Category view', () => {
    it('syncs --gb-table-scroll-x when only installCompareCorrelationDelegates is installed and deduplicates listeners', () => {
      const doc = document.implementation.createHTMLDocument('Scroll sync test');
      const addSpy = vi.spyOn(doc, 'addEventListener');
      installCompareCorrelationDelegates(doc);
      installCategoryRendererDelegates(doc);

      const scrollCalls = addSpy.mock.calls.filter(([type]) => type === 'scroll');
      expect(scrollCalls).toHaveLength(1);

      doc.body.innerHTML = '<div class="gb-table-shell"><div class="compare-table-wrapper" data-gb-table-scroll-sync></div></div>';
      const shell = doc.querySelector<HTMLElement>('.gb-table-shell')!;
      const scroller = doc.querySelector<HTMLElement>('[data-gb-table-scroll-sync]')!;
      Object.defineProperty(scroller, 'scrollLeft', { value: 142, configurable: true });
      scroller.dispatchEvent(new Event('scroll', { bubbles: false }));
      expect(shell.style.getPropertyValue('--gb-table-scroll-x')).toBe('142px');
    });
  });

  // ── P2-9 ──
  describe('P2-9: same-date null/non-finite entries do not trigger false conflict', () => {
    it('ignores null and non-finite same-date entries while still flagging real numeric conflicts', () => {
      const history = prepareTherapyHistory(
        { id: 't1', name: 'T1', periods: [{ start: '2026-01-01', end: null, dose: '100 mg', schedule: { mode: 'daily' } }] },
        '2026-05-01',
      );
      const marker = { name: 'Glucose', unit: 'mmol/L', values: [5.2] };
      const noConflict = prepareTherapyComparison({
        history,
        marker,
        markerKey: 'biochemistry.glucose',
        dates: ['2026-02-01'],
        entries: [
          { date: '2026-02-01', markers: { 'biochemistry.glucose': 5.2 } },
          { date: '2026-02-01', markers: { 'biochemistry.glucose': null } },
          { date: '2026-02-01', markers: { 'biochemistry.glucose': Number.NaN } },
        ],
      });
      expect(noConflict.rows[0]!.conflict).toBe(false);
      expect(noConflict.rows[0]!.reason).toBe('');
      expect(noConflict.n).toBe(1);

      const realConflict = prepareTherapyComparison({
        history,
        marker,
        markerKey: 'biochemistry.glucose',
        dates: ['2026-02-01'],
        entries: [
          { date: '2026-02-01', markers: { 'biochemistry.glucose': 5.2 } },
          { date: '2026-02-01', markers: { 'biochemistry.glucose': 6.1 } },
        ],
      });
      expect(realConflict.rows[0]!.conflict).toBe(true);
      expect(realConflict.rows[0]!.reason).toBe('Conflicting results on the same date');
    });
  });

  // ── P3-10 & P3-13 ──
  describe('P3-10 & P3-13: Compare Dates disambiguated same-month headers, singlePoint & non-finite guards', () => {
    it('disambiguates same-month headers and skips marker.singlePoint and non-finite values in both default and legacy paths', () => {
      const data = {
        dates: ['2026-01-05', '2026-01-20'],
        dateLabels: ['Jan 2026', 'Jan 2026'],
        categories: {
          biochemistry: {
            label: 'Biochemistry',
            markers: {
              glucose: { name: 'Glucose', unit: 'mmol/L', values: [5.0, 5.5], refMin: 3.9, refMax: 5.6 },
              single: { name: 'Moved Single', unit: '%', singlePoint: true, values: [12, 13] },
              nanOnly: { name: 'NaN Only', unit: 'u', values: [Number.NaN, Number.POSITIVE_INFINITY] },
              partialNonFinite: { name: 'Partial Finite', unit: 'u', values: [Number.NaN, 10] },
            },
          },
        },
      };

      const checkHtml = (html: string) => {
        expect(html).toContain('Jan 5, 2026');
        expect(html).toContain('Jan 20, 2026');
        expect(html).toContain('Glucose');
        expect(html).not.toContain('Moved Single');
        expect(html).not.toContain('NaN Only');
        expect(html).toContain('Partial Finite');
        expect(html).not.toContain('NaN');
        expect(html).not.toContain('Infinity');
      };

      const prev = configureCompareCorrelationViews({
        renderTableColgroup: null,
        renderScrollableTableShell: null,
        renderCategoryGlyph: null,
      });
      try {
        checkHtml(String(renderCompareTable(data as never, 0, 1)));
        configureCompareCorrelationViews({
          renderTableColgroup: () => '',
          renderScrollableTableShell: (_k: unknown, _w: unknown, _t: unknown, _c: unknown, head: unknown, body: unknown) => `<table>${head}${body}</table>`,
          renderCategoryGlyph: (_k: unknown, label: unknown) => label,
        });
        checkHtml(String(renderCompareTable(data as never, 0, 1)));
      } finally {
        configureCompareCorrelationViews(prev);
      }
    });
  });

  // ── P3-12 ──
  describe('P3-12: rangePreset === all ignores stale start/end', () => {
    it('returns all dates and empty range bounds when rangePreset is all', () => {
      const selection = prepareCorrelationSelection(
        {
          dates: ['2025-01-01', '2026-01-01', '2026-04-01'],
          categories: { test: { markers: { a: { name: 'A', unit: 'u', values: [1, 2, 3] } } } },
        },
        {},
        ['test.a'],
        [],
        0,
        { rangePreset: 'all', start: '2026-01-01', end: '2026-02-01' },
      );
      expect(selection.range).toEqual({ start: '', end: '' });
      expect(selection.markers[0]!.rows.map(r => r.date)).toEqual(['2025-01-01', '2026-01-01', '2026-04-01']);
    });
  });

  // ── P3-14 ──
  describe('P3-14: intermittent segment coalescing and cut/segment caps', () => {
    it('coalesces adjacent identical intermittent days and caps >365 segments and total multi-period cuts', () => {
      const weekdays = prepareTherapyHistory(
        { periods: [{ start: '2026-01-05', end: null, dose: '500 mg', schedule: { mode: 'selected-days', daysOfWeek: [1, 2, 3, 4, 5] } }] },
        '2026-12-31',
      );
      const twoWeeks = therapySegments(weekdays, '2026-01-05', '2026-01-18');
      // 2 weeks of Mon-Fri on / Sat-Sun off -> 4 coalesced segments (not 14!)
      expect(twoWeeks).toHaveLength(4);
      expect(twoWeeks.map(s => [s.start, s.end, s.value])).toEqual([
        [correlationDay('2026-01-05'), correlationDay('2026-01-10'), 500],
        [correlationDay('2026-01-10'), correlationDay('2026-01-12'), 0],
        [correlationDay('2026-01-12'), correlationDay('2026-01-17'), 500],
        [correlationDay('2026-01-17'), correlationDay('2026-01-19'), 0],
      ]);

      // Every-other-day over 2 years (>365 coalesced segments) falls back to single summary segment
      const eod = prepareTherapyHistory(
        { periods: [{ start: '2024-01-01', end: null, dose: '500 mg', schedule: { mode: 'interval', intervalDays: 2 } }] },
        '2026-12-31',
      );
      const twoYears = therapySegments(eod, '2024-01-01', '2026-01-01');
      expect(twoYears).toHaveLength(1);
      expect(twoYears[0]!.label).toContain('shorter date range');
      expect((twoYears[0] as { truncated?: boolean }).truncated).toBe(true);

      // Timeline notice shows the shorter-range message instead of claiming doses are missing or asking to review dates
      const eodRecord = {
        id: 'eod-1',
        name: 'Every Other Day Mag',
        periods: [{ start: '2024-01-01', end: '2026-01-01', dose: '500 mg', schedule: { mode: 'interval', intervalDays: 2 } }],
      };
      const selection = prepareCorrelationSelection(
        {
          dates: ['2024-01-01', '2026-01-01'],
          categories: { test: { markers: { m: { name: 'M', unit: 'u', values: [1, 2] } } } },
        },
        { supplements: [eodRecord], entries: [] },
        ['test.m'],
        ['eod-1'],
      );
      const container = document.createElement('div');
      document.body.appendChild(container);
      renderCorrelationWorkspace(selection as never, container, () => {});
      const noticeText = container.querySelector('.corr-dose-notice')?.textContent || '';
      expect(noticeText).toContain('Select a shorter date range to inspect this schedule.');
      expect(noticeText).not.toContain('no matching dose in range');
      expect(noticeText).not.toContain('Review dose dates');

      // When an intermittent history is BOTH invalid/overlapping AND exceeds the cut cap,
      // the invalid-date notice and "Review dose dates" action take priority.
      const invalidLongRecord = {
        id: 'eod-invalid',
        name: 'Overlapping EOD',
        periods: [
          { start: '2010-01-01', end: '2026-01-01', dose: '500 mg', schedule: { mode: 'interval', intervalDays: 2 } },
          { start: '2011-01-01', end: '2026-01-01', dose: '500 mg', schedule: { mode: 'interval', intervalDays: 2 } },
        ],
      };
      const invalidSelection = prepareCorrelationSelection(
        {
          dates: ['2010-01-01', '2026-01-01'],
          categories: { test: { markers: { m: { name: 'M', unit: 'u', values: [1, 2] } } } },
        },
        { supplements: [invalidLongRecord], entries: [] },
        ['test.m'],
        ['eod-invalid'],
      );
      const invalidHistory = prepareTherapyHistory(invalidLongRecord, '2026-01-01');
      expect(invalidHistory.invalid).toBe(true);
      const invalidSegments = therapySegments(invalidHistory, '2010-01-01', '2026-01-01');
      expect((invalidSegments[0] as { truncated?: boolean } | undefined)?.truncated).toBe(true);
      const invalidContainer = document.createElement('div');
      document.body.appendChild(invalidContainer);
      renderCorrelationWorkspace(invalidSelection as never, invalidContainer, () => {});
      const invalidNotice = invalidContainer.querySelector('.corr-dose-notice')?.textContent || '';
      expect(invalidNotice).toContain('Usage dates overlap or are invalid.');
      expect(invalidNotice).toContain('Review dose dates');
      expect(invalidNotice).not.toContain('Select a shorter date range');

      // Multiple intermittent periods whose combined cuts exceed MAX_INTERMITTENT_CUTS fall back cleanly
      const manyPeriods = prepareTherapyHistory(
        {
          periods: Array.from({ length: 12 }, (_, i) => ({
            start: `${2000 + i * 2}-01-01`,
            end: `${2001 + i * 2}-12-31`,
            dose: '500 mg',
            schedule: { mode: 'interval', intervalDays: 30 },
          })),
        },
        '2026-12-31',
      );
      const capped = therapySegments(manyPeriods, '2000-01-01', '2025-12-31');
      expect(capped).toHaveLength(1);
      expect(capped[0]!.label).toContain('shorter date range');
      expect((capped[0] as { truncated?: boolean }).truncated).toBe(true);
    });
  });

  // ── P3-15 ──
  describe('P3-15: minor therapy display accuracies', () => {
    it('does not show Confirm dose dates when history is invalid', () => {
      const invalidTherapy = {
        id: 'inv-1',
        name: 'Invalid Overlap',
        timesPerDay: 1,
        ingredients: [{ name: 'TMG', amountValue: 500, amountUnit: 'mg' }],
        periods: [
          { start: '2026-01-01', end: '2026-02-15' },
          { start: '2026-02-01', end: null },
        ],
      };
      const selection = prepareCorrelationSelection(
        {
          dates: ['2026-01-15', '2026-02-10'],
          categories: { test: { markers: { m: { name: 'M', unit: 'u', values: [1, 2] } } } },
        },
        { supplements: [invalidTherapy], entries: [] },
        ['test.m'],
        ['inv-1'],
      );
      const container = document.createElement('div');
      document.body.appendChild(container);
      renderCorrelationWorkspace(selection as never, container, () => {});
      const detailText = container.querySelector('#corr-pair-detail')!.textContent || '';
      expect(detailText).toContain('Coefficient unavailable');
      expect(detailText).not.toContain('Confirm dose dates to match lab results.');
    });

    it('preserves ingredient on paused/stopped and scheduled-off 0-dose rows', () => {
      const history = prepareTherapyHistory(
        {
          id: 'tmg-1',
          name: 'TMG',
          periods: [
            {
              start: '2026-01-05',
              end: '2026-01-15',
              schedule: { mode: 'selected-days', daysOfWeek: [1] },
              ingredientDoses: [{ ingredient: 'TMG', value: 500, unit: 'mg', basis: 'day', source: 'ingredient' }],
            },
          ],
        },
        '2026-02-01',
        'TMG',
      );
      expect(therapyExposure(history, '2026-01-06')).toMatchObject({ value: 0, status: 'scheduled-off', ingredient: 'TMG' });
      expect(therapyExposure(history, '2026-01-20')).toMatchObject({ value: 0, status: 'paused', ingredient: 'TMG' });

      const comp = prepareTherapyComparison({
        history,
        marker: { name: 'Homocysteine', unit: 'umol/L', values: [10, 12, 14] },
        markerKey: 'test.hcy',
        dates: ['2026-01-05', '2026-01-06', '2026-01-20'],
      });
      const zeroGroup = comp.groups.find(g => g.dose === 0);
      expect(zeroGroup?.ingredient).toBe('TMG');
    });

    it('uses Unnamed item fallback in projectCorrelationTherapyChip', () => {
      const chip = projectCorrelationTherapyChip({ id: 'blank', name: '' } as never, 'blank');
      expect(chip).toEqual({ kind: 'therapy', label: 'Unnamed item', ariaLabel: 'Unnamed item', key: 'blank' });
    });
  });
});
