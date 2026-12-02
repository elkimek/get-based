import type { ScorePart, ScoreProfileContext, ScoreResult } from './biology-score-types.js';

// Biology Score interpretation boundaries, reading links, and deterministic clinical pattern checks.
export const SCORE_METHODS: Record<string, [string, string] | undefined> = {
  biologicalCoherence: ['Weighted range agreement across 11 non-overlapping baseline domains. Coverage is reported separately from biological fit; this is a pattern overview, not a clinical diagnosis.', 'https://www.nhlbi.nih.gov/health/blood-tests'],
  metabolicFlexibility: ['Fasting glucose, insulin/HOMA-IR (or TyG index when insulin is absent), and TG/HDL describe fasting insulin-glucose regulation. HbA1c adds 2–3 month context and can be shifted by iron deficiency or altered red-cell turnover.', 'https://www.niddk.nih.gov/health-information/diagnostic-tests/a1c-test'],
  thyroidCoherence: ['TSH and Free T4 form the equally weighted core; Free T3 and thyroid antibodies add active-hormone and autoimmune context. A same-draw FT3/FT4 ratio is descriptive, not a validated conversion target. Medication timing, illness, and biotin can alter results.', 'https://www.thyroid.org/thyroid-function-tests/'],
  cardiovascularLipoprotein: ['ApoB directly counts atherogenic particles; when ApoB is absent, Non-HDL or LDL cholesterol provides a standard-panel fallback. This is a lipoprotein summary, not an event-risk percentage; Lp(a), blood pressure, smoking, and family history still matter.', 'https://www.lipid.org/resource/role-of-apolipoprotein-b-in-the-clinical-management-of-cardiovascular-risk-in-adults-an-expert-clinical-consensus-from-the-national-lipid-association/'],
  redoxStress: ['hs-CRP or CRP anchors systemic inflammation, with ESR, fibrinogen, NLR, SII, and metabolic markers providing corroborating context. Recent illness, injury, or hard exercise can transiently raise inflammatory markers.', 'https://www.heart.org/en/health-topics/heart-attack/diagnosing-a-heart-attack/inflammation-and-heart-disease'],
  ironHandling: ['Ferritin, transferrin saturation, and hemoglobin anchor iron status. Normal red cells do not exclude depleted stores; inflammation can raise ferritin independently of true iron reserves.', 'https://arupconsult.com/content/iron-deficiency-anemia'],
  oneCarbonCoherence: ['Homocysteine, B12 (active or total), and folate provide one-carbon metabolism context, supported by MMA and Vitamin B6 (PLP). Kidney function affects both homocysteine and MMA.', 'https://ods.od.nih.gov/factsheets/VitaminB12-HealthProfessional/'],
  fluidFiltrationCoherence: ['Filtration requires an interpretable eGFR (70% core weight), with sodium and potassium at 15% each. Low or very high muscle mass can shift creatinine-based eGFR; cystatin-C eGFR provides an alternative route, and UACR adds albuminuria context.', 'https://www.niddk.nih.gov/research-funding/research-programs/kidney-clinical-research-epidemiology/laboratory/factors-affecting-egfr-accuracy/clinical-measurements'],
  liverBileSignal: ['ALT and AST reflect hepatocellular strain while GGT and ALP add biliary context. FIB-4 screens for advanced fibrosis in adults 35+. Exercise, alcohol, bone ALP, and isolated unconjugated bilirubin (Gilbert’s pattern) can shift results.', 'https://www.aasld.org/liver-fellow-network/core-series/back-basics/how-approach-elevated-liver-enzymes'],
  boneMineralSignal: ['25-OH vitamin D and calcium (with same-draw albumin or ionized calcium) form the core, supported by phosphorus, PTH, magnesium, and DEXA bone density or bone-turnover markers when available.', 'https://arupconsult.com/content/hypercalcemia-hypocalcemia'],
  immuneCellBalance: ['White blood cell count, neutrophils, and lymphocytes describe blood-cell balance alongside NLR and SII. Recent infection, allergy, medication, or athletic training can shift counts.', 'https://www.nhlbi.nih.gov/health/blood-tests'],
  hormoneAxis: ['Sex hormones and pituitary signals require age, sex, cycle/menopause, and hormone-therapy context. Range agreement is descriptive and does not substitute for endocrine feedback evaluation.', 'https://www.endocrine.org/clinical-practice-guidelines/testosterone-therapy'],
  lipidMembrane: ['RBC Omega-3 Index reflects long-term EPA + DHA incorporation and depends on specimen and assay. An EPA + DHA sum from an unspecified specimen is not automatically an RBC Omega-3 Index.', 'https://pubmed.ncbi.nlm.nih.gov/15208005/'],
};

