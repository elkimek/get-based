// biology-score-profile-modifiers.ts — profile-aware score input modifiers.

import { cortisolReferenceForSampleTime, parseSampleHour } from './marker-context-ranges.js';
import { isHormonalContraception } from './cycle-summary.js';
import type { LabCollectionContext } from '../types/lab-data.js';
import type { MarkerHit, ScoreInput, ScoreProfileContext, ProfileScoreModifier } from './biology-score-types.js';

const LOW_MUSCLE_CONTEXT_PATHS = new Set(['biochemistry.creatinine', 'biochemistry.egfr', 'biochemistry.eGFR', 'biochemistry.egfrCombined', 'biochemistry.egfrCreatinineCystatinC', 'calculatedRatios.bunCreatRatio']);
const VITAMIN_D_PATHS = new Set(['vitamins.vitaminD', 'vitamins.vitaminD3', 'vitamins.vitaminD2']);
const METHYLATION_CONTEXT_PATHS = new Set(['coagulation.homocysteine', 'vitamins.vitaminB12', 'vitamins.activeB12', 'vitamins.folate']);
const IRON_CONTEXT_PATHS = new Set(['iron.ferritin', 'iron.transferrinSat', 'iron.transferrinSaturation', 'iron.tsat', 'iron.iron', 'iron.tibc', 'iron.transferrin']);
const LIPID_CONTEXT_PATHS = new Set(['lipids.apoB', 'lipids.ldl', 'lipids.nonHdl', 'lipids.hdl', 'lipids.lpA', 'lipids.triglycerides', 'calculatedRatios.apoBapoAIRatio', 'calculatedRatios.cholHdlRatio', 'calculatedRatios.tgHdlRatio']);
const FATTY_ACID_CONTEXT_PATHS = new Set(['fattyAcids.omega3Index', 'fattyAcids.aaEpaRatio', 'spadiaFA.omega3Index', 'omegaquantFA.omega3Index', 'zinzinoFA.omega3Index', 'metabolomixFA.omega3Index', 'fattyAcidsTest.omega3Index', 'biostarksFA.omega3Index']);
const BILIRUBIN_CONTEXT_PATHS = new Set(['biochemistry.bilirubinTotal', 'biochemistry.bilirubinDirect', 'biochemistry.bilirubinIndirect']);
const FEMALE_PHASE_HORMONES = new Set([
  'hormones.estradiol', 'hormones.progesterone', 'hormones.lh', 'hormones.fsh', 'hormones.inhibinB',
  'calculatedRatios.testosteroneEstradiolRatio', 'calculatedRatios.lhFshRatio', 'calculatedRatios.progesteroneEstradiolRatio',
]);
const HORMONE_THERAPY_CONTEXT_PATHS = new Set([
  'hormones.testosterone', 'hormones.freeTestosterone', 'hormones.bioactiveTestosterone',
  'hormones.estradiol', 'hormones.progesterone', 'hormones.lh', 'hormones.fsh',
  'hormones.dht', 'hormones.androstenedione', 'hormones.fai', 'hormones.shbg',
  'hormones.pregnenolone', 'hormones.inhibinB',
  'calculatedRatios.testosteroneEstradiolRatio', 'calculatedRatios.lhFshRatio',
  'calculatedRatios.progesteroneEstradiolRatio', 'calculatedRatios.testosteroneLhRatio',
  'calculatedRatios.testosteroneCortisolRatio', 'calculatedRatios.dheaSCortisolRatio',
  'calculatedRatios.testosteroneDhtRatio',
]);

function contextOnly(flag: string, weightScale = 1, suppressReferenceAlert = false): ProfileScoreModifier {
  return { score: false, contextOnly: true, ...(suppressReferenceAlert ? { suppressReferenceAlert: true } : {}), flag, weightScale };
}

function normalizeText(value: unknown) { return String(value || '').trim().toLowerCase(); }

function getEntryContext(hit: Partial<MarkerHit> | null | undefined): LabCollectionContext { return hit?.entryContext || {}; }

function getMenopauseState(profileContext: ScoreProfileContext | null | undefined, entryContext: LabCollectionContext) {
  return normalizeText(entryContext.menopauseStatus || entryContext.cycleStatus || profileContext?.menopauseStatus || profileContext?.cycleStatus);
}

function isPostmenopause(profileContext: ScoreProfileContext | null | undefined, entryContext: LabCollectionContext) {
  const state = getMenopauseState(profileContext, entryContext);
  return ['postmenopause', 'postmenopausal', 'menopause', 'menopausal'].includes(state);
}

function isPregnantState(profileContext: ScoreProfileContext | null | undefined, entryContext: LabCollectionContext) {
  const state = getMenopauseState(profileContext, entryContext);
  return ['pregnant', 'pregnancy'].includes(state);
}

