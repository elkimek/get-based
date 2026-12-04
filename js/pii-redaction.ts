// pii-redaction.ts — deterministic local redaction of lab-report text.
//
// Every replacement is derived from a keyed digest of the original value, so a
// value maps to the same replacement on every page and model pass of one
// report. The caller owns its temporary key. Patients use fictional names;
// dates of birth keep their real year; labels are never treated as values.

import { createPseudonymDigest } from './pii-pseudonym.js';
import type { PseudonymFn } from './pii-pseudonym.js';

export interface RedactionContext {
  /** Report-local secret, or a lazy getter. Same key → same replacements. */
  readonly key: string | (() => string);
  /** Profile display name; used as a patient-name hint only when it looks like a full name. */
  readonly profileName?: string | null | undefined;
  /** Profile date of birth (YYYY-MM-DD); every occurrence in the report is treated as the DOB. */
  readonly profileDob?: string | null | undefined;
  readonly profileSex?: string | null | undefined;
  /** Captured once when a report needs multiple local-model passes. */
  readonly patientName?: string | undefined;
  /** Replacements an earlier pass already produced; kept verbatim so a second pass cannot re-replace them. */
  readonly preserve?: Iterable<string> | undefined;
}

export interface RedactionResult { readonly text: string; readonly replacements: number; readonly produced: readonly string[]; }

export const PATIENT_PLACEHOLDER = 'John Doe';

export function detectSexFromPDF(text: string) {
  if (/(?:^|[^\p{L}])(?:pohlav(?:[ií]|ie)|sex|gender|geschlecht|sexe|p[łl]e[ćc]|geslacht|sexo)[\s:]+(?:ž|z|žena|zena|female|f|weiblich|w|f[ée]minin|kobieta|vrouw|femenino|mujer)(?=$|[\s,.;:)])/imu.test(text)) return 'female';
  if (/(?:^|[^\p{L}])(?:pohlav(?:[ií]|ie)|sex|gender|geschlecht|sexe|p[łl]e[ćc]|geslacht|sexo)[\s:]+(?:m|muž|muz|male|m[äa]nnlich|masculin|m[ęe][żz]czyzna|man|masculino|hombre)(?=$|[\s,.;:)])/imu.test(text)) return 'male';
  if (/\b\d{2}(5[1-9]|6[0-2])\d{2}\/\d{3,4}\b/.test(text)) return 'female';
  return null;
}

/** Specific label vocabulary supplies a hint; shared or mixed labels remain ambiguous. */
export function reportLanguageHint(input: string): 'cs' | 'sk' | null {
  const label = (source: string) => new RegExp(`(?:^|[^\\p{L}])(?:${source})[ \\t]*:|(?:^|\\t| {2,})(?:${source})(?=[ \\t]+[\\p{L}\\d])`, 'imu').test(input);
  const czech = label(String.raw`jm[ée]no(?:[ \t]+(?:a[ \t]+p[řr][íi]jmen[íi]|pacienta))?|p[řr][íi]jmen[íi](?:[ \t]+a[ \t]+jm[ée]no)?|pohlav[ií]|(?:datum[ \t]+)?narozen[ií]|lékař|(?:datum[ \t]+)?odběr(?:u)?`);
  const slovak = label(String.raw`meno(?:[ \t]+(?:a[ \t]+priezvisko|pacienta))?|priezvisko(?:[ \t]+a[ \t]+meno)?|pohlavie|(?:d[áa]tum[ \t]+)?naroden(?:ia|ie)|lekár|dátum(?:[ \t]+odberu)?`);
  return czech === slovak ? null : czech ? 'cs' : 'sk';
}

const PATIENT_NAMES = {
  cs: { male: ['Jan Novák', 'Petr Svoboda'], female: ['Jana Nováková', 'Marie Svobodová'] },
  sk: { male: ['Peter Horváth', 'Ján Novák'], female: ['Petra Horváthová', 'Jana Nováková'] },
  en: { male: ['John Doe', 'Richard Roe'], female: ['Jane Doe', 'Mary Roe'] },
} as const;
const ANONYMOUS_PATIENT = { cs: 'Anonymní pacient', sk: 'Anonymný pacient', en: 'Anonymous patient' } as const;

/** Familiar fictional names, chosen once per report without inferring sex from a name. */
export function patientPseudonym(input: string, profileSex?: string | null, profileName?: string | null) {
  const language = reportLanguageHint(input) ?? 'en';
  const female = (detectSexFromPDF(input) || profileSex) === 'female';
  const names = PATIENT_NAMES[language][female ? 'female' : 'male'];
  const normalize = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const original = normalize(`${input}\n${profileName || ''}`);
  const components: string[] = [];
  for (const match of input.matchAll(PATIENT_LABEL_RE)) {
    const slice = labeledValueSlice(input, match.index! + match[0].length, true);
    if (!slice) continue;
    const person = parsePersonName(segmentValue(slice.rest), { allowLowercase: true });
    if (person) components.push(...[person.first, person.last, person.middle].flatMap(part => part.split(/\s+/)).map(normalize).filter(part => part.length >= 3));
  }
  // Separately labeled first/surnames are independently checked after the local
  // model. A fictional alias must not reintroduce one of those original values.
  const safe = (name: string) => {
    const candidate = normalize(name);
    return !original.includes(candidate) && !components.some(part => candidate.includes(part));
  };
  const fallback = ANONYMOUS_PATIENT[language];
  return names.find(safe) ?? (safe(fallback) ? fallback : '[——]');
}

interface Person { first: string; last: string; middle: string; raw: string; }
interface ParsedDate { y: number; m: number; d: number; }

