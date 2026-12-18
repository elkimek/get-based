// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../js/health-data-loader.js', () => ({ createLineChart: () => {}, ensureChartJs: async () => {}, formatChartTickValue: (v: unknown) => String(v) }));
vi.mock('../js/chart-card-recs.js', () => ({ loadChartCardRecs: () => Promise.resolve() }));

import { showCategory, switchView } from '../js/category-page-view.js';
import { state } from '../js/state.js';
import { createDefaultProfileData } from '../js/profile.js';
import { invalidateActiveDataCache } from '../js/data.js';

const previousCategoryView = state.categoryView;

afterEach(() => {
  state.categoryView = previousCategoryView;
  document.body.replaceChildren();
});

describe('Category page DOM lifecycle guards', () => {
  it('does not partially switch views after the view container is removed', () => {
    const button = document.createElement('button');

    expect(() => switchView('table', 'biochemistry', button)).not.toThrow();
    expect(state.categoryView).toBe(previousCategoryView);
    expect(button.classList.contains('active')).toBe(false);
  });

  it('does not prepare category data after the main container is removed', () => {
    const unusableData = {};

    expect(() => showCategory('biochemistry', unusableData)).not.toThrow();
  });
});


describe('Category tab selection preserves foreign native controls', () => {
  it('keeps Layers keyboard reachable across repeated chart, table and heatmap switches', () => {
    const imported = state.importedData;
    const charts = state.chartInstances;
    const seed = createDefaultProfileData();
    state.importedData = seed;
    state.chartInstances = {};
    invalidateActiveDataCache();
    document.body.innerHTML = `<div class="view-toggle" role="tablist">
      <button class="view-btn active" role="tab" aria-selected="true" tabindex="0">Charts</button>
      <button class="view-btn" role="tab" aria-selected="false" tabindex="-1">Table</button>
      <button class="view-btn" role="tab" aria-selected="false" tabindex="-1">Heatmap</button>
    </div>
    <button class="view-btn chart-layers-trigger" type="button" aria-haspopup="true" aria-expanded="false" aria-controls="chart-layers-dropdown" data-lab-data-action="toggle-chart-layers">Layers ▾</button>
    <button class="view-btn active" type="button" aria-label="Foreign control">Foreign</button>
    <div id="view-content"></div>`;
    const tabs = [...document.querySelectorAll<HTMLElement>('.view-toggle [role="tab"]')];
    const layers = document.querySelector<HTMLButtonElement>('.chart-layers-trigger')!;
    const foreign = document.querySelector<HTMLButtonElement>('[aria-label="Foreign control"]')!;
    const attributes = (element:Element) => [...element.attributes].map(attribute => [attribute.name, attribute.value]);
    const layersBefore = attributes(layers), foreignBefore = attributes(foreign);
    try {
      for (const view of ['charts', 'table', 'heatmap', 'charts', 'charts', 'table', 'charts'] as const) {
        const selected = ['charts', 'table', 'heatmap'].indexOf(view);
        switchView(view, 'biochemistry', tabs[selected]!);
        expect(state.categoryView).toBe(view);
        expect(tabs.map(tab => [tab.classList.contains('active'), tab.getAttribute('aria-selected'), tab.getAttribute('tabindex')]))
          .toEqual(tabs.map((_, index) => index === selected ? [true, 'true', '0'] : [false, 'false', '-1']));
        expect(attributes(layers)).toEqual(layersBefore);
        expect(layers.tagName).toBe('BUTTON');
        expect(layers.type).toBe('button');
        expect(layers.getAttribute('aria-selected')).toBeNull();
        expect(layers.getAttribute('tabindex')).toBeNull();
        expect(layers.tabIndex).toBe(0);
        expect(attributes(foreign)).toEqual(foreignBefore);
        expect(state.importedData).toEqual(seed);
      }
    } finally {
      state.importedData = imported;
      state.chartInstances = charts;
      invalidateActiveDataCache();
    }
  });
});

