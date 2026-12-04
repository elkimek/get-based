// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { state } from '../js/state.js';
import { getActiveData, invalidateActiveDataCache } from '../js/data.js';
import { formatValue, getStatus } from '../js/utils.js';
import {
  convertCanonicalToInputUnit,
  convertUnitInputToCanonical,
} from '../js/unit-profiles.js';
import { normalizeToSI } from '../js/schema.js';
import { annotateImportedRatioUnitConventions } from '../js/pdf-import-ratio-units.js';
import {
  buildReportDataSnapshot,
  buildReportSampleResults,
  formatReportDataForAgent,
} from '../js/export-report-data.js';
import { buildReportHTML } from '../js/export-report-html.js';
import { renderConciseReportBody } from '../js/export-report-summary-html.js';
import {
  normalizePortableLabDate,
  recordRestoredLabPanelState,
} from '../js/lab-entry-restore.js';
import {
  filterRemovedLabPanels,
  recordLabPanelState,
} from '../js/lab-panel-deletions.js';
import {
  mergeLabEntry,
  preserveFreshLocalLabEntries,
} from '../js/data-merge-lab-entries.js';
import {
  markLabEntryMarkerDeleted,
  renameLabEntryMarker,
} from '../js/lab-entry.js';
import {
  projectCategoryFattyAcids,
  projectCategoryHeatmap,
  projectCategoryTable,
  renderFattyAcidsCharts,
} from '../js/category-view-renderers.js';
import {
  configureCompareCorrelationViews,
  renderCompareTable,
  showCorrelations,
  applyCorrelationPreset,
} from '../js/compare-correlations.js';
import { prepareCorrelationSelection } from '../js/therapy-correlations.js';
import {
  detectTrendAlerts,
  getContextOptimalEnvelope,
  getContextRefEnvelope,
  getEffectiveRangeForDate,
  getKeyTrendMarkers,
  getPhaseRefEnvelope,
} from '../js/marker-analysis.js';
import {
  createLineChart,
  noteAnnotationPlugin,
  supplementBarPlugin,
} from '../js/charts.js';
import { loadMarkerDetailStylesheet } from '../js/marker-detail-runtime.js';
import { getMarkerStorageDotKey, setMarkerPlacement } from '../js/marker-placement.js';
import { openManualEntryForm } from '../js/marker-detail-manual-entry.js';
import {
  configureMarkerDetailEditing,
  editRefRange,
  saveManualEntry,
  saveRefRange,
} from '../js/marker-detail-editing.js';
import { showDetailModal } from '../js/marker-detail-modal-impl.js';
import { buildLabContext } from '../js/lab-context-assembly.js';

function setTestChartRuntime(ctor: unknown) {
  const win = window as unknown as { Chart?: unknown; __labChartDateAdapterLoaded?: boolean };
  if (ctor == null) {
    delete win.Chart;
    delete win.__labChartDateAdapterLoaded;
  } else {
    (ctor as { register?: unknown }).register ??= vi.fn();
    win.Chart = ctor;
    win.__labChartDateAdapterLoaded = true;
  }
}

async function primeMarkerDetailStylesheet() {
  const pending = loadMarkerDetailStylesheet();
  const link = document.querySelector('link[data-marker-detail-stylesheet]');
  if (link) link.dispatchEvent(new Event('load'));
  await pending;
}

