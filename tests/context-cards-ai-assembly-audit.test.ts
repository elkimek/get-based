// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { state } from '../js/state.js';
import {
  configureProfileRuntimeDeps,
  createDefaultProfileData,
  initProfilesCache,
  profileStorageKey,
  saveProfiles,
  setProfileHeight,
  setProfileLocation,
} from '../js/profile.js';
import { invalidateActiveDataCache } from '../js/data.js';
import {
  getCachedLabContext,
  getLabContextFingerprint,
  invalidateLabContextCache,
  setCachedLabContext,
  setGeneticsInventoryInAIContext,
  setGeneticsPriorityInAIContext,
  setGeneticsSummaryInAIContext,
  setInsightContextCardsEnabled,
  setLabMarkersContextEnabled,
  setLightSunContextEnabled,
  setNutritionContextEnabled,
  setWearableContextEnabled,
} from '../js/lab-context-settings.js';
import { buildLabContext } from '../js/lab-context.js';
import { buildSunContext, configureSunContext, getSunSessionDetail, getSunSessionsSlice } from '../js/sun-context.js';
import { computeSunCorrelations, getSunCorrelations } from '../js/sun-correlations.js';
import { buildGeneticsContext, detectMtDNAMismatch } from '../js/dna.js';
import { configureDnaRuntimeDeps } from '../js/dna-runtime.js';
import { buildBiologyProfileContext } from '../js/profile-context.js';
import {
  buildBiologyScoreContextFingerprint,
  configureBiologyScoreContextAIDeps,
  generateBiologyScoreContextReview,
} from '../js/biology-score-context-ai.js';
import {
  configureContextCardHealthDots,
  getCardFingerprint,
  loadContextHealthDots,
} from '../js/context-card-health-dots.js';
import { buildContextChangeTimeline } from '../js/lab-context-change-timeline.js';
import { hasCardContent } from '../js/utils.js';
import { getConditionsSummary, getGoalsSummary, isContextFilled } from '../js/context-card-summaries.js';
import { getContextSummary } from '../js/chat-context-summary.js';
import { configureContextCardLifestyleRuntimeDeps } from '../js/context-card-lifestyle-runtime.js';
import { addHealthGoal, openHealthGoalsEditor } from '../js/context-health-goals-view.js';
import { recordLabPanelState } from '../js/lab-panel-deletions.js';
import { loadCycleModule } from '../js/health-data-loader.js';
import { configureDnaModuleBridge, getDnaModuleFunction } from '../js/dna-runtime-bridge.js';
import * as aiRouting from '../js/ai-feature-routing.js';
import { contextStatusElement, contextStatusFixture } from './helpers/context-card-status-fixture.js';

const initialState = {
  currentProfile: state.currentProfile,
  importedData: state.importedData,
  profileSex: state.profileSex,
  profileDob: state.profileDob,
  unitSystem: state.unitSystem,
  rangeMode: state.rangeMode,
  nutritionSummary: state.nutritionSummary,
};

const defaultSunDeps = configureSunContext();
const defaultDnaDeps = configureDnaRuntimeDeps();
const defaultDotDeps = configureContextCardHealthDots();
const defaultBioAiDeps = configureBiologyScoreContextAIDeps();
const defaultProfileRuntimeDeps = configureProfileRuntimeDeps();
const defaultLifestyleRuntimeDeps = configureContextCardLifestyleRuntimeDeps();

function resetAllTogglesToDefault() {
  setInsightContextCardsEnabled(true);
  setLabMarkersContextEnabled(true);
  setLightSunContextEnabled(true);
  setWearableContextEnabled(true);
  setNutritionContextEnabled(true);
  setGeneticsSummaryInAIContext(true);
  setGeneticsPriorityInAIContext(true);
  setGeneticsInventoryInAIContext(false);
}

beforeEach(async () => {
  localStorage.clear();
  document.body.innerHTML = '';
  state.currentProfile = 'audit-ctx-profile';
  state.importedData = createDefaultProfileData();
  state.profileSex = 'female';
  state.profileDob = '1988-05-10';
  state.unitSystem = 'EU';
  state.rangeMode = 'optimal';
  state.nutritionSummary = null;
  await saveProfiles([{
    id: 'audit-ctx-profile',
    name: 'Audit Profile',
    sex: 'female',
    dob: '1988-05-10',
    location: { country: '', zip: '' },
    tags: [],
    notes: '',
    status: 'active',
    avatar: null,
    height: null,
    heightUnit: 'cm',
    createdAt: Date.now(),
    lastUpdated: Date.now(),
    pinned: false,
  }]);
  await initProfilesCache();
  resetAllTogglesToDefault();
  invalidateActiveDataCache();
  invalidateLabContextCache();
  globalThis.dispatchEvent(new Event('labcharts-profile-switched'));
});

