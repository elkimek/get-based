// supplement-import-draft.js — Validated, review-before-apply extraction drafts.

import {
  formatSupplementAmount,
  normalizeSupplementUnit,
  parseSupplementQuantity,
} from './supplement-medication-domain.js';

type RawRecord = Record<string, unknown>;
interface SourceView { kind?: unknown; url?: unknown; deterministicFields?: unknown; reviewed?: unknown; evidence?: unknown }
export interface ImportedSource { kind: string; url: string; deterministicFields: string[]; reviewed: boolean }
export interface AggregateImportSource extends ImportedSource { evidence: ImportedSource[] }
interface ParsedPageQuantity { value: number; unit: string }
export interface ImportedIngredient {
  name: string; amountValue: number | null; amountUnit: string; basis: string; confidence: number | null;
  amount?: string; sourceKinds?: string[];
}
export interface NormalizedImportedIngredient extends ImportedIngredient { amount: string; sourceKinds: string[] }
export interface ImportedQualityTest {
  category: string; analyte: string; canonicalAnalyte: string; resultText: string; comparator: string;
  value: number | null; unit: string; basis: string; declaredText: string; limitText: string;
  method: string; status: string; confidence: number | null; sourceKinds: string[];
}
interface ImportServingSize { value: number | null; unit: string }
export interface SupplementImportDraft extends Record<string, unknown> {
  product: string; genericName: string; brand: string; type: string; dosageForm: string; route: string;
  servingSize: ImportServingSize; labelDirections: string; ingredients: NormalizedImportedIngredient[];
  inactiveIngredients: string[]; qualityTests: ImportedQualityTest[]; warnings: string[]; confidence: number | null;
  fieldSources: Record<string, string>; source: AggregateImportSource;
}
export interface SupplementImportResult { draft: SupplementImportDraft; issues: string[] }
interface PageFacts extends Record<string, unknown> {
  product?: string; brand?: string; type?: string; dosageForm?: string; servingSize?: ImportServingSize;
  labelDirections?: string; ingredients?: ImportedIngredient[]; inactiveIngredients?: string[];
  qualityTests?: ImportedQualityTest[]; warnings?: string[]; confidence?: number | null;
}
export interface SupplementPageExtraction { facts: PageFacts; deterministicFields: string[]; evidenceText: string }


const EMPTYISH = /^(?:n\/?a|none|unknown|not\s+(?:specified|found|available|provided))$/i;

function cleanString(value: unknown) {
  if (typeof value !== 'string') return '';
  const clean = value.trim().replace(/\s+/g, ' ');
  return !clean || EMPTYISH.test(clean) ? '' : clean;
}

function toFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined || (typeof value === 'string' && !value.trim())) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function cleanConfidence(value: unknown) {
  const numeric = toFiniteNumber(value);
  if (numeric === null) return null;
  return Math.max(0, Math.min(1, numeric));
}

function uniqueStrings(value: unknown) {
  return [...new Set((Array.isArray(value) ? value : []).map(cleanString).filter(Boolean))];
}

export function supplementImportIngredientKey(value: unknown) {
  return cleanString(value)
    .normalize('NFKD')
    // Fold Latin accents for cross-source matching without stripping marks
    // that carry meaning in scripts such as Japanese or Arabic.
    .replace(/([\p{Script=Latin}])\p{M}+/gu, '$1')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ')
    .trim()
    .normalize('NFC');
}

function normalizeSource(source: SourceView = {}): ImportedSource {
  return {
    kind: cleanString(source.kind) || 'ai',
    url: cleanString(source.url),
    deterministicFields: uniqueStrings(source.deterministicFields),
    reviewed: source.reviewed === true,
  };
}

function normalizeIngredient(raw: unknown, sourceKind: string): NormalizedImportedIngredient | null {
  if (!raw || typeof raw !== 'object') return null;
  const input = raw as RawRecord;
  const name = cleanString(input.name || input.ingredient || input.activeIngredient);
  if (!name) return null;
  const amountRaw = cleanString(input.amount || input.amountRaw);
  const parsed = parseSupplementQuantity(amountRaw);
  const numeric = toFiniteNumber(input.amountValue ?? input.value);
  const amountValue = numeric !== null ? numeric : parsed?.value ?? null;
  const amountUnit = normalizeSupplementUnit(input.amountUnit || input.unit || parsed?.unit || '');
  return {
    name,
    amountValue,
    amountUnit,
    amount: amountValue != null ? formatSupplementAmount(amountValue, amountUnit) : amountRaw,
    basis: cleanString(input.basis || input.amountBasis || 'per serving'),
    confidence: cleanConfidence(input.confidence),
    sourceKinds: uniqueStrings([...(input.sourceKinds as Iterable<unknown> || []), sourceKind]),
  };
}

const IMPORT_FACT_FIELDS = [
  'product', 'genericName', 'brand', 'type', 'dosageForm', 'route',
  'servingSize', 'labelDirections', 'ingredients', 'inactiveIngredients', 'qualityTests', 'warnings',
];

const QUALITY_CATEGORIES = new Set(['contaminant', 'potency', 'microbiology', 'identity', 'other']);
const QUALITY_STATUSES = new Set(['pass', 'fail', 'not-detected', 'not-quantified', 'negative', 'reported', 'unknown']);

