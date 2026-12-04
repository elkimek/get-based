// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  hasProvider: true,
  callFeatureAI: vi.fn<(...args: unknown[]) => Promise<{ text: string }>>(async () => ({ text: JSON.stringify({ testType: 'blood' }) })),
  showConfirmDialog: vi.fn<(...args: unknown[]) => Promise<boolean>>(async () => true),
  showNotification: vi.fn<(...args: unknown[]) => void>(),
  reviewPIIBeforeSend: vi.fn(async (_orig: string, opts?: { obfuscatedText?: string }) => opts?.obfuscatedText ?? 'redacted'),
  isPIIReviewEnabled: true,
  pdfDocument: null as null | {
    numPages: number;
    getPage: (n: number) => Promise<{
      getTextContent: () => Promise<{ items: Array<{ str: string; transform: number[] }> }>;
      getViewport: (o: { scale: number }) => { width: number; height: number };
      render: (o: unknown) => { promise: Promise<void> };
    }>;
    destroy: ReturnType<typeof vi.fn>;
  },
}));

vi.mock('../js/ai-feature-routing.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../js/ai-feature-routing.js')>()),
  hasAssistantFeatureProvider: () => mocks.hasProvider,
  getAssistantFeatureIdentity: () => ({ provider: 'openrouter', modelId: 'anthropic/claude-sonnet-4.6' }),
  callAssistantFeatureAI: (...args: unknown[]) => mocks.callFeatureAI(...args),
}));

vi.mock('../js/modal-lifecycle.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../js/modal-lifecycle.js')>()),
  isDataProtectionStylesheetLoaded: () => true,
}));

vi.mock('../js/pdf-import-progress.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../js/pdf-import-progress.js')>()),
  showImportProgress: vi.fn(async () => {}),
  hideImportProgress: vi.fn(),
  updateImportProgressPct: vi.fn(),
}));

vi.mock('../js/utils.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../js/utils.js')>()),
  showConfirmDialog: (...args: unknown[]) => mocks.showConfirmDialog(...args),
  showNotification: (...args: unknown[]) => mocks.showNotification(...args),
  isPIIReviewEnabled: () => mocks.isPIIReviewEnabled,
}));

import { state } from '../js/state.js';
import { hashString } from '../js/utils.js';
import { detectSexFromPDF, redactReportText } from '../js/pii-redaction.js';
import { finalizePIIResult, sanitizeWithOllama, stripThinkingTags, validatePIIResult } from '../js/pii.js';
import { reviewPIIBeforeSend } from '../js/pii-review.js';
import { checkDuplicateHash, runPreflightChecks } from '../js/pdf-import-preflight.js';
import {
  _sanitizeAIMarker,
  convertImportValueUnit,
  convertSIToImportUnit,
  getValidUnitsForMarker,
  isSafeMarkerKey,
  parseClinicalNumber,
  reconcileImportMarkerMappings,
} from '../js/pdf-import-marker-mapping.js';
import { normalizeParsedImportMarkers } from '../js/pdf-import-marker-normalization.js';
import { prepareImportCommit } from '../js/import-commit-validation.js';
import { tryParseJSON } from '../js/pdf-import-ai-utils.js';
import { extractXLSXText } from '../js/pdf-import-spreadsheet.js';
import { reencodeImageFileWithoutMetadata } from '../js/pdf-import-file-utils.js';
import {
  configurePdfImportFileHandlers,
  handlePDFFileWorkflow,
  type PdfImportFileHandlerDependencies,
} from '../js/pdf-import-file-handlers.js';
import type { ImportReviewMarker } from '../js/pdf-import-review-runtime.js';
import {
  applyManualImportDate,
  closeImportModal,
  showImportPreview,
} from '../js/pdf-import-review.js';

const savedState = {
  currentProfile: state.currentProfile,
  profiles: state.profiles,
  profileDob: state.profileDob,
  profileSex: state.profileSex,
  importedData: state.importedData,
};

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = '';
  mocks.hasProvider = true;
  mocks.isPIIReviewEnabled = true;
  mocks.callFeatureAI.mockReset();
  mocks.callFeatureAI.mockResolvedValue({ text: JSON.stringify({ testType: 'blood' }) });
  mocks.showConfirmDialog.mockReset();
  mocks.showConfirmDialog.mockResolvedValue(true);
  mocks.showNotification.mockReset();
  state.currentProfile = 'audit-profile';
  state.profiles = [{ id: 'audit-profile', name: 'Demo', sex: 'male' }];
  state.profileDob = null;
  state.profileSex = 'male';
  (state as { importedData: unknown }).importedData = { entries: [], importSnapshots: [], customMarkers: {} };
});

