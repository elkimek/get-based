import { describe, expect, it } from 'vitest';

import {
  MARKER_SCHEMA,
  SECONDARY_UNIT_CONVERSIONS,
  UNIT_CONVERSIONS,
  convertSIToInputUnit,
  convertUserInputToSI,
  normalizeToSI,
} from '../js/schema.js';
import {
  ANZ_UNIT_OVERRIDES,
  EU_UNIT_OVERRIDES,
  convertCanonicalToDisplay,
  convertCanonicalToInputUnit,
  convertDisplayToCanonical,
  convertUnitInputToCanonical,
  getAlternateUnitForProfile,
  getMarkerInputUnits,
  resolveMarkerUnitProfile,
} from '../js/unit-profiles.js';
import {
  convertImportValueUnit,
  convertSIToImportUnit,
  getValidUnitsForMarker,
  isRecognizedUnitForMarker,
} from '../js/pdf-import-unit-conversions.js';
import { getMarkerHit } from '../js/biology-score-inputs.js';
import type { ScoringData } from '../js/biology-score-types.js';

const IUPAC_MOLAR_MASS: Record<string, number | { bun: number; urea: number }> = {
  'biochemistry.glucose': 180.156,
  'biochemistry.urea': { bun: 28.0134, urea: 60.055 },
  'biochemistry.creatinine': 113.118,
  'biochemistry.uricAcid': 168.11,
  'biochemistry.bilirubinTotal': 584.66,
  'biochemistry.bilirubinDirect': 584.66,
  'biochemistry.bilirubinIndirect': 584.66,
  'biochemistry.lactate': 90.078,
  'biochemistry.pyruvate': 88.062,
  'hormones.testosterone': 288.424,
  'hormones.bioactiveTestosterone': 288.424,
  'hormones.freeTestosterone': 288.424,
  'hormones.estradiol': 272.382,
  'hormones.progesterone': 314.462,
  'hormones.pregnenolone': 316.478,
  'hormones.dheaS': 368.488,
  'hormones.dht': 290.44,
  'hormones.androstenedione': 286.409,
  'hormones.cortisol': 362.46,
  'hormones.acth': 4541.07,
  'hormones.aldosterone': 360.444,
  'hormones.amh': 140000,
  'hormones.igf1': 7648.6,
  'hormones.pth': 9424.7,
  'hormones.calcitonin': 3417.85,
  'lipids.cholesterol': 386.654,
  'lipids.hdl': 386.654,
  'lipids.ldl': 386.654,
  'lipids.nonHdl': 386.654,
  'lipids.triglycerides': 885.432,
  'iron.iron': 55.845,
  'iron.tibc': 55.845,
  'vitamins.vitaminD': 400.637,
  'vitamins.vitaminD3': 400.637,
  'vitamins.calcitriol': 416.636,
  'vitamins.vitaminA': 286.452,
  'vitamins.vitaminB12': 1355.37,
  'vitamins.folate': 441.397,
  'vitamins.vitaminB6': 247.142,
  'vitamins.vitaminC': 176.124,
  'vitamins.vitaminE': 430.706,
  'diabetes.cPeptide': 3020.29,
  'hematology.hemoglobin': 16114.5,
  'hematology.mchc': 16114.5,
  'electrolytes.calciumTotal': 40.078,
  'electrolytes.calciumIonized': 40.078,
  'electrolytes.phosphorus': 30.9738,
  'electrolytes.magnesium': 24.305,
  'electrolytes.magnesiumRBC': 24.305,
  'electrolytes.copper': 63.546,
  'electrolytes.zinc': 65.38,
  'electrolytes.selenium': 78.971,
  'thyroid.ft4': 776.87,
  'thyroid.t4total': 776.87,
  'thyroid.ft3': 650.977,
  'thyroid.t3total': 650.977,
  'thyroid.reverseT3': 650.977,
  'urinalysis.creatinine': 113.118,
};