function normalizeInactiveIngredient(value: unknown) {
  const objectValue: RawRecord = value && typeof value === 'object' ? value as RawRecord : {};
  const name = cleanString(typeof value === 'string' ? value : objectValue.name || objectValue.ingredient);
  return name || null;
}

function normalizeQualityTest(raw: unknown, sourceKind: string): ImportedQualityTest | null {
  if (typeof raw === 'string') {
    const [name, ...resultParts] = raw.split(/\s*:\s*/u);
    raw = { analyte: name, resultText: resultParts.join(': ') };
  }
  if (!raw || typeof raw !== 'object') return null;
  const input = raw as RawRecord;
  const analyte = cleanString(input.analyte || input.name || input.test || input.substance);
  if (!analyte) return null;
  const resultText = cleanString(input.resultText || input.result || input.measured || input.valueText);
  const quantityText = resultText.replace(/^(?:≤|<=|>=|<|>|=)\s*/u, '');
  const parsed = parseSupplementQuantity(quantityText);
  const numeric = toFiniteNumber(input.value ?? input.amountValue);
  const value = numeric !== null ? numeric : parsed?.value ?? null;
  const category = cleanString(input.category).toLowerCase();
  const status = cleanString(input.status).toLowerCase();
  return {
    category: QUALITY_CATEGORIES.has(category) ? category : 'other',
    analyte,
    canonicalAnalyte: cleanString(input.canonicalAnalyte || input.canonicalName) || analyte,
    resultText: resultText || (value != null ? formatSupplementAmount(value, input.unit || parsed?.unit || '') : ''),
    comparator: cleanString(input.comparator),
    value,
    unit: normalizeSupplementUnit(input.unit || input.amountUnit || parsed?.unit || ''),
    basis: cleanString(input.basis || input.per || input.matrix),
    declaredText: cleanString(input.declaredText || input.declared || input.labelClaim),
    limitText: cleanString(input.limitText || input.limit || input.specification),
    method: cleanString(input.method),
    status: QUALITY_STATUSES.has(status) ? status : 'unknown',
    confidence: cleanConfidence(input.confidence),
    sourceKinds: uniqueStrings([...(input.sourceKinds as Iterable<unknown> || []), sourceKind]),
  };
}

function qualityTestKey(test: ImportedQualityTest | null | undefined) {
  return [test?.category, supplementImportIngredientKey(test?.canonicalAnalyte || test?.analyte), supplementImportIngredientKey(test?.basis)]
    .filter(Boolean).join('|');
}

function collectDraftIssues(draft: SupplementImportDraft) {
  const issues: string[] = [];
  if (!draft.product) issues.push('Product name was not found.');
  if (!draft.ingredients.length) issues.push('No active ingredients were found.');
  for (const ingredient of draft.ingredients) {
    if (ingredient.amountValue == null) issues.push(`${ingredient.name}: verify the amount.`);
    if (ingredient.amountValue != null && !ingredient.amountUnit) issues.push(`${ingredient.name}: choose a unit.`);
  }
  return issues;
}

function draftEvidence(draft: { source?: SourceView | null } | null | undefined) {
  const evidence = Array.isArray(draft?.source?.evidence) && draft.source.evidence.length
    ? draft.source.evidence : draft?.source ? [draft.source] : [];
  return evidence.map(normalizeSource);
}

function mergeEvidence(sources: SourceView[]) {
  const merged: ImportedSource[] = [];
  const positions = new Map<string, number>();
  for (const rawSource of sources) {
    const source = normalizeSource(rawSource);
    const key = `${source.kind.toLowerCase()}|${source.url}`;
    const position = positions.get(key);
    if (position == null) {
      positions.set(key, merged.length);
      merged.push(source);
      continue;
    }
    const existing = merged[position]!;
    merged[position] = {
      ...existing,
      deterministicFields: uniqueStrings([
        ...existing.deterministicFields,
        ...source.deterministicFields,
      ]),
      // Re-running a source creates new evidence that must be applied again.
      reviewed: existing.reviewed && source.reviewed,
    };
  }
  return merged;
}

function aggregateSource(evidence: ImportedSource[]): AggregateImportSource {
  const kinds = uniqueStrings(evidence.map(source => source.kind));
  return {
    kind: kinds.join(' + ') || 'ai',
    url: evidence.find(source => source.url)?.url || '',
    deterministicFields: uniqueStrings(evidence.flatMap(source => source.deterministicFields)),
    reviewed: evidence.length > 0 && evidence.every(source => source.reviewed),
    evidence,
  };
}

function sameFact(left: unknown, right: unknown) {
  if (typeof left === 'string' && typeof right === 'string') {
    return cleanString(left).toLowerCase() === cleanString(right).toLowerCase();
  }
  return JSON.stringify(left) === JSON.stringify(right);
}

function ingredientAmountLabel(ingredient: ImportedIngredient) {
  return ingredient.amountValue != null
    ? formatSupplementAmount(ingredient.amountValue, ingredient.amountUnit)
    : ingredient.amount || 'amount not found';
}

function pageText(value: unknown) {
  return typeof value === 'string'
    ? value.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim()
    : '';
}

