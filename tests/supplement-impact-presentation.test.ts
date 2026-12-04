// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  ai: true,
  supplementsEnabled: true,
  labsEnabled: true,
  activeData: null as { dates?: string[]; categories?: Record<string, { markers: Record<string, { name: string; unit: string; values: Array<number | null>; refMin?: number; refMax?: number }> }> } | null,
}));

vi.mock('../js/state.js', () => ({ state: { currentProfile: 'test-profile', importedData: { supplements: [] } } }));
vi.mock('../js/ai-feature-routing.js', () => ({
  hasAssistantFeatureProvider: () => mocks.ai,
  getAssistantFeatureIdentity: () => ({ provider: 'mock' }),
  callAssistantFeatureAI: vi.fn(),
}));
vi.mock('../js/lab-context-settings.js', () => ({
  isSupplementsMedsContextEnabled: () => mocks.supplementsEnabled,
  isLabMarkersContextEnabled: () => mocks.labsEnabled,
}));
vi.mock('../js/data.js', () => ({
  getActiveData: () => mocks.activeData,
  getFocusCardFingerprint: () => 'fp',
}));
vi.mock('../js/lab-context-disclosure.js', () => ({
  createLabContextDisclosure: () => ({ project: <T,>(value: T) => value }),
}));

import { projectSupplementImpact, renderSupplementImpact } from '../js/supplement-impact.js';
import { renderSupplementImpactView } from '../js/supplement-impact-presentation.js';
import { profileStorageKey } from '../js/profile.js';

beforeEach(() => {
  localStorage.clear();
  mocks.ai = true;
  mocks.supplementsEnabled = true;
  mocks.labsEnabled = true;
  mocks.activeData = {
    dates: ['2024-01-01', '2024-06-01'],
    categories: {
      biochemistry: {
        markers: {
          creatinine: { name: 'Creatinine', unit: 'umol/L', values: [80, 100], refMin: 60, refMax: 105 },
        },
      },
    },
  };
});

afterEach(() => {
  localStorage.clear();
});

describe('supplement impact presentation', () => {
  it('shows accurate hints for missing dates, before-start, after-start, and period-start mismatches', () => {
    mocks.activeData = { dates: ['2024-01-01'], categories: {} };
    expect(projectSupplementImpact({ name: 'Creatine', startDate: '2024-02-01' }, 0))
      .toEqual({ kind: 'hint', hint: 'Needs at least 2 lab dates to compare' });

    mocks.activeData = { dates: ['2024-05-01', '2024-06-01'], categories: {} };
    expect(projectSupplementImpact({ name: 'Creatine', startDate: '2024-02-01' }, 0))
      .toEqual({ kind: 'hint', hint: 'No lab results from before this supplement was started' });

    mocks.activeData = { dates: ['2023-01-01', '2023-06-01'], categories: {} };
    expect(projectSupplementImpact({ name: 'Creatine', startDate: '2024-02-01' }, 0))
      .toEqual({ kind: 'hint', hint: 'No lab results since starting this supplement' });

    // Uses earliest period start when supplement.startDate is stale or missing
    mocks.activeData = { dates: ['2023-06-01', '2024-06-01'], categories: {} };
    expect(projectSupplementImpact({ name: 'Creatine', startDate: '2025-01-01', periods: [{ start: '2024-01-01', end: null }] }, 0))
      .toEqual({ kind: 'hint', hint: 'No significant marker changes detected yet' });
  });

  it('escapes hostile dot classes and summaries without allowing markup breakout', () => {
    const html = renderSupplementImpactView({
      kind: 'analysis',
      dotClass: 'ctx-health-dot-"><img src=x onerror=boom><span class="',
      dotId: 'supp-impact-dot-0',
      refreshIndex: '0',
      summaryClass: 'supp-impact-summary-visible',
      summaryId: 'supp-impact-summary-0',
      summaryText: '<script>alert(1)</script> Literal <img> text',
    });
    const host = document.createElement('div');
    host.innerHTML = html;
    expect(host.querySelector('img, script')).toBeNull();
    expect(host.querySelector('#supp-impact-summary-0')?.textContent).toBe('<script>alert(1)</script> Literal <img> text');
    expect(host.querySelector('.supp-impact-refresh')?.getAttribute('data-supp-action')).toBe('refresh-impact');
  });

  it.each(['labs', 'supplements'] as const)('keeps cached AI summaries hidden when %s disclosure is disabled', excluded => {
    const supp = { id: 'sm_creatine', name: 'Creatine', startDate: '2024-03-01' };
    localStorage.setItem(profileStorageKey('test-profile', 'suppImpact'), JSON.stringify({
      sm_creatine: { fp: 'any', dot: 'green', summary: 'Should remain hidden' },
    }));
    if (excluded === 'labs') mocks.labsEnabled = false;
    else mocks.supplementsEnabled = false;

    const html = renderSupplementImpact(supp, 0);
    expect(html).not.toContain('Should remain hidden');
    expect(html).toContain('Set up an AI provider for impact insights');
  });
});