function isBreastfeedingOrPostpartumState(profileContext: ScoreProfileContext | null | undefined, entryContext: LabCollectionContext) {
  const state = getMenopauseState(profileContext, entryContext);
  return ['breastfeeding', 'lactating', 'lactation', 'postpartum'].includes(state);
}

function isAbsentCycleState(profileContext: ScoreProfileContext | null | undefined, entryContext: LabCollectionContext) {
  const state = getMenopauseState(profileContext, entryContext);
  return ['absent', 'amenorrhea', 'amenorrheic', 'no cycle', 'no_cycle', 'no-cycle', 'absent-cycle', 'absent cycle'].includes(state);
}

function hasHormoneTherapy(profileContext: ScoreProfileContext | null | undefined, entryContext: LabCollectionContext) {
  return !!profileContext?.hormoneTherapy || !!entryContext.hormoneTherapy || isHormonalContraception(entryContext.contraception);
}

function isCyclingFemale(profileContext: ScoreProfileContext | null | undefined, entryContext: LabCollectionContext) {
  if (profileContext?.sex !== 'female') return false;
  if (isPostmenopause(profileContext, entryContext)) return false;
  if (isPregnantState(profileContext, entryContext)) return false;
  if (isBreastfeedingOrPostpartumState(profileContext, entryContext)) return false;
  if (isAbsentCycleState(profileContext, entryContext)) return false;
  if (hasHormoneTherapy(profileContext, entryContext)) return false;
  const state = normalizeText(entryContext.cycleStatus || profileContext?.cycleStatus);
  if (!state) return true;
  return ['regular', 'natural', 'cycling', 'perimenopause', 'premenopause', 'premenopausal'].includes(state);
}

