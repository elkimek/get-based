import type { ClientExportObject, BundleProfile, ExportBundle, ClientDataReader, ChatThreadReader } from '../types/export.js';
import type { JSONImportOptions } from '../types/export-import.js';
import { configureValidRuntimeCallbacks } from './runtime-callbacks.js';
// export.js — JSON export/import, report facade, clear all data

import { createRetryingModuleLoader } from './retrying-module-loader.js';
import { getErrorMessage } from './caught-error.js';
import { projectPortableProfileData, hasPortableProfileContent, readStoredPortableProfile } from './portable-profile-data.js';
import { migrateCustomMarkerIdentities } from './custom-marker-identity.js';
import { migrateMarkerPlacements } from './marker-placement.js';
import { state } from './state.js';
import { prepareDemoBiologyData } from './demo-biology-data.js';
import { showNotification, showConfirmDialog } from './utils.js';
import { saveImportedData } from './data.js';
import {
  createDefaultProfileData,
  createProfile,
  getProfiles,
  migrateProfileData,
  profileStorageKey,
  saveProfiles,
  switchProfile,
} from './profile.js';
import { encryptedGetItem, encryptedSetItem, encryptedRemoveItem } from './crypto.js';
import { updateKeyCache } from './crypto-key-cache.js';
import { withCommittedPersonaStorage } from './persona-storage-transaction.js';
import { clearProfileStorage, listStoredProfileIds } from './profile-storage-cleanup.js';
import { findOrCreateLabEntry } from './lab-entry-mutations.js';
import { setLabEntryMarker } from './lab-entry.js';
import { getSelectedNodeUrl } from './nostr-discovery.js';
import { addDemoNutrition } from './demo-nutrition.js';
import { isPublicDemoMode, isPublicDemoSeeding, notifyPublicDemoBlocked, withPublicDemoSeeding } from './public-demo-mode.js';
import {
  buildReportAgentContext as buildReportAgentContextImpl,
  collectReportData as collectReportDataImpl,
  generateReportAISummary as generateReportAISummaryImpl,
} from './export-report.js';
import {
  buildReportHTML as buildReportHTMLImpl,
  exportPDFReport as exportPDFReportImpl,
} from './export-report-html.js';
import {
  clearDemoLoadingProfile,
  destroyWalletRuntimeDB,
  markDemoLoadingProfile,
  refreshImportRuntimeShell,
} from './export-runtime.js';
import {
  createClearedProfileRecord,
  markClearedProfilesForSync,
  propagateClearedProfilesToRelay,
} from './clear-all-profile-reset.js';





type ReportBuilderModule = typeof import('./export-report-builder.js');
type ExportImportModule = typeof import('./export-import.js');
const reportBuilderModuleLoader = createRetryingModuleLoader<ReportBuilderModule>(
  retry => retry ? loadReportBuilderRetryModule() : import('./export-report-builder.js'),
);

const exportImportModuleLoader = createRetryingModuleLoader<ExportImportModule>(
  retry => retry ? loadExportImportRetryModule() : import('./export-import.js'),
);

async function buildProfileNutritionArchive(profileId: string, canonicalData?: Record<string, unknown> | null) {
  const { buildNutritionArchive } = await import('./nutrition-store.js');
  return buildNutritionArchive(profileId, canonicalData);
}

export function isExportImportModuleLoaded() {
  return exportImportModuleLoader.module !== null;
}


function loadExportImportRetryModule(): Promise<ExportImportModule> {
  return import('./export-import.js?lazy-retry=1' as './export-import.js');
}


export function loadExportImportModule(): Promise<ExportImportModule> {
  return exportImportModuleLoader.load();
}


export async function importDataJSON(file: File, options: JSONImportOptions = {}) {
  if (isPublicDemoMode() && !isPublicDemoSeeding()) {
    notifyPublicDemoBlocked('Importing JSON files');
    return undefined;
  }
  try {
    const module = exportImportModuleLoader.module || await loadExportImportModule();
    return await module.importDataJSON(file, options);
  } catch (err) {
    console.error('[export] Could not load the JSON import flow:', err);
    showNotification('JSON import could not be loaded. Try again.', 'error');
    return undefined;
  }
}

export function isReportBuilderModuleLoaded() {
  return reportBuilderModuleLoader.module !== null;
}


function loadReportBuilderRetryModule(): Promise<ReportBuilderModule> {
  return import('./export-report-builder.js?lazy-retry=1' as './export-report-builder.js');
}


