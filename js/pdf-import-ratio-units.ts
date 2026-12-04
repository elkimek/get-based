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
}