afterEach(() => {
  vi.restoreAllMocks();
  configureSunContext(defaultSunDeps);
  configureDnaRuntimeDeps(defaultDnaDeps);
  configureContextCardHealthDots(defaultDotDeps);
  configureBiologyScoreContextAIDeps(defaultBioAiDeps);
  configureProfileRuntimeDeps(defaultProfileRuntimeDeps);
  configureContextCardLifestyleRuntimeDeps(defaultLifestyleRuntimeDeps);
  state.currentProfile = initialState.currentProfile;
  state.importedData = initialState.importedData;
  state.profileSex = initialState.profileSex;
  state.profileDob = initialState.profileDob;
  state.unitSystem = initialState.unitSystem;
  state.rangeMode = initialState.rangeMode;
  state.nutritionSummary = initialState.nutritionSummary;
  localStorage.clear();
  document.body.innerHTML = '';
  invalidateActiveDataCache();
  invalidateLabContextCache();
});

describe('P0-1: sun-context & sun-correlations cross-source gating and tombstone filtering', () => {
  it('gates 25-OH-D, sleep_score, genetics, and lab correlations on toggles and filters tombstones', () => {
    const now = Date.now();
    const W = 7 * 86_400_000;
    const weekDate = (w: number) => new Date(now - w * W - 86_400_000).toISOString().slice(0, 10);
    const sunSessions = [0, 1, 2, 3, 4, 5].map(w => ({
      id: `s-${w}`,
      startedAt: now - w * W - 3_600_000,
      endedAt: now - w * W - 1_800_000,
      durationMin: 30,
      doses: { vitamin_d: 10 + (5 - w) * 5, circadian: 1000 },
      safety: { medFraction: 0.2, fitzpatrick: 'III' },
      atmosphere: { uvIndex: 5 },
      bodyExposure: { preset: 'tshirt', fraction: 0.3 },
    }));
    const entries = [5, 4, 3, 2, 1, 0].map(w => ({
      panelId: `panel-${w}`,
      date: weekDate(w),
      markers: { 'vitamins.vitaminD': 40 + (5 - w) * 10 },
      updatedAt: 100,
    }));
    const tombstonedPanel = {
      panelId: 'tombstoned-panel',
      date: new Date(now - 3600_000).toISOString().slice(0, 10),
      markers: { 'vitamins.vitaminD': 999 },
      updatedAt: 100,
    };
    entries.push(tombstonedPanel);
    entries.push({
      panelId: 'marker-tombstoned',
      date: new Date(now - 1800_000).toISOString().slice(0, 10),
      markers: { 'vitamins.vitaminD': 888 },
      updatedAt: 100,
      deletedMarkers: { 'vitamins.vitaminD': 200 },
    } as never);

    const seenGenetics: unknown[] = [];
    configureSunContext({
      vitaminDIUPerSession: (au: number, _fitz: unknown, _uvi: unknown, _rot: unknown, genetics: unknown) => {
        seenGenetics.push(genetics);
        return au * 10;
      },
    });

    Object.assign(state.importedData, {
      sunSessions,
      entries,
      wearableSummary: {
        metrics: {
          sleep_score: { latest: 80, baseline: 84, rolling: { d7: 78 }, trend30d: 'flat' },
        },
      },
      genetics: {
        snps: { rs2228570: { gene: 'VDR', genotype: 'TT', effect: 'moderate' } },
      },
    });
    recordLabPanelState(state.importedData as never, tombstonedPanel, true, 500);

    // Enabled baseline: non-tombstoned 25-OH-D (90 nmol/L -> 36 ng/mL) shown, tombstoned 999/888 excluded.
    const enabledCtx = buildSunContext({ tier: 'standard' });
    expect(enabledCtx).toContain('25-OH-D 36 ng/mL (90 nmol/L)');
    expect(enabledCtx).not.toContain('999 nmol/L');
    expect(enabledCtx).not.toContain('888 nmol/L');
    expect(enabledCtx).toContain('7d sleep score 78');
    expect(enabledCtx).toContain('Sun-channel × biomarker correlations');
    expect(seenGenetics.some(g => g !== null)).toBe(true);

    // Disable lab-markers, wearables, and genetics-priority: none of those may leak into sun context.
    setLabMarkersContextEnabled(false);
    setWearableContextEnabled(false);
    setGeneticsPriorityInAIContext(false);
    seenGenetics.length = 0;

    const gatedCtx = buildSunContext({ tier: 'standard' });
    expect(gatedCtx).not.toContain('25-OH-D');
    expect(gatedCtx).not.toContain('sleep score');
    expect(gatedCtx).not.toContain('Sun-channel × biomarker correlations');
    expect(seenGenetics.every(g => g === null)).toBe(true);
    expect(getSunCorrelations().pairs).toEqual([]);
    expect(computeSunCorrelations({ weeks: 12 }).pairs).toEqual([]);

    // ignoreContextToggles: true restores toggles, while STILL filtering tombstoned labs!
    seenGenetics.length = 0;
    const overrideCtx = buildSunContext({ tier: 'standard', ignoreContextToggles: true });
    expect(overrideCtx).toContain('25-OH-D 36 ng/mL (90 nmol/L)');
    expect(overrideCtx).not.toContain('999 nmol/L');
    expect(overrideCtx).not.toContain('888 nmol/L');
    expect(overrideCtx).toContain('7d sleep score 78');
    expect(overrideCtx).toContain('Sun-channel × biomarker correlations');
    expect(seenGenetics.some(g => g !== null)).toBe(true);
    expect(getSunCorrelations({ ignoreContextToggles: true }).pairs.length).toBeGreaterThan(0);

    // Deleting dates removes them from correlations too.
    (state.importedData as Record<string, unknown>)._deleted = {
      entries: entries.slice(0, 4).map(e => e.date),
    };
    expect(getSunCorrelations({ ignoreContextToggles: true }).pairs).toEqual([]);
  });
});

