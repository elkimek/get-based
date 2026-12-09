// startup-foundation.js - blocking foundation work before profile startup

import { initEncryption, initBroadcastChannel, initFolderBackup } from './crypto.js';
import { initMeteoConfigCache } from './sun-uvdata-config.js';
import { isPublicDemoMode } from './public-demo-mode.js';

function safeGetStorageItem(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

export async function initializeStartupFoundation() {
  if (safeGetStorageItem('labcharts-backup-restore-pending') !== null) {
    const { recoverPendingBackupRestore } = await import('./backup.js');
    await recoverPendingBackupRestore();
  }
  // Initialize encryption (shows passphrase modal if enabled, blocks until unlocked).
  await initEncryption();
  if (safeGetStorageItem('labcharts-pending-orphan-cleanup') !== null) {
    const { recoverPendingBackupRestore } = await import('./backup.js');
    try { await recoverPendingBackupRestore(); } catch { /* Retry again on next reload if databases remain busy. */ }
  }
  if (safeGetStorageItem('getbased-profile-shares-v1') !== null) {
    const { hydrateShareHistory } = await import('./profile-share-history.js');
    try { await hydrateShareHistory(); } catch { /* Preserve original credentials for migration retry in Sharing. */ }
  }
  // Decrypt the meteo config (selfhostBearer is sensitive at-rest; see
  // sun-uvdata-config.js). Run AFTER initEncryption so the session
  // key is available to encryptedGetItem; the cache is then sync-readable
  // by getMeteoConfig() callers (sun-context.js, settings.js, providers).
  await initMeteoConfigCache();
  // Initialize cross-tab sync.
  initBroadcastChannel();
  // Initialize folder backup (restore persisted handle, check permission).
  if (!isPublicDemoMode()) await initFolderBackup();
}
