import { openMigrationRecovery } from './migration-navigation.js';
// crypto-ui.ts — Encryption dialogs, nudges, delegates, and settings UI owner.

import { openUnlockDialog, openEnableDialog, openChangeDialog } from './passphrase-controller.js';
import { openPassphraseDialog, isPassphraseDialogVisible } from './passphrase-component.js';
import type { PassphraseServices } from './passphrase-controller.js';
import type { PassphraseOwner } from './passphrase-contract.js';
import { getErrorMessage } from './caught-error.js';
import { showConfirmDialog, showNotification } from './utils.js';
import { getBackupSettingsSnapshot, getBackupSnapshotRows } from './settings-protection-view.js';
import { disposeSettingsProtection, getBackupSettingsView, refreshEncryptionSettings, refreshBackupSettings } from './settings-protection-component.js';
import { state } from './state.js';
export { disposeSettingsProtection };
import {
  isDataProtectionStylesheetLoaded,
  loadDataProtectionStylesheetForAction,
} from './modal-lifecycle.js';
import {
  exportAutoBackup,
  exportEncryptedBackup,
  getAutoBackupSnapshots,
  getFolderBackupState,
  importEncryptedBackup,
  MAX_SNAPSHOTS,
  restoreAutoBackup,
} from './backup.js';

interface CryptoUiDeps extends PassphraseServices {
  disableEncryptionStorage: (() => Promise<void>) | null;
  encryptedGetItem: ((key: string) => Promise<string | null>) | null;
  getEncryptionEnabled(): boolean;
}
const cryptoUiDeps: CryptoUiDeps = {
  eraseAllLocalAppData: null,
  reloadApp: () => location.reload(),
  changeEncryptionPassphrase: null,
  clearEncryptionSession: null,
  disableEncryptionStorage: null,
  encryptedGetItem: null,
  getEncryptionEnabled: () => false,
  migrateEncryptionStorage: null,
  prepareEncryption: null,
  unlockEncryption: null,
};

export function configureCryptoUi(deps: Partial<CryptoUiDeps> | Record<string, unknown> | null = {}) {
  clearBackupNudgeWaitObserver();
  clearPendingBackupNudgeTimer();
  const previous = { ...cryptoUiDeps };
  for (const [key, value] of Object.entries(deps || {})) {
    if (Object.hasOwn(cryptoUiDeps, key) && (typeof value === 'function' || (value === null && key !== 'getEncryptionEnabled' && key !== 'reloadApp'))) {
      (cryptoUiDeps as unknown as Record<string, CryptoUiDeps[keyof CryptoUiDeps]>)[key] = value as CryptoUiDeps[keyof CryptoUiDeps];
    }
  }
  return previous;
}

const needsDataProtectionStylesheet = () => typeof document !== 'undefined'
  && !!document.querySelector('[data-data-protection-stylesheet-anchor]')
  && !isDataProtectionStylesheetLoaded();

function runWithDataProtectionStylesheet(action: () => void | Promise<void | false>): void | Promise<void | false> {
  if (!needsDataProtectionStylesheet()) return action();
  return loadDataProtectionStylesheetForAction().then<void | false>(loaded => {
    if (loaded) return action();
    showNotification('Data protection controls could not be loaded. Try again.', 'error');
    return false;
  });
}

const cryptoActionDelegateRoots = new WeakSet<CryptoDelegateRoot>();
const CRYPTO_ACTION_DELEGATE_KEY = Symbol.for('getbased.cryptoActionDelegatesInstalled');
type CryptoDelegateRoot = (Document | HTMLElement) & { [CRYPTO_ACTION_DELEGATE_KEY]?: boolean };
const CRYPTO_ACTION_ATTR = 'data-crypto-action';
const CRYPTO_ACTION_SELECTOR = `[${CRYPTO_ACTION_ATTR}]`;

function closestCryptoAction(target: EventTarget | null) {
  return ((
    target && typeof (target as Element).closest === 'function'
      ? (target as Element).closest(CRYPTO_ACTION_SELECTOR)
      : null
  ) as HTMLElement | null);
}