// Longest localized unit forms come first. The Unicode-safe lookahead avoids
// relying on \b, whose word semantics do not work at CJK/Cyrillic boundaries.
const PAGE_QUANTITY_RE = /([+-]?(?:\d{1,3}(?:[ ,.\u00a0]\d{3})+|\d+)(?:[.,]\d+)?)\s*((?:(?:billion|milliard|miliard)\s+)?CFU|マイクログラム|ミリリットル|ミリグラム|마이크로그램|밀리그램|밀리리터|अंतरराष्ट्रीय इकाई|माइक्रोग्राम|मिलीग्राम|मिलीलीटर|میكروغرام|ميكروغرام|国际单位|國際單位|国際単位|毫克|微克|毫升|มิลลิกรัม|ไมโครกรัม|มิลลิลิตร|мкг|мг|мл|м\.?е\.?|ед\.?|кое|ملغ|مجم|مكغ|מק["״]?ג|מ["״]?ג|גרם|מ["״]?ל|국제단위|그램|ग्राम|mcg|[µμ]g|ug|mg|mL|ml|IU|I\.U\.|mmol|mEq|CFU|units?|克|グラム|г|غ|مل|%)(?=$|[\s)\](*,/;:†‡（])/iu;

function parsePageQuantity(text: string): ParsedPageQuantity | null {
  const clean = pageText(text);
  const knownUnit = clean.match(PAGE_QUANTITY_RE);
  if (knownUnit) return parseSupplementQuantity(`${knownUnit[1]} ${knownUnit[2]}`);
  const withoutFootnotes = clean.replace(/\s+(?:\*+|\([^)]*%[^)]*\)|\d+(?:[.,]\d+)?\s*%)\s*$/u, '');
  return parseSupplementQuantity(withoutFootnotes);
}

function isCredibleIngredientQuantity(amount: { value?: number; unit?: string } | null | undefined): amount is ParsedPageQuantity {
  const unit = pageText(amount?.unit || '');
  if (!unit || !/[\p{L}%]/u.test(unit) || /^\./u.test(unit)) return false;
  // Administration/package forms describe counts, not active-ingredient
  // strengths. The structural table classifier remains language-independent;
  // this list only rejects common form units that otherwise look numeric.
  return !/(?:capsul|softgel|tablet|caplet|serving|dose|pieces?|count|bottles?|kapsl|dáv|davk|balen|kus|kapsuł|sztuk|gélul|comprim|cápsul|compresse|капсул|таблет|доз|штук|カプセル|錠|粒|片)$/iu.test(unit);
}

function ingredientFromText(text: string, basis = 'per serving'): ImportedIngredient | null {
  const clean = pageText(text);
  const quantityMatch = clean.match(PAGE_QUANTITY_RE);
  const amount = parsePageQuantity(clean);
  if (!amount || !isCredibleIngredientQuantity(amount)) return null;
  let name = '';
  if (quantityMatch?.index != null) {
    name = pageText(clean.slice(0, quantityMatch.index)).replace(/[,:;\-–—]+$/u, '').trim();
    if (!name) name = pageText(clean.slice(quantityMatch.index + quantityMatch[0].length)).replace(/^[,:;\-–—]+/u, '').trim();
  }
  if (!name) return null;
  return {
    name,
    amountValue: amount.value,
    amountUnit: amount.unit,
    basis,
    confidence: 1,
  };
}

function collectJsonLdObjects(value: unknown, output: RawRecord[]) {
  if (Array.isArray(value)) {
    for (const item of value) collectJsonLdObjects(item, output);
    return;
  }
  if (!value || typeof value !== 'object') return;
  output.push(value as RawRecord);
  if (Array.isArray((value as RawRecord)['@graph'])) collectJsonLdObjects((value as RawRecord)['@graph'], output);
}

function jsonLdProduct(document: Document) {
  const objects: RawRecord[] = [];
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    try { collectJsonLdObjects(JSON.parse(script.textContent || ''), objects); }
    catch { /* malformed publisher JSON is left for the text/AI fallback */ }
  }
  return objects.find(item => /(?:product|drug|dietarysupplement)/iu.test(String(item['@type'] || '')))
    || objects.find(item => item.name && (item.brand || item.description || item.ingredients || item.sku))
    || null;
}

function structuredBrand(value: unknown) {
  if (typeof value === 'string') return pageText(value);
  if (value && typeof value === 'object') return pageText((value as RawRecord).name || (value as RawRecord).value);
  return '';
}

function structuredIngredient(raw: unknown, basis: string): ImportedIngredient | null {
  if (typeof raw === 'string') return ingredientFromText(raw, basis);
  if (!raw || typeof raw !== 'object') return null;
  const input = raw as RawRecord;
  const name = pageText(input.name || input.ingredient || input.propertyID || input.activeIngredient);
  if (!name || /(?:serving|dose|direction|package|count|weight|flavo|color|size)/iu.test(name)) return null;
  const value = input.amount ?? input.value ?? input.dose ?? input.quantity;
  if (value && typeof value === 'object') {
    const amountValue = Number((value as RawRecord).value ?? (value as RawRecord).amount);
    const amountUnit = normalizeSupplementUnit((value as RawRecord).unitText || (value as RawRecord).unitCode || (value as RawRecord).unit || '');
    if (Number.isFinite(amountValue)) {
      return { name, amountValue, amountUnit, basis, confidence: 1 };
    }
  }
  const parsed = parsePageQuantity(String(value ?? '')) || parsePageQuantity(`${name} ${value ?? ''}`);
  return {
    name,
    amountValue: parsed?.value ?? null,
    amountUnit: parsed?.unit || '',
    basis,
    confidence: parsed ? 1 : null,
  };
}

