import type { ScoreCopy } from './biology-score-types.js';

// Biology Score questions and scope boundaries. Core and additional panels come from the shared input contract.

export const BIOLOGY_SCORE_COPY: Record<string, ScoreCopy> = {
  biologicalCoherence: {
    scopeLabel: '11 baseline domains',
    question: 'Across your available baseline domains, where are markers well-aligned and where is follow-up most useful?',
    boundary: 'Combines available baseline domains into a single pattern overview. Domains remain inspectable individually; this is a range-fit summary, not a clinical diagnosis.',
  },
  metabolicFlexibility: {
    scopeLabel: 'Fasting glucose–insulin & TyG',
    question: 'How do fasting glucose, insulin sensitivity, and triglyceride/HDL balance fit together?',
  },
  thyroidCoherence: {
    scopeLabel: 'TSH, Free T4 & Free T3',
    question: 'How do TSH, Free T4, and Free T3 fit together, and what clinical or assay context explains any disagreement?',
  },
  cardiovascularLipoprotein: {
    scopeLabel: 'ApoB & metabolic lipids',
    question: 'What do ApoB, Non-HDL/LDL, AIP/triglycerides, and Lp(a) show about lipoprotein and metabolic-lipid balance?',
  },
  redoxStress: {
    scopeLabel: 'CRP & systemic inflammation',
    question: 'Is there an acute or low-grade inflammatory pattern that deserves follow-up or explains shifts in other labs?',
  },
  ironHandling: {
    scopeLabel: 'Storage, transport & red cells',
    question: 'Do iron stores (ferritin), transferrin saturation, and hemoglobin tell the same story?',
  },
  oneCarbonCoherence: {
    scopeLabel: 'Homocysteine & B vitamins',
    question: 'Do homocysteine, B12, folate, and blood counts show consistent one-carbon support?',
  },
  fluidFiltrationCoherence: {
    scopeLabel: 'eGFR, albuminuria & electrolytes',
    question: 'What do kidney filtration, urine albumin, and electrolytes show, and could muscle mass affect creatinine-based estimates?',
  },
  liverBileSignal: {
    scopeLabel: 'Liver enzymes, bile & FIB-4',
    question: 'How do liver enzymes, bilirubin, and fibrosis screening indices fit together?',
  },
  boneMineralSignal: {
    scopeLabel: 'Vitamin D, calcium & bone health',
    question: 'Are vitamin D, calcium-phosphate regulation, magnesium, and bone-density markers aligned?',
  },
  immuneCellBalance: {
    scopeLabel: 'WBC & differential balance',
    question: 'How do white blood cell counts, differential balance, and NLR/SII compare with reference and wellness ranges?',
  },
  hormoneAxis: {
    scopeLabel: 'Sex hormones & pituitary feedback',
    question: 'Are sex hormones and pituitary feedback aligned for this profile’s sex, age, cycle/menopause, and therapy context?',
  },
  lipidMembrane: {
    scopeLabel: 'Assay-specific Omega-3 Index',
    question: 'What does your RBC Omega-3 Index and fatty-acid balance show?',
  },
};

export function getBiologyScoreCopy(scoreId: string): ScoreCopy {
  return BIOLOGY_SCORE_COPY[scoreId] || {};
}
