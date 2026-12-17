import type { AdapterMarkerDefinition } from './adapters.js';
import type { LabEntryDraft } from './lab-entry.js';
import type { ProfileMarkerData, ProfileMarkerMetadata, ProfileImportMarker, ProfileImportSnapshot } from './profile-marker-alias-migrations.js';
// profile-marker-migrations.js - Marker alias, unit-suffix, and specialty import repairs.

import {
  MARKER_SCHEMA,
  normalizeClinicalUnit,
  normalizeToSI,
  type ClinicalImportContext,
} from './schema.js';
import { SPECIALTY_MARKER_DEFS } from './specialty-marker-catalog.js';
import { deleteLabEntryMarker, renameLabEntryMarker } from './lab-entry.js';
import {
  convertManualOriginalToSI,
  finiteNumericValue,
  isConvertibleUnitForStandardMarker,
  normalizeProfileMarkerLabel as _normalizeProfileMarkerLabel,
  remapDateScopedMarkerMetadata,
  remapGlobalProfileMarkerMetadata,
  remapImportSnapshotMarkerKey,
  preserveExactStandardCustomRanges,
  repairCanonicalMarkerAliases,
  repairNamedStandardMarkerAliases,
} from './profile-marker-alias-migrations.js';
import { ensureProductFattyAcidCustomMarker, repairSnapshotBackedProductFattyAcidMetadata } from './profile-fatty-acid-migrations.js';

export { finiteNumericValue };

const MARKER_KEY_UNIT_SUFFIXES: Readonly<Record<string, string>> = {
  ukatl: 'µkat/l',
  katl: 'kat/l',
  mmoll: 'mmol/l',
  umoll: 'µmol/l',
  nmoll: 'nmol/l',
  pmoll: 'pmol/l',
  mgl: 'mg/l',
  ugl: 'µg/l',
  ngl: 'ng/l',
  gl: 'g/l',
  iul: 'IU/l',
  ul: 'U/l',
  percent: '%',
};

function _inferUnitFromMarkerSuffix(value: unknown): string | null {
  const match = String(value || '').match(/(u?katl|mmoll|umoll|nmoll|pmoll|mgl|ugl|ngl|gl|iul|ul|percent)$/i);
  return match ? (MARKER_KEY_UNIT_SUFFIXES[match[1]!.toLowerCase()] ?? null) : null;
}

function _stripProfileMarkerUnitSuffix(value: unknown) {
  return String(value || '').replace(/(?:u?katl|mmoll|umoll|nmoll|pmoll|mgl|ugl|ngl|gl|iul|ul|percent)$/i, '');
}

function _hasProfileMarkerUnitDecoration(value: unknown) {
  const raw = String(value || '');
  if (!raw) return false;
  if (_stripProfileMarkerUnitSuffix(raw) !== raw) return true;
  return /\s*[\(\[]\s*[^)\]]*(?:u?kat|mmol|umol|nmol|pmol|mol|mg|ug|ng|pg|g\s*\/\s*l|m\s*u|iu\s*\/\s*l|u\s*\/\s*l|10\s*\^?\s*\d+|arb\.?\s*j\.?|fl|%)[^)\]]*[\)\]]\s*/i.test(raw.replace(/[\u00b5\u03bc]/g, 'u'));
}

function _buildProfileStandardMarkerLookup() {
  const lookup = new Map<string, string>();
    const add = (label: unknown, key: string) => {
    const normalized = _normalizeProfileMarkerLabel(label);
    if (normalized && !lookup.has(normalized)) lookup.set(normalized, key);
    const suffixStripped = _normalizeProfileMarkerLabel(_stripProfileMarkerUnitSuffix(label));
    if (suffixStripped && !lookup.has(suffixStripped)) lookup.set(suffixStripped, key);
  };
  for (const [catKey, cat] of Object.entries(MARKER_SCHEMA)) {
    if (cat.calculated) continue;
    for (const [markerKey, marker] of Object.entries(cat.markers || {})) {
      const fullKey = `${catKey}.${markerKey}`;
      add(markerKey, fullKey);
      add(marker.name, fullKey);
    }
  }
  return lookup;
}

