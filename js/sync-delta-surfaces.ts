// sync-delta-surfaces.js - ImportedData surfaces covered by per-row sync.

// See memory/project_evolu_delta_refactor_plan.md for full design + risk
// register. Short version: every pushProfile writes the entire importedData
// blob into one CRDT message. Evolu's per-owner relay quota fills after
// enough full-state pushes, creating recurring "phone says committed,
// desktop sees stale" wedges. The cure is to use Evolu the way it expects:
// many small rows mutated independently.
//
// Pull-side: blob merge establishes the baseline first, then per-row state overlays on top.
// Per-row wins on disagreement because each row carries its own LWW timestamp
// and usually reflects the up-to-the-moment state, while the blob may be a
// stale snapshot from before another device synced. The pull overlay still
// preserves a local blob item whose embedded edit timestamp is newer than the
// row payload, so an immediate pull-after-save cannot undo a local edit before
// its itemRow update lands.

// Arrays subject to delta sync. Dotted paths are honored by the push-side
// planners and pull-side overlays.
export const DELTA_ARRAYS = [
  'sunSessions',
  'lightDevices',
  'deviceSessions',
  'lightAudits',
  'lightMeasurements',
  // Nested arrays ride per-row CRDTs so Phase 2 does not regress room/screen
  // edits to wholesale last-write-wins on the parent object.
  'lightEnvironment.rooms',
  'lightEnvironment.screens',
  'entries',
  'notes',
  'supplements',
  'healthGoals',
  'changeHistory',
  'chatSummaries',
  'importSnapshots',
  // Reviewed meal records sync as ordinary per-meal rows. Image persistence is
  // sanitized to the 240px thumbnail before this surface is updated.
  'nutritionMeals',
];

// Keyed-object shapes subject to delta sync.
export const DELTA_MAPS = [
  'markerNotes',
  'markerValueNotes',
  'customMarkers',
  // Identity-scoped custom marker removal/restoration history.
  'customMarkerLifecycle',
  'markerPlacements',
  'labOrdering',
  'manualValues',
  // Monotonic per-panel removals/restores survive without dropping sibling samples.
  'labPanelTombstones',
  // Durable privacy deletions for device-local manual wearable rows. Raw
  // wearable rows stay per-device, so these per-metric/date markers are what
  // stop another device (or a legacy biometrics migration) resurrecting a
  // reading after the user deletes it.
  'manualMetricTombstones',
  // Explicit manual body readings only; raw vendor histories remain device-local.
  'manualBodyReadings',
  'refOverrides',
  'categoryLabels',
  'categoryIcons',
  'markerLabels',
  'wearablePrimaryOverride',
  // Per-score embedded Biology Score AI answers keyed by score id.
  'biologyScoreAI',
  // Keep SNPs per-key so independent raw DNA imports compose across devices.
  // The rest of `genetics` remains a scalar.
  'genetics.snps',
  // Explicit per-SNP removals/restores cannot be inferred from an empty call map.
  'geneticsSnpTombstones',
  // Whole-genome and maternal deletions retain independent restoration generations.
  'geneticsLifecycle',
  // Singleton-per-day AI verdicts keyed by ISO date.
  'lightDailyVerdicts',
  // Profile-scoped Context source preferences keyed by source slug. These
  // affect Biology Score context review fingerprints, so they must travel
  // with the synced review instead of living only in browser chrome storage.
  'contextSourceSettings',
];

// Singleton-shape importedData fields.
export const DELTA_SCALARS = [
  'diagnoses', 'diet', 'exercise', 'sleepRest', 'lightCircadian',
  'stress', 'loveLife', 'environment',
  'interpretiveLens', 'contextNotes',
  'menstrualCycle', 'emfAssessment', 'genetics', 'biometrics',
  // Dotted scalar; rooms/screens stay array-shaped above.
  'lightEnvironment.burdenAI',
  // Agent Access capability state is profile data, not per-browser chrome.
  // Token + context key are carried only inside Evolu's encrypted profile
  // payload/delta rows; the relay still receives encryptedContext only.
  'agentAccess',
  // Preference-only Agent Access context size knob. Keep separate from the
  // credential scalar so changing 7/30/90 days cannot republish stale tokens.
  'agentAccessWearableSeriesDays',
  'sunCorrelations', 'lifelightProfile', 'sunDefaults',
  'channelMixAI', 'biologyScoreContextAI', 'biologyScoreContextSettings',
  'wearableSummary', 'wearableCardOrder',
  'nutritionContextDays',
  'nutritionTargets',
];