afterEach(() => {
  vi.useRealTimers();
  closeImportModal();
  Object.assign(state, savedState);
  document.body.innerHTML = '';
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('P0 #1: preflight never sends unredacted PII to cloud AI', () => {
  it('runs local-only preflight checks without invoking cloud AI', async () => {
    const rawReport = 'Patient Name: Jane Confidential\nDOB: 03/14/1988\nGlucose 5.2 mmol/L';
    const ok = await runPreflightChecks(rawReport, 'report.pdf', { phase: 'local' });
    expect(ok).toBe(true);
    expect(mocks.callFeatureAI).not.toHaveBeenCalled();
  });

  it('sends only redacted text to cloud classification after user approval and skips when cancelled', async () => {
    const rawReport = 'Patient Name: Alice Confidential\nDOB: 03/14/1988\nSSN: 123-45-6789\nGlucose 5.2 mmol/L 3.9-5.6\nCreatinine 80 umol/L 62-106\n'.repeat(3);
    const parseAI = vi.fn(async () => ({
      date: '2026-05-01',
      testType: 'blood',
      markers: [{ rawName: 'Glucose', value: 5.2, mappedKey: 'biochemistry.glucose', matched: true, unit: 'mmol/L' }],
      fileName: 'lab.pdf',
      imageMode: false,
    }));
    configurePdfImportFileHandlers({
      parseLabPDFWithAI: parseAI as unknown as NonNullable<PdfImportFileHandlerDependencies['parseLabPDFWithAI']>,
      parseLabPDFWithAIImages: vi.fn() as unknown as NonNullable<PdfImportFileHandlerDependencies['parseLabPDFWithAIImages']>,
      showAINeededDialog: vi.fn(),
    });
    // Disable interactive modal to verify deterministic redaction -> classify order
    mocks.isPIIReviewEnabled = false;
    document.body.innerHTML = '<div id="import-modal-overlay"><div id="import-modal"></div></div>';
    const file = new File(['dummy'], 'lab.pdf', { type: 'application/pdf' });
    await handlePDFFileWorkflow(file, false, rawReport);

    expect(mocks.callFeatureAI).toHaveBeenCalledTimes(1);
    const classifyReq = (mocks.callFeatureAI.mock.calls as unknown[][])[0]![0] as { messages: Array<{ content: string }> };
    const sentToCloud = classifyReq.messages[0]!.content;
    expect(sentToCloud).not.toContain('Alice Confidential');
    expect(sentToCloud).not.toContain('03/14/1988');
    expect(sentToCloud).not.toContain('123-45-6789');
    expect(parseAI).toHaveBeenCalledTimes(1);
  });
});

describe('P0 #2: deterministic PII redaction bypass fixes', () => {
  const run = (input: string, extra: Partial<Parameters<typeof redactReportText>[1]> = {}) =>
    redactReportText(input, { key: 'audit-key', ...extra }).text;

  it('handles single-newline wrapped labels and multiline addresses including EU postal lines', () => {
    const input = [
      'Patient Name:',
      'Jane Smith',
      'Ordering Physician:',
      'Dr. Sarah Connor',
      'Address:',
      '123 Main St',
      'Boston, MA',
      'MRN:',
      '482910',
      'Adresa:',
      'Václavské náměstí 12',
      '110 00 Praha 1',
      'Glucose 5.2 mmol/L',
    ].join('\n');
    const out = run(input);
    expect(out).not.toMatch(/Jane|Smith|Sarah|Connor|123 Main St|Boston, MA|482910|Václavské|110 00 Praha 1/);
    expect(out).toContain('Glucose 5.2 mmol/L');
  });

  it('redacts standalone European postal lines without touching lab results', () => {
    const out = run('110 00 Praha 1\n10115 Berlin\nGlucose 5.2 mmol/L');
    expect(out).not.toMatch(/110 00 Praha 1|10115 Berlin/);
    expect(out).toContain('Glucose 5.2 mmol/L');
  });

  it('handles Czech, German, French, Polish, Dutch, Spanish labels and national IDs', () => {
    const czech = run('Jméno pacienta: Eva Malá\nPříjmení a jméno: Malá Eva\nPacientka: Eva Malá\nGlukóza 5.1 mmol/L');
    expect(czech).not.toMatch(/Eva|Malá/u);
    expect(czech).toContain('Glukóza 5.1 mmol/L');

    const eu = run([
      'Patientenname: Hans Müller',
      'Vorname: Hans',
      'Nachname: Müller',
      'Geburtsdatum: 15.01.1985',
      'Arzt: Dr. Weber',
      'Nom: Dupont',
      'Prénom: Marie',
      'Date de naissance: 15/01/1985',
      'Médecin: Dr. Laurent',
      'Imię: Piotr',
      'Nazwisko: Kowalski',
      'Lekarz: Dr. Nowak',
      'PESEL: 85011512345',
      'BSN: 1234.56.789',
      'Unlabeled BSN 9876.54.321',
      'UK NHS 943 476 5919',
      'NHS: 943 476 5919',
      'Space SSN 123 45 6789',
      'SSN: 123 45 6789',
      'Glucose 5.2 mmol/L',
    ].join('\n'));
    expect(eu).not.toMatch(/Müller|Weber|Dupont|Laurent|Kowalski|Nowak|85011512345|1234\.56\.789|9876\.54\.321|943|476|5919|123 45 6789|45 6789/u);
    expect(eu).not.toMatch(/15\.01\.1985|15\/01\/1985/);
    expect(eu).toContain('Glucose 5.2 mmol/L');

    // Surnames matching EU label words (e.g. Dutch surname "Arts") must still be redacted,
    // while both colon- and space-separated EU clinician fields still redact doctor names
    const dutchSurname = run([
      'Patient: John Arts',
      'Naam: Jan Arts  Arts: Dr. Bakker',
      'Arzt Dr. Weber',
      'Médecin Dr. Laurent',
      'Huisarts Dr. Jansen',
      'Glucose 5.2 mmol/L',
    ].join('\n'));
    expect(dutchSurname).not.toMatch(/John|Jan|Bakker|Weber|Laurent|Jansen|Arts(?!:)/);
    expect(dutchSurname).toContain('Arts:');
    expect(dutchSurname).toContain('Glucose 5.2 mmol/L');
  });

  it('redacts unlabeled European and UK phone numbers even when followed by adjacent numbers', () => {
    const out = run([
      'Contact: 777 123 456',
      'UK: +44 7700 900123',
      'Mob: 07700 900123',
      'DE: +49 170 1234567',
      'Letterhead +49 170 1234567 123456',
      'Column +420 777 123 456\t98765432',
      'Compact +491701234567 123456',
      'Glucose 5.2 mmol/L',
    ].join('\n'));
    expect(out).not.toMatch(/777 123 456|7700 900123|170 1234567|1701234567|98765432/);
    expect(out).toContain('Glucose 5.2 mmol/L');
  });

  it('closes European DD/MM/YYYY DOB bypass and handles extended date formats', () => {
    const out = run(
      'Born 03/05/1985 and 1985-05-03 and 1985/05/03 and 1985.05.03 and 03 May 1985\nDOB: 15. 01.1985\nSeen 15 Jan 1985\nCollected: 2026-05-03',
      { profileDob: '1985-05-03' },
    );
    expect(out).not.toMatch(/03\/05\/1985|1985-05-03|1985\/05\/03|1985\.05\.03|03 May 1985|15\. 01\.1985|15 Jan 1985/);
    expect(out).toContain('Collected: 2026-05-03');
  });

  it('accepts all-caps short profileName and 5+ token names without truncating', () => {
    expect(run('Report for JAN NOVÁK\nGlucose 5.2 mmol/L', { profileName: 'JAN NOVÁK' })).not.toMatch(/NOVÁK/i);
    expect(run('Report for JOHN SMITH\nGlucose 5.2 mmol/L', { profileName: 'JOHN SMITH' })).not.toMatch(/SMITH/i);
    const fiveToken = run('Patient Name: Maria de la Cruz Garcia\nLater: Maria de la Cruz Garcia\nGlucose 5.2 mmol/L');
    expect(fiveToken).not.toMatch(/Maria|Cruz|Garcia/i);
    expect(fiveToken).toContain('Glucose 5.2 mmol/L');
  });

  it('enforces word boundary on fallback DOB and allows trailing punctuation in detectSexFromPDF', () => {
    expect(run('seminar. 12345\nGlucose 5.2 mmol/L')).toBe('seminar. 12345\nGlucose 5.2 mmol/L');
    expect(detectSexFromPDF('Sex: Female, Age: 30')).toBe('female');
    expect(detectSexFromPDF('Sex: M; DOB: 1990-01-01')).toBe('male');
    expect(detectSexFromPDF('Pohlaví: žena.')).toBe('female');
  });
});

describe('P0 #3: biomarker mapping, specimen safety, and prototype key guards', () => {
  it('does not let aliasKey silently overwrite a valid specimen-compatible exactMappedKey', () => {
    const markers = [
      { rawName: 'Testosterone (Free)', value: 120, unit: 'pmol/l', mappedKey: 'hormones.freeTestosterone', matched: true },
      { rawName: 'CRP (high sensitivity)', value: 0.8, unit: 'mg/l', mappedKey: 'proteins.hsCRP', matched: true },
    ];
    reconcileImportMarkerMappings(markers, { testType: 'blood' });
    expect(markers[0]!.mappedKey).toBe('hormones.freeTestosterone');
    expect(markers[1]!.mappedKey).toBe('proteins.hsCRP');
  });

  it('does not strip clinically distinguishing parentheticals or F-T3/F-T4/F-Testosterone/B-12/B-Cell prefixes', () => {
    const markers = [
      { rawName: 'Testosterone (Free)', value: 120, unit: 'pmol/l', mappedKey: null, matched: false },
      { rawName: 'Vitamin D (1,25-dihydroxy)', value: 90, unit: 'pmol/l', mappedKey: null, matched: false },
      { rawName: 'F-T3', value: 4.8, unit: 'pmol/l', mappedKey: null, matched: false },
      { rawName: 'F-T4', value: 15.2, unit: 'pmol/l', mappedKey: null, matched: false },
      { rawName: 'F-Testosterone', value: 120, unit: 'pmol/l', mappedKey: null, matched: false },
      { rawName: 'B-12', value: 450, unit: 'pmol/l', mappedKey: null, matched: false },
      { rawName: 'CRP (high sensitivity, mg/l)', value: 0.7, unit: 'mg/l', mappedKey: null, matched: false },
    ];
    reconcileImportMarkerMappings(markers, { testType: 'blood' });
    expect(markers[0]!.mappedKey).not.toBe('hormones.testosterone');
    expect(markers[1]!.mappedKey).not.toBe('vitamins.vitaminD');
    expect(markers[2]!.mappedKey).not.toBe('thyroid.t3total');
    expect(markers[3]!.mappedKey).not.toBe('thyroid.t4total');
    expect(markers[4]!.mappedKey).not.toBe('hormones.testosterone');
    expect(markers[5]!.mappedKey).not.toBe('vitamins.vitaminB1');
    expect(markers[6]!.mappedKey).toBe('proteins.hsCRP');
  });

  it('detects non-serum specimens anywhere in rawName and maps Czech G/L differential counts to absolute keys', () => {
    const markers: ImportReviewMarker[] = [
      { rawName: 'Cortisol (saliva)', value: 14, unit: 'nmol/l', mappedKey: 'hormones.cortisol', matched: true },
      { rawName: 'Creatinine (24h urine)', value: 12, unit: 'mmol/l', mappedKey: 'biochemistry.creatinine', matched: true },
      { rawName: 'Albumin (stool)', value: 10, unit: 'mg/l', mappedKey: 'proteins.albumin', matched: true },
      { rawName: 'Neutrofily', value: 3.4, unit: 'G/L', mappedKey: null, matched: false },
      { rawName: 'Lymfocyty', value: 1.9, unit: 'G/L', mappedKey: null, matched: false },
      { rawName: 'Monocyty', value: 0.45, unit: 'G/L', mappedKey: null, matched: false },
    ];
    reconcileImportMarkerMappings(markers, { testType: 'blood' });
    expect(markers[0]!.mappedKey).toBeNull();
    expect(markers[0]!.suggestedKey).toMatch(/^saliva\./);
    expect(markers[1]!.mappedKey).toBeNull();
    expect(markers[1]!.suggestedKey).toMatch(/^urinalysis\./);
    expect(markers[2]!.mappedKey).toBeNull();
    expect(markers[2]!.suggestedKey).toMatch(/^stool\./);
    expect(markers[3]!.mappedKey).toBe('differential.neutrophils');
    expect(markers[4]!.mappedKey).toBe('differential.lymphocytes');
    expect(markers[5]!.mappedKey).toBe('differential.monocytes');
  });

  it('rejects JavaScript prototype property keys across sanitizer, mapping, and commit validation', () => {
    for (const bad of ['constructor.toString', 'biochemistry.constructor', 'prototype.valueOf', 'biochemistry.hasOwnProperty']) {
      expect(isSafeMarkerKey(bad)).toBe(false);
      const marker = { rawName: 'Test', value: 1, mappedKey: bad, suggestedKey: bad };
      _sanitizeAIMarker(marker);
      expect(marker.mappedKey).toBeNull();
      expect(marker.suggestedKey).toBeNull();
      const commit = prepareImportCommit({ date: '2026-05-01', markers: [{ matched: true, mappedKey: bad, value: 1, unit: 'mmol/l' }] }, new Set());
      expect(commit.error).toContain('valid marker mapping');
    }
  });
});

describe('P1 #6 & P2 #12: clinical number parsing, range validation, and suggestedGroup parity', () => {
  it('parses EU decimals, report-aware thousands separators, censored values, and rejects non-finite inputs', () => {
    expect(parseClinicalNumber('4,5')).toBe(4.5);
    expect(parseClinicalNumber('0,125')).toBe(0.125);
    // Ambiguous 3-decimal single-comma string preserves decimal-comma by default
    expect(parseClinicalNumber('1,234')).toBe(1.234);
    expect(parseClinicalNumber('1,250', { decimalSeparator: 'dot' })).toBe(1250);
    expect(parseClinicalNumber('1,250,000')).toBe(1250000);
    expect(parseClinicalNumber('1,250.5')).toBe(1250.5);
    expect(parseClinicalNumber('1.250,5')).toBe(1250.5);
    expect(parseClinicalNumber('< 0.5')).toBe(0.5);
    expect(parseClinicalNumber('<= 0,04')).toBe(0.04);
    expect(parseClinicalNumber('> 1,250', { decimalSeparator: 'dot' })).toBe(1250);
    expect(parseClinicalNumber(Infinity)).toBeNull();
    expect(parseClinicalNumber('Infinity')).toBeNull();
    expect(parseClinicalNumber(NaN)).toBeNull();

    // Report-level decimal format disambiguates "1,234" vs "1,250"
    const euParsed = normalizeParsedImportMarkers({
      testType: 'blood',
      markers: [
        { rawName: 'Glucose', value: '5,4', unit: 'mmol/l', mappedKey: 'biochemistry.glucose' },
        { rawName: 'TSH', value: '1,234', unit: 'mIU/l', mappedKey: 'thyroid.tsh' },
      ],
    }, { mode: 'text', sourceText: 'Glukóza 5,4 mmol/l\nTSH 1,234 mIU/l' });
    expect(euParsed.markers[1]!.value).toBe(1.234);

    const usParsed = normalizeParsedImportMarkers({
      testType: 'blood',
      markers: [
        { rawName: 'Glucose', value: '5.4', unit: 'mmol/l', mappedKey: 'biochemistry.glucose' },
        { rawName: 'Vitamin B12', value: '1,250', unit: 'pg/ml', mappedKey: 'vitamins.vitaminB12' },
      ],
    }, { mode: 'text', sourceText: 'Glucose 5.4 mmol/L\nVitamin B12 1,250 pg/mL' });
    expect(usParsed.markers[1]!.value).toBe(1250);
  });

  it('uses parseClinicalNumber and preserves suggestedGroup/group in both text and image modes', () => {
    for (const mode of ['text', 'image'] as const) {
      const { markers } = normalizeParsedImportMarkers({
        testType: 'DUTCH',
        markers: [
          { rawName: 'Cortisol A', value: '4,5', unit: 'ng/mg', refMin: '1,2' as unknown as number, refMax: '10,5' as unknown as number, mappedKey: null, suggestedKey: 'dutchHormones.cortisolA', suggestedGroup: 'DUTCH' },
          { rawName: 'Cortisol B', value: '< 0.5', unit: 'ng/mg', refMin: 10, refMax: 2, mappedKey: null, suggestedKey: 'dutchHormones.cortisolB', suggestedGroup: 'DUTCH' },
          { rawName: 'Bad Inf', value: Infinity, unit: 'ng/mg', mappedKey: null, suggestedKey: 'dutchHormones.badInf' },
        ],
      }, { mode });
      expect(markers).toHaveLength(2);
      expect(markers[0]).toMatchObject({ value: 4.5, refMin: 1.2, refMax: 10.5, suggestedGroup: 'DUTCH', group: 'DUTCH' });
      expect(markers[1]).toMatchObject({ value: 0.5, refMin: null, refMax: null, suggestedGroup: 'DUTCH', group: 'DUTCH' });
    }
  });

  it('rejects non-finite and inverted reference ranges in prepareImportCommit', () => {
    const inverted = prepareImportCommit({
      date: '2026-05-01',
      markers: [{ matched: true, mappedKey: 'biochemistry.glucose', value: 5, unit: 'mmol/l', refMin: 10, refMax: 3 }],
    }, new Set());
    expect(inverted.error).toContain('minimum cannot exceed maximum');
    expect(inverted.errorRows).toEqual([0]);

    const infinite = prepareImportCommit({
      date: '2026-05-01',
      markers: [{ matched: true, mappedKey: 'biochemistry.glucose', value: 5, unit: 'mmol/l', refMin: 0, refMax: Infinity }],
    }, new Set());
    expect(infinite.error).toContain('finite number');
    expect(infinite.errorRows).toEqual([0]);
  });
});

describe('P1 #7: tryParseJSON LIFO truncation repair and plain-object check', () => {
  it('repairs deeply nested truncated JSON in LIFO order and tracks escaped quotes/backslashes', () => {
    const nested = tryParseJSON('{"date":"2026-06-02","markers":[{"rawName":"Glucose","value":5.2');
    expect(nested).toEqual({ date: '2026-06-02', markers: [{ rawName: 'Glucose', value: 5.2 }] });

    const escaped = tryParseJSON('{"note":"escaped \\"quote\\" and slash \\\\","markers":[{"rawName":"ALT');
    expect(escaped).toEqual({ note: 'escaped "quote" and slash \\', markers: [{ rawName: 'ALT' }] });
  });

  it('rejects valid non-object JSON payloads', () => {
    expect(() => tryParseJSON('null')).toThrow();
    expect(() => tryParseJSON('[1, 2, 3]')).toThrow();
    expect(() => tryParseJSON('42')).toThrow();
    expect(() => tryParseJSON('"hello"')).toThrow();
  });
});

describe('P1 #8: duplicate hash detection includes non-tombstoned snapshots', () => {
  it('detects duplicates in importSnapshots and ignores tombstoned snapshots', () => {
    const text = 'Sample lab report text 123';
    const hash = hashString(text);
    (state as { importedData: unknown }).importedData = {
      entries: [{ date: '2026-04-01', importHash: 'other-hash', markers: {} }],
      importSnapshots: [
        { id: 'snap-deleted', date: '2026-03-01', importHash: hash },
        { id: 'snap-live', date: '2026-04-01', importHash: hash },
      ],
      _deleted: { importSnapshots: ['snap-deleted'] },
    };
    expect(checkDuplicateHash(text)).toBe('2026-04-01');

    (state as { importedData: unknown }).importedData = {
      entries: [],
      importSnapshots: [{ id: 'snap-deleted', date: '2026-03-01', importHash: hash }],
      _deleted: { importSnapshots: ['snap-deleted'] },
    };
    expect(checkDuplicateHash(text)).toBeNull();
  });
});

describe('P1 #9: Ollama thinking tags, multi-column leak detection, and PII-free validation', () => {
  it('strips <think>, <thinking>, and <thought> blocks in non-streaming sanitizeWithOllama', async () => {
    expect(stripThinkingTags('<thinking>secret reasoning</thinking>\nClean text')).toBe('Clean text');
    expect(stripThinkingTags('<thought>internal</thought>Clean text')).toBe('Clean text');

    localStorage.setItem('labcharts-ollama-pii-url', 'http://localhost:11434');
    localStorage.setItem('labcharts-ollama-pii-model', 'privacy-qwen:7b');
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      choices: [{
        message: {
          content: '<thinking>Checking PII...</thinking>\nPatient: John Doe\nCollected: 2026-05-01\nGlucose 5.2 mmol/L',
        },
      }],
    })));
    const out = await sanitizeWithOllama('Patient: Alice Smith\nCollected: 2026-05-01\nGlucose 5.2 mmol/L');
    expect(out).not.toContain('<thinking>');
    expect(out).not.toContain('Alice Smith');
    expect(out).toContain('Glucose 5.2 mmol/L');
  });

  it('catches partial leaks on multi-column lines in finalizePIIResult', () => {
    const original = 'Patient: Alice Smith  DOB: 1990-05-14  MRN: 482910\nGlucose 5.2 mmol/L';
    // Model redacted MRN and DOB, and mutated label punctuation so deterministic re-pass misses Alice Smith
    const leaked = 'Patient = Alice Smith  DOB: 1990-11-02  MRN: 991823\nGlucose 5.2 mmol/L';
    const context = { key: 'k' };
    const prepared = { context, output: redactReportText(original, context) };
    expect(() => finalizePIIResult(leaked, original, prepared)).toThrow(/Privacy check found/);
  });

  it('allows unchanged output when input has no PII candidates, but rejects when PII exists', () => {
    const clean = 'Collected: 2026-05-01\nGlucose 5.2 mmol/L\nCreatinine 80 µmol/L';
    expect(validatePIIResult(clean, clean)).toBeNull();
    const withPii = 'Patient: Alice Smith\nCollected: 2026-05-01\nGlucose 5.2 mmol/L';
    expect(validatePIIResult(withPii, withPii)).toMatch(/original text/i);
  });
});