export function loadReportBuilderModule(): Promise<ReportBuilderModule> {
  return reportBuilderModuleLoader.load();
}


function reportReportBuilderLoadError(err: unknown) {
  console.error('[export] Could not load the report builder:', err);
  showNotification('Report builder could not be loaded. Try again.', 'error');
  return false;
}


const exportRuntimeDeps: Record<string, unknown> = {
  buildSidebar: null,
  navigate: null,
};


export function configureExportRuntimeDeps(deps: unknown = {}): Record<string, unknown> {
  return (configureValidRuntimeCallbacks as (current: Record<string, unknown>, updates: unknown, fields: readonly string[]) => Record<string, unknown>)(exportRuntimeDeps, deps, ["buildSidebar","navigate"]);
}

// ═══════════════════════════════════════════════
// PDF REPORT EXPORT FACADE
// ═══════════════════════════════════════════════
export async function generateReportAISummary(options: Parameters<typeof generateReportAISummaryImpl>[0] = {}) {
  return generateReportAISummaryImpl(options);
}

export function collectReportData(options: Parameters<typeof collectReportDataImpl>[0] = {}) {
  return collectReportDataImpl(options);
}

export function buildReportAgentContext(options: Parameters<typeof buildReportAgentContextImpl>[0] = {}) {
  return buildReportAgentContextImpl(options);
}

export function exportPDFReport(options: Parameters<typeof exportPDFReportImpl>[0] = {}) {
  return exportPDFReportImpl(options);
}

export function buildReportHTML(profileName: Parameters<typeof buildReportHTMLImpl>[0], sexLabel: Parameters<typeof buildReportHTMLImpl>[1], data: Parameters<typeof buildReportHTMLImpl>[2], flags: Parameters<typeof buildReportHTMLImpl>[3], notes: Parameters<typeof buildReportHTMLImpl>[4], supps: Parameters<typeof buildReportHTMLImpl>[5], contextSections: Parameters<typeof buildReportHTMLImpl>[6], options: Parameters<typeof buildReportHTMLImpl>[7] = {}) {
  return buildReportHTMLImpl(profileName, sexLabel, data, flags, notes, supps, contextSections, options);
}

export function openReportBuilder(presetId: unknown) {
  try {
    if (reportBuilderModuleLoader.module) return reportBuilderModuleLoader.module.openReportBuilder(presetId);
    return loadReportBuilderModule()
      .then(module => module.openReportBuilder(presetId))
      .catch(reportReportBuilderLoadError);
  } catch (err) {
    return reportReportBuilderLoadError(err);
  }
}

export function closeReportBuilder() {
  if (!reportBuilderModuleLoader.module) return undefined;
  try {
    return reportBuilderModuleLoader.module.closeReportBuilder();
  } catch (err) {
    console.error('[export] Could not close the report builder:', err);
    return undefined;
  }
}

// ═══════════════════════════════════════════════
// JSON EXPORT / IMPORT
// ═══════════════════════════════════════════════
// CHAT EXPORT/IMPORT HELPERS
// ═══════════════════════════════════════════════
async function _exportChatData(profileId: string) {
  const threadsRaw = await encryptedGetItem(`labcharts-${profileId}-chat-threads`);
  let threads: unknown;
  try { threads = threadsRaw ? JSON.parse(threadsRaw) : []; } catch { threads = []; }
  const messages: Record<string, unknown> = {};
  for (const t of threads as Iterable<ChatThreadReader>) {
    const raw = await encryptedGetItem(`labcharts-${profileId}-chat-t_${t.id}`);
    try { messages[t.id as string] = raw ? JSON.parse(raw) : []; } catch { messages[t.id as string] = []; }
  }
  const personality = localStorage.getItem(`labcharts-${profileId}-chatPersonality`) || null;
  const { customRaw, customDeletedRaw } = await withCommittedPersonaStorage(profileId, async () => ({
    customRaw: await encryptedGetItem(`labcharts-${profileId}-chatPersonalityCustom`),
    customDeletedRaw: await encryptedGetItem(`labcharts-${profileId}-chatPersonalityDeleted`),
  }));
  let customPersonalities: unknown;
  let customPersonalityDeleted: unknown;
  try { customPersonalities = customRaw ? JSON.parse(customRaw) : null; } catch { customPersonalities = null; }
  try { customPersonalityDeleted = customDeletedRaw ? JSON.parse(customDeletedRaw) : null; } catch { customPersonalityDeleted = null; }
  if (!(threads as {length?:unknown}).length && !(customPersonalities as {length?:unknown}|null|undefined)?.length && !Object.keys(customPersonalityDeleted || {}).length) return null;
  return { threads, messages, personality, customPersonalities, customPersonalityDeleted };
}