const CALCULATED_RATIO_PROFILE_ALIASES: ReadonlyArray<readonly [string, readonly string[]]> = Object.freeze([
  ['calculatedRatios.tgHdlRatio', ['tghdl', 'tghdlratio', 'triglyceridehdlratio', 'triglyceridestohdlratio']],
  ['calculatedRatios.ldlHdlRatio', ['ldlhdl', 'ldlhdlratio', 'ldltohdlratio']],
  ['calculatedRatios.apoBapoAIRatio', ['apobapoai', 'apobapoairatio', 'apobapoa1', 'apobapoa1ratio']],
  ['calculatedRatios.cholHdlRatio', ['cholhdl', 'cholhdlratio', 'cholesterolhdlratio', 'totalcholesterolhdlratio']],
  ['calculatedRatios.nlr', ['nlr', 'neutrophillymphocyteratio', 'neutrophiltolymphocyteratio']],
  ['calculatedRatios.plr', ['plr', 'plateletlymphocyteratio', 'platelettolymphocyteratio']],
  ['calculatedRatios.mlr', ['mlr', 'monocytelymphocyteratio', 'monocytetolymphocyteratio']],
  ['calculatedRatios.deRitisRatio', ['deritis', 'deritisratio', 'astalt', 'astaltratio']],
  ['calculatedRatios.copperZincRatio', ['copperzincratio', 'cuznratio']],
  ['calculatedRatios.ft3ft4Ratio', ['freet3freet4ratio', 'ft3ft4ratio']],
  ['calculatedRatios.bunCreatRatio', ['buncreatinineratio', 'buncreatratio']],
  ['calculatedRatios.crpHdlRatio', ['hscrphdlratio', 'hscrphdlcratio']],
  ['calculatedRatios.atherogenicIndexPlasma', ['atherogenicindexofplasma', 'aip']],
  ['calculatedRatios.tygIndex', ['triglycerideglucoseindex', 'tygindex', 'tyg']],
  ['calculatedRatios.albuminGlobulinRatio', ['albuminglobulinratio']],
  ['calculatedRatios.fib4Index', ['fib4', 'fib4index', 'fib4score']],
  ['calculatedRatios.systemicImmuneInflammationIndex', ['systemicimmuneinflammationindex', 'sii']],
  ['calculatedRatios.anionGap', ['aniongap']],
  ['calculatedRatios.testosteroneEstradiolRatio', ['testosteroneestradiolratio', 'testosteronetoestradiolratio', 'testosteroneoestradiolratio', 'testosteronee2ratio', 'te2ratio', 'ttoe2ratio', 'te2']],
  ['calculatedRatios.lhFshRatio', ['lhfsh', 'lhfshratio', 'lhtofshratio']],
  ['calculatedRatios.progesteroneEstradiolRatio', ['progesteroneestradiolratio', 'progesteronetoestradiolratio', 'progesteroneoestradiolratio', 'progesteronee2ratio', 'p4e2ratio', 'pge2ratio', 'pe2ratio']],
  ['calculatedRatios.testosteroneLhRatio', ['testosteronelhratio', 'testosteronetolhratio', 'tlhratio', 'tlh']],
  ['calculatedRatios.testosteroneCortisolRatio', ['testosteronecortisolratio', 'testosteronetocortisolratio', 'tcratio']],
  ['calculatedRatios.dheaSCortisolRatio', ['dheascortisolratio', 'dheastocortisolratio']],
  ['calculatedRatios.testosteroneDhtRatio', ['testosteronedhtratio', 'testosteronetodhtratio', 'tdhtratio']],
  ['calculatedRatios.estimatedWholeBloodViscosity', ['wholebloodviscosity', 'estimatedwholebloodviscosity', 'wbv']],
]);

/**
 * Move lab-reported calculations that predate their schema definitions out of
 * arbitrary/custom categories and onto the one canonical calculated-ratio key.
 * Existing canonical values win when both keys occur on the same draw.
 *
 */
function _repairCalculatedRatioAliases(data: ProfileMarkerData) {
  const lookup = new Map<string, string>();
  for (const [target, aliases] of CALCULATED_RATIO_PROFILE_ALIASES) {
    const markerKey = target.split('.')[1];
    const schemaMarker = MARKER_SCHEMA.calculatedRatios?.markers?.[markerKey!];
    for (const label of [markerKey, schemaMarker?.name, ...aliases]) {
      const normalized = _normalizeProfileMarkerLabel(label);
      if (normalized && !lookup.has(normalized)) lookup.set(normalized, target);
    }
  }

  const candidates = new Set(Object.keys(data.customMarkers || {}));
  for (const entry of data.entries || []) {
    for (const key of Object.keys(entry?.markers || {})) candidates.add(key);
  }
  for (const snapshot of data.importSnapshots || []) {
    for (const marker of snapshot?.markers || []) {
      if (marker?.mappedKey) candidates.add(marker.mappedKey);
      if (marker?.suggestedKey) candidates.add(marker.suggestedKey);
    }
  }

  for (const oldKey of candidates) {
    const [catKey, markerKey] = oldKey.split('.');
    if (!markerKey || SPECIALTY_MARKER_DEFS[oldKey]) continue;
    if (MARKER_SCHEMA[catKey!]?.markers?.[markerKey!]) continue;
    const definition = data.customMarkers?.[oldKey] || {};
    const target = lookup.get(_normalizeProfileMarkerLabel(definition?.name))
      || lookup.get(_normalizeProfileMarkerLabel(markerKey));
    if (!target || target === oldKey) continue;

    for (const entry of data.entries || []) {
      renameLabEntryMarker(entry, oldKey, target, { stamp: false });
    }
    for (const snapshot of data.importSnapshots || []) {
      for (const marker of snapshot?.markers || []) {
        if (marker?.mappedKey !== oldKey && marker?.suggestedKey !== oldKey) continue;
        marker.mappedKey = target;
        marker.suggestedKey = null;
        marker.matched = true;
      }
    }

    _copyDateScopedProfileMarkerData(data, oldKey, target);
    _copyGlobalProfileMarkerData(data, oldKey, target);
    _deleteDateScopedProfileMarkerData(data, oldKey);
    _deleteGlobalProfileMarkerData(data, oldKey);
    if (data.customMarkers) delete data.customMarkers[oldKey];
  }
}

