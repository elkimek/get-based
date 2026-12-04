// lab-context-assembly.js — shared private lab-context pipeline and assembly.

import { state } from './state.js';
import { SBM_2015_THRESHOLDS, getEMFSeverity } from './schema.js';
import { getStatus, hasCardContent } from './utils.js';
import { healthGoalList } from './health-goals-utils.js';
import { formatTime } from './theme.js';
import { getActiveData } from './data.js';
import { getDnaModuleFunction } from './dna-runtime-bridge.js';
import { formatMarkerValuesForChat, getLatestValueIndex, getMarkerRangesForChat } from './marker-analysis.js';
import { getProfileHeight, getProfileLocation, getLatitudeFromLocation } from './profile.js';
import {
  detectCycleIronAlertsRuntime as detectCycleIronAlerts,
  detectCyclePerimenopausePatternRuntime as detectPerimenopausePattern,
  getCycleBloodDrawPhasesRuntime as getBloodDrawPhases,
  getCycleNextBestDrawDateRuntime as getNextBestDrawDate,
} from './cycle-runtime.js';
import { isHormonalContraception, recentCyclePeriods, upgradeMenstrualCycleProfile } from './cycle-summary.js';
import { buildMitochondrialEvidenceContext } from './supplement-warnings.js';
import { scanDietForContaminants } from './food-contaminants.js';
import { buildSupplementAIContext, resolveSupplementContextMode } from './supplement-context.js';
import { getCurrentSupplements, getSupplementsOverlappingRange } from './supplement-medication-domain.js';
import {
  buildWearableContext,
  getSleepContextMismatch,
  isWearableContextEnabled,
} from './lab-context-wearables.js';
import {
  getNutritionContextDays,
  getLabContextFingerprint,
  isGeneticsInventoryInAIContext,
  isGeneticsPriorityInAIContext,
  isGeneticsSummaryInAIContext,
  isInsightContextCardsEnabled,
  isLabMarkersContextEnabled,
  isLightSunContextEnabled,
  isNutritionContextEnabled,
  isSupplementsMedsContextEnabled,
} from './lab-context-settings.js';
import { getOrBuildLabContext } from './lab-context-cache.js';
import { buildContextChangeTimeline } from './lab-context-change-timeline.js';
import { resolveActiveMarkerPath } from './marker-placement.js';
import { buildLabCollectionContextSection, buildLabSampleResultsSection } from './lab-context-collection.js';
import { createLabContextDisclosure } from './lab-context-disclosure.js';
import { labContextDeps } from './lab-context-runtime.js';
import { weightToKilograms } from './wearables-formatters.js';
import { bodyMeasurementRecords, bodyPositionLabel, measurementNumber, waistToHeightRatio } from './body-measurement-model.js';
import { getUnitProfileLabel } from './unit-profiles.js';

import type { LabContextOptions } from "./lab-context-runtime.js";

type LabContextData = ReturnType<typeof getActiveData>;
function markerNameForStorageDotKey(data: LabContextData, dotKey: string) {
  const [categoryKey, markerKey] = String(dotKey || '').split('.');
  return resolveActiveMarkerPath(data.categories, categoryKey!, markerKey!)?.marker?.name || dotKey;
}