describe('Calculated Ratios subgroup sections and filter pills', () => {
  it('groups Calculated Ratios by domain, filters Charts/Table/Heatmap, and omits male-hidden P4:E2', () => {
    const imported = state.importedData;
    const charts = state.chartInstances;
    const prevSex = state.profileSex;
    const prevDob = state.profileDob;
    const prevDateRange = state.dateRangeFilter;
    const seed = createDefaultProfileData();
    seed.entries = [{
      date: '2026-06-01',
      context: { sampleTime: '08:30' },
      markers: {
        'hormones.testosterone': 20,
        'hormones.estradiol': 110,
        'hormones.progesterone': 0.3,
        'hormones.lh': 4.0,
        'hormones.fsh': 4.5,
        'lipids.triglycerides': 1.0,
        'lipids.hdl': 1.5,
        'differential.neutrophils': 3.5,
        'differential.lymphocytes': 2.0,
        'differential.monocytes': 0.5,
      },
    }];
    state.importedData = seed;
    state.profileSex = 'male';
    state.profileDob = '1990-01-01';
    state.dateRangeFilter = 'all';
    state.categoryView = 'charts';
    state.chartInstances = {};
    invalidateActiveDataCache();
    document.body.innerHTML = '<main id="main-content"></main>';
    try {
      showCategory('calculatedRatios');
      // Male profile should not render P4:E2 card or "No data yet" gap chip
      expect(document.querySelector('[data-marker-detail-id="calculatedRatios_progesteroneEstradiolRatio"]')).toBeNull();
      // Subgroup filter buttons & labeled chart sections appear (all buttons stay in Tab order)
      const tabs = [...document.querySelectorAll<HTMLButtonElement>('[data-category-page-action="filter-group"]')];
      expect(tabs.map(t => t.dataset.categoryPageGroup)).toEqual(['all', 'endocrine', 'metabolic', 'immune']);
      expect(tabs[0]!.getAttribute('aria-pressed')).toBe('true');
      expect(tabs.every(t => t.getAttribute('tabindex') === null)).toBe(true);
      const sections = [...document.querySelectorAll<HTMLElement>('[data-category-subgroup]')];
      expect(sections.map(s => s.dataset.categorySubgroup)).toEqual(['endocrine', 'metabolic', 'immune']);

      // Clicking Hormones & Endocrine filters charts to only endocrine ratios and preserves focus
      tabs.find(t => t.dataset.categoryPageGroup === 'endocrine')!.click();
      expect(document.activeElement?.getAttribute('data-category-page-group')).toBe('endocrine');
      expect(document.activeElement?.getAttribute('aria-pressed')).toBe('true');
      expect(document.querySelectorAll('[data-category-subgroup]').length).toBe(0);
      expect(document.querySelector('[data-marker-detail-id="calculatedRatios_testosteroneEstradiolRatio"]')).not.toBeNull();
      expect(document.querySelector('[data-marker-detail-id="calculatedRatios_tgHdlRatio"]')).toBeNull();

      // Switching to Table preserves the active subgroup filter
      const tableTab = document.querySelector<HTMLButtonElement>('[data-category-page-view="table"]')!;
      switchView('table', 'calculatedRatios', tableTab);
      expect(document.querySelector('[data-marker-detail-id="calculatedRatios_testosteroneEstradiolRatio"]')).not.toBeNull();
      expect(document.querySelector('[data-marker-detail-id="calculatedRatios_tgHdlRatio"]')).toBeNull();

      // Reset filter back to All for test hygiene
      document.querySelector<HTMLButtonElement>('[data-category-page-group="all"]')!.click();
      expect(document.querySelector('[data-marker-detail-id="calculatedRatios_tgHdlRatio"]')).not.toBeNull();
    } finally {
      state.importedData = imported;
      state.chartInstances = charts;
      state.profileSex = prevSex;
      state.profileDob = prevDob;
      state.dateRangeFilter = prevDateRange;
      invalidateActiveDataCache();
    }
  });
});
