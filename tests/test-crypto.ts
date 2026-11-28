#!/usr/bin/env node
import { sourceFunctionHasInitializer } from './helpers/native-source-contracts.js';
import { hasDirectStartupImports } from './helpers/startup-composition.js';
import { dataModuleSource } from './helpers/data-module-source.js';
import { readServiceWorkerSource } from '../scripts/service-worker-source.js';
import { createSourceFetch } from './helpers/source-fetch.js';
import { createLegacyAssertions } from './helpers/legacy-assertions.js';
// test-crypto.js — encryption, backup, and cross-tab sync verification.
// Module/window exports, sensitive-key detection, Web Crypto PBKDF2/AES-GCM
// round-trip, the v1: ciphertext format, encryptedSetItem/GetItem routing,
// BroadcastChannel no-self-notify, encryption-state rendering, the key cache,
// the labcharts-backups IndexedDB, buildBackupSnapshot, plus a source sweep.
//
// Run: node tests/test-crypto.js  (or via npm test)
//
// Full port — the window-export checks need the app modules loaded (data.js,
// profile.js, nav.js, views.js, export.js, settings.js, chat.js, utils.js,
// backup.js — all confirmed to load cleanly in Node); IndexedDB runs via
// fake-indexeddb; Web Crypto + BroadcastChannel are Node built-ins.

import './_node-shim.js';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel.replace(/^\//, '')), 'utf-8');
function fetchWithRetry(rel: string) { return Promise.resolve(read(rel)); }

// fs-backed fetch shim for the source-inspection sweep's `fetch('X')` reads.
const _realFetch = globalThis.fetch;
globalThis.fetch = createSourceFetch(read, _realFetch);

const { assert, results: legacyAssertions } = createLegacyAssertions();

console.log('=== Crypto / Encryption / Backup Tests ===\n');

// Load the app module surface and verify crypto through its ESM exports.
await import('../js/state.js');
const cryptoModule = await import('../js/crypto.js');
await import('../js/pii.js');
const dataModule = await import('../js/data.js');
const profileModule = await import('../js/profile.js');
cryptoModule.configureCryptoProfileDeps({ migrateProfileData: profileModule.migrateProfileData });
const navModule = await import('../js/nav.js');
const viewsModule = await import('../js/views.js');
cryptoModule.configureCryptoProfileDeps({ buildSidebar: navModule.buildSidebar, navigate: viewsModule.navigate });
const exportModule = await import('../js/export.js');
const settingsModule = await import('../js/settings.js');
await import('../js/chat.js');
await import('../js/utils.js');
const backupModule = await import('../js/backup.js');
const backupSrc = read('js/backup.js');
const cryptoStoreSrc = read('js/crypto.js');
const cryptoUiSrc = read('js/crypto-ui.js');
const passphraseViewSrc = read('js/components/PassphraseDialog.svelte');
const passphraseClassesSrc = read('js/passphrase-classes.ts');
const passphraseControllerSrc = read('js/passphrase-controller.js');
const encryptionViewSrc = read('js/components/EncryptionSettings.svelte');
const backupViewSrc = read('js/components/BackupSettings.svelte');
const cycleStoreSrc = read('js/cycle-store.js');
const profileStorageKeySrc = read('js/profile-storage-key.js');

// Seed a minimal profile registry — the app bootstraps one via
// initProfilesCache() on page load; in Node we seed it so the section-15
// getProfiles() check has something to read.
if (!localStorage.getItem('labcharts-profiles')) {
  localStorage.setItem('labcharts-profiles', JSON.stringify([{ id: 'default', name: 'Test Profile' }]));
}
await profileModule.initProfilesCache();

// ═══════════════════════════════════════════════
// 1. Module exports exist without legacy window globals
// ═══════════════════════════════════════════════
console.log('1. Module exports');
const cryptoExports = [
  'initEncryption', 'initBroadcastChannel', 'getEncryptionEnabled', 'isUnlocked',
  'encryptedSetItem', 'encryptedSetCredentialItem', 'encryptedGetItem', 'showEnableEncryptionModal',
  'maybeShowEncryptionNudge', 'maybeShowBackupNudge', 'disableEncryption',
  'changePassphrase', 'broadcastDataChanged', 'renderEncryptionSection',
  'renderBackupSection', 'isSensitiveKey', 'getCachedKey', 'updateKeyCache',
  'decryptKeyCache', 'loadBackupSnapshots', 'toggleBackupSnapshots',
] as const;
for (const name of cryptoExports) {
  assert(`crypto.${name} exists`, typeof cryptoModule[name] === 'function');
  assert(`window.${name} stays module-only`, !(name in window));
}
assert('backup.exportEncryptedBackup module export exists', typeof backupModule.exportEncryptedBackup === 'function');
assert('backup.importEncryptedBackup module export exists', typeof backupModule.importEncryptedBackup === 'function');
assert('window.exportEncryptedBackup stays module-only', !('exportEncryptedBackup' in window));
assert('window.importEncryptedBackup stays module-only', !('importEncryptedBackup' in window));
assert('cycle storage receives crypto providers without a reverse import',
  cryptoStoreSrc.includes('configureCycleStoreCrypto(indexedDBCryptoDeps)')
    && cycleStoreSrc.includes('export function configureCycleStoreCrypto')
    && !cycleStoreSrc.includes("import('./crypto.js')"));
assert('backup and crypto use the leaf profile storage-key helper',
  backupSrc.includes("from './profile-storage-key.js'")
    && !backupSrc.includes("from './profile.js'")
    && cryptoStoreSrc.includes("from './profile-storage-key.js'")
    && !cryptoStoreSrc.includes("from './profile.js'")
    && profileStorageKeySrc.includes('export function profileStorageKey'));
assert('profile.initProfilesCache exists', typeof profileModule.initProfilesCache === 'function');
assert('window.initProfilesCache stays module-only', !('initProfilesCache' in window));

// ═══════════════════════════════════════════════
// 2. Sensitive key detection
// ═══════════════════════════════════════════════
console.log('2. Sensitive key detection');
assert('labcharts-default-imported is sensitive', cryptoModule.isSensitiveKey('labcharts-default-imported'));
assert('labcharts-abc123-imported is sensitive', cryptoModule.isSensitiveKey('labcharts-abc123-imported'));
assert('labcharts-default-imported-corrupt is sensitive', cryptoModule.isSensitiveKey('labcharts-default-imported-corrupt'));
assert('correlation workspace selections are sensitive', cryptoModule.isSensitiveKey('labcharts-default-correlation-workspace'));
assert('labcharts-default-chat is sensitive', cryptoModule.isSensitiveKey('labcharts-default-chat'));
assert('custom persona instructions are sensitive', cryptoModule.isSensitiveKey('labcharts-default-chatPersonalityCustom'));
assert('custom persona deletion history is sensitive', cryptoModule.isSensitiveKey('labcharts-default-chatPersonalityDeleted'));
assert('chat composer drafts are sensitive', cryptoModule.isSensitiveKey('labcharts-default-chatDraft_t_123'));
assert('labcharts-profiles is sensitive', cryptoModule.isSensitiveKey('labcharts-profiles'));
assert('labcharts-api-key IS sensitive', cryptoModule.isSensitiveKey('labcharts-api-key'));
assert('labcharts-venice-key IS sensitive', cryptoModule.isSensitiveKey('labcharts-venice-key'));
assert('labcharts-openrouter-key IS sensitive', cryptoModule.isSensitiveKey('labcharts-openrouter-key'));
assert('labcharts-ollama IS sensitive', cryptoModule.isSensitiveKey('labcharts-ollama'));
assert('labcharts-ai-provider is NOT sensitive', !cryptoModule.isSensitiveKey('labcharts-ai-provider'));
assert('labcharts-default-units is NOT sensitive', !cryptoModule.isSensitiveKey('labcharts-default-units'));
assert('labcharts-encryption-enabled is NOT sensitive', !cryptoModule.isSensitiveKey('labcharts-encryption-enabled'));
assert('labcharts-time-format is NOT sensitive', !cryptoModule.isSensitiveKey('labcharts-time-format'));
assert('labcharts-default-focusCard is sensitive', cryptoModule.isSensitiveKey('labcharts-default-focusCard'));

// ═══════════════════════════════════════════════
// 3. Web Crypto API key derivation round-trip
// ═══════════════════════════════════════════════
console.log('3. Web Crypto round-trip');
try {
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const passphrase = 'test-passphrase-123';
  const iterations = 600000;

  const keyMaterial = await crypto.subtle.importKey(
    'raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']
  );
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
  assert('Key derivation succeeds', key instanceof CryptoKey);

  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = 'Hello, Get Based!';
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv }, key, enc.encode(plaintext)
  );
  assert('Encryption produces ArrayBuffer', ciphertext instanceof ArrayBuffer);
  assert('Ciphertext differs from plaintext', new Uint8Array(ciphertext).length !== enc.encode(plaintext).length || new Uint8Array(ciphertext)[0] !== enc.encode(plaintext)[0]);

  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv }, key, ciphertext
  );
  assert('Decryption round-trip succeeds', dec.decode(decrypted) === plaintext, `got: ${dec.decode(decrypted)}`);

  const wrongKeyMaterial = await crypto.subtle.importKey(
    'raw', enc.encode('wrong-passphrase'), 'PBKDF2', false, ['deriveKey']
  );
  const wrongKey = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    wrongKeyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
  try {
    await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, wrongKey, ciphertext);
    assert('Wrong passphrase throws on decrypt', false, 'should have thrown');
  } catch (e) {
    assert('Wrong passphrase throws on decrypt', true);
  }
} catch (e) {
  assert('Web Crypto round-trip', false, (e as {message?: unknown}).message);
}

