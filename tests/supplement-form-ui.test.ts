// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { collectIngredients, collectPeriods, collectQualityTests } from '../js/supplement-form-ui.js';
import { state } from '../js/state.js';

function installQualityRow(resultText:string) {
  document.body.innerHTML = `
    <div id="supp-form-panel" data-edit-index="-1"></div>
    <div id="supp-quality-tests">
      <div class="supp-quality-row" data-import-index="0">
        <input class="supp-quality-category" value="contaminant">
        <input class="supp-quality-analyte" value="Lead">
        <input class="supp-quality-result">
        <input class="supp-quality-unit" value="mg">
        <input class="supp-quality-basis" value="per serving">
        <input type="checkbox" class="supp-quality-ai-context" checked>
      </div>
    </div>`;
  document.querySelector<HTMLInputElement>('.supp-quality-result')!.value = resultText;
}

function reviewedImport(resultText:string, comparator:string, status:string) {
  return {
    draft: {
      source: { reviewed: true },
      qualityTests: [{
        category: 'contaminant',
        analyte: 'Lead',
        canonicalAnalyte: 'lead',
        resultText,
        comparator,
        status,
        method: 'ICP-MS',
        provenance: { source: 'coa' },
      }],
    },
    issues: [],
  };
}

describe('supplement quality-result form collection', () => {
  beforeEach(() => {
    (state as {importedData:unknown}).importedData = { supplements: [] };
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it.each([
    ['< 0.01', '<', 'reported'],
    ['pass', '', 'pass'],
  ])('clears stale semantics when an imported %s result is edited to a number', (sourceText, comparator, status) => {
    installQualityRow('0.02');

    const [collected] = collectQualityTests(reviewedImport(sourceText, comparator, status))!;

    expect(collected).toMatchObject({
      resultText: '0.02',
      comparator: '',
      status: 'reported',
      value: 0.02,
      method: 'ICP-MS',
      canonicalAnalyte: 'lead',
      provenance: { source: 'coa' },
    });
  });

  it('retains source semantics and provenance when the result is unchanged', () => {
    installQualityRow('< 0.01');

    const [collected] = collectQualityTests(reviewedImport('< 0.01', '<', 'pass'))!;

    expect(collected).toMatchObject({
      resultText: '< 0.01',
      comparator: '<',
      status: 'pass',
      method: 'ICP-MS',
      provenance: { source: 'coa' },
    });
  });
});


it('retains the ingredient identity when a confirmed historical amount is corrected manually', () => {
  (state as {importedData:unknown}).importedData = { supplements: [{ name: 'TMG', periods: [{ start: '2026-01-01', end: null,
    dose: { value: 500, unit: 'mg', basis: 'day', ingredient: 'TMG', source: 'ingredient' },
  }] }] };
  document.body.innerHTML = `<div id="supp-form-panel" data-edit-index="0"></div><div id="supp-periods">
    <div class="supp-period-row" data-original-index="0"><input class="supp-period-start" value="2026-01-01">
    <input class="supp-period-end" value=""><input class="supp-period-dose" value="250 mg/day"></div></div>`;
  expect(collectPeriods()[0]!.dose).toEqual({ text: '250 mg/day', ingredient: 'TMG' });
  document.body.innerHTML = '';
});


it('clearing an ingredient frequency override restores the regimen frequency', () => {
  (state as {importedData:unknown}).importedData = { supplements: [{ ingredients: [{ name: 'TMG', amount: '500 mg', timesPerDay: 2 }] }] };
  document.body.innerHTML = `<div id="supp-form-panel" data-edit-index="0"></div><div id="supp-ingredients"><div class="supp-ingredient-row" data-original-index="0"><input class="supp-ing-name" value="TMG"><input class="supp-ing-amount" value="500"><input class="supp-ing-unit" value="mg"><input class="supp-ing-times" value=""></div></div>`;
  expect((collectIngredients()![0] as {timesPerDay:unknown}).timesPerDay).toBeUndefined();
  document.body.innerHTML = '';
});


it.each([{ mode: 'selected-days', daysOfWeek: [1] }, { mode: 'interval', intervalDays: 3 }, { mode: 'prn' }])('the editor preserves historical schedule when applying ingredient doses: %j', schedule => {
  (state as {importedData:unknown}).importedData = { supplements: [{ periods: [{ start: '2026-01-05', end: null, schedule }] }] };
  document.body.innerHTML = `<div id="supp-form-panel" data-edit-index="0"></div><div id="supp-periods"><div class="supp-period-row" data-original-index="0"><input class="supp-period-start" value="2026-01-05"><input class="supp-period-end" value=""><input class="supp-period-dose" value="500 mg/day"></div></div>`;
  document.querySelector<HTMLElement>('.supp-period-row')!.setAttribute('data-ingredient-doses', JSON.stringify([{ ingredient: 'TMG', value: 500, unit: 'mg', basis: 'day' }]));
  expect(collectPeriods()[0]).toMatchObject({ schedule, dose: { value: 500 } });
  document.body.innerHTML = '';
});

it('parses English thousands separators and rejects negative amounts in collectIngredients', () => {
  (state as {importedData:unknown}).importedData = { supplements: [] };
  document.body.innerHTML = `<div id="supp-form-panel" data-edit-index="-1"></div><div id="supp-ingredients">
    <div class="supp-ingredient-row" data-original-index="-1"><input class="supp-ing-name" value="Vitamin C"><input class="supp-ing-amount" value="1,000"><input class="supp-ing-unit" value="mg"><input class="supp-ing-times" value=""></div>
    <div class="supp-ingredient-row" data-original-index="-1"><input class="supp-ing-name" value="Probiotic"><input class="supp-ing-amount" value="1,000,000"><input class="supp-ing-unit" value="CFU"><input class="supp-ing-times" value=""></div>
    <div class="supp-ingredient-row" data-original-index="-1"><input class="supp-ing-name" value="Negative"><input class="supp-ing-amount" value="-10"><input class="supp-ing-unit" value="mg"><input class="supp-ing-times" value=""></div>
  </div>`;
  const collected = collectIngredients() as Array<{ name: string; amountValue?: number; amountUnit?: string; amount: string }>;
  expect(collected[0]).toMatchObject({ name: 'Vitamin C', amountValue: 1000, amountUnit: 'mg', amount: '1000 mg' });
  expect(collected[1]).toMatchObject({ name: 'Probiotic', amountValue: 1000000, amountUnit: 'CFU', amount: '1000000 CFU' });
  expect(collected[2]!.amountValue).toBeUndefined();
  document.body.innerHTML = '';
});

it('preserves saved 3-decimal amountValue when editing another field and retains selected unit if parsing fails', () => {
  (state as {importedData:unknown}).importedData = {
    supplements: [{ ingredients: [{ name: 'Trace mineral', amount: '1.234 mg', amountValue: 1.234, amountUnit: 'mg' }] }],
  };
  document.body.innerHTML = `<div id="supp-form-panel" data-edit-index="0"></div><div id="supp-ingredients">
    <div class="supp-ingredient-row" data-original-index="0"><input class="supp-ing-name" value="Trace mineral renamed"><input class="supp-ing-amount" value="1.234"><input class="supp-ing-unit" value="mg"><input class="supp-ing-times" value="2"></div>
    <div class="supp-ingredient-row" data-original-index="-1"><input class="supp-ing-name" value="Ambiguous new"><input class="supp-ing-amount" value="1.234"><input class="supp-ing-unit" value="mcg"><input class="supp-ing-times" value=""></div>
    <div class="supp-ingredient-row" data-original-index="-1"><input class="supp-ing-name" value="Reopened ambiguous"><input class="supp-ing-amount" value="1.234 mcg"><input class="supp-ing-unit" value="mcg"><input class="supp-ing-times" value=""></div>
  </div>`;
  const collected = collectIngredients() as Array<{ name: string; amountValue?: number; amountUnit?: string; amount: string; timesPerDay?: number }>;
  expect(collected[0]).toMatchObject({ name: 'Trace mineral renamed', amountValue: 1.234, amountUnit: 'mg', amount: '1.234 mg', timesPerDay: 2 });
  expect(collected[1]).toMatchObject({ name: 'Ambiguous new', amountUnit: 'mcg', amount: '1.234 mcg' });
  expect(collected[1]!.amountValue).toBeUndefined();
  expect(collected[2]).toMatchObject({ name: 'Reopened ambiguous', amountUnit: 'mcg', amount: '1.234 mcg' });
  expect(collected[2]!.amountValue).toBeUndefined();
  document.body.innerHTML = '';
});

it('captures current form schedule when applying ingredient doses to a new period', () => {
  (state as {importedData:unknown}).importedData = { supplements: [] };
  document.body.innerHTML = `<div id="supp-form-panel" data-edit-index="-1">
    <select id="supp-schedule-mode"><option value="multiple" selected>Multiple</option></select>
    <input id="supp-times" value="2">
    <div id="supp-periods"><div class="supp-period-row" data-original-index="-1"><input class="supp-period-start" value="2026-04-01"><input class="supp-period-end" value=""><input class="supp-period-dose" value="1000 mg/day"></div></div>
  </div>`;
  document.querySelector<HTMLElement>('.supp-period-row')!.setAttribute('data-ingredient-doses', JSON.stringify([{ ingredient: 'TMG', value: 1000, unit: 'mg', basis: 'day' }]));
  expect(collectPeriods()[0]).toMatchObject({ schedule: { mode: 'multiple', timesPerDay: 2 } });
  document.body.innerHTML = '';
});
