import type { SupplementRecord, SupplementIngredient, SupplementQualityTest, SupplementDose } from '../types/supplement-data.js';
type InactiveIngredient = string | { name?: unknown; ingredient?: unknown } | null | undefined;
interface ContextSupplement extends Pick<Partial<SupplementRecord>,
  'startDate' | 'endDate' | 'periods' | 'schedule' | 'lifecycle' | 'ingredients' | 'qualityTests'
  | 'qualityEvidenceScope' | 'timesPerDay' | 'sourceUrl' | 'servingSize' | 'currentDose' | 'importProvenance' | 'labelWarnings'> {
  inactiveIngredients?: InactiveIngredient[];
  [key: string]: unknown;
}
type HistoryRange = { start: string; end: string };
type DosePeriod = Pick<NonNullable<SupplementRecord['periods']>[number], 'dose' | 'ingredientDoses'>;
interface SupplementContextOptions { mode?: 'compact' | 'detail'; maxChars?: number; inventorySupplements?: ContextSupplement[]; queryText?: string | undefined; historyRange?: HistoryRange | undefined }

// supplement-context.js — Token-bounded supplement/medication context for AI features.

import { effectiveTimesPerDay, ingredientDailyTotal } from './supplement-impact.js';
import { getSupplementPeriods, getSupplementStatus, getValidSupplementPeriods, localDateKey, supplementDoseText, supplementOverlapsRange } from './supplement-medication-domain.js';
import {
  aggregateSupplementContaminants,
  formatContaminantMass,
  formatSupplementQualityResult,
  isSupplementQualityIncludedInAI,
  supplementQualityEvidenceScope,
} from './supplement-quality.js';

export const SUPPLEMENT_CONTEXT_LIMITS = Object.freeze({
  compact: 6500,
  detail: 12000,
  biology: 4500,
});

const DETAIL_QUERY_RE = /(?:\binteraction|\bside effects?\b|\blabel\b|\bwarnings?\b|\bindication\b|why.+(?:taking|take)|(?:stop|paus).+(?:taking|take)|\bdos(?:e|es|age)\b|\bregimen\b|\bsupplements?\b|\bmedications?\b|\bmedicines?\b|\bdrugs?\b|\bvitamins?\b|\bpills?\b|capsul|softgel|tablet|excipient|filler|inactive ingredient|other ingredient|capsule material|capsule shell|coating|allergen|certificate of analysis|\bcoa\b|quality test|laboratory test|heavy metal|contaminant|cadmium|mercury|arsenic|\blead\b|doplněk|doplňky|l[eé]k|kapsl|pomocn[áeé]|plniv|obal kapsle|těžk[ée] kov|kontamin|laboratorn)/iu;
const PRESCRIBER_QUERY_RE = /(?:prescrib|prescription|clinician|doctor|předepis|předeps|lékař)/iu;
const SOURCE_QUERY_RE = /(?:\blinks?\b|\burls?\b|provenance|import|manufacturer|\bbrand\b|bought|purchase|\bbuy\b|zdroj|odkaz|výrobce|koupil)/iu;
// Diacritic-folded Slovak/Czech therapy vocabulary; matched against folded query text.
const FOLDED_DETAIL_QUERY_RE = /(?:^|[^\p{L}])(?:liek|liec|doplnk|doplnok|davk|davok|davkov|uziv|uzit|tablet|evidenc|medikac|predpis|poznam)/u;
const MATERIAL_HINT_RE = /(?:capsul|softgel|shell|gelatin|cellulos|hypromellos|hpmc|pullulan|coating|allergen|soy|soya|milk|lactose|gluten|wheat|peanut|sesame|kapsl|obal|želatin|celul[oó]z)/iu;


function clean(value: unknown, max: number = 220) {
  return String(value ?? '').replace(/[\u0000-\u001F\u007F]+/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, max);
}


function normalized(value: unknown) {
  return clean(value, 1000).normalize('NFKC').toLocaleLowerCase();
}