function parseConcentrationUnit(unit: string) {
  const clean = unit
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+(bun|urea|feu)$/i, '')
    .replace(/\s+/g, '')
    .replace(/[µμ]/g, 'u');
  const mass: Record<string, number> = { kg: 1e3, g: 1, mg: 1e-3, ug: 1e-6, ng: 1e-9, pg: 1e-12 };
  const mol: Record<string, number> = { mol: 1, mmol: 1e-3, umol: 1e-6, nmol: 1e-9, pmol: 1e-12 };
  const vol: Record<string, number> = { l: 1, dl: 0.1, ml: 1e-3, ul: 1e-6 };
  const match = clean.match(/^([a-z]+)\/([a-z]+)$/);
  if (!match) return null;
  const [, num, den] = match;
  if (num! in mass && den! in vol) return { kind: 'mass' as const, num: mass[num!]!, den: vol[den!]! };
  if (num! in mol && den! in vol) return { kind: 'mol' as const, num: mol[num!]!, den: vol[den!]! };
  return null;
}

describe('schema-wide unit conversion audit invariants', () => {
  it('matches IUPAC molecular weights within 0.25% across every EU, ANZ, US, and secondary mass/molar factor', () => {
    for (const [catKey, cat] of Object.entries(MARKER_SCHEMA)) {
      for (const [markerKey, marker] of Object.entries(cat.markers || {})) {
        const key = `${catKey}.${markerKey}`;
        const siParsed = parseConcentrationUnit(marker.unit);
        if (!siParsed) continue;
        const candidates: Array<[string, string, number]> = [];
        const us = UNIT_CONVERSIONS[key];
        if (us?.type === 'multiply' && us.usUnit) candidates.push(['US', us.usUnit, us.factor]);
        const eu = EU_UNIT_OVERRIDES[key];
        if (eu?.type === 'multiply') candidates.push(['EU', eu.unit, eu.factor]);
        const anz = ANZ_UNIT_OVERRIDES[key];
        if (anz?.type === 'multiply') candidates.push(['ANZ', anz.unit, anz.factor]);
        for (const sec of SECONDARY_UNIT_CONVERSIONS[key] || []) {
          if (sec.type === 'multiply') candidates.push(['SEC', sec.unit, sec.factor]);
        }
        for (const [source, targetUnit, actual] of candidates) {
          const targetParsed = parseConcentrationUnit(targetUnit);
          if (!targetParsed) continue;
          let expected: number;
          if (siParsed.kind === targetParsed.kind) {
            expected = (siParsed.num / siParsed.den) / (targetParsed.num / targetParsed.den);
          } else {
            const mwEntry = IUPAC_MOLAR_MASS[key];
            expect(mwEntry, `Missing IUPAC MW audit entry for ${key} (${source}: ${marker.unit} -> ${targetUnit})`).toBeDefined();
            const mw = typeof mwEntry === 'number'
              ? mwEntry
              : (/bun/i.test(targetUnit) ? mwEntry!.bun : mwEntry!.urea);
            expected = siParsed.kind === 'mol'
              ? ((siParsed.num / siParsed.den) * mw) / (targetParsed.num / targetParsed.den)
              : ((siParsed.num / siParsed.den) / mw) / (targetParsed.num / targetParsed.den);
          }
          const relativeError = Math.abs(actual - expected) / expected;
          expect(
            relativeError,
            `${source} ${key} (${marker.unit} -> ${targetUnit}): actual=${actual}, expected=${expected.toPrecision(6)}`,
          ).toBeLessThan(0.0025);
        }
      }
    }
  });

  it('round-trips every EU and ANZ override through import, manual entry, and display helpers', () => {
    for (const [profile, overrides] of [['EU', EU_UNIT_OVERRIDES], ['ANZ', ANZ_UNIT_OVERRIDES]] as const) {
      for (const [key, conv] of Object.entries(overrides)) {
        if (conv.type !== 'multiply') continue;
        const canonical = 10;
        const displayed = canonical * conv.factor;
        expect(isRecognizedUnitForMarker(key, conv.unit), `${profile} ${key} recognized`).toBe(true);
        expect(normalizeToSI(key, displayed, conv.unit, { unitConversionVersion: 2 }), `${profile} ${key} normalizeToSI`).toBeCloseTo(canonical, 4);
        expect(convertSIToImportUnit(key, canonical, conv.unit), `${profile} ${key} convertSIToImportUnit`).toBeCloseTo(displayed, 4);
        expect(convertUserInputToSI(key, displayed, conv.unit), `${profile} ${key} convertUserInputToSI`).toBeCloseTo(canonical, 4);
        expect(convertSIToInputUnit(key, canonical, conv.unit), `${profile} ${key} convertSIToInputUnit`).toBeCloseTo(displayed, 4);
        expect(convertUnitInputToCanonical(key, displayed, conv.unit, profile), `${profile} ${key} convertUnitInputToCanonical`).toBeCloseTo(canonical, 4);
        expect(convertCanonicalToInputUnit(key, canonical, conv.unit, profile), `${profile} ${key} convertCanonicalToInputUnit`).toBeCloseTo(displayed, 4);
        expect(convertCanonicalToDisplay(key, canonical, profile), `${profile} ${key} convertCanonicalToDisplay`).toBeCloseTo(displayed, 4);
        expect(convertDisplayToCanonical(key, displayed, profile), `${profile} ${key} convertDisplayToCanonical`).toBeCloseTo(canonical, 4);
      }
    }
  });
});

