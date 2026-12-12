import type { ScoreInput } from './biology-score-types.js';

// biology-score-mappings.ts — canonical marker mappings for thyroid and iron Biology Scores.

export const CUSTOM_BIOLOGY_SCORE_MAPPINGS: Record<string, ScoreInput[]> = {
  thyroidCoherence: [
    { key: 'tsh', label: 'TSH', weight: 1.0, paths: 'thyroid.tsh', core: true, direction: 'band' },
    { key: 'ft4', label: 'Free T4', weight: 1.0, paths: 'thyroid.ft4', core: true, direction: 'band' },
    { key: 'ft3', label: 'Free T3', weight: 1.0, paths: 'thyroid.ft3', direction: 'band' },
    { key: 'tpoAb', label: 'TPO antibodies', weight: 0.4, paths: ['thyroid.tpoAb', 'thyroid.antiTPO', 'thyroid.aTPO'], recencyRequired: false, direction: 'lower-better' },
    { key: 'tgAb', label: 'Thyroglobulin antibodies', weight: 0.3, paths: ['thyroid.tgAb', 'thyroid.antiTG', 'thyroid.aTG'], recencyRequired: false, direction: 'lower-better' },
    { key: 'trab', label: 'TSH receptor antibodies (TRAb)', weight: 0.3, paths: 'thyroid.trab', recencyRequired: false, plannerOptional: false, direction: 'lower-better' },
    { key: 'reverseT3', label: 'Reverse T3', weight: 0.45, paths: ['thyroid.reverseT3', 'thyroid.rT3', 'thyroid.rt3'], plannerOptional: false, contextOnly: 'Reverse T3 adds peripheral thyroid-metabolism context alongside TSH, Free T4, Free T3, illness, and energy availability.' },
  ],
  ironHandling: [
    { key: 'ferritin', label: 'Ferritin', weight: 1.2, paths: 'iron.ferritin', core: true, direction: 'band' },
    { key: 'transferrinSat', label: 'Transferrin saturation', weight: 1.15, paths: 'iron.transferrinSat', core: true, evidenceGroup: 'transport', direction: 'band' },
    { key: 'hgb', label: 'Hemoglobin', weight: 0.85, paths: 'hematology.hemoglobin', core: true, evidenceGroup: 'redCells', direction: 'band' },
    { key: 'mch', label: 'MCH', weight: 0.65, paths: 'hematology.mch', evidenceGroup: 'redCells', direction: 'band' },
    { key: 'mcv', label: 'MCV red-cell size', weight: 0.5, paths: 'hematology.mcv', evidenceGroup: 'redCells', direction: 'band' },
    { key: 'rdw', label: 'RDW-CV', weight: 0.4, paths: ['hematology.rdwcv', 'hematology.rdw'], evidenceGroup: 'redCells', direction: 'lower-better' },
    { key: 'iron', label: 'Serum iron', weight: 0.55, paths: 'iron.iron', evidenceGroup: 'transport', direction: 'band' },
    { key: 'transferrin', label: 'Transferrin', weight: 0.45, paths: 'iron.transferrin', evidenceGroup: 'transport', direction: 'band' },
    { key: 'tibc', label: 'TIBC', weight: 0.35, paths: 'iron.tibc', evidenceGroup: 'transport', direction: 'band' },
    { key: 'sTfR', label: 'Soluble transferrin receptor', weight: 0.55, paths: ['iron.solubleTransferrinReceptor', 'iron.sTfR', 'iron.transferrinReceptor'], direction: 'lower-better' },
    { key: 'hsCrp', label: 'hs-CRP', weight: 0.45, paths: 'proteins.hsCRP', evidenceGroup: 'inflammation', direction: 'lower-better' },
    { key: 'crp', label: 'CRP', weight: 0.45, paths: 'proteins.crp', evidenceGroup: 'inflammation', direction: 'lower-better' },
    { key: 'copper', label: 'Copper', weight: 0.35, paths: 'electrolytes.copper', direction: 'band' },
    { key: 'ceruloplasmin', label: 'Ceruloplasmin', weight: 0.3, paths: 'proteins.ceruloplasmin', direction: 'band' },
  ],
};