function _repairUnitSuffixedStandardMarkers(data: ProfileMarkerData) {
  if (!data.entries?.length) return;
  const lookup = _buildProfileStandardMarkerLookup();
  const candidates = new Set(Object.keys(data.customMarkers || {}));
  for (const entry of data.entries) {
    for (const key of Object.keys(entry.markers || {})) candidates.add(key);
  }
  const toDelete: string[] = [];
  for (const fullKey of candidates) {
    const def = data.customMarkers?.[fullKey] || {};
    const [catKey, markerKey] = fullKey.split('.');
    if (!markerKey || SPECIALTY_MARKER_DEFS[fullKey]) continue;
    if (MARKER_SCHEMA[catKey!]?.markers?.[markerKey!]) continue;
    const looksUnitSuffixed = _hasProfileMarkerUnitDecoration(def?.name) || _hasProfileMarkerUnitDecoration(markerKey);
    if (!looksUnitSuffixed) continue;
    const target = lookup.get(_normalizeProfileMarkerLabel(def?.name))
      || lookup.get(_normalizeProfileMarkerLabel(markerKey))
      || lookup.get(_normalizeProfileMarkerLabel(_stripProfileMarkerUnitSuffix(markerKey)));
    if (!target || target === fullKey) continue;
    const [targetCatKey, targetMarkerKey] = target.split('.');
    if (catKey === 'urinalysis' && targetCatKey !== 'urinalysis') continue;
    const standard = MARKER_SCHEMA[targetCatKey!]?.markers?.[targetMarkerKey!];
    if (!standard) continue;

    const hasExplicitUnit = Object.hasOwn(def, 'unit') && def.unit != null;
    const rawUnit = hasExplicitUnit
      ? String(def.unit)
      : (_inferUnitFromMarkerSuffix(markerKey) ?? '');
    const normSourceUnit = normalizeClinicalUnit(rawUnit);
    const normStandardUnit = normalizeClinicalUnit(standard.unit);
    const exactUnitMatch = normSourceUnit === normStandardUnit;
    const needsConversion = !exactUnitMatch && Boolean(normSourceUnit) && isConvertibleUnitForStandardMarker(target, rawUnit, def?.name);
    if (!exactUnitMatch && !needsConversion) continue;

    const convertUnit = needsConversion ? rawUnit : null;
    const convContext: ClinicalImportContext = {
      unitConversionVersion: 2,
      ...(typeof def?.name === 'string' && def.name ? { rawName: def.name } : {}),
      ...(def?.refMax !== undefined ? { refMax: def.refMax } : {}),
    };
    for (const entry of data.entries) {
      if (convertUnit && entry.markers && Object.hasOwn(entry.markers, fullKey) && !Object.hasOwn(entry.markers, target)) {
        const num = finiteNumericValue(entry.markers[fullKey]);
        if (num !== null) {
          const si = normalizeToSI(target, num, convertUnit, convContext);
          if (si !== null && Number.isFinite(si)) entry.markers[fullKey] = si;
        }
        if (entry.manualOriginals && Object.hasOwn(entry.manualOriginals, fullKey) && !Object.hasOwn(entry.manualOriginals, target)) {
          entry.manualOriginals[fullKey] = convertManualOriginalToSI(entry.manualOriginals[fullKey], target, convertUnit, convContext);
        }
      }
      renameLabEntryMarker(entry, fullKey, target, { stamp: false });
    }
    remapImportSnapshotMarkerKey(data, fullKey, target);
    remapDateScopedMarkerMetadata(data, fullKey, target, convertUnit, convContext);
    remapGlobalProfileMarkerMetadata(data, fullKey, target, convertUnit, convContext);
    if (data.customMarkers?.[fullKey]) toDelete.push(fullKey);
  }
  for (const key of toDelete) delete data.customMarkers![key];
}

function _hasPositiveSpadiaLabel(value: unknown) {
  const compact = _normalizeProfileMarkerLabel(value);
  if (!compact.includes('spadia')) return false;
  const text = String(value || '').toLowerCase();
  if (/\b(?:non|not|no|without)[\s_-]*spadia\b/.test(text)) return false;
  return !/(?:non|not|no|without)spadia/.test(compact);
}

const FRACTION_STORED_PERCENT_MARKERS = new Set([
  'differential.neutrophilsPct',
  'differential.lymphocytesPct',
  'differential.monocytesPct',
  'differential.eosinophilsPct',
  'differential.basophilsPct',
]);

function _isProfilePercentUnit(value: unknown) {
  const normalized = String(value || '')
    .toLowerCase()
    .replace(/\s/g, '')
    .replace(/[\u00b5\u03bc]/g, 'u');
  return normalized === '%' || normalized === 'pct' || normalized === 'percent' || normalized === 'percentage';
}

function _isSpadiaFattyAcidSource(value: unknown) {
  const compact = _normalizeProfileMarkerLabel(value);
  return _hasPositiveSpadiaLabel(value) && (compact.includes('fattyacid') || compact.includes('mastnekyseliny'));
}

function _isSpadiaFattyAcidMarkerMetadata(marker: ProfileImportMarker | null | undefined) {
  const key = marker?.mappedKey || marker?.suggestedKey || '';
  if (key.startsWith('spadiaFA.')) return true;
  const group = _normalizeProfileMarkerLabel(marker?.suggestedGroup || '');
  return _hasPositiveSpadiaLabel(marker?.suggestedCategoryLabel || '') && (!group || group.includes('fattyacid') || group.includes('mastnekyseliny'));
}

function _hasFattyAcidSnapshotMarker(snap: ProfileImportSnapshot | null | undefined) {
  return Array.isArray(snap?.markers) && snap.markers.some(marker => {
    const key = marker?.mappedKey || marker?.suggestedKey || '';
    if (_fattyAcidMarkerPart(key) || key.startsWith('spadiaFA.')) return true;
    const group = _normalizeProfileMarkerLabel(marker?.suggestedGroup || '');
    return group.includes('fattyacid') || group.includes('mastnekyseliny');
  });
}

