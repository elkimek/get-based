#!/usr/bin/env node
import { createLegacyAssertions } from './helpers/legacy-assertions.js';
// test-integration-batch2.js — Integration smoke tests for jonseed-followups-2 fixes
//
// Run: node tests/test-integration-batch2.js  (or via npm test)

import './_node-shim.js';

import fs from 'node:fs';
import { JSDOM } from 'jsdom';
import { sourceFunctionHasStatement } from './helpers/native-source-contracts.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel.replace(/^\//, '')), 'utf-8');


const { assert, results: legacyAssertions } = createLegacyAssertions();

console.log('=== Integration Tests — Batch 2 Fixes ===\n');

  // ═══════════════════════════════════════
  // 1. Module imports work
  // ═══════════════════════════════════════
  console.log('1. Module imports');

  const { state } = await import('../js/state.js');
  const { UNIT_CONVERSIONS, MARKER_SCHEMA, OPTIMAL_RANGES } = await import('../js/schema.js');
  const contextCards = await import('../js/context-cards.js');

  assert('UNIT_CONVERSIONS loaded', UNIT_CONVERSIONS != null);
  assert('MARKER_SCHEMA loaded', MARKER_SCHEMA != null);
  assert('OPTIMAL_RANGES loaded', OPTIMAL_RANGES != null);

  // ═══════════════════════════════════════
  // 2. New unit conversions exist
  // ═══════════════════════════════════════
  console.log('2. New unit conversions');

  const expectedConversions = [
    'hormones.igf1', 'hormones.prolactin', 'hormones.calcitonin',
    'iron.ferritin', 'iron.transferrin', 'iron.tibc',
    'thyroid.ft4', 'thyroid.ft3', 'thyroid.t3total',
    'proteins.ceruloplasmin', 'lipids.apoB', 'lipids.apoAI',
    'hematology.mchc',
    'differential.neutrophilsPct', 'differential.lymphocytesPct', 'differential.monocytesPct',
    'differential.eosinophilsPct', 'differential.basophilsPct',
    'boneMetabolism.osteocalcin', 'tumorMarkers.psa',
    'vitamins.vitaminA', 'vitamins.calcitriol'
  ];
  for (const key of expectedConversions) {
    assert(`UNIT_CONVERSIONS has ${key}`, UNIT_CONVERSIONS[key] != null);
  }
  // Total count
  const convCount = Object.keys(UNIT_CONVERSIONS).length;
  assert('44+ unit conversions total', convCount >= 44, `got ${convCount}`);

  // ═══════════════════════════════════════
  // 3. Calcitriol marker complete
  // ═══════════════════════════════════════
  console.log('3. Calcitriol marker');

  const calcitriol = MARKER_SCHEMA.vitamins?.markers?.calcitriol;
  assert('Calcitriol in schema', calcitriol != null);
  assert('Calcitriol unit pmol/l', calcitriol?.unit === 'pmol/l');
  assert('Calcitriol refMin 36.5', calcitriol?.refMin === 36.5);
  assert('Calcitriol refMax 216.2', calcitriol?.refMax === 216.2);
  assert('Calcitriol has US conversion', UNIT_CONVERSIONS['vitamins.calcitriol']?.usUnit === 'pg/ml');
  assert('Calcitriol has optimal range', OPTIMAL_RANGES['vitamins.calcitriol'] != null);
  const calcOpt = OPTIMAL_RANGES['vitamins.calcitriol'];
  assert('Calcitriol optimal 60–160', calcOpt?.optimalMin === 60.0 && calcOpt?.optimalMax === 160.0);

  // ═══════════════════════════════════════
  // 4. Prolactin unit string correct
  // ═══════════════════════════════════════
  console.log('4. Prolactin unit encoding');

  const prolactin = MARKER_SCHEMA.hormones?.markers?.prolactin;
  assert('Prolactin exists', prolactin != null);
  // Check it uses escaped µ (U+00B5), not literal µ that might be a different codepoint
  assert('Prolactin unit uses \u00b5', prolactin?.unit === '\u00b5g/l');
  // Verify unit string matches the conversion usUnit normalization
  const prolConv = UNIT_CONVERSIONS['hormones.prolactin'];
  assert('Prolactin has conversion', prolConv != null);

  // ═══════════════════════════════════════
  // 5. Schema consistency checks
  // ═══════════════════════════════════════
  console.log('5. Schema consistency');

  let schemaErrors = 0;
  for (const [catKey, cat] of Object.entries(MARKER_SCHEMA)) {
    for (const [mKey, marker] of Object.entries(cat.markers || {})) {
      const fullKey = `${catKey}.${mKey}`;
      if (marker.refMin != null && marker.refMax != null
        && (marker.refMin > marker.refMax || (marker.refMin === marker.refMax && marker.rangePolicy !== 'target'))) {
        schemaErrors++;
        console.error(`Schema: ${fullKey} refMin ${marker.refMin} >= refMax ${marker.refMax}`);
      }
      if (marker.refMin_f != null && marker.refMax_f != null
        && (marker.refMin_f > marker.refMax_f || (marker.refMin_f === marker.refMax_f && marker.rangePolicy !== 'target'))) {
        schemaErrors++;
        console.error(`Schema: ${fullKey} refMin_f ${marker.refMin_f} >= refMax_f ${marker.refMax_f}`);
      }
    }
  }
  assert('All ref ranges valid (min < max, or exact target)', schemaErrors === 0, `${schemaErrors} errors`);

  // Optimal ranges consistency
  let optErrors = 0;
  for (const [key, opt] of Object.entries(OPTIMAL_RANGES)) {
    if (opt.optimalMin != null && opt.optimalMax != null && opt.optimalMin >= opt.optimalMax) {
      optErrors++;
      console.error(`Optimal: ${key} min ${opt.optimalMin} >= max ${opt.optimalMax}`);
    }
  }
  assert('All optimal ranges valid (min < max)', optErrors === 0, `${optErrors} errors`);
  assert('Evidence-audited adequacy and lower-risk bands remain explicit',
    OPTIMAL_RANGES['biochemistry.bicarbonate']?.optimalMin === 22
      && OPTIMAL_RANGES['biochemistry.bicarbonate']?.optimalMax === 26
      && OPTIMAL_RANGES['electrolytes.selenium']?.optimalMin === 1.01
      && OPTIMAL_RANGES['electrolytes.selenium']?.optimalMax === 1.65
      && OPTIMAL_RANGES['vitamins.vitaminB6']?.optimalMin === 30
      && OPTIMAL_RANGES['vitamins.vitaminB6']?.optimalMax === 125
      && OPTIMAL_RANGES['vitamins.vitaminC']?.optimalMin === 50
      && OPTIMAL_RANGES['vitamins.vitaminC']?.optimalMax === 114
      && OPTIMAL_RANGES['calculatedRatios.crpHdlRatio']?.optimalMax === 0.02);

  // ═══════════════════════════════════════
  // 6. CSS checks
  // ═══════════════════════════════════════
  console.log('6. CSS fixes');

  const css = ['styles.css', 'css/import.css', 'css/modal-shared.css', 'css/context-profile.css', 'css/data-protection.css', 'css/chat-panel.css', 'css/chat-panel-open.css', 'css/chat-personality.css', 'css/chat-messages.css', 'css/chat-composer.css', 'css/chat-onboarding.css', 'css/chat-responsive.css', 'css/chat-actions.css', 'css/chat-mobile.css', 'css/chat-redesign.css', 'css/chat-redesign-open.css'].map(read).join('\n');

  // No duplicate @keyframes shimmer
  const shimmerMatches = css.match(/@keyframes shimmer/g);
  assert('Only one @keyframes shimmer', shimmerMatches?.length === 1, `found ${shimmerMatches?.length}`);

  // Toggle slider uses CSS variable not #fff
  assert('Toggle slider uses var(--bg-primary)',
    css.includes('.chat-toggle-slider::before') && !css.includes('chat-toggle-slider::before') ||
    css.includes('var(--bg-primary)'));
  // More precise check
  const sliderIdx = css.indexOf('.chat-toggle-slider::before');
  const sliderBlock = css.substring(sliderIdx, css.indexOf('}', sliderIdx));
  assert('Slider no hardcoded #fff', !sliderBlock.includes('#fff'));

  // Refresh button CSS exists
  const catalogSource = read('/js/components/ContextCardCatalog.svelte');
  assert('Context refresh button has generated scoped Tailwind styling',
    catalogSource.includes('ctx-refresh-all-btn {CONTEXT_ACTION} {CONTEXT_FOCUS}')
    && css.includes('.gb\\:context-catalog\\:bg-secondary-surface'));

  // PII edit button CSS exists
  assert('.pii-edit-btn in CSS', css.includes('.pii-edit-btn'));

  // Import modal max-width
  assert('#import-modal max-width 840px', css.includes('#import-modal') && css.includes('840px'));

  // ═══════════════════════════════════════
  // 7. Tour steps
  // ═══════════════════════════════════════
  console.log('7. Tour verification');

  const tourSrc = read('/js/tour.js');
  // Count TOUR_STEPS entries
  const stepMatches = tourSrc.match(/\{ target:/g);
  assert('8 tour steps', (stepMatches?.length as number) >= 8, `found ${stepMatches?.length}`);
  // Import entry point step
  assert('Tour has header import step', tourSrc.includes(".header-import-btn"));
  // Profile button step
  assert('Tour has profile button step', tourSrc.includes('.profile-compact-btn'));

  // ═══════════════════════════════════════
  // 8. PII edit button
  // ═══════════════════════════════════════
  console.log('8. PII edit button');

  const piiReviewSrc = read('/js/pii-review.js');
  assert('PII edit button in HTML', piiReviewSrc.includes('pii-edit-btn'));
  assert('PII edit button wired to switchToEditMode',
    piiReviewSrc.includes('pii-edit-btn') && piiReviewSrc.includes('switchToEditMode'));

  // ═══════════════════════════════════════
  // 9. Chat clear resets header
  // ═══════════════════════════════════════
  console.log('9. Chat clear fixes');

  const chatSrc = read('/js/chat-history.js');
  // clearChatHistory should call updateChatHeaderTitle
  const clearIdx = chatSrc.indexOf('export async function clearChatHistory');
  const clearBlock = chatSrc.substring(clearIdx, chatSrc.indexOf('\n}', clearIdx));
  assert('clearChatHistory calls updateChatHeaderTitle', clearBlock.includes('updateChatHeaderTitle'));
  assert('clearChatHistory calls updateDiscussButton', clearBlock.includes('updateDiscussButton'));

  // ═══════════════════════════════════════
  // 10. Sidebar date filtering
  // ═══════════════════════════════════════
  console.log('10. Sidebar date filtering');

  const navSrc = read('/js/nav.js');
  assert('buildSidebar imports filterDatesByRange', navSrc.includes('filterDatesByRange'));
  assert('buildSidebar calls filterDatesByRange', navSrc.includes('filterDatesByRange(data)'));

  const dataSrc = read('/js/data-view-controls.js');
  const setDateIdx = dataSrc.indexOf('function setDateRange');
  const setDateBlock = dataSrc.substring(setDateIdx, dataSrc.indexOf('\n}', setDateIdx));
  assert('setDateRange rebuilds sidebar', setDateBlock.includes('buildDataSidebar'));

  // ═══════════════════════════════════════
  // 11. Context card state preservation
  // ═══════════════════════════════════════
  console.log('11. Context card state');

  const ctxSrc = read('/js/context-cards.js');
  assert('saveAndRefresh preserves details state', ctxSrc.includes("welcome-context-details") && ctxSrc.includes('sessionStorage'));
  assert('refreshAllHealthDots function exists', ctxSrc.includes('function refreshAllHealthDots'));
  assert('refreshAllHealthDots is a module API', typeof contextCards.refreshAllHealthDots === 'function');
  assert('context-card APIs stay off window', !('refreshAllHealthDots' in window));
  const { renderHTML: renderCatalog } = await import('../js/components/ContextCardCatalog.svelte.html.js');
  const catalogView = { renderId: 'integration-catalog', embedded: false, subtitle: '', addedCount: 0, cards: [], demo: null, notes: '', refresh: true };
  assert('Authored context catalog exposes refresh only when enabled',
    renderCatalog({ view: catalogView }).includes('data-context-card-action="refresh-all-health-dots"')
    && !renderCatalog({ view: { ...catalogView, refresh: false } }).includes('data-context-card-action="refresh-all-health-dots"'));

  // saveAndRefresh must trigger a re-render of the current view — BroadcastChannel
  // does not deliver postMessage back to the sender, so single-tab users see no
  // UI update without an explicit navigate() call. Issue #123.
  const saveRefreshMatch = ctxSrc.match(/export function saveAndRefresh\([^)]*\)\s*\{([\s\S]*?)^\}/m);
  assert('saveAndRefresh body found', !!saveRefreshMatch);
  if (saveRefreshMatch) {
    const body = saveRefreshMatch[1]!;
    assert('saveAndRefresh calls navigate for in-tab re-render (#123)',
      body.includes('refreshAfterContextCommit(msg);')
        && sourceFunctionHasStatement(ctxSrc, 'saveAndRefresh', 'refreshAfterContextCommit(msg);')
        && sourceFunctionHasStatement(ctxSrc, 'refreshAfterContextCommit',
          "navigateContextCardView(activeNav?.dataset.category || 'dashboard');"),
      'without this, saved context card values stay hidden until reload');
  }

  // Runtime check: save mutates state → re-render → summary text appears in DOM.
  // SKIPPED in Node — needs a real DOM for showDashboard's innerHTML writes;
  // covered end-to-end by Playwright. Gate on `process.versions.node` (only
  // truthy in Node) — clean cross-environment skip.
  const _rtState = state;
  const _isNode = typeof process !== 'undefined' && !!process.versions?.node;
  if (!_isNode && typeof contextCards.saveAndRefresh === 'function' && _rtState) {
    const sv_stress = _rtState.importedData?.stress;
    try {
      const { navigate } = await import('../js/views.js');
      navigate('dashboard');
      await new Promise(r => setTimeout(r, 50));
      // Stress card should exist (context cards always render on dashboard)
      const stressCardBefore = document.querySelector('.profile-context-cards');
      if (stressCardBefore) {
        // Simulate a save: mutate state then call saveAndRefresh (same path as saveStress)
        _rtState.importedData.stress = { level: 'moderate', sources: ['work'], management: ['exercise'], note: '' };
        contextCards.saveAndRefresh('Stress profile saved', 'stress');
        await new Promise(r => setTimeout(r, 50));
        // After re-render, the stress card body should contain the summary text
        // produced by getStressSummary: "moderate stress — work — manages: exercise"
        const cardsAfter = document.querySelector('.profile-context-cards');
        const cardsText = cardsAfter ? cardsAfter.textContent : '';
        assert('card body reflects saved stress level after saveAndRefresh (#123)',
          cardsText.includes('moderate stress') && cardsText.includes('work'),
          `cards text was: ${cardsText.slice(0, 200)}`);
      }
    } finally {
      // Restore pre-test state
      if (_rtState?.importedData) {
        if (sv_stress !== undefined) _rtState.importedData.stress = sv_stress;
        else delete (_rtState.importedData as { stress?: unknown }).stress;
      }
    }
  }

  // ═══════════════════════════════════════
  // 12. PDF filename storage
  // ═══════════════════════════════════════
  console.log('12. PDF filename storage');

  const importSrc = read('/js/pdf-import-commit.js');
  assert('confirmImport stores sourceFile', importSrc.includes('entry.sourceFile = result.fileName'));

  const originalEntries = state.importedData.entries;
  try {
    state.importedData.entries = [{ date: '2026-01-01', markers: { 'biochemistry.glucose': 5 }, sourceFile: 'legacy <file>.pdf' }];
    const { getDataEntriesSnapshot } = await import('../js/settings-records-view.js');
    assert('Settings Data includes literal sourceFile metadata',
      getDataEntriesSnapshot().manual[0]?.source === 'legacy markers not tied to an import file · legacy <file>.pdf');
  } finally { state.importedData.entries = originalEntries; }
  const recordsSource = read('/js/components/DataEntriesSettings.svelte');
  assert('Settings Data uses escaped Svelte text for source metadata',
    recordsSource.includes('{entry.source}') && !recordsSource.includes('{@html'));

  // ═══════════════════════════════════════
  // 13. Both-range mode on cards
  // ═══════════════════════════════════════
  console.log('13. Both-range display');

  const categoryViewRenderersSrc = read('/js/category-view-renderers.js');
  // Chart card should show both ranges
  assert('Chart card handles both mode',
    categoryViewRenderersSrc.includes("state.rangeMode === 'both'") && categoryViewRenderersSrc.includes('marker.optimalMin') && categoryViewRenderersSrc.includes('marker.refMin'));
  // FA card should show both ranges
  const { renderFattyAcidsView } = await import('../js/category-view-renderers.js');
  const previousRangeMode = state.rangeMode;
  let bothRangeText: string | null | undefined;
  try {
    state.rangeMode = 'both';
    const rangeDOM = new JSDOM(renderFattyAcidsView({ markers: {
      synthetic: { name: 'Synthetic FA', values: [4], unit: '%', refMin: 1, refMax: 8, optimalMin: 2, optimalMax: 6 },
    } }, 'fattyAcids'));
    bothRangeText = rangeDOM.window.document.querySelector('.fa-card-ref')?.textContent;
    rangeDOM.window.close();
  } finally { state.rangeMode = previousRangeMode; }
  assert('FA card handles both mode', bothRangeText === 'Ref: 1 – 8 · Opt: 2 – 6');

  // ═══════════════════════════════════════
  // 14. Onboarding trim fix
  // ═══════════════════════════════════════
  console.log('14. Onboarding trim');

  const onboardingViewSrc = read('/js/onboarding-view.js');
  assert('Sex extraction uses .trim()', /\.textContent\??\.trim\(\)\.toLowerCase\(\)/.test(onboardingViewSrc));

  // ═══════════════════════════════════════
  // 15. Conversion factor spot checks
  // ═══════════════════════════════════════
  console.log('15. Conversion factor validation');

  // Verify specific factors against medical literature
  assert('FT4 factor 0.07769', UNIT_CONVERSIONS['thyroid.ft4']?.factor === 0.07769);
  assert('FT3 factor 0.6513', UNIT_CONVERSIONS['thyroid.ft3']?.factor === 0.6513);
  assert('T3 total factor 65.13 (nmol/l→ng/dl)', UNIT_CONVERSIONS['thyroid.t3total']?.factor === 65.13);
  assert('T4 total same factor as FT4', UNIT_CONVERSIONS['thyroid.t4total']?.factor === 0.07769);
  assert('Transferrin factor 100 (g/l→mg/dl)', UNIT_CONVERSIONS['iron.transferrin']?.factor === 100);
  assert('TIBC factor matches iron', UNIT_CONVERSIONS['iron.tibc']?.factor === UNIT_CONVERSIONS['iron.iron']?.factor);
  assert('MCHC factor 0.1 (g/l→g/dl)', UNIT_CONVERSIONS['hematology.mchc']?.factor === 0.1);
  assert('ApoB factor 100 (g/l→mg/dl)', UNIT_CONVERSIONS['lipids.apoB']?.factor === 100);
  assert('Ceruloplasmin factor 100', UNIT_CONVERSIONS['proteins.ceruloplasmin']?.factor === 100);
  assert('Diff pct factor 100', UNIT_CONVERSIONS['differential.neutrophilsPct']?.factor === 100);

  // Factor-1 markers should not transform values
  assert('Ferritin factor 1', UNIT_CONVERSIONS['iron.ferritin']?.factor === 1);
  assert('IGF-1 factor 1', UNIT_CONVERSIONS['hormones.igf1']?.factor === 1);
  assert('Prolactin factor 1', UNIT_CONVERSIONS['hormones.prolactin']?.factor === 1);
  assert('PSA factor 1', UNIT_CONVERSIONS['tumorMarkers.psa']?.factor === 1);
  assert('Osteocalcin factor 1', UNIT_CONVERSIONS['boneMetabolism.osteocalcin']?.factor === 1);

  // ═══════════════════════════════════════
  // 16. No markers with SI units left unconverted
  // ═══════════════════════════════════════
  console.log('16. Conversion coverage check');

  // These new markers explicitly use the same whole-percent or unitless value
  // in every profile. Verify that contract before adding them to the inventory.
  const immuneIdentityKeys = [
    'lymphocyteSubsets.cd3Pct', 'lymphocyteSubsets.cd4Pct',
    'lymphocyteSubsets.cd8Pct', 'lymphocyteSubsets.cd19Pct', 'lymphocyteSubsets.nkCellsPct',
    'calculatedRatios.cd4Cd8Ratio', 'calculatedRatios.lmr',
  ];
  const { UNIT_PROFILE_IDS, resolveMarkerUnitProfile, convertCanonicalToDisplay, convertDisplayToCanonical } = await import('../js/unit-profiles.js');
  for (const key of immuneIdentityKeys) {
    const [category, marker] = key.split('.');
    const unit = key.endsWith('Pct') ? '%' : '';
    assert(`${key} has an explicit canonical identity unit`, MARKER_SCHEMA[category!]!.markers[marker!]!.unit === unit);
    for (const profile of UNIT_PROFILE_IDS) {
      const resolved = resolveMarkerUnitProfile(key, profile);
      assert(`${key} keeps its unit in ${profile}`, resolved.isIdentity && resolved.unit === unit);
      for (const value of key.endsWith('Pct') ? [0.5,40] : [0.5,2]) {
        assert(`${key} preserves ${value} in ${profile}`, convertCanonicalToDisplay(key,value,profile) === value);
        assert(`${key} restores ${value} from ${profile}`, convertDisplayToCanonical(key,value,profile) === value);
      }
    }
  }

  // Markers that DON'T need conversion (same unit US/SI or unitless)
  const noConvNeeded = new Set([
    ...immuneIdentityKeys,
    // mmol/l electrolytes (= mEq/L for monovalent ions)
    'electrolytes.sodium', 'electrolytes.potassium', 'electrolytes.chloride',
    // Lp(a) mass stays in mg/dL in both profiles; molar Lp(a) and active B12 stay nmol/L and pmol/L.
    'lipids.lpA', 'lipids.lpAMass', 'vitamins.activeB12',
    // Same unit in US
    'hormones.shbg', 'hormones.lh', 'hormones.fsh',
    'thyroid.tsh',
    'proteins.hsCRP', 'biochemistry.cystatinC', 'biochemistry.gfrCystatin',
    'biochemistry.bicarbonate', 'biochemistry.osmolality',
    'coagulation.homocysteine', 'coagulation.fibrinogen', 'coagulation.dDimer',
    'coagulation.pt', 'coagulation.inr', 'coagulation.aptt',
    'biochemistry.lactate', 'biochemistry.pyruvate',
    'iron.solubleTransferrinReceptor', 'proteins.neurofilamentLight',
    'proteins.esr', 'hormones.renin',
    'thyroid.reverseT3', 'thyroid.tpoAb', 'thyroid.tgAb', 'thyroid.trab',
    'vitamins.methylmalonicAcid', 'diabetes.fructosamine', 'calculatedRatios.cholHdlRatio',
    'vitamins.vitaminB1', 'vitamins.vitaminB6',
    // Unitless or % — no conversion
    'hormones.fai', 'hormones.freeTestosteronePercentage', 'hormones.bioactiveTestosteronePercentage',
    'iron.transferrinSat',
    // Activity units identical in US/SI
    'hormones.hCG',
    'hematology.rdwcv', 'hematology.hematocrit',
    'calculatedRatios.tgHdlRatio', 'calculatedRatios.ldlHdlRatio',
    'calculatedRatios.apoBapoAIRatio', 'calculatedRatios.nlr',
    'calculatedRatios.plr', 'calculatedRatios.mlr', 'calculatedRatios.deRitisRatio',
    'calculatedRatios.copperZincRatio', 'calculatedRatios.bunCreatRatio',
    'calculatedRatios.freeWaterDeficit', 'calculatedRatios.crpHdlRatio',
    'calculatedRatios.atherogenicIndexPlasma', 'calculatedRatios.tygIndex',
    'calculatedRatios.albuminGlobulinRatio', 'calculatedRatios.fib4Index',
    'calculatedRatios.systemicImmuneInflammationIndex', 'calculatedRatios.anionGap',
    'calculatedRatios.lhFshRatio', 'calculatedRatios.estimatedWholeBloodViscosity',
    'calculatedRatios.phenoAge', 'calculatedRatios.bortzAge', 'calculatedRatios.biologicalAge',
    // Standard units same in US (fl, pg, 10^9/l, 10^12/l, %)
    'hematology.wbc', 'hematology.rbc', 'hematology.mcv', 'hematology.mch',
    'hematology.platelets', 'hematology.mpv', 'hematology.pdw', 'hematology.pct',
    'hematology.reticulocytes', 'hematology.reticulocytesPct', 'hematology.immatureGranulocytes',
    'hematology.immatureGranulocytesPct',
    'differential.neutrophils', 'differential.lymphocytes',
    'differential.monocytes', 'differential.eosinophils', 'differential.basophils',
    // eGFR (ml/s vs ml/min is display convention, not a conversion)
    'biochemistry.egfr',
    // Glucose and insulin metabolism (HOMA-IR is unitless)
    'diabetes.insulin', 'diabetes.homaIR',
    // CRP (mg/l same unit US/SI)
    'proteins.crp',
    // Urinalysis (unitless)
    'urinalysis.ph', 'urinalysis.specificGravity',
    // Body Composition (%, unitless, or cm² — same in US; kg→lbs has conversion)
    'bodyComposition.bodyFatPct', 'bodyComposition.bmiDexa',
    'bodyComposition.androidFatPct', 'bodyComposition.gynoidFatPct',
    'bodyComposition.agRatio', 'bodyComposition.visceralFatArea',
    // Bone Density (g/cm², T/Z-scores — universal units)
    'boneDensity.bmdSpine', 'boneDensity.bmdFemurTotal', 'boneDensity.bmdFemurNeck',
    'boneDensity.tScoreSpine', 'boneDensity.tScoreFemurTotal', 'boneDensity.tScoreFemurNeck',
    'boneDensity.zScoreSpine', 'boneDensity.zScoreFemurTotal', 'boneDensity.zScoreFemurNeck',
  ]);

  for (const system of ['EU', 'US'] as const) {
    const lpAMass = resolveMarkerUnitProfile('lipids.lpAMass', system);
    assert('Lp(a) mass preserves mg/dL in ' + system, lpAMass.unit?.toLowerCase() === 'mg/dl' && lpAMass.isIdentity);
  }
  let unconverted = [];
  for (const [catKey, cat] of Object.entries(MARKER_SCHEMA)) {
    for (const mKey of Object.keys(cat.markers || {})) {
      const fullKey = `${catKey}.${mKey}`;
      if (!UNIT_CONVERSIONS[fullKey] && !noConvNeeded.has(fullKey)) {
        unconverted.push(fullKey);
      }
    }
  }
  assert('No SI markers left unconverted', unconverted.length === 0,
    unconverted.length > 0 ? `Missing: ${unconverted.join(', ')}` : 'All covered');

  // ═══════════════════════════════════════
  // Results
  // ═══════════════════════════════════════
console.log(`\nResults: ${legacyAssertions.pass} passed, ${legacyAssertions.fail} failed, ${legacyAssertions.pass + legacyAssertions.fail} total`);
process.exit(legacyAssertions.fail > 0 ? 1 : 0);
