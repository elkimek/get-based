import{captureLightAIView}from'./light-ai-view-values.js';
import type { ProfileData } from '../types/app-state.js';
// light-screen-ai-analysis.js — per-screen AI verdict for the Light
// Environment screens (phone, tablet, laptop, monitor, TV, e-reader).
//
// Storage: screen.aiAnalysis on each screen object (lightEnvironment.
// screens is on the per-row CRDT — verdicts sync naturally). Rendering
// a configured device queues analysis when its verdict is idle or stale.
// Per-session screen-ID/fingerprint keys suppress repeated analysis of
// unchanged data; explicit refresh bypasses the verdict cache.

import { captureAIVerdictOwner } from './ai-verdict-owner.js';
import { state } from './state.js';
import { isInsightContextCardsEnabled, isLightSunContextEnabled } from './lab-context-settings.js';
import { hasAssistantFeatureProvider } from './ai-feature-routing.js';
import { createAIVerdict, hashString } from './ai-verdict-engine.js';
import { LIGHTING_HARDWARE_CAVEATS } from './lighting-hardware-caveats.js';
import { formatHealthGoalsText } from './health-goals-utils.js';
import { aiActionOwner, registerAIActionHandler } from './ai-action-delegates.js';

import type { LightRoom, LightScreen } from './light-env-model.js';
import { projectEnvironmentAI } from './light-environment-ai-presentation.js';
import { renderHTML } from './components/LightEnvironmentAI.svelte.html.js';
import type { AIVerdictAnalysis } from './ai-verdict-engine.js';

export interface AIScreen extends LightScreen { id: string; aiAnalysis?: AIVerdictAnalysis | null; }

function _getRooms() { return (state.importedData?.lightEnvironment?.rooms || []) as LightRoom[]; }
function _getRoomFor(s: LightScreen) {
  if (!s?.roomId) return null;
  return _getRooms().find(r => r.id === s.roomId) || null;
}

const _DEVICE_LABELS: Record<string, unknown> = {
  phone: 'phone', tablet: 'tablet', laptop: 'laptop',
  monitor: 'monitor', tv: 'TV', ereader: 'e-reader',
};

export function getScreenFingerprint(s: LightScreen | null | undefined) {
  if (!s || !isLightSunContextEnabled()) return '';
  const parts = [
    'v3-explicit-unknowns',
    s.device || '',
    s.roomId || 'portable',
    s.hoursPerDay == null ? 'unknown' : Math.round((s.hoursPerDay as number) * 10) / 10,
    s.eveningUseAfterSunset == null ? 'unknown' : Math.round((s.eveningUseAfterSunset as number) * 10) / 10,
    s.blueBlockerEnabled == null ? 'unknown' : s.blueBlockerEnabled ? 1 : 0,
  ];
  if (!isInsightContextCardsEnabled()) parts.push('insight:0');
  return hashString(parts.join('|'));
}