function _snapshotSourceText(snap: ProfileImportSnapshot | null | undefined) {
  const parts: unknown[] = [];
  if (snap?.fileName) parts.push(snap.fileName);
  if (snap?.sourceFile) parts.push(snap.sourceFile);
  if (Array.isArray(snap?.sourceFiles)) parts.push(...snap.sourceFiles);
  if (snap?.sourceType) parts.push(snap.sourceType);
  if (snap?.sourceName) parts.push(snap.sourceName);
  if (snap?.sourceLabel) parts.push(snap.sourceLabel);
  if (snap?.source) parts.push(snap.source);
  if (snap?.importer) parts.push(snap.importer);
  if (snap?.importerName) parts.push(snap.importerName);
  return parts.join(' ');
}

function _isSpadiaFattyAcidSnapshot(snap: ProfileImportSnapshot | null | undefined) {
  const fileText = `${snap?.fileName || ''} ${snap?.sourceFile || ''} ${Array.isArray(snap?.sourceFiles) ? snap.sourceFiles.join(' ') : ''}`;
  if (_isSpadiaFattyAcidSource(fileText)) return true;
  const productText = `${snap?.labName || ''} ${snap?.productLabel || ''}`;
  if (_isSpadiaFattyAcidSource(productText)) return true;
  const sourceText = _snapshotSourceText(snap);
  if (_isSpadiaFattyAcidSource(sourceText)) return true;
  if (_hasPositiveSpadiaLabel(`${fileText} ${productText} ${sourceText}`) && _hasFattyAcidSnapshotMarker(snap)) return true;
  return Array.isArray(snap?.markers) && snap.markers.some(_isSpadiaFattyAcidMarkerMetadata);
}

function _entrySourceText(entry: LabEntryDraft | null | undefined) {
  const parts: unknown[] = [];
  if (entry?.sourceFile) parts.push(entry.sourceFile);
  if (Array.isArray(entry?.sourceFiles)) parts.push(...entry.sourceFiles);
  if (entry?.markerSources && typeof entry.markerSources === 'object') {
    for (const source of Object.values(entry.markerSources)) {
      if (source?.file) parts.push(source.file);
    }
  }
  return parts.join(' ');
}

function _copyDateScopedProfileMarkerData(data: ProfileMarkerData, oldKey: string, nextKey: string, date: unknown = null) {
  const copyExact = (obj: ProfileMarkerMetadata | null | undefined, scopedDate: unknown) => {
    if (!obj) return;
    const from = `${oldKey}:${scopedDate}`;
    const to = `${nextKey}:${scopedDate}`;
    if (obj[from] !== undefined && obj[to] === undefined) obj[to] = obj[from];
  };
  const copyAll = (obj: ProfileMarkerMetadata | null | undefined) => {
    if (!obj) return;
    const prefix = `${oldKey}:`;
    for (const key of Object.keys(obj)) {
      if (!key.startsWith(prefix)) continue;
      const to = `${nextKey}:${key.slice(prefix.length)}`;
      if (obj[to] === undefined) obj[to] = obj[key];
    }
  };
  if (date) {
    copyExact(data.manualValues, date);
    copyExact(data.markerValueNotes, date);
    copyExact(data.markerLabels, date);
    copyExact(data.refOverrides, date);
  } else {
    copyAll(data.manualValues);
    copyAll(data.markerValueNotes);
    copyAll(data.markerLabels);
    copyAll(data.refOverrides);
  }
}

function _deleteDateScopedProfileMarkerData(data: ProfileMarkerData, oldKey: string, date: unknown = null) {
  const deleteExact = (obj: ProfileMarkerMetadata | null | undefined, scopedDate: unknown) => {
    if (!obj) return;
    delete obj[`${oldKey}:${scopedDate}`];
  };
  const deleteAll = (obj: ProfileMarkerMetadata | null | undefined) => {
    if (!obj) return;
    const prefix = `${oldKey}:`;
    for (const key of Object.keys(obj)) {
      if (key.startsWith(prefix)) delete obj[key];
    }
  };
  if (date) {
    deleteExact(data.manualValues, date);
    deleteExact(data.markerValueNotes, date);
    deleteExact(data.markerLabels, date);
    deleteExact(data.refOverrides, date);
  } else {
    deleteAll(data.manualValues);
    deleteAll(data.markerValueNotes);
    deleteAll(data.markerLabels);
    deleteAll(data.refOverrides);
  }
}

function _copyGlobalProfileMarkerData(data: ProfileMarkerData, oldKey: string, nextKey: string) {
  if (data.refOverrides?.[oldKey] && !data.refOverrides[nextKey]) data.refOverrides[nextKey] = data.refOverrides[oldKey];
  if (data.markerNotes?.[oldKey] && !data.markerNotes[nextKey]) data.markerNotes[nextKey] = data.markerNotes[oldKey];
  if (data.markerLabels?.[oldKey] && !data.markerLabels[nextKey]) data.markerLabels[nextKey] = data.markerLabels[oldKey];
}

function _deleteGlobalProfileMarkerData(data: ProfileMarkerData, oldKey: string) {
  if (data.refOverrides) delete data.refOverrides[oldKey];
  if (data.markerNotes) delete data.markerNotes[oldKey];
  if (data.markerLabels) delete data.markerLabels[oldKey];
}

function _profileHasStructuralMarkerKey(data: ProfileMarkerData, key: string) {
  if (data.entries?.some(entry => entry.markers && Object.prototype.hasOwnProperty.call(entry.markers, key))) return true;
  if (data.importSnapshots?.some(snap => Array.isArray(snap.markers) && snap.markers.some(m => m?.mappedKey === key || m?.suggestedKey === key))) return true;
  return false;
}