describe('P0-2: dna.ts, dna-mtdna.ts, and profile-context.ts genetics disclosure gating', () => {
  const sampleGenetics = {
    apoe: 'ε3/ε4',
    mtdna: {
      haplogroup: 'L2',
      coupling: {
        level: 'tight',
        label: 'Tightly coupled',
        shortLabel: 'tightly coupled',
        climate: 'Tropical',
        description: 'High ATP efficiency.',
        implications: 'Sensitive to cold/low-UV.',
        matchedLatBands: [0],
      },
    },
    snps: {
      rs429358: { gene: 'APOE', variant: 'Cys112Arg', genotype: 'TC', category: 'lipids', effect: 'moderate', note: 'APOE ε4 component', markers: ['lipids.ldl'] },
      rs7412: { gene: 'APOE', variant: 'Arg158Cys', genotype: 'CC', category: 'lipids', effect: 'none', note: 'APOE ε3 reference', markers: ['lipids.ldl'] },
      rs1801133: { gene: 'MTHFR', variant: 'C677T', genotype: 'TT', category: 'methylation', effect: 'significant', note: 'Reduced MTHFR activity', markers: ['coagulation.homocysteine'] },
    },
  };

  it('gates SNP count header, hasSnpEvidenceContext, mtDNA header, and APOE rsIDs', () => {
    // Summary only: no SNP count header, no Genome evidence guide, mtDNA and APOE included.
    const summaryOnly = buildGeneticsContext(sampleGenetics, null, {
      includeGenomeSummary: true,
      includePriorityFindings: false,
      includeSnpInventory: false,
    });
    expect(summaryOnly).toContain('mtDNA L2');
    expect(summaryOnly).toContain('APOE: ε3/ε4');
    expect(summaryOnly).not.toMatch(/\d+ SNPs/);
    expect(summaryOnly).not.toContain('Genome evidence guide');

    // Priority + inventory without genome summary: no mtDNA header, no APOE haplotype, no rs429358/rs7412!
    const noSummary = buildGeneticsContext(sampleGenetics, null, {
      includeGenomeSummary: false,
      includePriorityFindings: true,
      includeSnpInventory: true,
    });
    expect(noSummary).toContain('1 SNPs');
    expect(noSummary).not.toContain('3 SNPs');
    expect(noSummary).not.toContain('mtDNA');
    expect(noSummary).not.toContain('APOE');
    expect(noSummary).not.toContain('rs429358');
    expect(noSummary).not.toContain('rs7412');
    expect(noSummary).toContain('rs1801133');
    expect(noSummary).toContain('Genome evidence guide');
  });

  it('gates detectMtDNAMismatch on light-sun || insight-cards toggles unless ignored', () => {
    configureDnaRuntimeDeps({ getLatitudeFromLocation: () => '50-60° (northern)' });

    setLightSunContextEnabled(false);
    setInsightContextCardsEnabled(false);
    expect(detectMtDNAMismatch(sampleGenetics)).toBeNull();
    expect(detectMtDNAMismatch(sampleGenetics, { ignoreContextToggles: true })?.mismatch).toBe(true);

    const ctxWhenBothOff = buildGeneticsContext(sampleGenetics, null, {
      includeGenomeSummary: true,
      includePriorityFindings: false,
    });
    expect(ctxWhenBothOff).not.toContain('ENVIRONMENT MISMATCH');

    setLightSunContextEnabled(true);
    expect(detectMtDNAMismatch(sampleGenetics)?.mismatch).toBe(true);
    setLightSunContextEnabled(false);
    setInsightContextCardsEnabled(true);
    expect(detectMtDNAMismatch(sampleGenetics)?.mismatch).toBe(true);
  });

  it('requires genetics-summary for any APOE signal in profile-context.ts', () => {
    state.importedData.genetics = sampleGenetics as never;
    const withoutSummary = buildBiologyProfileContext(state, {
      contextSourceEnabled: slug => slug !== 'genetics-summary',
    });
    expect(withoutSummary.genetic.apoe).toBe('');
    expect(withoutSummary.genetic.genes.has('APOE')).toBe(false);
    expect(withoutSummary.genetic.lipidRisk).toBe(false);
    expect(withoutSummary.genetic.flags.some(f => /APOE/i.test(f))).toBe(false);
    expect(withoutSummary.genetic.methylationRisk).toBe(true);
    expect(withoutSummary.genetic.snpCount).toBe(1);

    const withSummary = buildBiologyProfileContext(state, {
      contextSourceEnabled: () => true,
    });
    expect(withSummary.genetic.apoe).toBe('ε3/ε4');
    expect(withSummary.genetic.lipidRisk).toBe(true);
  });
});