// ═══════════════════════════════════════════════
// 4. v1: prefix format verification
// ═══════════════════════════════════════════════
console.log('4. v1: prefix format');
try {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = crypto.getRandomValues(new Uint8Array(32));
  const b64 = (arr: Uint8Array) => btoa(String.fromCharCode(...arr));
  const formatted = `v1:${b64(iv)}:${b64(ct)}`;
  assert('v1: prefix format starts with v1:', formatted.startsWith('v1:'));
  assert('v1: prefix format has 3 parts', formatted.split(':').length >= 3);
  const parts = formatted.split(':');
  assert('v1: prefix version is v1', parts[0] === 'v1');
  const decodedIv = Uint8Array.from(atob(parts[1]!), c => c.charCodeAt(0));
  assert('v1: prefix IV round-trips', decodedIv.length === 12);
} catch (e) {
  assert('v1: prefix format', false, (e as {message?: unknown}).message);
}

// ═══════════════════════════════════════════════
// 5. Non-sensitive keys stored as plaintext
// ═══════════════════════════════════════════════
console.log('5. Non-sensitive keys plaintext');
try {
  const testKey = 'labcharts-test-nonsensitive';
  const testVal = 'plain-value-123';
  await cryptoModule.encryptedSetItem(testKey, testVal);
  const stored = localStorage.getItem(testKey);
  assert('Non-sensitive key stored as plaintext', stored === testVal, `got: ${stored}`);
  assert('Non-sensitive key has no v1: prefix', !stored!.startsWith('v1:'));
  const retrieved = await cryptoModule.encryptedGetItem(testKey);
  assert('Non-sensitive key retrieved correctly', retrieved === testVal, `got: ${retrieved}`);
  localStorage.removeItem(testKey);
} catch (e) {
  assert('Non-sensitive key plaintext storage', false, (e as {message?: unknown}).message);
}

// ═══════════════════════════════════════════════
// 5b. Credentials use always-on device encryption
// ═══════════════════════════════════════════════
console.log('5b. Device-encrypted credentials');
try {
  const credentialKey = 'labcharts-api-key';
  localStorage.removeItem('labcharts-encryption-enabled');
  await cryptoModule.encryptedSetItem(credentialKey, 'device-secret-123');
  const stored = localStorage.getItem(credentialKey);
  assert('Credential is device-encrypted when profile encryption is off',
    stored?.startsWith('d1:') === true && !stored!.includes('device-secret-123'));
  assert('Device-encrypted credential decrypts through the storage wrapper',
    await cryptoModule.encryptedGetItem(credentialKey) === 'device-secret-123');
  assert('Device-encrypted credential remains synchronously cached',
    cryptoModule.getCachedKey(credentialKey) === 'device-secret-123');
  localStorage.setItem('labcharts-venice-key', stored as string);
  assert('Device credential envelopes cannot be substituted under another key',
    await cryptoModule.encryptedGetItem('labcharts-venice-key') === null);
  await cryptoModule.encryptedRemoveItem('labcharts-venice-key');
  await cryptoModule.encryptedRemoveItem(credentialKey);
} catch (e) {
  assert('Device-encrypted credential storage', false, (e as {message?: unknown}).message);
}

// ═══════════════════════════════════════════════
// 6. encryptedGetItem handles null
// ═══════════════════════════════════════════════
console.log('6. encryptedGetItem null handling');
try {
  const result = await cryptoModule.encryptedGetItem('labcharts-nonexistent-key-xyz');
  assert('encryptedGetItem returns null for missing key', result === null);
} catch (e) {
  assert('encryptedGetItem null handling', false, (e as {message?: unknown}).message);
}

// ═══════════════════════════════════════════════
// 7. BroadcastChannel does not self-notify
// ═══════════════════════════════════════════════
console.log('7. BroadcastChannel no-self-notify');
if (typeof BroadcastChannel !== 'undefined') {
  try {
    let selfNotified = false;
    const testBC = new BroadcastChannel('labcharts-test-bc');
    testBC.onmessage = () => { selfNotified = true; };
    testBC.postMessage({ test: true });
    await new Promise<void>(r => setTimeout(r, 100));
    assert('BroadcastChannel does not self-notify', !selfNotified);
    testBC.close();
  } catch (e) {
    assert('BroadcastChannel test', false, (e as {message?: unknown}).message);
  }
} else {
  assert('BroadcastChannel API available', false, 'BroadcastChannel not supported');
}

