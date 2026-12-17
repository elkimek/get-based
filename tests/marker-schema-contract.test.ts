import type { MarkerCategory, MarkerDefinition } from '../js/marker-schema/types.js';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { MARKER_SCHEMA as directMarkerSchema } from '../js/marker-schema.js';
import { MARKER_SCHEMA as authoredMarkerSchema } from '../js/marker-schema/index.js';
import { MARKER_SCHEMA as facadeMarkerSchema, OPTIMAL_RANGES } from '../js/schema.js';

const EXPECTED_CATEGORIES = [
  'biochemistry',
  'hormones',
  'electrolytes',
  'lipids',
  'iron',
  'proteins',
  'thyroid',
  'vitamins',
  'diabetes',
  'tumorMarkers',
  'coagulation',
  'hematology',
  'differential',
  'lymphocyteSubsets',
  'boneMetabolism',
  'urinalysis',
  'cardiac',
  'bodyComposition',
  'boneDensity',
  'calculatedRatios',
];

const CATEGORY_MODULES = {
  biochemistry: '../js/marker-schema/biochemistry.js',
  hormones: '../js/marker-schema/hormones.js',
  electrolytes: '../js/marker-schema/electrolytes.js',
  lipids: '../js/marker-schema/lipids.js',
  iron: '../js/marker-schema/iron.js',
  proteins: '../js/marker-schema/proteins.js',
  thyroid: '../js/marker-schema/thyroid.js',
  vitamins: '../js/marker-schema/vitamins.js',
  diabetes: '../js/marker-schema/diabetes.js',
  tumorMarkers: '../js/marker-schema/tumor-markers.js',
  coagulation: '../js/marker-schema/coagulation.js',
  hematology: '../js/marker-schema/hematology.js',
  differential: '../js/marker-schema/differential.js',
  lymphocyteSubsets: '../js/marker-schema/lymphocyte-subsets.js',
  boneMetabolism: '../js/marker-schema/bone-metabolism.js',
  urinalysis: '../js/marker-schema/urinalysis.js',
  cardiac: '../js/marker-schema/cardiac.js',
  bodyComposition: '../js/marker-schema/body-composition.js',
  boneDensity: '../js/marker-schema/bone-density.js',
  calculatedRatios: '../js/marker-schema/calculated-ratios.js',
};

function markerDotKeys(schema: Record<string, MarkerCategory>) {
  return Object.entries(schema).flatMap(([categoryKey, category]) =>
    Object.keys(category.markers || {}).map(markerKey => `${categoryKey}.${markerKey}`));
}

function markerEntries(schema: Record<string, MarkerCategory>): Array<[string, MarkerDefinition]> {
  return Object.entries(schema).flatMap(([categoryKey, category]) =>
    Object.entries(category.markers || {}).map(([markerKey, marker]) => [
      `${categoryKey}.${markerKey}`,
      marker,
    ]));
}

function hasStaticRange(marker: MarkerDefinition) {
  return marker.refMin != null || marker.refMax != null;
}

