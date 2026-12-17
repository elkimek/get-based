export interface ImportedRatioMarker {
  mappedKey?: string | null;
  rawName?: string | null;
  unit?: unknown;
  ratioUnitConvention?: 'si' | 'conventional' | 'molar' | 'whole-urea';
}

// pdf-import-ratio-units.js — reportable ratios and unit-convention inference

export const IMPORTABLE_CALCULATED_MARKER_KEYS = new Set([
  'calculatedRatios.tgHdlRatio',
  'calculatedRatios.ldlHdlRatio',
  'calculatedRatios.apoBapoAIRatio',
  'calculatedRatios.cholHdlRatio',
  'calculatedRatios.nlr',
  'calculatedRatios.plr',
  'calculatedRatios.mlr',
  'calculatedRatios.lmr',
  'calculatedRatios.cd4Cd8Ratio',
  'calculatedRatios.testosteroneEstradiolRatio',
  'calculatedRatios.lhFshRatio',
  'calculatedRatios.progesteroneEstradiolRatio',
  'calculatedRatios.testosteroneLhRatio',
  'calculatedRatios.testosteroneCortisolRatio',
  'calculatedRatios.dheaSCortisolRatio',
  'calculatedRatios.testosteroneDhtRatio',
  'calculatedRatios.estimatedWholeBloodViscosity',
  'calculatedRatios.deRitisRatio',
  'calculatedRatios.copperZincRatio',
  'calculatedRatios.ft3ft4Ratio',
  'calculatedRatios.bunCreatRatio',
  'calculatedRatios.crpHdlRatio',
  'calculatedRatios.atherogenicIndexPlasma',
  'calculatedRatios.tygIndex',
  'calculatedRatios.albuminGlobulinRatio',
  'calculatedRatios.fib4Index',
  'calculatedRatios.systemicImmuneInflammationIndex',
  'calculatedRatios.anionGap',
]);

function normalizedUnit(value: unknown): string {
  return String(value || '').trim().toLowerCase().replace(/[µμ]/g, 'u').replace(/\s+/g, '');
}

function markerUnitByKey(markers: Array<ImportedRatioMarker | null | undefined>, key: string): string {
  return normalizedUnit(markers.find(marker => marker?.mappedKey === key)?.unit);
}

const RATIO_UNIT_RULES: ReadonlyArray<[string, string, string, readonly string[], readonly string[], readonly string[], readonly string[]]> = [
  ['calculatedRatios.tgHdlRatio', 'lipids.triglycerides', 'lipids.hdl', ['mg/dl', 'mg/l', 'g/l'], ['mg/dl', 'mg/l', 'g/l'], ['mmol/l'], ['mmol/l']],
  ['calculatedRatios.ft3ft4Ratio', 'thyroid.ft3', 'thyroid.ft4', ['pg/ml'], ['ng/dl'], ['pmol/l'], ['pmol/l']],
  // When T (nmol/L) and E2 (pmol/L) appear together on an SI report, labs vary between
  // nmol/pmol and molar pmol/pmol; leave ambiguous reports unverified so components recompute.
  ['calculatedRatios.testosteroneEstradiolRatio', 'hormones.testosterone', 'hormones.estradiol', ['ng/dl'], ['pg/ml'], ['pmol/l'], ['pmol/l']],
  ['calculatedRatios.progesteroneEstradiolRatio', 'hormones.progesterone', 'hormones.estradiol', ['pg/ml'], ['pg/ml'], ['pmol/l'], ['pmol/l']],
  ['calculatedRatios.testosteroneLhRatio', 'hormones.testosterone', 'hormones.lh', ['ng/dl'], ['u/l', 'iu/l', 'miu/ml', 'mu/ml'], ['nmol/l'], ['u/l', 'iu/l', 'miu/ml', 'mu/ml']],
  ['calculatedRatios.testosteroneCortisolRatio', 'hormones.testosterone', 'hormones.cortisol', ['ng/dl'], ['ug/dl', 'mcg/dl'], ['nmol/l'], ['nmol/l']],
  ['calculatedRatios.dheaSCortisolRatio', 'hormones.dheaS', 'hormones.cortisol', ['ug/dl', 'mcg/dl'], ['ug/dl', 'mcg/dl'], ['nmol/l'], ['nmol/l']],
  ['calculatedRatios.testosteroneDhtRatio', 'hormones.testosterone', 'hormones.dht', ['ng/dl'], ['ng/dl'], ['nmol/l'], ['nmol/l']],
];

/**
 * A ratio printed without a unit can still use either SI component numbers or
 * conventional US component numbers. Preserve that convention as metadata so
 * storage normalization is deterministic without changing the report's label.
 */
export function annotateImportedRatioUnitConventions(markers: Array<ImportedRatioMarker | null | undefined>): void {
  for (const [ratioKey, numKey, denKey, convNum, convDen, siNum, siDen] of RATIO_UNIT_RULES) {
    const ratio = markers.find(marker => marker?.mappedKey === ratioKey);
    if (!ratio) continue;
    const nUnit = markerUnitByKey(markers, numKey);
    const dUnit = markerUnitByKey(markers, denKey);
    if (!nUnit || !dUnit) continue;
    delete ratio.ratioUnitConvention;
    if (convNum.includes(nUnit) && convDen.includes(dUnit)) ratio.ratioUnitConvention = 'conventional';
    else if (siNum.includes(nUnit) && siDen.includes(dUnit)) ratio.ratioUnitConvention = 'si';
  }

  // AIP is defined in molar mmol/mmol even on reports whose TG/HDL rows are printed in mg/dL.
  // Never overwrite an explicit convention or guess 'conventional' from component units alone;
  // leave ambiguous reported AIP unverified so components recompute canonically when present.
  const bunCreat = markers.find(marker => marker?.mappedKey === 'calculatedRatios.bunCreatRatio');
  if (bunCreat && !bunCreat.ratioUnitConvention) {
    const unit = normalizedUnit(bunCreat.unit);
    const name = String(bunCreat.rawName || '');
    const isBun = /\bbun\b|urea[ -]+nitrogen|močovinový dusík/i.test(name);
    const isWholeUrea = /urea|urée|močovina|harnstoff/i.test(name) && !isBun;
    if (unit === 'mmol/mmol' || unit === 'mol/mol') {
      bunCreat.ratioUnitConvention = 'molar';
    } else if (isWholeUrea && (unit === 'mg/mg' || unit === 'g/g' || unit === 'mg/dl')) {
      bunCreat.ratioUnitConvention = 'whole-urea';
    }
  }
}
