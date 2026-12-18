import type { ImportReviewMarker, ImportMarkerReference } from './pdf-import-review-runtime.js';

type ImportReferenceLookup = Record<string, ImportMarkerReference>;
type ExistingImportKeys = Iterable<string> & { has?: (key: string) => boolean };
export interface ReconcileImportMarkerOptions {
  testType?: string | null | undefined; refLookup?: ImportReferenceLookup | null | undefined;
  existingKeys?: ExistingImportKeys | null | undefined; existingNameLookup?: Map<string, string> | null | undefined;
  preferSuggestedKeys?: boolean | undefined;
}
interface MarkerReferenceOptions { profileSex?: string | null | undefined; includeCustomMarkers?: boolean | undefined }

// pdf-import-marker-mapping.js — marker key safety, reference lookup, and unit normalization for imports

import { state } from './state.js';
import {
  MARKER_SCHEMA,
  normalizeClinicalUnit as normalizeUnitStr,
  UNIT_CONVERSIONS,
} from './schema.js';
import { SPECIALTY_MARKER_DEFS } from './adapters.js';
import { MOSAIC_MOAT_MARKERS, MOSAIC_OAT_MARKERS } from './mosaic-oat-catalog.js';
import { hasUnsupportedSubsetDefinition, resolveLymphocyteSubsetImportKey } from './pdf-import-lymphocyte-subsets.js';
import {
  annotateImportedRatioUnitConventions,
  IMPORTABLE_CALCULATED_MARKER_KEYS,
} from './pdf-import-ratio-units.js';

export { normalizeToSI } from './schema.js';
export {
  convertGenericImportValueUnit,
  convertImportValueUnit,
  convertSIToImportUnit,
  GENERIC_IMPORT_UNITS,
  getValidUnitsForMarker,
  inferClinicalDecimalSeparator,
  parseClinicalNumber,
} from './pdf-import-unit-conversions.js';

// ═══════════════════════════════════════════════
// UNIT NORMALIZATION — convert US-unit values to SI before storage
// ═══════════════════════════════════════════════

// Marker keys flow into onclick handlers and dynamic property names. Reject
// anything that isn't strictly `category.markerKey` or uses JS prototype keys
// so a poisoned/prompt-injected AI response can't escape an attribute context
// or resolve Object.prototype properties.
const _SAFE_MARKER_KEY = /^[a-zA-Z][a-zA-Z0-9]*\.[a-zA-Z][a-zA-Z0-9_]*$/;
const _FORBIDDEN_KEY_PARTS = new Set([
  'constructor', 'prototype', '__proto__', 'toString', 'valueOf',
  'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString',
]);

export function isSafeMarkerKey(key: unknown): key is string {
  if (typeof key !== 'string' || !_SAFE_MARKER_KEY.test(key)) return false;
  const [catKey, markerKey] = key.split('.');
  return !!(catKey && markerKey && !_FORBIDDEN_KEY_PARTS.has(catKey) && !_FORBIDDEN_KEY_PARTS.has(markerKey));
}

function _isImportableCalculatedMarkerKey(key: string) {
  if (!isSafeMarkerKey(key) || !IMPORTABLE_CALCULATED_MARKER_KEYS.has(key)) return false;
  const [catKey, markerKey] = key.split('.');
  const cat = Object.hasOwn(MARKER_SCHEMA, catKey!) ? MARKER_SCHEMA[catKey!] : undefined;
  return !!cat?.calculated && !!cat.markers && Object.hasOwn(cat.markers, markerKey!);
}

function _hasImportReferenceKey(key: string, refLookup: ImportReferenceLookup, existingKeys: ExistingImportKeys | null = null) {
  if (!isSafeMarkerKey(key)) return false;
  return (Object.hasOwn(refLookup, key) && !!refLookup[key]) || !!existingKeys?.has?.(key) || _isImportableCalculatedMarkerKey(key);
}

export function _sanitizeAIMarker(m: Record<string, unknown>) {
  if (typeof m.mappedKey === 'string' && !isSafeMarkerKey(m.mappedKey)) m.mappedKey = null;
  if (typeof m.suggestedKey === 'string' && !isSafeMarkerKey(m.suggestedKey)) m.suggestedKey = null;
  return m;
}

function _stripImportAccents(value: unknown) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

const NON_SPECIMEN_PREFIX_RE = /^\s*(?:f[\s._:-]*(?:t[34]\b|testosteron|thyroxin|triiodothyronin|psa\b|cortisol|estradiol|androgen)|b[\s._:-]*(?:cell|lymph|12\b|[1235679]\b|type\b|natriuretic|hcg\b|ctx\b|crosslaps))/i;
const IMPORT_SPECIMEN_PREFIX_RE = /^\s*(used|xxx|fs|fw|s|p|b|u|f)(?=$|[\s._:-])/i;

function _stripImportSpecimenPrefix(value: unknown) {
  const str = String(value || '');
  if (NON_SPECIMEN_PREFIX_RE.test(str)) return str;
  return str.replace(/^\s*(?:used|xxx|fs|fw|s|p|b|u|f)(?=$|[\s._:-])[\s._:-]*/i, '');
}

const DISTINGUISHING_PARENTHETICAL_RE = /\b(?:free|bioavailable|bioactive|active|hs|high[- ]?sensitivity|1[,.]25|direct|indirect|conjugated|unconjugated|ionized|ionised|rbc|whole[- ]?blood|urine|urinary|saliva|salivary|stool|fecal|faecal|hdl|ldl|total|reverse|holo[- ]?tc|holotranscobalamin|intact)\b/i;
const INNER_PAREN_UNIT_RE = /(?:(?:^|[,;:/\s])(?:u?kat|mmol|umol|nmol|pmol|mol|mg|ug|ng|pg|g\s*\/\s*l|m\s*u|iu\s*\/\s*l|u\s*\/\s*l|10\s*\^?\s*\d+|arb\.?\s*j\.?|fl)(?:\s*\/\s*[a-z0-9^]+)?(?=$|[,;:\s])|%)/gi;

