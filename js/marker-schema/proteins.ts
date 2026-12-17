import type { MarkerCategory } from './types.js';

// Stable built-in proteins marker category.

export const PROTEINS_CATEGORY = {
  label: "Proteins & Inflammation", icon: "\uD83D\uDEE1\uFE0F",
  markers: {
    hsCRP: { name: "hs-CRP", unit: "mg/l", refMin: 0.00, refMax: 3.00, desc: "High-sensitivity C-reactive protein; a key marker of systemic inflammation and independent predictor of cardiovascular events." },
    crp: { name: "CRP", unit: "mg/l", refMin: 0.00, refMax: 5.00, desc: "C-reactive protein; produced by the liver in response to inflammation. Standard assay with lower sensitivity than hs-CRP. Elevated in infections, autoimmune conditions, and tissue injury." },
    totalProtein: { name: "Total Protein", unit: "g/l", refMin: 64.0, refMax: 83.0, desc: "Sum of albumin and globulins in blood; reflects nutritional status, liver function, and immune system activity." },
    albumin: { name: "Albumin", unit: "g/l", refMin: 35.0, refMax: 52.0, desc: "The most abundant blood protein made by the liver; low levels indicate malnutrition, liver disease, or chronic inflammation." },
    globulin: { name: "Globulin", unit: "g/l", refMin: 20.0, refMax: 35.0, desc: "Combined non-albumin proteins, often calculated as total protein minus albumin; changes can reflect immune, liver, or protein-loss conditions." },
    esr: { name: "ESR", unit: "mm/h", refMin: 0, refMax: 15, refMax_f: 20, desc: "Erythrocyte sedimentation rate, a nonspecific inflammation marker influenced by age, sex, anemia, pregnancy, and laboratory method." },
    ceruloplasmin: { name: "Ceruloplasmin", unit: "g/l", refMin: 0.15, refMax: 0.30, desc: "A copper-carrying protein produced by the liver; low levels suggest Wilson disease, high levels indicate inflammation." },
    neurofilamentLight: { name: "Neurofilament Light", unit: "pg/ml", refMin: null, refMax: 12, desc: "Plasma axonal-injury marker. The dashboard uses age-specific assay upper limits when date of birth is available, but the reporting laboratory, specimen type, assay platform, kidney function, and clinical neurologic context take priority; no wellness optimum is claimed." },
    lbp: { name: "Lipopolysaccharide-Binding Protein (LBP)", unit: "mg/l", refMin: null, refMax: 10, desc: "Acute-phase hepatic protein that binds bacterial endotoxin (LPS) and delivers it to CD14/TLR4 immune receptors; elevated concentrations can reflect gut-barrier endotoxin translocation or systemic inflammation. Assay intervals vary across platforms (typically up to 10–15 mg/L or µg/mL), so the reporting laboratory takes priority." }
  }
} satisfies MarkerCategory;