describe('P0-3 & P3-15: biology-score-context-ai demographics gating and diet.burping', () => {
  it('gates profileSex and profileDob on insight-cards in fingerprint and review prompt, and includes burping', async () => {
    const prompts: string[] = [];
    configureBiologyScoreContextAIDeps({
      hasAIProvider: () => true,
      isAIPaused: () => false,
      callClaudeAPI: async ({ messages }) => {
        prompts.push(String(messages[0]?.content ?? ''));
        return { text: JSON.stringify({ summary: 'Reviewed context.', suggestions: [] }) };
      },
    });
    state.importedData.diet = { burping: 'frequent' } as never;

    setInsightContextCardsEnabled(false);
    state.profileSex = 'female';
    state.profileDob = '1988-05-10';
    const fpOff1 = buildBiologyScoreContextFingerprint({ dates: [], categories: {} });
    state.profileSex = 'male';
    state.profileDob = '1970-01-01';
    const fpOff2 = buildBiologyScoreContextFingerprint({ dates: [], categories: {} });
    expect(fpOff2).toBe(fpOff1);

    await generateBiologyScoreContextReview({ dates: [], categories: {} });
    expect(prompts[0]).not.toContain('"male"');
    expect(prompts[0]).not.toContain('1970-01-01');
    expect(prompts[0]).not.toContain('burping');

    setInsightContextCardsEnabled(true);
    const fpOn1 = buildBiologyScoreContextFingerprint({ dates: [], categories: {} });
    state.profileDob = '1975-06-15';
    const fpOn2 = buildBiologyScoreContextFingerprint({ dates: [], categories: {} });
    expect(fpOn2).not.toBe(fpOn1);

    await generateBiologyScoreContextReview({ dates: [], categories: {} });
    expect(prompts[1]).toContain('"male"');
    expect(prompts[1]).toContain('1975-06-15');
    expect(prompts[1]).toContain('"burping": "frequent"');
  });
});

describe('P0-4: sun-context-session-tools Light & Sun toggle enforcement', () => {
  it('always enforces isLightSunContextEnabled on getSunSessionsSlice and getSunSessionDetail without caller bypass', () => {
    const recent = Date.now() - 3_600_000;
    state.importedData.sunSessions = [{
      id: 'sun-1',
      startedAt: recent,
      endedAt: recent + 1_800_000,
      durationMin: 30,
      doses: { vitamin_d: 100 },
      bodyExposure: { preset: 'tshirt', fraction: 0.3, regions: ['arms'] },
    }] as never;

    setLightSunContextEnabled(false);
    expect(getSunSessionsSlice({ days: 30 })).toEqual([]);
    expect(getSunSessionDetail('sun-1')).toBeNull();
    // Caller-supplied ignoreContextToggles must NOT bypass the agent-facing privacy gate.
    expect((getSunSessionsSlice as (opts: Record<string, unknown>) => unknown[])({ days: 30, ignoreContextToggles: true })).toEqual([]);
    expect((getSunSessionDetail as (id: string, opts?: Record<string, unknown>) => unknown)('sun-1', { ignoreContextToggles: true })).toBeNull();

    setLightSunContextEnabled(true);
    expect(getSunSessionsSlice({ days: 30 })).toHaveLength(1);
    expect(getSunSessionDetail('sun-1')?.id).toBe('sun-1');
  });
});

