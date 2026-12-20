import { hydrateNutritionSummary } from './nutrition-summary-runtime.js';
// app-shell-hooks.js - wire app shell actions without window lookups.

import { configureAppEventListeners } from './app-event-listeners.js';
import { configureApiProviderStorageRuntimeDeps } from './api-provider-storage-runtime.js';
import { startOpenRouterOAuth } from './api.js';
import { configureApiRuntimeCallbacks } from './api-runtime.js';
import { configureBackupRuntimeDeps } from './backup.js';
import { buildBiologyScoresAIContext } from './biology-score-ai-context.js';
import { configureBiologyScoresRuntimeDeps } from './biology-scores-runtime.js';
import { configureBiologyScoreContextAIDeps } from './biology-score-context-runtime.js';
import './biology-score-navigation.js';
import { closeChangelog } from './changelog.js';
import { configureCategoryCustomizationRuntimeDeps } from './category-customization-runtime.js';
import { configureCategoryPageViewDeps } from './category-page-runtime.js';
import {
  askAIAboutCorrelations,
  askAIAboutMarker,
  clearChatHistory,
  closeChatPanel,
  closeSummaryModal,
  configureChatLoader,
  createNewThread,
  createThreadProject,
  ensureActiveThreadIfLoaded,
  filterThreadList,
  handleChatKeydown,
  isChatStreaming,
  loadChatHistoryIfLoaded,
  loadChatThreadsIfLoaded,
  onContextCardSavedIfLoaded,
  openChatPanel,
  refreshChatPersonalitiesIfLoaded,
  renderThreadListIfLoaded,
  sendChatMessage,
  setChatBackendFromUI,
  setChatPersonality,
  setChatWebSearchEnabled,
  setChatThreadSort,
  startDiscussion,
  summarizeThread,
  toggleChatFullscreen,
  toggleChatPanel,
  togglePersonalityBar,
  toggleThreadRail,
  toggleVoiceRecording,
  updateChatContextStatusIfLoaded,
  updateChatHeaderModelIfLoaded,
  useChatPrompt,
} from './chat-loader.js';
import { configureDashboardAIContextStatus } from './context-card-dashboard-ai-runtime.js';
import { configureContextCardLifestyleRuntimeDeps } from './context-card-lifestyle-runtime.js';
import { configureDashboardPageRuntimeDeps } from './dashboard-page-view.js';
import { configureDashboardRecommendationRuntimeDeps } from './dashboard-recommendation-widget.js';
import { configureDashboardWidgetRuntimeDeps } from './dashboard-widget-runtime.js';
import { updateChatNudge } from './chat-nudge.js';
import { configureChatRuntimeCallbacks } from './chat-runtime.js';
import { closeClientList, configureClientListRuntime, openClientList, openProfileLocationEditor } from './client-list.js';
import { configureClientListRuntimeDeps } from './client-list-runtime.js';
import {
  configureContextCardsRuntimeCallbacks,
  recordContextCardChange as recordChange,
} from './context-cards-runtime.js';
import {
  configureCryptoProfileDeps,
  encryptedSetCredentialItem,
} from './crypto.js';
import { parseAppleHealthCycleBlob, showCycleImportPreview } from './cycle-import-runtime.js';
import { configureCycleRuntimeDeps } from './cycle-runtime.js';
import {
  configureDataRuntimeDeps,
  destroyAllCharts,
  getActiveData,
  saveImportedData,
  updateHeaderDates,
  updateHeaderRangeToggle,
  invalidateActiveDataCache,
} from './data.js';
import { configureDnaRuntimeDeps } from './dna-runtime.js';
import { configureEMFRuntimeDeps } from './emf-runtime.js';
import { closeEMFInterpretation, configureEMFInterpretationRuntimeDeps } from './emf-interpretation-runtime.js';
import {
  clearAllData,
  closeReportBuilder,
  configureExportFacadeLoaderDeps,
  exportAllDataJSON,
  exportClientJSON,
  importDataJSON,
  loadDemoData,
} from './export-loader.js';
import { configureExportImportRuntimeDeps } from './export-runtime.js';
import { closeFeedbackModal, openFeedbackModal } from './feedback.js';
import { loadImportStylesheet } from './import-loader.js';
import { configurePdfImportReviewRuntimeDeps } from './pdf-import-review-runtime.js';
import { configureProfileStorageCleanupDeps } from './profile-storage-cleanup.js';
import { configureLabContext } from './lab-context-runtime.js';
import { invalidateLabContextCache } from './lab-context-settings.js';
import { configureLensPageShell } from './lens-page-shell-core.js';
import {
  detectWearableTrendSlots,
  loadContextCardsModule,
  loadHealthDataContextForPersistedState,
  openMenstrualCycleEditor,
  renderMenstrualCycleSection,
  renderSupplementsSection,
} from './health-data-loader.js';
import {
  configureLightSunShellLoaderDeps,
  loadLightSunModulesForPersistedState,
} from './light-sun-loader.js';
import { closeModal, rememberModalTrigger } from './marker-detail-modal.js';
import { configureMarkerDetailRuntime } from './marker-detail-runtime.js';
import { buildSidebar, closeMobileSidebar, configureNavActions, renderProfileButton, toggleMobileSidebar } from './nav.js';
import { configureNavRuntime } from './nav-runtime.js';
import { configureNotesRuntimeDeps } from './notes-runtime.js';
import { configureOnboardingViewRuntimeDeps } from './onboarding-view-runtime.js';
import {
  closeSettingsModal,
  closeTweaksPanel,
  configureSettingsLoader,
  openSettingsModal,
} from './settings-loader.js';
import { closeRestoreMnemonicDialog, closeSyncSetup } from './settings-sync-panel.js';
import {
  configureCompareCorrelationViews,
  clearDashboardWidgets,
  configureProductionDashboard,
  completeProductionStartupNavigation,
  drainProductionStartupNavigation,
  getInitialView,
  navigate,
  openChatProviderQuiz,
  openCreateMarkerModal,
  openRecommendationDetail,
  refreshMobileDashboardActiveTab,
  renameCategory,
  renameMarker,
  resetDashboardWidgets,
  revertMarkerName,
  showDetailModal,
  setOnboardingFocus,
  dismissRecommendation,
  discussRecommendation,
  saveRecommendation,
  toggleDashboardOrganizeMode,
} from './navigation-views.js';
import { configureViewsRouterRuntimeDeps } from './views-router-runtime.js';
import { openProfileShareModal } from './profile-share-loader.js';
import {
  configureProfileDeps,
  configureProfileRuntimeDeps,
  getActiveProfileId,
  setProfileHeight,
} from './profile.js';
import {
  configureProfileRefreshDeps,
  dispatchProfileSwitched,
  invalidateProfileContextCache,
  reconcilePulledManualWearables,
  refreshProfileButton,
  refreshProfileWearables,
  reloadProfileRuntimeShell,
} from './profile-runtime.js';
import { deleteProfileFromRelay } from './sync-tombstones.js';
import { onChatSaved, onProfileSaved } from './sync-save-hooks.js';
import { pushContextToGateway } from './sync-messenger.js';
import { configureRecommendationsRuntime } from './recommendations-runtime.js';
import {
  configureShellChatActionDeps,
  configureShellChatThreadDeps,
  configureShellNavDeps,
  configureShellProfileShareDeps,
} from './shell-actions.js';
import { switchSettingsAIProvider as switchAIProviderBridge } from './settings-runtime-bridge.js';
import { configureStartupUIDeps, configureStartupNavigationCompletion } from './startup-ui.js';
import { configureStartupProfileDeps } from './startup-profile.js';
import { configureStartupOAuthCallbackDeps } from './startup-oauth-callbacks.js';
import { configureSyncPullViewDeps } from './sync-pull-view-runtime.js';
import { configureSyncPullActiveRefreshDeps } from './sync-pull-active-refresh-runtime.js';
import { configureSupplementsRuntimeDeps } from './supplements-runtime.js';
import { configureTourRuntimeDeps } from './tour-runtime.js';
import { configureAppleHealthRuntimeDeps } from './wearables-apple-health-runtime.js';
import { configureWearablesConnectRuntimeDeps } from './wearables-connect-runtime.js';
import { configureWearableDetailRuntimeDeps } from './wearables-detail-runtime.js';
import { configureWearablesRuntime } from './wearables-runtime.js';
import { configureWearableSettingsRuntimeDeps } from './wearables-settings-runtime.js';
import { configureWearableSummary, syncWearableSummary } from './wearables-summary.js';
import { migrateBiometricsToManual } from './wearables-manual.js';