// ═══════════════════════════════════════════════
// Legacy alias — calls exportClientJSON for the active profile





export function exportDataJSON() {
  exportClientJSON(state.currentProfile);
}


export async function buildClientExportObject(profileId: string, includeChat = false, includeNutrition = true): Promise<ClientExportObject> {
  const profiles = getProfiles();
  const profile = profiles.find(p => p.id === profileId);
  if (!profile) throw new Error('Profile not found');
  const raw = await encryptedGetItem(profileStorageKey(profileId, 'imported'), { throwOnDecryptError: true });
  const storedProfile = readStoredPortableProfile(raw) as Record<string, unknown> | null;
  const nutrition = includeNutrition ? await buildProfileNutritionArchive(profileId, storedProfile) : null;
  const data = projectPortableProfileData(storedProfile) as ClientDataReader;
  (migrateCustomMarkerIdentities as (value:unknown)=>ReturnType<typeof migrateCustomMarkerIdentities>)(data?.customMarkers);
  if (data) (migrateMarkerPlacements as (data: unknown)=>ReturnType<typeof migrateMarkerPlacements>)(data);
  if (!includeChat) delete data.chatSummaries;
  const chat = includeChat ? await _exportChatData(profileId) : null;
  if (!hasPortableProfileContent(data) && !nutrition?.meals?.length && !chat) throw new Error('No data to export for this client');

  const exportObj: ClientExportObject = {
    ...data,
    version: 2, exportedAt: new Date().toISOString(),
    profile: { name: profile.name, sex: profile.sex || null, dob: profile.dob || null, location: profile.location || null, tags: profile.tags || [], notes: profile.notes || '', status: profile.status || 'active', avatar: profile.avatar || null, pinned: profile.pinned || false, height: profile.height || null, heightUnit: profile.heightUnit || 'cm' },
    entries: data.entries || [], notes: data.notes || [], supplements: data.supplements || [],
    diagnoses: data.diagnoses || null, diet: data.diet || null, exercise: data.exercise || null,
    sleepRest: data.sleepRest || null, lightCircadian: data.lightCircadian || null,
    stress: data.stress || null, loveLife: data.loveLife || null, environment: data.environment || null,
    interpretiveLens: data.interpretiveLens || '', contextNotes: data.contextNotes || '',
    healthGoals: data.healthGoals || [], customMarkers: data.customMarkers || {},
    markerPlacements: data.markerPlacements || {},
    labOrdering: data.labOrdering || {},
    customMarkerLifecycle: data.customMarkerLifecycle || {},
    refOverrides: data.refOverrides || {},
    categoryLabels: data.categoryLabels || null,
    categoryIcons: data.categoryIcons || null,
    markerLabels: data.markerLabels || null,
    menstrualCycle: data.menstrualCycle || null,
    emfAssessment: data.emfAssessment || null,
    genetics: data.genetics || null,
    biometrics: data.biometrics || null,
    markerNotes: data.markerNotes || {},
    markerValueNotes: data.markerValueNotes || {},
    manualValues: data.manualValues || {},
    manualMetricTombstones: data.manualMetricTombstones || {},
    manualBodyReadings: data.manualBodyReadings || {},
    changeHistory: data.changeHistory || [],
    ...(includeChat ? { chatSummaries: data.chatSummaries || [] } : {}),
    // Wearable layer (added v1.27.1). Only the synced surfaces — explicit manual readings, L2 summary
    // + user preferences. Raw L1 IDB rows are deliberately excluded; they
    // stay per-device. OAuth tokens are stripped via the same path the
    // Evolu sync uses (wearableConnections wholesale exclude).
    wearableSummary: data.wearableSummary || null,
    wearableCardOrder: data.wearableCardOrder || null,
    wearablePrimaryOverride: data.wearablePrimaryOverride || null,
    // Light & Sun stack — earlier export schema predated this lens and
    // silently dropped everything on export. importDataJSON learned to
    // restore these fields (v1.6.x); the export side has to ship them
    // for the round-trip to actually work.
    sunSessions: data.sunSessions || [],
    deviceSessions: data.deviceSessions || [],
    lightDevices: data.lightDevices || [],
    lightAudits: data.lightAudits || [],
    lightMeasurements: data.lightMeasurements || [],
    lightEnvironment: data.lightEnvironment || null,
    sunDefaults: data.sunDefaults || null,
    sunCorrelations: data.sunCorrelations || null,
    lifelightProfile: data.lifelightProfile || null,
    lightDailyVerdicts: data.lightDailyVerdicts || null,
    channelMixAI: data.channelMixAI || null,
    biologyScoreContextAI: data.biologyScoreContextAI || null,
    biologyScoreAI: data.biologyScoreAI || {},
    contextSourceSettings: data.contextSourceSettings || {},
    nutritionContextDays: [7, 30, 90].includes(Number(data.nutritionContextDays)) ? Number(data.nutritionContextDays) : 30,
    nutritionTargets: data.nutritionTargets && typeof data.nutritionTargets === 'object' && !Array.isArray(data.nutritionTargets)
      ? data.nutritionTargets
      : null,
    importSnapshots: data.importSnapshots || [],
    ...(nutrition ? { nutrition } : {}),
  };
  if (chat) exportObj.chat = chat;
  return exportObj;
}