describe('P1-5: context-card-health-dots disclosure fingerprint, EMF, and toggle cache isolation', () => {
  it('includes disclosure fingerprint and emfAssessment in fingerprints, treats EMF as assessable, and avoids poisoning cache when disabled', async () => {
    const fpBeforeToggle = getCardFingerprint('diet');
    setLabMarkersContextEnabled(false);
    expect(getCardFingerprint('diet')).not.toBe(fpBeforeToggle);
    setLabMarkersContextEnabled(true);

    const envFpEmpty = getCardFingerprint('environment');
    state.importedData.emfAssessment = {
      assessments: [{
        id: 'emf-1',
        date: '2026-05-01',
        rooms: [{ name: 'Bedroom', sleeping: true, measurements: { rf: { value: 20, unit: 'µW/m²' } } }],
      }],
    } as never;
    const envFpWithEmf = getCardFingerprint('environment');
    expect(envFpWithEmf).not.toBe(envFpEmpty);

    // EMF-only environment card is assessable even when environment and entries are empty.
    state.importedData.environment = null;
    state.importedData.entries = [];
    contextStatusFixture(document.body, ['environment', 'lightCircadian', 'diet']);
    vi.spyOn(aiRouting, 'hasAssistantFeatureProvider').mockReturnValue(true);
    vi.spyOn(aiRouting, 'getAssistantFeatureIdentity').mockReturnValue({
      provider: 'ollama', modelId: 'llama3', modelDisplay: 'Llama 3', subscription: false,
    } as never);
    const callAI = vi.spyOn(aiRouting, 'callAssistantFeatureAI').mockResolvedValue({
      text: JSON.stringify({
        environment: { dot: 'yellow', tip: 'Elevated RF in bedroom', summary: 'Bedroom RF measured' },
        lightCircadian: { dot: 'green', tip: 'Good morning sun', summary: 'Morning sun' },
        diet: { dot: 'gray', tip: '', summary: '' },
      }),
    } as never);
    configureContextCardHealthDots({
      buildLabContext: () => '[section:environment]EMF[/section:environment]\n[section:lightCircadian]Light[/section:lightCircadian]',
      isActiveDemoProfile: () => false,
    });

    await loadContextHealthDots();
    expect(callAI).toHaveBeenCalledTimes(1);
    const cacheKey = profileStorageKey(state.currentProfile, 'contextHealth');
    const savedBeforeDisable = JSON.parse(localStorage.getItem(cacheKey)!);
    expect(savedBeforeDisable.dots.environment).toBe('yellow');
    expect(savedBeforeDisable.dots.lightCircadian).toBe('green');

    // Disabling both insight-cards and light-sun must NOT call AI and must NOT poison cached dots with gray.
    callAI.mockClear();
    setInsightContextCardsEnabled(false);
    setLightSunContextEnabled(false);
    await loadContextHealthDots();
    expect(callAI).not.toHaveBeenCalled();
    expect(contextStatusElement('dot', 'environment')?.classList.contains('ctx-health-dot-gray')).toBe(true);
    const savedAfterDisable = JSON.parse(localStorage.getItem(cacheKey)!);
    expect(savedAfterDisable.dots.environment).toBe('yellow');
    expect(savedAfterDisable.dots.lightCircadian).toBe('green');
  });
});

describe('P1-6: lab-context-settings fingerprint, profile setters, and lazy-module cache invalidation', () => {
  it('tracks profile height, location/latitude, and Light & Sun collections and invalidates cache on setters and lazy loads', async () => {
    const fp0 = getLabContextFingerprint();

    const invalidateSpy = vi.fn();
    configureProfileRuntimeDeps({ invalidateProfileContextCache: invalidateSpy });

    await setProfileHeight('audit-ctx-profile', 180, 'cm');
    expect(invalidateSpy).toHaveBeenCalledTimes(1);
    const fpHeight = getLabContextFingerprint();
    expect(fpHeight).not.toBe(fp0);

    await setProfileLocation('audit-ctx-profile', 'Czechia', '11000');
    expect(invalidateSpy).toHaveBeenCalledTimes(2);
    const fpLoc = getLabContextFingerprint();
    expect(fpLoc).not.toBe(fpHeight);

    state.importedData.sunSessions = [{ id: 's1', startedAt: 1000, endedAt: 2000 }] as never;
    const fpSun = getLabContextFingerprint();
    expect(fpSun).not.toBe(fpLoc);

    state.importedData.lightAudits = [{ id: 'a1', date: '2026-05-01', label: 'Home' }] as never;
    const fpAudit = getLabContextFingerprint();
    expect(fpAudit).not.toBe(fpSun);

    // Loading cycle module invalidates labContextCache.
    setCachedLabContext('stale-fp', 'stale-context');
    expect(getCachedLabContext('stale-fp')).toBe('stale-context');
    await loadCycleModule();
    expect(getCachedLabContext('stale-fp')).toBeNull();
  });
});