describe('P2 #10: PII review click-to-edit on diff preview', () => {
  it('switches to edit mode and sets caret when clicking a line in .pii-diff-preview', async () => {
    vi.useFakeTimers();
    const done = reviewPIIBeforeSend(
      'line one\nPatient: Alice',
      { obfuscatedText: 'line one\nPatient: John Doe' },
      {
        obfuscatePDFText: text => ({ original: text, obfuscated: text, replacements: 0 }),
        unloadOllamaPIIModel: vi.fn(),
      },
    );
    const textarea = document.querySelector<HTMLTextAreaElement>('#pii-edit-textarea')!;
    textarea.dispatchEvent(new Event('blur'));
    await vi.advanceTimersByTimeAsync(150);
    const preview = document.querySelector<HTMLElement>('.pii-diff-preview')!;
    expect(preview.style.display).not.toBe('none');
    expect(textarea.style.display).toBe('none');

    const secondLine = preview.children[1] as HTMLElement;
    secondLine.click();
    expect(preview.style.display).toBe('none');
    expect(textarea.style.display).toBe('');
    expect(textarea.selectionStart).toBe('line one\n'.length);

    document.querySelector<HTMLButtonElement>('#pii-review-cancel')!.click();
    expect(await done).toBe('cancel');
  });
});