describe('audited marker conversion fixes', () => {
  it('fixes DHT molar mass (290.44 g/mol) across US and secondary units', () => {
    expect(UNIT_CONVERSIONS['hormones.dht']).toMatchObject({ factor: 29.044, usUnit: 'ng/dl' });
    expect(normalizeToSI('hormones.dht', 58.088, 'ng/dL')).toBeCloseTo(2.0, 4);
    expect(normalizeToSI('hormones.dht', 580.88, 'pg/mL')).toBeCloseTo(2.0, 4);
    expect(normalizeToSI('hormones.dht', 0.58088, 'ng/mL')).toBeCloseTo(2.0, 4);
  });

  it('keeps P1NP in µg/L for ANZ while still importing rare ng/L values', () => {
    expect(ANZ_UNIT_OVERRIDES['boneMetabolism.p1np']).toBeUndefined();
    expect(resolveMarkerUnitProfile('boneMetabolism.p1np', 'ANZ')).toMatchObject({ unit: 'µg/L', isIdentity: true });
    expect(convertCanonicalToDisplay('boneMetabolism.p1np', 50, 'ANZ')).toBe(50);
    expect(normalizeToSI('boneMetabolism.p1np', 50000, 'ng/L')).toBeCloseTo(50, 4);
  });

  it('keeps Cystatin C in mg/L in US mode while accepting secondary mg/dL imports', () => {
    expect(UNIT_CONVERSIONS['biochemistry.cystatinC']).toBeUndefined();
    expect(resolveMarkerUnitProfile('biochemistry.cystatinC', 'US')).toMatchObject({ unit: 'mg/l', isIdentity: true });
    expect(isRecognizedUnitForMarker('biochemistry.cystatinC', 'mg/dL')).toBe(true);
    expect(normalizeToSI('biochemistry.cystatinC', 0.08, 'mg/dL')).toBeCloseTo(0.8, 4);
  });

  it('adds missing US and secondary conversions for reverse T3, fibrinogen, B6, MMA, lactate, pyruvate, bicarbonate, anion gap, and hCG', () => {
    expect(convertCanonicalToDisplay('thyroid.reverseT3', 0.3, 'US')).toBeCloseTo(19.539, 3);
    expect(normalizeToSI('thyroid.reverseT3', 15, 'ng/dL')).toBeCloseTo(15 / 65.13, 4);
    expect(normalizeToSI('thyroid.t3total', 1.1, 'ng/mL')).toBeCloseTo(1.1 / 0.6513, 4);
    expect(convertCanonicalToDisplay('coagulation.fibrinogen', 2.8, 'US')).toBeCloseTo(280, 3);
    expect(normalizeToSI('coagulation.fibrinogen', 280, 'mg/dL')).toBeCloseTo(2.8, 4);
    expect(normalizeToSI('vitamins.vitaminB6', 20, 'µg/L')).toBeCloseTo(20 / 0.24714, 2);
    expect(normalizeToSI('vitamins.methylmalonicAcid', 0.25, 'µmol/L')).toBeCloseTo(250, 3);
    expect(normalizeToSI('biochemistry.lactate', 9.008, 'mg/dL')).toBeCloseTo(1.0, 4);
    expect(normalizeToSI('biochemistry.pyruvate', 0.8806, 'mg/dL')).toBeCloseTo(100, 3);
    expect(resolveMarkerUnitProfile('biochemistry.bicarbonate', 'US').unit).toBe('mEq/L');
    expect(resolveMarkerUnitProfile('calculatedRatios.anionGap', 'US').unit).toBe('mEq/L');
    expect(resolveMarkerUnitProfile('hormones.hCG', 'US').unit).toBe('mIU/mL');
    expect(isRecognizedUnitForMarker('biochemistry.bicarbonate', 'mEq/L')).toBe(true);
    expect(isRecognizedUnitForMarker('calculatedRatios.anionGap', 'mEq/L')).toBe(true);
    expect(isRecognizedUnitForMarker('hormones.hCG', 'mIU/mL')).toBe(true);
  });

  it('supports hematocrit L/L across ANZ display, manual input, and Import Review', () => {
    expect(resolveMarkerUnitProfile('hematology.hematocrit', 'ANZ')).toMatchObject({ unit: 'L/L', isIdentity: false });
    expect(convertCanonicalToDisplay('hematology.hematocrit', 45, 'ANZ')).toBeCloseTo(0.45, 4);
    expect(convertUnitInputToCanonical('hematology.hematocrit', 0.45, 'L/L', 'ANZ')).toBeCloseTo(45, 4);
    expect(convertImportValueUnit('hematology.hematocrit', 45, '%', 'L/L')).toBeCloseTo(0.45, 4);
    expect(convertImportValueUnit('hematology.hematocrit', 0.45, 'L/L', '%')).toBeCloseTo(45, 4);
    expect(getValidUnitsForMarker('hematology.hematocrit')).toEqual(expect.arrayContaining(['%', 'l/l']));
    expect(getMarkerInputUnits('hematology.hematocrit', 'ANZ')).toEqual(expect.arrayContaining(['L/L', '%']));
  });

  it('includes % in getValidUnitsForMarker for HbA1c', () => {
    expect(getValidUnitsForMarker('diabetes.hba1c')).toEqual(expect.arrayContaining(['mmol/mol', '%']));
  });

  it('fixes <=1% differential percentage normalization while preserving legacy fractional Czech-lab values', () => {
    expect(normalizeToSI('differential.basophilsPct', 1.0, '%')).toBeCloseTo(0.01, 6);
    expect(normalizeToSI('differential.eosinophilsPct', 1.0, '%')).toBeCloseTo(0.01, 6);
    expect(normalizeToSI('differential.basophilsPct', 0.6, '%', { refMin: 0, refMax: 1 })).toBeCloseTo(0.006, 6);
    expect(convertImportValueUnit('differential.basophilsPct', 0.5, '%', '')).toBeCloseTo(0.005, 6);
    expect(convertImportValueUnit('differential.basophilsPct', 1.0, '%', '')).toBeCloseTo(0.01, 6);
    // Preserve legacy Czech fraction-with-% safeguard
    expect(normalizeToSI('differential.basophilsPct', 0.006, '%')).toBe(0.006);
    expect(normalizeToSI('differential.neutrophilsPct', 0.609, '%', { refMin: 45, refMax: 70 })).toBe(0.609);
  });

  it('does not corrupt in-range SI values in the unitless normalizeToSI fallback', () => {
    expect(normalizeToSI('calculatedRatios.tgHdlRatio', 1.5, '')).toBe(1.5);
    expect(normalizeToSI('biochemistry.urea', 7.5, '')).toBe(7.5);
    expect(normalizeToSI('electrolytes.magnesium', 0.85, '')).toBe(0.85);
    expect(normalizeToSI('electrolytes.phosphorus', 1.4, '')).toBe(1.4);
    expect(normalizeToSI('vitamins.vitaminB12', 300, '')).toBe(300);
    expect(normalizeToSI('tumorMarkers.afp', 3.0, '')).toBe(3.0);
    // Clear US-scale unitless values still convert
    expect(normalizeToSI('biochemistry.glucose', 95, '')).toBeCloseTo(95 / 18.018, 3);
    expect(normalizeToSI('thyroid.t3total', 110, '')).toBeCloseTo(110 / 65.13, 3);
  });

  it('matches units case-insensitively in convertUserInputToSI and convertSIToInputUnit', () => {
    expect(convertUserInputToSI('biochemistry.uricAcid', 0.4, 'mmol/L')).toBeCloseTo(400, 4);
    expect(convertSIToInputUnit('biochemistry.uricAcid', 400, 'mmol/L')).toBeCloseTo(0.4, 4);
    expect(convertUserInputToSI('diabetes.cPeptide', 662, 'pmol/L')).toBeCloseTo(2.0, 4);
    expect(convertSIToInputUnit('diabetes.cPeptide', 2.0, 'pmol/L')).toBeCloseTo(662, 4);
    expect(convertUserInputToSI('hormones.prolactin', 212, 'mIU/L')).toBeCloseTo(10, 4);
  });

  it('returns useful non-redundant alternate units across EU, ANZ, and US profiles', () => {
    expect(getAlternateUnitForProfile('tumorMarkers.afp', 10, 'ANZ')).toEqual({ value: 12.1, unit: 'ng/ml' });
    expect(getAlternateUnitForProfile('diabetes.cPeptide', 2, 'US')).toEqual({ value: 662, unit: 'pmol/L' });
    expect(getAlternateUnitForProfile('lipids.lpA', 100, 'EU')).toBeNull();
    expect(getAlternateUnitForProfile('lipids.lpA', 100, 'US')).toBeNull();
    expect(getAlternateUnitForProfile('vitamins.activeB12', 80, 'US')).toBeNull();
    expect(resolveMarkerUnitProfile('lipids.lpAMass', 'ANZ').unit).toBe('mg/dL');
  });

  it('recognizes real-world lab report unit spellings for cell counts, eGFR, antibodies, hormones, and urine ratios', () => {
    const cases: Array<[string, number, string, number]> = [
      ['biochemistry.egfr', 90, 'mL/min/1.73 m^2', 1.5],
      ['biochemistry.egfr', 90, 'mL/min', 1.5],
      ['hematology.wbc', 6.5, '10⁹/L', 6.5],
      ['hematology.wbc', 6.5, '×10^9/L', 6.5],
      ['hematology.wbc', 6.5, 'x10^9/L', 6.5],
      ['hematology.wbc', 6.5, '10*9/L', 6.5],
      ['hematology.rbc', 4.8, '10¹²/L', 4.8],
      ['hematology.rbc', 4.8, 'x10^12/L', 4.8],
      ['diabetes.insulin', 8, 'mIU/L', 8],
      ['thyroid.tsh', 2.0, 'µU/mL', 2.0],
      ['hormones.lh', 5.0, 'mU/mL', 5.0],
      ['thyroid.tpoAb', 20, 'IU/mL', 20],
      ['thyroid.tpoAb', 20, 'kIU/L', 20],
      ['thyroid.tgAb', 50, 'IU/mL', 50],
      ['hormones.cortisol', 120, 'ng/mL', 120 / 0.3625],
      ['hormones.cortisol', 120, 'µg/L', 120 / 0.3625],
      ['urinalysis.albuminCreatinineRatio', 17.68, 'µg/mg', 2.0],
      ['bodyComposition.leanMass', 150, 'lb', 150 / 2.20462],
    ];
    for (const [key, value, unit, expected] of cases) {
      expect(isRecognizedUnitForMarker(key, unit), `${key} recognizes ${unit}`).toBe(true);
      expect(normalizeToSI(key, value, unit, { unitConversionVersion: 2 }), `${key} converts ${unit}`).toBeCloseTo(expected, 2);
    }
  });

  it('keeps derived TG/HDL ratio scoring ranges in canonical SI units when displayed in US mode', () => {
    const data: ScoringData = {
      dates: ['2026-10-01'],
      dateLabels: ['Oct 1, 2026'],
      categories: {
        lipids: {
          label: 'Lipids',
          icon: '',
          markers: {
            triglycerides: {
              name: 'Triglycerides',
              unit: 'mg/dl',
              values: [132.855],
              canonicalScoring: { unit: 'mmol/l', values: [1.5], dateIndices: { '2026-10-01': 0 } },
            },
            hdl: {
              name: 'HDL Cholesterol',
              unit: 'mg/dl',
              values: [38.67],
              canonicalScoring: { unit: 'mmol/l', values: [1.0], dateIndices: { '2026-10-01': 0 } },
            },
          },
        },
        calculatedRatios: {
          label: 'Calculated Ratios',
          icon: '',
          markers: {
            tgHdlRatio: {
              name: 'TG/HDL Ratio',
              unit: '',
              values: [null],
              refMin: 0,
              refMax: 4.0075,
              canonicalScoring: { unit: '', values: [null], refMin: 0, refMax: 1.75, dateIndices: { '2026-10-01': 0 } },
            },
          },
        },
      },
    };
    const hit = getMarkerHit(data, 'calculatedRatios.tgHdlRatio');
    expect(hit).not.toBeNull();
    expect(hit!.canonicalValue).toBeCloseTo(1.5, 4);
    expect(hit!.canonicalReferenceRange).toEqual({ min: 0, max: 1.75 });
  });
});
