import { afterEach, describe, expect, it } from 'vitest';

import { state } from '../js/state.js';
import { MARKER_SCHEMA, normalizeToSI } from '../js/schema.js';
import { BIOCHEMISTRY_CATEGORY } from '../js/marker-schema/biochemistry.js';
import { finiteNumericValue, repairProfileMarkerData } from '../js/profile-marker-migrations.js';
import {
  repairCanonicalMarkerAliases,
  repairNamedStandardMarkerAliases,
  type ProfileMarkerData,
} from '../js/profile-marker-alias-migrations.js';
import { migrateProfileData } from '../js/profile-data-migrations.js';
import { populateCalculatedMarkers } from '../js/data-calculated-markers.js';
import type { MarkerViewData } from '../js/data-view-types.js';
import { getAlternateUnitForProfile } from '../js/unit-profiles.js';
import { scanDietForContaminants } from '../js/food-contaminants.js';

const originalState = {
  profileDob: state.profileDob,
  profileSex: state.profileSex,
  importedData: state.importedData,
};

afterEach(() => {
  state.profileDob = originalState.profileDob;
  state.profileSex = originalState.profileSex;
  state.importedData = originalState.importedData;
});

describe('Pass 2 clinical backbone audit regressions', () => {
  describe('1. profile-marker-migrations: strict numeric coercion, unit-suffixed repairs, snapshot/split-day guards', () => {
    it('finiteNumericValue rejects null, undefined, booleans, empty/whitespace strings, and non-finite inputs', () => {
      expect(finiteNumericValue(null)).toBeNull();
      expect(finiteNumericValue(undefined)).toBeNull();
      expect(finiteNumericValue(false)).toBeNull();
      expect(finiteNumericValue(true)).toBeNull();
      expect(finiteNumericValue('')).toBeNull();
      expect(finiteNumericValue('   ')).toBeNull();
      expect(finiteNumericValue(Number.NaN)).toBeNull();
      expect(finiteNumericValue(Number.POSITIVE_INFINITY)).toBeNull();
      expect(finiteNumericValue([])).toBeNull();
      expect(finiteNumericValue({})).toBeNull();

      expect(finiteNumericValue(0)).toBe(0);
      expect(finiteNumericValue(4.25)).toBe(4.25);
      expect(finiteNumericValue('0')).toBe(0);
      expect(finiteNumericValue(' 5.7 ')).toBe(5.7);
    });

    it('never coerces null open bounds (e.g., US HbA1c refMin: null) to 0 or -23.5 mmol/mol', () => {
      const data: ProfileMarkerData = {
        entries: [{
          date: '2026-04-01',
          markers: { 'diabetes.hba1c': 36.6 },
          markerSources: { 'diabetes.hba1c': { snapshotId: 'snap_hba1c' } },
        }],
        importSnapshots: [{
          id: 'snap_hba1c',
          date: '2026-04-01',
          markers: [
            { mappedKey: 'diabetes.hba1c', value: 5.5, unit: '%', refMin: null, refMax: 5.7 },
          ],
        }],
        refOverrides: {
          'diabetes.hba1c': { refMin: null, refMax: 5.7, labRefMin: null, labRefMax: 5.7, refSource: 'import', labRefSnapshotId: 'snap_hba1c' },
        },
      };
      repairProfileMarkerData(data);
      expect(data.refOverrides!['diabetes.hba1c']!.refMin).toBeNull();
      expect(data.refOverrides!['diabetes.hba1c']!.labRefMin).toBeNull();
      expect(data.refOverrides!['diabetes.hba1c']!.refMax).toBeCloseTo(38.8, 1);

      // Even when snapshot has refMin: 0, override refMin: null must not match 0
      const openOverrideData: ProfileMarkerData = {
        entries: [{ date: '2026-04-01', markers: { 'diabetes.hba1c': 36.6 } }],
        importSnapshots: [{
          id: 'snap_hba1c_zero',
          date: '2026-04-01',
          markers: [
            { mappedKey: 'diabetes.hba1c', value: 5.5, unit: '%', refMin: 0, refMax: 5.7 },
          ],
        }],
        refOverrides: {
          'diabetes.hba1c': { refMin: null, refMax: 5.7, refSource: 'import', labRefSnapshotId: 'snap_hba1c_zero' },
        },
      };
      repairProfileMarkerData(openOverrideData);
      expect(openOverrideData.refOverrides!['diabetes.hba1c']!.refMin).toBeNull();
      expect(openOverrideData.refOverrides!['diabetes.hba1c']!.refMax).toBeCloseTo(38.8, 1);
    });

    it('converts convertible unit-suffixed custom markers via normalizeToSI, remaps snapshots/labels/overrides, and skips incompatible units', () => {
      const data: ProfileMarkerData = {
        entries: [{
          date: '2026-05-01',
          markers: {
            'biochemistry.altUL': 30,
            'biochemistry.astCustom': 25,
          },
          markerSources: {
            'biochemistry.altUL': { snapshotId: 'snap_liver' },
            'biochemistry.astCustom': { snapshotId: 'snap_liver' },
          },
        }],
        customMarkers: {
          'biochemistry.altUL': { name: 'ALT (U/L)', unit: 'U/L' },
          'biochemistry.astCustom': { name: 'AST (arb.j.)', unit: 'arb.j.' },
        },
        markerLabels: {
          'biochemistry.altUL': 'ALT custom label',
          'biochemistry.altUL:2026-05-01': 'ALT draw label',
        },
        refOverrides: {
          'biochemistry.altUL': { refMin: 6, refMax: 42, refSource: 'import' },
          'biochemistry.altUL:2026-05-01': { refMin: 6, refMax: 42, refSource: 'import' },
        },
        importSnapshots: [{
          id: 'snap_liver',
          date: '2026-05-01',
          markers: [
            { mappedKey: 'biochemistry.altUL', suggestedKey: null, value: 30, unit: 'U/L', matched: true },
            { mappedKey: 'biochemistry.astCustom', suggestedKey: null, value: 25, unit: 'arb.j.', matched: true },
          ],
        }],
      };

      repairProfileMarkerData(data);

      // Convertible U/L -> µkat/l (÷60)
      expect(data.entries![0]!.markers!['biochemistry.alt']).toBeCloseTo(0.5, 6);
      expect(data.entries![0]!.markers!['biochemistry.altUL']).toBeUndefined();
      expect(data.customMarkers!['biochemistry.altUL']).toBeUndefined();
      expect(data.markerLabels!['biochemistry.alt']).toBe('ALT custom label');
      expect(data.markerLabels!['biochemistry.alt:2026-05-01']).toBe('ALT draw label');
      expect(data.markerLabels!['biochemistry.altUL:2026-05-01']).toBeUndefined();
      expect(data.refOverrides!['biochemistry.alt']!.refMin).toBeCloseTo(0.1, 6);
      expect(data.refOverrides!['biochemistry.alt']!.refMax).toBeCloseTo(0.7, 6);
      expect(data.refOverrides!['biochemistry.alt:2026-05-01']!.refMax).toBeCloseTo(0.7, 6);
      expect(data.refOverrides!['biochemistry.altUL']).toBeUndefined();
      expect(data.importSnapshots![0]!.markers![0]!.mappedKey).toBe('biochemistry.alt');

      // Incompatible arb.j. must NOT be silently adopted/corrupted onto biochemistry.ast
      expect(data.entries![0]!.markers!['biochemistry.astCustom']).toBe(25);
      expect(data.entries![0]!.markers!['biochemistry.ast']).toBeUndefined();
      expect(data.customMarkers!['biochemistry.astCustom']).toBeDefined();
      expect(data.importSnapshots![0]!.markers![1]!.mappedKey).toBe('biochemistry.astCustom');
    });

    it('skips excludedIndices and mismatched labRefSnapshotId in snapshot-backed reference repairs', () => {
      const data: ProfileMarkerData = {
        entries: [{ date: '2026-05-01', markers: { 'hormones.prolactin': 10, 'biochemistry.alt': 0.5 } }],
        importSnapshots: [{
          id: 'snap_old',
          date: '2026-05-01',
          excludedIndices: [0],
          markers: [
            { mappedKey: 'hormones.prolactin', value: 212, unit: 'mIU/l', refMin: 86, refMax: 324 },
            { mappedKey: 'biochemistry.alt', value: 30, unit: 'U/L', refMin: 6, refMax: 42 },
          ],
        }],
        refOverrides: {
          'hormones.prolactin': { refMin: 86, refMax: 324, refSource: 'import' },
          'biochemistry.alt': { refMin: 6, refMax: 42, refSource: 'import', labRefSnapshotId: 'snap_newer' },
        },
      };

      repairProfileMarkerData(data);

      // Excluded index 0 stays untouched
      expect(data.refOverrides!['hormones.prolactin']!.refMax).toBe(324);
      // Mismatched labRefSnapshotId stays untouched
      expect(data.refOverrides!['biochemistry.alt']!.refMax).toBe(42);
    });

    it('repairs whole-percent differential overrides with (0, 1] lower bounds without 100x-corrupting canonical refMin and respects manual refSource', () => {
      const data: ProfileMarkerData = {
        entries: [{
          date: '2026-05-20',
          markers: {
            'differential.eosinophilsPct': 4.1,
            'differential.monocytesPct': 6.0,
            'differential.neutrophilsPct': 55.0,
          },
          markerSources: {
            'differential.eosinophilsPct': { snapshotId: 'snap_diff' },
            'differential.monocytesPct': { snapshotId: 'snap_diff' },
            'differential.neutrophilsPct': { snapshotId: 'snap_diff' },
          },
        }],
        importSnapshots: [{
          id: 'snap_diff',
          date: '2026-05-20',
          markers: [
            { mappedKey: 'differential.eosinophilsPct', value: 4.1, unit: '%', refMin: 0.5, refMax: 5 },
            { mappedKey: 'differential.monocytesPct', value: 6.0, unit: '%', refMin: 0.1, refMax: 12 },
            { mappedKey: 'differential.neutrophilsPct', value: 55.0, unit: '%', refMin: 40, refMax: 70 },
          ],
        }],
        refOverrides: {
          // Unconverted (0, 1] refMin: 0.5 with refMax: 5 should convert to 0.005
          'differential.eosinophilsPct': { refMin: 0.5, refMax: 5, labRefMin: 0.5, labRefMax: 5, refSource: 'import', labRefSnapshotId: 'snap_diff' },
          // Already canonical refMin: 0.001 with snapshot refMin: 0.1 (<= schemaRefMax 0.12) must NOT be 100x corrupted back to 0.1
          'differential.monocytesPct': { refMin: 0.001, refMax: 0.12, labRefMin: 0.001, labRefMax: 0.12, refSource: 'import', labRefSnapshotId: 'snap_diff' },
          // Manual active refMin/refMax must be preserved while labRefMin/labRefMax are repaired
          'differential.neutrophilsPct': { refMin: 40, refMax: 70, labRefMin: 40, labRefMax: 70, refSource: 'manual', labRefSnapshotId: 'snap_diff' },
        },
      };

      repairProfileMarkerData(data);

      expect(data.refOverrides!['differential.eosinophilsPct']!.refMin).toBeCloseTo(0.005, 6);
      expect(data.refOverrides!['differential.eosinophilsPct']!.refMax).toBeCloseTo(0.05, 6);
      expect(data.refOverrides!['differential.monocytesPct']!.refMin).toBeCloseTo(0.001, 6);
      expect(data.refOverrides!['differential.monocytesPct']!.refMax).toBeCloseTo(0.12, 6);
      expect(data.refOverrides!['differential.neutrophilsPct']!.refMin).toBe(40);
      expect(data.refOverrides!['differential.neutrophilsPct']!.refMax).toBe(70);
      expect(data.refOverrides!['differential.neutrophilsPct']!.labRefMin).toBeCloseTo(0.4, 6);
      expect(data.refOverrides!['differential.neutrophilsPct']!.labRefMax).toBeCloseTo(0.7, 6);
    });

    it('prevents split-day panel and manual-edit clobbering across fraction percent, newly standardized, and Spadia migrations and retains customMarkers while unconverted entries remain', () => {
      const data: ProfileMarkerData = {
        entries: [
          {
            date: '2026-06-01',
            markers: {
              'differential.eosinophilsPct': 4.1,
              'differential.basophilsPct': 0.8,
              'biochemistry.lactate': 18.016,
              'biochemistry.pyruvate': 0.8806,
              'fattyAcids.omega3Index': 7.1,
              'fattyAcids.epaC20_5': 0.9,
            },
            markerSources: {
              'differential.eosinophilsPct': { snapshotId: 'snap_am' },
              'differential.basophilsPct': { snapshotId: 'snap_am' },
              'biochemistry.lactate': { snapshotId: 'snap_am' },
              'biochemistry.pyruvate': { snapshotId: 'snap_am' },
              'fattyAcids.omega3Index': { snapshotId: 'snap_spadia' },
              'fattyAcids.epaC20_5': { snapshotId: 'snap_spadia' },
            },
          },
          {
            // Split-day PM panel owned by a different snapshot: must NOT be clobbered by AM snapshot date fallback
            date: '2026-06-01',
            markers: {
              'differential.eosinophilsPct': 4.1,
              'biochemistry.lactate': 18.016,
              'fattyAcids.omega3Index': 7.1,
            },
            markerSources: {
              'differential.eosinophilsPct': { snapshotId: 'snap_pm_other' },
              'biochemistry.lactate': { snapshotId: 'snap_pm_other' },
              'fattyAcids.omega3Index': { snapshotId: 'snap_other_lab' },
            },
          },
          {
            // Manually edited entry on the same date: must NOT be clobbered
            date: '2026-06-01',
            markers: {
              'differential.eosinophilsPct': 4.1,
              'biochemistry.lactate': 18.016,
              'fattyAcids.omega3Index': 7.1,
            },
            markerSources: {
              'differential.eosinophilsPct': { manuallyEdited: true },
              'biochemistry.lactate': { manuallyEdited: true },
              'fattyAcids.omega3Index': { manuallyEdited: true },
            },
          },
        ],
        customMarkers: {
          'differential.eosinophilsPct': { name: 'Eosinophils %', unit: '%', refMin: 0, refMax: 5 },
          'differential.basophilsPct': { name: 'Basophils %', unit: '%', refMin: 0, refMax: 2 },
          'biochemistry.lactate': { name: 'Lactate', unit: 'mg/dL', refMin: 4.5, refMax: 19.8 },
          'biochemistry.pyruvate': { name: 'Pyruvate', unit: 'mg/dL', refMin: 0.3, refMax: 0.9 },
          'fattyAcids.omega3Index': { name: 'Omega-3 Index', unit: '%', categoryLabel: 'Fatty Acids', group: 'Fatty Acids' },
          'fattyAcids.epaC20_5': { name: 'EPA C20:5', unit: '%', categoryLabel: 'Fatty Acids', group: 'Fatty Acids' },
        },
        refOverrides: {
          'biochemistry.lactate': { refMin: 4.5, refMax: 19.8, labRefMin: 4.5, labRefMax: 19.8, refSource: 'manual' },
        },
        importSnapshots: [
          {
            id: 'snap_am',
            date: '2026-06-01',
            excludedIndices: [2, 3],
            markers: [
              { mappedKey: 'differential.eosinophilsPct', value: 4.1, unit: '%', refMin: 0, refMax: 5 },
              { mappedKey: 'biochemistry.lactate', value: 18.016, unit: 'mg/dL', refMin: 4.5, refMax: 19.8 },
              { mappedKey: 'biochemistry.pyruvate', value: 0.8806, unit: 'mg/dL' },
              { mappedKey: 'differential.basophilsPct', value: 0.8, unit: '%', refMin: 0, refMax: 2 },
            ],
          },
          {
            id: 'snap_spadia',
            date: '2026-06-01',
            fileName: 'Spadia Fatty Acids.pdf',
            excludedIndices: [1],
            markers: [
              { mappedKey: 'fattyAcids.omega3Index', value: 7.1, unit: '%', suggestedCategoryLabel: 'Spadia', suggestedGroup: 'Fatty Acids' },
              { mappedKey: 'fattyAcids.epaC20_5', value: 0.9, unit: '%', suggestedCategoryLabel: 'Spadia', suggestedGroup: 'Fatty Acids' },
            ],
          },
        ],
      };

      repairProfileMarkerData(data);

      // Snapshot-owned AM entry converted/remapped; excluded indices skipped
      expect(data.entries![0]!.markers!['differential.eosinophilsPct']).toBeCloseTo(0.041, 6);
      expect(data.entries![0]!.markers!['differential.basophilsPct']).toBe(0.8);
      expect(data.entries![0]!.markers!['biochemistry.lactate']).toBeCloseTo(2.0, 4);
      expect(data.entries![0]!.markers!['biochemistry.pyruvate']).toBe(0.8806);
      expect(data.entries![0]!.markers!['spadiaFA.omega3Index']).toBe(7.1);
      expect(data.entries![0]!.markers!['fattyAcids.epaC20_5']).toBe(0.9);
      expect(data.entries![0]!.markers!['spadiaFA.epaC20_5']).toBeUndefined();

      // Split-day PM entry owned by another snapshot stayed intact
      expect(data.entries![1]!.markers!['differential.eosinophilsPct']).toBe(4.1);
      expect(data.entries![1]!.markers!['biochemistry.lactate']).toBe(18.016);
      expect(data.entries![1]!.markers!['fattyAcids.omega3Index']).toBe(7.1);
      expect(data.entries![1]!.markers!['spadiaFA.omega3Index']).toBeUndefined();

      // Manually edited entry stayed intact
      expect(data.entries![2]!.markers!['differential.eosinophilsPct']).toBe(4.1);
      expect(data.entries![2]!.markers!['biochemistry.lactate']).toBe(18.016);
      expect(data.entries![2]!.markers!['fattyAcids.omega3Index']).toBe(7.1);

      // Active manual refOverrides untouched while labRefMin/labRefMax repaired
      expect(data.refOverrides!['biochemistry.lactate']!.refMin).toBe(4.5);
      expect(data.refOverrides!['biochemistry.lactate']!.refMax).toBe(19.8);
      expect(data.refOverrides!['biochemistry.lactate']!.labRefMax).toBeCloseTo(19.8 / 9.008, 4);

      // Custom markers retained because unconverted entries remain
      expect(data.customMarkers!['differential.eosinophilsPct']).toBeDefined();
      expect(data.customMarkers!['biochemistry.lactate']).toBeDefined();
    });
  });

  describe('2. profile-marker-alias-migrations: Lp(a) mass routing, unit guards, tombstone safety', () => {
    it('routes mass-unit Lp(a) to lipids.lpAMass with normalization, remaps snapshots, and skips incompatible units', () => {
      const data: ProfileMarkerData = {
        entries: [{
          date: '2026-05-01',
          markers: {
            'lipids.customLpaMgL': 350,
            'lipids.customLpaGL': 0.45,
            'lipids.customBadChol': 28,
          },
        }],
        customMarkers: {
          'lipids.customLpaMgL': { name: 'Lp(a)', unit: 'mg/L' },
          'lipids.customLpaGL': { name: 'Lipoprotein (a)', unit: 'g/L' },
          'lipids.customBadChol': { name: 'Total Cholesterol', unit: '%' },
        },
        refOverrides: {
          'lipids.customLpaMgL': { refMin: 0, refMax: 300, refSource: 'import' },
        },
        importSnapshots: [{
          id: 'snap_lpa',
          date: '2026-05-01',
          markers: [
            { mappedKey: 'lipids.customLpaMgL', suggestedKey: null, value: 350, unit: 'mg/L', matched: true },
          ],
        }],
      };

      repairNamedStandardMarkerAliases(data);

      // First mass Lp(a) converted 350 mg/L -> 35 mg/dL onto lipids.lpAMass
      expect(data.entries![0]!.markers!['lipids.lpAMass']).toBeCloseTo(35, 6);
      expect(data.entries![0]!.markers!['lipids.lpA']).toBeUndefined();
      expect(data.entries![0]!.markers!['lipids.customLpaMgL']).toBeUndefined();
      expect(data.refOverrides!['lipids.lpAMass']!.refMax).toBeCloseTo(30, 6);
      expect(data.importSnapshots![0]!.markers![0]!.mappedKey).toBe('lipids.lpAMass');
      expect(data.customMarkers!['lipids.customLpaMgL']).toBeUndefined();

      // Incompatible '%' unit for Total Cholesterol is skipped
      expect(data.entries![0]!.markers!['lipids.customBadChol']).toBe(28);
      expect(data.entries![0]!.markers!['lipids.cholesterol']).toBeUndefined();
      expect(data.customMarkers!['lipids.customBadChol']).toBeDefined();

      // Separate profile verifying g/L -> mg/dL (0.45 g/L -> 45 mg/dL)
      const gPerLData: ProfileMarkerData = {
        entries: [{ date: '2026-05-01', markers: { 'lipids.customLpaGL': 0.45 } }],
        customMarkers: { 'lipids.customLpaGL': { name: 'Lp(a)', unit: 'g/L' } },
      };
      repairNamedStandardMarkerAliases(gPerLData);
      expect(gPerLData.entries![0]!.markers!['lipids.lpAMass']).toBeCloseTo(45, 6);
    });

    it('carries canonical alias tombstones only when nextKey has no live value and parses ISO timestamps via normalizeTimestamp', () => {
      const isoTime = '2026-01-15T12:00:00Z';
      const expectedMs = Date.parse(isoTime);
      const data: ProfileMarkerData = {
        entries: [
          {
            // Live value already on canonical nextKey: stale old tombstone must NOT be carried onto nextKey
            date: '2026-05-01',
            markers: { 'diabetes.insulin': 7.2 },
            deletedMarkers: { 'hormones.insulin': isoTime },
          },
          {
            // No live value on either key: ISO tombstone must migrate as parsed epoch ms (not 0)
            date: '2026-05-02',
            markers: {},
            deletedMarkers: { 'hormones.insulin': isoTime },
          },
        ],
      };

      repairCanonicalMarkerAliases(data);

      expect(data.entries![0]!.markers!['diabetes.insulin']).toBe(7.2);
      expect(data.entries![0]!.deletedMarkers?.['diabetes.insulin']).toBeUndefined();
      expect(data.entries![0]!.deletedMarkers?.['hormones.insulin']).toBeUndefined();

      expect(data.entries![1]!.deletedMarkers?.['diabetes.insulin']).toBe(expectedMs);
      expect(data.entries![1]!.deletedMarkers?.['hormones.insulin']).toBeUndefined();
    });
  });

  describe('3. profile-data-migrations: FA-prefixed standardLookup excludes urinalysis and uses first-wins', () => {
    it('maps spadiaFA.totalProtein (g/l) to proteins.totalProtein instead of urinalysis.totalProtein', () => {
      const profile = {
        entries: [{
          date: '2026-05-01',
          markers: { 'spadiaFA.totalProtein': 72 },
        }],
        customMarkers: {
          'spadiaFA.totalProtein': { name: 'Total Protein', unit: 'g/l', categoryLabel: 'Spadia' },
        },
      };

      const migrated = migrateProfileData(profile as never);

      expect(migrated.entries[0]!.markers['proteins.totalProtein']).toBe(72);
      expect(migrated.entries[0]!.markers['urinalysis.totalProtein']).toBeUndefined();
      expect(migrated.entries[0]!.markers['spadiaFA.totalProtein']).toBeUndefined();
      expect(migrated.customMarkers['spadiaFA.totalProtein']).toBeUndefined();
    });
  });

  describe('4. data-calculated-markers: FIB-4 preserves existing optimal guidance on non-suppressed dates', () => {
    it('keeps pre-existing per-date contextOptimalRanges/Labels on healthy dates when another date is suppressed', () => {
      state.profileDob = '1955-01-01'; // age 71 in 2026
      state.profileSex = 'male';
      const sortedDates = ['2026-01-10', '2026-02-10'];
      const calculatedMarkers = Object.fromEntries(
        Object.keys(MARKER_SCHEMA.calculatedRatios!.markers).map(key => [key, { values: [null, null] as Array<number | null> }]),
      );
      const data: MarkerViewData = {
        categories: {
          biochemistry: {
            label: 'Biochemistry',
            icon: '',
            markers: {
              ast: { values: [0.5, 0.9] },
              alt: { values: [0.5, 0.7] },
            },
          },
          hematology: {
            label: 'Hematology',
            icon: '',
            markers: {
              platelets: { values: [250, 220] },
            },
          },
          calculatedRatios: {
            label: 'Calculated Ratios',
            icon: '',
            markers: {
              ...calculatedMarkers,
              fib4Index: {
                values: [null, null],
                contextOptimalRanges: [{ min: 0, max: 2.0 }, { min: 0, max: 2.0 }],
                contextOptimalRangeLabels: ['Age 65+ optimal', 'Age 65+ optimal'],
              },
            },
          },
        },
      };

      populateCalculatedMarkers({
        data,
        sortedDates,
        entryContextByDate: {
          '2026-01-10': {},
          '2026-02-10': { acuteIllness: true },
        },
        refOverrides: {},
      });

      const fib4 = data.categories.calculatedRatios!.markers.fib4Index!;
      expect(fib4.contextOptimalRanges).toEqual([{ min: 0, max: 2.0 }, { min: null, max: null }]);
      expect(fib4.contextOptimalRangeLabels).toEqual(['Age 65+ optimal', 'Not validated in acute illness']);
    });
  });

  describe('5. unit-profiles: getAlternateUnitForProfile suppresses empty-unit candidates', () => {
    it('returns null for dimensionless ratios and empty-unit canonical fraction profiles while keeping labeled alternates', () => {
      expect(getAlternateUnitForProfile('calculatedRatios.tgHdlRatio', 1.2, 'EU')).toBeNull();
      expect(getAlternateUnitForProfile('calculatedRatios.tgHdlRatio', 2.75, 'US')).toBeNull();
      expect(getAlternateUnitForProfile('calculatedRatios.ft3ft4Ratio', 0.3, 'EU')).toBeNull();
      expect(getAlternateUnitForProfile('calculatedRatios.ft3ft4Ratio', 2.5, 'US')).toBeNull();
      expect(getAlternateUnitForProfile('differential.neutrophilsPct', 55, 'US')).toBeNull();
      expect(getAlternateUnitForProfile('differential.neutrophilsPct', 55, 'ANZ')).toBeNull();
      // EU mode displaying fraction -> alternate in '%' has a non-empty label
      expect(getAlternateUnitForProfile('differential.neutrophilsPct', 0.55, 'EU')).toEqual({ value: 55, unit: '%' });
    });
  });

  describe('6. marker-schema/biochemistry: egfrCombined uses getbased product name', () => {
    it('replaces stale KitBasis branding with lowercase getbased', () => {
      const desc = BIOCHEMISTRY_CATEGORY.markers.egfrCombined.desc;
      expect(desc).toContain('getbased');
      expect(desc).not.toContain('KitBasis');
    });
  });

  describe('7. food-contaminants: EWG Dirty Dozen ranks run #1–#12', () => {
    it('assigns rank #3 to Kale/Collard/Mustard greens, #11 to Blueberries, and #12 to Potatoes', () => {
      const warnings = scanDietForContaminants({
        breakfast: 'spinach, strawberries, kale, blueberries',
        lunch: 'collard greens, mustard greens, grapes',
        dinner: 'potatoes',
      });
      const pesticideWarnings = warnings.filter(w => w.type === 'pesticide').map(w => w.warning);
      expect(pesticideWarnings).toEqual(expect.arrayContaining([
        expect.stringContaining('Spinach: #1 on EWG Dirty Dozen'),
        expect.stringContaining('Strawberries: #2 on EWG Dirty Dozen'),
        expect.stringContaining('Kale: #3 on EWG Dirty Dozen'),
        expect.stringContaining('Collard greens: #3 on EWG Dirty Dozen'),
        expect.stringContaining('Mustard greens: #3 on EWG Dirty Dozen'),
        expect.stringContaining('Grapes: #4 on EWG Dirty Dozen'),
        expect.stringContaining('Blueberries: #11 on EWG Dirty Dozen'),
        expect.stringContaining('Potatoes: #12 on EWG Dirty Dozen'),
      ]));
      expect(pesticideWarnings.some(text => /#1[34]\b/.test(text))).toBe(false);
    });
  });

  describe('8. schema: hematocrit v2 fraction conversion avoids IEEE 754 noise', () => {
    it('rounds hematology.hematocrit v2 fraction values cleanly with toPrecision(6)', () => {
      expect(normalizeToSI('hematology.hematocrit', 0.29, 'l/l', { unitConversionVersion: 2 })).toBe(29);
      expect(normalizeToSI('hematology.hematocrit', 0.56, 'fraction', { unitConversionVersion: 2 })).toBe(56);
      expect(normalizeToSI('hematology.hematocrit', 0.14, '1', { unitConversionVersion: 2 })).toBe(14);
      expect(normalizeToSI('hematology.hematocrit', 0.415, 'l/l', { unitConversionVersion: 2 })).toBe(41.5);
    });
  });

  describe('9. manualOriginals { value, source } conversion on unit-suffixed & alias migrations', () => {
    it('converts nested numeric value in { value, source } originals while preserving source and true/null states', () => {
      const data = {
        customMarkers: {
          'custom.altUl': { name: 'ALT (U/L)', unit: 'U/L' },
          'custom.lpa': { name: 'Lp(a)', unit: 'mg/L' },
        },
        entries: [
          {
            date: '2026-04-01',
            markers: { 'custom.altUl': 60, 'custom.lpa': 450 },
            manualOriginals: {
              'custom.altUl': { value: 30, source: 'import' },
              'custom.lpa': { value: 300, source: 'import' },
            },
          },
          {
            date: '2026-04-02',
            markers: { 'custom.altUl': 42 },
            manualOriginals: { 'custom.altUl': true },
          },
          {
            date: '2026-04-03',
            markers: { 'custom.altUl': 48 },
            manualOriginals: { 'custom.altUl': null },
          },
        ],
      };

      migrateProfileData(data as never);

      // 30 U/L -> 0.5 µkat/L, preserving source: 'import'
      const altOrig = (data.entries[0]!.manualOriginals as Record<string, unknown>)['biochemistry.alt'] as { value: number; source: string };
      expect(altOrig.source).toBe('import');
      expect(altOrig.value).toBeCloseTo(0.5, 3);
      // 300 mg/L -> 30 mg/dL, preserving source: 'import'
      const lpaOrig = (data.entries[0]!.manualOriginals as Record<string, unknown>)['lipids.lpAMass'] as { value: number; source: string };
      expect(lpaOrig.source).toBe('import');
      expect(lpaOrig.value).toBeCloseTo(30, 3);
      // true and null sentinels stay unchanged
      expect((data.entries[1]!.manualOriginals as Record<string, unknown>)['biochemistry.alt']).toBe(true);
      expect((data.entries[2]!.manualOriginals as Record<string, unknown>)['biochemistry.alt']).toBeNull();
    });
  });
});
