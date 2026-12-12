import type { ScoreDefinition } from './biology-score-types.js';

// biology-score-tier2-definitions.ts — immune and endocrine Biology Score definitions.

export const TIER2_BIOLOGY_SCORE_DEFINITIONS = [
  {
    id: 'immuneCellBalance',
    title: 'Immune & Blood Counts',
    kicker: 'CBC differential pattern',
    evidence: 'contextual',
    panelTier: 'minimum',
    coherenceDomain: 'immune',
    coherenceWeight: 0.9,
    summary: 'White-cell count, differential balance, NLR, and SII immune-stress context.',
    inputs: [
      { key: 'wbc', label: 'White blood cells', weight: 1.25, paths: 'hematology.wbc', core: true, direction: 'band' },
      { key: 'neutrophils', label: 'Neutrophils', weight: 1.1, paths: 'differential.neutrophils', core: true, evidenceGroup: 'differential', direction: 'band' },
      { key: 'lymphocytes', label: 'Lymphocytes', weight: 1.1, paths: 'differential.lymphocytes', core: true, evidenceGroup: 'differential', direction: 'band' },
      { key: 'nlr', label: 'Neutrophil/lymphocyte ratio', weight: 0.75, paths: 'calculatedRatios.nlr', evidenceGroup: 'differential', direction: 'band' },
      { key: 'sii', label: 'SII', weight: 0.65, paths: 'calculatedRatios.systemicImmuneInflammationIndex', evidenceGroup: 'differential', direction: 'band' },
      { key: 'monocytes', label: 'Monocytes', weight: 0.55, paths: 'differential.monocytes', evidenceGroup: 'differential', direction: 'band' },
      { key: 'eosinophils', label: 'Eosinophils', weight: 0.45, paths: 'differential.eosinophils', evidenceGroup: 'differential', direction: 'lower-better' },
      { key: 'basophils', label: 'Basophils', weight: 0.25, paths: 'differential.basophils', evidenceGroup: 'differential', direction: 'lower-better' },
      { key: 'platelets', label: 'Platelets', weight: 0.35, paths: 'hematology.platelets', direction: 'band' },
      { key: 'hsCrp', label: 'hs-CRP', weight: 0.45, paths: 'proteins.hsCRP', evidenceGroup: 'inflammation', direction: 'lower-better' },
      { key: 'vitaminD', label: '25-OH vitamin D', weight: 0.25, paths: ['vitamins.vitaminD', 'vitamins.vitaminD3'], direction: 'band' },
    ],
  },
  {
    id: 'hormoneAxis',
    title: 'Hormone Axis',
    kicker: 'Sex + pituitary signaling',
    evidence: 'contextual',
    panelTier: 'minimum',
    coherenceDomain: 'hormones',
    coherenceWeight: 0.95,
    summary: 'Sex-hormone and pituitary-axis balance interpreted with sex, age, cycle state, menopause, and hormone-therapy context.',
    inputs: [
      { key: 'testosterone', label: 'Total testosterone', weight: 1.4, paths: 'hormones.testosterone', sexWeightScale: { female: 0.45 }, core: true, coreSex: ['male'], coreGroup: 'maleAndrogenStatus', coreGroupLabel: 'Male androgen status (total or free testosterone)', evidenceGroup: 'maleAndrogenStatus', direction: 'band' },
      { key: 'freeTestosterone', label: 'Free testosterone', weight: 1.5, paths: 'hormones.freeTestosterone', sexWeightScale: { female: 0.45 }, core: true, coreSex: ['male'], coreGroup: 'maleAndrogenStatus', coreGroupLabel: 'Male androgen status (total or free testosterone)', evidenceGroup: 'maleAndrogenStatus', direction: 'band' },
      { key: 'shbg', label: 'SHBG', weight: 0.55, paths: 'hormones.shbg', core: true, direction: 'band' },
      { key: 'estradiol', label: 'Estradiol', weight: 1.5, paths: 'hormones.estradiol', sexWeightScale: { male: 0.5, female: 1.25 }, core: true, coreSex: ['female'], coreGroup: 'femaleSexHormoneStatus', coreGroupLabel: 'Estradiol with cycle or treatment context', evidenceGroup: 'femaleSexHormoneStatus', direction: 'band' },
      { key: 'lh', label: 'LH', weight: 0.55, paths: 'hormones.lh', core: true, direction: 'band' },
      { key: 'fsh', label: 'FSH', weight: 0.55, paths: 'hormones.fsh', core: true, direction: 'band' },
      { key: 'progesterone', label: 'Progesterone', weight: 0.75, paths: 'hormones.progesterone', sexWeightScale: { male: 0.35, female: 1.4 }, evidenceGroup: 'progesterone', direction: 'band' },
      { key: 'prolactin', label: 'Prolactin', weight: 0.6, paths: 'hormones.prolactin', direction: 'band' },
      { key: 'dht', label: 'DHT', weight: 0.45, paths: ['hormones.dht', 'hormones.dihydrotestosterone', 'custom.dht', 'custom.dihydrotestosterone'], direction: 'band' },
      { key: 'androstenedione', label: 'Androstenedione', weight: 0.35, paths: ['hormones.androstenedione', 'custom.androstenedione'], direction: 'band' },
      { key: 'dheaS', label: 'DHEA-S', weight: 0.55, paths: 'hormones.dheaS', direction: 'band' },
      { key: 'cortisol', label: 'Cortisol', weight: 0.35, paths: ['hormones.cortisol', 'biostarksHormone.cortisol'], direction: 'band' },
    ],
  },
] satisfies ScoreDefinition[];