function jsonLdIngredients(product: RawRecord | null | undefined): ImportedIngredient[] {
  if (!product) return [];
  const basis = pageText(product.servingSize || product.doseSchedule || 'per serving');
  const candidates: unknown[] = [];
  for (const field of ['activeIngredient', 'activeIngredients', 'ingredient', 'ingredients', 'hasPart']) {
    const value = product[field];
    if (Array.isArray(value)) candidates.push(...value);
    else if (value != null) candidates.push(value);
  }
  const additional = Array.isArray(product.additionalProperty)
    ? product.additionalProperty : product.additionalProperty ? [product.additionalProperty] : [];
  candidates.push(...additional);
  return candidates.flatMap(candidate => {
    if (typeof candidate === 'string' && /[;,]/u.test(candidate)) {
      return candidate.split(/\s*[;]\s*/u)
        .map(value => structuredIngredient(value, basis))
        .filter(ingredient => ingredient !== null);
    }
    const ingredient = structuredIngredient(candidate, basis);
    return ingredient ? [ingredient] : [];
  });
}

function servingFromText(text: string): ImportServingSize {
  const match = pageText(text).match(/(?:per|in|ve|v|na)\s*(\d+(?:[.,]\d+)?)\s*(softgels?|capsules?|caps?|kapsl\p{L}*|tablets?|tablet\p{L}*|drops?|kapek|ml|mL|scoops?|odměr\p{L}*)/iu);
  if (!match) return { value: null, unit: '' };
  const rawUnit = match[2]!.toLowerCase();
  const unit = /softgel|caps|kapsl/.test(rawUnit) ? 'capsule'
    : /tablet/.test(rawUnit) ? 'tablet'
      : /drop|kapek/.test(rawUnit) ? 'drop'
        : /scoop|odměr/.test(rawUnit) ? 'scoop'
          : /ml/.test(rawUnit) ? 'mL' : '';
  return { value: Number(match[1]!.replace(',', '.')), unit };
}

function supplementTableScore(table: Element) {
  const header = pageText(Array.from(table.querySelectorAll('thead th, tr:first-child th'))
    .map(cell => cell.textContent || '').join(' '));
  let context = '';
  let parent = table.parentElement;
  for (let depth = 0; parent && depth < 4; depth++, parent = parent.parentElement) {
    context += ` ${parent.id || ''} ${parent.className || ''}`;
  }
  let score = 0;
  if (/(?:supplement facts?|drug facts?|active|aktivn|účinn|složen|zložen|composition|ingredient|nutritional)/iu.test(header)) score += 10;
  if (/(?:supplement[-_ ]?facts?|drug[-_ ]?facts?)/iu.test(context)) score += 8;
  if (/(?:amount|quantity|množstv|per serving|ve\s*\d+|v\s*\d+)/iu.test(header)) score += 4;
  if (/(?:measured|naměř|deklarov|laborat|result|výsledek)/iu.test(header)) score -= 18;
  const rows = Array.from(table.querySelectorAll('tbody tr, tr'));
  let quantityRows = 0;
  let comparisonRows = 0;
  for (const row of rows) {
    const quantities = Array.from(row.querySelectorAll('th, td')).slice(1)
      .map(cell => parsePageQuantity(cell.textContent || ''))
      .filter(isCredibleIngredientQuantity);
    if (quantities.length) quantityRows++;
    if (quantities.filter(quantity => quantity.unit !== '%').length >= 2) comparisonRows++;
  }
  if (quantityRows >= 2) score += 12;
  else if (quantityRows === 1) score += 3;
  if (comparisonRows) score -= 12;
  return score;
}

function textAfterPageLabel(document: Document, labelPattern: RegExp) {
  const labels = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,strong,b'));
  const label = labels.find(element => labelPattern.test(
    pageText(element.textContent || '').replace(/[:\s]+$/u, ''),
  ));
  if (!label) return '';
  const inlineContainer = label.closest('p, li');
  const labelledContainer = label.parentElement?.closest('[class*="dosage"], [id*="dosage"], [class*="direction"], [id*="direction"]');
  const source = inlineContainer || labelledContainer || label.nextElementSibling || label.parentElement;
  if (!source) return '';
  const fullText = pageText(source.textContent || '');
  const labelText = pageText(label.textContent || '');
  return pageText(fullText.startsWith(labelText) ? fullText.slice(labelText.length) : fullText)
    .replace(/^[:\-–—]\s*/u, '')
    .slice(0, 1200);
}

/**
 * Put likely label facts before navigation and marketing copy for the AI
 * fallback. Quantities are a language-neutral signal, and original text is
 * preserved so names and directions can remain in the source script.
 */
function prioritizedPageEvidence(document: Document, title: string, bodyText: string) {
  const snippets: string[] = [];
  const seen = new Set();
  let length = 0;
  // Tables compactly preserve labels, measured values, limits, and assay
  // outcomes. Give every row to the semantic classifier; numeric shape alone
  // must not decide that a row is an active ingredient.
  for (const element of document.querySelectorAll('tr')) {
    const snippet = pageText(Array.from(element.querySelectorAll(':scope > th, :scope > td'))
      .map(cell => cell.textContent || '').join(' | '));
    if (!snippet || snippet.length > 1600 || seen.has(snippet)) continue;
    seen.add(snippet);
    snippets.push(snippet);
    length += snippet.length;
    if (length >= 12000) break;
  }
  for (const element of document.querySelectorAll('p, li, dt, dd')) {
    const snippet = pageText(element.textContent || '');
    if (!snippet || snippet.length > 1600 || !PAGE_QUANTITY_RE.test(snippet) || seen.has(snippet)) continue;
    seen.add(snippet);
    snippets.push(snippet);
    length += snippet.length;
    if (length >= 16000) break;
  }
  return [title, ...snippets, bodyText].filter(Boolean).join('\n');
}