/** Lower-case and strip combining marks so accented and unaccented spellings compare equal. */
function folded(value: unknown) {
  return normalized(value).normalize('NFKD').replace(/\p{M}+/gu, '').normalize('NFC');
}

/** Leading word of a product/generic name, used as a stem for inflected mentions ("Examplex 50 mg" -> "examplex" matches "examplexu"). */
function nameStems(supplement: ContextSupplement) {
  return [supplement?.name, supplement?.brand, supplement?.genericName]
    .map(value => folded(value).match(/^[\p{L}][\p{L}\p{N}-]*/u)?.[0] || '')
    .filter(stem => [...stem].length >= 4);
}

/** True when the query names this record, tolerating case, diacritics and inflected endings. */
function queryNamesRecord(query: string, supplement: ContextSupplement) {
  if (!query) return false;
  if (searchableTerms(supplement).some(term => query.includes(term))) return true;
  const words = folded(query).split(/[^\p{L}\p{N}-]+/u).filter(Boolean);
  return nameStems(supplement).some(stem => words.some(word => word.startsWith(stem)));
}


function inactiveName(value: InactiveIngredient) {
  return clean(typeof value === 'string' ? value : value?.name || value?.ingredient, 140);
}


function contextQualityTests(supplement: ContextSupplement) {
  return (Array.isArray(supplement?.qualityTests) ? supplement.qualityTests : [])
    .filter(test => isSupplementQualityIncludedInAI(test, supplement));
}


function qualityScopeLabel(supplement: ContextSupplement) {
  return ({
    'matching-lot': 'user confirmed the report matches their bottle lot',
    'different-lot': 'report is from a different lot',
    'general-specification': 'general specification; not a bottle-specific result',
    unknown: 'relationship to the user’s bottle lot not verified',
  } as Record<string, string>)[supplementQualityEvidenceScope(supplement)];
}


function searchableTerms(supplement: ContextSupplement) {
  return [
    supplement?.name,
    supplement?.brand,
    supplement?.genericName,
    ...(Array.isArray(supplement?.ingredients) ? supplement.ingredients.flatMap(ingredient => [ingredient?.name]) : []),
    ...(Array.isArray(supplement?.inactiveIngredients) ? supplement.inactiveIngredients.map(inactiveName) : []),
    ...contextQualityTests(supplement).flatMap(test => [test?.analyte, test?.canonicalAnalyte]),
  ].map(normalized).filter(term => [...term].length >= 3);
}


export function resolveSupplementContextMode(queryText: unknown, supplements: ContextSupplement[]) {
  const query = normalized(queryText);
  if (!query) return 'compact';
  if (DETAIL_QUERY_RE.test(query) || FOLDED_DETAIL_QUERY_RE.test(folded(query)) || PRESCRIBER_QUERY_RE.test(query)
      || requestsSupplementSources(query, supplements)) return 'detail';
  for (const supplement of Array.isArray(supplements) ? supplements : []) {
    if (queryNamesRecord(query, supplement)) return 'detail';
  }
  return 'compact';
}

/** Match the object of a source question, not unrelated words elsewhere in it. */
function requestsSupplementSources(queryText: unknown, supplements: ContextSupplement[] = []) {
  const query = normalized(queryText);
  if (SOURCE_QUERY_RE.test(query)) return true;
  const subject = query.match(/\bsources?\s+(?:(?:of|for)\s+)?(?:(?:my|the|this|these|our|saved|original)\s+)*(.*)/u)?.[1] || '';
  return /^(?:therap(?:y|ies)|treatments?|supplements?|medications?|medicines?|products?|drugs?)\b/u.test(subject)
    || supplements.some(supplement => searchableTerms(supplement).some(term => subject.startsWith(term)));
}


