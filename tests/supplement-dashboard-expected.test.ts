// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  renderSupplementEvidence,
  renderSupplementSection,
  supplementBar,
  supplementEmpty,
  supplementHeader,
  supplementRow,
  supplementTimeline,
} from '../js/supplement-dashboard-presentation.js';
import type { MitoEvidenceMatch } from '../js/supplement-warnings.js';

function makeMatch(overrides: Partial<MitoEvidenceMatch> = {}): MitoEvidenceMatch {
  return {
    id: 'study-1',
    type: 'mitochondrial-evidence',
    compound: 'Coenzyme Q10',
    match: 'Coenzyme Q10',
    category: 'supplement',
    productNames: ['CoQ10 200 mg'],
    matchedTerms: ['CoQ10'],
    matchedField: 'product name',
    direction: 'beneficial',
    studyType: 'human_trial',
    studyLabel: 'Human RCT',
    scopeLabel: 'Ubiquinol only',
    summary: 'Improved OXPHOS coupling efficiency.',
    model: '54 healthy men',
    exposure: '300 mg/day for 6 weeks',
    limitations: 'Industry match-funded',
    pmid: 42249931,
    title: 'Effect of six weeks ubiquinol supplementation.',
    url: 'https://pubmed.ncbi.nlm.nih.gov/42249931/',
    searchUrl: 'https://pubmed.ncbi.nlm.nih.gov/?term=Coenzyme%20Q10%20mitochondria',
    ...overrides,
  };
}

describe('supplement dashboard component contracts', () => {
  it.each([
    'js/components/SupplementTimeline.svelte',
    'js/components/SupplementTimelineRow.svelte',
    'js/components/SupplementTimelineBar.svelte',
    'js/components/SupplementMitoEvidence.svelte',
  ])('%s uses delegated actions with no inline handlers or {@html}', file => {
    const source = readFileSync(file, 'utf8');
    expect(source).not.toMatch(/\son[a-z]+\s*=|\bon:[a-z]+|\{on[a-z]+\}/);
    expect(source).not.toContain('{@html');
  });

  it('renders single-study evidence with scope badge, links, and keyboard-accessible AI trigger', () => {
    const html = renderSupplementEvidence([makeMatch()]);
    const host = document.createElement('div');
    host.innerHTML = html;

    const ask = host.querySelector('.supp-mitotox-ask')!;
    expect(ask.getAttribute('role')).toBe('button');
    expect(ask.getAttribute('tabindex')).toBe('0');
    expect(ask.getAttribute('data-supp-action')).toBe('ask-mito');
    expect(host.querySelector('.supp-mito-scope')?.textContent).toBe('Ubiquinol only');
    expect(host.querySelectorAll('.supp-mitotox-link')).toHaveLength(3);
  });

  it('distinguishes agreeing vs differing multi-study compound groups', () => {
    const agreeing = document.createElement('div');
    agreeing.innerHTML = renderSupplementEvidence([
      makeMatch({ id: 's1', direction: 'beneficial', studyType: 'human_trial' }),
      makeMatch({ id: 's2', direction: 'beneficial', studyType: 'animal_in_vivo' }),
    ]);
    expect(agreeing.querySelector('summary .supp-mito-direction')?.textContent).toBe('Potential benefit');
    expect(agreeing.querySelector('summary .supp-mito-direction')?.className).toContain('supp-mito-direction-beneficial');

    const differing = document.createElement('div');
    differing.innerHTML = renderSupplementEvidence([
      makeMatch({ id: 's1', direction: 'beneficial', studyType: 'human_trial' }),
      makeMatch({ id: 's2', direction: 'null', studyType: 'human_trial' }),
    ]);
    expect(differing.querySelector('summary .supp-mito-direction')?.textContent).toBe('Evidence differs by context');
    expect(differing.querySelector('summary .supp-mito-direction')?.className).toContain('supp-mito-direction-mixed');
  });

  it('renders active and empty timeline sections with valid structure', () => {
    const empty = document.createElement('div');
    empty.innerHTML = renderSupplementSection(supplementEmpty(supplementHeader(null), 'Nothing tracked'));
    expect(empty.querySelector('.supp-empty')?.textContent).toBe('Nothing tracked');

    const active = document.createElement('div');
    active.innerHTML = renderSupplementSection(supplementTimeline(
      supplementHeader('2 saved in history'),
      ['Jan 2024', 'Jun 2024', 'Dec 2024'],
      [supplementRow(0, 'Creatine · 5 g', 'Creatine', [supplementBar('supplement', '0', '100', true)])],
      null,
    ));
    expect(active.querySelector('.supp-history-count')?.textContent).toBe('2 saved in history');
    expect(active.querySelector('.supp-bar-ongoing')?.getAttribute('style')).toBe('left:0%;width:100%');
  });
});