/**
 * Extract verified facts directly from product-page markup. This avoids asking
 * a model to recreate clean ingredient tables as JSON and gives the AI path a
 * deterministic fallback when a storefront already publishes structured data.
 */
export function extractSupplementPageFacts(html: unknown, Parser = globalThis.DOMParser): SupplementPageExtraction {
  if (typeof html !== 'string' || !html.trim() || typeof Parser !== 'function') {
    return { facts: {}, deterministicFields: [], evidenceText: '' };
  }
  const document = new Parser().parseFromString(html, 'text/html');
  const product = jsonLdProduct(document);
  const heading = document.querySelector('h1');
  const cleanHeading = (heading?.cloneNode(true) || null) as Element | null;
  if (cleanHeading) {
    cleanHeading.querySelectorAll('.product-appendix, .appendix').forEach(element => element.remove());
  }
  const title = pageText(cleanHeading?.textContent || '')
    || pageText(product?.name)
    || pageText(document.querySelector('meta[property="og:title"]')?.getAttribute('content') || '').split(/\s+[|–—]\s+/u)[0]
    || pageText(document.title).split(/\s+[|–—]\s+/u)[0]!;
  const brand = structuredBrand(product?.brand || product?.manufacturer) || pageText(
    document.querySelector('[itemprop="brand"] [itemprop="name"]')?.getAttribute('content')
      || document.querySelector('meta[itemprop="brand"]')?.getAttribute('content')
      || '',
  );
  const tables = Array.from(document.querySelectorAll('table'))
    .map(table => ({ table, score: supplementTableScore(table) }));
  // Ambiguous quantity tables remain AI evidence. Applying them directly as
  // ingredients would confuse certificates, contaminants, and package specs
  // with intentionally formulated actives.
  const selectedTables = tables.filter(candidate => candidate.score >= 16).map(candidate => candidate.table);
  const ingredients = jsonLdIngredients(product);
  const seen = new Set(ingredients.map(ingredient => supplementImportIngredientKey(ingredient.name)));
  let servingSize: ImportServingSize = { value: null, unit: '' };
  for (const selectedTable of selectedTables) {
    const headerCells = Array.from(selectedTable.querySelectorAll('thead th, tr:first-child th'));
    const basis = pageText(headerCells[0]?.textContent || '') || 'per serving';
    const tableServing = servingFromText(basis);
    if (servingSize.value == null && tableServing.value != null) servingSize = tableServing;
    const rows = selectedTable.querySelectorAll('tbody tr').length
      ? Array.from(selectedTable.querySelectorAll('tbody tr'))
      : Array.from(selectedTable.querySelectorAll('tr')).slice(1);
    for (const row of rows) {
      const cells = Array.from(row.querySelectorAll('th, td'));
      let name = pageText(cells[0]?.textContent || '');
      if (!name) continue;
      let amount = cells.slice(1)
        .map(cell => parsePageQuantity(cell.textContent || ''))
        .find(isCredibleIngredientQuantity);
      if (!amount) {
        const inline = ingredientFromText(name, basis);
        if (inline?.amountValue != null) {
          name = inline.name;
          amount = {
            value: inline.amountValue,
            unit: inline.amountUnit,
          };
        }
      }
      const key = supplementImportIngredientKey(name);
      if (!amount || !key || seen.has(key)) continue;
      seen.add(key);
      ingredients.push({
        name,
        amountValue: amount.value,
        amountUnit: amount.unit,
        basis,
        confidence: 1,
      });
    }
  }
  const definitionPairs = Array.from(document.querySelectorAll(
    '[class*="ingredient"] dt, [id*="ingredient"] dt, [class*="supplement"] dt, [id*="supplement"] dt, [class*="drug-facts"] dt, [id*="drug-facts"] dt',
  ));
  for (const term of definitionPairs) {
    const value = term.nextElementSibling;
    if (!value || value.tagName.toLowerCase() !== 'dd') continue;
    const ingredient = ingredientFromText(`${pageText(term.textContent || '')} ${pageText(value.textContent || '')}`);
    const key = supplementImportIngredientKey(ingredient?.name);
    if (!ingredient || !key || seen.has(key)) continue;
    seen.add(key);
    ingredients.push(ingredient);
  }
  const labelledItems = Array.from(document.querySelectorAll(
    '[class*="ingredient"] li, [id*="ingredient"] li, [class*="supplement-facts"] li, [id*="supplement-facts"] li, [class*="drug-facts"] li, [id*="drug-facts"] li',
  ));
  for (const item of labelledItems) {
    const ingredient = ingredientFromText(item.textContent || '');
    const key = supplementImportIngredientKey(ingredient?.name);
    if (!ingredient || !key || seen.has(key)) continue;
    seen.add(key);
    ingredients.push(ingredient);
  }
  if (servingSize.value == null && product?.servingSize) servingSize = servingFromText(String(product.servingSize));
  const labelDirections = textAfterPageLabel(
    document,
    /^(?:recommended (?:use|dosage)|directions|suggested use|doporučen[ée] dávkování|dávkování|odporúčané dávkovanie)$/iu,
  );
  const warning = textAfterPageLabel(document, /^(?:warning|warnings|upozornění|upozornenie)$/iu);
  const bodyText = pageText(document.body?.textContent || '');
  const type = /(?:doplněk stravy|výživový doplnok|dietary supplement|supplement facts)/iu.test(bodyText)
    ? 'supplement'
    : /(?:drug facts|prescription only|léčivý přípravek|liek)/iu.test(bodyText) ? 'medication' : '';
  const facts: PageFacts = {
    product: title,
    brand,
    type,
    dosageForm: pageText(product?.dosageForm) || servingSize.unit,
    servingSize,
    labelDirections,
    ingredients,
    inactiveIngredients: [],
    qualityTests: [],
    warnings: warning ? [warning] : [],
    confidence: ingredients.some(ingredient => ingredient.amountValue != null) ? 1 : null,
  };
  const deterministicFields = IMPORT_FACT_FIELDS.filter(field => {
    const value = facts[field];
    if (field === 'ingredients') return ingredients.some(ingredient => ingredient.amountValue != null);
    return field === 'servingSize'
      ? (value as { value?: unknown; unit?: unknown } | null | undefined)?.value != null || !!(value as { unit?: unknown } | null | undefined)?.unit
      : !!value && (!Array.isArray(value) || value.length > 0);
  });
  return { facts, deterministicFields, evidenceText: prioritizedPageEvidence(document, title, bodyText) };
}

