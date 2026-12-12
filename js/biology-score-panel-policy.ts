// Panel routes and minimum interpretable inputs.
import { getScoreInputs } from './biology-score-contract.js';
import { getAgeDays, SCORE_DATE_SPAN_DAYS, SCORE_STALE_DAYS } from './biology-score-dates.js';
import type { ScoringData, ScoreDefinition, ScoreInput, ScorePart, MarkerHit, ScoreProfileContext } from './biology-score-types.js';

// Alternative assays can corroborate one sampling period, but an older route
// must not invalidate a complete newer one. Invalid/future hits are preserved
// for recency detection rather than silently marked superseded.
export function selectCurrentCoreAlternatives(available: ScorePart[]) {
  const groups = new Map<string, ScorePart[]>();
  for (const item of available) {
    if (!item.core || !item.coreGroup || item.profileContextOnly || !Number.isFinite(item.partial)) continue;
    const age = getAgeDays(item.date);
    if (age == null || age < 0) continue;
    if (!groups.has(item.coreGroup)) groups.set(item.coreGroup, []);
    groups.get(item.coreGroup)!.push(item);
  }
  for (const members of groups.values()) {
    const newest = members.slice().sort((a, b) => b.date!.localeCompare(a.date!))[0]!;
    const latestAge = getAgeDays(newest.date);
    if (latestAge == null) continue;
    for (const item of available.filter(i => i.core && i.coreGroup === newest.coreGroup && i !== newest && !i.profileContextOnly)) {
      const age = getAgeDays(item.date);
      // Never hide a future-dated item as "superseded"; let recency report it.
      if (age != null && age < 0) continue;
      if (age != null && age - latestAge <= SCORE_DATE_SPAN_DAYS && !(age > SCORE_STALE_DAYS && latestAge <= SCORE_STALE_DAYS)) continue;
      item.profileContextOnly = true; item.partial = null; item.weight = 0; item.recencyRequired = false;
      item.contextReason = 'Superseded by an interpretable alternative in the newer sampling period; retained as historical context.';
    }
  }
}

export function specimenLabel(hit: Pick<Partial<MarkerHit>, 'specimen' | 'dotKey'> & { path?: string | undefined } | null | undefined) {
  const explicit = String(hit?.specimen || '').trim();
  if (explicit) return explicit;
  const path = String(hit?.dotKey || hit?.path || '');
  if (/^(oat|nutrientElements\.|urinalysis\.)/.test(path)) return 'Urine';
  if (/^(stool|gut)\./.test(path)) return 'Stool';
  if (/RBC|biostarksMineral/.test(path)) return 'RBC';
  if (/biochemistry\.(lactate|pyruvate)/.test(path)) return 'Blood';
  return '';
}

export function resolveScorePanel(_data: ScoringData | null | undefined, def: ScoreDefinition) {
  const inputs = getScoreInputs(def);
  return {
    inputs,
    hits: new Map<string, MarkerHit>(),
    extra: [] as Array<{ input: ScoreInput; hit: MarkerHit }>,
    panelLabel: '',
    panelRoute: '',
  };
}

