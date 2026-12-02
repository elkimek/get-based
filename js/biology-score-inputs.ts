// Marker selection and unit normalization for Biology Scores.
import { getEffectiveRangeForDate, getEffectiveRangeLabelForDate } from './marker-analysis.js';
import { MARKER_SCHEMA, OPTIMAL_RANGES } from './schema.js';
import { convertUnitInputToCanonical, convertCanonicalToInputUnit, convertCanonicalToDisplay } from './unit-profiles.js';
import { state } from './state.js';
import { getMarkerStorageDotKey, resolveActiveMarkerPath } from './marker-placement.js';
import { formatValue } from './utils.js';
import { getAgeDays } from './biology-score-dates.js';
import { sameLabViewCollection } from './lab-view-collections.js';
import type { ActiveMarker } from './data-view-types.js';
import type { ScoringData, MarkerHit, ScoreRange, CanonicalScoringMarker, DerivedMarkerRecipe } from './biology-score-types.js';

type MarkerPaths = string | string[];
interface MarkerHitOptions { date?: string | undefined }

export function parsePath(path: string | string[]): string[] {
  if (Array.isArray(path)) return path;
  const idx = String(path).indexOf('.');
  return idx > 0 ? [String(path).slice(0, idx), String(path).slice(idx + 1)] : ['', ''];
}

export function canonicalMarkerValue(dotKey: string, marker: { unit?: string | undefined }, value: number) {
  return Number.isFinite(value) ? convertUnitInputToCanonical(dotKey, value, marker.unit || '', 'EU') : value;
}

export function canonicalRange(hit: { dotKey: string; unit?: string | undefined }, range: ScoreRange | null | undefined) {
  return {
    min: Number.isFinite(range?.min) ? canonicalMarkerValue(hit.dotKey, hit, range!.min!) : null,
    max: Number.isFinite(range?.max) ? canonicalMarkerValue(hit.dotKey, hit, range!.max!) : null,
  };
}

function markerWithSchemaOptimalFallback<Marker extends Pick<Partial<ActiveMarker>, 'unit' | 'optimalMin' | 'optimalMax' | 'refMin' | 'refMax'>>(dotKey: string, marker: Marker): Marker {
  if (!marker) return marker;
  if (marker.optimalMin != null || marker.optimalMax != null) return marker;
  const opt = OPTIMAL_RANGES[dotKey];
  if (!opt) return marker;
  const rawMin = state.profileSex === 'female' && opt.optimalMin_f !== undefined ? opt.optimalMin_f : opt.optimalMin;
  const rawMax = state.profileSex === 'female' && opt.optimalMax_f !== undefined ? opt.optimalMax_f : opt.optimalMax;
  const convert = (value: number | null | undefined) => value == null ? value : convertCanonicalToInputUnit(dotKey, Number(value), marker.unit || '', 'EU');
  return { ...marker, optimalMin: convert(rawMin), optimalMax: convert(rawMax) };
}

function normalizeGuardrailReferenceRange(dotKey: string, marker: Partial<ActiveMarker>, range: ScoreRange | null, isCanonical: boolean): ScoreRange | null {
  if (!range) return range;
  // Static schema gfrCystatin carries a narrow 1.80 ml/s lower bound (108 mL/min);
  // without an imported lab reference range, use the KDIGO 1.00 ml/s (60 mL/min) clinical floor.
  if (dotKey === 'biochemistry.gfrCystatin' && !marker.referenceRangeSource && Number.isFinite(range.min)) {
    const canonicalMin = isCanonical ? range.min! : canonicalMarkerValue(dotKey, marker, range.min!);
    if (Math.abs(canonicalMin - 1.8) < 1e-4) {
      const floor = isCanonical ? 1.0 : convertCanonicalToInputUnit(dotKey, 1.0, marker.unit || '', 'EU');
      return { ...range, min: floor };
    }
  }
  return range;
}

function getEffectiveRangeLabel(marker: ActiveMarker, dateIndex: number) {
  return `${getEffectiveRangeLabelForDate(marker, dateIndex, 'optimal').toLowerCase()} range`.replace('range range', 'range');
}