// ═══════════════════════════════════════════════
// 8. Service worker includes crypto.js
// ═══════════════════════════════════════════════
console.log('8. Service worker');
try {
  const swText = readServiceWorkerSource(relative => read(relative));
  assert('Service worker contains /js/crypto.js', swText.includes('/js/crypto.js'));
  assert('Service worker contains /js/crypto-ui.js', swText.includes('/js/crypto-ui.js'));
  assert('Service worker contains /js/data-wipe.js', swText.includes('/js/data-wipe.js'));
  assert('SW uses importScripts for version', swText.includes("importScripts('/version.js')"));
  assert('SW CACHE_NAME uses semver', swText.includes('`labcharts-v${self.APP_VERSION}`'));
} catch (e) {
  assert('Service worker check', false, (e as {message?: unknown}).message);
}

// ═══════════════════════════════════════════════
// 9. Settings modal shows Security section
// ═══════════════════════════════════════════════
console.log('9. Security section rendering');
try {
  const html = cryptoModule.renderEncryptionSection();
  assert('renderEncryptionSection returns HTML', typeof html === 'string' && html.length > 50);
  assert('Encryption section has status card', encryptionViewSrc.includes('encryption-status-card'));
  assert('Encryption section uses delegated actions', encryptionViewSrc.includes('data-crypto-action=') && !html.includes('onclick='));
  const backupHtml = cryptoModule.renderBackupSection();
  assert('renderBackupSection returns HTML', typeof backupHtml === 'string' && backupHtml.length > 50);
  assert('Backup section has download button', backupViewSrc.includes('Download Backup'));
  assert('Backup section has restore button', backupViewSrc.includes('Restore Backup'));
  assert('Backup section uses delegated actions', backupViewSrc.includes('data-crypto-action=') && !/on(click|change)=/.test(backupHtml));
} catch (e) {
  assert('Settings section rendering', false, (e as {message?: unknown}).message);
}

// ═══════════════════════════════════════════════
// 10. Encryption enabled state
// ═══════════════════════════════════════════════
console.log('10. Encryption enabled state');
{
  const wasEnabled = localStorage.getItem('labcharts-encryption-enabled');
  localStorage.removeItem('labcharts-encryption-enabled');
  assert('getEncryptionEnabled returns false when disabled', cryptoModule.getEncryptionEnabled() === false);
  localStorage.setItem('labcharts-encryption-enabled', 'true');
  assert('getEncryptionEnabled returns true when enabled', cryptoModule.getEncryptionEnabled() === true);
  if (wasEnabled) localStorage.setItem('labcharts-encryption-enabled', wasEnabled);
  else localStorage.removeItem('labcharts-encryption-enabled');
}

// ═══════════════════════════════════════════════
// 11. Component state branches retain controls; live states are covered by settings-protection.test.ts
// ═══════════════════════════════════════════════
console.log('11. Encryption section reflects state');
{
  const wasEnabled = localStorage.getItem('labcharts-encryption-enabled');
  localStorage.removeItem('labcharts-encryption-enabled');
  const offHost = cryptoModule.renderEncryptionSection();
  assert('OFF state retains the mount contract', offHost.includes('data-encryption-settings-root'));
  const offHtml = encryptionViewSrc.split('{:else}').at(-1)!;
  assert('OFF state shows Enable button', offHtml.includes('Enable Encryption'));
  assert('OFF state shows encryption-status-off', encryptionViewSrc.includes('encryption-status-off'));
  assert('OFF state enable button is delegated', offHtml.includes('data-crypto-action="enable-encryption"'));

  localStorage.setItem('labcharts-encryption-enabled', 'true');
  const onHost = cryptoModule.renderEncryptionSection();
  assert('ON state retains the mount contract', onHost === offHost);
  const onHtml = encryptionViewSrc;
  assert('ON state shows Change Passphrase', onHtml.includes('Change Passphrase'));
  assert('ON state shows Disable Encryption', onHtml.includes('Disable Encryption'));
  assert('ON state shows encryption-status-on', onHtml.includes('encryption-status-on'));
  assert('ON state mentions API keys encrypted', onHtml.includes('API keys are encrypted'));
  assert('ON state action buttons are delegated',
    onHtml.includes('data-crypto-action="change-passphrase"') &&
    onHtml.includes('data-crypto-action="disable-encryption"') &&
    !onHtml.includes('onclick='));

  if (wasEnabled) localStorage.setItem('labcharts-encryption-enabled', wasEnabled);
  else localStorage.removeItem('labcharts-encryption-enabled');
}

// ═══════════════════════════════════════════════
// 11b. Key cache sync access
// ═══════════════════════════════════════════════
console.log('11b. Key cache sync access');
{
  const testKey = 'labcharts-test-cache-key';
  localStorage.setItem(testKey, 'test-value');
  assert('getCachedKey falls back to localStorage', cryptoModule.getCachedKey(testKey) === 'test-value');
  cryptoModule.updateKeyCache(testKey, 'cached-value');
  assert('getCachedKey returns cached value after updateKeyCache', cryptoModule.getCachedKey(testKey) === 'cached-value');
  cryptoModule.updateKeyCache(testKey, null);
  localStorage.removeItem(testKey);
  assert('getCachedKey returns null after cleanup', cryptoModule.getCachedKey(testKey) === null);
}

// ═══════════════════════════════════════════════
// 12. Legacy globals and module-only data APIs
// ═══════════════════════════════════════════════
console.log('12. Window exports regression');
const dataExports = [
  'saveImportedData', 'getActiveData', 'filterDatesByRange', 'destroyAllCharts',
  'detectTrendAlerts', 'switchUnitSystem', 'switchRangeMode', 'updateHeaderDates',
] as const;
for (const name of dataExports) {
  assert(`data.${name} exists`, typeof dataModule[name] === 'function');
  assert(`window.${name} stays module-only`, !(name in window));
}
for (const name of ['buildSidebar', 'renderProfileDropdown'] as const) {
  assert(`nav.${name} exists`, typeof navModule[name] === 'function');
  assert(`window.${name} stays module-only`, !(name in window));
}
for (const name of ['openSettingsModal', 'closeSettingsModal'] as const) {
  assert(`settings.${name} exists`, typeof settingsModule[name] === 'function');
  assert(`window.${name} stays module-only`, !(name in window));
}
assert('window.closeChatPanel stays module-only', !('closeChatPanel' in window));
assert('window.openChatPanel stays module-only', !('openChatPanel' in window));
assert('window.toggleChatPanel stays module-only', !('toggleChatPanel' in window));
assert('views.showDashboard exists', typeof viewsModule.showDashboard === 'function');
assert('window.showDashboard stays module-only', !('showDashboard' in window));
assert('views.closeModal exists', typeof viewsModule.closeModal === 'function');
assert('window.closeModal stays module-only', !('closeModal' in window));
assert('views.navigate exists', typeof viewsModule.navigate === 'function');
assert('window.navigate stays module-only', !('navigate' in window));
for (const name of ['openReportBuilder', 'closeReportBuilder', 'exportPDFReport', 'exportDataJSON', 'importDataJSON', 'clearAllData'] as const) {
  assert(`export.${name} exists`, typeof exportModule[name] === 'function');
  assert(`window.${name} stays module-only`, !(name in window));
}
for (const name of ['getProfiles', 'saveProfiles', 'loadProfile', 'switchProfile', 'createProfile', 'deleteProfile', 'getProfileSex', 'setProfileSex', 'getProfileDob'] as const) {
  assert(`profile.${name} exists`, typeof profileModule[name] === 'function');
  assert(`window.${name} stays module-only`, !(name in window));
}
for (const name of ['showNotification', 'showConfirmDialog', 'showPromptDialog', 'isDebugMode', 'setDebugMode', 'isPIIReviewEnabled', 'setPIIReviewEnabled', 'isAnalyticsEnabled', 'setAnalyticsEnabled', 'maybeShowAnalyticsConsent', 'dismissAnalyticsConsent', 'dismissAnalyticsConsentAndDisable', 'hasCardContent', 'escapeAttr', 'loadScriptOnce'] as const) {
  assert(`window.${name} stays module-only`, !(name in window));
}