describe('P1-7: lab-context-change-timeline allows lightCircadian when includeLightContext is true', () => {
  it('emits lightCircadian history even when insight cards are off, and withholds it when light context is off', () => {
    const history = [
      { field: 'diet', date: '2026-04-01', snapshot: { type: 'Mediterranean' } },
      { field: 'lightCircadian', date: '2026-04-02', snapshot: { amLight: '30m outdoor' } },
    ];
    const fmtDate = (d: string | undefined) => d || 'unknown';

    const lightOnly = buildContextChangeTimeline(history, {
      includeInsightCards: false,
      includeLightContext: true,
      fmtDate,
    });
    expect(lightOnly).toContain('Light & Circadian');
    expect(lightOnly).not.toContain('Diet & Digestion');

    const insightOnly = buildContextChangeTimeline(history, {
      includeInsightCards: true,
      includeLightContext: false,
      fmtDate,
    });
    expect(insightOnly).toContain('Diet & Digestion');
    expect(insightOnly).not.toContain('Light & Circadian');

    const both = buildContextChangeTimeline(history, {
      includeInsightCards: true,
      includeLightContext: true,
      fmtDate,
    });
    expect(both).toContain('Diet & Digestion');
    expect(both).toContain('Light & Circadian');
  });
});

describe('P2-8, P2-9, P2-10, P2-12, P3-13, P3-14: utils, summaries, and lab-context-assembly', () => {
  it('P2-9: hasCardContent trims strings, ignores false, recurses plain objects; summaries surface flags & legacy goals', () => {
    expect(hasCardContent({ note: '   ', breakfast: '  ' })).toBe(false);
    expect(hasCardContent({ flags: { lowMuscleMass: false, hormoneTherapy: false }, conditions: [], note: '' })).toBe(false);
    expect(hasCardContent({ flags: { lowMuscleMass: true }, conditions: [] })).toBe(true);
    expect(hasCardContent({ nested: { a: '', b: false, c: [] } })).toBe(false);
    expect(hasCardContent({ nested: { a: ' value ' } })).toBe(true);

    state.importedData.diagnoses = { conditions: [], familyHistory: [], note: '', flags: { lowMuscleMass: false } };
    expect(isContextFilled('diagnoses')).toBe(false);
    state.importedData.diagnoses = { conditions: [], familyHistory: [], note: '', flags: { lowMuscleMass: true } };
    expect(isContextFilled('diagnoses')).toBe(true);
    expect(getConditionsSummary(state.importedData.diagnoses)).toContain('Low muscle mass');

    // Legacy { goals } object supported across summaries, isContextFilled, fingerprint, and lab context.
    (state.importedData as Record<string, unknown>).healthGoals = { goals: 'Improve deep sleep' };
    expect(isContextFilled('healthGoals')).toBe(true);
    expect(getGoalsSummary()).toBe('Improve deep sleep');
    expect(getCardFingerprint('healthGoals')).toBeTruthy();

    // Empty lightCircadian object with no location must NOT emit [section:lightCircadian].
    state.importedData.lightCircadian = { amLight: '   ', evening: [], note: ' ' } as never;
    const ctx = buildLabContext({ ignoreContextToggles: true });
    expect(ctx).toContain('Improve deep sleep');
    expect(ctx).not.toContain('[section:lightCircadian]');
  });

  it('P2-8 & P2-10: serializes mc.note and p.notes and never emits Invalid Date', () => {
    state.profileSex = 'female';
    state.profileDob = 'not-a-valid-dob';
    state.importedData.notes = [{ date: 'bad-date', text: 'Note with malformed date' }] as never;
    state.importedData.menstrualCycle = {
      cycleLength: 28,
      periodLength: 5,
      regularity: 'regular',
      flow: 'moderate',
      note: 'Tracked consistently this year',
      periods: [
        { startDate: '2026-04-01', endDate: '', endDateKnown: false, flow: 'moderate', notes: 'Mild cramping day 1' },
        { startDate: '2026-03-01', endDate: 'not-a-date', flow: 'light', notes: 'Very light cycle' },
      ],
    } as never;
    state.importedData.emfAssessment = {
      assessments: [{
        id: 'emf-invalid-date',
        date: 'not-a-date',
        rooms: [{
          name: 'Bedroom',
          sleeping: true,
          measurements: {
            rfMicrowave: { value: 15, unit: 'µW/m²', meter: 'Safe and Sound Pro II' },
            acMagnetic: { value: null, unit: 'nT', meter: 'Trifield TF2' },
          },
        }],
        interpretation: { date: 'not-a-date', text: 'Check bedroom router.' },
      }],
    } as never;

    const ctx = buildLabContext({ ignoreContextToggles: true });
    expect(ctx).not.toContain('Invalid Date');
    expect(ctx).not.toContain('age: NaN');
    expect(ctx).toContain('Tracked consistently this year');
    expect(ctx).toContain('Mild cramping day 1');
    expect(ctx).toContain('end not reported');
    // P3-14: EMF meter + meter-only record
    expect(ctx).toContain('(meter: Safe and Sound Pro II)');
    expect(ctx).toContain('value not recorded (meter: Trifield TF2)');
    expect(ctx).toContain('AI Interpretation (recent):');
  });

  it('P2-12: zero-meal nutrition window does not suppress diet typical meals or contaminants when ignoreContextToggles is true', () => {
    state.importedData.diet = {
      type: 'Omnivore',
      breakfast: 'Tuna toast',
      lunch: 'Rice bowl with swordfish',
    } as never;
    state.importedData.nutritionContextDays = 7;
    state.nutritionSummary = {
      totalMeals: 20,
      windows: { d7: { meals: 0 }, d30: { meals: 20 } },
      contextByDays: { d7: '' },
    } as never;

    const ctx = buildLabContext({ ignoreContextToggles: true });
    expect(ctx).toContain('Breakfast: Tuna toast');
    expect(ctx).toContain('Lunch: Rice bowl with swordfish');
  });

  it('P3-13: forwards activeContextCards to buildGeneticsContext when ignoreContextToggles is true', () => {
    const origBuildGenetics = getDnaModuleFunction('buildGeneticsContext');
    expect(typeof origBuildGenetics).toBe('function');

    state.importedData.entries = [{ date: '2026-04-01', markers: { 'biochemistry.glucose': 5.0 } }] as never;
    state.importedData.genetics = {
      snps: {
        rs1801133: {
          gene: 'MTHFR',
          variant: 'C677T',
          genotype: 'TT',
          category: 'methylation',
          effect: 'significant',
          note: 'Folate context',
          markers: ['coagulation.homocysteine'],
        },
      },
    } as never;
    setLightSunContextEnabled(false);
    setInsightContextCardsEnabled(false);

    const capturedOpts: Array<Record<string, unknown>> = [];
    configureDnaModuleBridge({
      buildGeneticsContext: (genetics: unknown, markers: unknown, opts: Record<string, unknown>) => {
        capturedOpts.push(opts);
        return origBuildGenetics!(genetics as never, markers as never, opts as never);
      },
    });
    try {
      buildLabContext({ ignoreContextToggles: true });
    } finally {
      configureDnaModuleBridge({ buildGeneticsContext: origBuildGenetics });
    }

    expect(capturedOpts).toHaveLength(1);
    expect(capturedOpts[0]!.ignoreContextToggles).toBe(true);
    expect(capturedOpts[0]!.activeContextCards).toEqual(
      expect.arrayContaining(['lightCircadian', 'diet', 'sleepRest', 'stress', 'exercise', 'diagnoses']),
    );
  });
});