export function panelAnchorWarning(def: ScoreDefinition, available: ScorePart[], profile: ScoreProfileContext) {
  const core = available.filter(i => i.core && !i.profileContextOnly && Number.isFinite(i.partial));
  const has = (key: string) => core.some(i => i.key === key || i.coreGroup === key);
  const all = (keys: string[]) => keys.every(has);
  const any = (keys: string[]) => keys.some(has);
  const checks: Record<string, () => boolean> = {
    metabolicFlexibility: () => has('homaIR') || all(['glucose', 'insulin']) || all(['glucose', 'tygIndex']),
    thyroidCoherence: () => all(['tsh', 'ft4']),
    cardiovascularLipoprotein: () => has('atherogenicParticles'),
    redoxStress: () => has('inflammation'),
    fluidFiltrationCoherence: () => has('filtration'),
    ironHandling: () => has('ferritin') && any(['transferrinSat', 'hgb']),
    oneCarbonCoherence: () => has('homocysteine') && any(['b12Status', 'folate']),
    liverBileSignal: () => any(['alt', 'ast']) && any(['ggt', 'alp']),
    boneMineralSignal: () => has('calciumStatus') && (has('vitaminD') || available.some(i => i.key === 'phosphorus' && !i.profileContextOnly && Number.isFinite(i.partial))),
    immuneCellBalance: () => has('wbc') && any(['neutrophils', 'lymphocytes']),
    hormoneAxis: () => !!profile.sex && any(['maleAndrogenStatus', 'femaleSexHormoneStatus']) && any(['lh', 'fsh']),
    lipidMembrane: () => has('omega3Index'),
  };
  if (checks[def.id] && !checks[def.id]!()) {
    const anchors: Record<string, string> = {
      metabolicFlexibility: 'fasting glucose plus insulin/HOMA-IR or TyG index',
      thyroidCoherence: 'TSH and Free T4',
      cardiovascularLipoprotein: 'ApoB, Non-HDL, or LDL cholesterol',
      redoxStress: 'CRP or hs-CRP',
      fluidFiltrationCoherence: 'an interpretable eGFR',
      ironHandling: 'ferritin plus transferrin saturation or hemoglobin',
      oneCarbonCoherence: 'homocysteine plus B12 or folate',
      liverBileSignal: 'ALT or AST, plus GGT or ALP',
      boneMineralSignal: 'calcium plus vitamin D',
      immuneCellBalance: 'WBC plus neutrophil or lymphocyte counts',
      hormoneAxis: 'profile-appropriate sex hormones plus LH or FSH',
      lipidMembrane: 'a reported Omega-3 Index',
    };
    return `Needs ${anchors[def.id]} with usable collection and profile context before scoring.`;
  }
  if (def.id === 'metabolicFlexibility' && new Set(core.filter(i => i.evidenceGroup === 'glucoseInsulin').map(i => `${i.date}:${i.collectionIndex ?? ''}`)).size > 1) {
    return 'Needs glucose, insulin, and HOMA-IR / TyG from the same draw to interpret fasting regulation together.';
  }
  return '';
}

function isOutsideReferenceRange(item: ScorePart) {
  const range = item.canonicalReferenceRange || item.referenceRange;
  const value = item.canonicalReferenceRange ? item.canonicalValue : item.value;
  if (!range || !Number.isFinite(value)) return false;
  if (Number.isFinite(range.min) && Number.isFinite(range.max) && range.min === 0 && range.max === 0) return false;
  return (Number.isFinite(range.min) && value! < range.min!) || (Number.isFinite(range.max) && value! > range.max!);
}