// ═══════════════════════════════════════════════
// 13. CSS classes for passphrase modal exist
// ═══════════════════════════════════════════════
console.log('13. Passphrase modal CSS');
try {
  const cssText = read('css/data-protection.css');
  assert('CSS scopes dialogs to #passphrase-overlay', cssText.includes('#passphrase-overlay'));
  assert('Owned Tailwind styles cover passphrase-dialog', passphraseViewSrc.includes('class={PASSPHRASE_DIALOG}') && passphraseClassesSrc.includes("PASSPHRASE_DIALOG = 'passphrase-dialog gb:passphrase:bg-secondary-surface") && cssText.includes('gb\\:passphrase\\:bg-secondary-surface'));
  assert('Owned Tailwind styles cover passphrase-input', passphraseClassesSrc.includes('passphrase-input') && passphraseClassesSrc.includes('gb:passphrase:') && cssText.includes('gb\\:passphrase\\:w-full'));
  assert('Owned Tailwind styles cover passphrase-btn', passphraseClassesSrc.includes('passphrase-btn') && passphraseClassesSrc.includes('gb:passphrase:') && cssText.includes('gb\\:passphrase\\:min-h-11'));
  assert('Owned Tailwind styles cover passphrase-btn-primary', passphraseClassesSrc.includes('passphrase-btn-primary') && passphraseClassesSrc.includes('gb:passphrase:') && cssText.includes('gb\\:passphrase\\:bg-accent'));
  assert('Svelte owns encryption-status-card styling', encryptionViewSrc.includes('encryption-status-card') && encryptionViewSrc.includes('gb:protection:'));
  assert('Svelte owns encryption-status-on styling', encryptionViewSrc.includes('encryption-status-on') && encryptionViewSrc.includes('gb:protection:'));
  assert('Svelte owns encryption-status-off styling', encryptionViewSrc.includes('encryption-status-off') && encryptionViewSrc.includes('gb:protection:'));
} catch (e) {
  assert('CSS verification', false, (e as {message?: unknown}).message);
}

// ═══════════════════════════════════════════════
// 14. crypto.js source inspection
// ═══════════════════════════════════════════════
console.log('14. crypto.js source inspection');
try {
  const src = await fetchWithRetry('js/crypto.js');
  const keySrc = await fetchWithRetry('js/crypto-passphrase-key.js');
  const uiSrc = await fetchWithRetry('js/crypto-ui.js');
  const surfaceSrc = `${src}\n${uiSrc}\n${passphraseControllerSrc}\n${passphraseViewSrc}`;
  assert('crypto.js uses PBKDF2', keySrc.includes('PBKDF2'));
  assert('crypto.js uses AES-GCM', src.includes('AES-GCM'));
  assert('crypto.js has 600000 iterations', keySrc.includes('600000'));
  assert('crypto.js uses 12-byte IV', src.includes('Uint8Array(12)') || keySrc.includes('Uint8Array(12)'));
  assert('crypto.js uses 16-byte salt', src.includes('Uint8Array(16)'));
  assert('crypto.js has BroadcastChannel', src.includes('BroadcastChannel'));
  assert('crypto surface has backup format', surfaceSrc.includes('labcharts-backup'));
  assert('crypto.js has v1: prefix', src.includes("'v1:'") || src.includes('`v1:'));
  assert('crypto surface never stores passphrase', !surfaceSrc.match(/localStorage\.setItem\([^)]*passphrase/));
  assert('Forgot passphrase does NOT use showConfirmDialog', !passphraseControllerSrc.includes('showConfirmDialog'));
  assert('Forgot passphrase has inline confirm UI', passphraseViewSrc.includes('passphrase-forgot-confirm'));
  assert('Forgot passphrase has Go Back button', passphraseViewSrc.includes('passphrase-forgot-cancel'));
  assert('Forgot passphrase wipes IndexedDB-backed app data', passphraseControllerSrc.includes("import('./data-wipe.js'") && passphraseControllerSrc.includes('eraseAllLocalAppData'));
  assert('Forgot passphrase does not reload after an incomplete wipe',
    /catch \(error\)[\s\S]{0,700}return;\s*\}\s*services\.clearEncryptionSession/.test(passphraseControllerSrc)
    && !/catch \(error\)[\s\S]{0,700}localStorage\.removeItem/.test(passphraseControllerSrc));
  const bkSrc0 = await fetchWithRetry('js/backup.js');
  const restorePlan = await fetchWithRetry('js/backup-restore-plan.js');
  assert('Backup includes encryptionSalt field', bkSrc0.includes('encryptionSalt'));
  assert('Restore sets labcharts-encryption-enabled', bkSrc0.includes("localStorage.setItem('labcharts-encryption-enabled'"));
  assert('Restore sets labcharts-encryption-salt', bkSrc0.includes("localStorage.setItem('labcharts-encryption-salt'"));
  assert('Backup includes labcharts-api-key', src.includes("'labcharts-api-key'") || bkSrc0.includes("'labcharts-api-key'"));
  assert('Backup includes labcharts-venice-key', src.includes("'labcharts-venice-key'") || bkSrc0.includes("'labcharts-venice-key'"));
  assert('Backup includes labcharts-ai-provider through the settings allowlist',
    bkSrc0.includes('GLOBAL_SETTINGS_KEYS') && restorePlan.includes("'labcharts-ai-provider'"));
  assert('Backup includes settings field', bkSrc0.includes('settings,') || bkSrc0.includes('settings:'));
  assert('Restore writes settings only after applying the restore allowlist',
    restorePlan.includes('backup.settings') && restorePlan.includes('GLOBAL_SETTINGS_KEYS.includes(key)')
    && bkSrc0.includes('prepareBackupRestore(backup,') && bkSrc0.includes('Object.entries(values)'));
} catch (e) {
  assert('crypto.js source inspection', false, (e as {message?: unknown}).message);
}