describe('P2-11: context-health-goals-view refreshes dashboard on × / Escape / backdrop close when dirty', () => {
  it('refreshes dashboard after saved mutation on × and Escape/backdrop close, but not when clean', async () => {
    const navigateSpy = vi.fn();
    configureContextCardLifestyleRuntimeDeps({ closeModal: vi.fn(), navigate: navigateSpy });

    const sheetLink = document.createElement('link');
    sheetLink.rel = 'stylesheet';
    sheetLink.dataset.contextEditorStylesheet = '';
    Object.defineProperty(sheetLink, 'sheet', { value: {} });
    document.head.appendChild(sheetLink);
    document.body.innerHTML = `
      <div class="nav-item active" data-category="dashboard"></div>
      <div id="main-content"><div></div></div>
      <div id="modal-overlay" class="modal-overlay"><div id="detail-modal"></div></div>
    `;

    // 1. Open and close cleanly via × -> no refresh.
    await openHealthGoalsEditor();
    const closeBtn1 = document.querySelector<HTMLButtonElement>('button[aria-label="Close Health Goals"]');
    expect(closeBtn1).toBeTruthy();
    closeBtn1!.click();
    expect(navigateSpy).not.toHaveBeenCalled();

    // 2. Open, save a goal, then close via × -> refreshes dashboard!
    await openHealthGoalsEditor();
    const input = document.querySelector<HTMLInputElement>('#goal-text-input');
    expect(input).toBeTruthy();
    input!.value = 'Lower ApoB';
    input!.dispatchEvent(new Event('input', { bubbles: true }));
    await addHealthGoal();
    const closeBtn2 = document.querySelector<HTMLButtonElement>('button[aria-label="Close Health Goals"]');
    closeBtn2!.click();
    expect(navigateSpy).toHaveBeenCalledTimes(1);
    expect(navigateSpy).toHaveBeenCalledWith('dashboard');

    // 3. Open, save another goal, then close via Escape / backdrop (overlay loses .show) -> refreshes dashboard!
    navigateSpy.mockClear();
    await openHealthGoalsEditor();
    const input2 = document.querySelector<HTMLInputElement>('#goal-text-input');
    input2!.value = 'Sleep 8 hours';
    input2!.dispatchEvent(new Event('input', { bubbles: true }));
    await addHealthGoal();
    const overlay = document.getElementById('modal-overlay')!;
    overlay.classList.remove('show');
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(navigateSpy).toHaveBeenCalledTimes(1);
    expect(navigateSpy).toHaveBeenCalledWith('dashboard');
  });
});