function _profileHasStructuralMarkerKeyOnDate(data: ProfileMarkerData, key: string, date: unknown) {
  if (!date) return _profileHasStructuralMarkerKey(data, key);
  if (data.entries?.some(entry => entry.date === date && entry.markers && Object.prototype.hasOwnProperty.call(entry.markers, key))) return true;
  if (data.importSnapshots?.some(snap => (!snap?.date || snap.date === date) && Array.isArray(snap.markers) && snap.markers.some(m => m?.mappedKey === key || m?.suggestedKey === key))) return true;
  return false;
}

function _fattyAcidMarkerPart(key: string | null | undefined) {
  const prefix = 'fattyAcids.';
  if (!key?.startsWith(prefix)) return null;
  const markerPart = key.slice(prefix.length);
  return markerPart && !markerPart.includes('.') ? markerPart : null;
}

function _profileMarkerValuesMatch(a: unknown, b: unknown) {
  const aNum = finiteNumericValue(a);
  const bNum = finiteNumericValue(b);
  if (aNum !== null && bNum !== null) return Math.abs(aNum - bNum) < 1e-9;
  return a !== null && a !== undefined && a === b;
}

/**
 * Older imports could normalize a marker value while leaving the adopted lab
 * interval in the report's activity/conventional unit. Saved import snapshots
 * retain the raw range and unit, so exact snapshot matches can be repaired
 * without guessing or touching genuinely manual ranges.
 *
 */
/** Each repair keeps its own field-pair array, in the original mutation order. */
function profileRangeFields(): [string, string][] {
  return [
    ['refMin', 'refMin'],
    ['refMax', 'refMax'],
    ['labRefMin', 'refMin'],
    ['labRefMax', 'refMax'],
  ];
}

// Reconstruct an imported measurement only when the original report row still
// owns that field. Manual edits and entries without surviving evidence stay intact.
function repairReviewedMeasurementUnits(data: ProfileMarkerData) {
  for (const snapshot of data.importSnapshots || []) {
    if (!snapshot.id || !snapshot.markers) continue;
    for (const [index, marker] of snapshot.markers.entries()) {
      if (!marker || snapshot.excludedIndices?.includes(index)) continue;
      const key = marker.mappedKey || marker.suggestedKey;
      if (!key || typeof marker.value !== 'number' || !Number.isFinite(marker.value)) continue;
      const entries = (data.entries || []).filter(entry => entry.markerSources?.[key]?.snapshotId === snapshot.id && !entry.markerSources?.[key]?.manuallyEdited);
      if (key === 'diabetes.homaIR') {
        for (const entry of entries) {
          const source = entry.markerSources![key]!;
          source.reported = true;
          delete source.derivedFrom;
          if (entry.markers) entry.markers[key] = marker.value;
        }
        continue;
      }
      if (marker.unitConversionVersion === 2) continue;
      const unit = normalizeClinicalUnit(marker.unit);
      const massAssay = key === 'lipids.lpA' && ['mg/dl', 'mg/l', 'g/l'].includes(unit);
      const lowPercent = key === 'differential.basophilsPct' && _isProfilePercentUnit(marker.unit) && marker.refMax === 1;
      const wholeUrea = key === 'biochemistry.urea' && unit === 'mg/dl' && /urea|urée|močovina|harnstoff/i.test(marker.rawName || '');
      const dDimer = key === 'coagulation.dDimer' && ['ng/mlfeu','ug/lfeu','ug/mlfeu'].includes(unit);
      if (!massAssay && !wholeUrea && !dDimer && !lowPercent) continue;
      const correctedKey = massAssay ? 'lipids.lpAMass' : key;
      marker.unitConversionVersion = 2;
      const corrected = normalizeToSI(correctedKey, marker.value, marker.unit, marker);
      for (const entry of entries) {
        if (!entry.markers || !Object.hasOwn(entry.markers, key)) continue;
        if (massAssay) {
          if (Object.hasOwn(entry.markers, correctedKey)) {
            deleteLabEntryMarker(entry, key, { recordTombstone: false, stamp: false });
            continue;
          }
          renameLabEntryMarker(entry, key, correctedKey, { stamp: false });
        }
        entry.markers[correctedKey] = corrected;
      }
      if (massAssay) {
        marker.mappedKey = correctedKey;
        marker.suggestedKey = null;
        marker.matched = true;
      }
      const override = data.refOverrides?.[key];
      if (!override || override.labRefSnapshotId !== snapshot.id) continue;
      const destination = massAssay ? (data.refOverrides![correctedKey] ||= {}) : override;
      for (const [field, rawField] of profileRangeFields()) {
        const isActive = field === 'refMin' || field === 'refMax';
        if (isActive && override.refSource !== 'import') continue;
        const raw = marker[rawField];
        if (typeof raw === 'number' && (!isActive || destination.refSource !== 'manual')) destination[field] = normalizeToSI(correctedKey, raw, marker.unit, marker);
        if (massAssay) delete override[field];
      }
      if (massAssay) {
        for (const field of ['labRefDate', 'labRefSnapshotId']) { destination[field] = override[field]; delete override[field]; }
        if (override.refSource === 'import') { if (destination.refSource !== 'manual') destination.refSource = 'import'; delete override.refSource; }
      }
    }
  }
}

