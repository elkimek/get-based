// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MitoEvidenceMatch } from '../js/supplement-warnings.js';
import type { SupplementDomainRecord } from '../js/supplement-medication-domain.js';

const fixture = vi.hoisted(() => ({
  supplements: [] as SupplementDomainRecord[],
  warnings: [] as MitoEvidenceMatch[],
  calls: [] as unknown[][],
  loaded: true,
  load: Promise.resolve(null) as Promise<unknown>,
}));

vi.mock('../js/state.js', () => ({ state: { importedData: { get supplements() { return fixture.supplements; } } } }));
vi.mock('../js/supplement-warnings.js', async importActual => {
  const actual = await importActual<typeof import('../js/supplement-warnings.js')>();
  return {
    ...actual,
    hasMitoCompoundData: () => fixture.loaded,
    preloadMitoCompoundData: () => { fixture.calls.push(['preload']); return fixture.load; },
    scanSupplementsForWarnings: (rows: unknown) => {
      fixture.calls.push(['scan', JSON.parse(JSON.stringify(rows))]);
      return fixture.warnings;
    },
  };
});

import { askAIMitoContext, renderSupplementsSection } from '../js/supplement-dashboard.js';

function makeWarning(overrides: Partial<MitoEvidenceMatch> = {}): MitoEvidenceMatch {
  return {
    id: 'evidence-1',
    match: 'example',
    type: 'mitochondrial-evidence',
    compound: 'Example',
    category: 'supplement',
    productNames: ['Example tracked'],
    matchedTerms: ['example'],
    matchedField: 'product name',
    url: 'https://pubmed.ncbi.nlm.nih.gov/123/',
    searchUrl: 'https://pubmed.ncbi.nlm.nih.gov/?term=Example',
    pmid: 123,
    studyType: 'human_cells',
    studyLabel: 'Human cells / ex vivo',
    direction: 'adverse',
    scopeLabel: '',
    model: 'Human cells',
    exposure: 'In-vitro exposure',
    limitations: 'No clinical dose inference',
    title: 'Primary study title',
    summary: 'Claim-level finding',
    ...overrides,
  };
}