function _stripImportLabelUnits(value: unknown) {
  return _stripImportAccents(value)
    .replace(/[\u00b5\u03bc]/g, 'u')
    .replace(/\s*[\(\[]([^)\]]*)[\)\]]\s*/g, (match, inner: string) => {
      if (!/(?:u?kat|mmol|umol|nmol|pmol|mol|mg|ug|ng|pg|g\s*\/\s*l|m\s*u|iu\s*\/\s*l|u\s*\/\s*l|10\s*\^?\s*\d+|arb\.?\s*j\.?|fl|%)/i.test(inner)) {
        return match;
      }
      if (DISTINGUISHING_PARENTHETICAL_RE.test(inner)) {
        const cleaned = inner.replace(INNER_PAREN_UNIT_RE, ' ').replace(/[,;:/\s]+/g, ' ').trim();
        return cleaned ? ` (${cleaned}) ` : ' ';
      }
      return ' ';
    })
    .replace(/\s+(?:u?kat|mmol|umol|nmol|pmol|mol|mg|ug|ng|pg|g|m\s*u|iu|u|10\s*\^?\s*\d+|arb\.?\s*j\.?|fl|%)\s*(?:\/\s*[a-z0-9^]+)?\s*$/i, ' ');
}

function _normalizeImportLabel(value: unknown) {
  return _stripImportLabelUnits(_stripImportSpecimenPrefix(value))
    .toLowerCase()
    .replace(/\bvypocet\b/g, '')
    .replace(/[^a-z0-9#]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function _compactImportLabel(value: unknown) {
  return _normalizeImportLabel(value).replace(/[^a-z0-9#]/g, '');
}

function _compactImportLabelVariants(value: unknown) {
  const str = String(value || '');
  const stripped = str.replace(/\s*[\(\[]([^\)\]]*)[\)\]]\s*/g, (match, inner: string) =>
    DISTINGUISHING_PARENTHETICAL_RE.test(inner) ? match : ' ',
  );
  const variants = [_compactImportLabel(str), _compactImportLabel(stripped)].filter(Boolean);
  return [...new Set(variants)];
}

const DIFFERENTIAL_IMPORT_STEMS = new Map([
  ['neutrofily', 'neutrophils'],
  ['neutrophils', 'neutrophils'],
  ['neutrophil', 'neutrophils'],
  ['lymfocyty', 'lymphocytes'],
  ['lymphocytes', 'lymphocytes'],
  ['lymphocyte', 'lymphocytes'],
  ['monocyty', 'monocytes'],
  ['monocytes', 'monocytes'],
  ['monocyte', 'monocytes'],
  ['eosinofily', 'eosinophils'],
  ['eosinophils', 'eosinophils'],
  ['eosinophil', 'eosinophils'],
  ['basofily', 'basophils'],
  ['basophils', 'basophils'],
  ['basophil', 'basophils'],
]);

function _stripDifferentialPercentSuffix(compactBase: unknown) {
  return String(compactBase || '').replace(/(?:pct|percent|percentage)$/i, '');
}

function _differentialStemFromCompactBase(compactBase: unknown) {
  return DIFFERENTIAL_IMPORT_STEMS.get(_stripDifferentialPercentSuffix(compactBase)) || null;
}

function _hasImportAbsoluteHint(rawName: unknown, unit: unknown) {
  return /#|\babs\b|absolute/i.test(String(rawName || '')) || /10\^9|10\^3\/ul|^k\/ul$|^g\/l$|\/(?:ul|mcl|mm\^?3)$/.test(String(unit || ''));
}

function _hasImportPercentHint(rawName: unknown, unit: unknown, compactBase: unknown) {
  const unitNorm = String(unit || '');
  return /%|\bpct\b|percent|percentage/i.test(String(rawName || '')) ||
    unitNorm === '%' ||
    unitNorm === 'pct' ||
    unitNorm === 'percent' ||
    unitNorm === 'percentage' ||
    /(?:pct|percent|percentage)$/i.test(String(compactBase || ''));
}

function _suggestDifferentialPercentImportKey(marker: ImportReviewMarker) {
  const rawName = marker?.rawName || marker?.suggestedName || '';
  const unit = normalizeUnitStr(marker?.unit || '');
  const compactBase = _compactImportLabel(rawName).replace(/#/g, '');
  const stem = _differentialStemFromCompactBase(compactBase);
  if (!stem) return null;
  if (_hasImportAbsoluteHint(rawName, unit)) return null;
  if (!_hasImportPercentHint(rawName, unit, compactBase)) return null;
  return `differential.${stem}Pct`;
}

// A relative ("%"/"pct") row must not stay on the matching absolute-count
// marker just because the report/label lacks the `Pct` suffix. When the row
// carries a percent hint and the resolved marker has a `<marker>Pct` sibling,
// prefer that sibling. This covers count markers such as immature granulocytes
// and reticulocytes that are reported both as a share and as a count.
function _preferImportPercentSiblingKey(key: string | null, marker: ImportReviewMarker, refLookup: ImportReferenceLookup, existingKeys: ExistingImportKeys) {
  if (typeof key !== 'string' || !key || /pct$/i.test(key)) return key;
  const rawName = marker?.rawName || marker?.suggestedName || '';
  const unit = normalizeUnitStr(marker?.unit || '');
  // Preserve the existing precedence: an explicit absolute hint (`#`, `abs`,
  // `absolute`, or a `10^9` unit) wins over a percent hint, matching
  // _suggestDifferentialPercentImportKey and _resolveStandardBloodImportKey.
  if (_hasImportAbsoluteHint(rawName, unit)) return key;
  const compactBase = _compactImportLabel(rawName).replace(/#/g, '');
  if (!_hasImportPercentHint(rawName, unit, compactBase)) return key;
  const dotIndex = key.indexOf('.');
  if (dotIndex <= 0) return key;
  const siblingKey = `${key.slice(0, dotIndex)}.${key.slice(dotIndex + 1)}Pct`;
  return _hasImportReferenceKey(siblingKey, refLookup, existingKeys) ? siblingKey : key;
}

// The inverse of the helper above: a row with an explicit absolute hint (`#`,
// `abs`, `absolute`, or a `10^9` unit) must not stay on a `<marker>Pct`
// sibling just because its label also spells out "percent" (the alias table
// strips the parenthetical, so name resolution can select the percent key).
// When the base count marker exists, prefer it.
function _preferImportAbsoluteHintKey(key: string | null, marker: ImportReviewMarker, refLookup: ImportReferenceLookup, existingKeys: ExistingImportKeys) {
  if (typeof key !== 'string' || !key || !key.endsWith('Pct')) return key;
  const rawName = marker?.rawName || marker?.suggestedName || '';
  const unit = normalizeUnitStr(marker?.unit || '');
  if (!_hasImportAbsoluteHint(rawName, unit)) return key;
  const baseKey = key.slice(0, -3);
  return _hasImportReferenceKey(baseKey, refLookup, existingKeys) ? baseKey : key;
}

export function _cleanImportedMarkerDisplayName(value: unknown) {
  const cleaned = _stripImportLabelUnits(_stripImportSpecimenPrefix(value))
    .trim()
    .replace(/\s+/g, ' ');
  return cleaned || String(value || '').trim();
}

function _getImportSpecimen(rawName: unknown): '' | 'urine' | 'saliva' | 'stool' | string {
  const str = String(rawName || '');
  const ascii = _stripImportAccents(str).toLowerCase();
  if (/(?:^|[\s(\[/,-])(?:24\s*h(?:our|r)?\s*urine|spot\s+urine|urine|urinary|moc|mocovy)(?:$|[\s)\]/,:-])/.test(ascii)) return 'urine';
  if (/(?:^|[\s(\[/,-])(?:saliva|salivary|sliny)(?:$|[\s)\]/,:-])/.test(ascii)) return 'saliva';
  if (/(?:^|[\s(\[/,-])(?:stool|fecal|faecal|stolice|stolica)(?:$|[\s)\]/,:-])/.test(ascii)) return 'stool';
  if (NON_SPECIMEN_PREFIX_RE.test(str)) return '';
  const match = str.match(IMPORT_SPECIMEN_PREFIX_RE);
  const code = match ? match[1]!.toLowerCase() : '';
  if (code === 'u' || code === 'used') return 'urine';
  if (code === 'f') return 'stool';
  return code;
}

function _isUrineImportSpecimen(specimen: string) {
  return specimen === 'urine';
}

function _camelImportKeyPart(value: unknown, fallback = 'marker') {
  const words = _normalizeImportLabel(value).split(/\s+/).filter(Boolean);
  if (words.length === 0) return fallback;
  const key = words.map((word, idx) => idx === 0 ? word : word.charAt(0).toUpperCase() + word.slice(1)).join('');
  return key.replace(/^[0-9]+/, '') || fallback;
}

const URINE_CUSTOM_IMPORT_KEYS = new Map([
  ['bilkovina', 'urinalysis.proteinQualitative'], ['glukosa', 'urinalysis.glucoseQualitative'],
  ['glukoza', 'urinalysis.glucoseQualitative'], ['krev', 'urinalysis.bloodQualitative'],
  ['leukocyty', 'urinalysis.leukocytesQualitative'], ['ketolatky', 'urinalysis.ketonesQualitative'],
  ['bilirubin', 'urinalysis.bilirubinQualitative'], ['urobilinogen', 'urinalysis.urobilinogenQualitative'],
  ['nitrity', 'urinalysis.nitritesQualitative'], ['erytrocyty', 'urinalysis.erythrocytes'],
  ['hlen', 'urinalysis.mucus'], ['kreatinin', 'urinalysis.creatinine'],
  ['albumin', 'urinalysis.albumin'], ['mikroalbumin', 'urinalysis.albumin'],
  ['pomeralbuminkreatinin', 'urinalysis.albuminCreatinineRatio'], ['albuminkreatininratio', 'urinalysis.albuminCreatinineRatio'],
  ['acr', 'urinalysis.albuminCreatinineRatio'], ['celkbilkovina', 'urinalysis.totalProtein'],
  ['celkovabilkovina', 'urinalysis.totalProtein'], ['pomerproteinkreatinin', 'urinalysis.proteinCreatinineRatio'],
  ['proteincreatinineratio', 'urinalysis.proteinCreatinineRatio'], ['pcr', 'urinalysis.proteinCreatinineRatio'],
]);

function _isSpecimenIncompatibleImportKey(marker: ImportReviewMarker, key: unknown, standardCats: Set<string>) {
  if (!isSafeMarkerKey(key)) return false;
  const specimen = _getImportSpecimen(marker?.rawName || marker?.suggestedName || '');
  const catKey = key.split('.')[0]!;
  if (!standardCats.has(catKey)) return false;
  if (specimen === 'urine') return catKey !== 'urinalysis';
  if (specimen === 'stool') return catKey !== 'stool';
  if (specimen === 'saliva') return true;
  return false;
}

function _nonSerumSuggestedImportKey(marker: ImportReviewMarker, specimen: string) {
  const label = marker?.rawName || marker?.suggestedName || '';
  if (specimen === 'urine') {
    const compact = _compactImportLabel(label).replace(/#/g, '');
    const known = URINE_CUSTOM_IMPORT_KEYS.get(compact);
    return known || `urinalysis.${_camelImportKeyPart(label, 'urineMarker')}`;
  }
  if (specimen === 'saliva') return `saliva.${_camelImportKeyPart(label, 'salivaMarker')}`;
  if (specimen === 'stool') return `stool.${_camelImportKeyPart(label, 'stoolMarker')}`;
  return `urinalysis.${_camelImportKeyPart(label, 'urineMarker')}`;
}

function _demoteSpecimenIncompatibleImportKey(marker: ImportReviewMarker, rejectedKey: string | null | undefined, standardCats: Set<string>) {
  const specimen = _getImportSpecimen(marker?.rawName || marker?.suggestedName || '');
  const suggestedBad = _isSpecimenIncompatibleImportKey(marker, marker.suggestedKey, standardCats);
  if (!marker.suggestedKey || suggestedBad || marker.suggestedKey === rejectedKey) {
    marker.suggestedKey = _nonSerumSuggestedImportKey(marker, specimen);
  }
  marker.suggestedName = marker.suggestedName || _cleanImportedMarkerDisplayName(marker.rawName);
  marker.suggestedCategoryLabel = marker.suggestedCategoryLabel
    || (specimen === 'saliva' ? 'Saliva' : specimen === 'stool' ? 'Stool' : 'Urinalysis');
  marker.mappedKey = null;
  marker.matched = false;
}

const BLOOD_IMPORT_ALIASES = new Map([
  ['glukoza', 'biochemistry.glucose'], ['glukosa', 'biochemistry.glucose'], ['urea', 'biochemistry.urea'], ['kreatinin', 'biochemistry.creatinine'],
  ['egfckdepi', 'biochemistry.egfr'], ['egfrckdepi', 'biochemistry.egfr'], ['egfr', 'biochemistry.egfr'], ['kyselinamocova', 'biochemistry.uricAcid'],
  ['bilirubincelkovy', 'biochemistry.bilirubinTotal'], ['bilirubinprimy', 'biochemistry.bilirubinDirect'], ['directbilirubin', 'biochemistry.bilirubinDirect'],
  ['bilirubinneprimy', 'biochemistry.bilirubinIndirect'], ['indirectbilirubin', 'biochemistry.bilirubinIndirect'], ['bikarbonat', 'biochemistry.bicarbonate'],
  ['totalco2', 'biochemistry.bicarbonate'], ['amylaza', 'biochemistry.amylase'], ['lipaza', 'biochemistry.lipase'], ['osmolalita', 'biochemistry.osmolality'],
  ['ast', 'biochemistry.ast'], ['alt', 'biochemistry.alt'], ['alp', 'biochemistry.alp'], ['ggt', 'biochemistry.ggt'],
  ['kreatinkinaza', 'biochemistry.creatineKinase'], ['cystatinc', 'biochemistry.cystatinC'], ['gfcystatin', 'biochemistry.gfrCystatin'],
  ['laktat', 'biochemistry.lactate'], ['lactate', 'biochemistry.lactate'], ['kyselinamlecna', 'biochemistry.lactate'],
  ['pyruvat', 'biochemistry.pyruvate'], ['pyruvate', 'biochemistry.pyruvate'],
  ['sodik', 'electrolytes.sodium'], ['draslik', 'electrolytes.potassium'], ['chloridy', 'electrolytes.chloride'],
  ['cacelkovy', 'electrolytes.calciumTotal'], ['caionizovany', 'electrolytes.calciumIonized'], ['ionizedcalcium', 'electrolytes.calciumIonized'],
  ['panorganicky', 'electrolytes.phosphorus'], ['horcik', 'electrolytes.magnesium'], ['horcikvery', 'electrolytes.magnesiumRBC'], ['selen', 'electrolytes.selenium'],
  ['cholesterol', 'lipids.cholesterol'], ['triacylglyceroly', 'lipids.triglycerides'], ['hdlcholesterol', 'lipids.hdl'], ['ldlcholesterol', 'lipids.ldl'],
  ['apoai', 'lipids.apoAI'], ['apob', 'lipids.apoB'], ['lpa', 'lipids.lpA'], ['lipoproteina', 'lipids.lpA'], ['nonhdl', 'lipids.nonHdl'],
  ['tghdl', 'calculatedRatios.tgHdlRatio'], ['tghdlratio', 'calculatedRatios.tgHdlRatio'], ['triglyceridehdlratio', 'calculatedRatios.tgHdlRatio'], ['triglyceridestohdlratio', 'calculatedRatios.tgHdlRatio'],
  ['ldlhdl', 'calculatedRatios.ldlHdlRatio'], ['ldlhdlratio', 'calculatedRatios.ldlHdlRatio'], ['ldltohdlratio', 'calculatedRatios.ldlHdlRatio'],
  ['apobapoai', 'calculatedRatios.apoBapoAIRatio'], ['apobapoairatio', 'calculatedRatios.apoBapoAIRatio'], ['apobapoa1', 'calculatedRatios.apoBapoAIRatio'], ['apobapoa1ratio', 'calculatedRatios.apoBapoAIRatio'],
  ['cholhdl', 'calculatedRatios.cholHdlRatio'], ['cholhdlratio', 'calculatedRatios.cholHdlRatio'], ['cholesterolhdlratio', 'calculatedRatios.cholHdlRatio'], ['totalcholesterolhdlratio', 'calculatedRatios.cholHdlRatio'],
  ['nlr', 'calculatedRatios.nlr'], ['neutrophillymphocyteratio', 'calculatedRatios.nlr'], ['neutrophiltolymphocyteratio', 'calculatedRatios.nlr'],
  ['plr', 'calculatedRatios.plr'], ['plateletlymphocyteratio', 'calculatedRatios.plr'], ['platelettolymphocyteratio', 'calculatedRatios.plr'],
  ['monocytelymphocyteratio', 'calculatedRatios.mlr'], ['monocytetolymphocyteratio', 'calculatedRatios.mlr'], ['mlr', 'calculatedRatios.mlr'],
  ['lmr', 'calculatedRatios.lmr'], ['lymphocytemonocyteratio', 'calculatedRatios.lmr'], ['lymphocytetomonocyteratio', 'calculatedRatios.lmr'],
  ['cd4cd8', 'calculatedRatios.cd4Cd8Ratio'], ['cd4cd8ratio', 'calculatedRatios.cd4Cd8Ratio'], ['t4t8ratio', 'calculatedRatios.cd4Cd8Ratio'], ['helpersuppressorratio', 'calculatedRatios.cd4Cd8Ratio'],
  ['testosteroneestradiolratio', 'calculatedRatios.testosteroneEstradiolRatio'], ['testosteronetoestradiolratio', 'calculatedRatios.testosteroneEstradiolRatio'], ['testosteroneoestradiolratio', 'calculatedRatios.testosteroneEstradiolRatio'], ['testosteronee2ratio', 'calculatedRatios.testosteroneEstradiolRatio'], ['te2ratio', 'calculatedRatios.testosteroneEstradiolRatio'], ['ttoe2ratio', 'calculatedRatios.testosteroneEstradiolRatio'], ['te2', 'calculatedRatios.testosteroneEstradiolRatio'],
  ['lhfsh', 'calculatedRatios.lhFshRatio'], ['lhfshratio', 'calculatedRatios.lhFshRatio'], ['lhtofshratio', 'calculatedRatios.lhFshRatio'],
  ['progesteroneestradiolratio', 'calculatedRatios.progesteroneEstradiolRatio'], ['progesteronetoestradiolratio', 'calculatedRatios.progesteroneEstradiolRatio'], ['progesteroneoestradiolratio', 'calculatedRatios.progesteroneEstradiolRatio'], ['progesteronee2ratio', 'calculatedRatios.progesteroneEstradiolRatio'], ['p4e2ratio', 'calculatedRatios.progesteroneEstradiolRatio'], ['pge2ratio', 'calculatedRatios.progesteroneEstradiolRatio'], ['pe2ratio', 'calculatedRatios.progesteroneEstradiolRatio'],
  ['testosteronelhratio', 'calculatedRatios.testosteroneLhRatio'], ['testosteronetolhratio', 'calculatedRatios.testosteroneLhRatio'], ['tlhratio', 'calculatedRatios.testosteroneLhRatio'], ['tlh', 'calculatedRatios.testosteroneLhRatio'],
  ['testosteronecortisolratio', 'calculatedRatios.testosteroneCortisolRatio'], ['testosteronetocortisolratio', 'calculatedRatios.testosteroneCortisolRatio'], ['tcratio', 'calculatedRatios.testosteroneCortisolRatio'],
  ['dheascortisolratio', 'calculatedRatios.dheaSCortisolRatio'], ['dheastocortisolratio', 'calculatedRatios.dheaSCortisolRatio'], ['dheasocortisolratio', 'calculatedRatios.dheaSCortisolRatio'],
  ['testosteronedhtratio', 'calculatedRatios.testosteroneDhtRatio'], ['testosteronetodhtratio', 'calculatedRatios.testosteroneDhtRatio'], ['tdhtratio', 'calculatedRatios.testosteroneDhtRatio'],
  ['wholebloodviscosity', 'calculatedRatios.estimatedWholeBloodViscosity'], ['estimatedwholebloodviscosity', 'calculatedRatios.estimatedWholeBloodViscosity'], ['wbv', 'calculatedRatios.estimatedWholeBloodViscosity'],
  ['deritisratio', 'calculatedRatios.deRitisRatio'], ['astalt', 'calculatedRatios.deRitisRatio'], ['astaltratio', 'calculatedRatios.deRitisRatio'],
  ['copperzincratio', 'calculatedRatios.copperZincRatio'], ['cuznratio', 'calculatedRatios.copperZincRatio'],
  ['freet3freet4ratio', 'calculatedRatios.ft3ft4Ratio'], ['ft3ft4ratio', 'calculatedRatios.ft3ft4Ratio'],
  ['buncreatinineratio', 'calculatedRatios.bunCreatRatio'], ['buncreatratio', 'calculatedRatios.bunCreatRatio'],
  ['hscrphdlratio', 'calculatedRatios.crpHdlRatio'], ['hscrphdlcratio', 'calculatedRatios.crpHdlRatio'],
  ['atherogenicindexofplasma', 'calculatedRatios.atherogenicIndexPlasma'], ['aip', 'calculatedRatios.atherogenicIndexPlasma'],
  ['triglycerideglucoseindex', 'calculatedRatios.tygIndex'], ['tygindex', 'calculatedRatios.tygIndex'], ['tyg', 'calculatedRatios.tygIndex'],
  ['albuminglobulinratio', 'calculatedRatios.albuminGlobulinRatio'], ['agr', 'calculatedRatios.albuminGlobulinRatio'],
  ['fib4index', 'calculatedRatios.fib4Index'], ['fib4', 'calculatedRatios.fib4Index'],
  ['systemicimmuneinflammationindex', 'calculatedRatios.systemicImmuneInflammationIndex'], ['sii', 'calculatedRatios.systemicImmuneInflammationIndex'], ['aniongap', 'calculatedRatios.anionGap'],
  ['zelezo', 'iron.iron'], ['ferritin', 'iron.ferritin'], ['transferin', 'iron.transferrin'],
  ['solubilnitransferinovyreceptor', 'iron.solubleTransferrinReceptor'], ['solubletransferrinreceptor', 'iron.solubleTransferrinReceptor'], ['stfr', 'iron.solubleTransferrinReceptor'],
  ['crp', 'proteins.crp'], ['hscrp', 'proteins.hsCRP'], ['crphs', 'proteins.hsCRP'], ['crphighsensitivity', 'proteins.hsCRP'], ['highsensitivitycrp', 'proteins.hsCRP'], ['neurofilamentlight', 'proteins.neurofilamentLight'], ['nfl', 'proteins.neurofilamentLight'],
  ['lbp', 'proteins.lbp'], ['lipopolysaccharidebindingprotein', 'proteins.lbp'], ['lpsbindingprotein', 'proteins.lbp'],
  ['calprotectin', 'stool.calprotectin'], ['fecalcalprotectin', 'stool.calprotectin'], ['stoolcalprotectin', 'stool.calprotectin'],
  ['zonulin', 'stool.zonulin'], ['secretoryiga', 'stool.secretoryIgA'], ['siga', 'stool.secretoryIgA'],
  ['celkbilkovina', 'proteins.totalProtein'], ['celkovabilkovina', 'proteins.totalProtein'], ['albumin', 'proteins.albumin'], ['globulin', 'proteins.globulin'],
  ['sedimentace', 'proteins.esr'], ['esr', 'proteins.esr'],
  ['vitamindcelkovy', 'vitamins.vitaminD'], ['kyselinalistova', 'vitamins.folate'],
  ['holotranskobalamin', 'vitamins.activeB12'], ['holotranscobalamin', 'vitamins.activeB12'], ['holotc', 'vitamins.activeB12'], ['activeb12', 'vitamins.activeB12'], ['aktivnib12', 'vitamins.activeB12'],
  ['methylmalonicacid', 'vitamins.methylmalonicAcid'], ['kyselinamethylmalonova', 'vitamins.methylmalonicAcid'], ['mma', 'vitamins.methylmalonicAcid'],
  ['vitaminb1', 'vitamins.vitaminB1'], ['thiamine', 'vitamins.vitaminB1'], ['vitaminb6', 'vitamins.vitaminB6'], ['pyridoxalphosphate', 'vitamins.vitaminB6'],
  ['vitaminc', 'vitamins.vitaminC'], ['ascorbicacid', 'vitamins.vitaminC'], ['vitamine', 'vitamins.vitaminE'], ['alphatocopherol', 'vitamins.vitaminE'],
  ['hba1c', 'diabetes.hba1c'], ['cpeptide', 'diabetes.cPeptide'], ['cpeptid', 'diabetes.cPeptide'],
  ['fructosamine', 'diabetes.fructosamine'], ['fruktosamin', 'diabetes.fructosamine'], ['inzulin', 'diabetes.insulin'],
  ['fsh', 'hormones.fsh'], ['lh', 'hormones.lh'], ['prolaktin', 'hormones.prolactin'],
  ['pth', 'hormones.pth'], ['ipth', 'hormones.pth'], ['intactpth', 'hormones.pth'], ['parathormon', 'hormones.pth'],
  ['parathormone', 'hormones.pth'], ['parahormone', 'hormones.pth'], ['parathyroidhormone', 'hormones.pth'], ['parathyroidhormoneintact', 'hormones.pth'],
  ['kortizol', 'hormones.cortisol'], ['cortisol', 'hormones.cortisol'], ['acth', 'hormones.acth'],
  ['aldosteron', 'hormones.aldosterone'], ['aldosterone', 'hormones.aldosterone'], ['renin', 'hormones.renin'],
  ['amh', 'hormones.amh'], ['antimullerianhormone', 'hormones.amh'], ['androstenedion', 'hormones.androstenedione'], ['androstenedione', 'hormones.androstenedione'],
  ['dihydrotestosteron', 'hormones.dht'], ['dihydrotestosterone', 'hormones.dht'], ['dht', 'hormones.dht'],
  ['shbg', 'hormones.shbg'], ['testosteron', 'hormones.testosterone'], ['fai', 'hormones.fai'], ['igf1', 'hormones.igf1'],
  ['pregnenolone', 'hormones.pregnenolone'], ['pregnenolon', 'hormones.pregnenolone'],
  ['inhibinb', 'hormones.inhibinB'],
  ['reverset3', 'thyroid.reverseT3'], ['rt3', 'thyroid.reverseT3'],
  ['tpoantibodies', 'thyroid.tpoAb'], ['tpoantibody', 'thyroid.tpoAb'], ['thyroidperoxidaseantibodies', 'thyroid.tpoAb'], ['antitpo', 'thyroid.tpoAb'],
  ['tgantibodies', 'thyroid.tgAb'], ['thyroglobulinantibodies', 'thyroid.tgAb'], ['antitg', 'thyroid.tgAb'],
  ['trab', 'thyroid.trab'], ['tshreceptorantibodies', 'thyroid.trab'], ['thyreoglobulin', 'thyroid.thyroglobulin'], ['thyroglobulin', 'thyroid.thyroglobulin'],
  ['leukocyty', 'hematology.wbc'], ['erytrocyty', 'hematology.rbc'], ['hemoglobin', 'hematology.hemoglobin'], ['hematokrit', 'hematology.hematocrit'],
  ['mcv', 'hematology.mcv'], ['mch', 'hematology.mch'], ['mchc', 'hematology.mchc'], ['rdwcv', 'hematology.rdwcv'],
  ['trombocyty', 'hematology.platelets'], ['trombokrit', 'hematology.pct'], ['pdw', 'hematology.pdw'], ['mpv', 'hematology.mpv'],
  ['retikulocyty', 'hematology.reticulocytes'], ['reticulocytes', 'hematology.reticulocytes'], ['retikulocytyprocenta', 'hematology.reticulocytesPct'], ['reticulocytespercent', 'hematology.reticulocytesPct'],
  ['nezralegranulocyty', 'hematology.immatureGranulocytes'], ['immaturegranulocytes', 'hematology.immatureGranulocytes'],
  ['nezralegranulocytyprocenta', 'hematology.immatureGranulocytesPct'], ['immaturegranulocytespercent', 'hematology.immatureGranulocytesPct'],
  ['homocystein', 'coagulation.homocysteine'], ['pt', 'coagulation.pt'], ['prothrombintime', 'coagulation.pt'], ['inr', 'coagulation.inr'],
  ['aptt', 'coagulation.aptt'], ['activatedpartialthromboplastintime', 'coagulation.aptt'], ['fibrinogen', 'coagulation.fibrinogen'],
  ['ddimer', 'coagulation.dDimer'], ['ddimery', 'coagulation.dDimer'], ['dimerd', 'coagulation.dDimer'],
  ['p1np', 'boneMetabolism.p1np'], ['betactx', 'boneMetabolism.ctx'], ['ctx', 'boneMetabolism.ctx'],
  ['hstropont', 'cardiac.hsTroponinT'], ['hstroponint', 'cardiac.hsTroponinT'], ['hstroponini', 'cardiac.hsTroponinI'],
  ['bnp', 'cardiac.bnp'], ['ntprobnp', 'cardiac.ntProBnp'],
  ['cea', 'tumorMarkers.cea'], ['ca125', 'tumorMarkers.ca125'], ['ca199', 'tumorMarkers.ca199'], ['ca153', 'tumorMarkers.ca153'],
]);

function _standardMarkerShortNames() {
  const names = new Set<string>();
  for (const cat of Object.values(MARKER_SCHEMA)) {
    if (cat.calculated) continue;
    for (const markerKey of Object.keys(cat.markers || {})) names.add(markerKey);
  }
  return names;
}

export function getExistingImportMarkerKeys() {
  const keys = new Set<string>();
  for (const key of Object.keys(state.importedData?.customMarkers || {})) keys.add(key);
  return keys;
}

function _knownImportKey(key: unknown, testType: string, refLookup: ImportReferenceLookup, existingKeys: ExistingImportKeys, standardCats: Set<string>) {
  if (!isSafeMarkerKey(key)) return null;
  const catKey = key.split('.')[0]!;
  const standard = standardCats.has(catKey);
  if (testType !== 'blood' && testType !== 'biostarks' && standard) return null;
  return _hasImportReferenceKey(key, refLookup, existingKeys) ? key : null;
}

function _buildExistingCustomMarkerNameLookup(existingKeys: ExistingImportKeys) {
  const lookup = new Map<string, string>();
  const standardCats = new Set(Object.keys(MARKER_SCHEMA));
  const standardMarkerNames = _standardMarkerShortNames();
  const add = (label: unknown, key: string) => {
    const compact = _compactImportLabel(label);
    if (compact && !lookup.has(compact)) lookup.set(compact, key);
  };
  const custom = state.importedData?.customMarkers || {};
  for (const [key, def] of Object.entries(custom)) {
    if (!isSafeMarkerKey(key)) continue;
    const [catKey, markerKey] = key.split('.');
    if (!standardCats.has(catKey!) && standardMarkerNames.has(markerKey!)) continue;
    add(def?.name, key);
    add(markerKey, key);
  }
  for (const key of existingKeys || []) {
    if (!isSafeMarkerKey(key)) continue;
    const [catKey, markerKey] = key.split('.');
    if (!standardCats.has(catKey!) && markerKey && !standardMarkerNames.has(markerKey!)) add(markerKey, key);
  }
  return lookup;
}

function _resolveExistingCustomImportKey(marker: ImportReviewMarker, nameLookup: Map<string, string>, testType: string, refLookup: ImportReferenceLookup, existingKeys: ExistingImportKeys, standardCats: Set<string>) {
  const labels = [marker.rawName, marker.suggestedName];
  if (marker.suggestedKey) labels.push(marker.suggestedKey.split('.').pop());
  if (marker.mappedKey) labels.push(marker.mappedKey.split('.').pop());
  for (const label of labels) {
    for (const variant of _compactImportLabelVariants(label)) {
      const key = nameLookup.get(variant);
      const known = _knownImportKey(key, testType, refLookup, existingKeys, standardCats);
      if (known) return known;
    }
  }
  return null;
}

function _addImportLabelVariants(lookup: Map<string, string>, label: unknown, key: string) {
  for (const variant of _compactImportLabelVariants(label)) {
    if (variant && !lookup.has(variant)) lookup.set(variant, key);
  }
}

function _buildSpecialtyImportNameLookup() {
  const lookup = new Map<string, string>();
  const add = (label: unknown, key: string) => _addImportLabelVariants(lookup, label, key);
  for (const [fullKey, marker] of Object.entries(SPECIALTY_MARKER_DEFS || {})) {
    add(fullKey.split('.').pop(), fullKey);
    add(marker.name, fullKey);
    if (fullKey === 'stool.calprotectin') {
      add('Fecal Calprotectin', fullKey);
      add('Stool Calprotectin', fullKey);
    }
  }
  return lookup;
}

function _resolveSpecialtyImportKey(marker: ImportReviewMarker, refLookup: ImportReferenceLookup) {
  const lookup = _buildSpecialtyImportNameLookup();
  const labels = [marker.rawName, marker.suggestedName];
  if (marker.mappedKey) labels.push(marker.mappedKey.split('.').pop());
  if (marker.suggestedKey) labels.push(marker.suggestedKey.split('.').pop());
  for (const label of labels) {
    for (const variant of _compactImportLabelVariants(label)) {
      const key = lookup.get(variant);
      if (key && refLookup[key]) return key;
    }
  }
  return null;
}

function _buildStandardBloodNameLookup() {
  const lookup = new Map(BLOOD_IMPORT_ALIASES);
  const add = (label: unknown, key: string) => _addImportLabelVariants(lookup, label, key);
  for (const [catKey, cat] of Object.entries(MARKER_SCHEMA)) {
    for (const [markerKey, marker] of Object.entries(cat.markers || {})) {
      const fullKey = `${catKey}.${markerKey}`;
      if (cat.calculated && !_isImportableCalculatedMarkerKey(fullKey)) continue;
      add(markerKey, fullKey);
      add(marker.name, fullKey);
    }
  }
  return lookup;
}

function _resolveStandardBloodImportKey(
  marker: ImportReviewMarker,
  refLookup: ImportReferenceLookup,
  differentialPercentSuggestedKey: string | null | undefined = undefined,
) {
  const rawName = marker.rawName || marker.suggestedName || '';
  const specimen = _getImportSpecimen(rawName);
  const unit = normalizeUnitStr(marker.unit || '');
  const compact = _compactImportLabel(rawName);
  const compactBase = compact.replace(/#/g, '');

  if (_isUrineImportSpecimen(specimen)) {
    if (compactBase === 'ph') return 'urinalysis.ph';
    if (compactBase === 'hustotamoci' || compactBase === 'specifickahustota' || compactBase === 'specificgravity') return 'urinalysis.specificGravity';
    const urineKey = URINE_CUSTOM_IMPORT_KEYS.get(compactBase);
    if (urineKey && Object.hasOwn(refLookup, urineKey)) return urineKey;
    return null;
  }
  if (specimen === 'saliva') return null;

  const subsetKey = resolveLymphocyteSubsetImportKey({ compactName: compactBase, unit,
    absolute: _hasImportAbsoluteHint(rawName, unit), percent: _hasImportPercentHint(rawName, unit, compactBase) });
  if (subsetKey && Object.hasOwn(refLookup, subsetKey)) return subsetKey;
  if (unit === 'arb.j.' || unit.includes('/ul')) return null;

  const hasAbsoluteHint = _hasImportAbsoluteHint(rawName, unit);
  const pctSuggestedKey = differentialPercentSuggestedKey === undefined
    ? _suggestDifferentialPercentImportKey(marker)
    : differentialPercentSuggestedKey;
  if (pctSuggestedKey) {
    return Object.hasOwn(refLookup, pctSuggestedKey) ? pctSuggestedKey : null;
  }
  const differentialStem = _differentialStemFromCompactBase(compactBase);
  if (differentialStem && hasAbsoluteHint) {
    const absoluteKey = `differential.${differentialStem}`;
    return Object.hasOwn(refLookup, absoluteKey) ? absoluteKey : null;
  }
  if (compactBase === 'neutrofily' || compactBase === 'lymfocyty' || compactBase === 'monocyty') {
    const pctKey = `differential.${differentialStem}Pct`;
    return Object.hasOwn(refLookup, pctKey) ? pctKey : null;
  }
  const lookup = _buildStandardBloodNameLookup();
  const labels = [marker.rawName, marker.suggestedName];
  if (marker.mappedKey) labels.push(marker.mappedKey.split('.').pop());
  if (marker.suggestedKey) labels.push(marker.suggestedKey.split('.').pop());
  let key: string | null | undefined = null;
  for (const label of labels) {
    for (const variant of _compactImportLabelVariants(label)) {
      key = lookup.get(variant);
      if (key) break;
    }
    if (key) break;
  }
  if (!key) return null;
  if (specimen === 'stool' && !key.startsWith('stool.')) return null;
  if (key === 'biochemistry.creatinine' && unit && unit !== normalizeUnitStr('µmol/l')) return null;
  return _hasImportReferenceKey(key, refLookup) ? key : null;
}

export function reconcileImportMarkerMappings<T extends Array<ImportReviewMarker | null | undefined> | null | undefined>(markers: T, options: ReconcileImportMarkerOptions = {}): T {
  if (!Array.isArray(markers)) return markers;
  const testType = options.testType || 'blood';
  const refLookup = options.refLookup || buildMarkerReference();
  const existingKeys = options.existingKeys || getExistingImportMarkerKeys();
  const standardCats = new Set(Object.keys(MARKER_SCHEMA));
  const existingNameLookup = options.existingNameLookup || _buildExistingCustomMarkerNameLookup(existingKeys);
  for (const marker of markers) {
    if (!marker) continue;
    const differentialPercentSuggestedKey = testType === 'blood' ? _suggestDifferentialPercentImportKey(marker) : null;
    const mappedSpecimenBad = _isSpecimenIncompatibleImportKey(marker, marker.mappedKey, standardCats);
    const suggestedSpecimenBad = _isSpecimenIncompatibleImportKey(marker, marker.suggestedKey, standardCats);
    const exactMappedKey = mappedSpecimenBad || differentialPercentSuggestedKey ? null : _knownImportKey(marker.mappedKey, testType, refLookup, existingKeys, standardCats);
    const exactSuggestedKey = suggestedSpecimenBad || differentialPercentSuggestedKey ? null : _knownImportKey(marker.suggestedKey, testType, refLookup, existingKeys, standardCats);
    const exactKey = exactMappedKey || exactSuggestedKey;
    const existingCustomKey = exactKey || (differentialPercentSuggestedKey ? null : _resolveExistingCustomImportKey(marker, existingNameLookup, testType, refLookup, existingKeys, standardCats));
    const aliasKey = testType === 'blood'
      ? _resolveStandardBloodImportKey(marker, refLookup, differentialPercentSuggestedKey)
      : _resolveSpecialtyImportKey(marker, refLookup);
    const preferredSuggestedKey = options.preferSuggestedKeys
      && isSafeMarkerKey(marker.suggestedKey)
      && !standardCats.has(marker.suggestedKey.split('.')[0]!);
    // Preserve a valid, specimen-compatible AI mappedKey rather than letting
    // fuzzy name aliasing silently overwrite it (percent/absolute siblings and
    // Lp(a) mass units are still reconciled explicitly right below).
    let resolvedKey = preferredSuggestedKey
      ? (exactSuggestedKey || exactMappedKey)
      : (exactMappedKey || aliasKey || existingCustomKey);
    if (testType === 'blood' && resolvedKey && !preferredSuggestedKey) {
      if (resolvedKey === 'lipids.lpA' && ['mg/dl', 'mg/l', 'g/l'].includes(normalizeUnitStr(marker.unit))) resolvedKey = 'lipids.lpAMass';
      resolvedKey = _preferImportAbsoluteHintKey(resolvedKey, marker, refLookup, existingKeys);
      resolvedKey = _preferImportPercentSiblingKey(resolvedKey, marker, refLookup, existingKeys);
    }
    if (resolvedKey && hasUnsupportedSubsetDefinition(marker.rawName || marker.suggestedName, resolvedKey)) {
      marker.mappedKey = null;
      marker.matched = false;
      marker.suggestedKey = null;
      continue;
    }
    if (resolvedKey) {
      marker.mappedKey = resolvedKey;
      marker.matched = true;
      marker.suggestedKey = null;
    } else if (preferredSuggestedKey) {
      // A product adapter intentionally created this new custom key. Keep it
      // instead of name-aliasing the marker back to a generic OAT catalog key.
      marker.mappedKey = null;
      marker.matched = false;
    } else if (differentialPercentSuggestedKey) {
      marker.mappedKey = null;
      marker.matched = false;
      marker.suggestedKey = differentialPercentSuggestedKey;
      marker.suggestedName = marker.suggestedName || _cleanImportedMarkerDisplayName(marker.rawName);
      marker.suggestedCategoryLabel = marker.suggestedCategoryLabel || 'WBC Differential';
    } else if (mappedSpecimenBad || suggestedSpecimenBad) {
      _demoteSpecimenIncompatibleImportKey(marker, marker.mappedKey || marker.suggestedKey, standardCats);
    } else if (marker.mappedKey && !_knownImportKey(marker.mappedKey, testType, refLookup, existingKeys, standardCats)) {
      if (!marker.suggestedKey && isSafeMarkerKey(marker.mappedKey)) marker.suggestedKey = marker.mappedKey;
      marker.mappedKey = null;
      marker.matched = false;
    }
  }
  annotateImportedRatioUnitConventions(markers);
  return markers;
}

export function buildMarkerReference(options: MarkerReferenceOptions = {}): ImportReferenceLookup {
  const ref: ImportReferenceLookup = {};
  const profileSex = options.profileSex === undefined ? state.profileSex : options.profileSex;
  const includeCustomMarkers = options.includeCustomMarkers !== false;
  const isFemale = profileSex === 'female';
  for (const [catKey, cat] of Object.entries(MARKER_SCHEMA)) {
    if (cat.calculated) {
      for (const [markerKey, marker] of Object.entries(cat.markers)) {
        const fullKey = `${catKey}.${markerKey}`;
        if (!_isImportableCalculatedMarkerKey(fullKey)) continue;
        ref[fullKey] = { name: marker.name, unit: marker.unit, refMin: marker.refMin, refMax: marker.refMax };
      }
      continue;
    }
    for (const [markerKey, marker] of Object.entries(cat.markers)) {
      const rMin = isFemale && marker.refMin_f != null ? marker.refMin_f : marker.refMin;
      const rMax = isFemale && marker.refMax_f != null ? marker.refMax_f : marker.refMax;
      const fullKey = `${catKey}.${markerKey}`;
      // Show display units (e.g. "%" instead of "" for fraction markers) so the AI
      // returns a recognizable unit that normalizeToSI can convert back to SI
      const conv = UNIT_CONVERSIONS[fullKey];
      const displayUnit = conv?.usUnit || marker.unit;
      const displayMin = conv && conv.type === 'multiply' && rMin != null ? parseFloat((rMin * conv.factor).toPrecision(4)) : rMin;
      const displayMax = conv && conv.type === 'multiply' && rMax != null ? parseFloat((rMax * conv.factor).toPrecision(4)) : rMax;
      ref[fullKey] = { name: marker.name, unit: displayUnit, refMin: displayMin, refMax: displayMax };
    }
  }
  // Include custom markers from previous imports (override specialty defaults)
  // Build set of standard marker short names to filter out corrupted FA-prefixed duplicates
  const _stdMarkerNames = new Set<string>();
  for (const cat of Object.values(MARKER_SCHEMA)) {
    if (cat.calculated) continue;
    for (const mk of Object.keys(cat.markers)) _stdMarkerNames.add(mk);
  }
  const custom = includeCustomMarkers && state.importedData?.customMarkers
    ? state.importedData.customMarkers
    : {};
  for (const [fullKey, def] of Object.entries(custom)) {
    if (!isSafeMarkerKey(fullKey)) continue;
    if (!Object.hasOwn(ref, fullKey)) {
      // Skip corrupted entries: custom category but marker name matches a standard marker
      const [catKey, markerKey] = fullKey.split('.');
      if (markerKey && !Object.hasOwn(MARKER_SCHEMA, catKey!) && _stdMarkerNames.has(markerKey)) continue;
      ref[fullKey] = { name: def.name, unit: def.unit, refMin: def.refMin, refMax: def.refMax };
    }
  }
  // Include specialty marker definitions (fallback for first-time imports)
  for (const [key, def] of Object.entries(SPECIALTY_MARKER_DEFS)) {
    if (!ref[key]) {
      ref[key] = { name: def.name, unit: def.unit, refMin: def.refMin, refMax: def.refMax };
    }
  }
  for (const [key, def] of Object.entries({ ...MOSAIC_OAT_MARKERS, ...MOSAIC_MOAT_MARKERS })) {
    if (!ref[key]) ref[key] = { name: def.name, unit: def.unit, refMin: def.refMin, refMax: def.refMax };
  }
  return ref;
}