export function getInputProfileModifier(hit: Partial<MarkerHit>, input: ScoreInput, profileContext: ScoreProfileContext): ProfileScoreModifier {
  const profileSex = profileContext?.sex;
  const sexScale = profileSex ? input.sexWeightScale?.[profileSex as 'male' | 'female'] ?? 1 : 1;
  const dotKey = hit?.dotKey || '';
  const entryContext = getEntryContext(hit);
  if (input.profileContext === 'always-score') return { score: true, flag: '', weightScale: sexScale };

  // Hard exclusion / context-only gates run first.
  if (input.fastingRequired && entryContext.fasting === false) {
    return contextOnly(`${hit.label || input.label} was collected non-fasting; use a fasting draw for this fasting-regulation pattern.`, sexScale);
  }
  if (profileContext?.lowMuscleMass && LOW_MUSCLE_CONTEXT_PATHS.has(dotKey)) {
    return contextOnly(`${hit.label || input.label} shown as context only: ${profileContext.lowMuscleReason}`, sexScale, true);
  }
  if (hasHormoneTherapy(profileContext, entryContext) && HORMONE_THERAPY_CONTEXT_PATHS.has(dotKey)) {
    return contextOnly(`${hit.label || input.label} shown as therapy/contraception context only; this result may not reflect endogenous axis tone.`, sexScale, true);
  }
  if (profileContext?.sex === 'female' && FEMALE_PHASE_HORMONES.has(dotKey)) {
    if (isPostmenopause(profileContext, entryContext)) {
      return contextOnly(`${hit.label || input.label} shown as postmenopause context only; ordinary cycling ranges would mis-score this biology.`, sexScale, true);
    }
    if (isPregnantState(profileContext, entryContext)) {
      return contextOnly(`${hit.label || input.label} shown as pregnancy context only; cycling reference ranges do not apply during pregnancy.`, sexScale, true);
    }
    if (isBreastfeedingOrPostpartumState(profileContext, entryContext)) {
      return contextOnly(`${hit.label || input.label} shown as postpartum/breastfeeding context only; ordinary cycling ranges do not apply during lactation or postpartum recovery.`, sexScale, true);
    }
    if (isAbsentCycleState(profileContext, entryContext)) {
      return contextOnly(`${hit.label || input.label} shown as absent-cycle context only; cycling reference ranges do not apply without an active menstrual cycle.`, sexScale, true);
    }
    if (isCyclingFemale(profileContext, entryContext)) {
      if (hit?.phaseRange) {
        return { score: true, flag: `${hit.label || input.label} scored against ${hit.phaseLabel || 'cycle-phase'} range.`, weightScale: sexScale, rangeOverride: hit.phaseRange };
      }
      const hasCustomRange = hit?.referenceRangeSource === 'custom'
        && (Number.isFinite(hit.referenceRange?.min) || Number.isFinite(hit.referenceRange?.max));
      if (hasCustomRange && (hit?.phaseLabel || entryContext.cyclePhase || entryContext.cycleDay)) {
        return {
          score: true,
          flag: `${hit.label || input.label} scored against custom range (${hit.phaseLabel || 'cycle-timed'} phase).`,
          weightScale: sexScale,
          rangeOverride: hit.referenceRange,
          referenceRangeOverride: hit.referenceRange,
        };
      }
      if (entryContext.cyclePhase || entryContext.cycleDay) {
        return contextOnly(`${hit.label || input.label} has cycle timing but no phase-specific range available; shown as context only rather than scored against generic population ranges.`, sexScale);
      }
      return contextOnly(`${hit.label || input.label} needs cycle day or phase before it can be scored reliably.`, sexScale);
    }
  }
  if (dotKey === 'hormones.cortisol' || dotKey === 'biostarksHormone.cortisol') {
    const time = entryContext.sampleTime || entryContext.drawTime || entryContext.collectionTime || hit?.sampleTime;
    const hour = parseSampleHour(time);
    if (hour == null) return contextOnly(`${hit.label || input.label} needs sample time before this cortisol result can be scored.`, sexScale);
    const specimen = String(hit.specimen || (dotKey.startsWith('biostarks') ? 'dried blood' : 'serum'));
    const supplied = hit.referenceRangeSource && (Number.isFinite(hit.range?.min) || Number.isFinite(hit.range?.max));
    if (supplied) {
      if (hit.referenceSampleTime && parseSampleHour(hit.referenceSampleTime) !== hour) return contextOnly('Cortisol needs a laboratory range matching this collection time.', sexScale);
      return {
        score: true, flag: `${hit.label || input.label}: ${specimen}, ${time}; using the supplied range.`, weightScale: sexScale,
        rangeOverride: hit.optimalRangeSource ? hit.range : hit.referenceRange, referenceRangeOverride: hit.referenceRange,
        rangeLabel: hit.optimalRangeSource ? hit.rangeLabel || 'Supplied scoring range' : 'Supplied reference range',
      };
    }
    if (!/^(serum|plasma|blood)$/i.test(specimen)) return contextOnly(`Cortisol from ${specimen} needs a laboratory range for that specimen and collection time; serum ranges do not apply.`, sexScale);
    const guidance = cortisolReferenceForSampleTime(time, hit?.unit);
    if (!guidance) return contextOnly('Cortisol needs a laboratory range for this collection time and unit.', sexScale);
    return { score: true, flag: `${hit.label || input.label}: ${specimen}, ${time}; representative ${guidance.label.toLowerCase()}.`, weightScale: sexScale, rangeOverride: guidance.range, rangeLabel: `Representative ${guidance.label.toLowerCase()}` };
  }

  // Compositional advisory & confidence modifiers (never shadow each other).
  const notes: string[] = [];
  let limited = false;
  if (input.fastingRequired && entryContext.fasting !== true) {
    limited = true;
    notes.push(`${hit.label || input.label}: fasting status is unknown. Confirm collection context before interpreting fasting regulation.`);
  }
  if (profileContext?.lowMuscleMass && (/creatinine|\bcreat\b/i.test(hit.unit || '') || ['urinalysis.albuminCreatinineRatio', 'urinalysis.proteinCreatinineRatio'].includes(dotKey))) {
    limited = true;
    notes.push(`${hit.label || input.label} is normalized to urine creatinine. Low muscle mass can alter the denominator; interpret this ratio with collection and muscle context.`);
  }
  if (profileContext?.lowSunlightExposure && VITAMIN_D_PATHS.has(dotKey)) {
    notes.push(`${profileContext.lowSunlightReason || 'Low sunlight exposure.'} Vitamin D uses the optimal target; sunlight exposure does not set a different numeric target.`);
  }
  if (profileContext?.genetic?.vitaminDRisk && VITAMIN_D_PATHS.has(dotKey)) {
    notes.push('Genetic context: vitamin-D pathway variants are present, so 25-OH vitamin D may need stronger sunlight/intake context before calling sufficiency.');
  }
  if (profileContext?.genetic?.methylationRisk && dotKey === 'coagulation.homocysteine') {
    notes.push('Methylation variants add context; they do not establish a different homocysteine target.');
  } else if (profileContext?.genetic?.methylationRisk && METHYLATION_CONTEXT_PATHS.has(dotKey)) {
    notes.push('Genetic context: methylation variants are present, so homocysteine and B-vitamin markers deserve tighter confidence review.');
  }
  if (profileContext?.genetic?.ironRisk && IRON_CONTEXT_PATHS.has(dotKey)) {
    notes.push('Genetic context: iron-regulation variants are present; ferritin, transferrin saturation, and TIBC patterns deserve extra context.');
  }
  if (profileContext?.genetic?.lipidRisk && LIPID_CONTEXT_PATHS.has(dotKey)) {
    notes.push('Genetic context: lipid/APOE-related variants are present; lipoprotein risk may be higher than the lab pattern alone suggests.');
  }
  if (profileContext?.genetic?.fattyAcidRisk && FATTY_ACID_CONTEXT_PATHS.has(dotKey)) {
    notes.push('Genetic context: fatty-acid conversion variants are present; omega fatty-acid markers should be interpreted as response/context, not only intake.');
  }
  if (profileContext?.genetic?.bilirubinRisk && BILIRUBIN_CONTEXT_PATHS.has(dotKey)) {
    notes.push('Genetic context: bilirubin-handling variants are present; isolated bilirubin elevation may reflect UGT1A1/Gilbert-style biology.');
  }
  if ((dotKey === 'hormones.testosterone' || dotKey === 'hormones.freeTestosterone') && profileContext?.sex === 'male') {
    const hour = parseSampleHour(entryContext.sampleTime || entryContext.drawTime || entryContext.collectionTime);
    const hasTime = hour != null;
    if (hasTime && (hour < 7 || hour > 10)) {
      limited = true;
      notes.push(`${hit.label || input.label} was collected outside the usual morning window; confirm draw timing before interpreting a low result.`);
    } else if (!hasTime) {
      notes.push(`${hit.label || input.label} is best interpreted from a morning draw; sample time missing lowers confidence.`);
    }
  }

  return { score: true, ...(limited ? { limited: true } : {}), flag: notes.join(' '), weightScale: sexScale };
}

