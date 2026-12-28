// voice-text.js — normalize rendered assistant Markdown into natural speech.

const MAX_SPEECH_CHARACTERS = 24_000;

function splitTableRow(line: unknown): string[] {
  let value = String(line || '').trim();
  if (value.startsWith('|')) value = value.slice(1);
  if (value.endsWith('|') && !value.endsWith('\\|')) value = value.slice(0, -1);

  const cells: string[] = [];
  let cell = '';
  let escaped = false;
  for (const character of value) {
    if (escaped) {
      cell += character;
      escaped = false;
    } else if (character === '\\') {
      escaped = true;
    } else if (character === '|') {
      cells.push(cell.trim());
      cell = '';
    } else {
      cell += character;
    }
  }
  if (escaped) cell += '\\';
  cells.push(cell.trim());
  return cells;
}

function isTableDivider(line: unknown): boolean {
  const cells = splitTableRow(line);
  return cells.length > 1 && cells.every(cell => /^:?-{3,}:?$/.test(cell));
}

const TABLE_OMISSION_NOTICE = 'See the table in the message for details.';

function narrateMarkdownTables(value: unknown): string {
  const lines = String(value || '').split(/\r?\n/);
  const output: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const headerLine = lines[index]!;
    const dividerLine = lines[index + 1];
    if (!headerLine?.includes('|') || !dividerLine || !isTableDivider(dividerLine)) {
      output.push(headerLine);
      continue;
    }

    index += 2;
    while (index < lines.length && lines[index]!.includes('|') && lines[index]!.trim()) {
      index += 1;
    }
    output.push(TABLE_OMISSION_NOTICE);
    index -= 1;
  }
  return output.join('\n');
}

export function normalizeSpeechText(value: unknown): string {
  let text = narrateMarkdownTables(value);
  if (!text.trim()) return '';

  text = text
    .replace(/```[\s\S]*?```/g, ' Code block omitted. ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\((?:[^()]|\([^)]*\))*\)/g, '$1')
    .replace(/<https?:\/\/[^>]+>/g, ' link ')
    .replace(/https?:\/\/\S+/g, match => {
      let end = match.length;
      while (end > 0 && '.,;!?'.includes(match[end - 1]!)) end--;
      const trailing = match.slice(end);
      return trailing ? ` link${trailing} ` : ' link ';
    })
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*(\d+)[.)]\s+/gm, '$1. ')
    .replace(/^\s*\|?[-:|\s]{3,}\|?\s*$/gm, ' ')
    .replace(/\|/g, ', ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[*_~]+/g, '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>/gi, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, ' and ')
    .replace(/&lt;/gi, ' less than ')
    .replace(/&gt;/gi, ' greater than ')
    .replace(/\r/g, '')
    .replace(/([.!?])\s*\n{2,}\s*/g, '$1 ')
    // A heading or label without sentence punctuation introduces the next
    // paragraph. Keep it in the same Kokoro chunk instead of making the model
    // play a short title and then pause while generating the paragraph.
    .replace(/([^\s.!?:;])\s*\n{2,}\s*/g, '$1: ')
    .replace(/\n/g, ' ')
    .replace(/([.!?])\1+/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .replace(/ ([.,;!?])/g, '$1')
    .trim();

  if (text.length > MAX_SPEECH_CHARACTERS) {
    text = `${text.slice(0, MAX_SPEECH_CHARACTERS).trim()}…`;
  }
  return text;
}

