// @vitest-environment jsdom
import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { state } from '../js/state.js';
import { getEMFSeverity } from '../js/schema-environment.js';
import {
  convertEMFReadingToCanonical,
  extractEMFParserJSON,
  formatReportEMFAssessment,
  getEMFMeasurementSeverity,
  isLikelySleepingRoom,
  localEMFDateString,
  mergeImportedEMFAssessment,
  normalizeParsedEMFImport,
  resolveImportedRoomSleeping,
  sanitizeEMFForReport,
} from '../js/emf-model.js';
import { EMF_METER_PRESETS } from '../js/constants.js';
import { emfAssessmentSummary } from '../js/context-emf-launcher-model.js';
import { getEnvironmentSummary } from '../js/context-card-summaries.js';
import { buildExtraReportSections, captureReportSources } from '../js/export-report-sections.js';
import { buildReportDataSnapshot, formatReportDataForAgent } from '../js/export-report-data.js';
import { buildLabContext } from '../js/lab-context-assembly.js';
import { createDefaultProfileData, profileStorageKey } from '../js/profile.js';
import { saveImportedData } from '../js/data.js';
import * as storage from '../js/crypto.js';
import * as pdf from '../js/pdf-import.js';
import * as pii from '../js/pii.js';
import * as utils from '../js/utils.js';
import * as controller from '../js/emf.js';
import * as editor from '../js/emf-editor.js';
import { clearSyncSaveTimers } from '../js/sync-save-hooks.js';
import { CONTEXT_SOURCE_IDS, setContextSourceEnabled } from '../js/context-source-registry.js';
import type { ProfileData } from '../types/app-state.js';

const originalState = { profile: state.currentProfile, data: state.importedData };

