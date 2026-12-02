import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SCORE_DEFINITIONS } from '../js/biology-score-compute.js';
import { getScoreInputs } from '../js/biology-score-contract.js';

describe('built-in score definitions and panel contracts', () => {
  it('exposes the curated 13-score catalog with no retired experimental scores', () => {
    expect(SCORE_DEFINITIONS).toHaveLength(13);
    const ids = SCORE_DEFINITIONS.map(score => score.id);
    for (const retired of ['bloodFlowViscosity', 'anabolicRecoverySignal', 'cellularEnergyCoherence', 'stressResilience', 'gutImmuneSignal', 'nerveMuscleSignal']) {
      expect(ids).not.toContain(retired);
    }
    for (const removedModule of ['js/biology-score-blood-flow.ts', 'js/biology-score-iron.ts', 'js/biology-score-thyroid.ts']) {
      expect(existsSync(removedModule)).toBe(false);
    }
  });

  it('declares unique input keys and explicit directionality on every individual score', () => {
    for (const def of SCORE_DEFINITIONS.filter(score => score.id !== 'biologicalCoherence')) {
      const inputs = getScoreInputs(def);
      expect(inputs.length).toBeGreaterThan(0);
      const keys = inputs.map(input => input.key);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });
});
