import{captureLightAIView}from'./light-ai-view-values.js';
import type { ProfileData } from '../types/app-state.js';
// light-tools-ai-analysis.js — per-measurement AI interpretation for the
// Light Tools (Lux Meter, Flicker Detector, Sleep Darkness, CCT Meter,
// Spectrum Classifier, Glass Transmission, Eye-Level Audit).
//
// Thin wrapper around ai-verdict-engine. All tools share state.importedData.
// lightMeasurements[] so this module owns one engine that branches on
// `m.tool` for per-tool prompt context.

import { state } from './state.js';
import { isInsightContextCardsEnabled, isLightSunContextEnabled } from './lab-context-settings.js';
import { hasAssistantFeatureProvider } from './ai-feature-routing.js';
import { createAIVerdict, hashString } from './ai-verdict-engine.js';
import { LIGHTING_HARDWARE_CAVEATS } from './lighting-hardware-caveats.js';
import { formatHealthGoalsText } from './health-goals-utils.js';
import { aiActionOwner, registerAIActionHandler } from './ai-action-delegates.js';
import { lightMeasurementSourceLabel } from './light-env-model.js';
import type { LightMeasurement, LightRoom } from './light-env-model.js';
import { projectEnvironmentAI } from './light-environment-ai-presentation.js';
import { renderHTML } from './components/LightEnvironmentAI.svelte.html.js';
import type { AIVerdictAnalysis } from './ai-verdict-engine.js';

export interface MeasurementFactsInput extends LightMeasurement {
  extra?: NonNullable<LightMeasurement['extra']> & Record<string, unknown> | null | undefined;
}
export interface MeasurementContextInput extends MeasurementFactsInput {
  label?: unknown; notes?: unknown;
  roomId?: unknown;
  confidence?: unknown;
}
export interface AILightMeasurement extends MeasurementContextInput {
  id: string;
  aiAnalysis?: AIVerdictAnalysis | null;
}

function _formatNumber(n: unknown, digits = 1) {
  if (n == null || !Number.isFinite(n)) return '—';
  return Number(n).toFixed(digits).replace(/\.0$/, '');
}

