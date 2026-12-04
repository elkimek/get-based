// @vitest-environment jsdom
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { state } from '../js/state.js';
import { openSupplementsEditor, projectSupplementsEditor } from '../js/supplements.js';
import { renderSupplementEditor } from '../js/supplement-editor-presentation.js';
import { expectNativeReview } from './helpers/native-review-dom.js';

const load = createRequire(import.meta.url);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-08-09T12:00:00Z'));
  (state as { importedData: unknown }).importedData = { supplements: [] };
  document.body.innerHTML = '';
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('supplement editor presentation', () => {
  it('groups records by lifecycle status order and displays single and multi-ingredient recorded doses', () => {
    const supplements = [
      { id: 's-paused', name: 'Paused Item', type: 'supplement', periods: [{ start: '2026-01-01', end: '2026-02-01' }], lifecycle: { state: 'paused' } },
      {
        id: 's-combo',
        name: 'Electrolyte Mix',
        type: 'supplement',
        periods: [{
          start: '2026-01-01',
          end: null,
          ingredientDoses: [
            { ingredient: 'Sodium', value: 1000, unit: 'mg', basis: 'day' },
            { ingredient: 'Potassium', value: 200, unit: 'mg', basis: 'day' },
          ],
        }],
        ingredients: [{ name: 'Sodium', amount: '1000 mg' }, { name: 'Potassium', amount: '200 mg' }],
      },
      { id: 's-ended', name: 'Ended Med', type: 'medication', periods: [{ start: '2025-01-01', end: '2025-03-01' }] },
      { id: 's-upcoming', name: 'Upcoming Item', type: 'supplement', periods: [{ start: '2026-10-01', end: null }] },
      { id: 's-planned', name: 'Planned Draft', type: 'supplement', periods: [{ start: '', end: null }] },
      { id: 's-single', name: 'Metformin', type: 'medication', periods: [{ start: '2026-01-01', end: null, dose: '500 mg/day' }] },
    ];

    const view = projectSupplementsEditor(supplements, undefined, false);
    expect(view.hasRows).toBe(true);
    expect(view.rows.map(row => row.name)).toEqual([
      'Electrolyte Mix',
      'Metformin',
      'Upcoming Item',
      'Paused Item',
      'Ended Med',
      'Planned Draft',
    ]);
    expect(view.rows.filter(r => r.groupLabel !== null).map(r => r.groupLabel)).toEqual([
      'Current',
      'Upcoming',
      'Paused / between cycles',
      'History',
      'Planned',
    ]);
    expect(view.rows[0]!.dose).toBe('Sodium: 1000 mg/day; Potassium: 200 mg/day');
    expect(view.rows[1]!.dose).toBe('500 mg/day');
  });

  it('escapes hostile content, shows contaminant overview, and mounts identically via native Svelte', async () => {
    const supplements = [
      {
        id: 'hostile',
        name: '<img src=x onerror=alert(1)> & Co',
        type: 'medication',
        dosage: 'with <food>',
        note: '<script>evil()</script>',
        sourceUrl: 'https://example.test/p?a=1&b=2',
        timesPerDay: 2,
        schedule: { mode: 'daily', timesPerDay: 2 },
        qualityEvidenceScope: 'matching-lot',
        periods: [{ start: '2026-01-01', end: null }],
        ingredients: [{ name: '<Active>', amount: '5 mg' }],
        qualityTests: [{ category: 'contaminant', analyte: 'Lead', resultText: '0.1 mcg', value: 0.1, unit: 'mcg', basis: 'per serving', status: 'reported' }],
      },
    ];

    const view = projectSupplementsEditor(supplements, 0, true);
    expect(view.quality).toHaveLength(1);
    expect(view.quality[0]!.total).toBe('0.2 mcg/day');

    const html = renderSupplementEditor(view);
    const host = document.createElement('div');
    host.innerHTML = html;
    expect(host.querySelector('img, script')).toBeNull();
    expect(host.querySelector('.supp-list-name')?.textContent).toContain('<img src=x onerror=alert(1)> & Co');
    expect(host.querySelector('.supp-list-item')?.getAttribute('role')).toBe('button');
    expect(host.querySelector('.supp-list-item')?.getAttribute('tabindex')).toBe('0');
    expect(host.querySelector('.supp-list-expanded')).not.toBeNull();

    const native = load('../js/components/SupplementEditor.svelte.native.js') as typeof import('../js/components/SupplementEditor.svelte.native.js');
    await expectNativeReview(html, root => {
      const mounted = native.mount(native.default, { target: root, props: { view } });
      native.flushSync();
      return () => native.unmount(mounted);
    }, root => {
      expect(root.querySelector('.supp-list-item')?.getAttribute('data-supp-action')).toBe('toggle-accordion');
      expect(root.querySelector('.supp-quality-overview')).not.toBeNull();
    });
  });

  it('opens modal with sync-refresh metadata and safely no-ops if modal elements are absent', () => {
    openSupplementsEditor(0);
    expect(document.body.innerHTML).toBe('');

    document.body.innerHTML = '<div id="modal-overlay"><div id="detail-modal"></div></div>';
    (state as { importedData: unknown }).importedData = {
      supplements: [{ id: 'sm_1', name: 'Creatine', type: 'supplement', periods: [{ start: '2026-01-01', end: null }] }],
    };
    openSupplementsEditor(0);
    const modal = document.getElementById('detail-modal')!;
    expect(modal.dataset.syncRefreshKind).toBe('supplements');
    expect(modal.dataset.syncRefreshEditIdx).toBe('0');
    expect(modal.querySelector('.supp-list-expanded')).not.toBeNull();
  });
});