function _repairSnapshotBackedReferenceUnits(data: ProfileMarkerData) {
  if (!Array.isArray(data.importSnapshots) || !data.refOverrides) return;
  for (const snapshot of data.importSnapshots) {
    if (!Array.isArray(snapshot?.markers)) continue;
    for (const [index, marker] of snapshot.markers.entries()) {
      if (!marker || snapshot.excludedIndices?.includes(index)) continue;
      const key = marker.mappedKey || marker.suggestedKey || '';
      const override = data.refOverrides[key];
      if (!key || !override || !marker.unit) continue;
      if (override.labRefSnapshotId && snapshot.id && override.labRefSnapshotId !== snapshot.id) continue;
      const rangeFields: [string, string][] = profileRangeFields();
      for (const [overrideField, markerField] of rangeFields) {
        const activeReferenceField = overrideField === 'refMin' || overrideField === 'refMax';
        if (activeReferenceField && override.refSource !== 'import') continue;
        const rawRange = finiteNumericValue(marker[markerField]);
        if (rawRange === null || !_profileMarkerValuesMatch(override[overrideField], rawRange)) continue;
        const canonicalRange = normalizeToSI(key, rawRange, marker.unit, marker);
        if (canonicalRange !== null && Number.isFinite(canonicalRange) && !_profileMarkerValuesMatch(canonicalRange, rawRange)) {
          override[overrideField] = canonicalRange;
        }
      }
    }
  }
}

function _fractionStoredPercentSnapshotMarker(marker: ProfileImportMarker | null | undefined) {
  const key = marker?.mappedKey || marker?.suggestedKey || '';
  if (marker?.unitConversionVersion === 2 || !FRACTION_STORED_PERCENT_MARKERS.has(key)) return null;
  if (!_isProfilePercentUnit(marker?.unit)) return null;
  const value = finiteNumericValue(marker?.value);
  if (value === null || value < 0 || value > 100) return null;
  const [catKey, markerKey] = key.split('.');
  const schemaRefMax = finiteNumericValue(MARKER_SCHEMA[catKey!]?.markers?.[markerKey!]?.refMax);
  const markerRefMax = finiteNumericValue(marker?.refMax);
  const snapshotRangeUsesWholePercent = markerRefMax !== null && markerRefMax > 1;
  const valueLooksCanonical = schemaRefMax !== null && value <= schemaRefMax;
  const valueUsesWholePercent = value > 1 || (snapshotRangeUsesWholePercent && !valueLooksCanonical);
  const canonicalValue = valueUsesWholePercent ? parseFloat((value / 100).toPrecision(6)) : value;
  return {
    key,
    canonicalValue,
    dividedValue: valueUsesWholePercent ? null : parseFloat((value / 100).toPrecision(6)),
    wholePercentValue: valueUsesWholePercent ? value : null,
  };
}

function _repairFractionStoredPercentRefOverride(
  data: ProfileMarkerData,
  key: string,
  marker: ProfileImportMarker | null | undefined,
  snapshotId?: unknown,
) {
  const override = data.refOverrides?.[key];
  if (!override || !_isProfilePercentUnit(marker?.unit)) return;
  if (override.labRefSnapshotId && snapshotId && override.labRefSnapshotId !== snapshotId) return;
  const pairs: [string, string][] = profileRangeFields();
  const markerRefMax = finiteNumericValue(marker?.refMax);
  const snapshotRangeUsesWholePercent = markerRefMax !== null && markerRefMax > 1;
  for (const [overrideField, markerField] of pairs) {
    const activeReferenceField = overrideField === 'refMin' || overrideField === 'refMax';
    if (activeReferenceField && override.refSource === 'manual') continue;
    const raw = finiteNumericValue(marker?.[markerField]);
    if (raw === null || raw < 0 || raw > 100) continue;
    const rawUsesWholePercent = raw > 1 || snapshotRangeUsesWholePercent;
    const canonical = rawUsesWholePercent ? parseFloat((raw / 100).toPrecision(6)) : raw;
    const divided = rawUsesWholePercent ? null : parseFloat((raw / 100).toPrecision(6));
    if (divided !== null && _profileMarkerValuesMatch(override[overrideField], divided)) {
      override[overrideField] = raw;
    } else if (rawUsesWholePercent && _profileMarkerValuesMatch(override[overrideField], raw)) {
      override[overrideField] = canonical;
    }
  }
}

function _markHandledEntry(map: Map<string, Set<LabEntryDraft>>, key: string, entry: LabEntryDraft) {
  let set = map.get(key);
  if (!set) { set = new Set(); map.set(key, set); }
  set.add(entry);
}

function _pruneMigratedCustomMarkers(data: ProfileMarkerData, keys: Iterable<string>, handledByKey: Map<string, Set<LabEntryDraft>>) {
  for (const key of keys) {
    const handled = handledByKey.get(key);
    const hasUnconverted = (data.entries || []).some(e => e?.markers && Object.prototype.hasOwnProperty.call(e.markers, key) && !handled?.has(e));
    if (!hasUnconverted) delete data.customMarkers![key];
  }
}