describe('EMF assessment audit regressions', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearSyncSaveTimers();
    document.body.innerHTML = '';
    state.currentProfile = originalState.profile;
    state.importedData = originalState.data;
  });

  describe('severity bounds and non-canonical unit safety', () => {
    it('returns null for negative, NaN, Infinity, and empty-string values', () => {
      expect(getEMFSeverity('acElectric', -1)).toBeNull();
      expect(getEMFSeverity('acMagnetic', -0.01)).toBeNull();
      expect(getEMFSeverity('acElectric', Number.NaN)).toBeNull();
      expect(getEMFSeverity('acElectric', Number.POSITIVE_INFINITY)).toBeNull();
      expect(getEMFSeverity('acElectric', Number.NEGATIVE_INFINITY)).toBeNull();
      expect(getEMFSeverity('acElectric', '' as unknown as number)).toBeNull();
      expect(getEMFSeverity('acElectric', '   ' as unknown as number)).toBeNull();
    });

    it('withholds severity when a stored reading uses a non-canonical unit', () => {
      // 5 mG = 500 nT (Extreme), must NEVER be rated as 5 nT (No concern)
      expect(getEMFMeasurementSeverity('acMagnetic', { value: 5, unit: 'mG' }, true)).toBeNull();
      expect(getEMFMeasurementSeverity('acMagnetic', { value: 500, unit: 'nT' }, true)?.color).toBe('red');
      expect(getEMFMeasurementSeverity('unknownType', { value: 5, unit: 'V/m' }, true)).toBeNull();
      expect(emfAssessmentSummary([{
        date: '2026-10-20',
        rooms: [{ sleeping: true, measurements: { acMagnetic: { value: 5, unit: 'mG' } } }],
      }])).not.toContain('No concern');
    });
  });

  describe('deterministic unit conversions and parser normalization', () => {
    it('converts compatible units accurately including RF V/m with the 1e6 µW/m² factor', () => {
      // E = 0.0614 V/m => E² / 377 * 1e6 ≈ 10.00 µW/m²
      const rfFromVm = convertEMFReadingToCanonical('rfMicrowave', 0.0614, 'V/m');
      expect(rfFromVm?.unit).toBe('µW/m²');
      expect(rfFromVm?.converted).toBe(true);
      expect(rfFromVm?.value).toBeCloseTo(10.0, 1);

      // E = 61.4 mV/m => E² / 377 ≈ 10.00 µW/m²
      const rfFromMvm = convertEMFReadingToCanonical('rfMicrowave', 61.4, 'mV/m');
      expect(rfFromMvm?.value).toBeCloseTo(10.0, 1);

      expect(convertEMFReadingToCanonical('rfMicrowave', 1, 'µW/cm²')).toEqual({ value: 10000, unit: 'µW/m²', converted: true });
      expect(convertEMFReadingToCanonical('rfMicrowave', 2.5, 'mW/m²')).toEqual({ value: 2500, unit: 'µW/m²', converted: true });
      expect(convertEMFReadingToCanonical('rfMicrowave', 1, 'W/m²')).toEqual({ value: 1_000_000, unit: 'µW/m²', converted: true });
      expect(convertEMFReadingToCanonical('rfMicrowave', 50, 'μW/m²')).toEqual({ value: 50, unit: 'µW/m²', converted: false });
      expect(convertEMFReadingToCanonical('rfMicrowave', 50, 'uW/m2')).toEqual({ value: 50, unit: 'µW/m²', converted: false });

      expect(convertEMFReadingToCanonical('acMagnetic', 2.5, 'mG')).toEqual({ value: 250, unit: 'nT', converted: true });
      expect(convertEMFReadingToCanonical('acMagnetic', 0.5, 'µT')).toEqual({ value: 500, unit: 'nT', converted: true });
      expect(convertEMFReadingToCanonical('acMagnetic', 0.5, 'uT')).toEqual({ value: 500, unit: 'nT', converted: true });

      expect(convertEMFReadingToCanonical('acElectric', 500, 'mV/m')).toEqual({ value: 0.5, unit: 'V/m', converted: true });
      expect(convertEMFReadingToCanonical('acElectric', 0.2, 'kV/m')).toEqual({ value: 200, unit: 'V/m', converted: true });

      expect(convertEMFReadingToCanonical('dcMagnetic', 500, 'nT')).toEqual({ value: 0.5, unit: 'µT', converted: true });
      expect(convertEMFReadingToCanonical('dcMagnetic', 20, 'mG')).toEqual({ value: 2, unit: 'µT', converted: true });
      expect(convertEMFReadingToCanonical('dcMagnetic', 3, 'μT')).toEqual({ value: 3, unit: 'µT', converted: false });

      expect(convertEMFReadingToCanonical('dirtyElectricity', 42, 'GSU')).toEqual({ value: 42, unit: 'GS', converted: false });
    });

    it('rejects physically incompatible or non-convertible units instead of fabricating conversions', () => {
      // Body voltage (mV) is NOT electric field strength (V/m)
      expect(convertEMFReadingToCanonical('acElectric', 250, 'mV')).toBeNull();
      expect(convertEMFReadingToCanonical('acElectric', 0.5, 'V')).toBeNull();
      expect(convertEMFReadingToCanonical('acElectric', 2, 'mG')).toBeNull();
      // Line EMI / Greenwave mV has no universal conversion to Graham-Stetzer units
      expect(convertEMFReadingToCanonical('dirtyElectricity', 150, 'mV')).toBeNull();
      expect(convertEMFReadingToCanonical('acMagnetic', -5, 'mG')).toBeNull();
    });

    it('extracts JSON cleanly after <think> blocks and markdown code fences', () => {
      const response = `<think>First check { "rough": 1 } then convert mG to nT.</think>\n\`\`\`json\n{"date":"2026-11-01","rooms":[{"name":"Master Bedroom","sleeping":true,"measurements":{"acMagnetic":{"value":2,"unit":"mG"}}}]}\n\`\`\``;
      const json = extractEMFParserJSON(response);
      expect(json).not.toBeNull();
      const normalized = normalizeParsedEMFImport(JSON.parse(json!)) as {
        rooms: Array<{ measurements: { acMagnetic: { value: number; unit: string; reportedValue: number; reportedUnit: string } } }>;
      };
      expect(normalized.rooms[0]!.measurements.acMagnetic).toMatchObject({
        value: 200,
        unit: 'nT',
        reportedValue: 2,
        reportedUnit: 'mG',
      });
    });

    it('coerces numeric strings during import normalization while leaving incompatible units unmutated', () => {
      const normalized = normalizeParsedEMFImport({
        date: '2026-11-01',
        rooms: [{
          name: 'Bedroom',
          measurements: {
            acElectric: { value: '12.5', unit: 'V/m' },
            dirtyElectricity: { value: '120', unit: 'mV' },
          },
        }],
      });
      expect(normalized.rooms[0]!.measurements.acElectric).toEqual({ value: 12.5, unit: 'V/m' });
      expect(normalized.rooms[0]!.measurements.dirtyElectricity).toEqual({ value: 120, unit: 'mV' });
    });
  });

  describe('room use resolution and hardware/template accuracy', () => {
    it('recognizes multilingual/variant sleeping rooms and honors explicit sleeping booleans', () => {
      expect(isLikelySleepingRoom('Master Bedroom')).toBe(true);
      expect(isLikelySleepingRoom('Guest Bedroom')).toBe(true);
      expect(isLikelySleepingRoom("Kids' Room")).toBe(true);
      expect(isLikelySleepingRoom('Schlafzimmer')).toBe(true);
      expect(isLikelySleepingRoom('Ložnice')).toBe(true);
      expect(isLikelySleepingRoom('Home Office')).toBe(false);
      expect(resolveImportedRoomSleeping({ name: 'Home Office', sleeping: true })).toBe(true);
      expect(resolveImportedRoomSleeping({ name: 'Bedroom', sleeping: false })).toBe(false);
      expect(resolveImportedRoomSleeping({ name: 'Master Bedroom', sleeping: null })).toBe(true);
    });

    it('classifies Alpha Lab UHS2 as an AC magnetic meter (not RF/Microwave)', () => {
      const uhs2 = EMF_METER_PRESETS.find(m => m.name === 'Alpha Lab UHS2');
      expect(uhs2?.types).toEqual(['acMagnetic']);
    });

    it('keeps printable template accurate on V/m field strength, room use, GS guidance, and getbased.health domain', () => {
      const template = fs.readFileSync('data/emf-assessment-template.html', 'utf8');
      expect(template).not.toContain('AC Electric Fields (body voltage)');
      expect(template).toContain('AC Electric Fields (field strength, potential-free)');
      expect(template).toContain('Room use:');
      expect(template).toContain('Graham-Stetzer');
      expect(template).toContain('getbased.health');
      expect(template).not.toContain('getbased.com');
    });

    it('formats local calendar dates without UTC drift', () => {
      const d = new Date(2026, 10, 5, 23, 30, 0);
      expect(localEMFDateString(d)).toBe('2026-11-05');
    });

    it('merges portable EMF assessments safely without undefined-ID collisions and invalidates stale comparisons', () => {
      const target: { emfAssessment?: { assessments?: unknown[]; comparisonInterpretation?: unknown } | null } = {
        emfAssessment: {
          assessments: [{ id: 'a1', date: '2026-09-01', rooms: [] }, { date: '2026-09-02', rooms: [] }],
          comparisonInterpretation: { text: 'Stale comparison' },
        },
      };
      mergeImportedEMFAssessment(target, {
        assessments: [
          { id: 'a1', date: '2026-09-01', rooms: [] },
          { date: '2026-09-10', rooms: [] },
          null,
          'bad',
        ],
      });
      expect(target.emfAssessment!.assessments).toHaveLength(3);
      expect(target.emfAssessment!.comparisonInterpretation).toBeUndefined();
    });
  });

  describe('report privacy and human-readable EMF report formatting', () => {
    it('strips EMF room photos, parser output, edit history, and private fields from clinical reports and AI summaries', () => {
      const richInput = {
        emfAssessment: {
          assessments: [{
            id: 'emf_1',
            date: '2026-04-03',
            label: 'Bedroom check',
            consultant: 'Baubiologie Pro',
            note: 'Measured at night',
            source: { kind: 'emf-import', parserOutput: { secret: 'PRIVATE_PARSER_OUTPUT' } },
            editHistory: [{ snapshot: { secret: 'PRIVATE_HISTORY_SNAPSHOT' } }],
            interpretation: { text: 'PRIVATE_INTERP_TEXT' },
            rooms: [{
              id: 'emfr_1',
              name: 'Master Bedroom',
              location: 'bed pillow',
              sleeping: true,
              measurements: {
                acElectric: { value: 8, unit: 'V/m', meter: 'NFA1000', extension: 'PRIVATE_EXT' },
                acMagnetic: { value: 5, unit: 'mG' },
              },
              sources: ['WiFi router'],
              mitigations: ['WiFi off at night'],
              note: 'Headboard against wall',
              photos: [{ name: 'bedroom.jpg', mediaType: 'image/jpeg', base64: 'PRIVATE_BASE64_PHOTO_BYTES_12345' }],
            }],
          }],
          comparisonInterpretation: { text: 'PRIVATE_COMPARISON' },
        },
      };

      const captured = captureReportSources(richInput, ['environment']);
      const capturedText = JSON.stringify(captured);
      expect(capturedText).not.toContain('PRIVATE_BASE64_PHOTO_BYTES');
      expect(capturedText).not.toContain('PRIVATE_PARSER_OUTPUT');
      expect(capturedText).not.toContain('PRIVATE_HISTORY_SNAPSHOT');
      expect(capturedText).not.toContain('PRIVATE_INTERP_TEXT');
      expect(capturedText).not.toContain('PRIVATE_COMPARISON');
      expect(capturedText).not.toContain('PRIVATE_EXT');

      const [envSection] = buildExtraReportSections(captured, ['environment'], {
        startDate: '2026-04-01', endDate: '2026-04-30', unitSystem: 'EU',
      });
      const sectionText = JSON.stringify(envSection);
      expect(sectionText).not.toContain('PRIVATE_');
      expect(sectionText).toContain('Master Bedroom (bed pillow) [sleeping]');
      expect(sectionText).toContain('AC Electric Fields: 8 V/m (Severe concern) [NFA1000]');
      expect(sectionText).toContain('AC Magnetic Fields: 5 mG');
      expect(sectionText).not.toContain('5 mG (No concern)');
      expect(sectionText).toContain('Photos are excluded');

      const snapshot = buildReportDataSnapshot({
        importedData: richInput as unknown as ProfileData,
        reportOptions: { sections: ['environment'], startDate: '2026-04-01', endDate: '2026-04-30' },
        unitSystem: 'EU',
      });
      const agentText = formatReportDataForAgent(snapshot);
      expect(agentText).not.toContain('PRIVATE_BASE64_PHOTO_BYTES');
      expect(sanitizeEMFForReport(null)).toBeNull();
      expect(formatReportEMFAssessment(richInput.emfAssessment.assessments[0])).toContain('Headboard against wall');
    });
  });

  describe('AI context assembly and Environment card summaries', () => {
    it('handles unknown measurement keys, non-canonical units, daytime labels, notes, and suppresses stale EMF quick choices when assessments exist', () => {
      state.importedData = createDefaultProfileData();
      setContextSourceEnabled(CONTEXT_SOURCE_IDS.INSIGHT_CARDS, true);
      state.importedData.environment = {
        setting: 'urban',
        emf: ['Legacy quick EMF source'],
        emfMitigation: ['Legacy quick mitigation'],
      };
      state.importedData.emfAssessment = {
        assessments: [{
          id: 'emf_ctx',
          date: '2026-10-20',
          label: 'Home survey',
          note: 'Overall note',
          rooms: [{
            id: 'emfr_ctx',
            name: 'Office',
            sleeping: false,
            note: 'Desk near breaker',
            measurements: {
              acElectric: { value: 2, unit: 'V/m' },
              acMagnetic: { value: 5, unit: 'mG' },
              unknownLegacyType: { value: 99, unit: 'foo' },
            },
            sources: ['electrical panel'],
            mitigations: [],
          }],
        }],
      };

      const ctx = buildLabContext({ ignoreContextToggles: true });
      expect(ctx).not.toContain('Legacy quick EMF source');
      expect(ctx).not.toContain('Legacy quick mitigation');
      expect(ctx).toContain('Office [daytime area]');
      expect(ctx).toContain('AC Electric Fields: 2 V/m — No concern');
      expect(ctx).toContain('AC Magnetic Fields: 5 mG\n');
      expect(ctx).not.toContain('5 mG — No concern');
      expect(ctx).toContain('Room notes: Desk near breaker');
      expect(ctx).toContain('Notes: Overall note');

      const summary = getEnvironmentSummary(state.importedData.environment);
      expect(summary).toContain('EMF: 1 assessment');
      expect(summary).not.toContain('1 EMF source');
      expect(summary).not.toContain('1 EMF mitigation');
    });

    it('retains self-reported EMF quick choices when no saved assessments exist', () => {
      state.importedData = createDefaultProfileData();
      setContextSourceEnabled(CONTEXT_SOURCE_IDS.INSIGHT_CARDS, true);
      state.importedData.environment = {
        emf: ['WiFi router nearby'],
        emfMitigation: ['WiFi off at night'],
      };
      state.importedData.emfAssessment = null;

      const ctx = buildLabContext({ ignoreContextToggles: true });
      expect(ctx).toContain('EMF exposure: WiFi router nearby');
      expect(ctx).toContain('EMF mitigation: WiFi off at night');
      const summary = getEnvironmentSummary(state.importedData.environment);
      expect(summary).toContain('1 EMF source');
      expect(summary).toContain('1 EMF mitigation');
    });
  });

  describe('editor lifecycle, custom room trimming, and PDF import flow', () => {
    let profile: string;
    let key: string;
    let savedCallbacks: Record<string, unknown>;

    beforeEach(async () => {
      profile = `emf-audit-${crypto.randomUUID()}`;
      key = profileStorageKey(profile, 'imported');
      localStorage.setItem('labcharts-active-profile', profile);
      localStorage.setItem('labcharts-show-product-recs', 'false');
      state.currentProfile = profile;
      state.importedData = createDefaultProfileData();
      state.importedData.emfAssessment = {
        assessments: [
          { id: 'a1', date: '2026-10-01', label: 'First', rooms: [{ id: 'r1', name: 'Bedroom', sleeping: true, measurements: {} }, { id: 'r2', name: 'Office', sleeping: false, measurements: {} }] },
          { id: 'a2', date: '2026-10-15', label: 'Second', rooms: [{ id: 'r3', name: 'Bedroom', sleeping: true, measurements: {} }] },
        ],
      };
      expect(await saveImportedData()).toBe(true);
      document.body.innerHTML = '<div id="modal-overlay" class="show"><div id="detail-modal"></div></div>';
      savedCallbacks = editor.configureEMFEditor({ closeModal: vi.fn() });
    });

    afterEach(async () => {
      editor.configureEMFEditor(savedCallbacks);
      await storage.encryptedRemoveItem(key);
    });

    it('exits stale compareMode and resets activeRoomIdx when deep-linking to an assessment', () => {
      editor.emfEditorState.compareMode = true;
      editor.emfEditorState.activeRoomIdx = 1;
      editor.openEMFAssessmentEditor({ assessmentId: 'a2' });
      expect(editor.emfEditorState.compareMode).toBe(false);
      expect(editor.emfEditorState.activeRoomIdx).toBe(0);
      expect(editor.emfEditorState.editingAssessmentId).toBe('a2');
      expect(document.querySelector('.emf-compare-table')).toBeNull();
      expect(document.querySelector('.emf-assessment-card.expanded')).not.toBeNull();
    });

    it('rejects whitespace-only custom room names in handleEMFRoomDropdown', async () => {
      editor.openEMFAssessmentEditor({ assessmentId: 'a1' });
      vi.spyOn(utils, 'showPromptDialog').mockResolvedValueOnce('   ');
      const selectEl = { value: '_custom' };
      expect(await controller.handleEMFRoomDropdown('a1', 0, '_custom', selectEl)).toBe(false);
      expect(selectEl.value).toBe('_room_0');
      expect(state.importedData.emfAssessment!.assessments[0]!.rooms).toHaveLength(2);
    });

    it('preserves non-canonical units and withholds severity dots and deltas in the expanded editor and comparison table', () => {
      state.importedData.emfAssessment = {
        assessments: [
          {
            id: 'legacy-before',
            date: '2026-10-01',
            label: 'Before',
            rooms: [{ id: 'rb', name: 'Bedroom', sleeping: true, measurements: { acMagnetic: { value: 5, unit: 'mG' } } }],
          },
          {
            id: 'legacy-after',
            date: '2026-10-15',
            label: 'After',
            rooms: [{ id: 'ra', name: 'Bedroom', sleeping: true, measurements: { acMagnetic: { value: 100, unit: 'nT' } } }],
          },
        ],
      };

      editor.openEMFAssessmentEditor({ assessmentId: 'legacy-before' });
      const acMagRow = document.querySelector('[data-emf-measurement-type="acMagnetic"]')?.closest('.emf-measurement-row');
      expect(acMagRow?.querySelector('.emf-measurement-unit')?.textContent).toBe('mG');
      expect(acMagRow?.querySelector('.emf-severity-dot')).toBeNull();

      editor.emfEditorState.compareMode = true;
      editor.emfEditorState.editingAssessmentId = null;
      editor.renderEMFEditor(document.getElementById('detail-modal'));
      const acMagCell = document.querySelectorAll('.emf-compare-table tbody tr')[0]?.querySelectorAll('.emf-compare-cell')[1];
      expect(acMagCell?.textContent).toContain('5 mG');
      expect(acMagCell?.textContent).toContain('≠');
      expect(acMagCell?.textContent).toContain('100');
      expect(acMagCell?.innerHTML).not.toContain('var(--green)');
      expect(acMagCell?.innerHTML).not.toContain('var(--red)');
    });

    it('normalizes convertible units and honors explicit sleeping booleans during PDF import', async () => {
      editor.openEMFAssessmentEditor({ assessmentId: 'a1' });
      vi.spyOn(pdf, 'extractPDFText').mockResolvedValue('Synthetic EMF consultant PDF with measurements.');
      vi.spyOn(pii, 'checkOllamaPII').mockResolvedValue({ available: false, models: [] });
      vi.spyOn(pii, 'reviewPIIBeforeSend').mockImplementation(async (orig, opts) => opts?.obfuscatedText ?? orig);
      const model = vi.fn(async () => ({
        text: '<think>Convert {0.5 mG -> 50 nT}</think>```json\n{"date":"2026-10-25","consultant":"Surveyor","rooms":[{"name":"Master Bedroom","sleeping":true,"measurements":{"acMagnetic":{"value":0.5,"unit":"mG"},"rfMicrowave":{"value":20,"unit":"μW/m²"}}},{"name":"Guest Study","sleeping":false,"measurements":{"acElectric":{"value":2,"unit":"V/m"}}}]}\n```',
      }));
      const prevAI = controller.configureEMFAIDeps({ hasAIProvider: () => true, callClaudeAPI: model });
      try {
        await controller.handleEMFPDF(new File(['pdf'], 'survey.pdf', { type: 'application/pdf' }));
        const confirmBtn = document.querySelector<HTMLButtonElement>('#emf-confirm-btn');
        expect(confirmBtn).not.toBeNull();
        expect(document.getElementById('detail-modal')!.textContent).toContain('50');
        expect(document.getElementById('detail-modal')!.textContent).toContain('nT');
        confirmBtn!.click();
        await (await import('../js/emf-native-records.js')).waitForEMFNativeWrites(profile);
        const saved = JSON.parse((await storage.encryptedGetItem(key))!) as ProfileData;
        const imported = saved.emfAssessment!.assessments.find((a: { date: string }) => a.date === '2026-10-25');
        expect(imported).toBeTruthy();
        expect(imported.rooms[0].sleeping).toBe(true);
        expect(imported.rooms[0].measurements.acMagnetic).toMatchObject({ value: 50, unit: 'nT', reportedValue: 0.5, reportedUnit: 'mG' });
        expect(imported.rooms[0].measurements.rfMicrowave).toMatchObject({ value: 20, unit: 'µW/m²' });
        expect(imported.rooms[1].sleeping).toBe(false);
      } finally {
        controller.configureEMFAIDeps(prevAI);
      }
    });
  });
});