function showInsufficientBalanceDialog() {
  if (typeof document === 'undefined') return false;
  import('./provider-panels.js')
    .then(providerPanels => providerPanels.showInsufficientBalanceDialog())
    .catch(() => {});
  return true;
}

configureApiRuntimeCallbacks({ showInsufficientBalanceDialog });
configureApiProviderStorageRuntimeDeps({ encryptedSetItem: encryptedSetCredentialItem });
configureBackupRuntimeDeps({
  importClientBundle: async serialized => {
    closeSettingsModal();
    return importDataJSON(new File([serialized], 'exported-clients.json', { type: 'application/json' }), { preserveGlobalSettings: true });
  },
});
configureStartupOAuthCallbackDeps({ showInsufficientBalanceDialog });
configureStartupProfileDeps({
  hydrateNutritionSummary: hydrateNutritionSummary,
});
if (typeof document !== 'undefined') {
  document.addEventListener('nutrition:open-ai-settings', () => openSettingsModal('ai'));
}
configureChatRuntimeCallbacks({
  onChatSaved,
  openContextModal: () => loadContextCardsModule().then(module => module.openContextModal()),
  updateChatHeaderModel: updateChatHeaderModelIfLoaded,
  updateChatNudge,
});
configureChatLoader({
  closeModal,
  getActiveData,
  navigate,
  openChatProviderQuiz,
  openSettingsModal,
  prepareHealthDataContext: loadHealthDataContextForPersistedState,
  prepareLightSunContext: loadLightSunModulesForPersistedState,
  recordChange,
  refreshMobileDashboardActiveTab,
  renderMenstrualCycleSection,
  renderProfileButton,
  renderSupplementsSection,
  setOnboardingFocus,
  setProfileHeight,
  startOpenRouterOAuth,
  switchAIProvider: switchAIProviderBridge,
});
configureProductionDashboard();
(configureLabContext as (deps: { buildBiologyScoresAIContext: typeof buildBiologyScoresAIContext }) => ReturnType<typeof configureLabContext>)({ buildBiologyScoresAIContext });
configureProfileDeps({ deleteProfileFromRelay, onProfileSaved, pushContextToGateway });
configureProfileRuntimeDeps({
  dispatchProfileSwitched,
  invalidateProfileContextCache,
  refreshProfileButton,
  refreshProfileWearables,
  reloadProfileRuntimeShell,
});
configureProfileStorageCleanupDeps({
  deleteNutritionDB: (profileId: Parameters<typeof import('./nutrition-store.js').deleteNutritionDB>[0]) => import('./nutrition-store.js').then(module => module.deleteNutritionDB(profileId)),
});
configureProfileRefreshDeps({
  buildSidebar,
  destroyAllCharts,
  getInitialView,
  hydrateNutritionSummary: hydrateNutritionSummary,
  invalidateLabContextCache,
  migrateBiometricsToManual,
  navigate,
  renderProfileButton,
  syncWearableSummary,
  updateHeaderDates,
  updateHeaderRangeToggle,
});