function _cleanPromptText(value: unknown, maxLen: number) {
  return String(value ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}


function getRoomNameFor(m: MeasurementContextInput) {
  if (!m?.roomId) return null;
  const rooms = (state.importedData?.lightEnvironment?.rooms || []) as LightRoom[];
  return rooms.find(r => r.id === m.roomId)?.name || null;
}

export function getMeasurementFingerprint(m: MeasurementContextInput | null | undefined) {
  if (!m || !isLightSunContextEnabled()) return '';
  const parts = [
    'v3-reported-measurement-facts',
    m.capturedAt ?? 'unknown-time',
    m.label ?? '', m.notes ?? '',
    m.tool || '',
    typeof m.value === 'number' ? Math.round(m.value * 1000) / 1000 : String(m.value || ''),
    m.roomId || '',
    typeof m.confidence === 'number' && Number.isFinite(m.confidence) ? Math.round(m.confidence * 100) : 'unknown-confidence',
  ];
  if (!isInsightContextCardsEnabled()) parts.push('insight:0');
  if (m.extra && typeof m.extra === 'object') {
    for (const k of Object.keys(m.extra).sort()) {
      const v = m.extra[k];
      if (typeof v === 'number') parts.push(`${k}:${Math.round(v * 1000) / 1000}`);
      else if (typeof v === 'string' || typeof v === 'boolean') parts.push(`${k}:${v}`);
    }
  }
  return hashString(parts.join('|'));
}

const _TOOL_DESCRIPTIONS: Record<string, string> = {
  lux: 'Illuminance reading (general light level at the user\'s position)',
  flicker: 'Rolling-shutter camera screen for visible banding; not a calibrated flicker meter',
  darkness: 'Qualitative low-light camera check or user-entered photopic lux-meter reading',
  cct: 'Approximate warm/cool camera estimate; not spectrum or melanopic EDI',
  spectrum: 'Qualitative camera RGB pattern and banding screen; not a spectrometer',
  'glass-transmission': 'Two-sample relative camera-visible comparison through a window',
  audit: 'Eye-level multi-room camera walkthrough for relative brightness; not lux',
};

function _buildLuxContext(m: MeasurementFactsInput) {
  const cameraEstimate = m.extra?.source === 'camera-estimate';
  const lines = [
    'Tool: lux meter',
    cameraEstimate
      ? `Reading: ~${Math.round(m.value as number)} camera-estimated photopic lux; approximate and excluded from indoor scoring`
      : `Reading: ${Math.round(m.value as number)} photopic lux`,
  ];
  lines.push(`Sensor: ${lightMeasurementSourceLabel(m)}`);
  if (m.extra?.source === 'camera-estimate') lines.push(`Camera calibration confirmed: ${m.extra?.calibrationConfirmed === true ? 'yes' : 'no — do not threshold'}`);
  if (m.extra?.calibrationFactor && m.extra.calibrationFactor !== 1) {
    lines.push(`Calibration factor applied: ×${_formatNumber(m.extra.calibrationFactor, 2)}`);
  }
  return lines;
}

function _buildFlickerContext(m: MeasurementFactsInput) {
  const lines = [`Tool: flicker detector`];
  const SCORE_LABELS: Record<number, string> = { 0: 'no rolling-shutter banding detected', 1: 'some banding', 2: 'clear banding', 3: 'strong banding' };
  const score = Math.round((m.value || 0) as number);
  lines.push(`Flicker score: ${score}/3 — ${SCORE_LABELS[score] || 'unknown'}`);
  if (m.extra?.label) lines.push(`Tool's verdict: ${_cleanPromptText(m.extra.label, 120)}`);
  const banding = m.extra?.peakBanding ?? m.extra?.bandingRatio;
  if (banding != null) lines.push(`Peak banding (intra-frame): ${_formatNumber(banding, 2)}`);
  if (m.extra?.stripes != null) lines.push(`Rolling-shutter stripe count: ${m.extra.stripes}`);
  if (m.extra?.frameRatio != null) lines.push(`Frame-luma variance: ${_formatNumber(m.extra.frameRatio, 3)}`);
  return lines;
}

function _buildDarknessContext(m: MeasurementFactsInput) {
  const lines = [`Tool: sleep-light check`];
  if (m.extra?.method === 'meter-entry' || m.extra?.source === 'meter-entry') {
    lines.push(`Meter entry: ${_formatNumber(m.value, 2)} photopic lux (not melanopic EDI)`);
  } else {
    lines.push(`Qualitative camera result: ${_cleanPromptText(m.extra?.levelLabel || 'unknown', 120)}`);
    lines.push(`Camera level: ${_formatNumber(m.extra?.cameraLevel ?? m.value, 0)}%; not lux and not a hormone estimate`);
  }
  return lines;
}

function _buildCCTContext(m: MeasurementFactsInput) {
  const lines = [`Tool: camera warm/cool estimate`, `Approximate color temperature: ~${Math.round((m.value as number) / 100) * 100} K`];
  const blueRatio = m.extra?.cameraBlueRatioProxy ?? m.extra?.melanopic;
  if (blueRatio != null) lines.push(`Camera RGB blue-ratio proxy (not melanopic EDI): ${_formatNumber(blueRatio, 2)}`);
  if (m.extra?.temperatureTone) lines.push(`Tone: ${_cleanPromptText(m.extra.temperatureTone, 80)}`);
  if (m.extra?.bandingDetected || m.extra?.pwmActive) lines.push('Rolling-shutter banding detected during reading; frequency and modulation are unknown');
  return lines;
}

function _buildSpectrumContext(m: MeasurementFactsInput) {
  const lines = [`Tool: spectrum classifier`, `Source classification: ${_cleanPromptText(m.value || m.extra?.label || 'unknown', 120)}`];
  if (m.extra?.reason) lines.push(`Tool's reasoning: ${_cleanPromptText(m.extra.reason, 200)}`);
  const blueRatio = m.extra?.cameraBlueRatioProxy ?? m.extra?.melanopic;
  if (blueRatio != null) lines.push(`Camera RGB blue-ratio proxy (not melanopic EDI): ${_formatNumber(blueRatio, 2)}`);
  if (m.extra?.circadian) lines.push(`Circadian category: ${_cleanPromptText(m.extra.circadian, 40)}`);
  if (m.extra?.r != null && m.extra?.g != null && m.extra?.b != null) {
    lines.push(`RGB ratios: R=${_formatNumber(m.extra.r, 2)} G=${_formatNumber(m.extra.g, 2)} B=${_formatNumber(m.extra.b, 2)}`);
  }
  return lines;
}

function _buildGlassContext(m: MeasurementFactsInput) {
  if (m.extra?.method === 'reported-relative-ratio') return ['Tool: reported relative window response', `Reported ratio: ${_formatNumber(m.value, 3)}; acquisition method is not recorded. Do not infer camera exposure, calibrated visible, UV or IR transmission.`];
  const lines = [`Tool: two-sample camera window comparison`];
  const pct = Math.round(((m.value || 0) as number) * 100);
  lines.push(`Relative camera-visible response: about ${pct}%; not calibrated visible, UV, or IR transmission`);
  if (m.extra?.lockMode !== 'manual') lines.push('Camera auto-exposure was active; treat as qualitative only');
  return lines;
}

function _buildAuditContext(m: MeasurementFactsInput) {
  const lines = [`Tool: eye-level audit (multi-room walkthrough)`, `Rooms detected: ${Math.round((m.value || 0) as number)}`];
  const rooms = m.extra?.rooms;
  if (Array.isArray(rooms) && rooms.length) {
    for (const r of (rooms as { index?: unknown; label?: unknown; levelLabel?: unknown }[]).slice(0, 6)) {
      const label = _cleanPromptText(r.label, 80);
      const level = _cleanPromptText(r.levelLabel || 'relative', 40);
      lines.push(`  - Room ${r.index}${label ? ' (' + label + ')' : ''}: ${level} camera brightness`);
    }
  }
  return lines;
}

export function buildMeasurementFacts(m: MeasurementFactsInput) {
  switch (m.tool) {
    case 'lux': return _buildLuxContext(m);
    case 'flicker': return _buildFlickerContext(m);
    case 'darkness': return _buildDarknessContext(m);
    case 'cct': return _buildCCTContext(m);
    case 'spectrum': return _buildSpectrumContext(m);
    case 'glass-transmission': return _buildGlassContext(m);
    case 'audit': return _buildAuditContext(m);
    default: return [`Tool: ${m.tool || 'unknown'}`, `Value: ${m.value}`];
  }
}

export function buildMeasurementContext(m: MeasurementContextInput | null | undefined) {
  if (!m || !isLightSunContextEnabled()) return '';
  const lines = ['### Measurement', ...(buildMeasurementFacts(m))];
  const desc = _TOOL_DESCRIPTIONS[m.tool as string];
  if (desc) lines.push(`Tool description: ${desc}`);
  lines.push(typeof m.confidence === 'number' && Number.isFinite(m.confidence) ? `Confidence: ${Math.round(m.confidence * 100)}%` : 'Confidence: not recorded');
  if (typeof m.label === 'string' && m.label) lines.push(`Label: ${m.label.replace(/\s+/g, ' ').trim().slice(0, 120)}`);
  if (typeof m.notes === 'string' && m.notes) lines.push(`Reported notes: ${m.notes.replace(/\s+/g, ' ').trim().slice(0, 2000)}`);
  if (m.capturedAt) {
    const d = new Date(m.capturedAt);
    const hour = d.getHours();
    const timeOfDay = hour < 6 ? 'pre-dawn' :
      hour < 9 ? 'morning' :
      hour < 17 ? 'daytime' :
      hour < 20 ? 'evening' :
      hour < 23 ? 'night' : 'late night';
    lines.push(`Captured: ${d.toLocaleString()} (${timeOfDay})`);
  }
  const room = getRoomNameFor(m);
  // Bound user-supplied room name to prevent prompt-injection.
  if (room) lines.push(`Room: ${String(room).replace(/\s+/g, ' ').trim().slice(0, 80)}`);
  if (isInsightContextCardsEnabled()) {
    const goals = formatHealthGoalsText(state.importedData?.healthGoals);
    const sleep = state.importedData?.sleepRest;
    const userContextLines: string[] = [];
    if (goals) userContextLines.push(`User goals: ${_cleanPromptText(goals, 200)}`);
    if (sleep && typeof sleep === 'object') {
      if (sleep.duration) userContextLines.push(`Sleep duration: ${_cleanPromptText(sleep.duration, 80)}`);
      if (sleep.quality) userContextLines.push(`Sleep quality: ${_cleanPromptText(sleep.quality, 80)}`);
      if (sleep.schedule) userContextLines.push(`Sleep schedule: ${_cleanPromptText(sleep.schedule, 80)}`);
      if (Array.isArray(sleep.issues) && sleep.issues.length) {
        const issues = sleep.issues.map(i => _cleanPromptText(i, 60)).filter(Boolean);
        if (issues.length) userContextLines.push(`Sleep issues: ${issues.join(', ')}`);
      }
      if (sleep.qualityScore != null) userContextLines.push(`Sleep quality score: ${sleep.qualityScore}`);
    }
    if (userContextLines.length) {
      lines.push('');
      lines.push('### User context');
      lines.push(...userContextLines);
    }
  }
  return lines.join('\n');
}

const SYSTEM_PROMPT = [
  'You interpret a single environmental light measurement (lux / flicker / sleep-darkness / CCT / spectrum / glass-transmission / multi-room audit).',
  'Return ONLY valid JSON with three keys: {"dot":"green|yellow|red|gray","tip":"string","detail":"string"}.',
  '',
  'Interpretation rules by tool type:',
  '',
  'lux: ordinary photopic lux is not melanopic EDI. Use sensor or meter-entry values as general brightness spot-checks. All camera estimates, including one-point-calibrated values, stay approximate, excluded from indoor scoring, and gray.',
  'flicker: score 0 means no camera banding detected, not flicker-free. Scores 1–3 indicate increasing banding strength; no frequency or health effect is measured.',
  'darkness: meter-entry photopic lux can flag visible sleep-time light but remains spectrum-blind. Camera-relative darkness results are qualitative and must never produce melatonin percentages, phase-shift claims, or lux thresholds.',
  'CCT: camera estimate is approximate and cannot establish spectral completeness or melanopic content. Time of day changes interpretation, but CCT alone never determines safety.',
  'spectrum: camera RGB is a warm/cool pattern, not a spectrometer. Never infer full spectrum, UV, infrared, or missing wavelengths.',
  'glass transmission: result is a two-sample camera-visible ratio. It cannot infer calibrated visible, UVA, UVB, or infrared transmission.',
  'audit (multi-room): look for room-to-room variation. Bedroom + living-room having near-identical relative brightness suggests over-lit bedrooms or under-lit living spaces.',
  '',
  ...LIGHTING_HARDWARE_CAVEATS,
  '',
  'tip: one sentence, max 14 words. Reference specific number + concrete action when relevant.',
  'detail: 1–2 sentences. State measurement quality before interpretation. Never convert ordinary lux/CCT/RGB into melanopic dose, hormone suppression, or guaranteed sleep effects. If banding is flagged, honor the hardware caveats and never suggest a generic dimmer.',
  '',
  'No "you should" — be observational. No emoji.',
].join('\n');

function getMeasurements(data: ProfileData = state.importedData): AILightMeasurement[] {
  if (!data) return [];
  if (!Array.isArray(data.lightMeasurements)) data.lightMeasurements = [];
  return data.lightMeasurements as AILightMeasurement[];
}

const engine = createAIVerdict<AILightMeasurement>({
  getTarget: (id, data) => getMeasurements(data).find(m => m.id === id),
  getId: (m) => m?.id,
  getAIAnalysis: (m) => m?.aiAnalysis || null,
  setAIAnalysis: (m, v) => { if (v == null) delete m.aiAnalysis; else m.aiAnalysis = v; },
  getFingerprint: getMeasurementFingerprint,
  buildContext: buildMeasurementContext,
  systemPrompt: SYSTEM_PROMPT,
  maxTokens: 350,
  canAnalyze: () => isLightSunContextEnabled(),
  // Skip the audit aggregate row — its per-room lux entries get analyzed
  // on their own (saveMeasurement fires once per pause).
  shouldAutoFire: (m) => isLightSunContextEnabled() && !['audit', 'brightness-proxy'].includes(m?.tool as string),
  getAllTargets: getMeasurements,
  // Anchor the post-verdict rebuild to the row's room so the user
  // stays put when the verdict lands. Portable readings (no roomId)
  // have no specific anchor — let the auto-pick handle them.
  getScrollAnchor: (m) => m?.roomId ? `[data-id="${CSS.escape(String(m.roomId))}"]` : null,
});

export const analyzeMeasurementAI = engine.analyze;
export const refreshMeasurementAIAnalysis = engine.refresh;
registerAIActionHandler('refresh-measurement', refreshMeasurementAIAnalysis);
export const maybeAnalyzeMeasurementAfterSave = engine.maybeAfterFinish;

// ─── Render ────────────────────────────────────────────────────────────

export function getMeasurementAIView(m: AILightMeasurement | null | undefined) {
  if (!m || !isLightSunContextEnabled()) return null;
  if (m.tool === 'audit') return null; // aggregate row carries no per-tool verdict
  if (!hasAssistantFeatureProvider() && !(m.aiAnalysis?.status === 'ok' && m.aiAnalysis?.dot)) return null;
  return captureLightAIView(projectEnvironmentAI({ kind: 'measurement', status: engine.getStatus(m), analysis: m.aiAnalysis,
    targetId: m.id, actionOwner: aiActionOwner(),
  }));
}
export function renderMeasurementAIInline(m: AILightMeasurement | null | undefined){const view=getMeasurementAIView(m);return view?renderHTML({view}):'';}
