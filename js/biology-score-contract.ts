import type { ScoreDefinition, ScoreInput } from './biology-score-types.js';

// Shared panel contract: computation, marker lists, and the lab planner use this source.
import { CUSTOM_BIOLOGY_SCORE_MAPPINGS } from './biology-score-mappings.js';
export const BIOLOGY_SCORE_VERSION = '2026-12-02.2';

export function getScoreInputs(def: Pick<ScoreDefinition, 'id'> & Partial<Pick<ScoreDefinition, 'inputs'>>): ScoreInput[] {
  return (def.inputs || CUSTOM_BIOLOGY_SCORE_MAPPINGS[def.id] || []).map(original => {
    const input: ScoreInput = { ...original };
    if (!input.evidenceGroup) {
      if (['activeB12', 'b12'].includes(input.key)) input.evidenceGroup = 'b12Status';
      else if (['hsCrp', 'crp'].includes(input.key)) input.evidenceGroup = 'inflammation';
      else input.evidenceGroup = input.coreGroup || input.key;
    }
    return input;
  });
}