export function getMarkerHit(data: ScoringData | null | undefined, paths: MarkerPaths, options: MarkerHitOptions = {}): MarkerHit | null {
  const candidates = (Array.isArray(paths) ? paths : [paths]).filter(path => !data?.contextExcludedMarkers?.includes(path));
  const hits: MarkerHit[] = [];
  for (const path of candidates) {
    const [catKey, markerKey] = parsePath(path);
    if (!catKey || !markerKey) continue;
    const resolved = resolveActiveMarkerPath(data?.categories, catKey, markerKey);
    if (!resolved) continue;
    const { categoryKey: displayCategoryKey, category, marker } = resolved;
    for (let i = 0; i < (marker.values || []).length; i++) {
      const raw = marker.values[i];
      if (raw == null || (raw as unknown) === '' || !Number.isFinite(Number(raw))) continue;
      const date = marker.singleDate || category.singleDate || ((marker.singlePoint || category.singlePoint) ? '' : data?.dates?.[i] || '');
      if (options.date && date !== options.date) continue;
      const dotKey = getMarkerStorageDotKey(marker, `${catKey}_${markerKey}`);
      if (!dotKey) continue;
      const effectiveMarker = markerWithSchemaOptimalFallback(dotKey, marker);
      const value = Number(raw);
      const canonical = marker.canonicalScoring as CanonicalScoringMarker | undefined;
      const canonicalIndex = canonical?.dateIndices?.[date] ?? i;
      const canonicalMarker = canonical ? markerWithSchemaOptimalFallback(dotKey, canonical) : null;
      const collection = data?.labCollections?.[date]?.[dotKey];
      const entryContext = collection?.context ?? data?.entryContextByDate?.[date] ?? {};
      hits.push({
        id: `${displayCategoryKey}_${markerKey}`, dotKey, path: dotKey, label: marker.name || markerKey,
        value, canonicalValue: canonical?.values?.[canonicalIndex] ?? canonicalMarkerValue(dotKey, marker, value),
        canonicalScoringRange: canonicalMarker ? getEffectiveRangeForDate(canonicalMarker, canonicalIndex, 'optimal') : null,
        canonicalReferenceRange: canonical ? normalizeGuardrailReferenceRange(dotKey, marker, getEffectiveRangeForDate(canonical, canonicalIndex, 'reference'), true) : null,
        displayValue: formatValue(value),
        unit: marker.unit || '', date, dateIndex: i, ageDays: getAgeDays(date), entryContext,
        collectionIndex: collection?.index,
        range: getEffectiveRangeForDate(effectiveMarker, i, 'optimal'), referenceRange: normalizeGuardrailReferenceRange(dotKey, marker, getEffectiveRangeForDate(marker, i, 'reference'), false),
        rangeLabel: getEffectiveRangeLabel(effectiveMarker, i), phaseLabel: marker.phaseLabels?.[i] || null,
        phaseRange: marker.phaseRefRanges?.[i] || null, specimen: marker.specimen || category.specimen || entryContext.specimen || '',
        referenceRangeSource: marker.referenceRangeSource || '', optimalRangeSource: marker.optimalRangeSource || '',
        referenceSampleTime: marker.referenceSampleTime || '',
        method: marker.method || category.method || entryContext.method || '', source: marker.source || category.source || '',
      });
    }
  }
  // Unknown dates remain visible but never outrank a dated measurement.
  hits.sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const derived = getDerivedMarkerHit(data, candidates, options);
  return derived && !derived.derivedContextOnly && (!hits[0] || derived.date > hits[0]!.date) ? derived : hits[0] || derived;
}

function pairedHits(data: ScoringData | null | undefined, leftPaths: MarkerPaths, rightPaths: MarkerPaths, options: MarkerHitOptions): [MarkerHit, MarkerHit] | null {
  const left = getMarkerHit(data, leftPaths, options);
  const right = getMarkerHit(data, rightPaths, options);
  const dates = [...new Set([left?.date, right?.date, ...(data?.dates || [])])].filter(Boolean).sort().reverse() as string[];
  for (const date of dates) {
    if (options.date && options.date !== date) continue;
    const a = getMarkerHit(data, leftPaths, { date });
    const b = getMarkerHit(data, rightPaths, { date });
    if (a && b && sameLabViewCollection(data?.labCollections, date, [a.dotKey, b.dotKey])) return [a, b];
  }
  return null;
}

function mergePairEntryContext(a: MarkerHit, b: MarkerHit) {
  const merged = { ...b.entryContext, ...a.entryContext };
  if (a.entryContext?.fasting === false || b.entryContext?.fasting === false) merged.fasting = false;
  else if (a.entryContext?.fasting === true && b.entryContext?.fasting === true) merged.fasting = true;
  else delete merged.fasting;
  return merged;
}