export function buildScreenContext(s: LightScreen | null | undefined) {
  if (!s || !isLightSunContextEnabled()) return '';
  const lines: string[] = [];
  const room = _getRoomFor(s);

  lines.push('### Screen');
  lines.push(`Device: ${_DEVICE_LABELS[s.device as string] || s.device || 'unspecified'}`);
  // Bound user-supplied room name to prevent prompt-injection via a
  // crafted name like "Bedroom\n[SYSTEM: ...]". 80 chars is plenty for
  // any real room name.
  const safeRoomName = room ? String(room.name || '').replace(/\s+/g, ' ').trim().slice(0, 80) : '';
  lines.push(`Used in: ${room ? safeRoomName + ' (room-bound)' : 'portable / multiple rooms'}`);
  lines.push(`Hours per day: ${s.hoursPerDay != null ? s.hoursPerDay : '—'}`);
  if (s.eveningUseAfterSunset != null) {
    const ev = Number(s.eveningUseAfterSunset);
    lines.push(`Time after sunset: ${ev > 0 ? ev + ' hr' : 'none'}`);
  }
  lines.push(`Blue-reduction measure noted: ${s.blueBlockerEnabled == null ? 'unknown' : s.blueBlockerEnabled ? 'yes (type and attenuation unknown; do not treat exposure as zero)' : 'no'}`);

  // Bedroom-phone signal — important timing context, not a measured dose.
  if (s.device === 'phone' && room && /bedroom|sleep/i.test(room.name || '')) {
    lines.push('');
    lines.push('NOTE: phone is bound to a sleep room; ask whether it is used near bedtime and at what brightness. Do not infer dose from location alone.');
  }

  // User context
  if (isInsightContextCardsEnabled()) {
    const sleep = state.importedData?.sleepRest;
    const goals = formatHealthGoalsText(state.importedData?.healthGoals);
    const userContextLines: string[] = [];
    if (goals) userContextLines.push(`Health goals: ${String(goals).slice(0, 200)}`);
    if (sleep && typeof sleep === 'object') {
      if (sleep.duration) userContextLines.push(`Sleep duration: ${String(sleep.duration).replace(/\s+/g, ' ').trim().slice(0, 80)}`);
      if (sleep.quality) userContextLines.push(`Sleep quality: ${String(sleep.quality).replace(/\s+/g, ' ').trim().slice(0, 80)}`);
      if (sleep.schedule) userContextLines.push(`Sleep schedule: ${String(sleep.schedule).replace(/\s+/g, ' ').trim().slice(0, 80)}`);
      if (Array.isArray(sleep.issues) && sleep.issues.length) {
        const issues = sleep.issues.map(i => String(i || '').replace(/\s+/g, ' ').trim().slice(0, 60)).filter(Boolean);
        if (issues.length) userContextLines.push(`Sleep issues: ${issues.join(', ')}`);
      }
      if (sleep.qualityScore != null) userContextLines.push(`Sleep quality (self-rated): ${sleep.qualityScore}/10`);
      if (sleep.bedtime) userContextLines.push(`Reported bedtime: ${sleep.bedtime}`);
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
  'You evaluate a single SCREEN device (phone, tablet, laptop, monitor, TV, e-reader) and its circadian impact.',
  'Return ONLY valid JSON: {"dot":"green|yellow|red|gray","tip":"string","detail":"string"}.',
  '',
  'dot:',
  '  green = no after-sunset use is recorded',
  '  yellow = moderate concern (multi-hour evening use without a blue blocker, or screens in sleep-relevant rooms)',
  '  red = high circadian disruption (phone in bed, multi-hour cool-bright evening use, screens visible from sleeping position)',
  '  gray = not enough data (no device set, no hours)',
  '',
  'Biology priors:',
  '  • A screen record contains timing, not eye-level light dose. Brightness, viewing distance, content, ambient light, and spectrum are not measured.',
  '  • Phone use in a sleep room is worth surfacing because it is close and often near bedtime, but do not diagnose disruption from location alone.',
  '  • TV, monitor, and laptop impact varies substantially with brightness, distance, duration, and surrounding room light.',
  '  • Night Shift, f.lux, tint, or glasses may reduce short-wavelength exposure. They do not erase it; changing color without lowering brightness may be insufficient.',
  '  • E-reader (e-ink) — backlight off OR warm-tinted = green; cool backlight on at night ≈ tablet impact.',
  '  • Tablet — between phone and laptop in impact. Position-dependent (held close like a phone vs propped on a table like a TV).',
  '',
  ...LIGHTING_HARDWARE_CAVEATS,
  '',
  'tip: one sentence, max 16 words. The single most-leveraged change for THIS screen.',
  'detail: 2–3 sentences. Cite entered hours and room context, but state that this is a behavior screen rather than a measured dose. Never claim a blue-reduction setting makes evening use harmless.',
  '',
  'No "you should" — be observational. No emoji.',
].join('\n');

function _getScreens(data: ProfileData = state.importedData) { return (data?.lightEnvironment?.screens || []) as AIScreen[]; }

const engine = createAIVerdict<AIScreen>({
  getTarget: (id, data) => _getScreens(data).find(s => s.id === id),
  getId: (s) => s?.id,
  getAIAnalysis: (s) => s?.aiAnalysis || null,
  setAIAnalysis: (s, v) => { if (v == null) delete s.aiAnalysis; else s.aiAnalysis = v; },
  getFingerprint: getScreenFingerprint,
  buildContext: buildScreenContext,
  systemPrompt: SYSTEM_PROMPT,
  maxTokens: 450,
  canAnalyze: () => isLightSunContextEnabled(),
  shouldAutoFire: () => isLightSunContextEnabled(),
  getAllTargets: _getScreens,
});

export const analyzeScreenAI = engine.analyze;
export const refreshScreenAIAnalysis = engine.refresh;
registerAIActionHandler('refresh-screen', refreshScreenAIAnalysis);

// ─── Render ────────────────────────────────────────────────────────────

// Track auto-fired screen IDs per session — same gate as the room
// auto-fire path; prevents tight-loop refire on transient errors.
const _autoFiredScreenKeys = new Set<string>();

export function getScreenAIView(s: AIScreen | null | undefined) {
  if (!s || !isLightSunContextEnabled()) return null;
  if (!hasAssistantFeatureProvider() && !(s.aiAnalysis?.status === 'ok' && s.aiAnalysis?.dot)) return null;
  const status = engine.getStatus(s);
  const a = s.aiAnalysis;
  const currentFingerprint = getScreenFingerprint(s);
  const cachedFingerprint = a?.fingerprint;
  const stale = !!(cachedFingerprint && cachedFingerprint !== currentFingerprint);

  // Auto-fire when the user has set a device (the only mandatory field
  // — defaults to 'phone') AND we don't have a fresh cached verdict.
  // The hours/blue-blocker fields can be defaulted; the `device` field
  // gates a meaningful verdict.
  const owner = captureAIVerdictOwner();
  const _autoKey = owner.key(`${s.id}:${currentFingerprint}`);
  if (s.device && (status === 'idle' || stale) && !_autoFiredScreenKeys.has(_autoKey)) {
    _autoFiredScreenKeys.add(_autoKey);
    setTimeout(() => { if (owner.current()) void engine.analyze(s).catch(() => {}); }, 0);
  }

  // Shimmer ONLY while a request is genuinely in flight. Stale-ok falls
  // through to the ok branch so the ↻ button stays reachable; auto-fire
  // updates the verdict underneath.
  return captureLightAIView(projectEnvironmentAI({ kind: 'screen', status, analysis: a,
    targetId: s.id, actionOwner: aiActionOwner(),
  }));
}
export function renderScreenAIBlock(s: AIScreen | null | undefined){const view=getScreenAIView(s);return view?renderHTML({view}):'';}