const CLINICAL_UNIT_REPLACEMENTS: readonly (readonly [RegExp, string])[] = [
  [/(?<![A-Za-z0-9_])(?:µ|μ|u)IU\/mL\b/g, 'micro international units per milliliter'],
  [/\bmIU\/(?:mL|ml)\b/g, 'milli international units per milliliter'],
  [/\bmIU\/L\b/g, 'milli international units per liter'],
  [/\bIU\/L\b/g, 'international units per liter'],
  [/\bmg\/dL\b/gi, 'milligrams per deciliter'],
  [/(?<![A-Za-z0-9_])(?:mcg|µg|μg|ug)\/dL\b/gi, 'micrograms per deciliter'],
  [/(?<![A-Za-z0-9_])(?:mcg|µg|μg|ug)\/L\b/gi, 'micrograms per liter'],
  [/(?<![A-Za-z0-9_µμ])g\/dL\b/gi, 'grams per deciliter'],
  [/\bng\/mL\b/gi, 'nanograms per milliliter'],
  [/\bpg\/mL\b/gi, 'picograms per milliliter'],
  [/\bmmol\/L\b/gi, 'millimoles per liter'],
  [/(?<![A-Za-z0-9_])(?:µmol|μmol|umol)\/L\b/gi, 'micromoles per liter'],
  [/\bnmol\/L\b/gi, 'nanomoles per liter'],
  [/\bpmol\/L\b/gi, 'picomoles per liter'],
  [/\bmEq\/L\b/gi, 'milliequivalents per liter'],
  [/\b[kK]\/(?:µL|μL|uL)\b/g, 'thousand per microliter'],
  [/\bM\/(?:µL|μL|uL)\b/g, 'million per microliter'],
  [/\bU\/L\b/g, 'units per liter'],
  [/\bmmHg\b/g, 'millimeters of mercury'],
  [/\bmL\/min\/1\.73\s*m(?:²|\^2|2)(?![A-Za-z0-9_])/gi, 'milliliters per minute per 1.73 square meters'],
];

const BIOMARKER_PRONUNCIATION_REPLACEMENTS: readonly (readonly [RegExp, string])[] = [
  [/\bhs-CRP\b/g, 'high sensitivity C-R-P'],
  [/\bHbA1c\b/gi, 'H-b-A-1-c'],
  [/\bApoB\b/g, 'A-po-B'],
  [/\bLp\(a\)/g, 'L-p little a'],
  [/\bDHEA-S\b/g, 'D-H-E-A-S'],
  [/\beGFR\b/g, 'e-G-F-R'],
];

/**
 * Expand clinical units, numeric ranges, and shorthand biomarkers for natural
 * TTS pronunciation while leaving normalizeSpeechText() exact for callers that
 * inspect canonical symbols.
 */
export function formatSpeechForTts(value: unknown): string {
  let text = normalizeSpeechText(value);
  if (!text) return '';
  text = text
    .replace(/(\d(?:\.\d+)?)\s*[–—]\s*(\d(?:\.\d+)?)/g, '$1 to $2')
    .replace(/(^|[\s(])<\s*(\d+(?:\.\d+)?)/g, '$1under $2')
    .replace(/(^|[\s(])>\s*(\d+(?:\.\d+)?)/g, '$1above $2')
    .replace(/(^|[\s(])≤\s*(\d+(?:\.\d+)?)/g, '$1at most $2')
    .replace(/(^|[\s(])≥\s*(\d+(?:\.\d+)?)/g, '$1at least $2');
  for (const [pattern, spoken] of CLINICAL_UNIT_REPLACEMENTS) {
    text = text.replace(pattern, spoken);
  }
  for (const [pattern, spoken] of BIOMARKER_PRONUNCIATION_REPLACEMENTS) {
    text = text.replace(pattern, spoken);
  }
  text = text.replace(/\s{2,}/g, ' ').trim();
  if (text.length > MAX_SPEECH_CHARACTERS) {
    text = `${text.slice(0, MAX_SPEECH_CHARACTERS).trim()}…`;
  }
  return text;
}

export function splitSpeechText(value: unknown, maxCharacters: unknown = 3500): string[] {
  const text = normalizeSpeechText(value);
  if (!text) return [];
  const limit = Math.max(200, Number(maxCharacters) || 3500);
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > limit) {
    const candidate = remaining.slice(0, limit + 1);
    const sentenceBreak = Math.max(
      candidate.lastIndexOf('. '),
      candidate.lastIndexOf('! '),
      candidate.lastIndexOf('? '),
    );
    const whitespaceBreak = candidate.lastIndexOf(' ');
    const splitAt = sentenceBreak >= Math.floor(limit * 0.55)
      ? sentenceBreak + 1
      : whitespaceBreak >= Math.floor(limit * 0.55)
        ? whitespaceBreak
        : limit;
    chunks.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}