function getDerivedMarkerHit(data: ScoringData | null | undefined, candidates: string[], options: MarkerHitOptions = {}): MarkerHit | null {
  const definitions: Record<string, DerivedMarkerRecipe & { tyg?: boolean }> = {
    'lipids.nonHdl': { left: ['lipids.cholesterol', 'lipids.totalCholesterol'], right: 'lipids.hdl', subtract: true, max: 3.8 },
    'calculatedRatios.cholHdlRatio': { left: ['lipids.cholesterol', 'lipids.totalCholesterol'], right: 'lipids.hdl', max: 3.5 },
    'calculatedRatios.tgHdlRatio': { left: 'lipids.triglycerides', right: 'lipids.hdl', max: 1.75 },
    'calculatedRatios.apoBapoAIRatio': { left: 'lipids.apoB', right: ['lipids.apoAI', 'lipids.apoA1'], max: 0.9 },
    'diabetes.homaIR': { left: 'biochemistry.glucose', right: 'diabetes.insulin', max: 2.5, multiply: true },
    'calculatedRatios.tygIndex': { left: 'lipids.triglycerides', right: 'biochemistry.glucose', max: 8.8, tyg: true },
  };
  for (const path of candidates) {
    const [catKey, key] = parsePath(path) as [string, string];
    const recipe = definitions[path];
    const fatty = ['aaEpaRatio', 'omega3Index'].includes(key);
    if (!recipe && !fatty) continue;
    // Real ActiveData already computes TyG with full disclosure and tombstone rules.
    if (recipe?.tyg && data?.labCollections) continue;
    const pair = recipe ? pairedHits(data, recipe.left, recipe.right, options)
      : pairedHits(data, `${catKey}.${key === 'aaEpaRatio' ? 'arachidonicC20_4' : 'dhaC22_6'}`, `${catKey}.epaC20_5`, options)
        || (key === 'omega3Index' ? pairedHits(data, `${catKey}.dha`, `${catKey}.epa`, options) : null);
    if (!pair) continue;
    const [a, b] = pair;
    if ((recipe?.multiply || recipe?.tyg) && (a.entryContext?.fasting === false || b.entryContext?.fasting === false)) continue;
    if (fatty && (a.unit !== b.unit || a.specimen !== b.specimen || a.method !== b.method)) continue;
    if (fatty && !/^(%|%.*fatty.*)$/i.test(a.unit)) continue;
    if (b.canonicalValue <= 0 && key !== 'omega3Index' && !recipe?.subtract) continue;
    if (recipe?.tyg && (a.canonicalValue <= 0 || b.canonicalValue <= 0)) continue;
    const value = key === 'omega3Index' ? a.value + b.value
      : recipe?.tyg ? Math.log((a.canonicalValue * 88.57 * b.canonicalValue * 18.018) / 2)
        : recipe?.subtract ? a.canonicalValue - b.canonicalValue
          : recipe?.multiply ? a.canonicalValue * b.canonicalValue / 22.5
            : a.canonicalValue / b.canonicalValue;
    if (!Number.isFinite(value) || value < 0) continue;
    const reported = resolveActiveMarkerPath(data?.categories, catKey, key)?.marker;
    const canonicalReported = reported?.canonicalScoring as CanonicalScoringMarker | undefined;
    const base = (!recipe?.subtract && canonicalReported) || (!recipe?.subtract && !reported ? MARKER_SCHEMA[catKey]?.markers?.[key] : reported) || MARKER_SCHEMA[catKey]?.markers?.[key] || { refMin: 0, refMax: recipe?.max };
    const baseDateIndex = (!recipe?.subtract ? canonicalReported?.dateIndices?.[a.date] : undefined) ?? a.dateIndex;
    let range = recipe ? getEffectiveRangeForDate(markerWithSchemaOptimalFallback(path, base) as ActiveMarker, baseDateIndex, 'optimal') : reported ? getEffectiveRangeForDate(reported, a.dateIndex, 'optimal') : null;
    let referenceRange = recipe ? getEffectiveRangeForDate(base as ActiveMarker, baseDateIndex, 'reference') : null;
    if (recipe?.subtract && reported) {
      const hit = { ...reported, dotKey: path };
      range = canonicalRange(hit, range); referenceRange = canonicalRange(hit, referenceRange);
    }
    const usesConventionalRatio = path === 'calculatedRatios.tgHdlRatio' && /mg\/dl/i.test(a.unit);
    const toDisplay = (v: number | null | undefined) => {
      if (v == null) return null;
      if (recipe?.subtract) return convertCanonicalToInputUnit(path, v, a.unit, 'EU');
      if (usesConventionalRatio) return convertCanonicalToDisplay(path, v, 'US') ?? v;
      return v;
    };
    const displayNum = toDisplay(value) ?? value;
    const displayRange = range ? { min: toDisplay(range.min), max: toDisplay(range.max) } : range;
    const displayRefRange = referenceRange ? { min: toDisplay(referenceRange.min), max: toDisplay(referenceRange.max) } : referenceRange;
    return {
      ...a,
      entryContext: mergePairEntryContext(a, b),
      id: `${catKey}_${key}`, dotKey: path, path,
      label: key === 'omega3Index' ? 'EPA + DHA sum' : (MARKER_SCHEMA[catKey]?.markers?.[key]?.name || key),
      value: displayNum,
      canonicalValue: value,
      canonicalScoringRange: range,
      canonicalReferenceRange: referenceRange,
      displayValue: formatValue(displayNum),
      unit: recipe?.subtract ? a.unit : key === 'omega3Index' ? '%' : '',
      range: displayRange,
      referenceRange: displayRefRange,
      rangeLabel: 'derived range',
      derivedFrom: [a.dotKey, b.dotKey],
      dependencyDates: [a.date, b.date],
      contextReason: fatty ? 'Derived fatty-acid value; an assay-specific reported index or ratio is needed for scoring.' : '',
      derivedContextOnly: fatty,
    };
  }
  return null;
}
