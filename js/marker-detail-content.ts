// marker-detail-content.js — Biological-age and custom-description content helpers

import { getActiveModelId, getAIProvider } from './api.js';
import { callAssistantFeatureAI, getAssistantFeatureIdentity, hasAssistantFeatureProvider } from './ai-feature-routing.js';
import { resolveActiveMarkerPath } from './marker-placement.js';
import { trackUsage } from './schema.js';
import type { ActiveData, MarkerViewDefinition } from './data-view-types.js';
import type { MarkerModalData } from '../types/marker-detail-modal-impl.js';
import type { callCodexFeature } from './agent-feature-inference.js';

type MarkerDescriptionResponse = Partial<Pick<Awaited<ReturnType<typeof callCodexFeature>>, 'text' | 'usage'>>;

export type BioAgeInput = [category: string, key: string, label: string];
export interface BioAgeInputStatus {
  label: string;
  present: boolean;
  kind: string;
}

// Keep these inputs aligned with the PhenoAge and Bortz Age calculations in
// data-calculated-markers.ts so the detail modal can explain missing inputs.
export const BIO_AGE_PHENO_INPUTS: BioAgeInput[] = [
  ['proteins', 'albumin', 'Albumin'],
  ['biochemistry', 'creatinine', 'Creatinine'],
  ['biochemistry', 'glucose', 'Glucose'],
  ['proteins', 'hsCRP', 'hs-CRP'],
  ['differential', 'lymphocytesPct', 'Lymphocytes %'],
  ['hematology', 'mcv', 'MCV'],
  ['hematology', 'rdwcv', 'RDW-CV'],
  ['biochemistry', 'alp', 'ALP'],
  ['hematology', 'wbc', 'WBC'],
];

export const BIO_AGE_BORTZ_INPUTS: BioAgeInput[] = [
  ['proteins', 'albumin', 'Albumin'],
  ['biochemistry', 'alp', 'ALP'],
  ['biochemistry', 'urea', 'Urea'],
  ['lipids', 'cholesterol', 'Cholesterol'],
  ['biochemistry', 'creatinine', 'Creatinine'],
  ['biochemistry', 'cystatinC', 'Cystatin C'],
  ['diabetes', 'hba1c', 'HbA1c'],
  ['proteins', 'hsCRP', 'hs-CRP'],
  ['biochemistry', 'ggt', 'GGT'],
  ['hematology', 'rbc', 'RBC'],
  ['hematology', 'mcv', 'MCV'],
  ['hematology', 'rdwcv', 'RDW-CV'],
  ['differential', 'monocytes', 'Monocytes'],
  ['differential', 'neutrophils', 'Neutrophils'],
  ['differential', 'lymphocytesPct', 'Lymphocytes %'],
  ['biochemistry', 'alt', 'ALT'],
  ['hormones', 'shbg', 'SHBG'],
  ['vitamins', 'vitaminD', 'Vitamin D'],
  ['biochemistry', 'glucose', 'Glucose'],
  ['hematology', 'mch', 'MCH'],
  ['lipids', 'apoAI', 'ApoA-I'],
];

export function bioAgeReferenceIndex(
  data: Partial<Pick<ActiveData, 'dates'>>,
  marker: Pick<MarkerViewDefinition, 'values'> | null | undefined,
  latestPoint: { i: number } | null | undefined,
) {
  if (latestPoint && Number.isInteger(latestPoint.i)) return latestPoint.i;
  const values = marker?.values || [];
  for (let i = values.length - 1; i >= 0; i--) {
    if (values[i] != null) return i;
  }
  return data.dates?.length ? data.dates.length - 1 : -1;
}

export function bioAgeInputStatusAtIndex(
  data: Pick<MarkerModalData, 'categories'>,
  idx: number,
  inputs: BioAgeInput[],
  profileRequirement: BioAgeInputStatus | null = null,
): BioAgeInputStatus[] {
  const positiveInputs = new Set(['hsCRP', 'ggt', 'alt', 'shbg', 'vitaminD']);
  const status = inputs.map(([category, key, label]) => {
    const value = resolveActiveMarkerPath(data.categories, category, key)?.marker?.values?.[idx];
    const nonPositive = value != null && positiveInputs.has(key) && value <= 0;
    return {
      label: nonPositive ? `${label} (positive value required)` : label,
      present: value != null && Number.isFinite(value) && !nonPositive,
      kind: 'marker',
    };
  });
  if (profileRequirement) status.unshift(profileRequirement);
  return status;
}

export async function fetchCustomMarkerDescription(markerId: string, markerName?: unknown, unit?: unknown) {
  const cacheKey = 'labcharts-marker-desc';
  const cache = JSON.parse(localStorage.getItem(cacheKey) || '{}') as Record<string, unknown>;
  if (cache[markerId]) return cache[markerId];
  if (!hasAssistantFeatureProvider()) return null;
  try {
    const result = await callAssistantFeatureAI({
      system: 'You are a concise biomarker reference. Reply with exactly one sentence (max 30 words) explaining what this blood biomarker measures and why it is commonly tracked. No preamble.',
      messages: [{ role: 'user', content: `${markerName} (${unit})` }],
      maxTokens: 100,
    }) as MarkerDescriptionResponse | null | undefined;
    if (result?.usage && !getAssistantFeatureIdentity().subscription) {
      trackUsage(
        getAIProvider(),
        getActiveModelId(),
        result.usage.inputTokens || 0,
        result.usage.outputTokens || 0,
      );
    }
    const text = (result?.text || '').trim();
    if (text) {
      cache[markerId] = text;
      localStorage.setItem(cacheKey, JSON.stringify(cache));
    }
    return text || null;
  } catch {
    return null;
  }
}