function _repairFractionStoredPercentImports(data: ProfileMarkerData) {
  if (!Array.isArray(data.importSnapshots) || !Array.isArray(data.entries)) return;
  const touchedCustomKeys = new Set<string>();
  const handledEntriesByKey = new Map<string, Set<LabEntryDraft>>();
  for (const snap of data.importSnapshots) {
    if (!Array.isArray(snap?.markers)) continue;
    for (const [index, marker] of snap.markers.entries()) {
      if (!marker || snap.excludedIndices?.includes(index)) continue;
      const percentMarker = _fractionStoredPercentSnapshotMarker(marker);
      if (!percentMarker) continue;
      const { key, canonicalValue, dividedValue, wholePercentValue } = percentMarker;
      if (!marker.mappedKey && marker.suggestedKey === key) { marker.mappedKey = key; marker.suggestedKey = null; marker.matched = true; }
      for (const entry of data.entries) {
        if (!entry?.markers || !Object.prototype.hasOwnProperty.call(entry.markers, key)) continue;
        const source = entry.markerSources?.[key];
        if (source?.manuallyEdited) continue;
        const sourceMatches = (Boolean(snap?.id) && source?.snapshotId === snap.id)
          || (!source?.snapshotId && Boolean(snap?.date) && entry.date === snap.date && (
            (dividedValue !== null && _profileMarkerValuesMatch(entry.markers[key], dividedValue))
            || (wholePercentValue !== null && _profileMarkerValuesMatch(entry.markers[key], wholePercentValue))
          ));
        if (!sourceMatches) continue;
        if ((dividedValue !== null && _profileMarkerValuesMatch(entry.markers[key], dividedValue))
          || (wholePercentValue !== null && _profileMarkerValuesMatch(entry.markers[key], wholePercentValue))) {
          entry.markers[key] = canonicalValue;
          _markHandledEntry(handledEntriesByKey, key, entry);
        } else if (_profileMarkerValuesMatch(entry.markers[key], canonicalValue)) {
          _markHandledEntry(handledEntriesByKey, key, entry);
        }
      }
      _repairFractionStoredPercentRefOverride(data, key, marker, snap?.id);
      if (data.customMarkers?.[key] && MARKER_SCHEMA[key.split('.')[0]!]?.markers?.[key.split('.')[1]!]) touchedCustomKeys.add(key);
    }
  }
  _pruneMigratedCustomMarkers(data, touchedCustomKeys, handledEntriesByKey);
}

function _repairNewlyStandardizedImports(data: ProfileMarkerData) {
  if (!Array.isArray(data.importSnapshots) || !Array.isArray(data.entries)) return;
  const legacyCustomKeys = new Set(Object.keys(data.customMarkers || {}).filter(key => {
    const [catKey, markerKey] = key.split('.');
    return !!MARKER_SCHEMA[catKey!]?.markers?.[markerKey!];
  }));
  if (legacyCustomKeys.size === 0) return;
  const snapshotBackedKeys = new Set<string>();
  const handledEntriesByKey = new Map<string, Set<LabEntryDraft>>();
  for (const snap of data.importSnapshots) {
    if (!Array.isArray(snap?.markers)) continue;
    for (const [index, marker] of snap.markers.entries()) {
      if (!marker || snap.excludedIndices?.includes(index)) continue;
      const key = marker.mappedKey || marker.suggestedKey || '';
      if (!legacyCustomKeys.has(key) || FRACTION_STORED_PERCENT_MARKERS.has(key)) continue;
      const rawValue = finiteNumericValue(marker.value);
      if (rawValue === null) continue;
      const canonicalValue = normalizeToSI(key, rawValue, marker.unit, marker);
      if (canonicalValue === null || !Number.isFinite(canonicalValue)) continue;
      snapshotBackedKeys.add(key);
      if (!marker.mappedKey && marker.suggestedKey === key) { marker.mappedKey = key; marker.suggestedKey = null; marker.matched = true; }
      for (const entry of data.entries) {
        if (!entry?.markers || !Object.prototype.hasOwnProperty.call(entry.markers, key)) continue;
        const source = entry.markerSources?.[key];
        if (source?.manuallyEdited) continue;
        const sourceMatches = (Boolean(snap?.id) && source?.snapshotId === snap.id)
          || (!source?.snapshotId && Boolean(snap?.date) && entry.date === snap.date);
        if (!sourceMatches) continue;
        const storedValue = entry.markers[key];
        if (_profileMarkerValuesMatch(storedValue, rawValue)) {
          entry.markers[key] = canonicalValue;
          _markHandledEntry(handledEntriesByKey, key, entry);
        } else if (_profileMarkerValuesMatch(storedValue, canonicalValue)) {
          _markHandledEntry(handledEntriesByKey, key, entry);
        }
      }
      const override = data.refOverrides?.[key];
      if (override && !(override.labRefSnapshotId && snap?.id && override.labRefSnapshotId !== snap.id)) {
        for (const [overrideField, markerField] of profileRangeFields()) {
          if ((overrideField === 'refMin' || overrideField === 'refMax') && override.refSource === 'manual') continue;
          const rawRange = finiteNumericValue(marker[markerField]);
          if (rawRange === null || !_profileMarkerValuesMatch(override[overrideField], rawRange)) continue;
          const canonicalRange = normalizeToSI(key, rawRange, marker.unit, marker);
          if (canonicalRange !== null && Number.isFinite(canonicalRange)) override[overrideField] = canonicalRange;
        }
      }
    }
  }
  _pruneMigratedCustomMarkers(data, snapshotBackedKeys, handledEntriesByKey);
}

function _entryMatchesSpadiaSnapshotMarker(entry: LabEntryDraft, snap: ProfileImportSnapshot, oldKey: string, marker: ProfileImportMarker) {
  if (!entry?.markers || !Object.prototype.hasOwnProperty.call(entry.markers, oldKey)) return false;
  const source = entry.markerSources?.[oldKey];
  if (snap?.id && source?.snapshotId === snap.id) return true;
  if (_isSpadiaFattyAcidSource(_entrySourceText(entry))) return true;
  if (!_profileMarkerValuesMatch(entry.markers[oldKey], marker?.value)) return false;
  if (source?.snapshotId || source?.manuallyEdited) return false;
  if (snap?.date && entry.date) return entry.date === snap.date;
  if (!entry.date && _entrySourceText(entry)) return false;
  return !entry.date;
}