function ingredientLabel(ingredient: SupplementIngredient, supplement: ContextSupplement) {
  const name = clean(ingredient?.name, 120) || 'Unnamed active ingredient';
  const amount = clean(ingredient?.amount, 50) || clean(`${ingredient?.amountValue ?? ''} ${ingredient?.amountUnit || ''}`, 50);
  if (getSupplementPeriods(supplement).some(period => period.dose || period.ingredientDoses?.length) || getSupplementStatus(supplement) !== 'active'
      || !['daily', 'multiple'].includes(supplement?.schedule?.mode || 'daily')) {
    return `${name}${amount ? ` ${amount} per label serving` : ''}`;
  }
  const total = ingredientDailyTotal(ingredient, supplement);
  const times = effectiveTimesPerDay(ingredient, supplement);
  if (total) return `${name}${amount ? ` ${amount}` : ''} × ${times}/day = ${total.value}${total.unit ? ` ${clean(total.unit, 24)}` : ''}/day`;
  if (times) return `${name}${amount ? ` ${amount}` : ''} × ${times}/day`;
  return `${name}${amount ? ` ${amount}` : ''}`;
}


function compactOtherIngredients(values: string[], limit: number) {
  if (values.length <= limit) return values;
  const selected: string[] = [];
  const add = (value: string) => {
    if (value && !selected.includes(value) && selected.length < limit) selected.push(value);
  };
  values.filter(value => MATERIAL_HINT_RE.test(value)).forEach(add);
  values.slice(0, Math.ceil(limit / 2)).forEach(add);
  values.slice(-Math.ceil(limit / 2)).forEach(add);
  values.forEach(add);
  return selected;
}


function scheduleLabel(supplement: ContextSupplement) {
  const schedule: NonNullable<SupplementRecord['schedule']> = supplement?.schedule || {};
  const mode = clean(schedule.mode, 40);
  const times = Number(schedule.timesPerDay ?? supplement?.timesPerDay);
  if (mode === 'prn') return `as needed (PRN; exposure not assumed)${schedule.maxPerDay != null ? `; maximum ${clean(schedule.maxPerDay, 20)}/day` : ''}${schedule.details ? `; ${clean(schedule.details, 100)}` : ''}`;
  const weekdays = (schedule.daysOfWeek || []).map(day => typeof day === 'number' ? ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][day] || day : day);
  const details = clean([weekdays.length ? `weekdays ${weekdays.join(', ')}` : '', schedule.intervalDays ? `every ${schedule.intervalDays} days` : '', schedule.details].filter(Boolean).join('; '), 200);
  return [Number.isFinite(times) && times > 0 ? `${mode || 'daily'}, ${times}×/day` : mode, details].filter(Boolean).join('; ');
}

/** Dated doses take precedence over current product strength and undated directions. */
function periodDose(period: DosePeriod) {
  const text = (dose: string | SupplementDose) => `${supplementDoseText(dose)}${(dose as SupplementDose)?.basis === 'dose' && !(dose as SupplementDose)?.text ? '/dose' : ''}`;
  if (period?.dose) return `${(period.dose as SupplementDose).ingredient ? `${clean((period.dose as SupplementDose).ingredient, 80)}: ` : ''}${clean(text(period.dose), 180)}`;
  if (period?.ingredientDoses?.length) return period.ingredientDoses.slice(0, 12)
    .map(dose => `${clean(dose.ingredient, 80)}: ${clean(text(dose), 100)}`).join(', ')
    + (period.ingredientDoses.length > 12 ? ` (+${period.ingredientDoses.length - 12} more stored)` : '');
  return 'dose not recorded';
}


function selectCurrentSupplementPeriod(periods: ReturnType<typeof getValidSupplementPeriods>, today: string) {
  const ongoingOrFuture = periods.filter(period => (period.start as string) <= today && (!period.end || (period.end as string) > today));
  if (ongoingOrFuture.length) return ongoingOrFuture.at(-1) || null;
  const endingToday = periods.filter(period => (period.start as string) <= today && period.end === today);
  return endingToday.at(-1) || null;
}

