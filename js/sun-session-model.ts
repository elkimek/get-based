// sun-session-model.js — shared Sun session option and safety model.
//
// Keep these constants out of UI/store modules so the active-session ticker,
// persisted session store, and public sun.js facade all use one source.

export type PhotosensitivityTier = 'unknown' | 'none' | 'mild' | 'moderate' | 'severe';
export interface SunSessionExposureInput {
  bodyExposure?: {
    fraction?: number | null;
    glassBetween?: boolean;
    sunscreenSPF?: number | null;
    rotatedSides?: boolean;
  } | null;
  posture?: string | null;
  surfaceAlbedo?: string | null;
  eyeExposure?: { mode?: string | null; [key: string]: unknown } | null;
}
type SessionInputField = 'id' | 'updatedAt' | 'startedAt' | 'endedAt' | 'durationMin' | 'location' | 'reportedInputsVersion'
  | 'bodyExposure' | 'eyeExposure' | 'posture' | 'surfaceAlbedo' | 'exposureSegments'
  | 'accumulatedPausedMs' | 'paused' | 'pausedAt' | 'resumedAt';
export type SunSessionInputSnapshot = Partial<Record<SessionInputField, unknown>>;
export interface SunSessionProfileSnapshot { sunDefaults?: unknown; lightCircadian?: { skinType?: unknown } | null }

// Photosensitizing medication flags. Drug, dose, formulation, reaction type,
// and individual response differ too much for a universal MED multiplier.
// Tiers control caution prominence only; numeric burn estimates remain the
// base skin-type estimate and explicitly exclude medication effects.
export const PHOTOSENSITIVE_MED_TIERS = [
  { key: 'unknown',  label: 'Not reviewed', medScale: null, examples: 'medicine, supplement, and topical-product warnings have not been reviewed' },
  { key: 'none',     label: 'None',      medScale: 1.0,  examples: '' },
  { key: 'mild',     label: 'Possible',  medScale: null, examples: 'a medicine or topical product with a possible sunlight warning' },
  { key: 'moderate', label: 'Known warning', medScale: null, examples: 'a medicine labeled for photosensitivity or sun precautions' },
  { key: 'severe',   label: 'Prior reaction / strong warning', medScale: null, examples: 'a prior phototoxic/photoallergic reaction or clinician-directed strict avoidance' },
] satisfies Array<{ key: PhotosensitivityTier; label: string; medScale: number | null; examples: string }>;

// Map tier key to a multiplier. Non-numeric caution tiers intentionally
// return null so callers keep the base estimate and explain the uncertainty.
export function photosensitiveMedScale(tier: unknown) {
  const t = PHOTOSENSITIVE_MED_TIERS.find(x => x.key === tier);
  return t ? t.medScale : null;
}

// Normalize legacy boolean photosensitiveMeds storage into a tier key.
// boolean true → 'moderate' for legacy caution display; it no longer implies
// a universal numeric threshold reduction.
export function _normalizePSMTier(raw: unknown): PhotosensitivityTier {
  if (raw === true) return 'moderate';
  if (raw === false) return 'none';
  if (raw == null || raw === '') return 'unknown';
  if (typeof raw === 'string' && PHOTOSENSITIVE_MED_TIERS.some(t => t.key === raw)) return raw as PhotosensitivityTier;
  return 'unknown';
}

// Standard quick-presets for the speed log. Fractions reflect a SINGLE
// position (front-only OR back-only at any one moment) — capped at the
// anatomical max of ~0.55. Use the in-session Side change button at the
// moment of turning to record a boundary between timed segments; rotation
// itself never multiplies a dose.
//
// Cite: fractions derive from the Wallace rule of nines + Lund-Browder
// (1944) chart, then halved (anterior face only). Face + hands ≈ 4.5%
// face + 2.5% hands = 7% total body, ~5% projected to one side.
// T-shirt + shorts exposes face/hands/forearms/lower legs ≈ 20%.
// Swimwear exposes everything except briefs (~45% one side per Holick
// 2007's "10% body surface = ~2 cm² per kg of pre-vit-D substrate").
// Sunbathing tops out at ~50% one side per the dminder convention.
// AI verdict math for synthesis ("you got 1500 IU because 20% of your
// skin saw 15 min of UVI 7") is rooted in these fractions.
export const EXPOSURE_PRESETS = [
  { key: 'face_hands', label: 'Face + hands',         fraction: 0.05 },
  { key: 'tshirt',     label: 'T-shirt + shorts',     fraction: 0.20 },
  { key: 'swimwear',   label: 'Swimwear',             fraction: 0.45 },
  { key: 'sunbathing', label: 'Sunbathing',           fraction: 0.50 },
];

// Posture options surfaced in pickers + applied as a multiplier on the
// effective body fraction.
export const POSTURE_OPTIONS = [
  { key: 'standing',     label: 'Standing / walking' },
  { key: 'sitting',      label: 'Sitting / reclined' },
  { key: 'lying-supine', label: 'Lying face-up' },
  { key: 'lying-prone',  label: 'Lying face-down' },
];