const parseCtxDate = (d: string | null | undefined) => { const p = !d ? null : /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(d + 'T00:00:00') : new Date(d); return p && !Number.isNaN(p.getTime()) ? p : null; };
const formatCtxDate = (d: string | undefined) => { const p = parseCtxDate(d); return p ? p.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : (d ? String(d) : 'date unknown'); };
const MS_PER_DAY = 86_400_000;
const localDateKey = (now: number) => {
  const date = new Date(now);
  return new Date(now - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
};
const calendarDaysSince = (date: string, now: number) => Math.round(
  (Date.parse(`${localDateKey(now)}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / MS_PER_DAY,
);

function formatLabDateAge(date: string, now = Date.now()) {
  return formatLabDateAgeValue(date, now);
}

// The public facade already evaluated its default. Keep this boundary free of
// another default: even a replaced Date.now() returning undefined is read once.
export function formatLabDateAgeValue(date: string, now: number) {
  const days = calendarDaysSince(date, now);
  if (!Number.isFinite(days)) return 'date not recorded';
  if (days < 0) return 'future-dated';
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `~${Math.round(days / 7)} weeks ago`;
  if (days < 730) return `~${Math.round(days / 30.44)} months ago`;
  return `~${(days / 365.25).toFixed(1)} years ago`;
}

export function buildLabContext({ skipGroupFilter, ignoreContextToggles, queryText, nutritionHistoryLabel }: LabContextOptions = {}) {
  const supplementContextMode = resolveSupplementContextMode(queryText, state.importedData.supplements || []);
  const fp = getLabContextFingerprint() + (skipGroupFilter ? ':all' : '') + (ignoreContextToggles ? ':ignore-context-toggles' : '') + `:supplements-${supplementContextMode}:${JSON.stringify(queryText || '')}:nutrition-history-${nutritionHistoryLabel || 'routine'}:day-${localDateKey(Date.now())}`;
  return getOrBuildLabContext(fp, () => _buildLabContextInner({ skipGroupFilter, ignoreContextToggles, nutritionHistoryLabel, supplementContextMode, queryText }));
}

function _buildLabContextInner({ skipGroupFilter, ignoreContextToggles, nutritionHistoryLabel, supplementContextMode = 'compact', queryText }: LabContextOptions = {}) {
  const disclosure = createLabContextDisclosure({ skipGroupFilter, ignoreContextToggles });
  const data = disclosure.project(getActiveData());
  const includeLabMarkers = ignoreContextToggles || isLabMarkersContextEnabled();
  const hasImportedLabData = data.dates.length > 0 || Object.values(data.categories).some(c => c.singleDate);
  const hasLabData = includeLabMarkers && hasImportedLabData;
  const includeInsightCards = ignoreContextToggles || isInsightContextCardsEnabled();
  const includeSupplementsMeds = ignoreContextToggles || isSupplementsMedsContextEnabled();
  const now = Date.now();
  const fmtDate = (d: string | undefined) => formatCtxDate(d);
  const daysSinceDate = (d: string) => calendarDaysSince(d, now);
  const relativeAge = (d: string) => formatLabDateAge(d, now);
  const sexLabel = state.profileSex === 'female' ? 'female' : state.profileSex === 'male' ? 'male' : 'not specified';
  const rawAge = state.profileDob ? Math.floor((now - new Date(state.profileDob).getTime()) / (365.25 * MS_PER_DAY)) : null;
  const age = rawAge !== null && Number.isFinite(rawAge) ? rawAge : null;
  const today = localDateKey(now);
  const unitLabel = getUnitProfileLabel(state.unitSystem);

  let ctx;
  if (hasLabData) {
    const datedIndex = data.dates.map(d => `${d} (${relativeAge(d)})`).join(', ');
    ctx = includeInsightCards ? `[section:profile]\nLab data for current profile (sex: ${sexLabel}${age !== null ? ', age: ' + age : ''}, unit system: ${unitLabel}, today: ${today}, dates with relative ages: ${datedIndex}):\n[/section:profile]\n\n` : `Lab data (unit system: ${unitLabel}, today: ${today}, dates with relative ages: ${datedIndex}):\n\n`;
  } else {
    const missingDemo: string[] = [];
    if (includeInsightCards && sexLabel === 'not specified') missingDemo.push('sex');
    if (includeInsightCards && age === null) missingDemo.push('date of birth');
    const demoWarning = missingDemo.length > 0
      ? ` IMPORTANT: ${missingDemo.join(' and ')} not set — ask the user to set ${missingDemo.length > 1 ? 'these' : 'this'} in Settings first, as it directly affects reference intervals and how to contextualize results.`
      : '';
    ctx = includeInsightCards ? `[section:profile]\nProfile context (sex: ${sexLabel}${age !== null ? ', age: ' + age : ''}, today: ${today}):\n` : '';
    if (!includeLabMarkers) {
      ctx += `Lab marker context is turned off by the user. Do not infer from imported blood-marker values unless the user explicitly provides them in the conversation.\n${includeInsightCards ? '[/section:profile]\n\n' : '\n'}`;
    } else {
      const insightHint = includeInsightCards
        ? ' The more Insight Context Cards the user fills out, the more context is available for general-information tips — mention relevant cards without presenting the tips as medical instructions.'
        : ' Insight Context Cards are turned off by the user; do not infer from profile/lifestyle cards unless the user explicitly provides that context in the conversation.';
      ctx += `No lab result values are available in the enabled context. Do not assume that unavailable results have never been imported. Use the enabled context below to discuss which blood panels and specific tests might be useful, explaining their relevance.${insightHint}${demoWarning}\n${includeInsightCards ? '[/section:profile]\n\n' : '\n'}`;
    }
  }

  // ── Staleness signal ──
  if (hasLabData && data.dates.length > 0) {
    const lastDate = data.dates[data.dates.length - 1]!;
    const daysSince = daysSinceDate(lastDate);
    if (daysSince > 90) {
      const monthsAgo = Math.round(daysSince / 30.44);
      ctx += `NOTE: Most recent lab results are from ${fmtDate(lastDate)} (approximately ${monthsAgo} months ago). Values may have changed.\n\n`;
    }
  }

  // ── 1. Health Goals (top priority — "what are you trying to solve?") ──
  const healthGoals = healthGoalList(state.importedData.healthGoals);
  if (includeInsightCards && healthGoals.length > 0) {
    ctx += `[section:healthGoals]\n## Health Goals (Things to Solve)\n`;
    const byPriority: Record<string, string[]> = { major: [], mild: [], minor: [] };
    for (const g of healthGoals) (byPriority[g.severity!] || byPriority.minor!).push(g.text);
    for (const [sev, items] of Object.entries(byPriority)) {
      if (items.length > 0) {
        ctx += `### ${sev.charAt(0).toUpperCase() + sev.slice(1)} Priority\n`;
        for (const t of items) ctx += `- ${t}\n`;
      }
    }
    ctx += `[/section:healthGoals]\n\n`;
  }

  // ── 2. Interpretive Lens ──
  const interpretiveLens = state.importedData.interpretiveLens || '';
  if (interpretiveLens.trim()) {
    ctx += `[section:interpretiveLens]\n## Interpretive Lens\n${interpretiveLens.trim()}\n[/section:interpretiveLens]\n\n`;
  }

  if (hasLabData) {
    const entries = disclosure.entries(state.importedData.entries || []);
    ctx += buildLabCollectionContextSection(entries);
    if (entries.length > 1) ctx += buildLabSampleResultsSection(entries, data, state.unitSystem);
  }

  // ── 3. Lab values by category ("what do the numbers say?") ──
  if (hasLabData) {
    // Build index of active lab categories
    const _activeCatKeys: string[] = [];
    for (const [_ck, _ct] of Object.entries(data.categories)) {
      if (Object.entries(_ct.markers).some(([_, m]) => m.values.some(v => v !== null))) _activeCatKeys.push(_ck);
    }
    if (_activeCatKeys.length > 0) {
      ctx += `[index]\nAvailable sections: ${_activeCatKeys.join(', ')}\n[/index]\n\n`;
    }

    ctx += 'Ranges: r=lab/reference; o=getbased optimal; t=target/decision. app/app-context=getbased; in/below/above=comparisons, not diagnoses. Earlier ranges only when context changes.\n\n';
    ctx += labContextDeps.buildBiologyScoresAIContext?.(data, { limit: 7, ignoreContextToggles }) || '';
    for (const [catKey, cat] of Object.entries(data.categories)) {
      const markersWithData = Object.entries(cat.markers).filter(([_, m]) => m.values.some(v => v !== null));
      if (markersWithData.length === 0) continue;
      const _catDate = cat.singleDate || (() => { for (let i = data.dates.length - 1; i >= 0; i--) { if (markersWithData.some(([_, m]) => m.values[i] !== null)) return data.dates[i]; } return null; })();
      ctx += `[section:${catKey}${_catDate ? ' updated:' + _catDate : ''}]\n## ${cat.label}\n`;
      for (const [, m] of markersWithData) {
        const latestIdx = getLatestValueIndex(m.values);
        let trajectory = '';
        try {
          if (!m.singlePoint && data.dates.length >= 2) {
            const points: { v: number; d: string }[] = [];
            for (let ti = 0; ti < m.values.length; ti++) {
              if (m.values[ti] !== null && data.dates[ti]) points.push({ v: m.values[ti] as number, d: data.dates[ti]! });
            }
            if (points.length >= 2) {
              const first = points[0]!, last = points[points.length - 1]!;
              const availableRanges = getMarkerRangesForChat(m, latestIdx);
              const mr = availableRanges.find(item => item.kind !== 'optimal' && (item.min != null || item.max != null))
                || availableRanges.find(item => item.min != null || item.max != null)
                || { min: null, max: null };
              const range = (mr.min != null && mr.max != null) ? mr.max - mr.min : 0;
              const diff = last.v - first.v;
              const changePct = range > 0 ? Math.abs(diff) / range : 0;
              const latestStatus = latestIdx !== -1 ? getStatus(m.values[latestIdx], mr.min, mr.max) : 'normal';
              const isFlagged = latestStatus === 'high' || latestStatus === 'low';
              const msSpan = new Date(last.d + 'T00:00:00').getTime() - new Date(first.d + 'T00:00:00').getTime();
              const days = Math.round(msSpan / (24 * 3600 * 1000));
              let durStr;
              if (days < 30) durStr = `${days} day${days !== 1 ? 's' : ''}`;
              else if (days < 90) { const w = Math.round(days / 7); durStr = `${w} week${w !== 1 ? 's' : ''}`; }
              else if (days < 730) { const mo = Math.round(days / 30.44); durStr = `${mo} month${mo !== 1 ? 's' : ''}`; }
              else { const yr = Math.round(days / 365.25 * 10) / 10; durStr = `${yr} year${yr !== 1 ? 's' : ''}`; }
              if (isFlagged || changePct > 0.25) {
                const dir = diff > 0 ? '\u2191 rising' : diff < 0 ? '\u2193 declining' : '\u2192 unchanged';
                trajectory = ` \u2014 ${dir} over ${durStr} (${points.length} readings)`;
              } else {
                const prev = points[points.length - 2]!;
                const prevDiff = last.v - prev.v;
                const delta = prevDiff > 0 ? '\u2191' : prevDiff < 0 ? '\u2193' : '\u2192';
                trajectory = ` ${delta} vs ${prev.v} on ${prev.d}`;
              }
            }
          }
        } catch (_) { /* skip trajectory on error */ }
        ctx += `- ${m.name}: ${formatMarkerValuesForChat(m, data, { dateLabel: relativeAge })}${trajectory}\n`;
      }
      const catLatestDate = cat.singleDate || (() => {
        for (let i = data.dates.length - 1; i >= 0; i--) {
          if (markersWithData.some(([_, m]) => m.values[i] !== null)) return data.dates[i];
        }
        return null;
      })();
      if (catLatestDate) {
        const catDaysSince = daysSinceDate(catLatestDate);
        if (catDaysSince > 90) {
          const catMonthsAgo = Math.round(catDaysSince / 30.44);
          ctx += `⚠ Last tested ~${catMonthsAgo} months ago — values may no longer reflect current status.\n`;
        }
      }
      ctx += `[/section:${catKey}]\n\n`;
    }
  }

  // ── 5. User Notes ──
  const notes = (state.importedData.notes || []).slice().sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  if (includeInsightCards && notes.length > 0) {
    ctx += `[section:userNotes]\n## User Notes\n`;
    for (const n of notes) {
      ctx += `- ${fmtDate(n.date)}: ${n.text}\n`;
    }
    ctx += `[/section:userNotes]\n\n`;
  }

  // ── 5b. Marker Notes ──
  const markerNotes = state.importedData.markerNotes || {};
  const mnKeys = Object.keys(markerNotes).filter(key => disclosure.allows(key) && typeof markerNotes[key] === 'string' && markerNotes[key]!.trim());
  if (includeLabMarkers && mnKeys.length > 0) {
    ctx += `[section:markerNotes]\n## Marker Notes\n`;
    for (const key of mnKeys) {
      const mName = markerNameForStorageDotKey(data, key);
      ctx += `- ${mName}: ${markerNotes[key]}\n`;
    }
    ctx += `[/section:markerNotes]\n\n`;
  }

  // ── 5c. Per-Value Notes ──
  const mvNotes = state.importedData.markerValueNotes || {};
  const mvKeys = Object.keys(mvNotes);
  if (includeLabMarkers && mvKeys.length > 0) {
    const byMarker = new Map<string, { date: string; note: string }[]>();
    for (const key of mvKeys) {
      const text = mvNotes[key];
      if (typeof text !== 'string' || !text.trim()) continue;
      const colonIdx = key.lastIndexOf(':');
      if (colonIdx === -1) continue;
      const dotKey = key.slice(0, colonIdx);
      const date = key.slice(colonIdx + 1);
      if (!disclosure.allows(dotKey, date)) continue;
      if (!byMarker.has(dotKey)) byMarker.set(dotKey, []);
      byMarker.get(dotKey)!.push({ date, note: text });
    }
    if (byMarker.size) ctx += `[section:markerValueNotes]\n## Per-Value Notes (context tied to specific readings)\n`;
    for (const [dotKey, entries] of byMarker) {
      const mName = markerNameForStorageDotKey(data, dotKey);
      entries.sort((a, b) => a.date.localeCompare(b.date));
      for (const e of entries) {
        ctx += `- ${mName} on ${e.date}: ${e.note}\n`;
      }
    }
    if (byMarker.size) ctx += `[/section:markerValueNotes]\n\n`;
  }

  // ── 6. Medical History ("what medical context applies?") ──
  const diag = state.importedData.diagnoses;
  if (includeInsightCards && hasCardContent(diag)) {
    ctx += `[section:diagnoses]\n## Medical History / Diagnoses\n`;
    if (diag.conditions && diag.conditions.length) {
      for (const c of diag.conditions) {
        const qualifiers = [c.severity, c.status, c.since ? `since ${c.since}` : ''].filter(Boolean);
        ctx += `- ${c.name}${qualifiers.length ? ` (${qualifiers.join(', ')})` : ''}\n`;
      }
    }
    if (Array.isArray(diag.familyHistory) && diag.familyHistory.length) {
      ctx += `### Family history (heritable/environmental risk signal)\n`;
      for (const e of diag.familyHistory) {
        const rel = (e.relative || '').replace(/_/g, ' ');
        const age = (e.onsetAge != null && e.onsetAge !== '') ? `, onset age ${e.onsetAge}` : '';
        const note = e.note ? ` — ${e.note}` : '';
        ctx += `- ${rel}: ${e.condition || ''}${age}${note}\n`;
      }
    }
    if (diag.proceduresNote) ctx += `Major procedures / organ changes: ${diag.proceduresNote}\n`;
    const interpretationFlagLabels: Record<string, string> = {
      lowMuscleMass: 'Low muscle mass / creatinine may be unreliable',
      hormoneTherapy: 'Hormone therapy / TRT / hormonal contraception',
      postmenopause: 'Postmenopause / no active cycle',
      intenseTrainingRecent: 'Recent intense training near blood draw',
      acuteIllnessNearDraw: 'Acute illness / infection / injury near blood draw',
    };
    const activeInterpretationFlags = Object.entries(diag.flags || {})
      .filter(([, active]) => active)
      .map(([key]) => interpretationFlagLabels[key] || key);
    if (activeInterpretationFlags.length) ctx += `Interpretation flags: ${activeInterpretationFlags.join('; ')}\n`;
    if (diag.note) ctx += `Notes: ${diag.note}\n`;
    ctx += `[/section:diagnoses]\n\n`;
  }

  // ── 7. Supplements & Medications ──
  const allSupps = state.importedData.supplements || [];
  const relevantSupps = [...new Set([...getCurrentSupplements(allSupps), ...(data?.dates?.length
    ? getSupplementsOverlappingRange(allSupps, data.dates[0]!, data.dates[data.dates.length - 1]!) : [])])];
  const supps = supplementContextMode === 'detail' ? allSupps : relevantSupps;
  if (includeSupplementsMeds && allSupps.length > 0) {
    ctx += `[section:supplements]\n## Supplements & Medications\n`;
    ctx += buildSupplementAIContext(supps, {
      mode: supplementContextMode,
      queryText,
      inventorySupplements: allSupps,
      historyRange: data?.dates?.length ? { start: data.dates[0]!, end: data.dates[data.dates.length - 1]! } : undefined,
    });
    const mitochondrialEvidence = buildMitochondrialEvidenceContext(supps);
    if (mitochondrialEvidence) ctx += `\n${mitochondrialEvidence}`;
    ctx += `[/section:supplements]\n\n`;
  }

  // ── 7b. Biometrics ──
  const bio = state.importedData.biometrics;
  const _profileHeight = getProfileHeight(state.currentProfile);
  const profileHeightCm = Number(_profileHeight.height) || 0;
  if (includeInsightCards) {
    const wearableWeight = state.importedData.wearableSummary?.metrics?.weight;
    const allowWearableWeight = !!wearableWeight && typeof wearableWeight.latest === 'number'
      && Number.isFinite(wearableWeight.latest) && wearableWeight.latest > 0
      && (ignoreContextToggles || isWearableContextEnabled() || wearableWeight.primarySource === 'manual');
    const waistRecords = bodyMeasurementRecords(state.importedData, 'waist');
    const sadRecords = bodyMeasurementRecords(state.importedData, 'abdominal_depth');
    if (profileHeightCm || allowWearableWeight || waistRecords.length || sadRecords.length
        || (bio && (bio.weight?.length || bio.bp?.length || bio.pulse?.length))) {
      ctx += `[section:biometrics]\n## Biometrics\n`;
      if (profileHeightCm) {
        const htCm = profileHeightCm;
        const totalIn = Math.round(htCm / 2.54);
        const htLabel = state.unitSystem === 'US'
          ? `${Math.floor(totalIn / 12)}' ${totalIn % 12}"`
          : `${htCm} cm`;
        ctx += `Height (date not recorded): ${htLabel}\n`;
      }
      let latestWeightKg = 0, latestWeightDate = '', latestWeightText = '';
      if (bio?.weight?.length) {
        const sorted = [...bio.weight].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
        const latest = sorted.find(entry => typeof entry?.value === 'number' && Number.isFinite(entry.value) && entry.value > 0);
        if (latest) {
          latestWeightKg = weightToKilograms(latest.value, latest.unit || 'kg');
          latestWeightDate = latest.date || '';
          latestWeightText = `${latest.value} ${latest.unit || 'kg'}`;
        }
      }
      if (allowWearableWeight) {
        const wDate = typeof wearableWeight.latestDate === 'string' ? wearableWeight.latestDate : '';
        if (!latestWeightKg || (wDate && wDate >= latestWeightDate)) {
          latestWeightKg = wearableWeight.latest;
          latestWeightDate = wDate;
          latestWeightText = state.unitSystem === 'US'
            ? `${(wearableWeight.latest * 2.2046226218).toFixed(1)} lb`
            : `${wearableWeight.latest} kg`;
        }
      }
      if (latestWeightKg > 0) {
        const dateLabel = latestWeightDate || 'date not recorded';
        ctx += `Weight (latest recorded ${dateLabel}): ${latestWeightText}\n`;
        if (profileHeightCm) {
          const htM = profileHeightCm / 100;
          const bmi = (latestWeightKg / (htM * htM)).toFixed(1);
          ctx += `BMI (derived from ${dateLabel} weight): ${bmi}\n`;
        }
      }
      if (bio?.bp?.length) {
        const sorted = [...bio.bp].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
        for (const entry of sorted) {
          const bp = entry as { systolic?: unknown; diastolic?: unknown; sys?: unknown; dia?: unknown; date?: string };
          const sys = bp.systolic ?? bp.sys;
          const dia = bp.diastolic ?? bp.dia;
          if (typeof sys === 'number' && Number.isFinite(sys) && sys > 0
              && typeof dia === 'number' && Number.isFinite(dia) && dia > 0) {
            const latestDate = bp.date || 'date not recorded';
            ctx += `Blood Pressure (latest recorded ${latestDate}): ${sys}/${dia} mmHg\n`;
            break;
          }
        }
      }
      if (bio?.pulse?.length) {
        const sorted = [...bio.pulse].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
        const latest = sorted[0]!;
        const latestDate = latest.date || 'date not recorded';
        ctx += `Resting Pulse (latest recorded ${latestDate}): ${latest.value} bpm\n`;
      }
      const bodyUnit = state.unitSystem === 'US' ? 'in' : 'cm';
      if (waistRecords.length) {
        const w = waistRecords[0]!;
        const details: string[] = [`${measurementNumber(w.valueCm, bodyUnit)} ${bodyUnit}`];
        if (w.hipCm !== null) {
          details.push(`hips ${measurementNumber(w.hipCm, bodyUnit)} ${bodyUnit}`, `WHR ${(w.valueCm / w.hipCm).toFixed(2)}`);
        }
        const whtr = profileHeightCm ? waistToHeightRatio(w.valueCm, profileHeightCm) : null;
        if (whtr !== null) details.push(`WHtR ${whtr.toFixed(2)}`);
        ctx += `Waist (latest recorded ${w.date}, ${bodyPositionLabel(w.position)}): ${details.join(', ')}\n`;
      }
      if (sadRecords.length) {
        const s = sadRecords[0]!;
        ctx += `Abdominal Depth / SAD (latest recorded ${s.date}, ${bodyPositionLabel(s.position)}): ${measurementNumber(s.valueCm, bodyUnit)} ${bodyUnit}\n`;
      }
      ctx += `[/section:biometrics]\n\n`;
    }
  }

  // ── 8. Genetics ──
  const genetics = state.importedData.genetics;
  const snpCount = Object.keys(genetics?.snps || {}).length;
  const hasGeneticsData = !!(genetics && (snpCount > 0 || genetics.mtdna || genetics.apoe));
  const includeGeneticsSummary = ignoreContextToggles || isGeneticsSummaryInAIContext();
  const includeGeneticsPriority = ignoreContextToggles || isGeneticsPriorityInAIContext();
  const includeSnpInventory = ignoreContextToggles || isGeneticsInventoryInAIContext();
  if (hasGeneticsData && (includeGeneticsSummary || includeGeneticsPriority || includeSnpInventory)) {
    const activeMarkerKeys = hasLabData ? Object.entries(data.categories).flatMap(([catKey, cat]) =>
      Object.entries(cat.markers).filter(([_, m]) => m.values.some(v => v !== null)).map(([key]) => `${catKey}.${key}`)
    ) : [];
    const buildGeneticsContext = getDnaModuleFunction('buildGeneticsContext');
    const geneticsCtx = buildGeneticsContext ? buildGeneticsContext(genetics, activeMarkerKeys, {
      includeGenomeSummary: includeGeneticsSummary, includePriorityFindings: includeGeneticsPriority, includeSnpInventory,
      ignoreContextToggles: !!ignoreContextToggles,
      ...(ignoreContextToggles ? { activeContextCards: ['lightCircadian', 'diet', 'sleepRest', 'stress', 'exercise', 'diagnoses'] } : {}),
    }) : '';
    if (geneticsCtx) {
      ctx += `[section:genetics]\n${geneticsCtx}\n[/section:genetics]\n\n`;
    }
  }

  // ── 8b. Wearables ──
  if (ignoreContextToggles || isWearableContextEnabled()) {
    const wearableCtx = buildWearableContext(state.importedData);
    if (wearableCtx) ctx += `[section:wearables]\n${wearableCtx}\n[/section:wearables]\n\n`;
  }

  // ── 9. Menstrual Cycle (female only) ──
  const mc = state.importedData.menstrualCycle ? upgradeMenstrualCycleProfile(state.importedData.menstrualCycle) : null;
  if (includeInsightCards && mc && state.profileSex === 'female') {
    const regLabel = mc.regularity === 'very_irregular' ? 'very irregular' : mc.regularity || 'regular';
    ctx += `[section:menstrualCycle]\n## Menstrual Cycle\n`;
    const statusCtx: Record<string, string> = { perimenopause: 'Status: Perimenopause (irregular/transitional).', postmenopause: 'Status: Postmenopause (no active cycle).', pregnant: 'Status: Currently pregnant.', breastfeeding: 'Status: Currently breastfeeding (postpartum).', absent: 'Status: No active menstrual cycle.' };
    if (mc.cycleStatus && statusCtx[mc.cycleStatus as string]) {
      ctx += statusCtx[mc.cycleStatus as string];
    } else {
      ctx += `Profile: ${mc.cycleLength || 28}-day cycle (${mc.periodLength || 5}-day period), ${regLabel}, ${mc.flow || 'moderate'} flow.`;
    }
    if (mc.contraceptive) {
      const isHormonal = isHormonalContraception(mc.contraceptive);
      ctx += ` Contraceptive: ${mc.contraceptive}${isHormonal ? ' (HORMONAL — suppresses natural cycle phases; phase-specific hormone ranges do NOT apply)' : ''}.`;
    }
    if (mc.conditions) ctx += ` Conditions: ${mc.conditions}.`;
    ctx += '\n';
    const coverage = mc.coverage;
    if (coverage.periodCount || coverage.firstDate || coverage.lastDate) {
      const sourceNames = Object.keys(coverage.sources || {});
      const sourceText = sourceNames.length ? `, sources: ${sourceNames.join(', ')}` : '';
      ctx += `Coverage: ${coverage.periodCount || 0} observed periods`;
      if (coverage.observationCount) ctx += `, ${coverage.observationCount} local daily observations`;
      if (coverage.firstDate || coverage.lastDate) ctx += `, ${coverage.firstDate || '?'} to ${coverage.lastDate || '?'}`;
      ctx += `${sourceText}.\n`;
    }
    const summary = mc.historySummary;
    if (summary.recent12?.avgCycle || summary.recent12?.range || summary.recent12?.heavyRate != null) {
      const parts: string[] = [];
      if (summary.recent12.avgCycle) parts.push(`avg ${summary.recent12.avgCycle}d`);
      if (summary.recent12.range) parts.push(`range ${summary.recent12.range[0]}-${summary.recent12.range[1]}d`);
      if (summary.recent12.variability) parts.push(`${summary.recent12.variability} variability`);
      if (summary.recent12.heavyRate != null) parts.push(`heavy flow ${Math.round(summary.recent12.heavyRate * 100)}%`);
      ctx += `Recent 12 cycles: ${parts.join(', ')}.\n`;
    }
    if (summary.last12Months?.avgCycle || summary.last12Months?.variability || summary.allTime?.periodCount) {
      const parts: string[] = [];
      if (summary.last12Months?.avgCycle) parts.push(`last 12 months avg ${summary.last12Months.avgCycle}d`);
      if (summary.last12Months?.variability) parts.push(`${summary.last12Months.variability} variability`);
      if (summary.allTime?.avgCycle) parts.push(`all-time avg ${summary.allTime.avgCycle}d across ${summary.allTime.periodCount || 0} periods`);
      ctx += `Longitudinal cycle summary: ${parts.join('; ')}.\n`;
    }
    if (Array.isArray(summary.flags) && summary.flags.length) {
      ctx += `Cycle pattern flags: ${summary.flags.join('; ')}.\n`;
    }
    const periods = recentCyclePeriods(mc, 12);
    if (periods.length > 0) {
      const fmtD = (d: string | null | undefined) => { const parsed = parseCtxDate(d); return parsed ? parsed.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : ''; };
      ctx += `Recent periods: ${periods.map(p => {
        const startLabel = fmtD(p.startDate) || (p.startDate ? String(p.startDate) : 'date unknown');
        const endLabel = p.endDateKnown === false ? 'end not reported' : (fmtD(p.endDate) || 'end not reported');
        let desc = `${startLabel}-${endLabel} (${p.flowKnown === false ? 'flow not reported' : p.flow})`;
        if (p.symptoms?.length) desc += ` [${p.symptoms.join(', ')}]`;
        if (typeof p.notes === 'string' && p.notes.trim()) desc += ` note: ${p.notes.trim()}`;
        if (p.source && p.source !== 'manual') desc += ` source:${p.source}`;
        return desc;
      }).join(', ')}\n`;
    }
    if (typeof mc.note === 'string' && mc.note.trim()) ctx += `Notes: ${mc.note.trim()}\n`;
    const _isActiveCycleCtx = !mc.cycleStatus || mc.cycleStatus === 'regular' || mc.cycleStatus === 'perimenopause';
    const _isHormonalBCCtx = isHormonalContraception(mc.contraceptive);
    if (data.dates.length > 0) {
      const _allowPredictedCtx = _isActiveCycleCtx && !_isHormonalBCCtx && (!mc.regularity || mc.regularity === 'regular');
      const phases = getBloodDrawPhases(mc, data.dates, data.entryContextByDate, data.labCollections, { allowPredicted: _allowPredictedCtx });
      const phaseDates = Object.entries(phases);
      if (phaseDates.length > 0) {
        ctx += `\nBlood draw cycle context:\n`;
        for (const [date, p] of phaseDates) {
          const basis = p.basedOnStartDate ? `, based on period ${p.basedOnStartDate}` : '';
          const confidence = p.source === 'recorded'
            ? ', recorded with the blood draw'
            : p.confidence ? `, predicted with ${p.confidence} confidence` : ', predicted';
          const day = p.cycleDay ? `day ${p.cycleDay}, ` : '';
          ctx += `- ${fmtDate(date)}: ${day}${(p.phaseDetailName || p.phaseName).toLowerCase()} phase${confidence}${basis}\n`;
        }
      }
    }
    if (_isActiveCycleCtx && !_isHormonalBCCtx) {
      const drawRec = getNextBestDrawDate(mc);
      if (drawRec) {
        ctx += `\nNext optimal blood draw window: ${drawRec.description}\n`;
      }
    }
    const perimenopause = detectPerimenopausePattern(mc, state.profileDob);
    if (perimenopause) {
      ctx += `\nPERIMENOPAUSE ALERT: ${perimenopause.message}\n`;
    }
    const ironAlerts = detectCycleIronAlerts(mc, data);
    if (ironAlerts.length) {
      ctx += `\nIRON/FLOW ALERTS:\n`;
      for (const a of ironAlerts) ctx += `- ${a.message}\n`;
    }
    ctx += `[/section:menstrualCycle]\n\n`;
  }
  // ── 9. Diet & Digestion ("what lifestyle context?") ──
  const diet = state.importedData.diet;
  const nutritionSourceEnabled = ignoreContextToggles || isNutritionContextEnabled();
  const nutritionDays = getNutritionContextDays(state.importedData);
  const nutritionWindow = state.nutritionSummary?.windows?.[`d${nutritionDays}`];
  const detailedNutritionOverridesMeals = !!state.nutritionSummary?.totalMeals
    && nutritionSourceEnabled
    && (!!nutritionHistoryLabel || Number(nutritionWindow?.meals || 0) > 0);
  if (includeInsightCards && hasCardContent(diet)) {
    ctx += `[section:diet]\n## Diet & Digestion\n`;
    const parts: string[] = [];
    if (diet.type) parts.push(`Type: ${diet.type}`);
    if (diet.pattern) parts.push(`Pattern: ${diet.pattern}`);
    if (diet.proteinIntake) parts.push(`Usual self-reported protein intake: ${diet.proteinIntake}`);
    if (diet.hydration) parts.push(`Usual self-reported daily fluid intake: ${diet.hydration}`);
    if (diet.restrictions && diet.restrictions.length) parts.push(`Restrictions: ${diet.restrictions.join(', ')}`);
    if (diet.alcohol) parts.push(`Alcohol: ${diet.alcohol}`);
    if (diet.caffeine) parts.push(`Caffeine: ${diet.caffeine}`);
    if (diet.caffeineTiming) parts.push(`Latest caffeine: ${diet.caffeineTiming}`);
    if (diet.recentChanges && diet.recentChanges.length) parts.push(`Recent changes: ${diet.recentChanges.join(', ')}`);
    if (parts.length) ctx += parts.join('. ') + '\n';
    if (!detailedNutritionOverridesMeals) {
      if (diet.breakfast) ctx += `Breakfast${diet.breakfastTime ? ' (' + formatTime(diet.breakfastTime) + ')' : ''}: ${diet.breakfast}\n`;
      if (diet.lunch) ctx += `Lunch${diet.lunchTime ? ' (' + formatTime(diet.lunchTime) + ')' : ''}: ${diet.lunch}\n`;
      if (diet.dinner) ctx += `Dinner${diet.dinnerTime ? ' (' + formatTime(diet.dinnerTime) + ')' : ''}: ${diet.dinner}\n`;
      if (diet.snacks) ctx += `Snacks${diet.snacksTime ? ' (' + formatTime(diet.snacksTime) + ')' : ''}: ${diet.snacks}\n`;
    }
    const dParts: string[] = [];
    if (diet.bowelFrequency) dParts.push(`Bowel frequency: ${diet.bowelFrequency}`);
    if (diet.stoolConsistency) dParts.push(`Stool consistency: ${diet.stoolConsistency}`);
    if (diet.bloating) dParts.push(`Bloating: ${diet.bloating}`);
    if (diet.gas) dParts.push(`Gas: ${diet.gas}`);
    if (diet.acidReflux) dParts.push(`Acid reflux: ${diet.acidReflux}`);
    if (diet.burping) dParts.push(`Burping: ${diet.burping}`);
    if (diet.nausea) dParts.push(`Nausea: ${diet.nausea}`);
    if (diet.appetite) dParts.push(`Appetite: ${diet.appetite}`);
    if (diet.abdominalPain) dParts.push(`Abdominal pain: ${diet.abdominalPain}`);
    if (diet.foodSensitivities && diet.foodSensitivities.length) dParts.push(`Food sensitivities: ${diet.foodSensitivities.join(', ')}`);
    if (dParts.length) ctx += dParts.join('. ') + '\n';
    if (diet.note) ctx += `Notes: ${diet.note}\n`;
    const foodWarnings = detailedNutritionOverridesMeals ? [] : scanDietForContaminants(diet);
    const flagged = foodWarnings.filter(w => w.type !== 'clean');
    if (flagged.length > 0) {
      ctx += `\nFood contaminant signals:\n`;
      for (const w of flagged) ctx += `- ${w.warning} (${w.source})\n`;
    }
    ctx += `[/section:diet]\n\n`;
  }

  if (detailedNutritionOverridesMeals && !nutritionHistoryLabel) {
    ctx += state.nutritionSummary?.contextByDays?.[`d${nutritionDays}`] || '';
  }
  // ── 10. Exercise ──
  const ex = state.importedData.exercise;
  if (includeInsightCards && hasCardContent(ex)) {
    ctx += `[section:exercise]\n## Exercise & Movement\n`;
    const parts: string[] = [];
    if (ex.frequency) parts.push(`Frequency: ${ex.frequency}`);
    if (ex.types && ex.types.length) parts.push(`Types: ${ex.types.join(', ')}`);
    if (ex.intensity) parts.push(`Intensity: ${ex.intensity}`);
    if (ex.duration) parts.push(`Typical session: ${ex.duration}`);
    if (ex.dailyMovement) parts.push(`Daily movement: ${ex.dailyMovement}`);
    if (ex.muscleContext) parts.push(`Muscle context: ${ex.muscleContext}`);
    if (ex.limitations && ex.limitations.length) parts.push(`Limitations / recovery: ${ex.limitations.join(', ')}`);
    ctx += parts.join('. ') + '\n';
    if (ex.note) ctx += `Notes: ${ex.note}\n`;
    ctx += `[/section:exercise]\n\n`;
  }

  // ── 11. Sleep & Rest ──
  const sl = state.importedData.sleepRest;
  if (includeInsightCards && hasCardContent(sl)) {
    ctx += `[section:sleepRest]\n## Sleep & Rest\n`;
    const parts: string[] = [];
    if (sl.duration) parts.push(`Duration: ${sl.duration}`);
    if (sl.quality) parts.push(`Quality: ${sl.quality}`);
    if (sl.daytimeSleepiness) parts.push(`Daytime sleepiness: ${sl.daytimeSleepiness}`);
    if (sl.apneaStatus) parts.push(`Sleep apnea: ${sl.apneaStatus}`);
    if (sl.papUse) parts.push(`PAP / CPAP: ${sl.papUse}`);
    if (sl.naps) parts.push(`Naps: ${sl.naps}`);
    if (sl.schedule) parts.push(`Schedule: ${sl.schedule}`);
    if (sl.roomTemp) parts.push(`Room temp: ${sl.roomTemp}`);
    if (sl.issues && sl.issues.length) parts.push(`Issues: ${sl.issues.join(', ')}`);
    if (sl.environment && sl.environment.length) parts.push(`Environment: ${sl.environment.join(', ')}`);
    if (sl.practices && sl.practices.length) parts.push(`Practices: ${sl.practices.join(', ')}`);
    ctx += parts.join('. ') + '\n';
    if (sl.note) ctx += `Notes: ${sl.note}\n`;
    const sleepMismatch = (ignoreContextToggles || isWearableContextEnabled())
      ? getSleepContextMismatch(sl, state.importedData.wearableSummary)
      : null;
    if (sleepMismatch) ctx += `Data mismatch: ${sleepMismatch.summary}\n`;
    ctx += `[/section:sleepRest]\n\n`;
  }

  // ── 12. Light & Circadian ──
  const lc = state.importedData.lightCircadian;
  const autoLat = getLatitudeFromLocation();
  const loc = getProfileLocation();
  if ((ignoreContextToggles || isLightSunContextEnabled()) && (hasCardContent(lc) || autoLat || loc.country)) {
    ctx += `[section:lightCircadian]\n## Light & Circadian\n`;
    const parts: string[] = [];
    if (lc) {
      if (lc.amLight) parts.push(`Morning light: ${lc.amLight}`);
      if (lc.daytime) parts.push(`Daytime outdoor: ${lc.daytime}`);
      if (lc.uvExposure) parts.push(`UV exposure: ${lc.uvExposure}`);
      if (lc.skinType) parts.push(`Skin type: ${lc.skinType}`);
      if (lc.evening && lc.evening.length) parts.push(`Evening light: ${lc.evening.join(', ')}`);
      if (lc.screenTime) parts.push(`Daily screen time: ${lc.screenTime}`);
      if (lc.techEnv && lc.techEnv.length) parts.push(`Tech environment: ${lc.techEnv.join(', ')}`);
      if (lc.cold) parts.push(`Cold exposure: ${lc.cold}`);
      if (lc.grounding) parts.push(`Grounding: ${lc.grounding}`);
      if (lc.mealTiming && lc.mealTiming.length) parts.push(`Meal timing: ${lc.mealTiming.join(', ')}`);
    }
    if (autoLat) parts.push(`Latitude: ${autoLat}`);
    if (loc.country) parts.push(`Location: ${loc.country}${loc.zip ? ' ' + loc.zip : ''}`);
    ctx += parts.join('. ') + '\n';
    if (lc && lc.note) ctx += `Notes: ${lc.note}\n`;
    ctx += `[/section:lightCircadian]\n\n`;
  }

  // ── 13. Stress ──
  const st = state.importedData.stress;
  if (includeInsightCards && hasCardContent(st)) {
    ctx += `[section:stress]\n## Stress\n`;
    const parts: string[] = [];
    if (st.level) parts.push(`Level: ${st.level}`);
    if (st.duration) parts.push(`Duration: ${st.duration}`);
    if (st.trend) parts.push(`Trend: ${st.trend}`);
    if (st.sources && st.sources.length) parts.push(`Sources: ${st.sources.join(', ')}`);
    if (st.management && st.management.length) parts.push(`Management: ${st.management.join(', ')}`);
    ctx += parts.join('. ') + '\n';
    if (st.note) ctx += `Notes: ${st.note}\n`;
    ctx += `[/section:stress]\n\n`;
  }

  // ── 14. Love Life & Sexual Health ──
  const ll = state.importedData.loveLife;
  if (includeInsightCards && hasCardContent(ll)) {
    ctx += `[section:loveLife]\n## Love Life & Sexual Health\n`;
    const parts: string[] = [];
    if (ll.status) parts.push(`Status: ${ll.status}`);
    if (ll.relationship) parts.push(`Relationship quality: ${ll.relationship}`);
    if (ll.satisfaction) parts.push(`Satisfaction: ${ll.satisfaction}`);
    if (ll.libido) parts.push(`Libido: ${ll.libido}`);
    if (ll.libidoChange) parts.push(`Libido change: ${ll.libidoChange}`);
    if (ll.frequency) parts.push(`Sexual frequency: ${ll.frequency}`);
    if (ll.orgasm) parts.push(`Orgasm: ${ll.orgasm}`);
    if (ll.concerns && ll.concerns.length) parts.push(`Concerns: ${ll.concerns.join(', ')}`);
    if (ll.reproductiveGoals && ll.reproductiveGoals.length) parts.push(`Reproductive goals: ${ll.reproductiveGoals.join(', ')}`);
    ctx += parts.join('. ') + '\n';
    if (ll.note) ctx += `Notes: ${ll.note}\n`;
    ctx += `[/section:loveLife]\n\n`;
  }

  // ── 15. Environment ──
  const env = state.importedData.environment;
  const emf = state.importedData.emfAssessment;
  const hasSavedEMFAssessments = !!(emf && Array.isArray(emf.assessments) && emf.assessments.length > 0);
  if (includeInsightCards && hasCardContent(env)) {
    ctx += `[section:environment]\n## Environment\n`;
    const parts: string[] = [];
    if (env.setting) parts.push(`Setting: ${env.setting}`);
    if (env.climate) parts.push(`Climate: ${env.climate}`);
    if (env.altitude) parts.push(`Altitude exposure: ${env.altitude}`);
    if (env.inhaledExposures && env.inhaledExposures.length) parts.push(`Smoking / inhaled exposure: ${env.inhaledExposures.join(', ')}`);
    if (env.occupationalExposures && env.occupationalExposures.length) parts.push(`Work / hobby exposures: ${env.occupationalExposures.join(', ')}`);
    if (env.water) parts.push(`Water: ${env.water}`);
    if (env.waterConcerns && env.waterConcerns.length) parts.push(`Water concerns: ${env.waterConcerns.join(', ')}`);
    if (!hasSavedEMFAssessments && env.emf && env.emf.length) parts.push(`EMF exposure: ${env.emf.join(', ')}`);
    if (!hasSavedEMFAssessments && env.emfMitigation && env.emfMitigation.length) parts.push(`EMF mitigation: ${env.emfMitigation.join(', ')}`);
    if (env.homeLight) parts.push(`Home lighting: ${env.homeLight}`);
    if (env.air && env.air.length) parts.push(`Air quality: ${env.air.join(', ')}`);
    if (env.toxins && env.toxins.length) parts.push(`Toxin exposure: ${env.toxins.join(', ')}`);
    if (env.building) parts.push(`Building: ${env.building}`);
    ctx += parts.join('. ') + '\n';
    if (env.note) ctx += `Notes: ${env.note}\n`;
    ctx += `[/section:environment]\n\n`;
  }

  // ── 16. EMF Assessment (sub-section of Environment) ──
  if (includeInsightCards && hasSavedEMFAssessments) {
    ctx += `[section:emfAssessment]\n### EMF Assessment (Baubiologie SBM-2015)\n`;
    const sorted = [...emf!.assessments].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    const latest = sorted[0]!;
    ctx += `Assessment: ${fmtDate(latest.date)}${latest.label ? ' (' + latest.label + ')' : ''}${latest.consultant ? ' by ' + latest.consultant : ''}\n`;
    for (const room of Array.isArray(latest.rooms) ? latest.rooms : []) {
      const sleeping = room.sleeping !== false;
      ctx += `  ${room.name}${room.location ? ' (' + room.location + ')' : ''}${sleeping ? ' [sleeping area]' : ' [daytime area]'}:\n`;
      for (const [type, m] of Object.entries((room.measurements || {}) as Record<string, { value?: number | null; unit?: unknown; meter?: string | null } | null>)) {
        const def = SBM_2015_THRESHOLDS[type];
        if (!def || !m) continue;
        const meter = typeof m.meter === 'string' && m.meter.trim() ? m.meter.trim() : '';
        if (m.value == null) { if (meter) ctx += `    ${def.name}: value not recorded (meter: ${meter})\n`; continue; }
        const canonicalUnit = m.unit == null || m.unit === def.unit;
        const sev = canonicalUnit ? getEMFSeverity(type, m.value, sleeping) : null;
        const displayUnit = typeof m.unit === 'string' && m.unit.trim() ? m.unit : def.unit;
        ctx += `    ${def.name}: ${m.value} ${displayUnit}${sev ? ' — ' + sev.label : ''}${meter ? ' (meter: ' + meter + ')' : ''}\n`;
      }
      if (room.sources && room.sources.length) ctx += `    Sources: ${room.sources.join(', ')}\n`;
      if (room.mitigations && room.mitigations.length) ctx += `    Mitigations: ${room.mitigations.join(', ')}\n`;
      if (room.note) ctx += `    Room notes: ${room.note}\n`;
    }
    if (latest.note) ctx += `Notes: ${latest.note}\n`;
    if (sorted.length > 1) ctx += `(${sorted.length - 1} earlier assessment${sorted.length > 2 ? 's' : ''} also on file)\n`;
    if (latest.interpretation && latest.interpretation.text) {
      const interpParsed = parseCtxDate(latest.interpretation.date);
      ctx += `\nAI Interpretation (${interpParsed ? interpParsed.toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : 'recent'}):\n${latest.interpretation.text}\n`;
    }
    ctx += '[/section:emfAssessment]\n\n';
  }

  // ── 17. Context Change Timeline ──
  const changeHistory = state.importedData.changeHistory || [];
  ctx += buildContextChangeTimeline(changeHistory, {
    includeInsightCards,
    includeLightContext: ignoreContextToggles || isLightSunContextEnabled(),
    fmtDate,
  });

  // ── 18. Additional Context Notes ──
  const ctxNotes = state.importedData.contextNotes || '';
  if (includeInsightCards && ctxNotes.trim()) {
    ctx += `[section:contextNotes]\n## Additional Context Notes\n${ctxNotes.trim()}\n[/section:contextNotes]\n\n`;
  }

  // ── 19. Light & Sun lens ──
  if ((ignoreContextToggles || isLightSunContextEnabled()) && typeof labContextDeps.buildSunContext === 'function') {
    try {
      ctx += labContextDeps.buildSunContext({ tier: 'standard', ignoreContextToggles });
    } catch (e) { /* sun context is best-effort */ }
  }

  return ctx;
}
