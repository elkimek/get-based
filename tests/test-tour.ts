#!/usr/bin/env node
import { hasDirectStartupImports } from './helpers/startup-composition.js';
import { readRepositorySource, readAuthoredRepositorySource } from './helpers/repository-source.js';
import { sourceFunctionHasStatement, sourceFunctionHasEventListenerStatement } from './helpers/native-source-contracts.js';
import { readServiceWorkerSource } from '../scripts/service-worker-source.js';
import { createLegacyAssertions } from './helpers/legacy-assertions.js';
// test-tour.js — Guided tour (spotlight walkthrough). Source-inspection of
// tour.js (structure, TOUR_STEPS content, target-not-found skip logic,
// viewport-clamping math), app shell CSS, main.js, views.js, settings.js,
// service-worker.js.
//
// Run: node tests/test-tour.js  (or via npm test)
//
// DOM-runtime sections (module-export checks + 4-12/15-17 — live tour
// overlay/spotlight/tooltip creation, step navigation, z-index computed
// styles, walkthrough) live in tests/playwright/tour-dom.spec.js on the Playwright
// runner. This file is pure source-inspection — no module import.

import './_node-shim.js';

const read = (rel: string) => readRepositorySource(rel.replace(/^\//, ''), 'utf-8');

const { assert, results: legacyAssertions } = createLegacyAssertions();

console.log('=== Guided Tour Tests ===\n');

// ═══════════════════════════════════════
// 1. Source: tour.js structure
// ═══════════════════════════════════════
console.log('1. Source Inspection');

const tourSrc = read('js/tour.js');
const tourRuntimeSrc = read('js/tour-runtime.js');

assert('tour.js has startTour export', tourSrc.includes('export function startTour'));
assert('tour.js has endTour export', tourSrc.includes('export function endTour'));
assert('tour.js has goToStep function', tourSrc.includes('function goToStep'));
assert('tour.js has positionTooltip function', tourSrc.includes('function positionTooltip'));
assert('tour.js has isTourCompleted function', tourSrc.includes('function isTourCompleted'));
assert('tour.js has visible target helper', tourSrc.includes('function getTourTargetElement'));
assert('tour.js has EMPTY_TOUR_STEPS array', tourSrc.includes('const EMPTY_TOUR_STEPS'));
assert('tour.js has TOUR_STEPS array', tourSrc.includes('const TOUR_STEPS'));
assert('tour.js imports state', tourSrc.includes("import { state } from './state.js'"));
assert('tour.js imports profileStorageKey', tourSrc.includes("import { profileStorageKey } from './profile.js'"));
assert('tour.js imports runtime browser hooks',
  tourSrc.includes("import { getTourComputedStyle, getTourViewportSize, openTourChatPanel, scheduleTourTask } from './tour-runtime.js'"));
assert('tour.js exports testable step navigation', tourSrc.includes('export function goToTourStep'));
assert('tour.js does not publish tour API on window', !tourSrc.includes('Object.assign(window,') && !tourSrc.includes('window._tourGoToStep'));
assert('tour.js keeps direct browser globals behind runtime adapter',
  !/\bwindow(?:\.|\s*\[)/.test(tourSrc));
assert('tour-runtime.js owns viewport style and chat adapters',
  tourRuntimeSrc.includes('export function getTourViewportSize') &&
    tourRuntimeSrc.includes('export function getTourComputedStyle') &&
    tourRuntimeSrc.includes('export function openTourChatPanel') &&
    tourRuntimeSrc.includes('export function scheduleTourTask'));
assert('startTour respects auto flag', sourceFunctionHasStatement(tourSrc, 'runTour', 'if (auto && isTourCompleted(storageKey)) return false;'));
assert('startup auto tours wait behind open modals', tourSrc.includes('function isStartupTourKey(') && sourceFunctionHasStatement(tourSrc, 'runTour', 'if (auto && isStartupTourKey(storageKey) && isStartupNudgeBlocked()) return false;'));
assert('startTour returns whether tour opened', tourSrc.includes('return runTour(TOUR_STEPS') && tourSrc.includes('return true'));
assert('startEmptyTour returns whether empty tour opened', tourSrc.includes('return runTour(EMPTY_TOUR_STEPS') && tourSrc.includes("profileKey('emptyTour')"));
assert('startGuidedTour routes by visible empty state', tourSrc.includes('export function startGuidedTour') && tourSrc.includes("getTourTargetElement('.welcome-primary-panel')"));
assert('endTour stores completed in localStorage', tourSrc.includes("'completed'"));
assert('Overlay click dismisses tour', sourceFunctionHasEventListenerStatement(tourSrc, 'runTour', 'overlay', 'click', 'e', 'if (e.target === overlay) endTour();'));

// ═══════════════════════════════════════
// 2. EMPTY_TOUR_STEPS content
// ═══════════════════════════════════════
console.log('2. Empty Tour Steps Content');

assert('Empty step 1: Welcome (null target)', tourSrc.includes("target: null, title: 'Welcome to getbased'"));
assert('Empty step 2: Guided chat panel', tourSrc.includes("target: '.welcome-primary-panel', title: 'Start Guided Chat'"));
assert('Empty step 3: Demo cards', tourSrc.includes("target: '.demo-cards', title: 'Try a Populated Profile'"));
assert('Empty step 4: Profile button', tourSrc.includes("target: '.profile-compact-btn', title: 'Profiles Stay Separate'"));
assert('Empty step 5: Settings', tourSrc.includes("target: '.settings-btn', title: 'Settings & Connections'"));
assert('Empty tour opens chat after completion', tourSrc.includes("activeTour?.storageKey === profileKey('emptyTour')") && tourSrc.includes('scheduleTourTask') && tourSrc.includes('openTourChatPanel()'));

const emptyStepsStart = tourSrc.indexOf('const EMPTY_TOUR_STEPS');
const appStepsStart = tourSrc.indexOf('const TOUR_STEPS');
const emptyStepsSection = emptyStepsStart >= 0 && appStepsStart > emptyStepsStart
  ? tourSrc.slice(emptyStepsStart, appStepsStart)
  : tourSrc.slice(emptyStepsStart, emptyStepsStart + 2000);
const emptyStepMatches = emptyStepsSection.match(/\{ target:/g);
assert('Exactly 5 steps in EMPTY_TOUR_STEPS', emptyStepMatches && emptyStepMatches.length === 5, `found ${emptyStepMatches ? emptyStepMatches.length : 0}`);

// ═══════════════════════════════════════
// 2b. TOUR_STEPS content (data dashboard, 9 entries checked below)
// ═══════════════════════════════════════
console.log('2b. Data Tour Steps Content');

assert('Step 1: Welcome (null target)', tourSrc.includes("target: null, title: 'Welcome to getbased'"));
assert('Step 2: Import controls', tourSrc.includes("target: '.header-import-btn, #drop-zone', title: 'Import Health Data'"));
assert('Step 3: Profile button', tourSrc.includes("target: '.profile-compact-btn', title: 'Profiles & Demo Data'"));
assert('Step 4: Lens navigation', tourSrc.includes("target: '.nav-item[data-category=\"labs\"], #sidebar-toggle, .m-tabbar', title: 'Five Lenses'"));
assert('Step 5: Dashboard overview', tourSrc.includes("target: '.dashboard-greeting', title: 'Dashboard Overview'"));
assert('Step 6: Widget customization', tourSrc.includes("target: '.dashboard-sticky-actions', title: 'Customize Widgets'"));
assert('Step 7: Display tweaks', tourSrc.includes("target: '.tweaks-btn', title: 'Display Tweaks'"));
assert('Step 8: Settings', tourSrc.includes("target: '.settings-btn', title: 'Settings & Connections'"));
assert('Step 9: Chat targets', tourSrc.includes("target: '#chat-fab, #chat-panel.open', title: 'Ask AI'"));

const tourStepsStart = tourSrc.indexOf('const TOUR_STEPS');
const cycleStepsStart = tourSrc.indexOf('const CYCLE_TOUR_STEPS');
const tourStepsSection = tourStepsStart >= 0 && cycleStepsStart > tourStepsStart
  ? tourSrc.slice(tourStepsStart, cycleStepsStart)
  : tourSrc.slice(tourStepsStart, tourStepsStart + 2000);
const stepMatches = tourStepsSection.match(/\{ target:/g);
assert('Exactly 9 steps in TOUR_STEPS', stepMatches && stepMatches.length === 9, `found ${stepMatches ? stepMatches.length : 0}`);

// Section 3 (module-export checks) + sections 4-12, 15-17 (live DOM tour
// overlay/spotlight/tooltip creation, step navigation, z-index computed
// styles, viewport clamping, walkthrough) live in tests/playwright/tour-dom.spec.js.

// ═══════════════════════════════════════
// 13. Target not found — skip behavior
// ═══════════════════════════════════════
console.log('13. Target Not Found — Skip Behavior');

assert('Skips to next step when target missing', sourceFunctionHasStatement(tourSrc, 'goToStep', 'if (!el) { if (!isLast) goToStep(index + 1); else endTour(); return; }'));
assert('Ends tour if last step target missing', sourceFunctionHasStatement(tourSrc, 'goToStep', 'if (!el) { if (!isLast) goToStep(index + 1); else endTour(); return; }'));
assert('Uses scrollIntoView on target', tourSrc.includes('scrollIntoView'));
assert('Filters hidden/offscreen targets', tourSrc.includes('getTourTargetElement(s.target)') && tourSrc.includes('rect.right > 0'));

// ═══════════════════════════════════════
// 14. Viewport clamping logic
// ═══════════════════════════════════════
console.log('14. Viewport Clamping');

assert('Clamps left >= 12px', tourSrc.includes('Math.max(12, Math.min(left'));
assert('Clamps top >= 12px', tourSrc.includes('Math.max(12, Math.min(top'));
assert('Clamps right to vw - tw - 12', tourSrc.includes('vw - tw - 12'));
assert('Clamps bottom to vh - th - 12', tourSrc.includes('vh - th - 12'));
assert('Handles bottom position', tourSrc.includes("position === 'bottom'"));
assert('Handles right position', tourSrc.includes("position === 'right'"));
assert('Handles left position', tourSrc.includes("position === 'left'"));
assert('Handles top position', tourSrc.includes("position === 'top'"));
assert('Has fallback placement', tourSrc.includes('Fallback: place below'));

// ═══════════════════════════════════════
// 18. CSS styles
// ═══════════════════════════════════════
console.log('18. CSS Styles');

const tourClasses = read('js/tour-classes.ts');
const tourVariants = read('css/tour.tailwind.css');
const tourComponent = read('js/components/TourPresentation.svelte');

assert('CSS has #tour-overlay rule', tourVariants.includes(':where(&)#tour-overlay'));
assert('CSS overlay: z-index 500', tourClasses.includes('gb:tour-overlay:[z-index:500]'));
assert('CSS has #tour-spotlight rule', tourVariants.includes(':where(&)#tour-spotlight'));
assert('CSS spotlight: z-index 501', tourClasses.includes('gb:tour-spotlight:[z-index:501]'));
assert('CSS spotlight: box-shadow 9999px dimming', tourClasses.includes('[box-shadow:0_0_0_9999px_rgba(0,0,0,0.65)]'));
assert('CSS spotlight: transition for smooth movement', tourClasses.includes('gb:tour-spotlight:[transition:all_0.3s_ease]'));
assert('CSS spotlight: pointer-events none', tourClasses.includes('gb:tour-spotlight:[pointer-events:none]'));
assert('CSS has #tour-tooltip rule', tourVariants.includes(':where(&)#tour-tooltip'));
assert('CSS tooltip: z-index 502', tourClasses.includes('gb:tour-tooltip:[z-index:502]'));
assert('CSS tooltip: max-width 340px', tourClasses.includes('gb:tour-tooltip:[max-width:340px]'));
assert('CSS tooltip h4: font-family var(--font-display)', tourVariants.includes('#tour-tooltip h4:where(&)') && tourClasses.includes('gb:tour-heading:[font-family:var(--font-display)]'));
assert('CSS tooltip p: color var(--text-secondary)', tourVariants.includes('#tour-tooltip p:where(&)') && tourClasses.includes('gb:tour-copy:[color:var(--text-secondary)]'));
assert('CSS has .tour-nav', tourComponent.includes("c('tour-nav')") && tourClasses.includes("'tour-nav':"));
assert('CSS has .tour-dots', tourComponent.includes("c('tour-dots')") && tourClasses.includes("'tour-dots':"));
assert('CSS has .tour-dot (8px circle)', tourClasses.includes('gb:tour-ui:[width:8px] gb:tour-ui:[height:8px] gb:tour-ui:[border-radius:50%]'));
assert('CSS has .tour-dot.active', tourVariants.includes('tour-active (&.active)') && tourClasses.includes('gb:tour-ui:tour-active:[background:var(--accent)]'));
assert('CSS has .tour-btns', tourComponent.includes("c('tour-btns')") && tourClasses.includes("'tour-btns':"));
assert('CSS has .tour-btn base', tourComponent.includes("c('tour-btn tour-btn-secondary')") && tourClasses.includes("'tour-btn':"));
assert('CSS has .tour-btn-primary (gradient)', tourClasses.includes('gb:tour-ui:[background:var(--accent-gradient)]'));
assert('CSS has .tour-btn-secondary (transparent)', tourClasses.includes('gb:tour-ui:[background:transparent]'));
assert('CSS has mobile tooltip override (480px)', tourVariants.includes('tour-phone (@media (max-width: 480px))') && tourClasses.includes('gb:tour-phone:tour-tooltip:[max-width:calc(100vw_-_32px)]'));
assert('CSS has mobile/coarse tour button touch target', tourVariants.includes('@media (max-width: 480px), (pointer: coarse)') && tourClasses.includes('gb:tour-touch:tour-ui:[min-height:44px]'));

// ═══════════════════════════════════════
// 19. main.js wiring
// ═══════════════════════════════════════
console.log('19. main.js Wiring');

const mainSrc = read('js/main-runtime.js');
const appFeatureModulesSrc = read('js/app-feature-modules.js');
const appUiShellModulesSrc = read('js/app-ui-shell-modules.js');
const appEventsSrc = readAuthoredRepositorySource('js/app-event-listeners.js');

assert('main-runtime.js imports every startup module in order', hasDirectStartupImports(mainSrc));
assert('app-feature-modules.js delegates UI shell modules', appFeatureModulesSrc.includes("import './app-ui-shell-modules.js'"));
assert('app-ui-shell-modules.js imports tour.js', appUiShellModulesSrc.includes("import './tour.js'"));
assert('app-event-listeners.js Escape checks #tour-overlay', appEventsSrc.includes('tour-overlay'));
assert('app-event-listeners.js imports endTour()', appEventsSrc.includes("import { endTour } from './tour.js'"));
assert('app-event-listeners.js Escape calls imported endTour()', appEventsSrc.includes('if (tourOverlay) { endTour(); return; }'));
const tourEscIdx = appEventsSrc.indexOf('tour-overlay');
const confirmEscIdx = appEventsSrc.indexOf('confirm-dialog-overlay');
assert('Tour Escape check before confirm dialog', tourEscIdx > 0 && tourEscIdx < confirmEscIdx);

// ═══════════════════════════════════════
// 20. dashboard-page-view.js auto-trigger
// ═══════════════════════════════════════
console.log('20. dashboard-page-view.js Auto-Trigger');

const dashboardPageViewSrc = read('js/dashboard-page-view.js').replace(/if \(!document\.body\.classList\.contains\('chat-autostart-reserved'\)\)\s+return;/g, "if (!document.body.classList.contains('chat-autostart-reserved')) return;");

assert('dashboard-page-view.js imports tour starters',
  dashboardPageViewSrc.includes("import { startEmptyTour as defaultStartEmptyTour, startTour as defaultStartTour } from './tour.js'"));
assert('dashboard-page-view.js calls injected startTour dependency',
  dashboardPageViewSrc.includes('startTour(true)'));
assert('dashboard-page-view.js calls injected startEmptyTour dependency',
  dashboardPageViewSrc.includes('startEmptyTour(true)'));
const emptyTourTimerMatch = /setTimeout\(\(\) => \{[\s\S]{0,400}startEmptyTour\(true\)[\s\S]{0,80}\}, 100\)/.exec(dashboardPageViewSrc);
assert('Empty first visit starts empty tour before chat onboarding',
  dashboardPageViewSrc.includes("const shouldAutoStartEmptyTour = !localStorage.getItem(profileStorageKey(state.currentProfile, 'emptyTour'))") &&
  !!emptyTourTimerMatch &&
  dashboardPageViewSrc.includes('if (!shouldAutoStartEmptyTour && state.chatHistory.length === 0)'));
assert('Cancelled chat onboarding timer cannot reopen a dismissed panel',
  dashboardPageViewSrc.includes("if (!document.body.classList.contains('chat-autostart-reserved')) return;"));
const setupIdx = dashboardPageViewSrc.indexOf('setupDropZone()');
const emptyTourIdx = emptyTourTimerMatch ? emptyTourTimerMatch.index : -1;
const tourIdx = dashboardPageViewSrc.indexOf('startTour(true)');
assert('startEmptyTour called after setupDropZone', setupIdx > 0 && emptyTourIdx > setupIdx);
assert('startTour called after setupDropZone', setupIdx > 0 && tourIdx > setupIdx);

// ═══════════════════════════════════════
// 21. settings.js — Take a Tour button
// ═══════════════════════════════════════
console.log('21. Settings — Take a Tour');

const settingsSrc = read('js/settings.js');
const settingsDisplaySrc = read('js/components/DisplaySettings.svelte');

assert('Settings has "Guided Tour" button', settingsDisplaySrc.includes('Guided Tour'));
assert('Settings routes Guided Tour through delegated action',
  settingsDisplaySrc.includes('data-settings-action="start-guided-tour"'));
assert('settings.js delegated handler calls startGuidedTour(false)',
  /start-guided-tour[\s\S]{0,160}startGuidedTour\(false\)/.test(settingsSrc));
assert('settings.js closes modal before tour', settingsSrc.includes('closeSettingsModal()'));
assert('settings.js uses setTimeout for tour delay',
  /setTimeout\(\(\) => startGuidedTour\(false\), 300\)/.test(settingsSrc));
assert('Tour button in Display tab panel', read('js/settings-display-panel.js').includes('id="settings-tab-display"') && read('js/settings-display-panel.js').includes('mount(DisplaySettings') && settingsDisplaySrc.includes('Guided Tour'));

// ═══════════════════════════════════════
// 22. service-worker.js
// ═══════════════════════════════════════
console.log('22. Service Worker');

const swSrc = readServiceWorkerSource(relative => read(relative));

assert('SW APP_SHELL includes /js/tour.js', swSrc.includes("'/js/tour.js'"));
assert('SW APP_SHELL includes /js/tour-runtime.js', swSrc.includes("'/js/tour-runtime.js'"));
assert('SW uses importScripts for version', swSrc.includes("importScripts('/version.js')"));
assert('SW CACHE_NAME uses semver', swSrc.includes('`labcharts-v${self.APP_VERSION}`'));

console.log(`\nResults: ${legacyAssertions.pass} passed, ${legacyAssertions.fail} failed, ${legacyAssertions.pass + legacyAssertions.fail} total`);
process.exit(legacyAssertions.fail > 0 ? 1 : 0);