export function getScoreProfileFlags(scoreId: string, profileContext: ScoreProfileContext) {
  const flags: string[] = [];
  const add = (condition: unknown, text: string) => { if (condition && !flags.includes(text)) flags.push(text); };
  if (Array.isArray(profileContext?.contextFlags)) {
    for (const flag of profileContext.contextFlags) {
      const text = String(flag || '');
      if (!text) continue;
      if (scoreId === 'biologicalCoherence'
        || (scoreId === 'cardiovascularLipoprotein' && /lipid|APOE|Light context|Body context/i.test(text))
        || (scoreId === 'oneCarbonCoherence' && /methylation|B-vitamin|B12/i.test(text))
        || (scoreId === 'boneMineralSignal' && /vitamin-D|Light context/i.test(text))
        || (scoreId === 'redoxStress' && /Light context|Body context|inflammation|vitamin-D|iron/i.test(text))
        || (scoreId === 'ironHandling' && /iron-regulation/i.test(text))
        || (scoreId === 'lipidMembrane' && /fatty-acid/i.test(text))
        || (scoreId === 'liverBileSignal' && /bilirubin/i.test(text))
        || (scoreId === 'hormoneAxis' && /sex-hormone|Light context|Body context/i.test(text))) {
        flags.push(text);
      }
    }
  }
  add(profileContext?.body?.lowRecovery && scoreId === 'redoxStress', 'Body context: low HRV/high resting HR suggests recovery pressure; do not read lab scores without current recovery state.');
  add(profileContext?.body?.sleepStrain && ['hormoneAxis', 'metabolicFlexibility', 'redoxStress'].includes(scoreId), 'Body context: low recent sleep can worsen glucose, inflammation, and hormone patterns.');
  add(profileContext?.light?.lowCircadianLight && ['hormoneAxis', 'metabolicFlexibility'].includes(scoreId), 'Light context: low morning/circadian light can affect sleep, glucose handling, and hormone signaling.');
  add(!profileContext.sex && ['ironHandling', 'liverBileSignal'].includes(scoreId), 'Sex context: set profile sex to apply sex-specific optimal and reference ranges.');
  if (scoreId === 'hormoneAxis') {
    if (!profileContext.sex) flags.push('Hormone-axis context: set profile sex before treating this score as reliable; hormone meaning changes strongly by sex.');
    if (!Number.isFinite(profileContext.ageYears)) flags.push('Hormone-axis context: set date of birth before treating this score as reliable; hormone ranges and feedback patterns are age-sensitive.');
    if (profileContext.sex === 'female') {
      if (profileContext.cycleStatus) flags.push(`Female hormone context: cycle status is ${profileContext.cycleStatus}; estradiol, progesterone, LH, and FSH are scored only when the relevant phase/state is known.`);
      else flags.push('Female hormone context: add menstrual-cycle or menopause status so estradiol, progesterone, LH, and FSH are interpreted in the right biological phase.');
    }
    if (profileContext.hormoneTherapy) flags.push('Hormone-medication context detected; sex-hormone markers may reflect therapy, contraception, or stimulation rather than endogenous axis tone.');
    if (Number.isFinite(profileContext.ageYears) && profileContext.ageYears! >= 50) flags.push(`Age context: ${profileContext.ageYears}y profile; sex-hormone and pituitary feedback patterns need age/menopause/therapy context.`);
  }
  return flags;
}