function _remapSpadiaFattyAcidEntry(data: ProfileMarkerData, entry: LabEntryDraft, oldKey: string, nextKey: string) {
  if (!renameLabEntryMarker(entry, oldKey, nextKey, { stamp: false })) return false;
  ensureProductFattyAcidCustomMarker(data, oldKey, nextKey);
  if (entry.date) {
    _copyDateScopedProfileMarkerData(data, oldKey, nextKey, entry.date);
  }
  if (entry.date && !_profileHasStructuralMarkerKeyOnDate(data, oldKey, entry.date)) {
    _deleteDateScopedProfileMarkerData(data, oldKey, entry.date);
  }
  return true;
}

function _repairSpadiaFattyAcidKeys(data: ProfileMarkerData) {
  const renamedKeys = new Map<string, string>();
  const remapKey = (oldKey: string) => {
    const markerPart = _fattyAcidMarkerPart(oldKey);
    return markerPart ? `spadiaFA.${markerPart}` : null;
  };
  for (const entry of data.entries || []) {
    if (!_isSpadiaFattyAcidSource(_entrySourceText(entry))) continue;
    for (const oldKey of Object.keys(entry.markers || {})) {
      const nextKey = remapKey(oldKey);
      if (!nextKey) continue;
      if (_remapSpadiaFattyAcidEntry(data, entry, oldKey, nextKey)) {
        renamedKeys.set(oldKey, nextKey);
      }
    }
  }
  for (const snap of data.importSnapshots || []) {
    if (!_isSpadiaFattyAcidSnapshot(snap)) continue;
    if (!Array.isArray(snap.markers)) continue;
    for (const [index, marker] of snap.markers.entries()) {
      if (!marker || snap.excludedIndices?.includes(index)) continue;
      const oldKey = marker.mappedKey?.startsWith('fattyAcids.') ? marker.mappedKey
        : marker.suggestedKey?.startsWith('fattyAcids.') ? marker.suggestedKey
          : null;
      const productKey = marker.mappedKey?.startsWith('spadiaFA.') ? marker.mappedKey
        : marker.suggestedKey?.startsWith('spadiaFA.') ? marker.suggestedKey
          : null;
      const nextKey = oldKey ? remapKey(oldKey) : productKey;
      if (!nextKey) continue;
      const markerPart = nextKey.slice('spadiaFA.'.length);
      const genericKey = oldKey || `fattyAcids.${markerPart}`;
      const def: Partial<AdapterMarkerDefinition> = SPECIALTY_MARKER_DEFS[genericKey] || {};
      marker.mappedKey = nextKey;
      marker.suggestedKey = null;
      marker.suggestedName = marker.suggestedName || def.name || marker.rawName;
      marker.suggestedCategoryLabel = 'Spadia';
      marker.suggestedGroup = 'Fatty Acids';
      marker.matched = true;
      ensureProductFattyAcidCustomMarker(data, genericKey, nextKey, marker);
      if (!oldKey) continue;
      renamedKeys.set(oldKey, nextKey);
      if (snap?.date) {
        _copyDateScopedProfileMarkerData(data, oldKey, nextKey, snap.date);
      }
      for (const entry of data.entries || []) {
        if (_entryMatchesSpadiaSnapshotMarker(entry, snap, oldKey, marker)
          && _remapSpadiaFattyAcidEntry(data, entry, oldKey, nextKey)) {
          renamedKeys.set(oldKey, nextKey);
        }
      }
    }
  }
  for (const [oldKey, nextKey] of renamedKeys) {
    _copyGlobalProfileMarkerData(data, oldKey, nextKey);
    if (_profileHasStructuralMarkerKey(data, oldKey)) continue;
    _copyDateScopedProfileMarkerData(data, oldKey, nextKey);
    _deleteDateScopedProfileMarkerData(data, oldKey);
    _deleteGlobalProfileMarkerData(data, oldKey);
    if (data.customMarkers) delete data.customMarkers[oldKey];
  }
}

/**
 * Drop custom definitions whose key and unit already match a built-in.
 * Differing units remain custom unless snapshot-backed repair proves conversion.
 *
 */
function _adoptExactStandardCustomMarkers(data: ProfileMarkerData) {
  if (!data.customMarkers || typeof data.customMarkers !== 'object') return;
  for (const [key, definition] of Object.entries(data.customMarkers)) {
    const [catKey, markerKey] = key.split('.');
    const standard = MARKER_SCHEMA[catKey!]?.markers?.[markerKey!];
    if (!standard) continue;
    if (normalizeClinicalUnit(definition?.unit) !== normalizeClinicalUnit(standard.unit)) continue;
    delete data.customMarkers![key];
  }
}

export function repairProfileMarkerData(data: ProfileMarkerData) {
  repairCanonicalMarkerAliases(data);
  repairNamedStandardMarkerAliases(data);
  _repairCalculatedRatioAliases(data);
  _repairUnitSuffixedStandardMarkers(data);
  repairReviewedMeasurementUnits(data);
  _repairSnapshotBackedReferenceUnits(data);
  preserveExactStandardCustomRanges(data);
  _repairNewlyStandardizedImports(data);
  _adoptExactStandardCustomMarkers(data);
  _repairFractionStoredPercentImports(data);
  repairSnapshotBackedProductFattyAcidMetadata(data);
  _repairSpadiaFattyAcidKeys(data);
}