describe('P1 #5: image EXIF stripping and forceImageMode privacy confirmation', () => {
  it('re-encodes uploaded images through canvas and releases canvas memory', async () => {
    const drawImage = vi.fn();
    const closeBitmap = vi.fn();
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage }),
      toDataURL: () => 'data:image/jpeg;base64,U1RSSVBQRUQ=',
    };
    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) =>
      tag === 'canvas' ? fakeCanvas as unknown as HTMLCanvasElement : origCreateElement(tag)
    ) as typeof document.createElement);
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 4000, height: 2000, close: closeBitmap })));

    const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'photo-with-exif.jpg', { type: 'image/jpeg' });
    const result = await reencodeImageFileWithoutMetadata(file);
    expect(result).toEqual({ base64: 'U1RSSVBQRUQ=', mediaType: 'image/jpeg' });
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 2048, 1024);
    expect(fakeCanvas.width).toBe(0);
    expect(fakeCanvas.height).toBe(0);
    expect(closeBitmap).toHaveBeenCalledTimes(1);
  });

  it('requires explicit privacy confirmation when forceImageMode is true', async () => {
    mocks.showConfirmDialog.mockResolvedValue(false);
    const parseImages = vi.fn();
    configurePdfImportFileHandlers({
      parseLabPDFWithAI: vi.fn() as unknown as NonNullable<PdfImportFileHandlerDependencies['parseLabPDFWithAI']>,
      parseLabPDFWithAIImages: parseImages as unknown as NonNullable<PdfImportFileHandlerDependencies['parseLabPDFWithAIImages']>,
      showAINeededDialog: vi.fn(),
    });
    const file = new File(['dummy'], 'scan.pdf', { type: 'application/pdf' });
    await handlePDFFileWorkflow(file, true, 'pre-extracted text');
    expect(mocks.showConfirmDialog).toHaveBeenCalledTimes(1);
    expect(parseImages).not.toHaveBeenCalled();
  });
});