describe('P3-16: chat-context-summary matches "- Light audits:" bullet in [section:sun]', () => {
  it('reports audits detail when [section:sun] includes a "- Light audits:" line', () => {
    const ctx = `[section:sun]
## Light & Sun lens

### Lifelight summary
- Outdoor sessions: 0 · device sessions: 0 · devices in library: 0

### Indoor light environment
- Rooms tracked: 1
- Light audits: 2 before/after · 4 eye-level
[/section:sun]
`;
    const summary = getContextSummary(ctx);
    const sunArea = summary.find(area => area.label === 'Light & Sun');
    expect(sunArea).toBeDefined();
    expect(sunArea!.detail).toContain('indoor');
    expect(sunArea!.detail).toContain('audits');

    const headingOnly = `[section:sun]
## Light & Sun lens
### Light audits
- Kitchen: 120 lux
[/section:sun]
`;
    expect(getContextSummary(headingOnly).find(a => a.label === 'Light & Sun')?.detail).toContain('audits');

    const inlineMentionOnly = `[section:sun]
## Light & Sun lens
- Note mentioning ### Light audits inline should not match
[/section:sun]
`;
    expect(getContextSummary(inlineMentionOnly).find(a => a.label === 'Light & Sun')?.detail).not.toContain('audits');
  });

  it('keeps dashboard mtDNA latitude comparison visible when both Light & Sun and Insight Context Cards are disabled', async () => {
    const { loadDnaModule } = await import('../js/health-data-loader.js');
    const { createDashboardWidgetRenderers } = await import('../js/dashboard-widget-renderers.js');
    await loadDnaModule();
    configureDnaRuntimeDeps({ getLatitudeFromLocation: () => '50-60° (northern)' });
    state.importedData.genetics = {
      mtdna: {
        haplogroup: 'L2',
        coupling: {
          level: 'tight',
          label: 'Tightly coupled',
          shortLabel: 'tightly coupled',
          climate: 'Tropical',
          description: 'High ATP efficiency.',
          implications: 'Sensitive to cold/low-UV.',
          matchedLatBands: [0],
        },
      },
      snps: {},
    } as never;

    setLightSunContextEnabled(false);
    setInsightContextCardsEnabled(false);

    const renderers = createDashboardWidgetRenderers({});
    const widget = renderers.projectDashboardGenomeWidget();
    expect(widget.kind).toBe('populated');
    if (widget.kind !== 'populated') throw new Error('expected populated genome widget');
    expect(widget.mtdna?.environment?.mismatch).toBe(true);
    expect(widget.mtdna?.environment?.text).toContain('latitude');
  });

  it('matches dashboard quick markers against legacy object healthGoals ({ goals: "..." })', async () => {
    const { createDashboardLabWidgetRenderers } = await import('../js/dashboard-lab-widget-renderers.js');
    const data = {
      dates: ['2026-01-01', '2026-02-01'],
      categories: {
        diabetes: {
          markers: {
            glucose: { name: 'Glucose', unit: 'mmol/L', refMin: 3.9, refMax: 5.5, values: [4.8, 4.8] },
          },
        },
        lipids: {
          markers: {
            ldl: { name: 'LDL', unit: 'mg/dL', refMin: 50, refMax: 130, values: [95, 95] },
          },
        },
      },
    };
    const renderers = createDashboardLabWidgetRenderers({ markerHasData: () => true });

    state.importedData.healthGoals = [] as never;
    const withoutGoal = renderers.projectDashboardQuickMarkersWidget({ data, filteredData: data, keyMarkers: [] });
    expect(withoutGoal.kind).toBe('quick-markers');
    if (withoutGoal.kind !== 'quick-markers') throw new Error('expected quick-markers');

    state.importedData.healthGoals = { goals: 'Improve glucose' } as never;
    const withLegacyGoal = renderers.projectDashboardQuickMarkersWidget({ data, filteredData: data, keyMarkers: [] });
    expect(withLegacyGoal.kind).toBe('quick-markers');
    if (withLegacyGoal.kind !== 'quick-markers') throw new Error('expected quick-markers');
    expect(withoutGoal.rows[0]?.id).toBe('lipids_ldl');
    expect(withLegacyGoal.rows[0]?.id).toBe('diabetes_glucose');
  });
});