export function applyPanelContext(def: ScoreDefinition, available: ScorePart[], flags: string[]) {
  // Prefer ApoB over Non-HDL / LDL fallback when ApoB is present, and include
  // metabolic-lipid balance (AIP, or triglycerides fallback) when available so
  // Cardiovascular Lipids is not reduced to a single lipoprotein number.
  if (def.id === 'cardiovascularLipoprotein') {
    const aip = available.find(i => i.key === 'aip' && !i.profileContextOnly && Number.isFinite(i.partial));
    const tg = available.find(i => i.key === 'triglycerides' && !i.profileContextOnly && Number.isFinite(i.partial));
    const apoB = available.find(i => i.key === 'apoB' && !i.profileContextOnly && Number.isFinite(i.partial));
    if (apoB) {
      def.panelRoute = 'apoB';
      def.panelLabel = (aip || tg) ? 'ApoB & metabolic lipids' : 'ApoB particle panel';
      for (const fallback of available.filter(i => (i.key === 'nonHdl' || i.key === 'ldl') && i.core)) {
        fallback.core = false; fallback.recencyRequired = false;
      }
    } else {
      const nonHdl = available.find(i => i.key === 'nonHdl' && !i.profileContextOnly && Number.isFinite(i.partial));
      const ldl = available.find(i => i.key === 'ldl' && !i.profileContextOnly && Number.isFinite(i.partial));
      if (nonHdl && ldl) { ldl.core = false; ldl.recencyRequired = false; }
      if (nonHdl || ldl) {
        def.panelRoute = 'standardLipids';
        def.panelLabel = 'Standard lipid panel (Non-HDL / LDL)';
        flags.push('Scored from standard lipids (Non-HDL / LDL); ApoB directly counts atherogenic particles and improves precision when available.');
      }
    }
    if (aip) {
      aip.core = true;
      aip.recencyRequired = true;
      aip.weight = 0.8;
    } else if (tg) {
      tg.core = true;
      tg.recencyRequired = true;
      tg.weight = 0.5;
    }
    return;
  }

  // Include active Free T3 in the headline Thyroid Coherence core whenever it
  // is present and interpretable, without penalizing TSH + FT4-only panels.
  if (def.id === 'thyroidCoherence') {
    const ft3 = available.find(i => i.key === 'ft3' && !i.profileContextOnly && Number.isFinite(i.partial));
    if (ft3) {
      ft3.core = true;
      ft3.recencyRequired = true;
    }
    return;
  }

  // Prefer fasting insulin / HOMA-IR over TyG when they form a complete same-draw
  // route, but never let an older insulin draw block a newer same-draw glucose + TyG panel.
  if (def.id === 'metabolicFlexibility') {
    const scoredCore = (key: string) => available.find(i => i.key === key && !i.profileContextOnly && Number.isFinite(i.partial));
    const sameDraw = (a: ScorePart | undefined, b: ScorePart | undefined) => !!a && !!b && a.date === b.date && a.collectionIndex === b.collectionIndex;
    const glucose = scoredCore('glucose');
    const homa = scoredCore('homaIR');
    const insulin = scoredCore('insulin');
    const tyg = scoredCore('tygIndex');
    const hasSameDrawInsulinRoute = (!!homa && (!glucose || sameDraw(homa, glucose))) || (!!insulin && !!glucose && sameDraw(insulin, glucose));
    const hasSameDrawTygRoute = !!tyg && !!glucose && sameDraw(tyg, glucose);
    if (hasSameDrawInsulinRoute) {
      if (tyg) { tyg.core = false; tyg.recencyRequired = false; }
      const anchor = homa && (!glucose || sameDraw(homa, glucose)) ? homa : insulin!;
      for (const staleSibling of [homa, insulin].filter((i): i is ScorePart => !!i && i !== anchor && !sameDraw(i, anchor))) {
        staleSibling.core = false; staleSibling.recencyRequired = false;
        staleSibling.profileContextOnly = true; staleSibling.partial = null; staleSibling.weight = 0;
        staleSibling.contextReason = 'Collected on a different draw than the primary fasting insulin/HOMA-IR route; retained as context.';
      }
    } else if (hasSameDrawTygRoute) {
      for (const older of [homa, insulin].filter((i): i is ScorePart => !!i && !sameDraw(i, glucose))) {
        older.core = false; older.recencyRequired = false;
        older.profileContextOnly = true; older.partial = null; older.weight = 0;
        older.contextReason = 'Collected on a different draw than fasting glucose and TyG; retained as supporting context.';
      }
      def.panelRoute = 'tygFallback';
      def.panelLabel = 'Fasting glucose + TyG index';
      flags.push('Scored with fasting glucose and TyG index; adding same-draw fasting insulin enables HOMA-IR for direct insulin-resistance context.');
    } else if ((homa || insulin) && tyg) {
      tyg.core = false; tyg.recencyRequired = false;
    } else if (!(homa || insulin) && tyg) {
      def.panelRoute = 'tygFallback';
      def.panelLabel = 'Fasting glucose + TyG index';
      flags.push('Scored with fasting glucose and TyG index; adding fasting insulin enables HOMA-IR for direct insulin-resistance context.');
    }
    return;
  }

  // Prefer hs-CRP over standard CRP when both are present on the same period.
  if (def.id === 'redoxStress') {
    const hsCrp = available.find(i => i.key === 'hsCrp' && !i.profileContextOnly && Number.isFinite(i.partial));
    const crp = available.find(i => i.key === 'crp' && !i.profileContextOnly && Number.isFinite(i.partial));
    if (hsCrp && crp) {
      crp.core = false; crp.recencyRequired = false;
    }
    return;
  }

  if (def.id !== 'boneMineralSignal') return;
  const total = available.find(i => i.key === 'calcium');
  const ionized = available.find(i => i.key === 'calciumIonized' && !i.profileContextOnly);
  if (!total || total.profileContextOnly) return;
  if (ionized) {
    total.profileContextOnly = true; total.weight = 0; total.partial = null; total.recencyRequired = false;
    total.contextReason = 'Ionized calcium supplies the calcium route; total calcium remains supporting context.';
    return;
  }
  const albumin = available.find(i => i.key === 'albumin' && !i.profileContextOnly && i.date === total.date
    && i.collectionIndex === total.collectionIndex);
  // Gate calcium reliability on albumin's lab reference interval, not a narrower optimal band.
  if (!albumin || isOutsideReferenceRange(albumin)) {
    total.contextLimited = true;
    total.contextNote = !albumin ? 'Total calcium needs same-draw albumin or an ionized-calcium result for interpretation.'
      : 'Albumin is outside its reference range; total calcium needs albumin context or an ionized-calcium result.';
    flags.push(total.contextNote);
  }
}
