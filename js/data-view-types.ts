import type { MarkerBaseline } from './marker-baseline.js';
import type { LabViewCollections } from './lab-view-collections.js';

/** Numeric marker projection used by custom-marker and calculated-marker helpers. */
export type MarkerValues = Array<number | null | undefined>;
export interface MarkerViewRange {
  min: number | null;
  max: number | null;
}
export interface MarkerViewDefinition {
  name?: string | undefined;
  unit?: string | undefined;
  refMin?: number | null | undefined;
  refMax?: number | null | undefined;
  optimalMin?: number | null | undefined;
  optimalMax?: number | null | undefined;
  values?: MarkerValues;
  /** Inputs used by an automatic value at each date; @ keys are context sources. */
  contextDependencies?: readonly (readonly string[])[];
  custom?: boolean;
  hidden?: unknown;
  contextRefRanges?: Array<MarkerViewRange | null | undefined>;
  contextRangeLabels?: Array<string | null | undefined>;
  contextOptimalRanges?: Array<MarkerViewRange | null | undefined>;
  contextOptimalRangeLabels?: Array<string | null | undefined>;
  phaseLabels?: Array<string | null | undefined>;
  phaseDisplayLabels?: Array<string | null | undefined>;
  phaseCycleDays?: Array<number | null | undefined>;
  phaseSources?: Array<string | null | undefined>;
  /** Dates whose report-only value has an unverified unit/shear convention and must not be rescaled. */
  unverifiedConventionDates?: Array<boolean | null | undefined>;
  /** Context source slugs required to disclose each date's contextual range/label to AI. */
  contextGuidanceSources?: Array<readonly string[] | null | undefined>;
  specimen?: unknown;
  method?: unknown;
  referenceSampleTime?: unknown;
  referenceRangeSource?: unknown;
  optimalRangeSource?: unknown;
}
export interface MarkerViewCategory {
  label: string;
  icon: string;
  singlePoint?: boolean;
  group?: string | null;
  /** Stable source permission group, independent of an editable display label. */
  contextGroup?: string;
  markers: Record<string, MarkerViewDefinition>;
}
export interface MarkerViewData {
  categories: Record<string, MarkerViewCategory>;
  phaseLabels?: Array<string | null | undefined>;
  phaseDisplayLabels?: Array<string | null | undefined>;
  phaseCycleDays?: Array<number | null | undefined>;
  phaseSources?: Array<string | null | undefined>;
}
export interface CustomMarkerViewDefinition extends MarkerViewDefinition {
  categoryLabel?: string;
  contextGroup?: string;
  icon?: string | undefined;
  singlePoint?: boolean;
  group?: string | null;
}

/** Populated marker projection consumed by ranges, charts, chat, and reports. */
export interface ActiveMarker extends MarkerViewDefinition {
  values: Array<number | null>;
  contextSampleCount?: number | null;
  personalBaselines?: Array<MarkerBaseline | null>;
  refMin_f?: number | null;
  refMax_f?: number | null;
  singlePoint?: boolean;
  singleDate?: string | null;
  singleDateLabel?: string | null;
  markerId?: string;
  nativeCategoryKey?: string;
  displayCategoryKey?: string;
  storageDotKey?: string;
  rangePolicy?: string;
  phaseRefRanges?: Array<(MarkerViewRange & {label?: string; phaseSource?: string; cycleDay?: number | null}) | null | undefined>;
  phaseLabels?: Array<string | null | undefined>;
  phaseDisplayLabels?: Array<string | null | undefined>;
  phaseCycleDays?: Array<number | null | undefined>;
  phaseSources?: Array<string | null | undefined>;
  contextOptimalRanges?: Array<MarkerViewRange | null | undefined>;
  contextOptimalRangeLabels?: Array<string | null | undefined>;
  [key: string]: unknown;
}
export interface ActiveCategory extends MarkerViewCategory {
  markers: Record<string, ActiveMarker>;
  singleDate?: string | null;
  singleDateLabel?: string | null;
  [key: string]: unknown;
}
export interface ActiveData extends MarkerViewData {
  categories: Record<string, ActiveCategory>;
  dates: string[];
  dateLabels: string[];
  /** AI-only projection: derivation must not recreate a withheld marker. */
  contextExcludedMarkers?: readonly string[];
  entryContextByDate?: Record<string, import('../types/lab-data.js').LabCollectionContext>;
  /** Local projection only. Missing keys on a split date have no known collection. */
  labCollections?: LabViewCollections;
  phaseLabels?: Array<string | null | undefined>;
  phaseDisplayLabels?: Array<string | null | undefined>;
  phaseCycleDays?: Array<number | null | undefined>;
  phaseSources?: Array<string | null | undefined>;
}
