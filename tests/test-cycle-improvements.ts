#!/usr/bin/env node
import { sourceFunctionHasStatement } from './helpers/native-source-contracts.js';
import { dataModuleSource } from './helpers/data-module-source.js';
import { readServiceWorkerSource } from '../scripts/service-worker-source.js';
// test-cycle-improvements.js — Browser test for cycle improvements
//
// Run: node tests/test-cycle-improvements.js  (or via npm test)

import './_node-shim.js';

import fs from 'node:fs';
import postcss from 'postcss';
import {cycleOverviewClasses} from '../js/cycle-overview-classes.js';
import {cycleSharedUtilities} from '../js/cycle-shared-classes.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const CSS_FILES = ['styles.css', 'css/cycle.css'];
const readCycleCss = () => CSS_FILES.map(read).join('\n');

let pass = 0, fail = 0;
const results: string[] = [];
function assert(name: string, condition: unknown, detail = '') {
  if (condition) { pass++; results.push(`  PASS: ${name}`); }
  else { fail++; results.push(`  FAIL: ${name}${detail ? ' — ' + detail : ''}`); }
}

console.log('=== Cycle Improvements Test Suite ===\n');

// Load state, the module-only data API, and cycle.js.
await import('../js/state.js');
const dataModule = await import('../js/data.js');
const cycle = await import('../js/cycle.js');
const { phaseBandPlugin } = await import('../js/charts.js');
  // ── Section 1: PERIOD_SYMPTOMS constant ──
  console.log('Section 1: PERIOD_SYMPTOMS constant');
  {
    const mod = await import('../js/constants.js');
    assert('PERIOD_SYMPTOMS exists', Array.isArray(mod.PERIOD_SYMPTOMS));
    assert('PERIOD_SYMPTOMS has 17 items', mod.PERIOD_SYMPTOMS.length === 17, `got ${mod.PERIOD_SYMPTOMS?.length}`);
    assert('PERIOD_SYMPTOMS includes Cramps', mod.PERIOD_SYMPTOMS.includes('Cramps'));
    assert('PERIOD_SYMPTOMS includes Fatigue', mod.PERIOD_SYMPTOMS.includes('Fatigue'));
    assert('PERIOD_SYMPTOMS includes Nausea', mod.PERIOD_SYMPTOMS.includes('Nausea'));
  }

  // ── Section 2: state.phaseOverlayMode ──
  console.log('Section 2: state.phaseOverlayMode');
  {
    const mod = await import('../js/state.js');
    assert('phaseOverlayMode exists in state', 'phaseOverlayMode' in mod.state);
    assert('phaseOverlayMode defaults to off', mod.state.phaseOverlayMode === 'off', `got "${mod.state.phaseOverlayMode}"`);
  }

  // ── Section 3: data.phaseLabels computation ──
  console.log('Section 3: data.phaseLabels computation');
  {
    const { state } = await import('../js/state.js');
    const origSex = state.profileSex;
    const origMC = state.importedData!.menstrualCycle;
    const origEntries = state.importedData!.entries;

    // Test with female + cycle + entries
    state.profileSex = 'female';
    state.importedData!.menstrualCycle = {
      cycleLength: 28, periodLength: 5, regularity: 'regular', flow: 'moderate',
      contraceptive: '', conditions: '', periods: [
        { startDate: '2025-01-01', endDate: '2025-01-05', flow: 'moderate', notes: '' },
        { startDate: '2025-01-29', endDate: '2025-02-02', flow: 'moderate', notes: '' }
      ]
    };
    state.importedData!.entries = [
      { date: '2025-01-03', markers: { 'biochemistry.glucose': 5.0 } },
      { date: '2025-01-15', markers: { 'biochemistry.glucose': 5.2 } },
      { date: '2025-02-01', markers: { 'biochemistry.glucose': 4.9 } }
    ];

    const data = dataModule.getActiveData();
    assert('data.phaseLabels exists for female+cycle', Array.isArray(data.phaseLabels));
    assert('data.phaseLabels length matches dates', data.phaseLabels!.length === data.dates.length, `${data.phaseLabels?.length} vs ${data.dates.length}`);
    assert('data.phaseLabels contains menstrual for Jan 3', data.phaseLabels![0] === 'menstrual', `got "${data.phaseLabels?.[0]}"`);
    assert('data.phaseLabels contains ovulatory for Jan 15', data.phaseLabels![1] === 'ovulatory', `got "${data.phaseLabels?.[1]}"`);
    assert('data.phaseLabels contains menstrual for Feb 1', data.phaseLabels![2] === 'menstrual', `got "${data.phaseLabels?.[2]}"`);

    // Test without cycle → no phaseLabels
    state.profileSex = 'male';
    const dataM = dataModule.getActiveData();
    assert('data.phaseLabels absent for male', !dataM.phaseLabels);

    state.profileSex = origSex;
    state.importedData!.menstrualCycle = origMC;
    state.importedData!.entries = origEntries;
  }

  // ── Section 4: filterDatesByRange preserves phaseLabels ──
  console.log('Section 4: filterDatesByRange preserves phaseLabels');
  {
    const src = dataModuleSource(read('js/data.js'), read('js/data-core.js'));
    assert('filterDatesByRange has phaseLabels spread', src.includes('phaseLabels') && src.includes('indices.map(i => data.phaseLabels[i])'));
  }

  // ── Section 5: setPhaseOverlay function ──
  console.log('Section 5: setPhaseOverlay function');
  {
    assert('setPhaseOverlay is a module API', typeof dataModule.setPhaseOverlay === 'function');
    assert('setPhaseOverlay stays off window', !('setPhaseOverlay' in window));
    const src = read('js/data-view-controls.js');
    assert('setPhaseOverlay sets phaseOverlayMode', sourceFunctionHasStatement(src, 'setPhaseOverlay', "setOverlayMode('phaseOverlayMode', 'phaseOverlay', mode);") && src.includes("void commitLabOverlayPreferences({ [overlay[key]]: mode !== 'off' }).then(() => {") && read('js/lab-overlay-preferences.js').includes("cycle: 'phaseOverlayMode'") && read('js/lab-overlay-preferences.js').includes("state[cached[field]] = after[field] ? 'on' : 'off';"));
    assert('setPhaseOverlay persists to localStorage', src.includes("'phaseOverlay'") && src.includes('setPhaseOverlay'));
  }

  // ── Section 6: PER_PROFILE_PREF_SUFFIXES includes phaseOverlay ──
  console.log('Section 6: PER_PROFILE_PREF_SUFFIXES');
  {
    const src = read('js/backup-restore-plan.js');
    assert('phaseOverlay in PER_PROFILE_PREF_SUFFIXES', src.includes("'phaseOverlay'"));
  }

  // ── Section 7: phaseBandPlugin ──
  console.log('Section 7: phaseBandPlugin');
  {
    assert('phaseBandPlugin is a module export', typeof phaseBandPlugin === 'object');
    assert('phaseBandPlugin has id phaseBands', phaseBandPlugin?.id === 'phaseBands');
    assert('phaseBandPlugin annotates measured points after datasets draw', typeof phaseBandPlugin?.afterDatasetsDraw === 'function');
  }

  // ── Section 8: createLineChart accepts 5th param ──
  console.log('Section 8: createLineChart signature');
  {
    const src = read('js/charts.js');
    assert('createLineChart has phaseLabels param', /createLineChart\([^)]*phaseLabels/.test(src));
    assert('phaseBands in chart plugin config', src.includes('phaseBands:'));
    assert('phaseBandPlugin in plugins array', src.includes('phaseBandPlugin'));
  }

  // ── Section 9: renderChartLayersDropdown includes cycle phases ──
  console.log('Section 9: renderChartLayersDropdown');
  {
    const src = read('js/data-view-controls.js');
    assert('Layers dropdown checks for cycle data', src.includes('hasCycle'));
    assert('Layers dropdown delegates setPhaseOverlay changes',
      read('js/components/ChartLayersDropdown.svelte').includes('data-lab-data-change="set-phase-overlay"') && src.includes('setPhaseOverlay(mode)'));
    assert('Layers dropdown explains phases are tied to blood draws', read('js/components/ChartLayersDropdown.svelte').includes('Cycle phase at blood draw'));
  }

  // ── Section 10: loadProfile loads phaseOverlay ──
  console.log('Section 10: loadProfile phaseOverlay');
  {
    const src = read('js/profile.js');
    assert('loadProfile reads phaseOverlay', src.includes("'phaseOverlay'") && src.includes('phaseOverlayMode'));
  }

  // ── Section 11: detectPerimenopausePattern ──
  console.log('Section 11: detectPerimenopausePattern');
  {
    assert('detectPerimenopausePattern is a module function', typeof cycle.detectPerimenopausePattern === 'function');

    // Returns null for <35 age
    const youngMC = {
      cycleLength: 28, periodLength: 5, regularity: 'regular', flow: 'moderate',
      periods: [
        { startDate: '2025-01-01', endDate: '2025-01-05', flow: 'moderate' },
        { startDate: '2025-02-01', endDate: '2025-02-05', flow: 'moderate' },
        { startDate: '2025-03-01', endDate: '2025-03-05', flow: 'moderate' },
        { startDate: '2025-04-01', endDate: '2025-04-05', flow: 'moderate' }
      ]
    };
    const youngDob = '2005-01-01'; // ~20 years old
    const youngResult = cycle.detectPerimenopausePattern(youngMC, youngDob);
    assert('Returns null for age <35', youngResult === null);

    // Returns null for <4 periods
    const fewMC = {
      periods: [
        { startDate: '2025-01-01', endDate: '2025-01-05', flow: 'moderate' },
        { startDate: '2025-02-01', endDate: '2025-02-05', flow: 'moderate' }
      ]
    };
    const result2 = cycle.detectPerimenopausePattern(fewMC, '1980-01-01');
    assert('Returns null for <4 periods', result2 === null);

    // Returns null for no DOB
    assert('Returns null for no DOB', cycle.detectPerimenopausePattern(youngMC, null) === null);
  }

  // ── Section 12: detectPerimenopausePattern with qualifying data ──
  console.log('Section 12: detectPerimenopausePattern qualifying');
  {
    // Age 45, lengthening + heavy + >38 day cycles
    const periMC = {
      cycleLength: 35, periodLength: 6, regularity: 'irregular', flow: 'heavy',
      periods: [
        { startDate: '2024-01-01', endDate: '2024-01-06', flow: 'heavy' },
        { startDate: '2024-02-05', endDate: '2024-02-10', flow: 'heavy' },
        { startDate: '2024-03-20', endDate: '2024-03-25', flow: 'heavy' },
        { startDate: '2024-05-10', endDate: '2024-05-15', flow: 'heavy' },
        { startDate: '2024-07-05', endDate: '2024-07-10', flow: 'heavy' }
      ]
    };
    const periResult = cycle.detectPerimenopausePattern(periMC, '1979-01-01'); // ~45-46
    assert('Detects perimenopause for qualifying data', periResult !== null);
    assert('Has indicators array', Array.isArray(periResult?.indicators));
    assert('Has 2+ indicators', (periResult?.indicators?.length as number) >= 2, `got ${periResult?.indicators?.length}: ${periResult?.indicators?.join(', ')}`);
    assert('Has message string', typeof periResult?.message === 'string');
    assert('Message mentions age', periResult?.message?.includes('age'));
  }

  // ── Section 13: detectCycleIronAlerts empty ──
  console.log('Section 13: detectCycleIronAlerts empty cases');
  {
    assert('detectCycleIronAlerts is a module function', typeof cycle.detectCycleIronAlerts === 'function');

    // No heavy flow → no alerts
    const mc1 = {
      periods: [
        { startDate: '2025-01-01', endDate: '2025-01-05', flow: 'moderate' },
        { startDate: '2025-02-01', endDate: '2025-02-05', flow: 'light' }
      ]
    };
    const data1 = dataModule.getActiveData();
    const alerts1 = cycle.detectCycleIronAlerts(mc1, data1);
    assert('No alerts for no heavy flow', alerts1.length === 0);

    // Null mc → empty
    assert('No alerts for null mc', cycle.detectCycleIronAlerts(null, data1).length === 0);
  }

  // ── Section 14: detectCycleIronAlerts with heavy flow ──
  console.log('Section 14: detectCycleIronAlerts with heavy flow');
  {
    const daysAgoIso = (days: number) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
    const mc2 = {
      periods: [
        { startDate: daysAgoIso(45), endDate: daysAgoIso(41), flow: 'heavy' },
        { startDate: daysAgoIso(15), endDate: daysAgoIso(11), flow: 'heavy' }
      ]
    };
    // Build data that has no iron markers → should get info alert
    const { state } = await import('../js/state.js');
    const origEntries = state.importedData!.entries;
    state.importedData!.entries = [{ date: daysAgoIso(10), markers: { 'biochemistry.glucose': 5.0 } }];
    const data2 = dataModule.getActiveData();
    const alerts2 = cycle.detectCycleIronAlerts(mc2, data2);
    assert('Info alert when no iron panel + heavy flow', alerts2.some(a => a.severity === 'info'), `got ${JSON.stringify(alerts2.map(a=>a.severity))}`);
    state.importedData!.entries = origEntries;
  }

  // ── Section 15: Period entry form has symptom tags ──
  console.log('Section 15: Period entry form symptoms');
  {
    const form = read('js/components/CycleEditorPeriodForm.svelte');
    const controller = read('js/cycle.ts');
    assert('Authored editor has mc-period-symptoms container', form.includes('id="mc-period-symptoms"'));
    assert('Editor uses the canonical PERIOD_SYMPTOMS catalog', controller.includes('symptoms: PERIOD_SYMPTOMS') && form.includes('view.symptoms as symptom'));
    assert('Authored editor has ctx-tag and exact symptom reader value', form.includes('ctx-tag cycle-symptom-chip') && form.includes('data-value={symptom}'));
  }

  // ── Section 16: Symptom tags display in period log ──
  console.log('Section 16: Symptom tags in period log');
  {
    const history = read('js/components/CycleEditorHistory.svelte');
    const presentation = read('js/cycle-editor-presentation.ts');
    assert('Authored period log shows period-symptom-tag', history.includes("class={c('period-symptom-tag')}") && history.includes('period.symptoms as symptom'));
    assert('Prepared period symptoms retain the original nonempty guard', presentation.includes('period.symptoms?.length ? period.symptoms.map(literal) : []'));
  }

  // ── Section 17: CSS classes exist ──
  console.log('Section 17: CSS classes');
  {
    const css = readCycleCss();
    const alerts = read('js/components/CycleOverviewAlerts.svelte');
    const selectors: string[] = [];
    postcss.parse(css).walkRules(rule => { selectors.push(rule.selector.replace(/\\([0-9a-f]{1,6}) ?|\\(.)/gi, (_match, hex: string | undefined, character: string | undefined) => hex ? String.fromCodePoint(parseInt(hex, 16)) : character!)); });
    const symptomTokens = cycleSharedUtilities('period-symptom-tag').split(/\s+/);
    assert('Authored symptom pills have every shared scoped utility', symptomTokens.length > 0 && symptomTokens.every(token => selectors.some(selector => selector.includes('.' + token) && ['editor','import','overview'].every(area => selector.includes(`[data-cycle-${area}-view]`)))));
    const authoredStyle = (name: string) => {
      const tokens = cycleOverviewClasses(name).split(/\s+/).filter(token => token.startsWith('gb:cycle-overview-ui:'));
      return tokens.length > 0 && tokens.every(token => selectors.some(selector => selector.includes('.' + token) && selector.includes('[data-cycle-overview-view]')));
    };
    assert('Authored Cycle alert layout has all generated scoped styles', alerts.includes('c(`cycle-alert cycle-alert-${alert.tone}`)') && authoredStyle('cycle-alert'));
    assert('Perimenopause alert uses generated scoped styles', authoredStyle('cycle-alert-perimenopause'));
    assert('Critical alert uses generated scoped styles', authoredStyle('cycle-alert-critical'));
    assert('Warning alert uses generated scoped styles', authoredStyle('cycle-alert-warning'));
    assert('Info alert uses generated scoped styles', authoredStyle('cycle-alert-info'));
    assert('Authored alert icon uses generated scoped styles', alerts.includes("c('cycle-alert-icon')") && authoredStyle('cycle-alert-icon'));
    assert('Authored alert detail uses generated scoped styles', alerts.includes("c('cycle-alert-detail')") && authoredStyle('cycle-alert-detail'));
  }

  // ── Section 18: Source inspection ──
  console.log('Section 18: Source inspection');
  {
    const cycleRuntime = await import('../js/cycle-runtime.js');
    const runtimeCalls: string[][] = [];
    const previousCycleRuntime = cycleRuntime.configureCycleRuntimeDeps({
      closeModal: () => runtimeCalls.push(['close']),
      navigate: category => runtimeCalls.push(['navigate', category]),
      openEditor: () => runtimeCalls.push(['open-editor']),
      renderProfileButton: () => runtimeCalls.push(['render-profile-button']),
    });
    cycleRuntime.closeCycleModalRuntime();
    const didNavigate = cycleRuntime.navigateCycleViewRuntime('cycle');
    const didOpenEditor = cycleRuntime.openCycleEditorRuntime();
    cycleRuntime.renderCycleProfileButtonRuntime();
    cycleRuntime.configureCycleRuntimeDeps({ closeModal: null, navigate: null, openEditor: null, renderProfileButton: null });
    cycleRuntime.closeCycleModalRuntime();
    const didNavigateWithoutCallback = cycleRuntime.navigateCycleViewRuntime('ignored');
    const didOpenEditorWithoutCallback = cycleRuntime.openCycleEditorRuntime();
    cycleRuntime.renderCycleProfileButtonRuntime();
    cycleRuntime.configureCycleRuntimeDeps(previousCycleRuntime);
    assert('cycle runtime invokes injected callbacks and safely no-ops when cleared',
      didNavigate === true
        && didOpenEditor === true
        && didNavigateWithoutCallback === false
        && didOpenEditorWithoutCallback === false
        && JSON.stringify(runtimeCalls) === JSON.stringify([['close'], ['navigate', 'cycle'], ['open-editor'], ['render-profile-button']]));

    // charts.js + theme.js phase badge palette
    const chartsSrc = read('js/charts.js');
    const phaseThemeSrc = chartsSrc + '\n' + read('js/theme.js');
    assert('phaseBandPlugin exported', chartsSrc.includes('export const phaseBandPlugin') && chartsSrc.includes('getPhaseBadgeTheme'));
    assert('Plugin has menstrual color', phaseThemeSrc.includes('menstrual') && phaseThemeSrc.includes('rgba(239, 68, 68'));
    assert('Plugin has follicular color', phaseThemeSrc.includes('follicular') && phaseThemeSrc.includes('rgba(59, 130, 246'));
    assert('Plugin has ovulatory color', phaseThemeSrc.includes('ovulatory') && phaseThemeSrc.includes('rgba(168, 85, 247'));
    assert('Plugin has luteal color', phaseThemeSrc.includes('luteal') && phaseThemeSrc.includes('rgba(245, 158, 11'));

    // category-page-view.js and marker-detail-modal-impl.js pass phaseLabels
    const categoryPageViewSrc = read('js/category-page-view.js');
    const markerDetailSrc = read('js/marker-detail-modal-impl.js');
    const phasePassCount = (categoryPageViewSrc.match(/phaseLabels/g) || []).length + (markerDetailSrc.match(/phaseLabels/g) || []).length;
    assert('category-page-view.js + marker-detail-modal.js pass phaseLabels to createLineChart', phasePassCount >= 4, `found ${phasePassCount} references`);

    // lab-context.js includes symptom + alert context (extracted from chat.js)
    const labCtxSrc = read('js/lab-context-assembly.js');
    assert('lab-context.js includes symptoms in periods', labCtxSrc.includes('p.symptoms'));
    assert('lab-context.js imports detectPerimenopausePattern', labCtxSrc.includes('detectPerimenopausePattern'));
    assert('lab-context.js imports detectCycleIronAlerts', labCtxSrc.includes('detectCycleIronAlerts'));
    assert('lab-context.js includes PERIMENOPAUSE ALERT', labCtxSrc.includes('PERIMENOPAUSE ALERT'));
    assert('lab-context.js includes IRON/FLOW ALERTS', labCtxSrc.includes('IRON/FLOW ALERTS'));

    // cycle.js imports
    const cycleSrc = read('js/cycle.ts');
    const cycleImportSrc = read('js/cycle-import.js');
    assert('cycle.js imports PERIOD_SYMPTOMS', cycleSrc.includes("import") && cycleSrc.includes('PERIOD_SYMPTOMS'));
    assert('cycle.js imports linearRegression', cycleSrc.includes('linearRegression'));
    assert('cycle.js exports detectPerimenopausePattern', cycleSrc.includes('export function detectPerimenopausePattern'));
    assert('cycle.js exports detectCycleIronAlerts', cycleSrc.includes('export function detectCycleIronAlerts'));
    const cycleRuntimeSrc = read('js/cycle-runtime.js');
    assert('cycle.js injects view callbacks without the view runtime bridge',
      cycleRuntimeSrc.includes('export function configureCycleRuntimeDeps')
        && cycleRuntimeSrc.includes('cycleRuntimeDeps.closeModal?.()')
        && cycleRuntimeSrc.includes('cycleRuntimeDeps.navigate(category)')
        && cycleRuntimeSrc.includes('cycleRuntimeDeps.openEditor()')
        && cycleRuntimeSrc.includes('cycleRuntimeDeps.renderProfileButton?.()')
        && cycleSrc.includes("from './cycle-runtime.js'")
        && cycleImportSrc.includes("from './cycle-runtime.js'")
        && !cycleImportSrc.includes('views-runtime-bridge.js')
        && !cycleImportSrc.includes('appWindow')
        && !cycleImportSrc.includes("import('./cycle.js')")
        && !cycleSrc.includes('views-runtime-bridge.js')
        && !cycleSrc.includes('getViewRuntimeFunction'));

    // Service worker cache version
    const swSrc = readServiceWorkerSource(relative => read(relative));
    assert('SW uses importScripts for version', swSrc.includes("importScripts('/version.js'"));
    assert('SW CACHE_NAME uses semver', swSrc.includes('`labcharts-v${self.APP_VERSION}`'));
  }

  // ── Section 19: addPeriodEntry collects symptoms ──
  console.log('Section 19: addPeriodEntry collects symptoms');
  {
    const src = read('js/cycle.ts');
    assert('addPeriodEntry queries selected ctx-tags', src.includes("mc-period-symptoms") && src.includes('.ctx-tag.active'));
    assert('Period push includes symptoms', src.includes('symptoms, notes'));
  }

  // ── Section 20: data.js phaseLabels computation ──
  console.log('Section 20: data.js phaseLabels computation');
  {
    const src = dataModuleSource(read('js/data.js'), read('js/data-core.js'));
    assert('getActiveData computes data.phaseLabels', src.includes('data.phaseLabels = drawPhases.map'));
    assert('Uses _getCyclePhase for phaseLabels', src.includes('_getCyclePhase(d, mc)'));
  }

  // ── Section 21: Audit regressions — iron-category alerts & non-hormonal contraception ──
  console.log('Section 21: Audit regressions');
  {
    const { detectCycleIronAlerts } = await import('../js/cycle.js');
    const { isHormonalContraception } = await import('../js/cycle-summary.js');
    const daysAgoIso = (days: number) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
    const ironAlerts = detectCycleIronAlerts(
      {
        periods: [
          { startDate: daysAgoIso(45), flow: 'heavy' },
          { startDate: daysAgoIso(15), flow: 'heavy' },
        ],
      } as Parameters<typeof detectCycleIronAlerts>[0],
      {
        categories: {
          iron: {
            label: 'Iron',
            icon: '',
            markers: {
              ferritin: { name: 'Ferritin', unit: 'ug/L', values: [45, 20], refMin: 15, refMax: 150 },
              iron: { name: 'Iron', unit: 'umol/L', values: [18, 8], refMin: 9, refMax: 30 },
            },
          },
        },
      } as unknown as Parameters<typeof detectCycleIronAlerts>[1],
    );
    assert('detectCycleIronAlerts detects ferritin/iron drops in iron category',
      ironAlerts.some(a => a.marker === 'Ferritin') && ironAlerts.some(a => a.marker === 'Iron'),
      JSON.stringify(ironAlerts));
    assert('isHormonalContraception rejects copper / non-hormonal and substrings like during',
      !isHormonalContraception('copper IUD') &&
      !isHormonalContraception('non-hormonal ring') &&
      !isHormonalContraception('natural during tracking') &&
      isHormonalContraception('NuvaRing') &&
      isHormonalContraception('Mirena IUD'));
  }

  // ── Summary ──
console.log('\n' + results.join('\n'));
console.log(`\nResults: ${pass} passed, ${fail} failed, ${pass + fail} total`);
process.exit(fail > 0 ? 1 : 0);