const L = '\\p{L}';
const NOT_WORD_BEFORE = '(?<![\\p{L}\\p{N}])';
const NOT_WORD_AFTER = '(?![\\p{L}\\p{N}])';
const NAME_TOKEN_RE = /^[\p{L}][\p{L}'’.-]*,?$/u;
const TITLE_RE = /^(?:dr|mudr|mddr|md|m\.d|do|mr|mrs|ms|miss|ing|bc|mgr|phd|prof|np|pa|pa-c|dnp|rn|fnp|fnp-c)\.?,?$/i;
// Words that are report vocabulary, never parts of a person's name.
const NON_NAME_WORDS = new Set([
  'patient', 'report', 'details', 'detail', 'specimen', 'physician', 'doctor', 'provider', 'ordering', 'referring',
  'date', 'dob', 'birth', 'sex', 'male', 'female', 'age', 'account', 'number', 'id', 'phone', 'fax', 'address',
  'collected', 'received', 'reported', 'entered', 'final', 'result', 'results', 'flag', 'units', 'unit', 'reference',
  'interval', 'range', 'test', 'tests', 'lab', 'labs', 'page', 'name', 'status', 'npi', 'clinical', 'info', 'information',
  'fasting', 'yes', 'no', 'not', 'the', 'and', 'for', 'of', 'mrn', 'acct', 'control', 'requisition', 'accession',
  'default', 'profile', 'service', 'center', 'centre', 'copy', 'portal', 'summary', 'history', 'instructions', 'education',
  'demographics', 'identification', 'signature', 'consent', 'location', 'value', 'values', 'type', 'source', 'comments', 'notes',
  'unknown', 'none', 'n/a', 'provided', 'available', 'redacted', 'anonymous', 'withheld', 'on', 'file', 'is', 'to', 'be',
  'pohlaví', 'pohlavi', 'věk', 'vek', 'datum', 'narození', 'narozeni', 'adresa', 'lékař', 'lekar', 'pacient', 'pacientka', 'jméno', 'jmeno', 'příjmení', 'prijmeni',
  'meno', 'priezvisko', 'pohlavie', 'dátum', 'narodenia', 'narodenie', 'lekár', 'bydlisko', 'pacienta',
  'geburtsdatum', 'patientenname', 'vorname', 'nachname', 'familienname', 'arzt', 'ärztin', 'einsender', 'anschrift', 'wohnort', 'geschlecht',
  'naissance', 'nom', 'prénom', 'prenom', 'médecin', 'medecin', 'docteur', 'adresse', 'sexe',
  'urodzenia', 'imię', 'imie', 'nazwisko', 'pacjent', 'pacjentka', 'lekarz', 'adres', 'pesel', 'płeć', 'plec',
  'geboortedatum', 'achternaam', 'voornaam', 'naam', 'patiënt', 'arts', 'huisarts', 'bsn', 'geslacht',
  'nacimiento', 'nombre', 'apellidos', 'paciente', 'médico', 'medico', 'dirección', 'direccion', 'sexo',
]);
// Real first names that are also common report words: replaced only inside full-name forms, never standalone.
const STANDALONE_DENY = new Set([
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'will', 'mark', 'iron', 'bill',
]);
// Profile names that are labels ("Synthetic EMF profile", "My labs") rather than a person.
const PROFILE_LABEL_WORDS = new Set([
  'profile', 'profiles', 'synthetic', 'demo', 'sample', 'example', 'default', 'main', 'primary', 'personal', 'family',
  'my', 'me', 'mine', 'our', 'self', 'kid', 'kids', 'child', 'baby', 'mom', 'dad', 'wife', 'husband', 'partner', 'unrelated', 'keep',
]);
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const US_STATES = 'AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|PR';
const STREET_SUFFIX = 'Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Drive|Dr|Lane|Ln|Court|Ct|Way|Parkway|Pkwy|Place|Pl|Circle|Cir|Highway|Hwy|Terrace|Ter|Trail|Trl|Square|Sq|Loop|Pike|Plaza|Plz';
const UNIT_KEYWORDS = /(?<![A-Za-z])(mmol|[µμu]mol|[µμu]kat|g\/l|mg\/l|ng\/l|[µμu]g|mU\/l|pmol|nmol|ml\/s|fL|pg|×10|10\^|u\/l|iu\/l|sec|s\/1|mg\/dL|ng\/dL|ng\/mL|mIU\/mL|mEq\/L|mcg|cells\/uL|thou\/uL|mill\/uL|x10E\d)\b|%/i;
const NEXT_LABEL_RE = /\s{2,}|\t|\s+(?:DOB|D\.O\.B|Date|Sex|Gender|Age|Phone|Tel|Fax|Email|Patient|Account|Acct|Specimen|Accession|Control|MRN|ID|NPI|NHS|BSN|PESEL|Address|Physician|Ordering|Referring|Doctor|Provider|Collected|Received|Reported|Pohlav(?:[ií]|ie)|V[ěe]k|D[áa]tum|Adresa|Bydlisko|Rodn[ée]|L[ée]k[áa][řr]|Jm[ée]no|P[řr][íi]jmen[íi]|Meno|Priezvisko|Pacientka|Geburtsdatum|Patientenname|Vorname|Nachname|Arzt|[ÄA]rztin|Anschrift|Geschlecht|Nom|Pr[ée]nom|M[ée]decin|Adresse|Sexe|Imi[ęe]|Nazwisko|Lekarz|Adres|Geboortedatum|Achternaam|Voornaam|Naam|Arts|Fecha|Nombre|Apellidos|M[ée]dico|Direcci[óo]n|Sexo)(?!\p{L})[^:\n]{0,20}:/iu;
const COLLECTION_LABEL_RE = /(?:collect|odb[ěe]r|received|reported|report[ \t]+date|specimen[ \t]+date|sample[ \t]+date|drawn|d[áa]tum|date)/i;
const COMPACT_DATE_LABEL_RE = new RegExp(`(?:^|[^\\p{L}])${COLLECTION_LABEL_RE.source}\\p{L}*(?:[ \\t]+(?:date|on|at|odb[ěe]ru))?[ \\t]*:?[ \\t]*$`, 'iu');
const MAX_SPANS = 0xF8FF - 0xE100;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const MONTH_TOKEN_SOURCE = String.raw`(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?`;
const DATE_SOURCE = String.raw`(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}\.\s?\d{1,2}\.\s?\d{4}|\d{1,2}[./-]\d{1,2}[./-]\d{4}|\d{1,2}\.?\s+${MONTH_TOKEN_SOURCE},?\s+\d{4}|${MONTH_TOKEN_SOURCE}\s+\d{1,2},?\s+\d{4})`;
const DOB_LABEL_SOURCE = String.raw`(?:DOB|D\.O\.B\.?|date[ \t]+of[ \t]+birth|birth[ \t]*date|datum[ \t]+narozen[ií]|narozen[ií]?|(?:d[áa]tum[ \t]+)?naroden(?:ia|ie)|nar\.|geburtsdatum|geb\.?[ \t]*datum|date[ \t]+de[ \t]+naissance|data[ \t]+urodzenia|geboortedatum|fecha[ \t]+de[ \t]+nacimiento)`;
const DOB_FIELD_END_RE = new RegExp(`(?:^|[^\\p{L}])${DOB_LABEL_SOURCE}[ \\t]*:?[ \\t]*$`, 'iu');
const PATIENT_LABEL_RE = /(?:^|[^\p{L}])(?:(?:patient|full|legal)[ \t]+name|(?<!(?:physician|doctor|provider|clinician|facility|lab|laboratory|test|company|practice|clinic|hospital|ordering|referring|plan|insurance|file|user)[ \t]+)name|patient|surname|last[ \t]+name|first[ \t]+name|jm[ée]no(?:[ \t]+(?:a[ \t]+p[řr][íi]jmen[íi]|pacienta))?|p[řr][íi]jmen[íi](?:[ \t]+a[ \t]+jm[ée]no)?|meno(?:[ \t]+(?:a[ \t]+priezvisko|pacienta))?|priezvisko(?:[ \t]+a[ \t]+meno)?|pacientka|pacient|patientenname|vorname|nachname|familienname|nom[ \t]+et[ \t]+pr[ée]nom|nom[ \t]+du[ \t]+patient|pr[ée]nom|(?<!(?:test|labo|analyse|m[ée]decin|docteur)[ \t]+)nom|imi[ęe](?:[ \t]+i[ \t]+nazwisko)?|nazwisko(?:[ \t]+i[ \t]+imi[ęe])?|pacjentka|pacjent|achternaam|voornaam|pati[ëe]nt|(?<!(?:test|lab|arts|huisarts)[ \t]+)naam|nombre[ \t]+del[ \t]+paciente|apellidos|paciente|(?<!(?:test|an[áa]lisis|m[ée]dico|doctor)[ \t]+)nombre)[ \t]*:[ \t]*/giu;
const LINE_STARTS_WITH_LABEL_RE = /^\s*(?:[\p{L}][\p{L}\s.'/-]{0,30}:|(?:DOB|D\.O\.B|Date|Sex|Gender|Age|Phone|Tel|Fax|Email|Patient|Account|Acct|Specimen|Accession|Control|MRN|NPI|NHS|BSN|PESEL|Address|Physician|Ordering|Referring|Doctor|Provider|Collected|Received|Reported|Pohlav(?:[ií]|ie)|V[ěe]k|D[áa]tum|Adresa|Bydlisko|Rodn[ée]|L[ée]k[áa][řr]|Jm[ée]no|P[řr][íi]jmen[íi]|Meno|Priezvisko|Pacientka|Geburtsdatum|Patientenname|Vorname|Nachname|Arzt|[ÄA]rztin|Anschrift|Geschlecht|Nom|Pr[ée]nom|M[ée]decin|Adresse|Sexe|Imi[ęe]|Nazwisko|Lekarz|Adres|Geboortedatum|Achternaam|Voornaam|Naam|Arts|Fecha|Nombre|Apellidos|M[ée]dico|Direcci[óo]n|Sexo)(?!\p{L}))/iu;
const ADDRESS_CONTINUATION_RE = new RegExp(
  String.raw`(?:(?:\b\d{3}[ \t]\d{2}\b|\b\d{5}(?:-\d{4})?\b|\b\d{2}-\d{3}\b|\b\d{4}[ \t]?[A-Z]{2}\b|\b[A-Z]{1,2}\d[A-Z\d]?[ \t]\d[A-Z]{2}\b)|,\s*(?:${US_STATES})\b|\b(?:Apt|Apartment|Suite|Ste|Unit|Bldg|Fl|Floor|Czech Republic|Czechia|Slovakia|Germany|Deutschland|France|Poland|Polska|Netherlands|Nederland|Spain|Espa[ñn]a|United Kingdom|UK|USA|United States)\b)`,
  'iu',
);

function labeledValueSlice(source: string, afterLabel: number, allowNextLine: boolean): { start: number; rest: string; wrapped: boolean } | null {
  const lineEnd = source.indexOf('\n', afterLabel);
  const sameLine = source.slice(afterLabel, lineEnd === -1 ? source.length : lineEnd).replace(/\r$/, '');
  if (sameLine.trim()) return { start: afterLabel, rest: sameLine, wrapped: false };
  if (!allowNextLine || lineEnd === -1) return null;
  const nextStart = lineEnd + 1;
  const nextEnd = source.indexOf('\n', nextStart);
  const nextLine = source.slice(nextStart, nextEnd === -1 ? source.length : nextEnd).replace(/\r$/, '');
  if (!nextLine.trim()) return null;
  if (UNIT_KEYWORDS.test(nextLine) || /===\s*Page/i.test(nextLine) || LINE_STARTS_WITH_LABEL_RE.test(nextLine)) return null;
  return { start: nextStart, rest: nextLine, wrapped: true };
}

function escapeRegExp(value: string) { return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

export function parseReportDate(raw: string): ParsedDate | null {
  const value = raw.trim();
  let match = value.match(/^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})$/);
  let y: number, m: number, d: number;
  if (match) { y = +match[1]!; m = +match[3]!; d = +match[4]!; }
  else if ((match = value.match(/^(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})$/))) { d = +match[1]!; m = +match[2]!; y = +match[3]!; }
  else if ((match = value.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/))) {
    const a = +match[1]!, b = +match[2]!;
    y = +match[3]!;
    if (a > 12) { d = a; m = b; } else { m = a; d = b; }
  } else if ((match = value.match(/^(\d{1,2})\.?\s+([A-Za-z]{3})[A-Za-z]*\.?,?\s+(\d{4})$/))) {
    d = +match[1]!;
    m = MONTHS.indexOf(match[2]!.toLowerCase()) + 1;
    y = +match[3]!;
    if (m === 0) return null;
  } else if ((match = value.match(/^([A-Za-z]{3})[A-Za-z]*\.?\s+(\d{1,2}),?\s+(\d{4})$/))) {
    m = MONTHS.indexOf(match[1]!.toLowerCase()) + 1;
    d = +match[2]!; y = +match[3]!;
    if (m === 0) return null;
  } else return null;
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1850 || y > 2200) return null;
  return { y, m, d };
}