function readSnapshotActionId(actionElement: HTMLElement) {
  const raw = actionElement.dataset.cryptoSnapshotId;
  if (raw == null) return null;
  if (actionElement.dataset.cryptoSnapshotIdType === 'number') {
    const id = Number(raw);
    return Number.isFinite(id) ? id : null;
  }
  return raw;
}

function handleCryptoActionClick(event: Event) {
  const actionElement = closestCryptoAction(event.target);
  if (!actionElement || !(event.currentTarget as Node | null)?.contains?.(actionElement)) return;
  const action = actionElement.getAttribute(CRYPTO_ACTION_ATTR);
  if (action === 'change-passphrase') changePassphrase();
  else if (action === 'disable-encryption') disableEncryption();
  else if (action === 'enable-encryption') showEnableEncryptionModal();
  else if (action === 'export-backup') exportEncryptedBackup();
  else if (action === 'open-migration') {
    void openMigrationRecovery().catch(error => showNotification(getErrorMessage(error), 'error'));
  }
  else if (action === 'toggle-backup-snapshots') toggleBackupSnapshots();
  else if (action === 'export-auto-backup') {
    const id = readSnapshotActionId(actionElement);
    if (id == null) return;
    void exportAutoBackup(id);
  }
  else if (action === 'restore-auto-backup') {
    const id = readSnapshotActionId(actionElement);
    if (id == null) return;
    void restoreAutoBackup(id).catch(error => {
      showNotification('Backup restore incomplete: ' + getErrorMessage(error), 'error');
    });
  } else {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
}

function handleCryptoActionKeydown(event: KeyboardEvent) {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const actionElement = closestCryptoAction(event.target);
  if (!actionElement || actionElement.getAttribute('role') !== 'button') return;
  if ((event.target as Element | null)?.closest?.('button, a, input, textarea, select')) return;
  handleCryptoActionClick(event);
}

function handleCryptoActionChange(event: Event) {
  const actionElement = closestCryptoAction(event.target);
  if (!actionElement || !(event.currentTarget as Node | null)?.contains?.(actionElement)) return;
  if (actionElement.getAttribute(CRYPTO_ACTION_ATTR) !== 'import-backup') return;
  const fileInput = (actionElement as HTMLInputElement);
  const file = fileInput.files && fileInput.files[0];
  if (!file) return;
  importEncryptedBackup(file);
  fileInput.value = '';
  event.stopPropagation();
}

export function installCryptoActionDelegates(root: CryptoDelegateRoot | null = typeof document !== 'undefined' ? document : null) {
  if (!root || cryptoActionDelegateRoots.has(root) || root[CRYPTO_ACTION_DELEGATE_KEY]) return;
  cryptoActionDelegateRoots.add(root);
  Object.defineProperty(root, CRYPTO_ACTION_DELEGATE_KEY, { value: true, configurable: true });
  root.addEventListener('click', handleCryptoActionClick);
  root.addEventListener('keydown', handleCryptoActionKeydown as EventListener);
  root.addEventListener('change', handleCryptoActionChange);
}

if (typeof document !== 'undefined') installCryptoActionDelegates();

export function showPassphraseModal(onSuccess: (value?: undefined) => unknown): void {
  openUnlockDialog({ ...cryptoUiDeps },onSuccess);
}
export function showEnableEncryptionModal(): void | Promise<void | false> {
  if (needsDataProtectionStylesheet()) return runWithDataProtectionStylesheet(showEnableEncryptionModal);
  openEnableDialog({ ...cryptoUiDeps },hydrateProtectionSettings);
}

export function maybeShowEncryptionNudge() {
  if (cryptoUiDeps.getEncryptionEnabled()) return;
  if (localStorage.getItem('labcharts-encryption-nudge-dismissed')) return;
  if (needsDataProtectionStylesheet()) {
    return void runWithDataProtectionStylesheet(() => maybeShowEncryptionNudge());
  }
  setTimeout(() => {
    if (cryptoUiDeps.getEncryptionEnabled() || localStorage.getItem('labcharts-encryption-nudge-dismissed') || isPassphraseDialogVisible()) return;
    let owner: PassphraseOwner;
    owner = openPassphraseDialog('encryption-nudge', {
      submit:()=>{owner.close();showEnableEncryptionModal();},
      secondary:()=>{localStorage.setItem('labcharts-encryption-nudge-dismissed','true');owner.close();}, forgot:()=>{},
    });
  },800);
}

const THIRTY_DAYS = 30 * 24 * 60 * 60 * 1000;
const FOREGROUND_MODAL_SELECTOR = '.modal-overlay.show,.confirm-overlay.show,.tweaks-overlay.show,dialog[open],[data-modal-focus-trap]';
let backupNudgeWaitObserver: MutationObserver | null = null;
let backupNudgeTimer: ReturnType<typeof setTimeout> | null = null;

function clearBackupNudgeWaitObserver() {
  backupNudgeWaitObserver?.disconnect();
  backupNudgeWaitObserver = null;
}

function clearPendingBackupNudgeTimer() {
  if (backupNudgeTimer !== null) {
    clearTimeout(backupNudgeTimer);
    backupNudgeTimer = null;
  }
}

function hasForegroundModalOpen() {
  return Boolean(document.querySelector(FOREGROUND_MODAL_SELECTOR));
}

function isBackupNudgeUiBusy() {
  if (document.getElementById('tour-overlay')) return true;
  if (isPassphraseDialogVisible()) return true;
  const overlay = document.getElementById('passphrase-overlay');
  if (overlay && overlay.style.display === 'flex') return true;
  if (hasForegroundModalOpen()) return true;
  return false;
}

function backupNudgeSuppressedByPolicy() {
  const folderBackupState = getFolderBackupState();
  if (folderBackupState?.folderName && !folderBackupState?.permissionLost) return true;
  const snoozedUntil = localStorage.getItem('labcharts-backup-nudge-snoozed-until');
  if (snoozedUntil && Date.now() < Number(snoozedUntil)) return true;

  const lastManual = localStorage.getItem('labcharts-last-manual-backup');
  const lastFolder = localStorage.getItem('labcharts-folder-backup-last');
  const mostRecent = Math.max(
    lastManual ? new Date(lastManual).getTime() : 0,
    lastFolder ? new Date(lastFolder).getTime() : 0,
  );
  if (mostRecent > 0 && (Date.now() - mostRecent) < THIRTY_DAYS) return true;
  return false;
}

function deferBackupNudgeUntilUiClear() {
  clearBackupNudgeWaitObserver();
  if (typeof MutationObserver === 'undefined' || !document.body) return;
  const observer = new MutationObserver(() => {
    if (isBackupNudgeUiBusy()) return;
    clearBackupNudgeWaitObserver();
    void maybeShowBackupNudge();
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class', 'open', 'data-modal-focus-trap', 'style'],
  });
  backupNudgeWaitObserver = observer;
}

function scheduleBackupNudgeDialog(): void {
  if (backupNudgeSuppressedByPolicy()) {
    clearBackupNudgeWaitObserver();
    clearPendingBackupNudgeTimer();
    return;
  }
  if (isBackupNudgeUiBusy()) {
    clearPendingBackupNudgeTimer();
    deferBackupNudgeUntilUiClear();
    return;
  }
  if (needsDataProtectionStylesheet()) {
    void runWithDataProtectionStylesheet(() => scheduleBackupNudgeDialog());
    return;
  }

  clearPendingBackupNudgeTimer();
  backupNudgeTimer = setTimeout(() => {
    backupNudgeTimer = null;
    if (backupNudgeSuppressedByPolicy()) {
      clearBackupNudgeWaitObserver();
      return;
    }
    if (isBackupNudgeUiBusy()) {
      deferBackupNudgeUntilUiClear();
      return;
    }
    let owner: PassphraseOwner;
    owner = openPassphraseDialog('backup-nudge', {
      submit:()=>{owner.close();exportEncryptedBackup();},
      secondary:()=>{localStorage.setItem('labcharts-backup-nudge-snoozed-until',String(Date.now()+THIRTY_DAYS));owner.close();}, forgot:()=>{},
    });
  },500);
}

function hasSyncSavedEntries() {
  if (Array.isArray(state.importedData?.entries) && state.importedData.entries.length > 0) return true;
  const profiles = localStorage.getItem('labcharts-profiles');
  if (!profiles || profiles.startsWith('v1:')) return false;
  let profileList: unknown;
  try {
    profileList = JSON.parse(profiles);
    if (!Array.isArray(profileList) || profileList.length === 0) return false;
  } catch {
    return false;
  }
  return profileList.some((profile: { id?: unknown }) => {
    try {
      const raw = localStorage.getItem(`labcharts-${profile.id}-imported`);
      if (!raw || raw.startsWith('v1:')) return false;
      const data = JSON.parse(raw);
      return Array.isArray(data?.entries) && data.entries.length > 0;
    } catch {
      return false;
    }
  });
}

async function hasAsyncSavedEntries() {
  const reader = cryptoUiDeps.encryptedGetItem;
  if (!reader) return false;
  const ids = new Set<string>();
  if (Array.isArray(state.profiles)) {
    for (const profile of state.profiles) {
      if (typeof profile?.id === 'string' && profile.id) ids.add(profile.id);
    }
  }
  try {
    const rawProfiles = await reader('labcharts-profiles');
    if (rawProfiles) {
      const parsed: unknown = JSON.parse(rawProfiles);
      if (Array.isArray(parsed)) {
        for (const profile of parsed) {
          const id = (profile as { id?: unknown } | null)?.id;
          if (typeof id === 'string' && id) ids.add(id);
        }
      }
    }
  } catch {}
  for (const id of ids) {
    try {
      const raw = await reader(`labcharts-${id}-imported`);
      if (!raw) continue;
      const data = JSON.parse(raw);
      if (Array.isArray(data?.entries) && data.entries.length > 0) return true;
    } catch {}
  }
  return false;
}

export function maybeShowBackupNudge(): void | Promise<void> {
  if (backupNudgeSuppressedByPolicy()) {
    clearBackupNudgeWaitObserver();
    clearPendingBackupNudgeTimer();
    return;
  }
  if (hasSyncSavedEntries()) {
    scheduleBackupNudgeDialog();
    return;
  }
  if (!cryptoUiDeps.encryptedGetItem) return;
  return hasAsyncSavedEntries().then(hasAnyData => {
    if (hasAnyData) scheduleBackupNudgeDialog();
  }).catch(() => {});
}

export async function disableEncryption() {
  if (!await showConfirmDialog('Disable encryption? Your data will be stored in plaintext.')) return;
  try {
    await cryptoUiDeps.disableEncryptionStorage?.();
    showNotification('Encryption disabled', 'info');
    hydrateProtectionSettings();
  } catch (error) {
    showNotification('Failed to disable encryption: ' + getErrorMessage(error), 'error');
  }
}

export async function changePassphrase(): Promise<void | false> {
  if (needsDataProtectionStylesheet()) return runWithDataProtectionStylesheet(changePassphrase);
  openChangeDialog({ ...cryptoUiDeps });
}

export function hydrateProtectionSettings(): void {
  const enabled = cryptoUiDeps.getEncryptionEnabled();
  refreshEncryptionSettings({ enabled });
  refreshBackupSettings(getBackupSettingsSnapshot(enabled, localStorage.getItem('labcharts-last-autobackup'), getFolderBackupState()));
}

export function prepareEncryptionSection(): void {
  queueMicrotask(hydrateProtectionSettings);
}
export function renderEncryptionSection(): string {
  prepareEncryptionSection();
  return '<div data-encryption-settings-root data-settings-protection-view="encryption"></div>';
}

export function prepareBackupSection(): void {
  queueMicrotask(hydrateProtectionSettings);
}
export function renderBackupSection(): string {
  prepareBackupSection();
  return '<div data-backup-settings-root data-settings-protection-view="backup"></div>';
}

export async function loadBackupSnapshots(): Promise<void> {
  const profile = state.currentProfile;
  hydrateProtectionSettings();
  const view = getBackupSettingsView();
  if (!view) return;
  const snapshots = await getAutoBackupSnapshots();
  if (state.currentProfile !== profile || getBackupSettingsView() !== view) return;
  view.setSnapshots(getBackupSnapshotRows(snapshots, MAX_SNAPSHOTS));
}

export function toggleBackupSnapshots(): void { getBackupSettingsView()?.toggleSnapshots(); }