/**
 * Accepts both the old extraction shape and the v2 strict schema.
 */
export function normalizeSupplementImportDraft(parsed: unknown, source: SourceView = {}): SupplementImportResult {
  if (!parsed || typeof parsed !== 'object') throw new Error('Extraction did not return an object');
  const input = parsed as RawRecord;
  const importSource = normalizeSource(source);
  const rawIngredients = (Array.isArray(input.ingredients)
    ? input.ingredients
    : Array.isArray(parsed) ? parsed : []) as unknown[];
  const inactiveIngredients = ((Array.isArray(input.inactiveIngredients) ? input.inactiveIngredients : []) as unknown[])
    .map(normalizeInactiveIngredient).filter(Boolean) as string[];
  const qualityTests = ((Array.isArray(input.qualityTests) ? input.qualityTests : []) as unknown[])
    .map(raw => normalizeQualityTest(raw, importSource.kind)).filter(Boolean) as ImportedQualityTest[];
  const nonActiveKeys = new Set([
    ...inactiveIngredients.map(supplementImportIngredientKey),
  ]);
  const ingredients = rawIngredients.map(raw => normalizeIngredient(raw, importSource.kind)).filter(ingredient =>
    ingredient && !nonActiveKeys.has(supplementImportIngredientKey(ingredient.name))
  ) as NormalizedImportedIngredient[];
  const serving = (input.servingSize && typeof input.servingSize === 'object'
    ? input.servingSize : {}) as RawRecord;
  const servingValue = toFiniteNumber(serving.value ?? serving.quantity);
  const draft: SupplementImportDraft = {
    product: cleanString(input.product || input.name),
    genericName: cleanString(input.genericName || input.activeName),
    brand: cleanString(input.brand),
    type: input.type === 'medication' ? 'medication' : input.type === 'supplement' ? 'supplement' : '',
    dosageForm: cleanString(input.dosageForm || input.form),
    route: cleanString(input.route),
    servingSize: {
      value: servingValue,
      unit: normalizeSupplementUnit(serving.unit || serving.form || ''),
    },
    labelDirections: cleanString(input.labelDirections || input.directions || input.dosage),
    ingredients,
    inactiveIngredients: uniqueStrings(inactiveIngredients),
    qualityTests,
    warnings: Array.isArray(input.warnings) ? (input.warnings as unknown[]).map(cleanString).filter(Boolean) : [],
    confidence: cleanConfidence(input.confidence),
    fieldSources: {},
    source: aggregateSource([{ ...importSource, reviewed: false }]),
  };
  for (const field of IMPORT_FACT_FIELDS) {
    const value = draft[field];
    const hasValue = field === 'servingSize'
      ? (value as { value?: unknown; unit?: unknown } | null | undefined)?.value != null || !!(value as { unit?: unknown } | null | undefined)?.unit
      : !!value && (!Array.isArray(value) || value.length > 0);
    if (hasValue) draft.fieldSources[field] = importSource.kind;
  }
  return { draft, issues: collectDraftIssues(draft) };
}

/**
 * Combine independently extracted link/photo evidence. Existing reviewed facts
 * win conflicts, missing values are filled, and distinct ingredients are
 * unioned. Conflicts remain visible for manual resolution instead of one
 * source silently replacing the other.
 */
function copySourceRecords<T extends { sourceKinds: string[] }>(records: T[]) {
  return records.map(record => ({ ...record, sourceKinds: uniqueStrings(record.sourceKinds) }));
}