function datedDoseContext(supplement: ContextSupplement, limit: number, { detail = false, historyRange = null }: { detail?: boolean; historyRange?: HistoryRange | null | undefined } = {}) {
  const today = localDateKey();
  const status = getSupplementStatus(supplement);
  const periods = getValidSupplementPeriods(supplement);
  const current = status === 'active' ? selectCurrentSupplementPeriod(periods, today) : null;
  let currentDose = current
    ? `${periodDose(current as DosePeriod)} (${clean(current.start, 12)}→${clean(current.end, 12) || 'ongoing'})`
    : `none (${status})`;
  const undatedRegimen = clean(supplement?.dosage, 160);
  if (current && !current.dose && !current.ingredientDoses?.length && undatedRegimen) {
    // Preserve reported free text without filling dated history or inferring
    // missing elemental amounts, frequency or calculable daily totals.
    currentDose = `undated reported regimen: ${undatedRegimen}; dated dose not recorded`;
  }
  const next = periods.filter(period => (period.start as string) > today).sort((a, b) => String(a.start).localeCompare(String(b.start)))[0];
  const relevant = detail ? periods : periods.filter(period => period === current || period === next
    || (historyRange && (period.start as string) <= historyRange.end && (!period.end || (period.end as string) >= historyRange.start)));
  const shown = [...relevant].sort((a, b) => String(b.start).localeCompare(String(a.start))).slice(0, limit);
  const history = shown.map(period => {
    const phase = (period.start as string) > today ? 'planned' : period === current ? 'current' : 'past';
    const schedule = period.schedule ? scheduleLabel({ schedule: period.schedule as NonNullable<SupplementRecord['schedule']> }) : '';
    return `${clean(period.start, 12)}→${clean(period.end, 12) || 'ongoing'} [${phase}]: ${periodDose(period as DosePeriod)}${schedule ? `; schedule: ${schedule}` : ''}${detail && period.endReason ? `; ended: ${clean(period.endReason, 140)}` : ''}`;
  });
  return { status, asOf: today, currentDose, doseHistory: history, omittedPeriods: Math.max(0, periods.length - shown.length) };
}

function productMetadata(supplement: ContextSupplement, { detail = false, queryText = '' }: { detail?: boolean; queryText?: string | undefined } = {}) {
  const provenance: NonNullable<SupplementRecord['importProvenance']> = supplement?.importProvenance || {};
  const urls = [supplement?.sourceUrl, provenance.url, ...(Array.isArray(provenance.evidence) ? provenance.evidence.map(item => item?.url) : [])];
  const sourceLinks = [...new Set(urls.flatMap(value => {
    try { const url = new URL(String(value)); return ['http:', 'https:'].includes(url.protocol) && url.href.length <= 1000 ? [url.toString()] : []; }
    catch { return []; }
  }))];
  const fields = {
    genericName: clean(supplement?.genericName, 100),
    dosageForm: clean(supplement?.dosageForm, 50),
    undatedDoseSnapshot: !getSupplementPeriods(supplement).some(period => period.dose || period.ingredientDoses?.length) && supplement?.currentDose
      ? clean(periodDose({ dose: supplement.currentDose }), 180) : '',
    labelServing: clean([supplement?.servingSize?.value, supplement?.servingSize?.unit].filter(value => value != null && value !== '').join(' '), 80),
    ...(detail ? {
      brand: clean(supplement?.brand, 80), reason: clean(supplement?.reason, 200),
      stopOrPauseReason: clean(supplement?.lifecycle?.reason, 180),
      labelDirections: clean(supplement?.labelDirections, 300),
      labelWarnings: (Array.isArray(supplement?.labelWarnings) ? supplement.labelWarnings : []).slice(0, 8).map(value => clean(value, 200)),
    } : {}),
    ...(detail && PRESCRIBER_QUERY_RE.test(queryText) ? { prescriber: clean(supplement?.prescriber, 100) } : {}),
    ...(detail && requestsSupplementSources(queryText, [supplement]) ? { sourceLinks: sourceLinks.slice(0, 3), importSource: clean(provenance.kind, 80) } : {}),
  };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => Array.isArray(value) ? value.length : value));
}