// Posture orientation multipliers relative to horizontal global irradiance.
// Lying flat is anchored at 1.0 (horizontal plane); upright postures receive
// less direct horizontal-plane flux at high sun while seeing more ground albedo.
export const POSTURE_MULTIPLIERS: Readonly<Record<string, number>> = {
  standing: 0.75,
  sitting: 0.70,
  'lying-supine': 1.0,
  'lying-prone': 1.0,
};

// Surface albedo dropdown values — UV reflection from below augments
// upright irradiance by ~(albedo × 0.5) and horizontal lying by ~(albedo × 0.15).
export const SURFACE_OPTIONS = [
  { key: 'grass',    label: 'Grass / dirt (~3% reflect)' },
  { key: 'concrete', label: 'Concrete / pavement (~10%)' },
  { key: 'sand',     label: 'Sand (~25%)' },
  { key: 'water',    label: 'Water / pool (~10%)' },
  { key: 'snow',     label: 'Snow / ice (~80%)' },
];

// Surface albedo (UV reflectance). Open water is ~0.08-0.10 except grazing angles.
export const SURFACE_ALBEDO: Readonly<Record<string, number>> = {
  grass: 0.03,
  concrete: 0.10,
  sand: 0.25,
  water: 0.10,
  snow: 0.80,
};

// Snapshot calculation inputs, not derived outputs. Same-ID sync adoption can
// mutate a record in place without changing its object identity.
export function sunSessionInputKey(
  session: SunSessionInputSnapshot, data: SunSessionProfileSnapshot | null | undefined,
) {
  return JSON.stringify([
    ...(['id', 'updatedAt', 'startedAt', 'endedAt', 'durationMin', 'location', 'reportedInputsVersion',
      'bodyExposure', 'eyeExposure', 'posture', 'surfaceAlbedo', 'exposureSegments',
      'accumulatedPausedMs', 'paused', 'pausedAt', 'resumedAt'] as const).map(key => session[key]),
    data?.sunDefaults, data?.lightCircadian?.skinType,
  ]);
}

// The live ticker and completed-session replay use identical exposure inputs.
export function sunSessionExposure(sess: SunSessionExposureInput) {
  const bodyModifiers = {
    glassBetween: !!sess.bodyExposure?.glassBetween,
    sunscreenSPF: sess.bodyExposure?.sunscreenSPF || 0,
  };
  const isLying = sess.posture === 'lying-supine' || sess.posture === 'lying-prone';
  const albedo = SURFACE_ALBEDO[sess.surfaceAlbedo!] ?? 0;
  // An upward-facing horizontal body has minimal direct ground view factor
  // (only multiple atmospheric back-scattering), whereas upright postures
  // directly intercept ground-reflected UV.
  const albedoFactor = 1 + albedo * (isLying ? 0.15 : 0.5);
  // Simultaneous direct-sun exposure cannot exceed one side of the body (~0.55).
  const rawFraction = Number(sess.bodyExposure?.fraction ?? 0);
  const bodyExposureFraction = Number.isFinite(rawFraction) && rawFraction > 0
    ? Math.min(0.55, rawFraction)
    : 0;
  return {
    bodyExposureFraction,
    skinIrradianceMultiplier: Math.max(0, Math.min(1.5,
      (POSTURE_MULTIPLIERS[sess.posture!] ?? 0.75) * albedoFactor)),
    bodyModifiers,
    eyeExposure: bodyModifiers.glassBetween && sess.eyeExposure?.mode === 'direct'
      ? { ...sess.eyeExposure, mode: 'glass-window' } : sess.eyeExposure,
  };
}

export const EYE_MODES = [
  { key: 'direct',         label: 'Eyes uncovered',     pickerLabel: 'Eyes uncovered (never stare at sun)', warn: true },
  { key: 'sunglasses',     label: 'UV-blocking sunglasses', pickerLabel: 'UV-blocking sunglasses' },
  { key: 'clear-glasses',  label: 'Clear UV-blocking lenses', pickerLabel: 'Clear UV-blocking lenses' },
  { key: 'closed-eyes',    label: 'Closed eyes',        pickerLabel: 'Closed eyes' },
  { key: 'glass-window',   label: 'Through window glass', pickerLabel: 'Through window glass' },
  { key: 'indoor',         label: 'Not eye-exposed',    pickerLabel: 'Not eye-exposed' },
];

export const LENS_TINTS = [
  { key: 'clear',         label: 'Clear (no tint)' },
  { key: 'polarized',     label: 'Polarized' },
  { key: 'photochromic',  label: 'Photochromic' },
  { key: 'blue-blocker',  label: 'Blue blocker' },
  { key: 'amber',         label: 'Amber / red' },
];
