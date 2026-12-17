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

/**
 * A ratio printed without a unit can still use either SI component numbers or
 * conventional US component numbers. Preserve that convention as metadata so
 * storage normalization is deterministic without changing the report's label.
 */
export function annotateImportedRatioUnitConventions(markers: Array<ImportedRatioMarker | null | undefined>): void {
  const tgHdl = markers.find(marker => marker?.mappedKey === 'calculatedRatios.tgHdlRatio');
  if (tgHdl) {
    const tgUnit = markerUnitByKey(markers, 'lipids.triglycerides');
    const hdlUnit = markerUnitByKey(markers, 'lipids.hdl');
    if (tgUnit && hdlUnit) {
      delete tgHdl.ratioUnitConvention;
      const massUnits = new Set(['mg/dl', 'mg/l', 'g/l']);
      if (massUnits.has(tgUnit) && massUnits.has(hdlUnit)) tgHdl.ratioUnitConvention = 'conventional';
      else if (tgUnit === 'mmol/l' && hdlUnit === 'mmol/l') tgHdl.ratioUnitConvention = 'si';
    }
  }

  const ftRatio = markers.find(marker => marker?.mappedKey === 'calculatedRatios.ft3ft4Ratio');
  if (ftRatio) {
    const ft3Unit = markerUnitByKey(markers, 'thyroid.ft3');
    const ft4Unit = markerUnitByKey(markers, 'thyroid.ft4');
    if (ft3Unit && ft4Unit) {
      delete ftRatio.ratioUnitConvention;
      if (ft3Unit === 'pg/ml' && ft4Unit === 'ng/dl') ftRatio.ratioUnitConvention = 'conventional';
      else if (ft3Unit === 'pmol/l' && ft4Unit === 'pmol/l') ftRatio.ratioUnitConvention = 'si';
    }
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

  // Reproductive hormone ratios: annotate only unambiguous component-unit pairings.
  // When T (nmol/L) and E2 (pmol/L) appear together on an SI report, labs vary between
  // nmol/pmol and molar pmol/pmol; leave ambiguous reports unverified so components recompute.
  const te2Ratio = markers.find(marker => marker?.mappedKey === 'calculatedRatios.testosteroneEstradiolRatio');
  if (te2Ratio) {
    const tUnit = markerUnitByKey(markers, 'hormones.testosterone');
    const e2Unit = markerUnitByKey(markers, 'hormones.estradiol');
    if (tUnit && e2Unit) {
      delete te2Ratio.ratioUnitConvention;
      if (tUnit === 'ng/dl' && e2Unit === 'pg/ml') te2Ratio.ratioUnitConvention = 'conventional';
      else if (tUnit === 'pmol/l' && e2Unit === 'pmol/l') te2Ratio.ratioUnitConvention = 'si';
    }
  }

  const p4e2Ratio = markers.find(marker => marker?.mappedKey === 'calculatedRatios.progesteroneEstradiolRatio');
  if (p4e2Ratio) {
    const p4Unit = markerUnitByKey(markers, 'hormones.progesterone');
    const e2Unit = markerUnitByKey(markers, 'hormones.estradiol');
    if (p4Unit && e2Unit) {
      delete p4e2Ratio.ratioUnitConvention;
      if (p4Unit === 'pg/ml' && e2Unit === 'pg/ml') p4e2Ratio.ratioUnitConvention = 'conventional';
      else if (p4Unit === 'pmol/l' && e2Unit === 'pmol/l') p4e2Ratio.ratioUnitConvention = 'si';
    }
  }

  const tLhRatio = markers.find(marker => marker?.mappedKey === 'calculatedRatios.testosteroneLhRatio');
  if (tLhRatio) {
    const tUnit = markerUnitByKey(markers, 'hormones.testosterone');
    const lhUnit = markerUnitByKey(markers, 'hormones.lh');
    const validLh = lhUnit === 'u/l' || lhUnit === 'iu/l' || lhUnit === 'miu/ml' || lhUnit === 'mu/ml';
    if (tUnit && validLh) {
      delete tLhRatio.ratioUnitConvention;
      if (tUnit === 'ng/dl') tLhRatio.ratioUnitConvention = 'conventional';
      else if (tUnit === 'nmol/l') tLhRatio.ratioUnitConvention = 'si';
    }
  }

  const tcRatio = markers.find(marker => marker?.mappedKey === 'calculatedRatios.testosteroneCortisolRatio');
  if (tcRatio) {
    const tUnit = markerUnitByKey(markers, 'hormones.testosterone');
    const cUnit = markerUnitByKey(markers, 'hormones.cortisol');
    if (tUnit && cUnit) {
      delete tcRatio.ratioUnitConvention;
      if (tUnit === 'ng/dl' && (cUnit === 'ug/dl' || cUnit === 'mcg/dl')) tcRatio.ratioUnitConvention = 'conventional';
      else if (tUnit === 'nmol/l' && cUnit === 'nmol/l') tcRatio.ratioUnitConvention = 'si';
    }
  }

  const dheasCRatio = markers.find(marker => marker?.mappedKey === 'calculatedRatios.dheaSCortisolRatio');
  if (dheasCRatio) {
    const dUnit = markerUnitByKey(markers, 'hormones.dheaS');
    const cUnit = markerUnitByKey(markers, 'hormones.cortisol');
    if (dUnit && cUnit) {
      delete dheasCRatio.ratioUnitConvention;
      if ((dUnit === 'ug/dl' || dUnit === 'mcg/dl') && (cUnit === 'ug/dl' || cUnit === 'mcg/dl')) dheasCRatio.ratioUnitConvention = 'conventional';
      else if (dUnit === 'nmol/l' && cUnit === 'nmol/l') dheasCRatio.ratioUnitConvention = 'si';
    }
  }

  const tDhtRatio = markers.find(marker => marker?.mappedKey === 'calculatedRatios.testosteroneDhtRatio');
  if (tDhtRatio) {
    const tUnit = markerUnitByKey(markers, 'hormones.testosterone');
    const dhtUnit = markerUnitByKey(markers, 'hormones.dht');
    if (tUnit && dhtUnit) {
      delete tDhtRatio.ratioUnitConvention;
      if (tUnit === 'ng/dl' && dhtUnit === 'ng/dl') tDhtRatio.ratioUnitConvention = 'conventional';
      else if (tUnit === 'nmol/l' && dhtUnit === 'nmol/l') tDhtRatio.ratioUnitConvention = 'si';
    }
  }
}