configureClientListRuntime({
  exportAllDataJSON,
  exportClientJSON,
  importDataJSON,
  loadDemoData,
  openProfileShareModal,
});

configureSettingsLoader({
  configureModule(settingsModule: typeof import('./settings.js')) {
    settingsModule.configureSettingsRuntime({
      clearDashboardWidgets,
      clearAllData,
      exportAllDataJSON,
      exportClientJSON: (profileId: Parameters<typeof exportClientJSON>[0]) => profileId ? exportClientJSON(profileId) : undefined,
      getActiveProfileId,
      navigate,
      openFeedbackModal,
      openProfileShareModal,
      refreshMobileDashboardActiveTab,
      resetDashboardWidgets,
      toggleDashboardOrganizeMode,
    });
  },
});

configureNavActions({ openClientList });
configureNavRuntime({ navigate, openCreateMarkerModal });
configureClientListRuntimeDeps({ navigate, renderProfileButton });
configureCategoryCustomizationRuntimeDeps({ buildSidebar, navigate });
configureCategoryPageViewDeps({ renameCategory });
configureCryptoProfileDeps({ buildSidebar, navigate, invalidateData: invalidateActiveDataCache });
configureCycleRuntimeDeps({
  closeModal,
  loadImportStylesheet,
  navigate,
  openEditor: openMenstrualCycleEditor,
  renderProfileButton,
});
configureDataRuntimeDeps({ buildSidebar, navigate, showDetailModal });
configureDnaRuntimeDeps({ buildSidebar, navigate, openChatPanel });
configureExportFacadeLoaderDeps({ buildSidebar, navigate });
configureExportImportRuntimeDeps({
  buildSidebar,
  navigate,
  refreshChatPersonalities: refreshChatPersonalitiesIfLoaded,
  renderProfileButton,
  updateHeaderDates,
});
const confirmPdfImport = () => import('./pdf-import-commit.js').then(module => module.confirmImport());
const closeImportModal = () => {
  import('./pdf-import-review.js')
    .then(module => module.closeImportModal())
    .catch(() => {});
};
configurePdfImportReviewRuntimeDeps({ buildSidebar, confirmImport: confirmPdfImport, navigate });
configureViewsRouterRuntimeDeps({ closeMobileSidebar, navigate });
configureRecommendationsRuntime({ closeModal, openChatPanel, openProfileLocationEditor, openSettingsModal });
configureSupplementsRuntimeDeps({ closeModal, navigate });
configureLightSunShellLoaderDeps({
  buildSidebar,
  navigate,
  openClientList,
  openProfileLocationEditor,
});
configureBiologyScoreContextAIDeps({ navigate });
configureBiologyScoresRuntimeDeps({ navigate, openChatPanel, showDetailModal, useChatPrompt, prepareContext: loadLightSunModulesForPersistedState });
configureDashboardWidgetRuntimeDeps({ navigate, openChatPanel, showDetailModal });
configureDashboardRecommendationRuntimeDeps({
  detectWearableTrendSlots,
  dismissRecommendation,
  discussRecommendation,
  navigate,
  openRecommendationDetail,
  openSettingsModal,
  saveRecommendation,
  showDetailModal,
});
configureLensPageShell({ navigate });
configureNotesRuntimeDeps({ closeModal, navigate, rememberModalTrigger });
configureContextCardLifestyleRuntimeDeps({ closeModal, navigate, openChatPanel, useChatPrompt });
configureDashboardPageRuntimeDeps({ closeChatPanel, openChatPanel });
configureEMFRuntimeDeps({
  closeModal,
  loadModule: () => import('./emf.js'),
});
configureEMFInterpretationRuntimeDeps({ closeModal, openChatPanel });