/** Renders month/day into the same textual shape as `raw` (separator, order, padding). */
function formatLike(raw: string, date: ParsedDate): string {
  const pad = (n: number, like: string | undefined) => (like && like.length === 2 ? String(n).padStart(2, '0') : String(n));
  let match = raw.match(/^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})$/);
  if (match) return `${date.y}${match[2]}${pad(date.m, match[3])}${match[2]}${pad(date.d, match[4])}`;
  if ((match = raw.match(/^(\d{1,2})(\.\s?)(\d{1,2})\.(\s?)(\d{4})$/))) return `${pad(date.d, match[1])}${match[2]}${pad(date.m, match[3])}.${match[4]}${date.y}`;
  if ((match = raw.match(/^(\d{1,2})([/-])(\d{1,2})[/-](\d{4})$/))) {
    const dayFirst = +match[1]! > 12;
    return dayFirst
      ? `${pad(date.d, match[1])}${match[2]}${pad(date.m, match[3])}${match[2]}${date.y}`
      : `${pad(date.m, match[1])}${match[2]}${pad(date.d, match[3])}${match[2]}${date.y}`;
  }
  if ((match = raw.match(/^(\d{1,2})(\.?)\s+([A-Za-z]{3})([A-Za-z]*)(\.?)(,?)\s+\d{4}$/))) {
    const full = MONTH_NAMES[date.m - 1]!;
    const name = match[4] ? full : full.slice(0, 3);
    const upper = /^[A-Z]+$/.test(match[3]! + match[4]!);
    return `${pad(date.d, match[1])}${match[2]} ${upper ? name.toUpperCase() : name}${match[5]}${match[6]} ${date.y}`;
  }
  if ((match = raw.match(/^([A-Za-z]{3})([A-Za-z]*)(\.?)\s+\d{1,2}(,?)\s+\d{4}$/))) {
    const full = MONTH_NAMES[date.m - 1]!;
    const name = match[2] ? full : full.slice(0, 3);
    const upper = /^[A-Z]+$/.test(match[1]! + match[2]!);
    return `${upper ? name.toUpperCase() : name}${match[3]} ${date.d}${match[4]} ${date.y}`;
  }
  return raw;
}