function parse(html: string) {
  const host = document.createElement('template');
  host.innerHTML = html;
  return host.content;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2024-04-15T12:00:00Z'));
  fixture.calls = [];
  fixture.loaded = true;
  fixture.supplements = [];
  fixture.warnings = [];
  document.body.innerHTML = '';
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('supplement dashboard presentation', () => {
  it('renders empty, history, and scheduled states cleanly', () => {
    const empty = parse(renderSupplementsSection());
    expect(empty.querySelector('.supp-empty')?.textContent).toBe('No supplements or medications tracked yet');
    expect(empty.querySelector('.supp-history-count')).toBeNull();

    fixture.supplements = [{ name: 'Old', startDate: '2020-01-01', endDate: '2020-02-01' }];
    const history = parse(renderSupplementsSection());
    expect(history.querySelector('.supp-history-count')?.textContent).toBe('1 saved in history');
    expect(history.querySelector('.supp-empty')?.textContent).toContain('Nothing active today');

    fixture.supplements = [{ name: 'Future', startDate: '2099-01-01', endDate: null }];
    const scheduled = parse(renderSupplementsSection());
    expect(scheduled.querySelector('.supp-empty')?.textContent).toContain('1 scheduled');
  });

  it('renders timeline bars, cycling gaps, and accessible interactive rows', () => {
    fixture.supplements = [
      {
        name: 'Magnesium Glycinate, 120 capsules',
        type: 'supplement',
        dosage: '200 mg',
        periods: [
          { start: '2024-01-01', end: '2024-02-01' },
          { start: '2024-03-01', end: null },
        ],
      },
      { name: 'Metformin', type: 'medication', startDate: '2024-02-15', endDate: null },
    ];
    const dom = parse(renderSupplementsSection());
    const rows = [...dom.querySelectorAll('.supp-bar-row')];
    expect(rows).toHaveLength(2);
    expect(rows[0]!.getAttribute('role')).toBe('button');
    expect(rows[0]!.getAttribute('tabindex')).toBe('0');
    expect(rows[0]!.querySelector('.supp-bar-label')?.textContent).toBe('Magnesium Glycinate');
    expect(rows[0]!.querySelectorAll('.supp-bar-supplement')).toHaveLength(2);
    expect(rows[0]!.querySelectorAll('.supp-bar-gap')).toHaveLength(1);
    expect(rows[0]!.querySelector('.supp-bar-ongoing')).not.toBeNull();
    expect(rows[1]!.querySelectorAll('.supp-bar-medication')).toHaveLength(1);
    expect(dom.querySelectorAll('.supp-timeline-axis span')).toHaveLength(3);
  });

  it('renders keyboard-accessible ask-AI control and dynamic multi-study direction badges', () => {
    fixture.supplements = [{ name: 'Combo', type: 'supplement', startDate: '2024-01-01', endDate: null }];
    fixture.warnings = [
      makeWarning({ id: 'a-1', compound: 'MixedCompound', direction: 'beneficial', studyType: 'human_trial' }),
      makeWarning({ id: 'a-2', compound: 'MixedCompound', direction: 'null', studyType: 'human_trial' }),
      makeWarning({ id: 'b-1', compound: 'AgreedAdverse', direction: 'adverse', studyType: 'human_observational' }),
      makeWarning({ id: 'b-2', compound: 'AgreedAdverse', direction: 'adverse', studyType: 'human_cells' }),
    ];

    const dom = parse(renderSupplementsSection());
    const askEl = dom.querySelector('.supp-mitotox-ask')!;
    expect(askEl.getAttribute('role')).toBe('button');
    expect(askEl.getAttribute('tabindex')).toBe('0');
    expect(askEl.getAttribute('data-supp-action')).toBe('ask-mito');

    const mixedGroup = dom.querySelector('[data-mito-compound="MixedCompound"]')!;
    expect(mixedGroup.querySelector('summary .supp-mito-direction')?.textContent).toBe('Evidence differs by context');
    expect(mixedGroup.querySelector('summary .supp-mito-direction')?.className).toContain('supp-mito-direction-mixed');

    const agreedGroup = dom.querySelector('[data-mito-compound="AgreedAdverse"]')!;
    expect(agreedGroup.querySelector('summary .supp-mito-direction')?.textContent).toBe('Human caution signal');
    expect(agreedGroup.querySelector('summary .supp-mito-direction')?.className).toContain('supp-mito-direction-adverse');
  });

  it('retains AI context action, preserves existing user draft, and focuses chat input', () => {
    document.body.innerHTML = '<button aria-label="Ask AI">Ask</button><textarea class="chat-input"></textarea>';
    const button = document.querySelector('button')!;
    const input = document.querySelector('textarea')!;
    const calls: string[] = [];
    button.addEventListener('click', () => calls.push('ask'));
    input.addEventListener('input', () => calls.push('input'));

    askAIMitoContext();
    expect(calls).toEqual(['ask']);
    vi.advanceTimersByTime(499);
    expect(input.value).toBe('');
    vi.advanceTimersByTime(1);
    expect(calls).toEqual(['ask', 'input']);
    expect(document.activeElement).toBe(input);
    expect(input.value).toContain('Review the primary-study mitochondrial evidence');

    // Preserves non-empty existing user draft instead of clobbering it
    input.value = 'My existing question';
    askAIMitoContext();
    vi.advanceTimersByTime(500);
    expect(input.value).toContain('My existing question');
    expect(input.value).toContain('Review the primary-study mitochondrial evidence');
  });

  it('coalesces pending catalog refresh and rerenders after successful data load', async () => {
    let resolve: ((value: unknown) => void) | undefined;
    fixture.load = new Promise(value => { resolve = value; });
    fixture.loaded = false;
    fixture.supplements = [{ name: 'Active', startDate: '2024-01-01', endDate: null }];

    document.body.innerHTML = renderSupplementsSection();
    renderSupplementsSection();
    expect(fixture.calls.filter(c => c[0] === 'preload')).toHaveLength(1);

    const before = document.querySelector('.supp-timeline-section');
    fixture.loaded = true;
    resolve?.([{}]);
    await vi.waitFor(() => expect(document.querySelector('.supp-timeline-section')).not.toBe(before));
    expect(document.querySelectorAll('.supp-timeline-section')).toHaveLength(1);
    expect(document.querySelector('.supp-bar-row')?.getAttribute('data-supp-index')).toBe('0');
  });

  const literalCollision = 'gb-supp-direction-class gb-supp-summary <!---->gb-supp-detail<!----> <!--[0-->';
  const hostileCases = [
    ['raw-markup', { url: '" data-native-breakout="yes', pmid: '<em>123</em>', searchUrl: '" data-search="yes' }],
    ['raw-unclosed-comment', { url: 'https://example.invalid/study', pmid: '<!-- unclosed comment', searchUrl: 'https://example.invalid/search' }],
    ['marker-collision', { url: literalCollision, pmid: literalCollision, searchUrl: literalCollision }],
  ] as const;

  it.each(hostileCases)('keeps hostile %s link/PMID payloads literal without markup injection', (_label, payload) => {
    fixture.supplements = [{ name: '<b>Hostile</b>', startDate: '2024-01-01', endDate: null }];
    fixture.warnings = [makeWarning({ url: payload.url, pmid: payload.pmid, searchUrl: payload.searchUrl })];

    const dom = parse(renderSupplementsSection());
    const links = [...dom.querySelectorAll('.supp-mitotox-link')];
    expect(links).toHaveLength(3);
    expect(links[0]!.getAttribute('href')).toBe(payload.url);
    expect(links[1]!.getAttribute('href')).toBe(payload.searchUrl);
    expect(links[0]!.textContent).toBe(`Primary study · PMID ${payload.pmid}`);
    expect(dom.querySelector('[data-native-breakout],[data-search],em,b,script,img')).toBeNull();
  });
});