describe('marker schema compatibility contract', () => {
  it('keeps schema.js as the stable compatibility facade', () => {
    expect(facadeMarkerSchema).toBe(directMarkerSchema);
  });

  it('keeps the generated runtime catalog aligned with category sources', () => {
    expect(directMarkerSchema).toEqual(authoredMarkerSchema);
  });

  it('composes every category module without cloning its definitions', async () => {
    for (const [categoryKey, modulePath] of Object.entries(CATEGORY_MODULES)) {
      const categoryExports = Object.values(await import(modulePath));
      expect(categoryExports).toHaveLength(1);
      expect(authoredMarkerSchema[categoryKey as keyof typeof authoredMarkerSchema]).toBe(categoryExports[0]);
    }
  });

  it('preserves the existing built-in catalog exactly', () => {
    const dotKeys = markerDotKeys(facadeMarkerSchema);
    // Intentional catalog edits must update this checksum in the same reviewed change.
    // A file move or structural refactor must not update it.
    const checksum = createHash('sha256')
      .update(JSON.stringify(facadeMarkerSchema))
      .digest('hex');

    expect(Object.keys(facadeMarkerSchema)).toEqual(EXPECTED_CATEGORIES);
    expect(dotKeys).toHaveLength(222);
    expect(new Set(dotKeys).size).toBe(dotKeys.length);
    expect(checksum).toBe('c1e3d40b4c8b87d10000f3545a0ca51162fed94918117916a0ce8a332e3db199');
  });

  it('accounts for reference-range coverage across every built-in marker', () => {
    const entries = markerEntries(facadeMarkerSchema);
    const unaccounted = entries
      .filter(([, marker]) => !hasStaticRange(marker) && marker.rangePolicy !== 'contextual')
      .map(([dotKey]) => dotKey);
    const contextual = entries
      .filter(([, marker]) => marker.rangePolicy === 'contextual')
      .map(([dotKey]) => dotKey);

    expect(unaccounted).toEqual([]);
    expect(contextual).toEqual([
      'biochemistry.egfrCombined',
      'hematology.immatureGranulocytesPct',
      'lymphocyteSubsets.cd3',
      'lymphocyteSubsets.cd4',
      'lymphocyteSubsets.cd8',
      'lymphocyteSubsets.cd19',
      'lymphocyteSubsets.nkCells',
      'lymphocyteSubsets.cd3Pct',
      'lymphocyteSubsets.cd4Pct',
      'lymphocyteSubsets.cd8Pct',
      'lymphocyteSubsets.cd19Pct',
      'lymphocyteSubsets.nkCellsPct',
      'bodyComposition.leanMass',
      'bodyComposition.fatMass',
      'bodyComposition.androidFatPct',
      'bodyComposition.gynoidFatPct',
      'boneDensity.bmdSpine',
      'boneDensity.bmdFemurTotal',
      'boneDensity.bmdFemurNeck',
      'calculatedRatios.cd4Cd8Ratio',
      'calculatedRatios.lmr',
      'calculatedRatios.testosteroneEstradiolRatio',
      'calculatedRatios.lhFshRatio',
      'calculatedRatios.progesteroneEstradiolRatio',
      'calculatedRatios.testosteroneLhRatio',
      'calculatedRatios.testosteroneCortisolRatio',
      'calculatedRatios.dheaSCortisolRatio',
      'calculatedRatios.testosteroneDhtRatio',
      'calculatedRatios.estimatedWholeBloodViscosity',
      'calculatedRatios.phenoAge',
      'calculatedRatios.bortzAge',
      'calculatedRatios.biologicalAge',
    ]);
    for (const [, marker] of entries.filter(([, marker]) => marker.rangePolicy === 'contextual')) {
      expect(marker.refMin).toBeNull();
      expect(marker.refMax).toBeNull();
      expect(marker.desc).toMatch(/no universal|rather than a fixed|vary by population|cutoff|laboratory|analyzer/i);
    }

    const calculatedGuidance = entries
      .filter(([dotKey, marker]) => dotKey.startsWith('calculatedRatios.') && marker.rangePolicy === 'guidance')
      .map(([dotKey]) => dotKey);
    expect(calculatedGuidance).toEqual([
      'calculatedRatios.nlr',
      'calculatedRatios.plr',
      'calculatedRatios.mlr',
      'calculatedRatios.crpHdlRatio',
      'calculatedRatios.atherogenicIndexPlasma',
      'calculatedRatios.tygIndex',
      'calculatedRatios.albuminGlobulinRatio',
      'calculatedRatios.fib4Index',
      'calculatedRatios.systemicImmuneInflammationIndex',
      'calculatedRatios.anionGap',
    ]);
  });

  it('gives every built-in marker an explicit optimal range, reference fallback, or contextual policy', () => {
    const unaccounted = markerEntries(facadeMarkerSchema)
      .filter(([dotKey, marker]) => !OPTIMAL_RANGES[dotKey]
        && !hasStaticRange(marker)
        && marker.rangePolicy !== 'contextual')
      .map(([dotKey]) => dotKey);

    expect(unaccounted).toEqual([]);
  });
});