export function mergeSupplementImportDrafts(current: SupplementImportResult | null | undefined, incoming: SupplementImportResult): SupplementImportResult {
  if (!current?.draft) return incoming;
  const base = current.draft;
  const next = incoming.draft;
  const conflicts: string[] = [];
  const merged: SupplementImportDraft = {
    ...base,
    fieldSources: { ...(base.fieldSources || {}) },
  };
  const labels = {
    product: 'Product name', genericName: 'Generic / active name', brand: 'Brand',
    type: 'Type', dosageForm: 'Form', route: 'Route', labelDirections: 'Label directions',
  };
  for (const field of Object.keys(labels) as Array<keyof typeof labels>) {
    if (!merged[field] && next[field]) {
      merged[field] = next[field];
      merged.fieldSources[field] = next.fieldSources?.[field] || next.source.kind;
    } else if (merged[field] && next[field] && !sameFact(merged[field], next[field])) {
      conflicts.push(`${labels[field]} differs between sources; existing value kept. Confirm it in the form.`);
    }
  }

  merged.servingSize = { ...(base.servingSize || {}) } as ImportServingSize;
  for (const field of ['value', 'unit'] as const) {
    const baseValue = merged.servingSize[field];
    const nextValue = next.servingSize?.[field];
    if ((baseValue == null || baseValue === '') && nextValue != null && nextValue !== '') {
      (merged.servingSize as unknown as Record<string, unknown>)[field] = nextValue;
      merged.fieldSources.servingSize = next.fieldSources?.servingSize || next.source.kind;
    } else if (baseValue != null && baseValue !== '' && nextValue != null && nextValue !== '' && !sameFact(baseValue, nextValue)) {
      conflicts.push(`Serving size differs between sources; existing value kept. Confirm it in the form.`);
    }
  }

  merged.ingredients = copySourceRecords(base.ingredients || []);
  const ingredientPositions = new Map(merged.ingredients.map((ingredient, index) => [
    supplementImportIngredientKey(ingredient.name), index,
  ]));
  for (const incomingIngredient of next.ingredients || []) {
    const key = supplementImportIngredientKey(incomingIngredient.name);
    const position = ingredientPositions.get(key);
    if (position == null) {
      ingredientPositions.set(key, merged.ingredients.length);
      merged.ingredients.push({ ...incomingIngredient });
      continue;
    }
    const existing = merged.ingredients[position]!;
    const nextAmount = ingredientAmountLabel(incomingIngredient);
    const existingAmount = ingredientAmountLabel(existing);
    const mergedIngredient = {
      ...existing,
      sourceKinds: uniqueStrings([
        ...(existing.sourceKinds || []),
        ...(incomingIngredient.sourceKinds || []),
      ]),
    };
    if (existing.amountValue == null && incomingIngredient.amountValue != null) {
      mergedIngredient.amountValue = incomingIngredient.amountValue;
      mergedIngredient.amountUnit = incomingIngredient.amountUnit;
      mergedIngredient.amount = incomingIngredient.amount;
    } else if (existing.amountValue === incomingIngredient.amountValue
        && !existing.amountUnit && incomingIngredient.amountUnit) {
      mergedIngredient.amountUnit = incomingIngredient.amountUnit;
      mergedIngredient.amount = formatSupplementAmount(existing.amountValue, incomingIngredient.amountUnit);
    } else if (!existing.amount && incomingIngredient.amount) {
      mergedIngredient.amount = incomingIngredient.amount;
    } else if (existingAmount !== 'amount not found' && nextAmount !== 'amount not found' && !sameFact(existingAmount, nextAmount)) {
      conflicts.push(`${existing.name} amount differs (${existingAmount} vs ${nextAmount}); existing value kept. Confirm it in the form.`);
    }
    if (!mergedIngredient.basis && incomingIngredient.basis) mergedIngredient.basis = incomingIngredient.basis;
    if (mergedIngredient.confidence == null && incomingIngredient.confidence != null) {
      mergedIngredient.confidence = incomingIngredient.confidence;
    }
    merged.ingredients[position] = mergedIngredient;
  }
  if (merged.ingredients.length) {
    merged.fieldSources.ingredients = uniqueStrings(merged.ingredients.flatMap(ingredient => ingredient.sourceKinds)).join(' + ');
  }

  merged.inactiveIngredients = uniqueStrings([
    ...(base.inactiveIngredients || []),
    ...(next.inactiveIngredients || []),
  ]);
  if (merged.inactiveIngredients.length) {
    merged.fieldSources.inactiveIngredients = uniqueStrings([
      base.fieldSources?.inactiveIngredients,
      next.fieldSources?.inactiveIngredients,
    ]).join(' + ');
  }

  merged.qualityTests = copySourceRecords(base.qualityTests || []);
  const qualityPositions = new Map(merged.qualityTests.map((test, index) => [qualityTestKey(test), index]));
  for (const incomingTest of next.qualityTests || []) {
    const key = qualityTestKey(incomingTest);
    const position = qualityPositions.get(key);
    if (position == null) {
      qualityPositions.set(key, merged.qualityTests.length);
      merged.qualityTests.push({ ...incomingTest });
      continue;
    }
    const existing = merged.qualityTests[position]!;
    const existingResult = cleanString(existing.resultText);
    const incomingResult = cleanString(incomingTest.resultText);
    const resultConflict = Boolean(existingResult && incomingResult && existingResult !== incomingResult);
    if (resultConflict) {
      conflicts.push(`${incomingTest.analyte} laboratory result differs between sources; existing value kept. Confirm it in the form.`);
    }
    const resultFields = new Set(['resultText', 'value', 'unit', 'comparator', 'status']);
    const mergedTest = { ...existing } as Record<string, unknown>;
    for (const [field, val] of Object.entries(incomingTest)) {
      if (field === 'sourceKinds' || val == null || val === '') continue;
      if (resultConflict && resultFields.has(field)) continue;
      const currentVal = mergedTest[field];
      const currentMissing = currentVal == null || currentVal === '' || (field === 'status' && currentVal === 'unknown');
      if (currentMissing || (!existingResult && resultFields.has(field))) {
        mergedTest[field] = val;
      }
    }
    mergedTest.sourceKinds = uniqueStrings([...(existing.sourceKinds || []), ...(incomingTest.sourceKinds || [])]);
    merged.qualityTests[position] = mergedTest as unknown as ImportedQualityTest;
  }
  if (merged.qualityTests.length) {
    merged.fieldSources.qualityTests = uniqueStrings(merged.qualityTests.flatMap(test => test.sourceKinds)).join(' + ');
  }

  merged.warnings = uniqueStrings([...(base.warnings || []), ...(next.warnings || [])]);
  merged.confidence = Math.max(Number(base.confidence) || 0, Number(next.confidence) || 0) || null;
  const evidence = mergeEvidence([...draftEvidence(base), ...draftEvidence(next)]);
  merged.source = aggregateSource(evidence);
  return {
    draft: merged,
    issues: uniqueStrings([...collectDraftIssues(merged), ...conflicts]),
  };
}