function dateKey(date: ParsedDate) { return `${date.y}-${date.m}-${date.d}`; }

/** Splits a labeled value at a column gap, tab, or the next "Label:" so neighbouring fields survive. */
function segmentValue(rest: string) {
  const gap = rest.search(NEXT_LABEL_RE);
  return gap === -1 ? rest : rest.slice(0, gap);
}

/** Parses a person name at the start of `value`; returns null when it does not look like one. */
export function parsePersonName(value: string, options: { allowLowercase?: boolean; minTokens?: number } = {}): Person | null {
  const tokens = value.trim().split(/\s+/);
  const kept: string[] = [];
  const raw: string[] = [];
  for (const token of tokens) {
    // Allow multi-part names (e.g. "Maria de la Cruz Garcia", "Smith, Jane Anne Marie").
    if (kept.length >= 8 || !token || token.endsWith(':') || /\d/.test(token)) break;
    if (!NAME_TOKEN_RE.test(token)) break;
    if (TITLE_RE.test(token)) { raw.push(token); continue; }
    if (NON_NAME_WORDS.has(token.replace(/[,.]$/, '').toLowerCase())) break;
    kept.push(token);
    raw.push(token);
  }
  if (kept.length === 0 || kept.length < (options.minTokens ?? 1)) return null;
  // An explicit label also establishes single-token and lowercase names.
  if (!/^\p{Lu}/u.test(kept[0]!) && !options.allowLowercase) return null;
  const clean = (token: string) => token.replace(/[,.]+$/, '');
  const commaIndex = kept.findIndex(token => token.endsWith(','));
  let first = '', last = '', middle = '';
  if (commaIndex >= 0 && commaIndex < kept.length - 1) {
    last = kept.slice(0, commaIndex + 1).map(clean).join(' ');
    first = clean(kept[commaIndex + 1]!);
    middle = kept.slice(commaIndex + 2).map(clean).join(' ');
  } else if (kept.length === 1) {
    last = clean(kept[0]!);
  } else {
    first = clean(kept[0]!);
    last = clean(kept[kept.length - 1]!);
    middle = kept.length > 2 ? kept.slice(1, -1).map(clean).join(' ') : '';
  }
  while (raw.length && TITLE_RE.test(raw[raw.length - 1]!)) raw.pop();
  return { first, last, middle, raw: raw.join(' ').replace(/,$/, '') };
}

function personKey(person: Person) {
  return `${person.last.toLowerCase()}|${(person.first[0] || '').toLowerCase()}`;
}

/** Regex sources (most specific first) for the written forms of one person's name. */
function personForms(person: Person, allowStandaloneFirst: boolean): string[] {
  const forms: string[] = [];
  const word = (value: string) => escapeRegExp(value).replace(/\s+/g, '[ \\t]+');
  // Every middle name in full, any one of them alone, or initials, in any combination up to their count.
  const middles = person.middle ? person.middle.split(/\s+/) : [];
  const midOpt = `(?:[ \\t]+(?:${middles.map(word).join('|')}${middles.length ? '|' : ''}[${L}]\\.?)){0,${Math.max(1, middles.length)}}`;
  const { first, last } = person;
  if (first && last) {
    forms.push(`${word(last)}[ \\t]*,[ \\t]*${word(first)}${midOpt}`);
    forms.push(`${word(first)}${midOpt}[ \\t]+${word(last)}`);
    forms.push(`${word(last)}[ \\t]+${word(first)}`);
  }
  const standalone = (value: string) => value.length >= 3 && !NON_NAME_WORDS.has(value.toLowerCase()) && !STANDALONE_DENY.has(value.toLowerCase());
  if (last && standalone(last)) forms.push(word(last));
  if (allowStandaloneFirst && first && standalone(first)) forms.push(word(first));
  return forms;
}