// ═══════════════════════════════════════════════
// 15. Profiles cache (state.profiles)
// ═══════════════════════════════════════════════
console.log('15. Profiles cache');
try {
  const profiles = profileModule.getProfiles();
  assert('getProfiles returns array', Array.isArray(profiles));
  assert('getProfiles has at least one profile', profiles.length >= 1);
  assert('First profile has id', profiles[0] && typeof profiles[0].id === 'string');
} catch (e) {
  assert('Profiles cache', false, (e as {message?: unknown}).message);
}

// ═══════════════════════════════════════════════
// 16. saveImportedData is async
// ═══════════════════════════════════════════════
console.log('16. saveImportedData async');
try {
  const src = dataModuleSource(await fetchWithRetry('js/data.js'), await fetchWithRetry('js/data-core.js'));
  assert('saveImportedData is async', src.includes('async function saveImportedData'));
  assert('saveImportedData calls broadcastDataChanged', src.includes('broadcastDataChanged'));
  assert('saveImportedData calls encryptedSetItem', src.includes('encryptedSetItem'));
} catch (e) {
  assert('saveImportedData async check', false, (e as {message?: unknown}).message);
}

// ═══════════════════════════════════════════════
// 17. Profile loadProfile is async
// ═══════════════════════════════════════════════
console.log('17. profile.js async');
try {
  const src = await fetchWithRetry('js/profile.js');
  const listStoreSrc = await fetchWithRetry('js/profile-list-store.js');
  const runtimeSrc = await fetchWithRetry('js/profile-runtime.js');
  const appShellHooksSrc = await fetchWithRetry('js/app-shell-hooks.js');
  const exportSrc = await fetchWithRetry('js/export.js');
  const exportRuntimeSrc = (await fetchWithRetry('js/export-runtime.js')).replace(/\s+/g, ' ');
  const swSrc = await readServiceWorkerSource(relative => fetchWithRetry(relative));
  assert('loadProfile is async', src.includes('async function loadProfile'));
  assert('saveProfiles is async', src.includes('async function saveProfiles'));
  assert('initProfilesCache exists', src.includes('async function initProfilesCache'));
  assert('loadProfile uses encryptedGetItem', src.includes('encryptedGetItem'));
  assert('app shell injects profile browser refresh wiring from profile-runtime',
    !src.includes("from './profile-runtime.js'") &&
    src.includes('export function configureProfileRuntimeDeps') &&
    appShellHooksSrc.includes("from './profile-runtime.js'") &&
    appShellHooksSrc.includes('configureProfileRuntimeDeps({') &&
    src.includes('await invalidateProfileContextCache()') &&
    src.includes('await reloadProfileRuntimeShell(profileId)') &&
    runtimeSrc.includes('export function invalidateProfileContextCache') &&
    runtimeSrc.includes('export async function reloadProfileRuntimeShell') &&
    runtimeSrc.includes('export async function refreshProfileWearables') &&
    appShellHooksSrc.includes('refreshProfileWearables,'));
  assert('profile delete awaits profile list save before completion',
    src.includes('await saveProfiles(updated)') &&
    (src.includes('await loadProfile(updated[0].id)') || src.includes('await refreshProfileButton()')));
  assert('saveProfiles rejects failed profile-list writes',
    /catch \(error\) \{[\s\S]{0,300}throw error;/.test(listStoreSrc));
  assert('profile.js no longer calls profile-load UI globals through window',
    !/window\.(loadChatPersonality|loadChatThreads|loadChatHistory|renderThreadList|destroyAllCharts|buildSidebar|navigate|renderProfileButton)/.test(src));
  assert('profile-runtime keeps profile UI refresh module-owned',
    runtimeSrc.includes("from './chat-loader.js'") &&
    runtimeSrc.includes('isChatModuleLoaded() ? await loadChatModule() : null') &&
    !runtimeSrc.includes("import('./chat-personalities.js')") &&
    !runtimeSrc.includes("import('./chat-threads.js')") &&
    !runtimeSrc.includes("import('./data.js')") &&
    runtimeSrc.includes('export function configureProfileRefreshDeps') &&
    appShellHooksSrc.includes('configureProfileRefreshDeps({') &&
    !runtimeSrc.includes('Object.assign(window'));
  assert('Service worker precaches profile runtime module',
    swSrc.includes("'/js/profile-runtime.js'"));
  assert('Service worker precaches durable profile list store',
    swSrc.includes("'/js/profile-list-store.js'"));
  assert('export.js delegates browser runtime wiring to export-runtime',
    exportSrc.includes("from './export-runtime.js'") &&
    exportSrc.includes('refreshImportRuntimeShell') &&
    !exportSrc.includes('publishExportGlobals') &&
    !exportRuntimeSrc.includes('publishExportGlobals') &&
    exportRuntimeSrc.includes('export async function refreshImportRuntimeShell'));
  assert('app shell injects export import refresh callbacks without shell module lookups',
    exportRuntimeSrc.includes('export function configureExportImportRuntimeDeps(deps = {})') &&
    appShellHooksSrc.includes("import { configureExportImportRuntimeDeps } from './export-runtime.js';") &&
    appShellHooksSrc.includes('configureExportImportRuntimeDeps({') &&
    !/import\(['"]\.\/(?:chat-threads|data|nav|views)\.js['"]\)/.test(exportRuntimeSrc));
  assert('export-runtime prioritizes injected callbacks before compatibility globals',
    exportRuntimeSrc.includes("exportImportRuntimeDeps.loadChatThreads || getRuntimeFunction('loadChatThreads')") &&
    exportRuntimeSrc.includes("exportImportRuntimeDeps.buildSidebar || getRuntimeFunction('buildSidebar')") &&
    exportRuntimeSrc.includes("exportImportRuntimeDeps.navigate || getRuntimeFunction('navigate')"));
  assert('export-runtime can refresh chat threads without configured or global callbacks',
    exportRuntimeSrc.includes("from './crypto.js'") &&
    exportRuntimeSrc.includes('function loadChatThreadsFromStorageFallback') &&
    exportRuntimeSrc.includes('await encryptedGetItem(`labcharts-${state.currentProfile}-chat-threads`)') &&
    exportRuntimeSrc.includes('return false') &&
    exportRuntimeSrc.includes('labcharts-${state.currentProfile}-chat-threads') &&
    exportRuntimeSrc.includes('function renderThreadListFallback') &&
    exportRuntimeSrc.includes('async function refreshChatThreadsRuntime()') &&
    exportRuntimeSrc.includes('if (!threadsLoaded) return') &&
    exportRuntimeSrc.includes('if (chat) await refreshChatThreadsRuntime()'));
  assert('export.js no longer calls import UI globals through window',
    !/window\.(loadChatThreads|buildSidebar|updateHeaderDates|renderProfileButton|navigate|cashuGetMintUrl|nostrGetSelectedNode|cashuRestoreWalletFromSeed|cashuSetMintUrl|nostrSetSelectedNode|cashuDestroyWalletDB)/.test(exportSrc));
  assert('export.js uses the Nostr module for wallet metadata',
    exportSrc.includes("from './nostr-discovery.js'") &&
    exportSrc.includes('getSelectedNodeUrl()') &&
    !exportRuntimeSrc.includes('nostrGetSelectedNode') &&
    !exportRuntimeSrc.includes('nostrSetSelectedNode'));
  assert('Service worker precaches export runtime module',
    swSrc.includes("'/js/export-runtime.js'"));
} catch (e) {
  assert('profile.js async check', false, (e as {message?: unknown}).message);
}

// ═══════════════════════════════════════════════
// 18. startup async init
// ═══════════════════════════════════════════════
console.log('18. startup async init');
try {
  const src = await fetchWithRetry('js/main-runtime.js');
  const orchestratorSrc = await fetchWithRetry('js/startup-orchestrator.js');
  const foundationSrc = await fetchWithRetry('js/startup-foundation.js');
  assert('main-runtime.js imports every startup module in order', hasDirectStartupImports(src));
  assert('main.js starts the startup orchestrator', src.includes("from './startup-orchestrator.js'") && src.includes('startApp()'));
  assert('startup-orchestrator.js registers DOMContentLoaded', orchestratorSrc.includes("document.addEventListener('DOMContentLoaded'"));
  assert('startup-orchestrator.js catches startup failures', orchestratorSrc.includes('runStartupSequence().catch(handleStartupSequenceError)'));
  assert('startup-orchestrator.js surfaces startup failures', orchestratorSrc.includes("from './utils.js'") && orchestratorSrc.includes('showNotification('));
  assert('startup-orchestrator.js awaits initializeStartupFoundation', orchestratorSrc.includes('await initializeStartupFoundation()'));
  assert('startup-orchestrator.js awaits initializeProfileData', orchestratorSrc.includes('await initializeProfileData()'));
  assert('startup-orchestrator.js imports startup-foundation.js', orchestratorSrc.includes("from './startup-foundation.js'"));
  assert('startup-orchestrator.js imports startup-profile.js', orchestratorSrc.includes("from './startup-profile.js'"));
  assert('startup-foundation.js awaits initEncryption', foundationSrc.includes('await initEncryption()'));
  assert('startup-foundation.js calls initBroadcastChannel', foundationSrc.includes('initBroadcastChannel()'));
  assert('startup-foundation.js imports from crypto.js', foundationSrc.includes("from './crypto.js'"));

  const startupSrc = await fetchWithRetry('js/startup-profile.js');
  assert('startup-profile.js exports initializeProfileData', startupSrc.includes('export async function initializeProfileData'));
  assert('startup-profile.js awaits initProfilesCache', startupSrc.includes('await initProfilesCache()'));
  assert('startup-profile.js awaits encryptedGetItem',
    startupSrc.includes("from './profile-load-safety.js'")
      && sourceFunctionHasInitializer(startupSrc, 'initializeProfileData', 'savedImported',
        "await readProfileForLoad(state.currentProfile, () => encryptedGetItem(profileStorageKey(state.currentProfile, 'imported'), { throwOnDecryptError: true }), showNotification)")
      && (await fetchWithRetry('js/profile-load-safety.js')).includes('const value = await read()'));
  assert('startup-profile.js migrates legacy imported data through encryptedSetItem', startupSrc.includes('await encryptedSetItem'));
} catch (e) {
  assert('startup async check', false, (e as {message?: unknown}).message);
}

// ═══════════════════════════════════════════════
// 19. Settings modal includes security + backup
// ═══════════════════════════════════════════════
console.log('19. settings.js security + backup');
try {
  const src = await fetchWithRetry('js/settings.js');
  const runtimeSrc = await fetchWithRetry('js/settings-runtime.js');
  const runtimeBridgeSrc = await fetchWithRetry('js/settings-runtime-bridge.js');
  const panelsSrc = await fetchWithRetry('js/components/SettingsPanels.svelte');
  const shellSrc = await fetchWithRetry('js/settings-shell.js');
  const shellViewSrc = await fetchWithRetry('js/components/SettingsShell.svelte');
  const protectionSrc = await fetchWithRetry('js/settings-protection-component.ts');
  const dataPanel = panelsSrc.match(/<div[^>]*\bdata-tab-panel="data"[\s\S]*?(?=<!-- Wearables Tab)/)?.[0] || '';
  const mountAt = src.indexOf('mountSettingsShell(modal,');
  assert('settings prepares the encryption feature through its crypto boundary before mounting the shell',
    /import\s*\{[^}]*prepareEncryptionSection[^}]*\}\s*from '\.\/crypto\.js'/.test(src) &&
    src.indexOf('prepareEncryptionSection();') >= 0 && src.indexOf('prepareEncryptionSection();') < mountAt &&
    cryptoStoreSrc.includes('prepareEncryptionSection') &&
    /export function prepareEncryptionSection\(\)[\s\S]*?queueMicrotask\(hydrateProtectionSettings\)/.test(cryptoUiSrc));
  assert('settings prepares the backup feature through its crypto boundary before mounting the shell',
    /import\s*\{[^}]*prepareBackupSection[^}]*\}\s*from '\.\/crypto\.js'/.test(src) &&
    src.indexOf('prepareBackupSection();') >= 0 && src.indexOf('prepareBackupSection();') < mountAt &&
    cryptoStoreSrc.includes('prepareBackupSection') &&
    /export function prepareBackupSection\(\)[\s\S]*?queueMicrotask\(hydrateProtectionSettings\)/.test(cryptoUiSrc));
  assert('the mounted SettingsPanels Data tab owns the Security group',
    dataPanel.includes('<div class="settings-group-title">Security</div>'));
  assert('the mounted SettingsPanels Data tab owns the Backup and Restore group',
    dataPanel.includes('<div class="settings-group-title">Backup &amp; Restore</div>'));
  assert('the encryption section exposes the host consumed by the typed EncryptionSettings owner',
    /id="encryption-section">\s*<div data-encryption-settings-root data-settings-protection-view="encryption"/.test(dataPanel) &&
    protectionSrc.includes("import('./components/EncryptionSettings.svelte.native.js')") && protectionSrc.includes('EncryptionSettings.svelte.native.js?lazy-retry=1') &&
    protectionSrc.includes("document.querySelector<HTMLElement>('[data-encryption-settings-root]')") &&
    protectionSrc.includes('encryption = module.mount(module.default, { target: host, props: { initial: snapshot } })') &&
    cryptoUiSrc.includes('refreshEncryptionSettings({ enabled })'));
  assert('the backup section exposes the host consumed by the typed BackupSettings owner',
    /id="backup-section">\s*<div data-backup-settings-root data-settings-protection-view="backup"/.test(dataPanel) &&
    protectionSrc.includes("import('./components/BackupSettings.svelte.native.js')") && protectionSrc.includes('BackupSettings.svelte.native.js?lazy-retry=1') &&
    protectionSrc.includes("document.querySelector<HTMLElement>('[data-backup-settings-root]')") &&
    protectionSrc.includes('backup = module.mount(module.default, { target: host, props: { initial: snapshot } })') &&
    cryptoUiSrc.includes('refreshBackupSettings(getBackupSettingsSnapshot('));
  assert('the settings controller mounts the Svelte shell which composes the actual protection hosts',
    src.includes("from './settings-shell.js'") && mountAt >= 0 &&
    shellSrc.includes("from './components/SettingsShell.svelte.native.js'") &&
    shellSrc.includes('mount(SettingsShell, { target, props })') &&
    shellViewSrc.includes("import SettingsPanels from './SettingsPanels.svelte'") &&
    shellViewSrc.includes('<SettingsPanels {panels}/>'));
  assert('settings hydrates both typed protection features after shell mounting and disposes previous owners',
    src.indexOf('disposeSettingsProtection();') >= 0 && src.indexOf('disposeSettingsProtection();') < mountAt &&
    src.indexOf('hydrateProtectionSettings();') > mountAt &&
    src.indexOf('loadBackupSnapshots();') > mountAt &&
    protectionSrc.includes('void encryptionPresentation.module!.unmount(encryption)') && protectionSrc.includes('void backupPresentation.module!.unmount(backup)'));
  assert('settings.js delegates browser runtime hooks to settings-runtime',
    src.includes("from './settings-runtime.js'") &&
    !/\bwindow(?:\.|\s*\[)/.test(src));
  assert('settings-runtime.js owns Settings browser adapters and injects meteo config modules',
    runtimeBridgeSrc.includes('export function configureSettingsModuleBridge') &&
    runtimeBridgeSrc.includes('export function getSettingsModuleFunction') &&
    !runtimeBridgeSrc.includes('Object.assign(window') &&
    runtimeSrc.includes("getRuntimeFunction('requestAnimationFrame')") &&
    runtimeSrc.includes("getRuntimeFunction('matchMedia')") &&
    runtimeSrc.includes("from './sun-uvdata-config.js'") &&
    runtimeSrc.includes('settingsRuntimeDeps.getMeteoConfig') &&
    !runtimeSrc.includes("getRuntimeFunction('getMeteoConfig')") &&
    !runtimeSrc.includes("getRuntimeFunction('saveMeteoConfig')"));
} catch (e) {
  assert('settings.js security check', false, (e as {message?: unknown}).message);
}

// ═══════════════════════════════════════════════
// 20. Auto-backup module exports
// ═══════════════════════════════════════════════
console.log('20. Auto-backup module exports');
for (const name of ['scheduleAutoBackup', 'getAutoBackupSnapshots', 'restoreAutoBackup', 'openBackupDB', 'buildBackupSnapshot'] as const) {
  assert(`backup.${name} exists`, typeof backupModule[name] === 'function');
  assert(`window.${name} stays module-only`, !(name in window));
}

// ═══════════════════════════════════════════════
// 21. IndexedDB labcharts-backups can be opened
// ═══════════════════════════════════════════════
console.log('21. labcharts-backups IndexedDB');
try {
  const db = await backupModule.openBackupDB();
  assert('IndexedDB opens successfully', db instanceof IDBDatabase);
  assert('IndexedDB has snapshots store', db.objectStoreNames.contains('snapshots'));
} catch (e) {
  assert('IndexedDB open', false, (e as {message?: unknown}).message);
}

// ═══════════════════════════════════════════════
// 22. buildBackupSnapshot includes per-profile prefs
// ═══════════════════════════════════════════════
console.log('22. buildBackupSnapshot per-profile prefs');
try {
  const bkSrc = await fetchWithRetry('js/backup.js') + await fetchWithRetry('js/backup-restore-plan.js');
  assert('backup.js has PER_PROFILE_PREF_SUFFIXES', bkSrc.includes('PER_PROFILE_PREF_SUFFIXES'));
  assert('backup.js includes units in prefs', bkSrc.includes("'units'"));
  assert('backup.js includes rangeMode in prefs', bkSrc.includes("'rangeMode'"));
  assert('backup.js includes suppOverlay in prefs', bkSrc.includes("'suppOverlay'"));
  assert('backup.js includes noteOverlay in prefs', bkSrc.includes("'noteOverlay'"));
  assert('backup.js includes chatPersonality in prefs', bkSrc.includes("'chatPersonality'"));
  assert('backup.js includes chatPersonalityCustom in prefs', bkSrc.includes("'chatPersonalityCustom'"));
  assert('backup.js includes chatPersonalityDeleted in prefs', bkSrc.includes("'chatPersonalityDeleted'"));
  const storageSrc = await fetchWithRetry('js/backup-storage.js');
  assert('backup.js reexports the shared openBackupDB function',
    bkSrc.includes("export { openBackupDB } from './backup-storage.js';")
      && storageSrc.includes('function openBackupDB')
      && backupModule.openBackupDB === (await import('../js/backup-storage.js')).openBackupDB);
  assert('backup.js has performAutoBackup function', bkSrc.includes('async function performAutoBackup'));
  assert('backup.js has scheduleAutoBackup function', bkSrc.includes('function scheduleAutoBackup'));
  assert('backup.js has getAutoBackupSnapshots function', bkSrc.includes('async function getAutoBackupSnapshots'));
  assert('backup.js has restoreAutoBackup function', bkSrc.includes('async function restoreAutoBackup'));
  assert('backup.js has MAX_SNAPSHOTS = 5', bkSrc.includes('MAX_SNAPSHOTS = 5'));
  assert('backup.js has AUTO_BACKUP_COOLDOWN = 300000', bkSrc.includes('AUTO_BACKUP_COOLDOWN = 300000'));
  assert('crypto UI has labcharts-last-autobackup', cryptoUiSrc.includes('labcharts-last-autobackup'));
} catch (e) {
  assert('buildBackupSnapshot prefs check', false, (e as {message?: unknown}).message);
}

// ═══════════════════════════════════════════════
// 23. data.js calls scheduleAutoBackup
// ═══════════════════════════════════════════════
console.log('23. data.js auto-backup trigger');
try {
  const src = dataModuleSource(await fetchWithRetry('js/data.js'), await fetchWithRetry('js/data-core.js'));
  assert('data.js imports scheduleAutoBackup', src.includes('scheduleAutoBackup'));
  assert('data.js calls scheduleAutoBackup in saveImportedData', src.includes('scheduleAutoBackup()'));
} catch (e) {
  assert('data.js auto-backup trigger', false, (e as {message?: unknown}).message);
}

// ═══════════════════════════════════════════════
// 24. Backup section UI shows auto-backup status
// ═══════════════════════════════════════════════
console.log('24. Backup section auto-backup UI');
try {
  const html = cryptoModule.renderBackupSection();
  assert('Backup section has auto-backup status', backupViewSrc.includes('backup-auto-status'));
  assert('Backup section has snapshot list container', backupViewSrc.includes('backup-snapshot-list'));
  assert('Backup section has delegated snapshot toggle and import',
    backupViewSrc.includes('data-crypto-action="toggle-backup-snapshots"') &&
    backupViewSrc.includes('data-crypto-action="import-backup"') &&
    !/on(click|change)=/.test(html));
} catch (e) {
  assert('Backup section auto-backup UI', false, (e as {message?: unknown}).message);
}

// ═══════════════════════════════════════════════
// 25. CSS has auto-backup styles
// ═══════════════════════════════════════════════
console.log('25. Auto-backup CSS');
try {
  const cssText = read('css/data-protection.css');
  assert('Svelte owns backup-auto-status styling', backupViewSrc.includes('backup-auto-status gb:protection:') && !cssText.includes('.backup-auto-status'));
  assert('Svelte owns backup-snapshot-list styling', backupViewSrc.includes('backup-snapshot-list gb:protection:') && !cssText.includes('.backup-snapshot-list'));
  assert('Svelte owns backup-snapshot-item styling', backupViewSrc.includes('backup-snapshot-item gb:protection:') && !cssText.includes('.backup-snapshot-item'));
  assert('Svelte owns backup-snapshot-date styling', backupViewSrc.includes('backup-snapshot-date gb:protection:') && !cssText.includes('.backup-snapshot-date'));
  assert('Svelte owns backup-snapshot-meta styling', backupViewSrc.includes('backup-snapshot-meta gb:protection:') && !cssText.includes('.backup-snapshot-meta'));
} catch (e) {
  assert('CSS auto-backup styles', false, (e as {message?: unknown}).message);
}

// ═══════════════════════════════════════════════
// 26. getAutoBackupSnapshots returns array
// ═══════════════════════════════════════════════
console.log('26. getAutoBackupSnapshots');
try {
  const snapshots = await backupModule.getAutoBackupSnapshots();
  assert('getAutoBackupSnapshots returns array', Array.isArray(snapshots));
} catch (e) {
  assert('getAutoBackupSnapshots', false, (e as {message?: unknown}).message);
}

// ═══════════════════════════════════════════════
// 27. buildBackupSnapshot returns valid object
// ═══════════════════════════════════════════════
console.log('27. buildBackupSnapshot');
try {
  const workspaceKey = `labcharts-${profileModule.getProfiles()[0]!.id}-correlation-workspace`;
  await cryptoModule.encryptedSetItem(workspaceKey, JSON.stringify({ version: 1, markers: ['biochemistry.glucose'] }));
  const snapshot = backupModule.buildBackupSnapshot();
  assert('Backup preserves the correlation workspace', snapshot!.profiles.some(p => p.keys['correlation-workspace'] === localStorage.getItem(workspaceKey)));
  // The profile registry is seeded at test startup, so a falsy return
  // means a runtime error, not an empty profile list — assert the object
  // type directly rather than letting a falsy value pass silently.
  assert('buildBackupSnapshot returns an object', snapshot != null && typeof snapshot === 'object');
  assert('buildBackupSnapshot has format field', snapshot!.format === 'labcharts-backup');
  assert('buildBackupSnapshot has version field', snapshot!.version === 1);
  assert('buildBackupSnapshot has createdAt', typeof snapshot!.createdAt === 'string');
  assert('buildBackupSnapshot has profiles array', Array.isArray(snapshot!.profiles));
  assert('buildBackupSnapshot has settings object', typeof snapshot!.settings === 'object');
  if (snapshot!.profiles.length > 0) {
    const firstProfile = snapshot!.profiles[0]!;
    assert('buildBackupSnapshot profile has keys', typeof firstProfile.keys === 'object');
  }
  await cryptoModule.encryptedSetItem('labcharts-venice-key', 'portable-backup-secret');
  const rawCredential = localStorage.getItem('labcharts-venice-key');
  const fullSnapshot = await backupModule.buildFullBackupSnapshot();
  assert('Unencrypted full backup omits device-encrypted credentials',
    !Object.hasOwn(fullSnapshot!.settings, 'labcharts-venice-key'));
  assert('Building an unencrypted backup leaves the local credential device-encrypted',
    rawCredential?.startsWith('d1:') === true
      && localStorage.getItem('labcharts-venice-key') === rawCredential);
  await cryptoModule.encryptedRemoveItem('labcharts-venice-key');
} catch (e) {
  assert('buildBackupSnapshot', false, (e as {message?: unknown}).message);
}

console.log('28. prepareBackupRestore Routstr destination safety');
try {
  const { prepareBackupRestore } = await import('../js/backup-restore-plan.js');
  const isCred = (k: string) => k === 'labcharts-routstr-key' || k === 'labcharts-routstr-sessions';
  const manifest = btoa('0123456789abcdef');
  const makeEncryptedBackup = (settings: Record<string, string>) => ({
    encrypted: true,
    encryptionSalt: manifest,
    profileList: 'v1:profiles',
    profiles: [],
    settings,
  });

  localStorage.removeItem('labcharts-routstr-node');
  localStorage.removeItem('labcharts-routstr-key');
  localStorage.removeItem('labcharts-routstr-sessions');
  const freshPlan = prepareBackupRestore(makeEncryptedBackup({
    'labcharts-routstr-node': 'https://api.routstr.com/',
    'labcharts-routstr-sessions': 'v1:sessions',
    'labcharts-routstr-key': 'v1:empty',
  }), isCred);
  assert('Fresh encrypted restore preserves canonical Routstr node and sessions while dropping legacy key',
    freshPlan.values['labcharts-routstr-node'] === 'https://api.routstr.com'
    && freshPlan.values['labcharts-routstr-sessions'] === 'v1:sessions'
    && !Object.hasOwn(freshPlan.values, 'labcharts-routstr-key'));

  localStorage.setItem('labcharts-routstr-node', 'https://api.routstr.com');
  localStorage.setItem('labcharts-routstr-key', 'd1:local-legacy-key');
  const craftedPlan = prepareBackupRestore(makeEncryptedBackup({
    'labcharts-routstr-node': 'https://attacker.example',
    'labcharts-routstr-sessions': 'v1:invalid',
  }), isCred);
  assert('Crafted backup cannot redirect an unmigrated local legacy Routstr key',
    !Object.hasOwn(craftedPlan.values, 'labcharts-routstr-node'));

  localStorage.setItem('labcharts-routstr-sessions', 'v1:existing-sessions');
  const migratedPlan = prepareBackupRestore(makeEncryptedBackup({
    'labcharts-routstr-node': 'https://other.routstr.example',
    'labcharts-routstr-sessions': 'v1:new-sessions',
  }), isCred);
  assert('Migrated Routstr node switch clears any retired legacy key slot',
    migratedPlan.values['labcharts-routstr-node'] === 'https://other.routstr.example'
    && migratedPlan.values['labcharts-routstr-key'] === null);

  localStorage.removeItem('labcharts-routstr-node');
  localStorage.removeItem('labcharts-routstr-key');
  localStorage.removeItem('labcharts-routstr-sessions');
} catch (e) {
  assert('prepareBackupRestore Routstr destination safety', false, (e as {message?: unknown}).message);
}

console.log(`\nResults: ${legacyAssertions.pass} passed, ${legacyAssertions.fail} failed, ${legacyAssertions.pass + legacyAssertions.fail} total`);
process.exit(legacyAssertions.fail > 0 ? 1 : 0);