export function parseSupplementImportJson(text: unknown): unknown {
  if (typeof text !== 'string') throw new Error('Extraction returned no text');
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1];
  const source = (fenced || text).trim().replace(/^\uFEFF/, '');
  const objectStart = source.indexOf('{');
  const arrayStart = source.indexOf('[');
  const start = objectStart < 0 ? arrayStart : arrayStart < 0 ? objectStart : Math.min(objectStart, arrayStart);
  const objectEnd = source.lastIndexOf('}');
  const arrayEnd = source.lastIndexOf(']');
  const end = Math.max(objectEnd, arrayEnd);
  const candidate = start >= 0 && end >= start ? source.slice(start, end + 1) : '';
  if (!candidate) throw new Error('Extraction returned invalid JSON');
  try {
    return JSON.parse(candidate);
  } catch {
    // Small local models commonly emit smart quotes or trailing commas even
    // when instructed to return JSON. Repair only these unambiguous syntax
    // defects; semantic uncertainty still belongs in the review draft.
    const repaired = candidate
      .replace(/[“”]/g, '"')
      .replace(/,\s*([}\]])/g, '$1');
    try { return JSON.parse(repaired); }
    catch { throw new Error('Extraction returned invalid JSON'); }
  }
}

export const SUPPLEMENT_EXTRACTION_SCHEMA_PROMPT = `Return ONLY one JSON object using this schema:
{"product":"","genericName":"","brand":"","type":"supplement|medication|null","dosageForm":"capsule/tablet/liquid/etc or null","route":"oral/topical/inhaled/injection/etc or null","servingSize":{"value":null,"unit":"capsule/tablet/mL/etc"},"labelDirections":"verbatim label meaning, concise","ingredients":[{"name":"formulated active ingredient only","amountValue":null,"amountUnit":"mg/mcg/g/mL/IU/CFU/%/mmol/mEq/units or source unit","basis":"per serving","confidence":0.0}],"inactiveIngredients":["excipient, filler, coating, capsule material, flavor, color, sweetener, or other non-active ingredient"],"qualityTests":[{"category":"contaminant|potency|microbiology|identity|other","analyte":"tested substance or organism exactly as shown","canonicalAnalyte":"language-independent canonical name for grouping, e.g. lead, cadmium, mercury, arsenic, or the original name if unknown","resultText":"exact reported result such as ND, NQ, < 0.01, 98 mg, negative, or pass","comparator":"<|<=|>|>=|=|ND|NQ or empty","value":null,"unit":"reported measurement unit or empty","basis":"per capsule, per serving, mg/kg, CFU/g, matrix, or empty","declaredText":"label claim if this is a potency comparison","limitText":"specification or regulatory limit if explicitly shown","method":"test method if shown","status":"pass|fail|not-detected|not-quantified|negative|reported|unknown","confidence":0.0}],"warnings":[],"confidence":0.0}
Understand the source in its original language and script. Preserve product, brand, ingredient, direction, warning, analyte, and result wording in that script; do not translate names. Extract only facts visible in the supplied source. Never invent a personal dose or schedule. Keep product label directions separate from personal use.
Classification is mandatory: ingredients contains only substances deliberately formulated as active dietary or medicinal ingredients. Put excipients and other non-active formulation substances in inactiveIngredients. Put every certificate-of-analysis or laboratory result—including potency verification, heavy metals, contaminants, microbes, allergens, identity/purity tests, ND/NQ values, and pass/fail results—only in qualityTests, never in ingredients. A tested analyte is not evidence that it was intentionally added. Exclude product metadata such as barcodes/EAN/GTIN/SKU, package count, price, stock, and expiry dates from all three lists. Ignore names, prescription numbers, pharmacy details, addresses and other patient-identifying text. Use null when a fact is not present.`;