export function redactReportText(input: string, context: RedactionContext): RedactionResult {
  const patientName = context.patientName ?? patientPseudonym(input, context.profileSex, context.profileName);
  // The key is resolved on the first replacement, so text with nothing to redact
  // never creates a key.
  let keyedDigest: PseudonymFn | null = null;
  const digest: PseudonymFn = (kind, value) => {
    keyedDigest ??= createPseudonymDigest(typeof context.key === 'function' ? context.key() : context.key);
    return keyedDigest(kind, value);
  };
  const spans: string[] = [];
  let text = input;

  // Replaced regions become private-use sentinels so later patterns cannot
  // re-match fake values or the inside of a placeholder.
  const protect = (replacement: string) => {
    if (spans.length >= MAX_SPANS) return replacement;
    spans.push(replacement);
    return `\uE000${String.fromCharCode(0xE100 + spans.length - 1)}\uE001`;
  };
  const code = (kind: string, value: string) => {
    const bytes = digest(kind, value);
    let out = '';
    for (let i = 0; i < 4; i++) out += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length];
    return out;
  };
  const lineAt = (source: string, offset: number) => {
    const start = source.lastIndexOf('\n', offset - 1) + 1;
    const end = source.indexOf('\n', offset);
    return source.slice(start, end === -1 ? source.length : end);
  };
  /** Same characters classes, keyed digits/letters, separators kept. */
  const formatPreserving = (kind: string, value: string) => {
    const normalized = value.replace(/[^\p{L}\p{N}]/gu, '').toUpperCase();
    let bytes = digest(kind, normalized);
    let counter = 0;
    let index = 0;
    const next = () => {
      if (index >= bytes.length) { counter++; bytes = digest(kind, `${normalized}#${counter}`); index = 0; }
      return bytes[index++]!;
    };
    let out = '';
    for (const char of value) {
      if (/\d/.test(char)) out += String(next() % 10);
      else if (/[A-Z]/.test(char)) out += String.fromCharCode(65 + (next() % 26));
      else if (/[a-z]/.test(char)) out += String.fromCharCode(97 + (next() % 26));
      else out += char;
    }
    if (out === value && /\d/.test(value)) {
      out = out.replace(/\d(?!.*\d)/, digit => String((Number(digit) + 1) % 10));
    }
    return out;
  };

  // ── Values an earlier pass produced stay exactly as they are ──
  const preserved = [...new Set(context.preserve ?? [])].filter(value => value.trim().length >= 4).sort((a, b) => b.length - a.length);
  if (preserved.length) {
    text = text.replace(new RegExp(preserved.map(escapeRegExp).join('|'), 'g'), match => protect(match));
  }
  const preservedCount = spans.length;

  // ── Emails ──
  text = text.replace(/\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/g, match =>
    protect(`[EMAIL-${code('email', match.toLowerCase())}]`));

  // ── Detection on the original text (before anything changes) ──
  const dobKeys = new Map<string, string>();
  const registerDob = (parsed: ParsedDate, registerSwapped: boolean) => {
    const canonical = dateKey(parsed);
    if (!dobKeys.has(canonical)) dobKeys.set(canonical, canonical);
    if (registerSwapped && parsed.d <= 12 && parsed.m <= 12 && parsed.d !== parsed.m) {
      const swapped = dateKey({ y: parsed.y, m: parsed.d, d: parsed.m });
      if (!dobKeys.has(swapped)) dobKeys.set(swapped, canonical);
    }
  };
  const profileDob = context.profileDob ? parseReportDate(context.profileDob) : null;
  if (profileDob) registerDob(profileDob, true);
  // Only a recognized date may follow a label onto the next line. The generic
  // fallback remains line-bound so an empty DOB cannot consume a lab result.
  const dobLabeled = new RegExp(`(?:^|[^\\p{L}])${DOB_LABEL_SOURCE}[ \\t]*:?\\s*(${DATE_SOURCE})`, 'giu');
  for (const match of input.matchAll(dobLabeled)) {
    const rawDate = match[1]!;
    const parsed = parseReportDate(rawDate);
    if (parsed) {
      const slashOrDashAmbiguous = /^\d{1,2}[/-]\d{1,2}[/-]\d{4}$/.test(rawDate.trim());
      registerDob(parsed, slashOrDashAmbiguous);
    }
  }

  const patients: Person[] = [];
  const addPatient = (person: Person | null) => { if (person && person.last) patients.push(person); };
  const patientLabel = PATIENT_LABEL_RE;
  const czechSlovakPatientLabel = /(?:^|[^\p{L}])(?:jm[ée]no(?:[ \t]+(?:a[ \t]+p[řr][íi]jmen[íi]|pacienta))?|pacientka|pacient|p[řr][íi]jmen[íi](?:[ \t]+a[ \t]+jm[ée]no)?|meno(?:[ \t]+(?:a[ \t]+priezvisko|pacienta))?|priezvisko(?:[ \t]+a[ \t]+meno)?)[ \t]+(?=\p{Lu})/giu;
  // English labels followed by a space instead of a colon ("Patient Jane Smith"): only at the start of a
  // line or column, and only as a full capitalized name, so headings like "Patient Report" stay.
  const spacedPatientLabel = /(?:^|\n|\t|[ ]{2,})(?:(?:patient|full|legal)\s+name|patient|name)[ \t]+(?=\p{Lu})/giu;
  const labelRuns: Array<{ re: RegExp; options: { allowLowercase?: boolean; minTokens?: number }; allowWrap: boolean }> = [
    { re: patientLabel, options: { allowLowercase: true }, allowWrap: true },
    { re: czechSlovakPatientLabel, options: {}, allowWrap: false },
    { re: spacedPatientLabel, options: { minTokens: 2 }, allowWrap: false },
  ];
  for (const { re, options, allowWrap } of labelRuns) {
    for (const match of input.matchAll(re)) {
      const slice = labeledValueSlice(input, match.index! + match[0].length, allowWrap);
      if (!slice) continue;
      addPatient(parsePersonName(segmentValue(slice.rest), options));
    }
  }
  // Header layouts such as "Doe, Jane  DOB: 01/02/1990  Patient Report".
  const headerName = new RegExp(`(?:^|\\s)([\\p{Lu}][\\p{L}'’-]+(?:[ -][\\p{Lu}][\\p{L}'’-]+)?,\\s*[\\p{Lu}][\\p{L}'’-]+(?:\\s+[\\p{Lu}]\\.?)?)(?=\\s+(?:${DOB_LABEL_SOURCE})\\b)`, 'giu');
  for (const match of input.matchAll(headerName)) addPatient(parsePersonName(match[1]!));
  if (context.profileName) {
    const rawTokens = context.profileName.trim().split(/\s+/);
    const tokens = rawTokens.filter(token => /^[\p{L}][\p{L}'’.-]+$/u.test(token));
    const allUpper = tokens.length > 0 && tokens.every(token => token === token.toUpperCase() && token !== token.toLowerCase());
    const looksLikePerson = tokens.length >= 2 && tokens.length <= 6 && tokens.length === rawTokens.length
      && tokens.every(token => !PROFILE_LABEL_WORDS.has(token.toLowerCase()) && !NON_NAME_WORDS.has(token.toLowerCase())
        && (allUpper || !(token.length <= 5 && token === token.toUpperCase() && token !== token.toLowerCase())));
    if (looksLikePerson) {
      const normalizedName = tokens
        .map(token => token[0]!.toUpperCase() + (allUpper ? token.slice(1).toLowerCase() : token.slice(1)))
        .join(' ');
      addPatient(parsePersonName(normalizedName));
    }
  }

  const physicians: Person[] = [];
  const physicianLabel = /(?:^|[^\p{L}])(?:(?:(?:ordering|referring|attending|treating|primary)[ \t]+)?(?:physician|doctor|provider|clinician)(?:[ \t]+name)?|ordering|referring|l[ée]k[áa][řr]|o[šs]et[řr]uj[íiú]c[íi](?:[ \t]+l[ée]k[áa][řr])?|behandelnder[ \t]+arzt|arzt|[äa]rztin|einsender|m[ée]decin(?:[ \t]+prescripteur)?|docteur|lekarz(?:[ \t]+zlecaj[ąa]cy)?|huisarts|arts|aanvrager|m[ée]dico)(?:[ \t]*:[ \t]*|[ \t]+(?=\p{L}))/giu;
  const physicianOptions = (label: string, rest: string) => ({
    allowLowercase: true,
    minTokens: label.includes(':') || TITLE_RE.test(rest.trim().split(/\s+/)[0] || '') ? 1 : 2,
  });
  for (const match of input.matchAll(physicianLabel)) {
    const slice = labeledValueSlice(input, match.index! + match[0].length, match[0].includes(':'));
    if (!slice) continue;
    const person = parsePersonName(segmentValue(slice.rest), physicianOptions(match[0], slice.rest));
    if (person && person.last) physicians.push(person);
  }

  // ── Addresses (same-line, single-newline wrapped, and up to 2 continuation lines) ──
  const addressLabel = /(?:^|[^\p{L}])(?:address|residence|adresa|bydli[šs]t[ěe]|bydlisko|trval[ée][ \t]+(?:bydli[šs]t[ěe]|bydlisko)|anschrift|wohnort|adresse|adres|direcci[óo]n)(?:[ \t]*:[ \t]*|[ \t]+(?=[\p{L}\d]))/giu;
  const isAddressContinuationLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed || /^\uE000/.test(trimmed)) return false;
    if (UNIT_KEYWORDS.test(trimmed) || /===\s*Page/i.test(trimmed) || LINE_STARTS_WITH_LABEL_RE.test(trimmed)) return false;
    const words = trimmed.split(/\s+/).map(w => w.replace(/[,.]+$/, '').toLowerCase()).filter(Boolean);
    if (words.length > 0 && words.every(w => NON_NAME_WORDS.has(w))) return false;
    return ADDRESS_CONTINUATION_RE.test(trimmed);
  };
  {
    const addressEdits: Array<{ start: number; end: number; value: string }> = [];
    let lastEnd = -1;
    for (const match of text.matchAll(addressLabel)) {
      if (match.index! < lastEnd) continue;
      const afterLabel = match.index! + match[0].length;
      const slice = labeledValueSlice(text, afterLabel, match[0].includes(':'));
      if (!slice) continue;
      const value = segmentValue(slice.rest).trim();
      if (!value || /^\uE000/.test(value) || NON_NAME_WORDS.has(value.toLowerCase())) continue;
      const offsetInRest = slice.rest.indexOf(value);
      const valStart = slice.start + offsetInRest;
      const valEnd = valStart + value.length;
      addressEdits.push({
        start: valStart,
        end: valEnd,
        value: protect(`[ADDRESS-${code('address', value.toLowerCase().replace(/\s+/g, ' '))}]`),
      });
      lastEnd = valEnd;
      // Check up to 2 continuation lines if this value reaches the end of its line.
      if (slice.rest.slice(offsetInRest + value.length).trim() === '') {
        let cursor = text.indexOf('\n', slice.start);
        for (let cont = 0; cont < 2 && cursor !== -1; cont++) {
          const nextStart = cursor + 1;
          const nextEnd = text.indexOf('\n', nextStart);
          const nextLine = text.slice(nextStart, nextEnd === -1 ? text.length : nextEnd).replace(/\r$/, '');
          if (!isAddressContinuationLine(nextLine)) break;
          const trimmed = nextLine.trim();
          const lead = nextLine.indexOf(trimmed);
          addressEdits.push({
            start: nextStart + lead,
            end: nextStart + lead + trimmed.length,
            value: protect(`[ADDRESS-${code('address', trimmed.toLowerCase().replace(/\s+/g, ' '))}]`),
          });
          lastEnd = nextStart + lead + trimmed.length;
          cursor = nextEnd;
        }
      }
    }
    for (const edit of addressEdits.reverse()) text = text.slice(0, edit.start) + edit.value + text.slice(edit.end);
  }
  const street = new RegExp(String.raw`\b\d{1,6}[ \t]+(?:[NSEW]\.?[ \t]+)?(?:[\p{L}0-9'.-]+[ \t]+){0,4}(?:${STREET_SUFFIX})\b\.?(?:[ \t]+(?:NE|NW|SE|SW|N|S|E|W)\b)?(?:,?[ \t]*(?:Apt|Apartment|Suite|Ste|Unit|Bldg|Fl|Floor|#)\.?[ \t]*#?[ \t]*[\p{L}\d-]+)?`, 'giu');
  text = text.replace(street, (match: string, offset: number, whole: string) => {
    const words = match.split(/\s+/).slice(1, -1);
    if (words.some(token => /^\p{Ll}/u.test(token))) return match;
    if (UNIT_KEYWORDS.test(lineAt(whole, offset))) return match;
    return protect(`[ADDRESS-${code('address', match.toLowerCase().replace(/\s+/g, ' '))}]`);
  });
  const cityStateZip = new RegExp(String.raw`(?:\p{Lu}[\p{L}.'-]*[ \t]+){0,3}\p{Lu}[\p{L}.'-]*,?[ \t]+(?:${US_STATES})[ \t]+\d{5}(?:-\d{4})?\b`, 'gu');
  text = text.replace(cityStateZip, match => protect(`[LOCATION-${code('location', match.toLowerCase().replace(/[\s,]+/g, ' '))}]`));
  // European postal + city lines (e.g. "110 00 Praha 1", "10115 Berlin", "00-001 Warszawa", "1012 AB Amsterdam").
  const euPostalLocation = /(?<![\p{L}\p{N}])(?:\d{3}[ \t]\d{2}|\d{2}-\d{3}|\d{4}[ \t]?[A-Z]{2}|\d{5})[ \t]+\p{Lu}[\p{L}'’.-]+(?:[ \t]+(?:\p{Lu}[\p{L}'’.-]+|\d{1,2}))*/gu;
  text = text.replace(euPostalLocation, (match: string, offset: number, whole: string) => {
    const line = lineAt(whole, offset);
    if (UNIT_KEYWORDS.test(line) || /===\s*Page/i.test(line)) return match;
    return protect(`[LOCATION-${code('location', match.toLowerCase().replace(/[\s,]+/g, ' '))}]`);
  });
  text = text.replace(/\b(?:P\.?\s?O\.?\s+Box|POB)\s+\d+\b/gi, match => protect(`[ADDRESS-${code('address', match.toLowerCase())}]`));

  // ── Dates of birth: keep the year, keyed month/day, every occurrence ──
  if (dobKeys.size > 0) {
    text = text.replace(new RegExp(`(?<!\\d)${DATE_SOURCE}(?!\\d)`, 'gi'), (raw: string, offset: number, whole: string) => {
      const parsed = parseReportDate(raw);
      if (!parsed) return raw;
      const canonical = dobKeys.get(dateKey(parsed));
      if (!canonical) return raw;
      const before = whole.slice(whole.lastIndexOf('\n', offset - 1) + 1, offset);
      if (!DOB_FIELD_END_RE.test(before) && COMPACT_DATE_LABEL_RE.test(before)) return raw;
      const bytes = digest('dob', canonical);
      let m = 1 + (bytes[0]! % 12);
      let d = 1 + (bytes[1]! % 28);
      if (m === parsed.m && d === parsed.d) d = (d % 28) + 1;
      return protect(formatLike(raw, { y: parsed.y, m, d }));
    });
  }

  // A label-adjacent birth date in a format the date matcher does not know: redact it rather than leak it.
  text = text.replace(new RegExp(`((?:^|[^\\p{L}])${DOB_LABEL_SOURCE}[ \\t]*:?[ \\t]*)([^\\n]+)`, 'giu'), (match: string, label: string, rest: string) => {
    const value = segmentValue(rest).trim();
    if (!value || /^\uE000/.test(value) || !/\d/.test(value)) return match;
    return label + protect(`[DOB-${code('dob', value.toLowerCase().replace(/\s+/g, ' '))}]`) + rest.slice(rest.indexOf(value) + value.length);
  });

  // Explicit person fields establish identity even for short names such as Li
  // and Bo. Replace those fields before considering names elsewhere in the report.
  const replaceNameFields = (
    re: RegExp,
    options: (label: string, rest: string) => { allowLowercase?: boolean; minTokens?: number },
    replacement: (person: Person) => string,
    allowWrap: (label: string) => boolean,
  ) => {
    const edits: Array<{ start: number; end: number; value: string }> = [];
    for (const match of text.matchAll(re)) {
      const slice = labeledValueSlice(text, match.index! + match[0].length, allowWrap(match[0]));
      if (!slice) continue;
      const person = parsePersonName(segmentValue(slice.rest), options(match[0], slice.rest));
      if (!person) continue;
      const start = slice.rest.indexOf(person.raw);
      if (start < 0) continue;
      edits.push({ start: slice.start + start, end: slice.start + start + person.raw.length, value: protect(replacement(person)) });
    }
    for (const edit of edits.reverse()) text = text.slice(0, edit.start) + edit.value + text.slice(edit.end);
  };
  for (const { re, options, allowWrap } of labelRuns) replaceNameFields(re, () => options, () => patientName, () => allowWrap);
  replaceNameFields(physicianLabel, physicianOptions, person => `[PHYSICIAN-${code('physician', personKey(person))}]`, label => label.includes(':'));

  // A single name component can also be a medical word (White blood cells,
  // Free T4, or the flag Low). Explicit identity fields were handled above;
  // preserve such components on measured result lines, including physician surnames.
  const clinicalName = (match: string, offset: number, whole: string) => {
    if (/[ \t,]/.test(match)) return false;
    const line = lineAt(whole, offset);
    return /\d/.test(line) && UNIT_KEYWORDS.test(line);
  };

  // ── Patient names: full forms elsewhere, standalone forms outside lab rows ──
  const patientForms = [...new Set(patients.flatMap(person => personForms(person, true)))].sort((a, b) => b.length - a.length);
  if (patientForms.length) {
    const re = new RegExp(`${NOT_WORD_BEFORE}(?:${patientForms.join('|')})${NOT_WORD_AFTER}`, 'giu');
    text = text.replace(re, (match: string, offset: number, whole: string) => {
      if (clinicalName(match, offset, whole)) return match;
      return protect(patientName);
    });
  }

  // ── Physicians: one keyed placeholder per person, every written form ──
  const physicianByForm: Array<{ source: string; replacement: string }> = [];
  for (const person of physicians) {
    const replacement = `[PHYSICIAN-${code('physician', personKey(person))}]`;
    for (const source of personForms(person, false)) physicianByForm.push({ source, replacement });
  }
  physicianByForm.sort((a, b) => b.source.length - a.source.length);
  for (const { source, replacement } of physicianByForm) {
    text = text.replace(new RegExp(`${NOT_WORD_BEFORE}${source}${NOT_WORD_AFTER}`, 'giu'), (match: string, offset: number, whole: string) =>
      clinicalName(match, offset, whole) ? match : protect(replacement));
  }

  // ── Czech/Slovak birth numbers: real year kept, keyed rest, female offset kept ──
  const BIRTH_NUMBER = /^(\d{2})(0[1-9]|1[0-2]|5[1-9]|6[0-2])(0[1-9]|[12]\d|3[01])\/(\d{3,4})$/;
  const birthNumber = (match: string) => {
    const [, y, m, , suffix] = match.match(BIRTH_NUMBER)!;
    const bytes = digest('birth-number', match.replace('/', ''));
    const female = Number(m) > 50;
    const month = 1 + (bytes[0]! % 12) + (female ? 50 : 0);
    const day = 1 + (bytes[1]! % 28);
    let tail = '';
    for (let i = 0; i < suffix!.length; i++) tail += String(bytes[2 + i]! % 10);
    return `${y}${String(month).padStart(2, '0')}${String(day).padStart(2, '0')}/${tail}`;
  };
  const idValue = (value: string) => protect(BIRTH_NUMBER.test(value) ? birthNumber(value) : formatPreserving('id', value));

  // ── Labeled identifiers: keyed, format-preserving (same kind for all labels) ──
  const idLabelSource = String.raw`(?:patient[ \t]*(?:id|no\.?|number)|id[ \t]*pacienta|[čc][íi]slo[ \t]*pacienta|account[ \t]*(?:no\.?|number|#)|acct\.?[ \t]*(?:no\.?|#)?|mrn|medical[ \t]*record(?:[ \t]*(?:no\.?|number))?|specimen[ \t]*(?:id|no\.?|number)|accession(?:[ \t]*(?:no\.?|number))?|control[ \t]*(?:id|no\.?|number)|requisition(?:[ \t]*(?:id|no\.?|number))?|member[ \t]*id|subscriber[ \t]*id|group[ \t]*(?:no\.?|number|id)|policy(?:[ \t]*(?:no\.?|number))?|insurance[ \t]*(?:no\.?|number|id)|[čc][íi]slo[ \t]*(?:poji[šs]t[ěe]n[cí]e?|insurance)|poji[šs][tť]ovna|npi|ssn|social[ \t]+security(?:[ \t]+(?:no\.?|number))?|rodn[ée][ \t]*[čc][íi]slo|birth[ \t]*number|r\.[ \t]?[čc]\.|nhs(?:[ \t]*(?:no\.?|number|id|#))?|pesel|bsn|burgerservicenummer|versichertennummer|patienten-?(?:id|nummer)|identifiant[ \t]+patient|num[ée]ro[ \t]+de[ \t]+s[ée]curit[ée][ \t]+sociale|dni|nie)`;
  const idLabel = new RegExp(`((?:^|[^\\p{L}])${idLabelSource}[ \\t]*[:#]?[ \\t]*)((?:\\d{3} \\d{3} \\d{4}|\\d{3} \\d{2} \\d{4}|\\d{4} \\d{2} \\d{3}|\\d{3} \\d{3} \\d{3})(?!\\d)|[A-Za-z0-9][A-Za-z0-9_./-]*\\d[A-Za-z0-9_./-]*|\\d)`, 'giu');
  text = text.replace(idLabel, (_match, label: string, value: string) => label + idValue(value.replace(/[./]+$/, '')) + value.slice(value.replace(/[./]+$/, '').length));
  // Explicit ID labels with a colon or # take any value up to the next space, letters-only included.
  const explicitIdLabel = new RegExp(`((?:^|[^\\p{L}])${idLabelSource}[ \\t]*[:#][ \\t]*)([\\p{L}\\p{N}][\\p{L}\\p{N}_./-]*)`, 'giu');
  text = text.replace(explicitIdLabel, (_match, label: string, value: string) => {
    const core = value.replace(/[./]+$/, '');
    return label + idValue(core) + value.slice(core.length);
  });
  // Single-newline wrapped explicit IDs (e.g. "MRN:\n482910"), never crossing clinical unit rows.
  const wrappedIdLabel = new RegExp(`(?:^|[^\\p{L}])${idLabelSource}[ \\t]*[:#][ \\t]*`, 'giu');
  {
    const idEdits: Array<{ start: number; end: number; value: string }> = [];
    for (const match of text.matchAll(wrappedIdLabel)) {
      const slice = labeledValueSlice(text, match.index! + match[0].length, true);
      if (!slice || !slice.wrapped) continue;
      const seg = segmentValue(slice.rest).trim();
      if (!seg || /^\uE000/.test(seg)) continue;
      const tokenMatch = seg.match(/^([A-Za-z0-9][A-Za-z0-9_./-]*\d[A-Za-z0-9_./-]*(?:[ \t]\d{2,4}){0,2}|\d+)$/);
      if (!tokenMatch) continue;
      const core = tokenMatch[1]!.replace(/[./]+$/, '');
      const offsetInRest = slice.rest.indexOf(core);
      if (offsetInRest < 0) continue;
      idEdits.push({ start: slice.start + offsetInRest, end: slice.start + offsetInRest + core.length, value: idValue(core) });
    }
    for (const edit of idEdits.reverse()) text = text.slice(0, edit.start) + edit.value + text.slice(edit.end);
  }

  text = text.replace(/\b\d{2}(?:0[1-9]|1[0-2]|5[1-9]|6[0-2])(?:0[1-9]|[12]\d|3[01])\/\d{3,4}\b/g, match => protect(birthNumber(match)));

  // ── SSN (dashed and space-separated 3-2-4) & dotted Dutch BSN ──
  text = text.replace(/\b\d{3}-\d{2}-\d{4}\b/g, match => protect(formatPreserving('id', match)));
  text = text.replace(/\b\d{3} \d{2} \d{4}\b/g, (match: string, offset: number, whole: string) =>
    UNIT_KEYWORDS.test(lineAt(whole, offset)) ? match : protect(formatPreserving('id', match)));
  text = text.replace(/\b\d{4}\.\d{2}\.\d{3}\b/g, (match: string, offset: number, whole: string) =>
    UNIT_KEYWORDS.test(lineAt(whole, offset)) ? match : protect(formatPreserving('id', match)));

  // ── Phones ──
  const phoneReplacement = (match: string) => {
    const digits = match.replace(/\D/g, '');
    return protect(`[PHONE-${code('phone', digits.slice(-10))}]`);
  };
  const phonePatterns = [
    // One field only: single spaces between groups, no column gaps or line breaks. "Ph" is matched only with
    // a capital P and a period or colon so "pH 7.40" stays a lab value.
    /(?<=(?:\b(?:[Tt]el|TEL|[Pp]hone|PHONE|[Ff]ax|FAX|[Mm]obile?|MOBILE?|[Cc]ell|CELL|[Tt]elefon|TELEFON|T[ée]l[ée]phone|Tel[ée]fono|Telefoon)\.?|\bPh(?:\.|[ \t]*:))[ \t]*:?[ \t]*)\+?[\d(][\d().-]*(?: [\d(][\d().-]*){0,4}/g,
    /\(\d{3}\)\s*\d{3}[\s.-]\d{4}\b/g,
    /(?<![\d-])\d{3}[.-]\d{3}[.-]\d{4}\b(?![-.]\d)/g,
    /\+\d{1,3}(?:[ \t.-]?\(?\d{1,8}\)?){1,4}\b/g,
    /\b07\d{3}[ \t.-]?\d{6}\b/g,
    /(?<![\d.-])\b[2-9]\d{2} \d{3} \d{3}\b(?![\d.-])/g,
    /\b0[1-9](?:[ \t.-]\d{2}){4}\b/g,
  ];
  /** The labeled match may run into following numbers; keep only the groups that form one phone number. */
  const phonePrefix = (match: string) => {
    const groups = match.split(' ');
    const enough = match.startsWith('+') ? 11 : 10;
    let digits = 0;
    let used = 0;
    for (const group of groups) {
      const count = group.replace(/\D/g, '').length;
      if (used > 0 && (digits >= enough || digits + count > 15)) break;
      digits += count;
      used++;
    }
    const prefix = groups.slice(0, used).join(' ').replace(/[^\d)]+$/, '');
    return digits >= 7 && digits <= 15 ? prefix : '';
  };
  /** An unlabeled international match may run into a following number; trim back to the longest 9-15 digit phone prefix. */
  const intlPhonePrefix = (match: string) => {
    const tokens = match.match(/^\+\d{1,3}|[ \t.-]?\(?\d{1,8}\)?/g);
    if (!tokens) return '';
    let digits = 0;
    let prefix = '';
    for (const token of tokens) {
      const count = token.replace(/\D/g, '').length;
      if (digits > 0 && digits + count > 15) break;
      digits += count;
      prefix += token;
    }
    return digits >= 9 && digits <= 15 ? prefix.replace(/[^\d)]+$/, '') : '';
  };
  phonePatterns.forEach((pattern, index) => {
    text = text.replace(pattern, (match: string, ...args: unknown[]) => {
      const offset = args[args.length - 2] as number;
      const whole = args[args.length - 1] as string;
      if (UNIT_KEYWORDS.test(lineAt(whole, offset))) return match;
      if (index === 3) {
        const prefix = intlPhonePrefix(match);
        return prefix ? phoneReplacement(prefix) + match.slice(prefix.length) : match;
      }
      if (index > 0) return phoneReplacement(match);
      const prefix = phonePrefix(match);
      return prefix ? phoneReplacement(prefix) + match.slice(prefix.length) : match;
    });
  });

  // ── Unlabeled UK NHS numbers (3-3-4 space-separated, after labeled phones) ──
  text = text.replace(/(?<![\d.-])\b\d{3} \d{3} \d{4}\b(?![\d.-])/g, (match: string, offset: number, whole: string) =>
    UNIT_KEYWORDS.test(lineAt(whole, offset)) ? match : protect(formatPreserving('id', match)));

  // ── Unlabeled specimen-style IDs and long digit runs on non-result lines ──
  text = text.replace(/\b\d{3}-\d{3}-\d{4}-\d\b/g, match => protect(formatPreserving('id', match)));
  text = text.replace(/\b\d{8,}\b/g, (match: string, offset: number, whole: string) => {
    const line = lineAt(whole, offset);
    if (UNIT_KEYWORDS.test(line) || /===\s*Page/i.test(line)) return match;
    // A compact date stays only when it is the value right beside a collection/report label.
    const before = whole.slice(whole.lastIndexOf('\n', offset - 1) + 1, offset);
    if (/^\d{8}$/.test(match) && COMPACT_DATE_LABEL_RE.test(before)) {
      const y = +match.slice(0, 4), mo = +match.slice(4, 6), d = +match.slice(6, 8);
      if (y >= 1900 && y <= 2100 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return match;
    }
    return protect(formatPreserving('id', match));
  });

  const restored = text.replace(/\uE000([\uE100-\uF8FF])\uE001/g, (_match, index: string) => spans[index.charCodeAt(0) - 0xE100] ?? '');
  const produced = spans.slice(preservedCount);
  return { text: restored, replacements: produced.length, produced };
}