/**
 * Order records before any budget is applied: named in the question, then
 * medications (current, then overlapping the lab history), then supplements
 * in the same order. A medication taken during a blood draw outranks any
 * current supplement because it can change how those results read.
 */
function prioritizeProducts(supplements: ContextSupplement[], queryText = '', historyRange: HistoryRange | null | undefined = null) {
  const query = normalized(queryText);
  const rank = (item: ContextSupplement) => {
    if (queryNamesRecord(query, item)) return 0;
    const medication = clean(item?.type, 30).toLowerCase() === 'medication';
    const active = getSupplementStatus(item) === 'active';
    const overlaps = !!historyRange && supplementOverlapsRange(item as Parameters<typeof supplementOverlapsRange>[0], historyRange.start, historyRange.end);
    const tier = active ? 0 : overlaps ? 1 : 2;
    return 1 + (medication ? 0 : 3) + tier;
  };
  return supplements.map((item, index) => ({ item, index, rank: rank(item) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(entry => entry.item);
}

/** Name, type, status and every stored date range: enough to never invent a period that exists. */
function periodIndexLine(supplement: ContextSupplement) {
  const periods = getValidSupplementPeriods(supplement);
  const ranges = periods.map(period => `${clean(period.start, 12)}→${clean(period.end, 12) || 'ongoing'}`);
  return `${clean(supplement?.name, 100) || 'Unnamed'} [${clean(supplement?.type, 30) || 'supplement'}; ${getSupplementStatus(supplement)}${ranges.length ? `; ${ranges.join(', ')}` : '; dates not recorded'}]`;
}

function contaminantContextProducts(supplements: ContextSupplement[]) {
  return supplements.map(supplement => {
    const today = localDateKey();
    const current = getSupplementStatus(supplement) === 'active'
      ? selectCurrentSupplementPeriod(getValidSupplementPeriods(supplement), today)
      : null;
    const schedule: NonNullable<SupplementRecord['schedule']> = (current?.schedule as NonNullable<SupplementRecord['schedule']> | null | undefined) || supplement.schedule || {};
    const daily = getSupplementStatus(supplement) === 'active' && ['daily', 'multiple'].includes(schedule.mode || 'daily')
      && (!current?.dose || (current.dose as SupplementDose).source === 'ingredient');
    return { ...supplement, qualityTests: contextQualityTests(supplement),
      timesPerDay: daily ? schedule.timesPerDay ?? supplement.timesPerDay : null,
      schedule: { ...schedule, timesPerDay: daily ? schedule.timesPerDay ?? supplement.timesPerDay : null } };
  });
}


function nonContaminantSummary(tests: SupplementQualityTest[]) {
  const grouped = new Map<string, { count: number; statuses: Map<string, number> }>();
  for (const test of tests) {
    const category = clean(test?.category, 40) || 'other';
    if (category === 'contaminant') continue;
    if (!grouped.has(category)) grouped.set(category, { count: 0, statuses: new Map() });
    const group = grouped.get(category)!;
    group.count += 1;
    const status = clean(test?.status, 40) || 'unknown';
    group.statuses.set(status, (group.statuses.get(status) || 0) + 1);
  }
  return Array.from(grouped.entries()).map(([category, group]) => {
    const statuses = Array.from(group.statuses.entries()).map(([status, count]) => `${count} ${status}`).join(', ');
    return `${category} ${group.count}${statuses ? ` (${statuses})` : ''}`;
  });
}


function contaminantLine(group: ReturnType<typeof aggregateSupplementContaminants>[number], mode: 'compact'|'detail') {
  const limit = mode === 'detail' ? 12 : 3;
  const shown = group.entries.slice(0, limit).map(entry => `${clean(entry.product, 90)}: ${formatSupplementQualityResult(entry.test)}`);
  if (group.entries.length > limit) shown.push(`+${group.entries.length - limit} more stored`);
  const daily: string[] = [];
  if (group.exactMcgPerDay > 0) daily.push(`${formatContaminantMass(group.exactMcgPerDay)} measured`);
  if (group.upperMcgPerDay > 0) daily.push(`up to ${formatContaminantMass(group.upperMcgPerDay)} from upper-bound results`);
  const conversion = daily.length
    ? `; scheduled daily mass from ${group.summableCount}/${group.reportedCount} compatible result(s): ${daily.join(' + ')}`
    : `; ${group.summableCount}/${group.reportedCount} result(s) convertible to scheduled daily mass`;
  return `- ${clean(group.analyte, 100)} — ${shown.join('; ')}${conversion}`;
}


function productContextLines(supplement: ContextSupplement, options: SupplementContextOptions) {
  const detail = options.mode === 'detail';
  const activeLimit = detail ? 20 : 8;
  const lines: string[] = [];
  const name = clean(supplement?.name, 120) || 'Unnamed product';
  const identity = [clean(supplement?.type, 30) || 'supplement', detail ? clean(supplement?.brand, 80) : '', clean(supplement?.dosageForm, 50), clean(supplement?.route, 40)].filter(Boolean).join(', ');
  const regimen = [clean(supplement?.dosage, 160), scheduleLabel(supplement)].filter(Boolean).join('; ');
  const dated = datedDoseContext(supplement, detail ? 24 : 6, { detail, historyRange: options.historyRange });
  lines.push(`- ${name} [${identity}; ${dated.status}] | current recorded dose as of ${dated.asOf}: ${dated.currentDose}`);
  if (dated.doseHistory.length) lines.push(`  dated dose history (newest first): ${dated.doseHistory.join(' | ')}${dated.omittedPeriods ? ` (+${dated.omittedPeriods} other periods stored)` : ''}`);
  if (detail && dated.omittedPeriods) lines.push(`  stored date ranges (doses not included above): ${periodIndexLine(supplement)}`);
  const metadata = productMetadata(supplement, { detail, queryText: options.queryText });
  if (Object.keys(metadata).length) lines.push(`  product facts: ${JSON.stringify(metadata)}`);
  if (regimen) lines.push(`  undated directions/current schedule (not historical dose): ${regimen}`);
  if (detail && (supplement?.note || supplement?.notes)) lines.push(`  note: ${clean(supplement.note || supplement.notes, 320)}`);

  const ingredients = Array.isArray(supplement?.ingredients) ? supplement.ingredients : [];
  if (ingredients.length) {
    const shown = ingredients.slice(0, activeLimit).map(ingredient => ingredientLabel(ingredient, supplement));
    lines.push(`  product-label active ingredients (calculated totals are not confirmed historical doses): ${shown.join(', ')}${ingredients.length > activeLimit ? ` (+${ingredients.length - activeLimit} more stored)` : ''}`);
  }

  const inactive = (Array.isArray(supplement?.inactiveIngredients) ? supplement.inactiveIngredients : []).map(inactiveName).filter(Boolean);
  if (detail && inactive.length) {
    const shown = compactOtherIngredients(inactive, 20);
    lines.push(`  other label ingredients (excipients/fillers/coatings/capsule materials): ${shown.join(', ')}${inactive.length > shown.length ? ` (+${inactive.length - shown.length} more stored)` : ''}`);
  }

  const allTests = Array.isArray(supplement?.qualityTests) ? supplement.qualityTests : [];
  const tests = detail ? contextQualityTests(supplement) : [];
  if (tests.length) {
    const contaminantCount = tests.filter(test => test?.category === 'contaminant').length;
    const otherSummary = nonContaminantSummary(tests);
    lines.push(`  source quality evidence included in AI context: ${tests.length} result(s); ${qualityScopeLabel(supplement)}${contaminantCount ? `; ${contaminantCount} contaminant` : ''}${otherSummary.length ? `; ${otherSummary.join('; ')}` : ''}${allTests.length > tests.length ? `; ${allTests.length - tests.length} informational/excluded result(s) retained outside AI context` : ''}`);
    const failures = tests.filter(test => clean(test?.status, 30).toLowerCase() === 'fail');
    if (failures.length) lines.push(`  explicit source failures: ${failures.slice(0, 8).map(test => `${clean(test.analyte, 100)}: ${formatSupplementQualityResult(test)}`).join('; ')}${failures.length > 8 ? ` (+${failures.length - 8} more stored)` : ''}`);
    if (detail) {
      const shown = tests.slice(0, 24).map(test => `${clean(test.category, 40) || 'other'} — ${clean(test.analyte, 100)}: ${formatSupplementQualityResult(test)}${test?.limitText ? `; source limit ${clean(test.limitText, 100)}` : ''}${test?.method ? `; method ${clean(test.method, 100)}` : ''}${test?.declaredText ? `; label claim ${clean(test.declaredText, 100)}` : ''}`);
      lines.push(`  detailed source quality results: ${shown.join('; ')}${tests.length > shown.length ? ` (+${tests.length - shown.length} more stored)` : ''}`);
    }
  }
  return lines;
}

function contaminantOverview(supplements: ContextSupplement[]) {
  const contaminants = aggregateSupplementContaminants(contaminantContextProducts(supplements));
  if (!contaminants.length) return [];
  return ['Source-reported contaminant overview:', ...contaminants.slice(0, 30).map(group => contaminantLine(group, 'detail')),
    ...(contaminants.length > 30 ? [`- +${contaminants.length - 30} more contaminant groups stored.`] : [])];
}

export function buildSupplementAIContext(supplements: unknown, options: SupplementContextOptions = {}) {
  const mode = options.mode === 'detail' ? 'detail' : 'compact';
  const maxChars = Math.max(500, Number(options.maxChars) || SUPPLEMENT_CONTEXT_LIMITS[mode]);
  const source = prioritizeProducts([...new Set(Array.isArray(supplements) ? supplements as ContextSupplement[] : [])], options.queryText, options.historyRange);
  const inventory = prioritizeProducts([...new Set([...source, ...(Array.isArray(options.inventorySupplements) ? options.inventorySupplements : [])])], options.queryText, options.historyRange);
  let preamble = [
    ...(mode === 'detail' ? [
      'Source-reported product and lot data below are not personal clinical laboratory results.',
      'Dated dose history overrides product-label amounts and undated directions. Do not project current ingredient totals onto earlier periods; missing doses remain unknown. Current saved records supersede older chat descriptions.',
      'This is a bounded summary: long text and large inventories may be shortened. Source links identify provenance, not verified contents. PRN limits and label directions do not establish actual intake.',
      'For source-reported contaminant results, keep ND/NQ distinct from zero. Do not call an exposure high or unsafe unless its basis converts to personal daily intake and an applicable route- and jurisdiction-specific reference is available.',
    ] : ['Dated doses override label amounts and undated directions. Missing historical doses remain unknown. Saved records supersede older chat descriptions. PRN limits are not actual intake. Extra product details are available on relevant questions.']),
    'Completeness rule: records "not detailed in this prompt" include dates but not doses or notes. Never fill a gap in a therapy timeline by assumption; state what is missing. Omitted full records remain stored.',
  ];
  if (preamble.join('\n').length + 300 > maxChars) preamble = [
    'Dated doses override labels. Missing doses remain unknown. Never fill a gap in a therapy timeline by assumption; ask the user. Omitted full records remain stored.',
  ];
  // Allocate whole records using their actual rendered length, including the
  // receipt and contaminant overview. Never truncate a counted record afterward.
  const dateLines = new Map(inventory.map(item => [item, periodIndexLine(item)]));
  type Detail = { item: ContextSupplement; lines: string[]; full: boolean };
  let details: Detail[] = [];
  let indexed: ContextSupplement[] = [];
  const render = (chosen: Detail[], index: ContextSupplement[]) => {
    const omitted = inventory.length - chosen.length - index.length;
    const lines = [
      `Therapy records in this prompt: ${chosen.length} of ${inventory.length} with dose detail; ${index.length} listed below by name and dates only; ${omitted} omitted (budget).`,
      ...preamble,
      ...chosen.flatMap(record => record.lines),
      ...(mode === 'detail' ? contaminantOverview(chosen.filter(record => record.full).map(record => record.item)) : []),
    ];
    if (index.length) lines.push(`Other stored therapy records (not detailed in this prompt; name, type, status and dates only): ${index.map(item => dateLines.get(item)!).join('; ')}`);
    return `${lines.join('\n')}\n`;
  };
  // Preserve the widest dated inventory first; then upgrade records in clinical
  // priority order. An oversized row must not hide smaller records after it.
  for (const item of inventory) {
    const next = [...indexed, item];
    if (render(details, next).length <= maxChars) indexed = next;
  }
  for (const item of source.slice(0, mode === 'detail' ? 60 : 40)) {
    const nextIndex = indexed.filter(record => record !== item);
    const full = productContextLines(item, { ...options, mode });
    const brief = [full[0]!, `  other dose history and product facts omitted (budget); ${getSupplementPeriods(item).length} stored period(s).`];
    for (const candidate of [
      { item, lines: full, full: true },
      { item, lines: [full[0]!, `  stored date ranges: ${dateLines.get(item)}; other doses and product facts omitted (budget).`], full: false },
      // Do not replace an indexed timeline with a shorter, less complete one.
      ...(!indexed.includes(item) ? [{ item, lines: brief, full: false }] : []),
    ]) {
      const next = [...details, candidate];
      if (render(next, nextIndex).length > maxChars) continue;
      details = next;
      indexed = nextIndex;
      break;
    }
  }
  return render(details, indexed);
}


export function buildCompactSupplementContextRecords(supplements: unknown, options: { maxChars?: number, historyRange?: { start: string, end: string } | undefined } = {}) {
  const source = prioritizeProducts(Array.isArray(supplements) ? supplements as ContextSupplement[] : [], '', options.historyRange);
  const maxChars = Math.max(400, Number(options.maxChars) || SUPPLEMENT_CONTEXT_LIMITS.biology);
  const output: Record<string, unknown>[] = [];
  let included = 0;
  for (const supplement of source.slice(0, 40)) {
    const record = {
      name: clean(supplement?.name, 100),
      ...datedDoseContext(supplement, 6, { historyRange: options.historyRange }),
      ...productMetadata(supplement),
      type: clean(supplement?.type, 30),
      genericName: clean(supplement?.genericName, 80),
      route: clean(supplement?.route, 30),
      regimen: clean([supplement?.dosage, scheduleLabel(supplement)].filter(Boolean).join('; '), 180),
      activeIngredients: (Array.isArray(supplement?.ingredients) ? supplement.ingredients : []).slice(0, 6).map(ingredient => ingredientLabel(ingredient, supplement)),
      omittedActiveIngredients: Math.max(0, (supplement?.ingredients?.length || 0) - 6),
    };
    const remainingAfter = source.length - included - 1;
    const marker = remainingAfter > 0 ? [{ moreTherapyRecordsStored: remainingAfter }] : [];
    if (JSON.stringify([...output, record, ...marker]).length > maxChars) {
      // A single large record must not hide even its identity and current dose.
      const brief = { name: record.name, type: record.type, status: record.status, asOf: record.asOf,
        currentDose: record.currentDose, furtherDetailsStored: true };
      if (JSON.stringify([...output, brief, ...marker]).length > maxChars) break;
      output.push(brief);
      included += 1;
      continue;
    }
    output.push(record);
    included += 1;
  }
  const remaining = source.length - included;
  if (remaining > 0) {
    const marker = { moreTherapyRecordsStored: remaining };
    if (JSON.stringify([...output, marker]).length <= maxChars) output.push(marker);
  }
  return output;
}
