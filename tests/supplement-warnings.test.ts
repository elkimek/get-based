import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import type { MitoEvidenceView } from '../js/supplement-warnings.js';

interface CatalogAuditEntry extends Record<string, unknown> {
  name?: string; evidence: MitoEvidenceView[]; _meta: { schemaVersion: number };
}

function evidence(overrides: MitoEvidenceView = {}) {
  return {
    id: 'fixture-12345678',
    direction: 'adverse',
    summary: 'Directly changed a measured mitochondrial endpoint.',
    studyType: 'human_cells',
    studyLabel: 'Human cells / ex vivo',
    model: 'Human cells outside the body',
    exposure: 'Experimental concentration-response exposure.',
    limitations: 'This cannot establish a clinical effect at the recorded dose.',
    pmid: 12345678,
    title: 'Fixture primary study.',
    ...overrides,
  };
}

function compound(name: string, aliases: string[], evidenceItem: MitoEvidenceView) {
  return {
    name,
    aliases,
    category: 'supplement',
    evidence: [evidenceItem],
  };
}

async function loadWith(data: unknown) {
  vi.resetModules();
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true,
    json: async () => data,
  })));
  const module = await import('../js/supplement-warnings.js');
  await module.preloadMitoCompoundData();
  return module;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('mitochondrial primary-study evidence', () => {
  it('keeps the shipped catalog claim-level, scoped, and structurally auditable', async () => {
    const data = JSON.parse(await readFile(new URL('../data/mito-compounds.json', import.meta.url), 'utf8')) as CatalogAuditEntry[];
    const entries = data.filter(entry => entry.name);
    const evidenceItems = entries.flatMap(entry => entry.evidence);

    expect(data[0]!._meta.schemaVersion).toBe(2);
    expect(entries).toHaveLength(41);
    expect(evidenceItems).toHaveLength(46);
    expect(new Set(evidenceItems.map(item => item.id)).size).toBe(evidenceItems.length);
    expect(entries.every(entry => !('effects' in entry) && !('pmid' in entry))).toBe(true);
    expect(evidenceItems.every(item => (
      item.summary
      && item.model
      && item.exposure
      && item.limitations
      && item.title
      && Number.isInteger(item.pmid)
      && Number(item.pmid) > 0
    ))).toBe(true);
    expect(new Set(evidenceItems.map(item => item.direction))).toEqual(new Set([
      'adverse',
      'beneficial',
      'mechanism',
      'mixed',
      'null',
    ]));
  });

  it('returns every active-ingredient match and ignores an uncurated brand field', async () => {
    const module = await loadWith([
      { _meta: { schemaVersion: 2 } },
      compound('Berberine', ['berberine'], evidence({ id: 'berberine-1' })),
      compound('Sertraline', ['sertraline'], evidence({
        id: 'sertraline-2',
        studyType: 'human_observational',
        studyLabel: 'Human case series',
      })),
      compound('Пирролохинолин хинон', ['пирролохинолин хинон'], evidence({ id: 'unicode-3' })),
    ]);

    const matches = module.scanSupplementsForWarnings([{
      name: 'Multilingual combination',
      brand: 'Sertraline',
      ingredients: [
        { name: 'Berberine HCl' },
        { name: 'SERTRALINE 50 mg' },
        { name: 'Пирролохинолин-хинон' },
      ],
    }]);

    expect(matches.map(match => match.compound)).toEqual([
      'Sertraline',
      'Berberine',
      'Пирролохинолин хинон',
    ]);
    expect(matches.every(match => match.productNames.includes('Multilingual combination'))).toBe(true);

    const issueUrl = new URL(module.mitochondrialEvidenceIssueUrl({
      ...matches[0]!,
      productNames: ['Private medication name'],
      dosage: 'private dose',
    }));
    const issueBody = issueUrl.searchParams.get('body') || '';
    expect(issueUrl.pathname).toBe('/elkimek/get-based/issues/new');
    expect(issueUrl.searchParams.get('labels')).toBe('enhancement');
    expect(issueBody).toContain(`PMID ${matches[0]!.pmid}`);
    expect(issueBody).toContain(matches[0]!.summary);
    expect(issueBody).toContain('public GitHub issue');
    expect(issueBody).not.toContain('Private medication name');
    expect(issueBody).not.toContain('private dose');

    const brandOnly = module.scanSupplementsForWarnings([{
      name: 'Unrelated product',
      brand: 'Sertraline',
      ingredients: [],
    }]);
    expect(brandOnly).toEqual([]);
  });

  it('keeps formulation-specific evidence from matching a broader nutrient family', async () => {
    const data = JSON.parse(await readFile(new URL('../data/mito-compounds.json', import.meta.url), 'utf8')) as CatalogAuditEntry[];
    const module = await loadWith(data);

    expect(module.lookupMitoCompound('magnesium chloride 300 mg')?.name).toBe('Magnesium chloride');
    expect(module.lookupMitoCompound('magnesium glycinate 200 mg')).toBeNull();
    expect(module.lookupMitoCompound('dietary magnesium')).toBeNull();
    expect(module.lookupMitoCompound('CoQ-10 200 mg')?.name).toBe('Coenzyme Q10');
    expect(module.lookupMitoCompound('Acetyl-L-Carnitine 500 mg')).toBeNull();
    expect(module.lookupMitoCompound('L-Carnitine L-Tartrate 2 g')?.name).toBe('L-carnitine');
    expect(module.lookupMitoCompound('Tenofovir alafenamide 25 mg')).toBeNull();
    expect(module.lookupMitoCompound('Tenofovir disoproxil fumarate 300 mg')?.name).toBe('Tenofovir');
    expect(module.lookupMitoCompound('Niacinamide 500 mg')).toBeNull();
    expect(module.lookupMitoCompound('Nicotinic acid 500 mg')?.name).toBe('Niacin');
  });

  it('rejects zero or blank PMIDs and prioritizes active therapies over ended ones in AI context', async () => {
    const module = await loadWith([
      { _meta: { schemaVersion: 2 } },
      compound('Bad Zero PMID', ['bad zero'], evidence({ id: 'bad-0', pmid: 0 })),
      compound('Bad Blank PMID', ['bad blank'], evidence({ id: 'bad-blank', pmid: '' })),
      compound('Ended Trial', ['ended trial'], evidence({ id: 'ended-1', studyType: 'human_trial', studyLabel: 'Human RCT', pmid: 11111111 })),
      compound('Active Med', ['active med'], evidence({ id: 'active-1', studyType: 'human_cells', studyLabel: 'Human cells', pmid: 22222222 })),
    ]);

    expect(module.lookupMitoCompound('bad zero')).toBeNull();
    expect(module.lookupMitoCompound('bad blank')).toBeNull();
    expect(module.mitochondrialEvidenceIssueUrl({ compound: 'Test', pmid: 0 })).toContain('PMID+unavailable');

    const context = module.buildMitochondrialEvidenceContext([
      { name: 'Ended Trial', startDate: '2020-01-01', endDate: '2020-02-01', lifecycle: { state: 'ended' } },
      { name: 'Active Med', startDate: '2020-01-01', endDate: null },
    ], { maxItems: 1, maxEvidence: 1, maxChars: 1800 });

    expect(context).toContain('Active Med');
    expect(context).not.toContain('Ended Trial');
  });

  it('labels positive, null, mixed, mechanistic, and human caution findings explicitly', async () => {
    const module = await loadWith([{ _meta: { schemaVersion: 2 } }]);

    expect(module.mitochondrialDirectionLabel('beneficial', 'human_trial')).toBe('Potential benefit');
    expect(module.mitochondrialDirectionLabel('null', 'human_trial')).toBe('No effect detected');
    expect(module.mitochondrialDirectionLabel('mixed', 'human_intervention_mechanistic')).toBe('Mixed finding');
    expect(module.mitochondrialDirectionLabel('mechanism', 'animal_in_vivo')).toBe('Mechanism, not harm');
    expect(module.mitochondrialDirectionLabel('adverse', 'human_observational')).toBe('Human caution signal');
  });

  it('groups multiple studies under one compound without merging their claims', async () => {
    const module = await loadWith([
      { _meta: { schemaVersion: 2 } },
      {
        name: 'Coenzyme Q10',
        aliases: ['coenzyme q10', 'coq10'],
        category: 'supplement',
        evidence: [
          evidence({
            id: 'coq10-benefit',
            direction: 'beneficial',
            scopeLabel: 'Ubiquinol only',
            studyType: 'human_trial',
            studyLabel: 'Human RCT',
            pmid: 11111111,
          }),
          evidence({
            id: 'coq10-null',
            direction: 'null',
            scopeLabel: 'Simvastatin users',
            studyType: 'human_trial',
            studyLabel: 'Human RCT',
            pmid: 22222222,
          }),
        ],
      },
    ]);
    const matches = module.scanSupplementsForWarnings([{ name: 'CoQ10' }]);
    const groups = module.groupMitochondrialEvidenceMatches(matches);
    const context = module.buildMitochondrialEvidenceContext(
      [{ name: 'CoQ10' }],
      { maxItems: 1, maxEvidence: 4, maxChars: 1800 },
    );

    expect(matches).toHaveLength(2);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.compound).toBe('Coenzyme Q10');
    expect(groups[0]!.evidence.map(item => item.scopeLabel)).toEqual([
      'Ubiquinol only',
      'Simvastatin users',
    ]);
    expect(context.match(/^- Coenzyme Q10/gmu)).toHaveLength(1);
    expect(context).toContain('Coenzyme Q10 (2 scoped studies');
    expect(context.match(/PMID/gu)).toHaveLength(2);
  });

  it('refuses to render the stale entry-level citation schema', async () => {
    const module = await loadWith([{
      name: 'Legacy over-broad entry',
      k: ['legacy'],
      effects: [{ f: 'Complex I', a: 'inhibits' }],
      pmid: 12345678,
    }]);

    expect(module.hasMitoCompoundData()).toBe(true);
    expect(module.lookupMitoCompound('legacy')).toBeNull();
    expect(module.scanSupplementsForWarnings([{ name: 'legacy' }])).toEqual([]);
  });

  it('bounds AI context and carries the model-to-human interpretation guardrail', async () => {
    const entries = Array.from({ length: 8 }, (_, index) => compound(
      `Compound ${index + 1}`,
      [`compound ${index + 1}`],
      evidence({
        id: `evidence-${index + 1}`,
        pmid: 20000000 + index,
        ...(index === 0 ? { scopeLabel: 'Fixture population only' } : {}),
      }),
    ));
    const module = await loadWith([{ _meta: { schemaVersion: 2 } }, ...entries]);
    const ingredients = entries.map(entry => ({ name: entry.name }));
    const context = module.buildMitochondrialEvidenceContext(
      [{ name: 'Combination', ingredients }],
      { maxItems: 3, maxChars: 1400 },
    );

    expect(context.length).toBeLessThanOrEqual(1400);
    expect(context.match(/PMID/gu)?.length).toBeLessThanOrEqual(3);
    expect(context).toContain('additional verified evidence record(s)');
    expect(context).toContain('scope: Fixture population only');
    expect(context).toContain('Treat cell, animal, tissue, and isolated-mitochondria findings as mechanistic only');
    expect(context).toContain('do not advise stopping prescription medication');
  });
});