describe('Labs, Biomarkers, Calculated Ratios & Charts audit regressions', () => {
  const savedState = {
    importedData: state.importedData,
    profileSex: state.profileSex,
    profileDob: state.profileDob,
    unitSystem: state.unitSystem,
    rangeMode: state.rangeMode,
    dateRangeFilter: state.dateRangeFilter,
    showAltUnits: state.showAltUnits,
    noteOverlayMode: state.noteOverlayMode,
    suppOverlayMode: state.suppOverlayMode,
    phaseOverlayMode: state.phaseOverlayMode,
    selectedCorrelationMarkers: [...state.selectedCorrelationMarkers],
    selectedCorrelationSupplements: [...state.selectedCorrelationSupplements],
    chartInstances: { ...state.chartInstances },
    markerRegistry: { ...state.markerRegistry },
  };

  beforeEach(() => {
    state.importedData = { entries: [] } as never;
    state.profileSex = 'male';
    state.profileDob = '1980-06-15';
    state.unitSystem = 'EU';
    state.rangeMode = 'optimal';
    state.dateRangeFilter = 'all';
    state.showAltUnits = false;
    state.noteOverlayMode = 'on';
    state.suppOverlayMode = 'on';
    state.phaseOverlayMode = 'on';
    state.selectedCorrelationMarkers = [];
    state.selectedCorrelationSupplements = [];
    state.chartInstances = {};
    state.markerRegistry = {};
    invalidateActiveDataCache();
    document.body.innerHTML = '';
  });

  afterEach(() => {
    state.importedData = savedState.importedData;
    state.profileSex = savedState.profileSex;
    state.profileDob = savedState.profileDob;
    state.unitSystem = savedState.unitSystem;
    state.rangeMode = savedState.rangeMode;
    state.dateRangeFilter = savedState.dateRangeFilter;
    state.showAltUnits = savedState.showAltUnits;
    state.noteOverlayMode = savedState.noteOverlayMode;
    state.suppOverlayMode = savedState.suppOverlayMode;
    state.phaseOverlayMode = savedState.phaseOverlayMode;
    state.selectedCorrelationMarkers = [...savedState.selectedCorrelationMarkers];
    state.selectedCorrelationSupplements = [...savedState.selectedCorrelationSupplements];
    state.chartInstances = { ...savedState.chartInstances };
    state.markerRegistry = { ...savedState.markerRegistry };
    setTestChartRuntime(null);
    invalidateActiveDataCache();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  // ── P0 #1 ──
  it('P0-1: omits private markerNotes and markerValueNotes from exports when notes section is excluded', () => {
    const baseInput = {
      data: {
        dates: ['2026-08-10'],
        categories: {
          biochemistry: {
            label: 'Biochemistry',
            markers: {
              glucose: {
                storageDotKey: 'biochemistry.glucose',
                name: 'Glucose',
                unit: 'mmol/l',
                refMin: 4.1,
                refMax: 5.6,
                values: [6.8],
              },
            },
          },
        },
      },
      profile: { id: 'p1', name: 'Alex' },
      importedData: {
        entries: [{ date: '2026-08-10', markers: { 'biochemistry.glucose': 6.8 } }],
        notes: [{ date: '2026-08-10', text: 'General private note' }],
        markerNotes: { 'biochemistry.glucose': 'Secret marker note' },
        markerValueNotes: { 'biochemistry.glucose:2026-08-10': 'Secret draw note' },
      },
      rangeMode: 'reference',
      unitSystem: 'EU',
      generatedAt: '2026-08-20T10:00:00.000Z',
    };

    const excluded = buildReportDataSnapshot({
      ...baseInput,
      reportOptions: { preset: 'personal', sections: ['flagged', 'categories', 'summary'] },
    });
    const mExcluded = excluded.labs!.categories[0]!.markers[0]!;
    expect(mExcluded.note).toBeNull();
    expect(mExcluded.latestResult.note).toBeNull();
    expect(excluded.labs!.flags[0]!.note).toBeNull();
    const agentExcluded = formatReportDataForAgent(excluded);
    expect(agentExcluded).not.toContain('Secret marker note');
    expect(agentExcluded).not.toContain('Secret draw note');
    const htmlDetailedExcluded = buildReportHTML('Alex', 'Male', baseInput.data as never, [], [], [], [], {
      detailed: true,
      sections: ['flagged', 'categories', 'summary'],
      reportData: excluded as never,
    });
    expect(htmlDetailedExcluded).not.toContain('Secret marker note');
    expect(htmlDetailedExcluded).not.toContain('Secret draw note');
    const htmlConciseExcluded = renderConciseReportBody(excluded, {
      sections: ['flagged', 'categories', 'summary'],
      presetLabel: 'Lab results only',
    }, []);
    expect(htmlConciseExcluded).not.toContain('Secret marker note');
    expect(htmlConciseExcluded).not.toContain('Secret draw note');

    const included = buildReportDataSnapshot({
      ...baseInput,
      reportOptions: { preset: 'full', sections: ['flagged', 'categories', 'summary', 'notes'] },
    });
    expect(included.labs!.categories[0]!.markers[0]!.note).toBe('Secret marker note');
    expect(included.labs!.categories[0]!.markers[0]!.latestResult.note).toBe('Secret draw note');
    expect(formatReportDataForAgent(included)).toContain('Secret marker note');
  });

  // ── P0 #2 ──
  it('P0-2: converts unitless converted ratios (tgHdlRatio, ft3ft4Ratio) in US mode without double-conversion', () => {
    // US display TG/HDL = 2.2904 corresponds to SI 1.0
    const canonicalTgHdl = convertUnitInputToCanonical('calculatedRatios.tgHdlRatio', 2.2904, '', 'US', null);
    expect(canonicalTgHdl).toBeCloseTo(1.0, 3);
    const backToUsTgHdl = convertCanonicalToInputUnit('calculatedRatios.tgHdlRatio', 1.0, '', 'US', null);
    expect(backToUsTgHdl).toBeCloseTo(2.2904, 3);

    // US display FT3/FT4 = 8.3833 * 0.3 = 2.515 corresponds to SI 0.3
    const canonicalFt3Ft4 = convertUnitInputToCanonical('calculatedRatios.ft3ft4Ratio', 2.515, '', 'US', null);
    expect(canonicalFt3Ft4).toBeCloseTo(0.3, 3);
    const backToUsFt3Ft4 = convertCanonicalToInputUnit('calculatedRatios.ft3ft4Ratio', 0.3, '', 'US', null);
    expect(backToUsFt3Ft4).toBeCloseTo(2.515, 3);

    // EU mode stays identity for empty unit
    expect(convertUnitInputToCanonical('calculatedRatios.tgHdlRatio', 1.5, '', 'EU', null)).toBe(1.5);
    expect(convertCanonicalToInputUnit('calculatedRatios.tgHdlRatio', 1.5, '', 'EU', null)).toBe(1.5);
    // Unit-bearing marker with empty unit stays identity
    expect(convertUnitInputToCanonical('biochemistry.glucose', 5.0, '', 'US', null)).toBe(5.0);
  });

  // ── P0 #3 ──
  it('P0-3: restoring a portable lab entry clears labPanelTombstones so split panels survive sync', () => {
    const panelA = { date: '2026-05-01', panelId: 'morning_panel', updatedAt: 1000, markers: { 'biochemistry.glucose': 5.1 } };
    const panelB = { date: '2026-05-01', panelId: 'evening_panel', updatedAt: 1000, markers: { 'biochemistry.glucose': 6.4 } };
    const localData: Record<string, unknown> = { entries: [panelB], labPanelTombstones: {} };
    recordLabPanelState(localData as never, panelA, true, 2000);
    expect(filterRemovedLabPanels([panelA, panelB], localData.labPanelTombstones)).toHaveLength(1);

    // Simulate portable restore of deleted split panelA
    recordRestoredLabPanelState(localData as never, panelA, 3000);
    localData.entries = [panelA, panelB];
    expect(filterRemovedLabPanels([panelA, panelB], localData.labPanelTombstones)).toHaveLength(2);

    // Survives preserveFreshLocalLabEntries against a merged snapshot holding the older delete tombstone
    const merged: Record<string, unknown> = {
      entries: [panelB],
      labPanelTombstones: { 'morning_panel.2026-05-01': { deletedAt: 2000, restoredAt: 0, updatedAt: 2000 } },
    };
    const now = Date.now();
    const freshLocal = {
      entries: [{ ...panelA, updatedAt: now }, panelB],
      labPanelTombstones: localData.labPanelTombstones,
    };
    preserveFreshLocalLabEntries(merged as never, freshLocal as never, now);
    expect((merged.entries as Array<{ panelId?: string }>).map(e => e.panelId)).toContain('morning_panel');
  });

  // ── P1 #4 ──
  it('P1-4: renders unrated and suppressed biomarkers as unrated instead of normal across Table, Heatmap, Fatty Acids, and Compare Dates', () => {
    state.rangeMode = 'optimal';
    const cat = {
      label: 'Ratios',
      markers: {
        unrated: { name: 'Suppressed Marker', unit: '', refMin: null, refMax: null, values: [8.4, 9.1] },
      },
    };
    const table = projectCategoryTable(cat as never, ['Jan 2026', 'Feb 2026'], 'ratios', ['2026-01-01', '2026-02-01']);
    expect(table.kind).toBe('data');
    if (table.kind === 'data') {
      expect(table.rows[0]!.values.map(v => v.status)).toEqual(['unrated', 'unrated']);
    }

    const heatmap = projectCategoryHeatmap(cat as never, ['Jan 2026', 'Feb 2026'], 'ratios');
    expect(heatmap.kind).toBe('heatmap');
    if (heatmap.kind === 'heatmap') {
      expect(heatmap.rows[0]!.values.map(v => v.status)).toEqual(['unrated', 'unrated']);
    }

    const fatty = projectCategoryFattyAcids({ singleDate: '2026-01-01', markers: { unrated: { name: 'Unrated FA', unit: '%', refMin: null, refMax: null, values: [2.1] } } } as never, 'fatty');
    expect(fatty!.cards[0]!.status).toBe('unrated');

    const compareData = {
      dates: ['2026-01-01', '2026-02-01'],
      dateLabels: ['Jan 2026', 'Feb 2026'],
      categories: { ratios: cat },
    };
    const compareHtml = String(renderCompareTable(compareData as never, 0, 1));
    expect(compareHtml).toContain('val-unrated');
    expect(compareHtml).not.toContain('val-normal');

    const prevDeps = configureCompareCorrelationViews({ renderCategoryGlyph: () => 'R' });
    try {
      const legacyHtml = String(renderCompareTable(compareData as never, 0, 1));
      expect(legacyHtml).toContain('val-unrated');
      expect(legacyHtml).not.toContain('val-normal');
    } finally {
      configureCompareCorrelationViews(prevDeps);
    }
  });

  // ── P1 #5 ──
  it('P1-5: suppresses FIB-4 in Optimal and Both modes during acute illness and under age 35 (including age >= 65)', () => {
    state.profileDob = '1950-01-01'; // age 76 in 2026
    state.importedData.entries = [{
      date: '2026-03-01',
      context: { acuteIllness: true },
      markers: { 'biochemistry.ast': 0.8, 'biochemistry.alt': 0.6, 'hematology.platelets': 220 },
    }];
    invalidateActiveDataCache();
    const fib4 = getActiveData().categories.calculatedRatios!.markers.fib4Index!;
    for (const mode of ['reference', 'optimal', 'both'] as const) {
      const range = getEffectiveRangeForDate(fib4, 0, mode);
      expect(range).toEqual({ min: null, max: null });
    }
    expect(fib4.contextOptimalRangeLabels?.[0]).toBe('Not validated in acute illness');

    state.profileDob = '2000-01-01'; // age 26 in 2026
    state.importedData.entries = [{
      date: '2026-03-01',
      markers: { 'biochemistry.ast': 0.5, 'biochemistry.alt': 0.5, 'hematology.platelets': 250 },
    }];
    invalidateActiveDataCache();
    const youngFib4 = getActiveData().categories.calculatedRatios!.markers.fib4Index!;
    expect(getEffectiveRangeForDate(youngFib4, 0, 'optimal')).toEqual({ min: null, max: null });
    expect(getEffectiveRangeForDate(youngFib4, 0, 'both')).toEqual({ min: null, max: null });
  });

  // ── P1 #6 ──
  it('P1-6: preserves one-sided contextual envelopes and aligns Optimal-mode chart refBand with optimal bounds', () => {
    expect(getContextRefEnvelope({ contextRefRanges: [{ min: null, max: 0.21 }, { min: null, max: 0.15 }] } as never))
      .toEqual({ min: null, max: 0.21 });
    expect(getContextOptimalEnvelope({ contextOptimalRanges: [{ min: 5, max: null }] } as never))
      .toEqual({ min: 5, max: null });
    expect(getPhaseRefEnvelope({ phaseRefRanges: [{ min: null, max: 10 }] } as never))
      .toEqual({ min: null, max: 10 });

    const configs: Array<{ options: { plugins: { refBand?: { refMin: number | null; refMax: number | null } } } }> = [];
    const FakeChart = function (this: Record<string, unknown>, _ctx: unknown, cfg: unknown) {
      configs.push(cfg as never);
      this.destroy = vi.fn();
    } as unknown as new (...args: unknown[]) => unknown;
    setTestChartRuntime(FakeChart as never);

    document.body.innerHTML = '<canvas id="chart-test_nlr"></canvas>';
    state.rangeMode = 'optimal';
    createLineChart('test_nlr', {
      name: 'NLR',
      unit: '',
      refMin: 0.8,
      refMax: 3.44,
      optimalMin: 0.7,
      optimalMax: 2.0,
      contextRefRanges: [{ min: 0.8, max: 3.44 }],
      values: [1.5],
    } as never, ['Jan 2026'], ['2026-01-15']);
    expect(configs[0]!.options.plugins.refBand).toEqual({ refMin: 0.7, refMax: 2.0 });
  });

  // ── P1 #7 & #8 ──
  it('P1-7 & P1-8: handles unit-sensitive calculated ratios canonically, converts known ratio units, and restores female TyG optimalMax', () => {
    // Same-collection inputs recompute canonically over mismatched reported values
    state.profileSex = 'female';
    state.importedData.refOverrides = {
      'calculatedRatios.tygIndex': { optimalMin: null, optimalMax: 4.5, optimalSource: 'import' },
    };
    state.importedData.entries = [
      {
        date: '2026-01-10',
        context: { fasting: true },
        markers: {
          'biochemistry.urea': 5.0,
          'biochemistry.creatinine': 90,
          'calculatedRatios.bunCreatRatio': 55.6, // molar mmol/mmol reported directly
          'proteins.hsCRP': 1.5,
          'lipids.hdl': 1.5,
          'calculatedRatios.crpHdlRatio': 1.0, // mg/L per mmol/L
          'lipids.triglycerides': 1.5,
          'calculatedRatios.atherogenicIndexPlasma': 0.36, // conventional US AIP
          'biochemistry.glucose': 5.5,
          'calculatedRatios.tygIndex': 4.4,
        },
      },
      {
        date: '2026-02-10',
        markers: {
          'calculatedRatios.bunCreatRatio': 55.6,
          'calculatedRatios.crpHdlRatio': 1.0,
          'calculatedRatios.atherogenicIndexPlasma': 0.36,
        },
      },
    ];
    invalidateActiveDataCache();
    const cr = getActiveData().categories.calculatedRatios!.markers;
    // Draw 0 recomputed canonically
    expect(cr.bunCreatRatio!.values[0]).toBe(13.8);
    expect(cr.crpHdlRatio!.values[0]).toBe(0.0259);
    expect(cr.atherogenicIndexPlasma!.values[0]).toBe(0);
    // Draw 1 report-only: visible, but app guidance suppressed
    expect(cr.bunCreatRatio!.values[1]).toBe(55.6);
    expect(getEffectiveRangeForDate(cr.bunCreatRatio!, 1, 'reference')).toEqual({ min: null, max: null });
    expect(getEffectiveRangeForDate(cr.crpHdlRatio!, 1, 'optimal')).toEqual({ min: null, max: null });
    expect(getEffectiveRangeForDate(cr.atherogenicIndexPlasma!, 1, 'reference')).toEqual({ min: null, max: null });
    // P1-8: female TyG optimalMax restored to 8.3 (not male 8.5)
    expect(cr.tygIndex!.optimalMax).toBe(8.3);

    // Explicit ratio unit convention annotation & normalizeToSI:
    // preserve explicit conventions and avoid guessing AIP/BUN conventions from component units alone
    const importMarkers: Array<{ mappedKey: string; rawName?: string; unit: string; ratioUnitConvention?: 'conventional' | 'molar' | 'si' | 'whole-urea' }> = [
      { mappedKey: 'biochemistry.urea', unit: 'mmol/L' },
      { mappedKey: 'biochemistry.creatinine', unit: 'µmol/L' },
      { mappedKey: 'calculatedRatios.bunCreatRatio', rawName: 'Urea/Creatinine', unit: 'mmol/mmol' },
      { mappedKey: 'lipids.triglycerides', unit: 'mg/dL' },
      { mappedKey: 'lipids.hdl', unit: 'mg/dL' },
      { mappedKey: 'calculatedRatios.atherogenicIndexPlasma', unit: '' },
    ];
    annotateImportedRatioUnitConventions(importMarkers);
    expect(importMarkers[2]!.ratioUnitConvention).toBe('molar');
    expect(importMarkers[5]!.ratioUnitConvention).toBeUndefined();
    const explicitAip: Array<{ mappedKey: string; unit: string; ratioUnitConvention?: 'conventional' | 'molar' | 'si' | 'whole-urea' }> = [
      { mappedKey: 'lipids.triglycerides', unit: 'mg/dL' },
      { mappedKey: 'lipids.hdl', unit: 'mg/dL' },
      { mappedKey: 'calculatedRatios.atherogenicIndexPlasma', unit: '', ratioUnitConvention: 'si' },
    ];
    annotateImportedRatioUnitConventions(explicitAip);
    expect(explicitAip[2]!.ratioUnitConvention).toBe('si');
    expect(normalizeToSI('calculatedRatios.bunCreatRatio', 55.6, 'mmol/mmol', { unitConversionVersion: 2, ratioUnitConvention: 'molar' })).toBeCloseTo(13.77, 1);
    expect(normalizeToSI('calculatedRatios.bunCreatRatio', 30, '', { unitConversionVersion: 2, ratioUnitConvention: 'whole-urea' })).toBeCloseTo(13.99, 1);
    expect(normalizeToSI('calculatedRatios.atherogenicIndexPlasma', 0.4569, '', { unitConversionVersion: 2, ratioUnitConvention: 'conventional' })).toBeCloseTo(0.097, 3);
  });

  // ── P1 #9 ──
  it('P1-9: single-point categories display the latest-dated entry rather than last-inserted entry', () => {
    state.importedData.customMarkers = {
      'fattyAcids.omega3Index': {
        name: 'Omega-3 Index',
        unit: '%',
        refMin: 8,
        refMax: 12,
        categoryLabel: 'Fatty Acids',
        singlePoint: true,
      },
    } as never;
    state.importedData.entries = [
      { date: '2026-06-01', markers: { 'fattyAcids.omega3Index': 8.4 } },
      { date: '2024-01-15', markers: { 'fattyAcids.omega3Index': 4.2 } },
    ];
    invalidateActiveDataCache();
    const fa = getActiveData().categories.fattyAcids!;
    expect(fa.singleDate).toBe('2026-06-01');
    expect(fa.markers.omega3Index!.values).toEqual([8.4]);
  });

  // ── P1 #10 ──
  it('P1-10: handles percentage change on negative values without sign inversion and omits zero-baseline Infinity/NaN', () => {
    const negData = {
      dates: ['2026-01-01', '2026-02-01'],
      dateLabels: ['Jan 2026', 'Feb 2026'],
      categories: {
        calculatedRatios: {
          label: 'Calculated Ratios',
          markers: {
            atherogenicIndexPlasma: {
              storageDotKey: 'calculatedRatios.atherogenicIndexPlasma',
              name: 'AIP',
              unit: '',
              refMin: -0.5,
              refMax: 0.21,
              values: [-0.2, -0.1],
            },
            freeWaterDeficit: {
              storageDotKey: 'calculatedRatios.freeWaterDeficit',
              name: 'FWD',
              unit: 'L',
              refMin: -1,
              refMax: 1,
              values: [0, 1.5],
            },
          },
        },
      },
    };
    const snap = buildReportDataSnapshot({
      data: negData,
      reportOptions: { preset: 'personal', sections: ['categories', 'trends', 'summary', 'flagged'] },
      rangeMode: 'reference',
    });
    const aip = snap.labs!.categories[0]!.markers.find(m => m.key === 'atherogenicIndexPlasma')!;
    expect(aip.trend!.percentChange).toBeCloseTo(50, 5);
    expect(aip.trend!.direction).toBe('increased');
    const fwd = snap.labs!.categories[0]!.markers.find(m => m.key === 'freeWaterDeficit')!;
    expect(fwd.trend!.percentChange).toBeNull();

    const compareHtml = String(renderCompareTable(negData as never, 0, 1));
    expect(compareHtml).toContain('+50.0%');
    expect(compareHtml).not.toContain('Infinity');
    expect(compareHtml).not.toContain('NaN');

    const htmlReport = buildReportHTML('Test', 'Male', negData as never, [
      { name: 'AIP', value: '-0.8', rawValue: -0.8, unit: '', status: 'low', effectiveMin: -0.5, effectiveMax: 0.21 },
    ], [], [], [], { detailed: true, sections: ['summary', 'trends', 'flagged', 'categories'] });
    expect(htmlReport).toContain('AIP</strong> increased 50%');
    expect(htmlReport).toContain('60% beyond lower limit');
    expect(htmlReport).not.toContain('-60% beyond');

    // Detail modal with zero starting value and negative values
    document.body.innerHTML = '<div id="modal-overlay"><div id="detail-modal"></div></div>';
    state.importedData.entries = [
      { date: '2026-01-01', markers: { 'electrolytes.sodium': 140 } }, // FWD = 0
      { date: '2026-02-01', markers: { 'electrolytes.sodium': 145 } }, // FWD > 0
    ];
    invalidateActiveDataCache();
    showDetailModal('calculatedRatios_freeWaterDeficit');
    const modalText = document.getElementById('detail-modal')!.textContent || '';
    expect(modalText).not.toContain('Infinity');
    expect(modalText).not.toContain('NaN');
  });

  // ── P1 #11 ──
  it('P1-11: detectTrendAlerts requires worsening direction for sudden_high and sudden_low', () => {
    const data = {
      dates: ['2026-01-01', '2026-02-01'],
      dateLabels: ['Jan 2026', 'Feb 2026'],
      categories: {
        biochemistry: {
          label: 'Biochemistry',
          markers: {
            improvingHigh: { name: 'Improving High', refMin: 0, refMax: 100, values: [300, 150] },
            improvingLow: { name: 'Improving Low', refMin: 100, refMax: 200, values: [20, 80] },
            worseningHigh: { name: 'Worsening High', refMin: 0, refMax: 100, values: [90, 150] },
            worseningLow: { name: 'Worsening Low', refMin: 100, refMax: 200, values: [110, 50] },
          },
        },
      },
    };
    const alerts = detectTrendAlerts(data as never);
    expect(alerts.find(a => a.id === 'biochemistry_improvingHigh')).toBeUndefined();
    expect(alerts.find(a => a.id === 'biochemistry_improvingLow')).toBeUndefined();
    expect(alerts.find(a => a.id === 'biochemistry_worseningHigh')).toMatchObject({ concern: 'sudden_high', direction: 'rising' });
    expect(alerts.find(a => a.id === 'biochemistry_worseningLow')).toMatchObject({ concern: 'sudden_low', direction: 'falling' });
  });

  // ── P2 #12 ──
  it('P2-12: supports custom categories with underscores in Key Trends, Manual Entry, Detail Modal, and Save navigation', async () => {
    state.importedData = {
      customMarkers: {
        my_custom_panel_x: { name: 'Ignored' },
        'my_custom_panel.my_marker': { name: 'Custom Marker', unit: 'u', refMin: 10, refMax: 20, categoryLabel: 'My Custom Panel' },
      },
      entries: [
        { date: '2026-01-01', markers: { 'my_custom_panel.my_marker': 15 } },
        { date: '2026-02-01', markers: { 'my_custom_panel.my_marker': 30 } },
      ],
    } as never;
    delete (state.importedData.customMarkers as Record<string, unknown>).my_custom_panel_x;
    invalidateActiveDataCache();
    const data = getActiveData();
    const alerts = detectTrendAlerts(data);
    expect(alerts[0]).toMatchObject({ categoryKey: 'my_custom_panel', markerKey: 'my_marker' });
    const keyTrends = getKeyTrendMarkers(data);
    expect(keyTrends.some(t => t.cat === 'my_custom_panel' && t.key === 'my_marker')).toBe(true);
    expect(getMarkerStorageDotKey(data.categories.my_custom_panel!.markers.my_marker, 'my_custom_panel_my_marker'))
      .toBe('my_custom_panel.my_marker');

    document.body.innerHTML = '<div id="modal-overlay"><div id="detail-modal"></div></div>';
    await primeMarkerDetailStylesheet();
    await openManualEntryForm('my_custom_panel_my_marker', '2026-03-01');
    expect(document.getElementById('me-value')).not.toBeNull();

    await showDetailModal('my_custom_panel_my_marker');
    expect(document.getElementById('detail-modal')!.textContent).toContain('Custom Marker');

    // Reject placements whose rendered UI ID (${category}_${marker}) collides with another marker's UI ID
    const collisionProfile = {
      customMarkers: {
        'my.panel_glucose': { name: 'Panel Glucose', unit: 'u', refMin: 1, refMax: 2 },
        'my_panel.anchor': { name: 'Anchor', unit: 'u', refMin: 1, refMax: 2 },
      },
      markerPlacements: {},
    };
    const collisionResult = setMarkerPlacement(collisionProfile, 'biochemistry.glucose', 'my_panel');
    expect(collisionResult).toEqual({ ok: false, changed: false, reason: 'marker-key-collision' });
  });

  // ── P2 #13 ──
  it('P2-13: Category Table formats one-sided ranges, uses contextual/phase ranges, and renders range rails when static bounds are open', () => {
    state.rangeMode = 'reference';
    const cat = {
      label: 'Hormones & Lipids',
      markers: {
        oneSided: { name: 'AIP', unit: '', refMin: null, refMax: 0.21, values: [0.15] },
        contextualClosed: {
          name: 'Estradiol',
          unit: 'pmol/l',
          refMin: null,
          refMax: null,
          phaseRefRanges: [{ min: 100, max: 300, label: 'Follicular range' }],
          values: [200],
        },
      },
    };
    const table = projectCategoryTable(cat as never, ['Jan 2026'], 'hormones', ['2026-01-15']);
    expect(table.kind).toBe('data');
    if (table.kind === 'data') {
      expect(table.rows[0]!.range).toEqual({ kind: 'single', text: '≤0.210' });
      expect(table.rows[1]!.range).toEqual({ kind: 'single', text: '100 – 300' });
      expect(table.rows[1]!.rail).not.toBeNull();
    }
  });

  // ── P2 #14 ──
  it('P2-14: guards NaN and non-finite inputs across calculated markers, utils, and trend alerts', () => {
    expect(getStatus(NaN, 1, 10)).toBe('missing');
    expect(getStatus(Infinity, 1, 10)).toBe('missing');
    expect(formatValue(NaN)).toBe('—');
    expect(formatValue(Infinity)).toBe('—');

    state.importedData.entries = [{
      date: '2026-01-10',
      markers: {
        'lipids.triglycerides': NaN,
        'lipids.hdl': -1,
        'biochemistry.urea': 5,
        'biochemistry.creatinine': -10,
        'electrolytes.sodium': 140,
        'electrolytes.chloride': NaN,
        'biochemistry.bicarbonate': 24,
      },
    }];
    invalidateActiveDataCache();
    const cr = getActiveData().categories.calculatedRatios!.markers;
    expect(cr.tgHdlRatio!.values[0]).toBeNull();
    expect(cr.bunCreatRatio!.values[0]).toBeNull();
    expect(cr.anionGap!.values[0]).toBeNull();

    const alerts = detectTrendAlerts({
      dates: ['2026-01-01', '2026-02-01'],
      dateLabels: ['Jan', 'Feb'],
      categories: { bio: { label: 'Bio', markers: { m: { name: 'M', refMin: 1, refMax: 10, values: [5, NaN] } } } },
    } as never);
    expect(alerts).toEqual([]);
  });

  // ── P2 #15 ──
  it('P2-15: detailed PDF report stats and trends skip hidden markers', () => {
    const html = buildReportHTML('Alex', 'Male', {
      dates: ['2026-01-01', '2026-02-01'],
      categories: {
        bio: {
          label: 'Bio',
          markers: {
            visible: { name: 'Visible Marker', unit: 'u', refMin: 0, refMax: 10, values: [5, 5] },
            secret: { name: 'Hidden Internal', unit: 'u', hidden: true, refMin: 0, refMax: 10, values: [1, 9] },
          },
        },
      },
    } as never, [], [], [], [], { detailed: true, sections: ['summary', 'trends', 'categories'] });
    expect(html).not.toContain('Hidden Internal');
    expect(html).toContain('1 of 1 markers with data');
  });

  // ── P2 #16 ──
  it('P2-16: handles ISO timestamps and malformed dates safely without RangeError', () => {
    state.importedData.entries = [
      { date: '2026-03-15T08:30:00Z', markers: { 'biochemistry.glucose': 5.1 } },
      { date: 'not-a-date', markers: { 'biochemistry.glucose': 5.2 } },
    ];
    invalidateActiveDataCache();
    expect(() => getActiveData()).not.toThrow();
    expect(normalizePortableLabDate('2026-03-15T08:30:00Z')).toBe('2026-03-15');
    expect(normalizePortableLabDate('2026-02-30')).toBeNull();
    expect(normalizePortableLabDate('not-a-date')).toBeNull();
    expect(() => projectCategoryFattyAcids({ singleDate: 'bad-date', markers: {} } as never, 'fatty')).not.toThrow();

    const mockChart = {
      chartArea: { left: 0, right: 200, top: 0, bottom: 100 },
      scales: { x: { type: 'category', getPixelForValue: () => 50 } },
      data: { labels: ['Mar 2026'] },
      options: { plugins: { noteAnnotations: { notes: [{ date: 'bad-date', text: 'Hi' }], chartDates: ['2026-03-01'] } } },
    };
    expect(() => noteAnnotationPlugin._getNoteDots(mockChart as never)).not.toThrow();
  });

  // ── P2 #17 ──
  it('P2-17: destroys existing chart instance before creating a replacement on the same canvas', () => {
    const oldDestroy = vi.fn();
    const oldFaDestroy = vi.fn();
    const FakeChart = function (this: Record<string, unknown>) {
      this.destroy = vi.fn();
    } as unknown as new (...args: unknown[]) => unknown;
    setTestChartRuntime(FakeChart as never);

    document.body.innerHTML = '<canvas id="chart-bio_glucose"></canvas><canvas id="chart-fa-bar"></canvas>';
    state.chartInstances['bio_glucose'] = { destroy: oldDestroy } as never;
    createLineChart('bio_glucose', { name: 'Glucose', unit: 'mmol/l', refMin: 4, refMax: 6, values: [5.2] } as never, ['Jan 2026'], ['2026-01-15']);
    expect(oldDestroy).toHaveBeenCalledTimes(1);

    state.chartInstances['fa-bar'] = { destroy: oldFaDestroy } as never;
    renderFattyAcidsCharts({ markers: { omega3: { name: 'Omega-3', refMin: 4, refMax: 8, values: [6] } } } as never);
    expect(oldFaDestroy).toHaveBeenCalledTimes(1);
  });

  // ── P2 #18 ──
  it('P2-18: renameLabEntryMarker clears toKey tombstone and advances timestamp past it', () => {
    const entry: Record<string, unknown> = {
      date: '2026-01-10',
      updatedAt: 500,
      markers: { 'legacy.oldKey': 42 },
      markerSources: { 'legacy.oldKey': { file: 'lab.pdf', at: 500 } },
    };
    markLabEntryMarkerDeleted(entry, 'canonical.newKey', 2000);
    expect(renameLabEntryMarker(entry, 'legacy.oldKey', 'canonical.newKey', { now: 1500 })).toBe(true);
    expect((entry.deletedMarkers as Record<string, number> | undefined)?.['canonical.newKey']).toBeUndefined();
    expect(entry.updatedAt).toBeGreaterThan(2000);

    // Merging with a peer carrying the stale tombstone preserves the renamed value
    const peer = { date: '2026-01-10', markers: {}, deletedMarkers: { 'canonical.newKey': 2000 } };
    const merged = mergeLabEntry(peer, entry);
    expect(merged.markers!['canonical.newKey']).toBe(42);

    // Production migration callers pass stamp:false — entry.updatedAt stays unchanged,
    // but markerSources[toKey].at still advances past toTombstoneAt so merge keeps the value.
    const migrationEntry: Record<string, unknown> = {
      date: '2026-01-10',
      updatedAt: 500,
      markers: { 'legacy.oldKey': 77 },
      markerSources: { 'legacy.oldKey': { file: 'lab.pdf', at: 500 } },
    };
    markLabEntryMarkerDeleted(migrationEntry, 'canonical.newKey', 2000);
    expect(renameLabEntryMarker(migrationEntry, 'legacy.oldKey', 'canonical.newKey', { stamp: false })).toBe(true);
    expect(migrationEntry.updatedAt).toBe(500);
    const mergedMigration = mergeLabEntry(peer, migrationEntry);
    expect(mergedMigration.markers!['canonical.newKey']).toBe(77);
  });

  // ── P2 #19 ──
  it('P2-19: buildReportSampleResults includes derived calculated ratios for split-day samples', () => {
    const entries = [
      { date: '2026-05-01', panelId: 'am', context: { sampleTime: '08:00', fasting: true }, markers: { 'lipids.triglycerides': 1.2, 'lipids.hdl': 1.2 } },
      { date: '2026-05-01', panelId: 'pm', context: { sampleTime: '16:00', fasting: false }, markers: { 'lipids.triglycerides': 2.4, 'lipids.hdl': 1.2 } },
    ];
    state.importedData.entries = entries;
    invalidateActiveDataCache();
    const fullData = getActiveData(entries as never);
    const samples = buildReportSampleResults(fullData, entries as never, new Set(['2026-05-01']), state.importedData as never, 'reference', (rows) => getActiveData(rows));
    const ratioSamples = samples.get(JSON.stringify(['2026-05-01', 'calculatedRatios.tgHdlRatio']));
    expect(ratioSamples).toHaveLength(2);
    expect(ratioSamples!.map(r => r.value)).toEqual([1, 2]);
  });

  // ── P2 #20 ──
  it('P2-20: correlation presets, workspace selection, and prepareCorrelationSelection follow moved built-in markers', () => {
    state.importedData = {
      entries: [
        { date: '2026-01-01', markers: { 'biochemistry.glucose': 5.0, 'diabetes.hba1c': 34 } },
        { date: '2026-02-01', markers: { 'biochemistry.glucose': 5.4, 'diabetes.hba1c': 36 } },
      ],
      markerPlacements: {
        'gb:marker:glucose': { categoryKey: 'diabetes' },
      },
    } as never;
    invalidateActiveDataCache();
    const data = getActiveData();
    expect(data.categories.diabetes!.markers.glucose).toBeDefined();

    // Workspace selection remaps legacy display keys in selected markers, hidden series, and pairKey,
    // and prunes deleted therapies from correlationView.hidden
    document.body.innerHTML = '<div id="main-content"></div>';
    state.selectedCorrelationMarkers = ['diabetes.glucose', 'diabetes.hba1c'];
    state.selectedCorrelationSupplements = ['deleted-med'];
    state.correlationView = { hidden: ['diabetes.glucose', 'deleted-med'], pairKey: JSON.stringify(['diabetes.glucose', 'diabetes.hba1c']) };
    showCorrelations(data as never);
    expect(state.selectedCorrelationMarkers).toEqual(['biochemistry.glucose', 'diabetes.hba1c']);
    expect(state.selectedCorrelationSupplements).toEqual([]);
    expect(state.correlationView.hidden).toEqual(['biochemistry.glucose']);
    expect(state.correlationView.pairKey).toBe(JSON.stringify(['biochemistry.glucose', 'diabetes.hba1c']));

    // Moving glucose a second time still resolves the saved canonical selection
    (state.importedData as unknown as { markerPlacements: Record<string, { categoryKey: string }> }).markerPlacements['gb:marker:glucose'] = { categoryKey: 'lipids' };
    invalidateActiveDataCache();
    const movedAgain = getActiveData();
    showCorrelations(movedAgain as never);
    expect(state.selectedCorrelationMarkers).toContain('biochemistry.glucose');
    expect(state.selectedCorrelationMarkers).toContain('diabetes.hba1c');

    // Preset 2 ("Blood Sugar": glucose, hba1c, insulin, fructosamine) finds moved glucose and stores canonical key
    state.selectedCorrelationMarkers = [];
    applyCorrelationPreset(2);
    expect(state.selectedCorrelationMarkers).toContain('biochemistry.glucose');

    // prepareCorrelationSelection resolves native key even if passed directly
    const sel = prepareCorrelationSelection(movedAgain as never, state.importedData as never, ['biochemistry.glucose', 'diabetes.hba1c'], []);
    expect(sel.markers).toHaveLength(2);
  });

  // ── P3 #21 ──
  it('P3-21: covers flat flagged AI trajectory, chart mouseout clearing, Bortz chrono line, contextual alt reference, signed manual entry, and HbA1c 0% lower bound', async () => {
    // 21a: AI context flat flagged marker trajectory -> "→ unchanged"
    state.importedData = {
      entries: [
        { date: '2026-01-01', markers: { 'biochemistry.glucose': 7.5 } },
        { date: '2026-02-01', markers: { 'biochemistry.glucose': 7.5 } },
      ],
    } as never;
    invalidateActiveDataCache();
    const ctxText = buildLabContext({ ignoreContextToggles: true });
    expect(ctxText).toContain('→ unchanged over');
    expect(ctxText).not.toContain('↓ declining over');

    // 21b: mouseout clears note & supplement hover tooltips
    const fakeCanvas = { style: { cursor: 'pointer' } };
    const noteChart = { _hoveredNoteDot: { x: 1, y: 1 }, canvas: fakeCanvas };
    const noteArgs = { event: { type: 'mouseout', x: 0, y: 0 }, changed: false };
    noteAnnotationPlugin.afterEvent(noteChart as never, noteArgs as never);
    expect(noteChart._hoveredNoteDot).toBeNull();
    expect(noteArgs.changed).toBe(true);
    expect(fakeCanvas.style.cursor).toBe('');

    const suppCanvas = { style: { cursor: 'pointer' } };
    const suppChart = { _hoveredSuppBar: { x: 1, y: 1 }, _hoveredNoteDot: null, canvas: suppCanvas };
    const suppArgs = { event: { type: 'mouseout', x: 0, y: 0 }, changed: false };
    supplementBarPlugin.afterEvent(suppChart as never, suppArgs as never);
    expect(suppChart._hoveredSuppBar).toBeNull();
    expect(suppArgs.changed).toBe(true);
    expect(suppCanvas.style.cursor).toBe('');

    // 21c: Bortz Age gets Chronological Age comparison line via storageDotKey (even when renamed)
    const chartConfigs: Array<{ data: { datasets: Array<{ label?: string }> } }> = [];
    const FakeChart = function (this: Record<string, unknown>, _ctx: unknown, cfg: unknown) {
      chartConfigs.push(cfg as never);
      this.destroy = vi.fn();
    } as unknown as new (...args: unknown[]) => unknown;
    setTestChartRuntime(FakeChart as never);
    document.body.innerHTML = '<canvas id="chart-bortz"></canvas>';
    state.profileDob = '1980-06-15';
    createLineChart('bortz', {
      name: 'Renamed Clock',
      storageDotKey: 'calculatedRatios.bortzAge',
      unit: 'years',
      values: [41.5],
    } as never, ['Jan 2026'], ['2026-01-15']);
    expect(chartConfigs[0]!.data.datasets.some(ds => ds.label === 'Chronological Age')).toBe(true);

    // 21d: Detail modal alternate-unit Reference uses contextual referenceRange.min/max
    document.body.innerHTML = '<div id="modal-overlay"><div id="detail-modal"></div></div>';
    await primeMarkerDetailStylesheet();
    state.showAltUnits = true;
    state.rangeMode = 'reference';
    state.unitSystem = 'EU';
    state.profileSex = 'male';
    state.importedData = {
      entries: [{ date: '2026-01-15', context: { sampleTime: '16:30' }, markers: { 'hormones.cortisol': 200 } }],
    } as never;
    invalidateActiveDataCache();
    const cortisolMarker = getActiveData().categories.hormones!.markers.cortisol!;
    await showDetailModal('hormones_cortisol');
    const modalText = document.getElementById('detail-modal')!.textContent || '';
    expect(modalText).toContain('µg/dl');
    if (cortisolMarker.contextRefRanges?.[0]?.max != null && cortisolMarker.refMax != null) {
      expect(cortisolMarker.contextRefRanges[0].max).not.toBe(cortisolMarker.refMax);
      // Afternoon upper bound (~327 nmol/l -> ~11.9 µg/dl), not static morning upper bound (~537 nmol/l -> ~19.5 µg/dl)
      expect(modalText).not.toContain('19.5');
    }

    // 21e: Signed-range marker (AIP) does not trigger negative-value confirmation dialog
    document.body.innerHTML = `
      <input id="me-date" value="2026-03-01" />
      <input id="me-value" value="-0.15" />
      <input id="me-unit" value="" />
      <textarea id="me-note"></textarea>
    `;
    state.importedData = { entries: [] } as never;
    invalidateActiveDataCache();
    configureMarkerDetailEditing({
      navigate: vi.fn(),
      buildSidebar: vi.fn(),
      showDetailModal: vi.fn(),
      closeModal: vi.fn(),
    });
    const savePromise = saveManualEntry('calculatedRatios_atherogenicIndexPlasma');
    await new Promise(r => setTimeout(r, 20));
    expect(document.getElementById('confirm-dialog-overlay')).toBeNull();
    await savePromise;

    // 21f: HbA1c 0% lower-bound in US mode saves null (open lower bound) instead of -23.5 mmol/mol
    state.unitSystem = 'US';
    state.importedData = { entries: [], refOverrides: {} } as never;
    state.markerRegistry['diabetes_hba1c'] = {
      storageDotKey: 'diabetes.hba1c',
      refMin: 4.0,
      refMax: 5.7,
    } as never;
    document.body.innerHTML = '<span class="ref-editable"><b id="hba1c-ref">Edit</b></span>';
    editRefRange('diabetes_hba1c', 'ref', { target: document.getElementById('hba1c-ref') } as never);
    (document.getElementById('ref-edit-min') as HTMLInputElement).value = '0';
    (document.getElementById('ref-edit-max') as HTMLInputElement).value = '5.7';
    await saveRefRange('diabetes_hba1c', 'ref');
    expect(state.importedData.refOverrides?.['diabetes.hba1c']?.refMin).toBeNull();
    expect(state.importedData.refOverrides?.['diabetes.hba1c']?.refMax).toBeCloseTo(38.8, 0);
  });
});