export async function exportClientJSON(profileId: string, includeChat = false) {
  let exportObj;
  try {
    exportObj = await buildClientExportObject(profileId, includeChat);
  } catch (err) {
    showNotification(getErrorMessage(err, 'Could not export this client'), 'error');
    return;
  }
  const blob = new Blob([JSON.stringify(exportObj, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const profileName = exportObj.profile?.name || 'client';
  const safeName = (profileName as {toLowerCase():{replace(pattern:RegExp,replacement:string):unknown}}).toLowerCase().replace(/[^a-z0-9]+/g, '-');
  a.download = `getbased-${safeName}-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showNotification(`Exported "${profileName}"`, 'success');
}


export async function buildAllDataBundle() {
  const profiles = getProfiles();
  if (profiles.length === 0) return null;
  const bundle: ExportBundle = {
    version: 2,
    type: 'database',
    exportedAt: new Date().toISOString(),
    profiles:  ([]),
  };
  for (const p of profiles) {
    const raw = await encryptedGetItem(profileStorageKey(p.id, 'imported'), { throwOnDecryptError: true });
    const storedProfile = readStoredPortableProfile(raw) as Record<string, unknown> | null;
    const data = projectPortableProfileData(storedProfile);
    (migrateCustomMarkerIdentities as (value:unknown)=>ReturnType<typeof migrateCustomMarkerIdentities>)(data?.customMarkers);
    (migrateMarkerPlacements as (data: unknown)=>ReturnType<typeof migrateMarkerPlacements>)(data);
    const chat = await _exportChatData(p.id);
    const nutrition = await buildProfileNutritionArchive(p.id, storedProfile);
    const entry: BundleProfile = {
      id: p.id, name: p.name, sex: p.sex || null, dob: p.dob || null,
      location: p.location || null, tags: p.tags || [], notes: p.notes || '',
      status: p.status || 'active', avatar: p.avatar || null, pinned: p.pinned || false,
      height: p.height || null, heightUnit: p.heightUnit || 'cm',
      data: data,
      nutrition,
    };
    if (chat) entry.chat = chat;
    bundle.profiles.push(entry);
  }
  // Wallet identity and proofs are deliberately excluded: exporting only a
  // seed or mint would create an incomplete and unsafe wallet backup.
  const walletNodeUrl = getSelectedNodeUrl();
  if (walletNodeUrl) {
    bundle.wallet = { nodeUrl: walletNodeUrl };
  }
  return JSON.stringify(bundle, null, 2);
}


export async function exportAllDataJSON() {
  let json: string | null;
  try { json = await buildAllDataBundle(); }
  catch (error) { showNotification(getErrorMessage(error, 'Could not export clients.'), 'error'); return; }
  if (!json) { showNotification('No profiles to export', 'error'); return; }
  const bundle = JSON.parse(json);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `getbased-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showNotification(`Exported ${bundle.profiles.length} client${bundle.profiles.length !== 1 ? 's' : ''}`, 'success');
}

export async function clearAllData() {
  if (isPublicDemoMode()) {
    notifyPublicDemoBlocked('Clearing demo data');
    return;
  }
  const profiles = getProfiles();
  const msg = profiles.length > 1
    ? `Clear ALL data across ${profiles.length} profiles, including the Cashu wallet balance and seed? This cannot be undone.`
    : 'Clear all imported data, including the Cashu wallet balance and seed? This cannot be undone.';
  if (await showConfirmDialog(msg)) {
    try {
      // Delete the wallet first. If it is blocked by another tab, preserve the
      // profile records and report the failure instead of claiming success.
      await destroyWalletRuntimeDB();
      const profileIds = await listStoredProfileIds(profiles.map(profile => profile.id));
      for (const id of profileIds) {
        await clearProfileStorage(id);
      }

      // Do not reuse a cleared profile id. Evolu stores profile metadata and
      // profile-scoped items independently, so publishing an empty snapshot
      // under the old id can still merge with older item rows and reconstruct
      // data that the user explicitly cleared.
      const clearedProfileIds = markClearedProfilesForSync(profileIds);
      const freshProfile = createClearedProfileRecord(profiles[0]?.name || 'Profile 1');
      await saveProfiles([freshProfile]);
      state.importedData = createDefaultProfileData();
      state.nutritionSummary = null;
      state.currentProfile = freshProfile.id;
      localStorage.setItem('labcharts-active-profile', freshProfile.id);
      const saved = await saveImportedData({ immediate: true, reason: 'clear-all' });
      if (!saved) throw new Error('Could not persist the cleared profile.');

      // Clear wallet, Routstr, and PPQ credentials before sync runs so cleared
      // credentials are never republished into the replacement profile.
      const prevRoutstrNode = localStorage.getItem('labcharts-routstr-node');
      const prevRoutstrClock = Number(localStorage.getItem('labcharts-routstr-session-updated-at') || 0);
      const prevRoutstrRaw = await encryptedGetItem('labcharts-routstr-sessions') || await encryptedGetItem('labcharts-routstr-key');
      const emptyTombstoneCredentialKeys = [
        'labcharts-routstr-key',
        'labcharts-ppq-key',
        'labcharts-ppq-credit-id',
      ];
      const syncedWalletCredentialKeys = [
        'labcharts-routstr-sessions',
        ...emptyTombstoneCredentialKeys,
      ];
      const walletAndProviderLocalKeys = [
        'labcharts-cashu-wallet-mint',
        'labcharts-cashu-wallet-backup-pending',
        'labcharts-routstr-node',
        'labcharts-routstr-model',
        'labcharts-routstr-models',
        'labcharts-routstr-private-models',
        'labcharts-routstr-pricing',
        'labcharts-routstr-vision-models',
        'labcharts-ppq-model',
        'labcharts-ppq-models',
        'labcharts-ppq-private-models',
        'labcharts-ppq-model-regular',
        'labcharts-ppq-model-private',
        'labcharts-ppq-private-mode',
        'labcharts-ppq-pricing',
        'labcharts-ppq-vision-models',
        'labcharts-ppq-private-vision-models',
      ];
      await encryptedRemoveItem('labcharts-cashu-wallet-mnemonic');
      for (const key of walletAndProviderLocalKeys) localStorage.removeItem(key);

      // Tombstone every old relay profile after the fresh local identity is
      // durable. If sync is paused or offline, the delete-intent keys above
      // keep old live rows blocked and retry their deletion on a later pull.
      let keepCredentialTombstones = false;
      try {
        const sync = await import('./sync.js');
        const syncEnabled = sync.isSyncEnabled();
        if (syncEnabled) {
          keepCredentialTombstones = true;
          const { buildClearedRoutstrSessionsTombstone } = await import('./routstr-session.js');
          const { clearedAt, value: clearedSessions } = buildClearedRoutstrSessionsTombstone(prevRoutstrRaw, prevRoutstrNode, prevRoutstrClock);
          localStorage.setItem('labcharts-routstr-session-updated-at', String(clearedAt));
          try {
            await encryptedSetItem('labcharts-routstr-sessions', clearedSessions);
            updateKeyCache('labcharts-routstr-sessions', clearedSessions);
          } catch {
            await encryptedRemoveItem('labcharts-routstr-sessions');
          }
          for (const key of emptyTombstoneCredentialKeys) {
            try {
              await encryptedSetItem(key, '');
              updateKeyCache(key, '');
            } catch {
              await encryptedRemoveItem(key);
            }
          }
          const { markAISettingsLocal } = await import('./api-provider-storage.js');
          markAISettingsLocal();
        } else {
          localStorage.removeItem('labcharts-routstr-session-updated-at');
          for (const key of syncedWalletCredentialKeys) await encryptedRemoveItem(key);
        }
        let replacementPublished = false;
        if (syncEnabled) {
          const publishResult = await sync.syncNow();
          replacementPublished = publishResult?.ok === true;
        }
        if (replacementPublished) {
          await propagateClearedProfilesToRelay(clearedProfileIds, sync.deleteProfileFromRelay);
        } else if (syncEnabled) {
          console.warn('[export] Clear-all relay deletes deferred until the fresh profile is published.');
        }
      } catch (syncError) {
        console.warn('[export] Clear-all relay propagation deferred:', syncError);
      }
      if (!keepCredentialTombstones) {
        localStorage.removeItem('labcharts-routstr-session-updated-at');
        for (const key of syncedWalletCredentialKeys) await encryptedRemoveItem(key);
      }
    } catch (error) {
      console.warn('[export] Clear-all storage cleanup failed:', error);
      showNotification('Data clearing was incomplete. Close other Get Based tabs and try again.', 'error', 8000);
      return;
    }
    await refreshImportRuntimeShell({ chat: true, profileButton: true });
    showNotification('All data cleared', 'info');
  }
}

let activeDemoLoadPromise: Promise<void> | null = null;

export async function loadDemoData(sex: string = 'male') {
  if (activeDemoLoadPromise) return activeDemoLoadPromise;
  const done = runLoadDemoData(sex).finally(() => {
    if (activeDemoLoadPromise === done) activeDemoLoadPromise = null;
  });
  activeDemoLoadPromise = done;
  return done;
}

async function runLoadDemoData(sex: string) {
  if (isPublicDemoMode()) {
    const normalizedSex = sex === 'female' ? 'female' : 'male';
    const existing = getProfiles().find(p => Array.isArray(p.tags) && p.tags.includes('demo') && p.sex === normalizedSex);
    if (existing) {
      if (state.currentProfile !== existing.id) await switchProfile(existing.id);
      return;
    }
  }
  // Cancel the empty dashboard's welcome timer before any download/import wait.
  document.body.classList.remove('chat-autostart-reserved');
  return withPublicDemoSeeding(async () => {
  try {
    const file = sex === 'female' ? 'data/demo-female.json' : 'data/demo-male.json';
    const resp = await fetch(file);
    if (!resp.ok) throw new Error('Failed to load');
    const blob = await resp.blob();
    const name = sex === 'female' ? 'Demo Sarah' : 'Demo Alex';
    const dob = sex === 'female' ? '1991-08-15' : '1987-11-22';
    const location = sex === 'female'
      ? { country: 'Czech Republic', zip: '11000' }
      : { country: 'United States', zip: '80301' };
    const avatar = sex === 'female'
      ? 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0naHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmcnIHdpZHRoPSc4MCcgaGVpZ2h0PSc4MCcgdmlld0JveD0nMCAwIDgwIDgwJz4KPGNpcmNsZSBjeD0nNDAnIGN5PSc0MCcgcj0nNDAnIGZpbGw9JyNmMGM4YTAnLz4KPGVsbGlwc2UgY3g9JzQwJyBjeT0nMjgnIHJ4PScyMicgcnk9JzIwJyBmaWxsPScjNmIzYTJhJy8+CjxlbGxpcHNlIGN4PSc0MCcgY3k9JzQ4JyByeD0nMTYnIHJ5PScxOCcgZmlsbD0nI2Y1ZDViOCcvPgo8Y2lyY2xlIGN4PSczMycgY3k9JzQ0JyByPScyJyBmaWxsPScjNGEzNzI4Jy8+CjxjaXJjbGUgY3g9JzQ3JyBjeT0nNDQnIHI9JzInIGZpbGw9JyM0YTM3MjgnLz4KPHBhdGggZD0nTTM2IDUyIFE0MCA1NiA0NCA1Micgc3Ryb2tlPScjYzQ3YTZhJyBzdHJva2Utd2lkdGg9JzEuNScgZmlsbD0nbm9uZScgc3Ryb2tlLWxpbmVjYXA9J3JvdW5kJy8+CjxwYXRoIGQ9J00xOCAzMCBRMjAgMTIgNDAgMTAgUTYwIDEyIDYyIDMwIFE1OCAyMiA0MCAyMCBRMjIgMjIgMTggMzBaJyBmaWxsPScjNmIzYTJhJy8+CjxwYXRoIGQ9J00xNiAzNSBRMTQgMjAgMjUgMTUnIHN0cm9rZT0nIzZiM2EyYScgc3Ryb2tlLXdpZHRoPSc2JyBmaWxsPSdub25lJyBzdHJva2UtbGluZWNhcD0ncm91bmQnLz4KPHBhdGggZD0nTTY0IDM1IFE2NiAyMCA1NSAxNScgc3Ryb2tlPScjNmIzYTJhJyBzdHJva2Utd2lkdGg9JzYnIGZpbGw9J25vbmUnIHN0cm9rZS1saW5lY2FwPSdyb3VuZCcvPgo8L3N2Zz4='
      : 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0naHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmcnIHdpZHRoPSc4MCcgaGVpZ2h0PSc4MCcgdmlld0JveD0nMCAwIDgwIDgwJz4KPGNpcmNsZSBjeD0nNDAnIGN5PSc0MCcgcj0nNDAnIGZpbGw9JyNkNGE4N2MnLz4KPGVsbGlwc2UgY3g9JzQwJyBjeT0nNDgnIHJ4PScxNycgcnk9JzE4JyBmaWxsPScjZThjNGEwJy8+CjxyZWN0IHg9JzIwJyB5PScxNCcgd2lkdGg9JzQwJyBoZWlnaHQ9JzIyJyByeD0nOCcgZmlsbD0nIzNhMmExYScvPgo8Y2lyY2xlIGN4PSczMycgY3k9JzQ0JyByPScyJyBmaWxsPScjM2EyYTFhJy8+CjxjaXJjbGUgY3g9JzQ3JyBjeT0nNDQnIHI9JzInIGZpbGw9JyMzYTJhMWEnLz4KPHBhdGggZD0nTTM2IDUzIFE0MCA1NiA0NCA1Mycgc3Ryb2tlPScjYjA3MDYwJyBzdHJva2Utd2lkdGg9JzEuNScgZmlsbD0nbm9uZScgc3Ryb2tlLWxpbmVjYXA9J3JvdW5kJy8+CjxyZWN0IHg9JzMwJyBjeT0nNTgnIHk9JzU5JyB3aWR0aD0nMjAnIGhlaWdodD0nMycgcng9JzEnIGZpbGw9JyM4YjZiNTAnIG9wYWNpdHk9JzAuNCcvPgo8L3N2Zz4=';
    const height = sex === 'female' ? 168 : 182;
    const profileId = await createProfile(name, { sex, dob, location, avatar, tags: ['demo'], height, heightUnit: 'cm', skipInitialSync: true });
    // Remove empty Default profile when loading demo data
    const allProfiles = getProfiles();
    const emptyDefault = allProfiles.find(p => p.id === 'default');
    if (emptyDefault) {
      // `labcharts-default-imported` matches the `*-imported` suffix and now
      // lives in IndexedDB. encryptedGetItem migrates from localStorage on
      // first read, so this works whether the value is in either place.
      const defaultRaw = await encryptedGetItem('labcharts-default-imported');
      const defaultData = (defaultRaw ? JSON.parse(defaultRaw) : {}) as Record<string, unknown>;
      const hasDefaultMeals = Array.isArray(defaultData.nutritionMeals) && defaultData.nutritionMeals.length > 0;
      if (!hasDefaultMeals && !hasPortableProfileContent(defaultData)) {
        await saveProfiles(allProfiles.filter(p => p.id !== 'default'));
        await clearProfileStorage('default').catch(() => encryptedRemoveItem('labcharts-default-imported'));
      }
    }
    // Mark the loading window so the dashboard renderer shows a
    // "Loading demo data…" placeholder instead of the empty Welcome
    // hero during the 2-3s gap between switchProfile and
    // importDataJSON-finish. Cleared by the import completion path.
    markDemoLoadingProfile(profileId);
    // Await switchProfile fully — it's now async, and racing it against
    // importDataJSON used to leave state.currentProfile pointing at the
    // OLD profile when FileReader fired, causing the demo to land in
    // the wrong profile and the dashboard to render stale until the
    // user manually refreshed.
    await switchProfile(profileId);
    localStorage.setItem(profileStorageKey(profileId, 'onboarded'), 'profile-set');
    // Prefill caches BEFORE the import runs. importDataJSON's onload
    // ends with `navigate('dashboard')`, which immediately fires
    // loadFocusCard + loadContextHealthDots. If we wrote these caches
    // AFTER the import, those renders would beat us to the punch and
    // fire 9+1 AI calls before our prefill landed. Both writes are
    // demo-only by code path (regular importDataJSON does not touch
    // either localStorage cache).
    const demoJson = prepareDemoBiologyData(JSON.parse(await blob.text()), sex);
    addDemoNutrition(demoJson, sex);
    const demoImportFile = new File([JSON.stringify(demoJson)], file, { type: 'application/json' });
    if ((demoJson?.focusCard as { text?: unknown } | null | undefined)?.text) {
      // Focus card cache ships without a fingerprint — loadFocusCard
      // treats that as a hand-authored prefill and never auto-refreshes
      // against a live provider. Manual ↻ clears the cache.
      try { await encryptedSetItem(profileStorageKey(profileId, 'focusCard'),
        JSON.stringify({ text: (demoJson.focusCard as { text: unknown }).text })); } catch { /* Optional demo prefill. */ }
    }
    if ((demoJson?.contextHealth as { dots?: unknown } | null | undefined)?.dots || demoJson?.entries?.length) {
      try {
        const { getCardFingerprint } = await import('./context-cards.js');
        // Compute fingerprints against the demo JSON directly — passing
        // an explicit ctx so getCardFingerprint doesn't read the live
        // state (which won't be populated until importDataJSON's onload
        // runs). The fingerprint values match what loadContextHealthDots
        // will compute post-import (same data, same sex/dob), so the
        // standard fp-match path renders cached without firing AI.
        //
        // CRITICAL: importDataJSON applies two transforms before the
        // dashboard renders, both of which influence the labPart hash:
        //   (1) merge same-date entries (commit 42415b1 — demos ship two
        //       entries per draw day for comprehensive + specialty
        //       add-on panels)
        //   (2) migrateProfileData (e.g. hematocrit fraction → percent
        //       per v1.6.1 migration)
        // Apply both to a deep-cloned demoJson here, otherwise every
        // fingerprint mismatches and all 9 dots fall through to stale
        // AI-fire on first dashboard render. Deep clone via
        // structuredClone keeps the original demoJson reference clean
        // for any downstream usage (currently none, but defensive).
        const _ctxData = structuredClone(demoJson);
        const _ctxSourceEntries = Array.isArray(_ctxData.entries) ? _ctxData.entries : [];
        const _ctxImportTs = Date.now();
        _ctxData.entries = [];
        for (const entry of _ctxSourceEntries) {
          if (!entry.date || !entry.markers) continue;
          const existing = ( (findOrCreateLabEntry as (data:unknown,date:unknown,options:Parameters<typeof findOrCreateLabEntry>[2])=>NonNullable<Parameters<typeof setLabEntryMarker>[0]>))(_ctxData, entry.date, { now: _ctxImportTs });
          for (const [key, value] of Object.entries(entry.markers as Record<string,unknown>)) {
            setLabEntryMarker(existing, key, value, { now: _ctxImportTs });
          }
        }
        try { ( (migrateProfileData as (data:unknown)=>ReturnType<typeof migrateProfileData>))(_ctxData); } catch (_) {}
        if ((demoJson?.contextHealth as { dots?: unknown } | null | undefined)?.dots) {
          const ctx = {
            importedData: _ctxData,
            profileSex: sex,
            profileDob: dob,
          };
          const cacheKey = profileStorageKey(profileId, 'contextHealth');
          const dots: Record<string, unknown> = {};
          const summaries: Record<string, unknown> = {};
          const cardSummaries: Record<string, unknown> = {};
          const fingerprints: Record<string, unknown> = {};
          const sources: Record<string, unknown> = {};
          for (const k of Object.keys(( (demoJson.contextHealth as {dots:Record<string,unknown>})).dots)) {
            dots[k] = ( (demoJson.contextHealth as {dots:Record<string,unknown>})).dots[k];
            summaries[k] = ( (demoJson.contextHealth as {summaries?:Record<string,unknown>|null})).summaries?.[k] || '';
            cardSummaries[k] = ( (demoJson.contextHealth as {cardSummaries?:Record<string,unknown>|null})).cardSummaries?.[k] || '';
            sources[k] = 'demo';
            try { fingerprints[k] = getCardFingerprint(k, ctx); } catch (_) {}
          }
          await encryptedSetItem(cacheKey, JSON.stringify({ dots, summaries, cardSummaries, fingerprints, sources, fixedDemo: true }));
        }

      } catch (_) { /* prefill is best-effort */ }
    }
    await importDataJSON(demoImportFile);

  } catch (err) {
    clearDemoLoadingProfile();
    showNotification('Could not load demo data: ' + getErrorMessage(err), 'error');
  }
  });
}