export function addScoreInterpretation<Result extends ScoreResult & { id: string; available: ScorePart[]; profileContext?: ScoreProfileContext; attention?: string | undefined }>(score: Result) {
  const hits = new Map(score.available.map(i => [i.key, i]));
  const flags = [...(score.flags || [])];
  const patterns: string[] = [];
  let patternLabel = '';
  const interpretable = (hit: ScorePart | undefined) => !!hit && !hit.profileContextOnly && hit.referenceDirection != null;
  const together = (...items: Array<ScorePart | undefined>) => items.every(interpretable)
    && items.every(hit => hit!.date === items[0]!.date && hit!.collectionIndex === items[0]!.collectionIndex);
  const high = (hit: ScorePart | undefined) => interpretable(hit) && hit!.referenceDirection === 'above';
  const low = (hit: ScorePart | undefined) => interpretable(hit) && hit!.referenceDirection === 'below';
  const inRange = (hit: ScorePart | undefined) => interpretable(hit) && hit!.referenceDirection === '';
  const context = score.profileContext || {};

  if (score.id === 'thyroidCoherence') {
    const tsh = hits.get('tsh'), ft4 = hits.get('ft4'), ft3 = hits.get('ft3'), tpo = hits.get('tpoAb'), tg = hits.get('tgAb');
    if (together(tsh, ft4) && high(tsh) && low(ft4)) {
      patternLabel = 'Primary hypothyroid pattern';
      patterns.push('TSH is above and Free T4 is below their reference ranges in the same draw (primary hypothyroid pattern); clinical review is warranted.');
    } else if (together(tsh, ft4) && high(tsh) && inRange(ft4)) {
      patternLabel = 'Subclinical hypothyroid pattern';
      patterns.push('TSH is above its reference range while Free T4 remains in range; confirm with repeat testing and thyroid antibodies if clinically relevant.');
    } else if (together(tsh, ft4) && low(tsh) && high(ft4)) {
      patternLabel = 'Hyperthyroid pattern';
      patterns.push('TSH is below and Free T4 is above their reference ranges in the same draw (hyperthyroid pattern); clinical review is warranted.');
    } else if (together(tsh, ft4) && low(ft4) && !high(tsh)) {
      patternLabel = 'Discordant low FT4';
      patterns.push('FT4 is below its reference range without a raised TSH in the same draw. Review medication, illness, and pituitary context; the average does not resolve this pattern.');
    }
    if (high(ft3) || low(ft3)) {
      patternLabel ||= high(ft3) ? 'Elevated Free T3' : 'Low Free T3';
      patterns.push(`Free T3 is ${high(ft3) ? 'above' : 'below'} its reference range; review active thyroid-hormone status alongside TSH and Free T4.`);
    }
    if (high(tpo) || high(tg)) {
      flags.push('Elevated thyroid antibodies suggest autoimmune thyroiditis context; interpret alongside TSH/FT4 trends.');
    }
  }

  if (score.id === 'hormoneAxis' && context.sex === 'male') {
    const lh = hits.get('lh');
    const androgen = [hits.get('testosterone'), hits.get('freeTestosterone')].find(low);
    if (together(androgen, lh)) {
      patternLabel = high(lh) ? 'Primary hypogonadal signal' : 'Low androgen without LH rise';
      patterns.push(high(lh)
        ? 'Low testosterone with raised LH suggests increased pituitary drive. Confirm a morning result and review the feedback pattern.'
        : 'Low testosterone without raised LH needs pituitary, illness, and medication context. Confirm a morning result before interpreting the feedback pattern.');
    }
  }

  if (score.id === 'liverBileSignal') {
    const alt = hits.get('alt'), ast = hits.get('ast'), alp = hits.get('alp'), ggt = hits.get('ggt'), bilirubin = hits.get('bilirubin'), fib4 = hits.get('fib4');
    if (high(fib4) && !(Number.isFinite(context.ageYears) && context.ageYears! < 35)) {
      patternLabel = 'Elevated FIB-4 screen';
      patterns.push('FIB-4 is above the age-appropriate threshold; discuss liver fibrosis follow-up with a clinician (not validated under age 35 or during acute illness).');
    }
    if (together(alp, ggt) && high(alp) && inRange(ggt)) {
      patternLabel ||= 'Isolated ALP elevation';
      patterns.push('ALP is high with GGT in range. The source is uncertain; bone and liver context help distinguish it.');
    }
    if (together(bilirubin, alt, ast, alp, ggt) && high(bilirubin) && [alt, ast, alp, ggt].every(inRange)) {
      patternLabel ||= 'Isolated bilirubin elevation';
      patterns.push('Bilirubin is high while the measured liver enzymes are in range. Direct and indirect fractions can clarify this isolated pattern.');
    }
    if (high(ast) && (context.recentHardTraining || ast!.entryContext?.recentHardTraining)) {
      patterns.push('Recent training can contribute to raised AST. CK and collection timing help distinguish muscle from liver context.');
    }
  }

  if (score.id === 'cardiovascularLipoprotein') {
    const lpA = hits.get('lpA');
    if (high(lpA)) {
      patternLabel = 'Elevated Lp(a) genetic risk';
      patterns.push('Lp(a) is above its reference threshold; this largely inherited lipoprotein adds cardiovascular risk independent of ApoB or LDL.');
    }
  }

  if (score.id === 'fluidFiltrationCoherence') {
    const uacr = hits.get('uacr');
    if (high(uacr)) {
      patternLabel = 'Albuminuria signal';
      patterns.push('Urine albumin/creatinine ratio (UACR) is elevated; persistent albuminuria indicates kidney-damage risk even when eGFR is normal.');
    }
  }

  if (score.id === 'redoxStress') {
    const crp = score.available.find(hit => hit.coreGroup === 'inflammation' && !hit.profileContextOnly);
    if (crp && (context.acuteInflammationContext || context.recentHardTraining || crp.entryContext?.acuteIllness || crp.entryContext?.recentHardTraining)) {
      patternLabel = 'Possible acute snapshot';
      patterns.push('Illness or recent hard training may make this an acute inflammation snapshot. Compare with a recovered baseline before treating it as your usual pattern.');
    }
    if (crp?.dotKey === 'proteins.crp') flags.push('Ordinary CRP anchors the inflammatory signal; hs-CRP can resolve lower concentrations when that specific question matters.');
  }

  if (score.id === 'ironHandling') {
    const ferritin = hits.get('ferritin');
    const tsat = hits.get('transferrinSat');
    const infl = hits.get('hsCrp') || hits.get('crp');
    if (interpretable(ferritin) && ferritin!.canonicalValue! < 30) {
      patternLabel = 'Depleted iron stores';
      patterns.push('Low ferritin pattern: iron stores may be depleted even when hemoglobin is normal.');
    }
    if (interpretable(tsat) && tsat!.canonicalValue! >= 50) {
      patternLabel ||= 'High iron saturation';
      patterns.push('High transferrin saturation: review iron loading and collection context alongside ferritin.');
    }
    if (together(ferritin, infl) && ferritin!.canonicalValue! > 100 && infl!.canonicalValue! > 3) {
      patternLabel ||= 'Inflammation-confounded ferritin';
      patterns.push('Same-draw inflammation (CRP/hs-CRP > 3 mg/L) may raise ferritin independently of true iron stores.');
    }
  }

  const ft3 = hits.get('ft3'), ft4 = hits.get('ft4');
  const descriptiveRatio = score.id === 'thyroidCoherence' && interpretable(ft3) && interpretable(ft4)
    && ft3!.date === ft4!.date && ft3!.collectionIndex === ft4!.collectionIndex && ft4!.canonicalValue! > 0
    ? { label: 'FT3/FT4 (molar ratio)', value: (ft3!.canonicalValue! / ft4!.canonicalValue!).toFixed(3), date: ft3!.date } : null;
  const method = SCORE_METHODS[score.id];
  const attention = patterns[0] || score.attention;
  return {
    ...score,
    patternLabel,
    flags: [...new Set([...patterns, ...flags])],
    attention,
    tone: attention && score.score != null && score.score >= 70 ? 'strained' : score.tone,
    descriptiveRatio,
    methodology: method?.[0] || '',
    sourceUrl: method?.[1] || '',
  };
}