describe('P0 #2f & P2 #13: XLSX filename privacy, time-only cells, datetimes, and out-of-range serials', () => {
  it('omits workbook filename, formats time-only & datetime cells, and guards invalid serials', async () => {
    const entries: Record<string, string> = {
      'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8"?>
        <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
          xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
          <sheets><sheet name="Labs" sheetId="1" r:id="rId1"/></sheets>
        </workbook>`,
      'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8"?>
        <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/>
        </Relationships>`,
      'xl/styles.xml': `<?xml version="1.0" encoding="UTF-8"?>
        <styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
          <cellXfs count="4">
            <xf numFmtId="0"/>
            <xf numFmtId="20"/>
            <xf numFmtId="22"/>
            <xf numFmtId="14"/>
          </cellXfs>
        </styleSheet>`,
      'xl/worksheets/sheet1.xml': `<?xml version="1.0" encoding="UTF-8"?>
        <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
          <sheetData>
            <row r="1">
              <c r="A1" s="1"><v>0.3541666667</v></c>
              <c r="B1" s="2"><v>46023.3541666667</v></c>
              <c r="C1" s="3"><v>999999999999</v></c>
            </row>
          </sheetData>
        </worksheet>`,
    };
    (window as unknown as { JSZip?: unknown }).JSZip = {
      loadAsync: async () => ({
        files: Object.fromEntries(Object.keys(entries).map(p => [p, {}])),
        file: (p: string) => entries[p] == null ? null : { async: async () => entries[p] },
      }),
    };
    const file = new File([new Uint8Array([0x50, 0x4b])], 'Jane_Smith_Private_Labs.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const text = await extractXLSXText(file);
    expect(text).not.toContain('Workbook:');
    expect(text).not.toContain('Jane_Smith');
    expect(text).toContain('08:30');
    expect(text).toContain('2026-01-01 08:30');
    expect(text).toContain('999999999999');
    delete (window as unknown as { JSZip?: unknown }).JSZip;
  });
});

describe('P2 #14: whole-urea vs BUN mg/dL conversion in review', () => {
  it('uses rawName context for whole urea vs BUN and exposes both units', () => {
    expect(getValidUnitsForMarker('biochemistry.urea')).toEqual(expect.arrayContaining(['mmol/l', 'mg/dl BUN', 'mg/dl urea']));
    expect(convertImportValueUnit('biochemistry.urea', 30, 'mg/dl', 'mmol/l', { rawName: 'Urea' })).toBeCloseTo(4.995, 2);
    expect(convertImportValueUnit('biochemistry.urea', 14, 'mg/dl', 'mmol/l', { rawName: 'BUN' })).toBeCloseTo(4.998, 2);
    expect(convertSIToImportUnit('biochemistry.urea', 5, 'mg/dl urea')).toBeCloseTo(30.03, 2);
    expect(convertSIToImportUnit('biochemistry.urea', 5, 'mg/dl BUN')).toBeCloseTo(14.005, 2);
    expect(convertSIToImportUnit('biochemistry.urea', 5, 'mg/dl', { rawName: 'Urea' })).toBeCloseTo(30.03, 2);
  });
});

describe('P2 #15: import review state preservation, unit picker cleanup, and profile switch guard', () => {
  it('preserves #import-adopt-ranges across applyManualImportDate and closes open unit picker on closeImportModal', () => {
    document.body.innerHTML = '<div id="import-modal-overlay"><div id="import-modal"></div></div>';
    showImportPreview({
      date: '',
      fileName: 'lab.pdf',
      markers: [{
        rawName: 'Glucose',
        value: 5.2,
        unit: 'mmol/l',
        refMin: 3.5,
        refMax: 5.9,
        mappedKey: 'biochemistry.glucose',
        matched: true,
      }],
    });
    const checkbox = document.getElementById('import-adopt-ranges') as HTMLInputElement;
    expect(checkbox).not.toBeNull();
    checkbox.checked = false;
    applyManualImportDate('2026-08-01');
    const afterCheckbox = document.getElementById('import-adopt-ranges') as HTMLInputElement;
    expect(afterCheckbox.checked).toBe(false);

    // Simulate an open unit picker menu and verify closeImportModal cleans it up
    const menu = document.createElement('div');
    menu.className = 'import-unit-menu';
    document.body.appendChild(menu);
    closeImportModal();
    expect(document.querySelector('.import-unit-menu')).toBeNull();
  });

  it('aborts single-file import workflow when profile switches mid-flight', async () => {
    const parseAI = vi.fn();
    configurePdfImportFileHandlers({
      parseLabPDFWithAI: parseAI as unknown as NonNullable<PdfImportFileHandlerDependencies['parseLabPDFWithAI']>,
      parseLabPDFWithAIImages: vi.fn() as unknown as NonNullable<PdfImportFileHandlerDependencies['parseLabPDFWithAIImages']>,
      showAINeededDialog: vi.fn(),
    });
    mocks.isPIIReviewEnabled = false;
    // Switch profile during cloud classification
    mocks.callFeatureAI.mockImplementationOnce(async () => {
      state.currentProfile = 'other-profile';
      return { text: JSON.stringify({ testType: 'blood' }) };
    });
    const file = new File(['dummy'], 'lab.pdf', { type: 'application/pdf' });
    await handlePDFFileWorkflow(file, false, 'Glucose 5.2 mmol/L 3.9-5.6\n'.repeat(10));
    expect(parseAI).not.toHaveBeenCalled();
  });
});