configureCompareCorrelationViews({ askAIAboutCorrelations });
configureContextCardsRuntimeCallbacks({ closeModal, navigate, onContextCardSaved: onContextCardSavedIfLoaded });
configureMarkerDetailRuntime({ askAIAboutMarker, buildSidebar, navigate, renameMarker, revertMarkerName });
configureShellChatActionDeps({
  closeChatPanel,
  clearChatHistory,
  handleChatKeydown,
  sendChatMessage,
  setChatBackendFromUI,
  setChatPersonality,
  setChatWebSearchEnabled,
  startDiscussion,
  summarizeThread,
  toggleChatPanel,
  toggleChatFullscreen,
  togglePersonalityBar,
  toggleVoiceRecording,
});
configureShellChatThreadDeps({ createNewThread, createThreadProject, filterThreadList, setChatThreadSort, toggleThreadRail });
configureShellNavDeps({ closeMobileSidebar, toggleMobileSidebar });
configureShellProfileShareDeps({ openProfileShareModal });
configureStartupUIDeps({
  getInitialView,
  navigate,
  openChatPanel,
  openSettingsModal,
});
configureStartupNavigationCompletion({
  completeInitial: completeProductionStartupNavigation,
  drain: drainProductionStartupNavigation,
});
configureOnboardingViewRuntimeDeps({ buildSidebar, createNewThread, navigate, openChatPanel, toggleChatPanel });
configureTourRuntimeDeps({ openChatPanel });
configureSyncPullViewDeps({ renderProfileButton, reconcilePulledManualWearables });
configureSyncPullActiveRefreshDeps({
  buildSidebar,
  ensureActiveThread: ensureActiveThreadIfLoaded,
  isChatStreaming,
  loadChatHistory: loadChatHistoryIfLoaded,
  loadChatThreads: loadChatThreadsIfLoaded,
  navigate,
  refreshChatPersonalities: refreshChatPersonalitiesIfLoaded,
  renderThreadList: renderThreadListIfLoaded,
});
configureAppleHealthRuntimeDeps({
  parseCycleBlob: parseAppleHealthCycleBlob,
  showCyclePreview: showCycleImportPreview,
});
configureWearablesConnectRuntimeDeps({ navigate });
configureWearableDetailRuntimeDeps({ closeModal, navigate, rememberModalTrigger });
configureWearablesRuntime({
  closeModal,
  loadModule: (useRetryUrl: unknown): Promise<typeof import('./wearables.js')> => {
    if (useRetryUrl) {
      return import('./wearables.js?lazy-retry=1' as './wearables.js');
    }
    return import('./wearables.js');
  },
  navigate,
});
configureWearableSettingsRuntimeDeps({ navigate });
configureWearableSummary({ saveImportedData });
configureDashboardAIContextStatus(updateChatContextStatusIfLoaded);

configureAppEventListeners({
  closeChangelog,
  closeChatPanel,
  closeClientList,
  closeEMFInterpretation,
  closeFeedbackModal,
  closeImportModal,
  closeMobileSidebar,
  closeModal,
  closeReportBuilder,
  closeRestoreMnemonicDialog,
  closeSettingsModal,
  closeSummaryModal,
  closeSyncSetup,
  closeTweaksPanel,
  navigate,
  toggleChatPanel,
  updateChatNudge,
});
