// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import {
  installCashuStub,
  loadWallet,
  proof,
  readIdbMeta,
  seedExistingUserCashuState,
  jsonResponse,
} from './helpers/cashu-wallet.js';
import type { CashuStubGlobal } from './helpers/cashu-wallet.js';
import { makeTestInvoice, LNURL_METADATA } from './fixtures/lightning-invoices.js';
import { configureApiProviderStorageRuntimeDeps } from '../js/api-provider-storage-runtime.js';
import {
  encryptedSetCredentialItem,
  encryptedGetItem,
  decryptKeyCache,
  isSensitiveKey,
  isCredentialKey,
  _setTestSessionKey,
} from '../js/crypto.js';
import { clearKeyCache, getCachedKey } from '../js/crypto-key-cache.js';
import {
  getPpqCreditId,
  getPpqKey,
  savePpqCreditId,
  savePpqKey,
} from '../js/api-provider-storage.js';
import {
  createPpqAccount,
  getPpqBalance,
  createPpqTopup,
  checkPpqTopupStatus,
  fetchPpqModels,
  validatePpqKey,
} from '../js/api-ppq.js';
import { applyAISettings } from '../js/sync-apply.js';
import { collectAISettings } from '../js/sync-payload-collectors.js';
import { configureSyncRuntimeCallbacks } from '../js/sync-runtime.js';
import {
  buildClearedRoutstrSessionsTombstone,
  encodeMergedRoutstrSessions,
  getArchivedRoutstrSessionKeys,
  getRoutstrSessionKey,
  parseRoutstrSessions,
  ROUTSTR_SESSIONS_KEY,
  saveRoutstrSessionKey,
} from '../js/routstr-session.js';
import { setSelectedNodeUrl, clearNodeCache } from '../js/nostr-discovery.js';
import { _pendingReceiveAmount } from '../js/cashu-wallet-funding-accounting.js';
import { createWalletFundingController } from '../js/wallet-funding-controller.js';
import {
  disposeWalletFunding,
  getWalletFundingView,
  mountWalletFunding,
} from '../js/wallet-funding-component.js';
import { createPpqAccountController } from '../js/ppq-account-controller.js';
import { disposePpqSettings, mountPpqSettings } from '../js/ppq-settings-component.js';
import type { PpqSettingsSnapshot } from '../js/ppq-settings-contract.js';

type AuditWallet = Pick<
  typeof import('../js/cashu-wallet.js'),
  | 'createFundingInvoice'
  | 'depositTokenToNode'
  | 'getFeeBalance'
  | 'getMintUrl'
  | 'getWalletBalance'
  | 'receiveToken'
  | 'recoverPendingDeposit'
  | 'recoverPendingWalletOperation'
  | 'recoverPendingWithdraw'
  | 'retryFeeAutoMelt'
  | 'setMintUrl'
  | 'withdrawToAddress'
>;

const MINT_A = 'https://mint-a.getbased.test/Bitcoin';
const MINT_B = 'https://mint-b.getbased.test/Bitcoin';
const NODE = 'https://node.getbased.test';
const realFetch = globalThis.fetch;

let stub: ReturnType<typeof installCashuStub>;
let previousSyncRuntimeCallbacks: ReturnType<typeof configureSyncRuntimeCallbacks>;

function lnurlFetch(invoiceForAmount: (amountSats: number) => string) {
  return vi.fn(async (url: unknown) => {
    const href = String(url);
    if (href.includes('/.well-known/')) {
      return jsonResponse({
        tag: 'payRequest',
        metadata: LNURL_METADATA,
        callback: 'https://lnurl.getbased.test/pay',
        minSendable: 1000,
        maxSendable: 25_000_000,
      });
    }
    const parsed = new URL(href);
    const amountSats = Math.round(Number(parsed.searchParams.get('amount')) / 1000);
    return jsonResponse({ pr: invoiceForAmount(amountSats) });
  });
}

beforeEach(() => {
  previousSyncRuntimeCallbacks = configureSyncRuntimeCallbacks({ refreshRoutstrBalance: () => false });
  localStorage.clear();
  sessionStorage.clear();
  clearKeyCache();
  clearNodeCache();
  setSelectedNodeUrl(NODE);
  globalThis.indexedDB = new IDBFactory();
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: (_name: string, optsOrCb: unknown, maybeCb?: () => unknown) =>
        Promise.resolve((typeof optsOrCb === 'function' ? optsOrCb : maybeCb)!()),
    },
  });
  configureApiProviderStorageRuntimeDeps({ encryptedSetItem: encryptedSetCredentialItem });
  stub = installCashuStub();
  globalThis.fetch = vi.fn(async () => {
    throw new Error('Unexpected network request');
  });
});

afterEach(async () => {
  configureSyncRuntimeCallbacks(previousSyncRuntimeCallbacks);
  disposeWalletFunding();
  disposePpqSettings();
  document.body.replaceChildren();
  (window as Window & { __WEARABLES_TEST?: boolean }).__WEARABLES_TEST = true;
  await _setTestSessionKey(null);
  delete (window as Window & { __WEARABLES_TEST?: boolean }).__WEARABLES_TEST;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  globalThis.fetch = realFetch;
});

describe('Tier 3.1a Audit: Cashu Wallet, Routstr & PPQ Billing', () => {
  // P1 #1
  it('saves token mint on external Routstr top-up and reconciles cross-mint pendingDeposit against token mint', async () => {
    const wallet = await loadWallet() as AuditWallet;
    await wallet.setMintUrl(MINT_A);
    await saveRoutstrSessionKey('sk-existing-session', NODE);

    const sdk = (globalThis as CashuStubGlobal).cashuts;
    const externalProof = proof('ext-mint-b-1', 50);
    const externalToken = sdk.getEncodedToken({ mint: MINT_B, proofs: [externalProof] });

    globalThis.fetch = vi.fn(async (url: unknown) => {
      if (String(url).endsWith('/v1/balance/info')) {
        return jsonResponse({ api_key: 'sk-existing-session', balance: 1000 });
      }
      throw new Error('topup response lost');
    });

    await expect(wallet.depositTokenToNode(NODE, externalToken, 'sk-existing-session')).rejects.toThrow('topup response lost');
    const saved = await readIdbMeta('pendingDeposit') as { mint?: string; submitted?: boolean; existingKey?: string };
    expect(saved.mint).toBe(MINT_B);
    expect(saved.submitted).toBe(true);
    expect(saved.existingKey).toBe('sk-existing-session');

    // Mark external proof spent at MINT_B and verify reconciliation queries MINT_B, not MINT_A
    stub.spent.add(externalProof.secret);
    const checkedMints: string[] = [];
    const origGroup = sdk.Wallet.prototype.groupProofsByState;
    vi.spyOn(sdk.Wallet.prototype, 'groupProofsByState').mockImplementation(async function (this: { url: string }, proofs) {
      checkedMints.push(this.url);
      return origGroup.call(this as never, proofs);
    });

    expect(await wallet.recoverPendingDeposit()).toBeNull();
    expect(checkedMints).toEqual([MINT_B]);
    expect(await readIdbMeta('pendingDeposit')).toBeNull();
  });

  it('reconciles pre-existing pendingDeposit lacking mint field by extracting token mint', async () => {
    const wallet = await loadWallet() as AuditWallet;
    await wallet.setMintUrl(MINT_A);
    const store = await import('../js/cashu-wallet-store.js');
    const sdk = (globalThis as CashuStubGlobal).cashuts;
    const legacyProof = proof('legacy-ext-mint-b', 40);
    const externalToken = sdk.getEncodedToken({ mint: MINT_B, proofs: [legacyProof] });

    // Pre-existing record without `mint`
    await store._setMeta('pendingDeposit', {
      nodeUrl: NODE,
      token: externalToken,
      recoveryToken: externalToken,
      localCommit: true,
      existingKey: 'sk-existing-session',
      submitted: true,
      createdAt: Date.now(),
    });
    stub.spent.add(legacyProof.secret);

    const checkedMints: string[] = [];
    const origGroup = sdk.Wallet.prototype.groupProofsByState;
    vi.spyOn(sdk.Wallet.prototype, 'groupProofsByState').mockImplementation(async function (this: { url: string }, proofs) {
      checkedMints.push(this.url);
      return origGroup.call(this as never, proofs);
    });

    expect(await wallet.recoverPendingDeposit()).toBeNull();
    expect(checkedMints).toEqual([MINT_B]);
    expect(await readIdbMeta('pendingDeposit')).toBeNull();
  });

  // P1 #2
  it('migrateCashuWalletStorage("encrypted") preserves legacy numeric pendingQuote quote ID and configured mint', async () => {
    await seedExistingUserCashuState({
      mintUrl: MINT_B,
      pendingQuote: { quote: 'legacy-quote-42', amount: 750 },
    });

    (window as Window & { __WEARABLES_TEST?: boolean }).__WEARABLES_TEST = true;
    await _setTestSessionKey('audit-passphrase-1234');
    localStorage.setItem('labcharts-encryption-enabled', 'true');

    const store = await import('../js/cashu-wallet-store.js');
    const { getCashuWalletStoreCryptoDeps } = await import('../js/crypto.js');
    const cryptoDeps = getCashuWalletStoreCryptoDeps();
    // jsdom's fake-indexeddb clones Uint8Array in the Node realm; bridge instanceof across realms in this jsdom suite.
    store.configureCashuWalletStoreCryptoDeps({
      ...cryptoDeps,
      isEncryptedObject: (v: unknown) =>
        Boolean(
          v &&
            typeof v === 'object' &&
            (v as { _enc?: unknown })._enc === 'v1' &&
            ArrayBuffer.isView((v as { iv?: unknown }).iv) &&
            ArrayBuffer.isView((v as { ct?: unknown }).ct),
        ),
    });

    const migrated = await store.migrateCashuWalletStorage('encrypted');
    expect(migrated).toBeGreaterThan(0);

    const entries = await store._getMetaEntries(store.PENDING_QUOTE_PREFIX);
    expect(entries).toHaveLength(1);
    const entry = entries[0]!;
    expect(entry.key.startsWith('pendingQuote:v2:')).toBe(true);
    expect(entry.value).toEqual({
      quote: 'legacy-quote-42',
      amount: 750,
      mint: MINT_B,
    });
    expect(store._pendingQuoteDetails(entry, MINT_A)).toEqual({
      quote: 'legacy-quote-42',
      amount: 750,
      mint: MINT_B,
    });
  });

  // P1 #3
  it('deletes unreferenced spent-elsewhere pendingReceive journal on recovery and unbricks the 25,000 sat safety cap', async () => {
    const wallet = await loadWallet() as AuditWallet;
    await wallet.setMintUrl(MINT_A);
    const store = await import('../js/cashu-wallet-store.js');
    const sdk = (globalThis as CashuStubGlobal).cashuts;

    const spentProof = proof('already-spent-25k', 25_000);
    const spentToken = sdk.getEncodedToken({ mint: MINT_A, proofs: [spentProof] });
    stub.receiveProofs = [proof('rx-25k', 25_000)];
    vi.spyOn(sdk.Wallet.prototype, 'completeSwap').mockRejectedValueOnce(new Error('Token already spent'));

    await expect(wallet.receiveToken(spentToken)).rejects.toThrow('Token already spent');
    expect(await store._getMetaEntries('pendingReceive:')).toHaveLength(1);
    // Before recovery verifies spent state, cap is conservatively reserved
    await expect(wallet.createFundingInvoice(1000)).rejects.toThrow('safety cap');

    // Mint reports all inputs are SPENT and 0 restore signatures
    stub.spent.add(spentProof.secret);
    const recovery = await wallet.recoverPendingWalletOperation();
    expect(recovery).toMatchObject({ recovered: 0, pending: false });
    expect(await store._getMetaEntries('pendingReceive:')).toHaveLength(0);

    // Safety cap is now unbricked
    await expect(wallet.createFundingInvoice(1000)).resolves.toMatchObject({ amount: 1000, mint: MINT_A });
  });

  it('marks referenced spent-elsewhere pendingReceive journal without counting against cap and rejects retry', async () => {
    const wallet = await loadWallet() as AuditWallet;
    await wallet.setMintUrl(MINT_A);
    const store = await import('../js/cashu-wallet-store.js');
    const sdk = (globalThis as CashuStubGlobal).cashuts;

    const spentProof = proof('spent-refund-25k', 25_000);
    const spentToken = sdk.getEncodedToken({ mint: MINT_A, proofs: [spentProof] });
    await store._setMeta('pendingNodeRefund', {
      nodeUrl: NODE,
      key: 'sk-refund-owner',
      createdAt: Date.now(),
      token: spentToken,
    });
    stub.receiveProofs = [proof('rx-ref-25k', 25_000)];
    vi.spyOn(sdk.Wallet.prototype, 'completeSwap').mockRejectedValueOnce(new Error('Token already spent'));

    await expect(wallet.receiveToken(spentToken)).rejects.toThrow('Token already spent');
    stub.spent.add(spentProof.secret);

    const recovery = await wallet.recoverPendingWalletOperation();
    expect(recovery).toMatchObject({ recovered: 0, pending: false });

    const [entry] = await store._getMetaEntries<{ spentElsewhere?: boolean }>('pendingReceive:');
    expect(entry?.value?.spentElsewhere).toBe(true);
    expect(_pendingReceiveAmount(entry?.value, 25_000)).toBe(0);

    // Cap is freed even while audit journal is retained
    await expect(wallet.createFundingInvoice(1000)).resolves.toMatchObject({ amount: 1000 });
    // Re-pasting the spent token rejects cleanly instead of silently succeeding
    await expect(wallet.receiveToken(spentToken)).rejects.toThrow('already been spent');
  });

  // P1 #4
  it('encrypts labcharts-ppq-credit-id in storage, key cache, sync-apply, and awaits it in account controller', async () => {
    expect(isSensitiveKey('labcharts-ppq-credit-id')).toBe(true);
    expect(isCredentialKey('labcharts-ppq-credit-id')).toBe(true);

    // Device-protected mode (passphrase encryption off)
    await savePpqCreditId('credit-device-secret');
    const rawDevice = localStorage.getItem('labcharts-ppq-credit-id');
    expect(rawDevice).toBeTruthy();
    expect(rawDevice).not.toContain('credit-device-secret');
    expect(rawDevice?.startsWith('d1:')).toBe(true);
    expect(getPpqCreditId()).toBe('credit-device-secret');

    clearKeyCache();
    expect(getPpqCreditId()).toBe('');
    await decryptKeyCache();
    expect(getPpqCreditId()).toBe('credit-device-secret');

    // Passphrase-encrypted mode + sync-apply
    (window as Window & { __WEARABLES_TEST?: boolean }).__WEARABLES_TEST = true;
    await _setTestSessionKey('ppq-passphrase-1234');
    localStorage.setItem('labcharts-encryption-enabled', 'true');

    await applyAISettings({ 'labcharts-ppq-credit-id': 'credit-synced-secret' }, { preferRemote: true });
    const rawSynced = localStorage.getItem('labcharts-ppq-credit-id');
    expect(rawSynced?.startsWith('v1:')).toBe(true);
    expect(rawSynced).not.toContain('credit-synced-secret');
    expect(getPpqCreditId()).toBe('credit-synced-secret');
    expect(await encryptedGetItem('labcharts-ppq-credit-id')).toBe('credit-synced-secret');

    // Account controller awaits async saveCreditId and surfaces failure as unpersisted
    const host = document.createElement('div');
    document.body.append(host);
    let key = '';
    let creditId = '';
    const snapshot = (): PpqSettingsSnapshot => ({
      connected: !!key,
      mode: { enabled: false, available: false, active: false },
      models: { selectedModel: 'a', modelDisplay: 'A', groups: [], pricing: { text: '', tone: 'secondary' } },
    });
    const view = mountPpqSettings(host, snapshot());
    const controller = createPpqAccountController({
      view: () => view.isCurrent() ? view : null,
      provider: () => 'ppq',
      key: () => key,
      creditId: () => creditId,
      busy: () => false,
      create: async () => ({ api_key: 'sk-created', credit_id: 'cred-created' }),
      saveKey: async next => { key = next; },
      saveCreditId: async () => { throw new Error('encrypted write failed'); },
      loadModels: vi.fn(async () => {}),
      activate: vi.fn(async () => true),
      snapshot,
    });
    await controller.create();
    expect(host.textContent).toContain('Copy the displayed recovery details before closing');
  });

  // P1 #5
  it('clearAllData() clears Routstr sessions, PPQ credentials, and Cashu backup-pending flag and evicts key cache', async () => {
    await saveRoutstrSessionKey('sk-routstr-live', NODE);
    await savePpqKey('sk-ppq-live');
    await savePpqCreditId('cred-ppq-live');
    localStorage.setItem('labcharts-cashu-wallet-backup-pending', 'true');
    localStorage.setItem('labcharts-cashu-wallet-mint', MINT_A);
    localStorage.setItem('labcharts-routstr-node', NODE);
    localStorage.setItem('labcharts-routstr-session-updated-at', String(Date.now()));
    localStorage.setItem('labcharts-profiles', JSON.stringify([{ id: 'default', name: 'Profile 1' }]));
    localStorage.setItem('labcharts-active-profile', 'default');

    // Stub confirm dialog DOM click
    const exportMod = await import('../js/export.js');
    const clearPromise = exportMod.clearAllData();
    await vi.waitFor(() => {
      const ok = document.getElementById('confirm-ok');
      expect(ok).not.toBeNull();
      ok!.click();
    });
    await clearPromise;

    expect(localStorage.getItem('labcharts-routstr-sessions')).toBeNull();
    expect(localStorage.getItem('labcharts-routstr-session-updated-at')).toBeNull();
    expect(localStorage.getItem('labcharts-cashu-wallet-backup-pending')).toBeNull();
    expect(localStorage.getItem('labcharts-ppq-key')).toBeNull();
    expect(localStorage.getItem('labcharts-ppq-credit-id')).toBeNull();
    expect(localStorage.getItem('labcharts-cashu-wallet-mint')).toBeNull();
    expect(localStorage.getItem('labcharts-routstr-node')).toBeNull();
    expect(getCachedKey('labcharts-routstr-sessions')).toBeNull();
    expect(getCachedKey('labcharts-ppq-key')).toBeNull();
    expect(getCachedKey('labcharts-ppq-credit-id')).toBeNull();
    expect(getRoutstrSessionKey(NODE)).toBe('');
    expect(getPpqKey()).toBe('');
    expect(getPpqCreditId()).toBe('');
  });

  it('clearAllData() with sync enabled bumps the Routstr clock and propagates erasure of active and archived sessions across peers', async () => {
    const OTHER_NODE = 'https://other-node.test';
    await saveRoutstrSessionKey('sk-old-active', NODE);
    await saveRoutstrSessionKey('sk-new-active', NODE, 'sk-old-active', true);
    const localClock = Number(localStorage.getItem('labcharts-routstr-session-updated-at') || 0);
    const tombstone = buildClearedRoutstrSessionsTombstone(
      await encryptedGetItem(ROUTSTR_SESSIONS_KEY),
      NODE,
      localClock,
    );
    expect(tombstone.clearedAt).toBeGreaterThan(localClock);

    // Peer B has active + archived sessions on NODE AND an extra node unknown to Peer A.
    const peerBRaw = JSON.stringify({
      version: 1,
      sessions: {
        [NODE]: { key: 'sk-new-active', updatedAt: localClock, archivedKeys: ['sk-old-active'] },
        [OTHER_NODE]: { key: 'sk-peer-only', updatedAt: localClock, archivedKeys: ['sk-peer-archived'] },
      },
    });
    const mergedAfterClear = encodeMergedRoutstrSessions(peerBRaw, NODE, tombstone.value, null, localClock, tombstone.clearedAt);
    const parsedAfterClear = parseRoutstrSessions(mergedAfterClear, NODE);
    expect(parsedAfterClear[NODE]).toEqual({ key: '', updatedAt: tombstone.clearedAt });
    expect(parsedAfterClear[OTHER_NODE]).toEqual({ key: '', updatedAt: tombstone.clearedAt });

    // Apply via applyAISettings on Peer B: clock-gated Routstr tombstones win and erase active + archived keys.
    await encryptedSetCredentialItem(ROUTSTR_SESSIONS_KEY, peerBRaw);
    localStorage.setItem('labcharts-routstr-session-updated-at', String(localClock));
    await applyAISettings({
      [ROUTSTR_SESSIONS_KEY]: tombstone.value,
      'labcharts-routstr-key': null,
      'labcharts-routstr-session-updated-at': String(tombstone.clearedAt),
    });
    expect(getRoutstrSessionKey(NODE)).toBe('');
    expect(getArchivedRoutstrSessionKeys(NODE)).toEqual([]);
    expect(getRoutstrSessionKey(OTHER_NODE)).toBe('');
    expect(getArchivedRoutstrSessionKeys(OTHER_NODE)).toEqual([]);

    // A genuinely newer post-clear session still wins over clearedAt without resurrecting pre-clear archives.
    const postClearTs = tombstone.clearedAt + 50;
    const postClearRaw = JSON.stringify({
      version: 1,
      sessions: { [NODE]: { key: 'sk-fresh-post-clear', updatedAt: postClearTs } },
    });
    const mergedPostClear = encodeMergedRoutstrSessions(mergedAfterClear, NODE, postClearRaw, NODE, tombstone.clearedAt, postClearTs);
    expect(parseRoutstrSessions(mergedPostClear, NODE)[NODE]).toEqual({ key: 'sk-fresh-post-clear', updatedAt: postClearTs });

    // Offline clear-all with sync enabled must also lock PPQ tombstones via markAISettingsLocal() so a relay pull cannot resurrect PPQ credentials.
    await savePpqKey('sk-ppq-cleared');
    await savePpqCreditId('cred-ppq-cleared');
    localStorage.setItem('labcharts-sync-enabled', 'true');
    localStorage.setItem('labcharts-profiles', JSON.stringify([{ id: 'default', name: 'Profile 1' }]));
    localStorage.setItem('labcharts-active-profile', 'default');
    const syncMod = await import('../js/sync.js');
    const syncEnabledSpy = vi.spyOn(syncMod, 'isSyncEnabled').mockReturnValue(true);
    const syncNowSpy = vi.spyOn(syncMod, 'syncNow').mockResolvedValue({ ok: false, reason: 'offline' } as unknown as Awaited<ReturnType<typeof syncMod.syncNow>>);
    try {
      const exportMod = await import('../js/export.js');
      const clearPromise = exportMod.clearAllData();
      await vi.waitFor(() => {
        const ok = document.getElementById('confirm-ok');
        expect(ok).not.toBeNull();
        ok!.click();
      });
      await clearPromise;
    } finally {
      syncEnabledSpy.mockRestore();
      syncNowSpy.mockRestore();
    }
    expect(Number(sessionStorage.getItem('labcharts-ai-settings-local-lock-until') || 0)).toBeGreaterThan(Date.now());
    await applyAISettings({
      'labcharts-ppq-key': 'sk-ppq-resurrected',
      'labcharts-ppq-credit-id': 'cred-ppq-resurrected',
    });
    expect(getPpqKey()).toBe('');
    expect(getPpqCreditId()).toBe('');
  });

  // P2 #6 & P2 #7
  it('handleSavePpqKey clears stale credit ID on key replacement and handleRemovePpqKey writes sync tombstones', async () => {
    const panels = await import('../js/provider-ppq-panels.js');
    const { buildPpqSettingsSnapshot } = await import('../js/ppq-settings-view.js');
    localStorage.setItem('labcharts-ai-provider', 'ppq');
    await savePpqKey('sk-ppq-old');
    await savePpqCreditId('cred-old');

    const host = document.createElement('div');
    document.body.append(host);
    const view = mountPpqSettings(host, buildPpqSettingsSnapshot());
    panels.configurePpqPanels({
      requestProviderActivation: async () => true,
      returnToChatIfOnboarding: () => {},
    });

    const balanceBodies: string[] = [];
    globalThis.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
      const href = String(url);
      if (href.includes('/v1/models')) {
        return jsonResponse({
          data: [{ id: 'claude-sonnet-4.6', name: 'Claude', pricing: { prompt: '0.000003', completion: '0.000015' } }],
        });
      }
      if (href.includes('/credits/balance')) {
        balanceBodies.push(String(init?.body || ''));
        return jsonResponse({ balance: 5.0 });
      }
      throw new Error('Unexpected fetch: ' + href);
    });

    // Replace with a DIFFERENT key -> stale credit ID must be cleared
    view.setStoredKey('sk-ppq-new');
    await panels.handleSavePpqKey();
    expect(getPpqKey()).toBe('sk-ppq-new');
    expect(getPpqCreditId()).toBe('');
    await vi.waitFor(() => expect(balanceBodies.length).toBeGreaterThan(0));
    expect(balanceBodies[0]).toBe('{}');

    // Re-saving SAME key preserves its credit ID
    await savePpqCreditId('cred-new');
    view.setStoredKey('sk-ppq-new');
    await panels.handleSavePpqKey();
    expect(getPpqCreditId()).toBe('cred-new');

    // P2 #7: handleRemovePpqKey writes sync deletion tombstones + dispatches local change event
    localStorage.setItem('labcharts-ppq-models', JSON.stringify([{ id: 'claude-sonnet-4.6' }]));
    localStorage.setItem('labcharts-ppq-private-models', JSON.stringify([{ id: 'private/glm-5-2' }]));
    localStorage.setItem('labcharts-ppq-pricing', JSON.stringify({ 'claude-sonnet-4.6': { input: 3, output: 15 } }));
    const localChanged = vi.fn();
    globalThis.addEventListener('labcharts-ai-settings-local-changed', localChanged);
    try {
      const removePromise = panels.handleRemovePpqKey();
      await vi.waitFor(() => {
        const ok = document.getElementById('confirm-ok');
        expect(ok).not.toBeNull();
        ok!.click();
      });
      await removePromise;
    } finally {
      globalThis.removeEventListener('labcharts-ai-settings-local-changed', localChanged);
    }

    expect(getPpqKey()).toBe('');
    expect(getPpqCreditId()).toBe('');
    expect(localStorage.getItem('labcharts-ppq-key')).not.toBeNull();
    expect(localStorage.getItem('labcharts-ppq-credit-id')).not.toBeNull();
    const collected = await collectAISettings();
    expect(collected['labcharts-ppq-key']).toBeNull();
    expect(collected['labcharts-ppq-credit-id']).toBeNull();
    expect(localChanged).toHaveBeenCalled();
    expect(localStorage.getItem('labcharts-ppq-models')).toBeNull();
    expect(localStorage.getItem('labcharts-ppq-private-models')).toBeNull();
    expect(localStorage.getItem('labcharts-ppq-pricing')).toBeNull();
  });

  it('handleSavePpqKey keeps key and credit ID consistent on partial write failure and clears stale credit ID on retry', async () => {
    const panels = await import('../js/provider-ppq-panels.js');
    const { buildPpqSettingsSnapshot } = await import('../js/ppq-settings-view.js');
    localStorage.setItem('labcharts-ai-provider', 'ppq');
    await savePpqKey('sk-ppq-account-a');
    await savePpqCreditId('cred-account-a');

    const host = document.createElement('div');
    document.body.append(host);
    const view = mountPpqSettings(host, buildPpqSettingsSnapshot());
    panels.configurePpqPanels({
      requestProviderActivation: async () => true,
      returnToChatIfOnboarding: () => {},
    });
    globalThis.fetch = vi.fn(async (url: unknown) => {
      const href = String(url);
      if (href.includes('/v1/models')) return jsonResponse({ data: [{ id: 'claude-sonnet-4.6', name: 'Claude' }] });
      if (href.includes('/credits/balance')) return jsonResponse({ balance: 1.0 });
      throw new Error('Unexpected fetch: ' + href);
    });

    // Fail clearing credit ID on attempt 1: old key + old credit ID must remain intact, and retry must succeed cleanly.
    let failCreditClearOnce = true;
    const prevDeps = configureApiProviderStorageRuntimeDeps({
      encryptedSetItem: async (k, v) => {
        if (k === 'labcharts-ppq-credit-id' && v === '' && failCreditClearOnce) {
          failCreditClearOnce = false;
          throw new Error('Simulated credit-id write failure');
        }
        return encryptedSetCredentialItem(k, v);
      },
    });
    try {
      view.setStoredKey('sk-ppq-account-b');
      await panels.handleSavePpqKey();
      expect(getPpqKey()).toBe('sk-ppq-account-a');
      expect(getPpqCreditId()).toBe('cred-account-a');

      // Retry Save -> clears stale credit ID and saves new key cleanly.
      view.setStoredKey('sk-ppq-account-b');
      await panels.handleSavePpqKey();
      expect(getPpqKey()).toBe('sk-ppq-account-b');
      expect(getPpqCreditId()).toBe('');
    } finally {
      configureApiProviderStorageRuntimeDeps(prevDeps);
    }

    // Fail saving new key after clearing credit ID -> rolls back previous credit ID cleanly.
    await savePpqCreditId('cred-account-b');
    const prevDeps2 = configureApiProviderStorageRuntimeDeps({
      encryptedSetItem: async (k, v) => {
        if (k === 'labcharts-ppq-key' && v === 'sk-ppq-account-c') {
          throw new Error('Simulated key write failure');
        }
        return encryptedSetCredentialItem(k, v);
      },
    });
    try {
      view.setStoredKey('sk-ppq-account-c');
      await panels.handleSavePpqKey();
      expect(getPpqKey()).toBe('sk-ppq-account-b');
      expect(getPpqCreditId()).toBe('cred-account-b');
    } finally {
      configureApiProviderStorageRuntimeDeps(prevDeps2);
    }
  });

  // P2 #8 & P2 #9
  it('hardens all 6 PPQ fetch calls and scales per-token prompt/completion pricing correctly', async () => {
    await savePpqKey('sk-ppq-fetch');
    await savePpqCreditId('cred-fetch');

    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    globalThis.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
      const href = String(url);
      calls.push({ url: href, init });
      if (href.endsWith('/accounts/create')) return jsonResponse({ api_key: 'sk-a', credit_id: 'cred-a' });
      if (href.endsWith('/credits/balance')) return jsonResponse({ balance: 1.5 });
      if (href.includes('/topup/create/')) return jsonResponse({ invoice_id: 'inv-1', lightning_invoice: 'lnbc1...' });
      if (href.includes('/topup/status/')) return jsonResponse({ completed: true, status: 'paid' });
      if (href.includes('/v1/models')) {
        return jsonResponse({
          data: [
            { id: 'claude-sonnet-4.6', name: 'Claude', pricing: { prompt: '0.000003', completion: '0.000015' } },
            { id: 'gpt-5', name: 'GPT-5', pricing: { input_per_1M_tokens: '2.5', output_per_1M_tokens: '10' } },
            { id: 'gpt-4o', name: 'GPT-4o', pricing: { input_per_1M_tokens: '5000000', output_per_1M_tokens: '15000000' } },
            { id: 'gemini-3', name: 'Gemini', pricing: { prompt: '1.25', completion: '5.0' } },
          ],
        });
      }
      throw new Error('Unexpected URL: ' + href);
    });

    await createPpqAccount();
    await getPpqBalance();
    await createPpqTopup(5);
    await checkPpqTopupStatus('inv-1');
    await fetchPpqModels('sk-ppq-fetch');
    await validatePpqKey('sk-ppq-fetch');

    expect(calls).toHaveLength(6);
    for (const call of calls) {
      expect(call.init).toMatchObject({
        redirect: 'error',
        cache: 'no-store',
        credentials: 'omit',
      });
      expect(call.init?.signal).toBeInstanceOf(AbortSignal);
    }

    const pricing = JSON.parse(localStorage.getItem('labcharts-ppq-pricing') || '{}') as Record<
      string,
      { input: number; output: number }
    >;
    expect(pricing['claude-sonnet-4.6']).toEqual({ input: 3, output: 15 });
    expect(pricing['gpt-5']).toEqual({ input: 2.5, output: 10 });
    expect(pricing['gpt-4o']).toEqual({ input: 5, output: 15 });
    expect(pricing['gemini-3']).toEqual({ input: 1.25, output: 5 });
  });

  // P2 #10
  it('withdrawToAddress accounts for mint input_fee_ppk and deletes discarded withdrawQuote entries', async () => {
    const wallet = await loadWallet() as AuditWallet;
    await wallet.setMintUrl(MINT_A);
    stub.receiveProofs = [proof('wd-src', 100)];
    await wallet.receiveToken(`cashu:${MINT_A}:100:wd-src`);

    const sdk = (globalThis as CashuStubGlobal).cashuts;
    const store = await import('../js/cashu-wallet-store.js');
    // Mint charges 3 sats input fee on these proofs; fee_reserve from stub is 5 sats.
    // Requesting 95 sats needs 95 + 5 + 3 = 103 > 100 -> must discard first quote & step down.
    (sdk.Wallet.prototype as unknown as { getFeesForProofs?: (p: unknown[]) => number }).getFeesForProofs = () => 3;
    globalThis.fetch = lnurlFetch(amount => makeTestInvoice(amount));

    const result = await wallet.withdrawToAddress('alice@lnurl.getbased.test', 95);
    expect(result.paid).toBe(true);
    expect(result.amount).toBe(90); // 95 - (103 - 100) - 2 = 90
    expect(await store._getMetaEntries('withdrawQuote:')).toEqual([]);
  });

  it('withdrawToAddress steps down and cleans up withdrawQuote on pre-swap insufficient-balance error', async () => {
    const wallet = await loadWallet() as AuditWallet;
    await wallet.setMintUrl(MINT_A);
    stub.receiveProofs = [proof('wd-step', 100)];
    await wallet.receiveToken(`cashu:${MINT_A}:100:wd-step`);

    const store = await import('../js/cashu-wallet-store.js');
    const walletInstance = stub.instances.at(-1)!;
    const origSend = walletInstance.ops!.send;
    let calls = 0;
    walletInstance.ops!.send = (amount, proofs) => {
      calls += 1;
      if (calls === 1) {
        const failBuilder = {
          includeFees: () => failBuilder,
          prepare: async () => {
            throw new Error('Not enough funds to cover input fees');
          },
        };
        return failBuilder;
      }
      return origSend(amount, proofs);
    };
    globalThis.fetch = lnurlFetch(amount => makeTestInvoice(amount));

    const result = await wallet.withdrawToAddress('alice@lnurl.getbased.test', 95);
    expect(result.paid).toBe(true);
    expect(result.amount).toBe(92); // 95 - 1 - 2
    expect(await store._getMetaEntries('withdrawQuote:')).toEqual([]);
  });

  // P3 #11
  it('syncs labcharts-cashu-wallet-mint in localStorage when receiveToken switches mints', async () => {
    const wallet = await loadWallet() as AuditWallet;
    await wallet.setMintUrl(MINT_A);
    expect(localStorage.getItem('labcharts-cashu-wallet-mint')).toBe(MINT_A);

    stub.receiveProofs = [proof('mint-b-rx', 25)];
    await wallet.receiveToken(`cashu:${MINT_B}:25:mint-b-rx`);
    expect(await wallet.getMintUrl()).toBe(MINT_B);
    expect(localStorage.getItem('labcharts-cashu-wallet-mint')).toBe(MINT_B);
  });

  // P3 #12
  it('handles lowercase melt quote states and reports operationMint fee balance in retryFeeAutoMelt', async () => {
    const wallet = await loadWallet() as AuditWallet;
    const store = await import('../js/cashu-wallet-store.js');
    await wallet.setMintUrl(MINT_A);

    // Lowercase 'paid' in pendingWithdraw recovery
    const sdk = (globalThis as CashuStubGlobal).cashuts;
    const changeOut = { blindedMessage: { B_: 'B-lower-change', amount: 4, id: 'keyset-stub' }, fixtureProof: proof('lower-change', 4) };
    stub.meltQuotes.set('q-lower-paid', { quote: 'q-lower-paid', amount: 10, fee_reserve: 5, state: 'paid', change: [] });
    await store._setMeta('pendingWithdraw', JSON.stringify({
      quoteId: 'q-lower-paid',
      token: sdk.getEncodedToken({ mint: MINT_A, proofs: [proof('wd-in', 15)] }),
      localCommit: true,
      mint: MINT_A,
      meltOutputs: [changeOut],
    }));
    expect(await wallet.recoverPendingWithdraw()).toBeNull();
    expect(await readIdbMeta('pendingWithdraw')).toBeNull();
    expect(await wallet.getWalletBalance()).toBe(4);

    // retryFeeAutoMelt(MINT_B) while MINT_A is active and holds separate fee proofs
    await store._saveFeeProofs([{ ...proof('fee-mint-a', 80), id: 'keyset-stub' }], MINT_A);
    await store._saveFeeProofs([{ ...proof('fee-mint-b', 120), id: 'keyset-stub' }], MINT_B);
    stub.meltState = 'paid';
    globalThis.fetch = lnurlFetch(amount => makeTestInvoice(amount));

    const meltResult = await wallet.retryFeeAutoMelt(MINT_B);
    expect(meltResult.melted).toBe(115);
    // Remaining must reflect MINT_B (1 sat melt change from stub), NOT MINT_A (80 sats)
    expect(meltResult.remaining).toBe(1);
    expect(await wallet.getFeeBalance(MINT_A)).toBe(80);
    expect(await wallet.getFeeBalance(MINT_B)).toBe(1);
  });

  // P3 #13
  it('showCached catches expired invoice validation errors, clears cached invoice, and falls back cleanly', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const view = mountWalletFunding(host, 0, { submitCustom: () => {}, cancelCustom: () => {} });

    const renderInvoice = vi.fn(async (invoice: NonNullable<ReturnType<typeof view.readInvoice>>) => {
      view.showInvoice(invoice);
      view.setState({ ...view.getState(), phase: 'invoice', pending: false });
    });
    const controller = createWalletFundingController({
      view: getWalletFundingView,
      isActive: () => true,
      mint: async () => MINT_A,
      createInvoice: async amount => ({ invoice: makeTestInvoice(amount), quote: 'q-exp', mint: MINT_A }),
      receiveToken: async () => ({ received: 0, fee: 0 }),
      renderInvoice,
      startMonitor: vi.fn(),
      refreshBalance: vi.fn(),
      notify: vi.fn(),
      writeClipboard: async () => {},
      close: vi.fn(),
    });

    await controller.fund(1000);
    expect(renderInvoice).toHaveBeenCalledTimes(1);

    // Simulate the cached invoice expiring (renderInvoice throws validation error or clock advances past expiry)
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 7_200_000);
    try {
      await expect(controller.showCached(view)).resolves.toBeUndefined();
      expect(view.readInvoice()).toBeNull();
      // Subsequent call does not attempt to render cleared cache
      await expect(controller.showCached(view)).resolves.toBeUndefined();
      expect(renderInvoice).toHaveBeenCalledTimes(1);
    } finally {
      nowSpy.mockRestore();
    }
  });

  // P3 #14
  it('callRoutstrAPI dispatches labcharts-routstr-request-settled for standard non-TEE requests on success and failure', async () => {
    await saveRoutstrSessionKey('sk-routstr-std', NODE);
    localStorage.setItem('labcharts-routstr-model', 'claude-sonnet-4.6');
    const { callRoutstrAPI } = await import('../js/api-routstr.js');

    const events: Array<{ failed?: boolean; modelId?: string }> = [];
    const listener = (event: Event) => {
      events.push((event as CustomEvent<{ failed?: boolean; modelId?: string }>).detail);
    };
    globalThis.addEventListener('labcharts-routstr-request-settled', listener);
    try {
      globalThis.fetch = vi.fn(async () =>
        jsonResponse({ choices: [{ message: { content: 'hello' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }),
      );
      await callRoutstrAPI({
        system: 'sys',
        messages: [{ role: 'user', content: 'hi' }],
        maxTokens: 16,
      });
      expect(events).toEqual([{ failed: false, modelId: 'claude-sonnet-4.6' }]);

      globalThis.fetch = vi.fn(async () => new Response('upstream failure', { status: 502 })) as Mock<typeof realFetch>;
      await expect(
        callRoutstrAPI({
          system: 'sys',
          messages: [{ role: 'user', content: 'hi' }],
          maxTokens: 16,
        }),
      ).rejects.toThrow();
      expect(events).toEqual([
        { failed: false, modelId: 'claude-sonnet-4.6' },
        { failed: true, modelId: 'claude-sonnet-4.6' },
      ]);
    } finally {
      globalThis.removeEventListener('labcharts-routstr-request-settled', listener);
    }
  });

  it('_recoverPendingSwapUnlocked re-checks restore after spent inputs so late-finishing swaps recover funds and unclear failures retain the journal', async () => {
    const wallet = await loadWallet() as AuditWallet;
    const store = await import('../js/cashu-wallet-store.js');
    await wallet.setMintUrl(MINT_A);

    const sdk = (globalThis as CashuStubGlobal).cashuts;
    const inputProof = proof('late-in', 50);
    const recoveredProof = proof('late-out', 50);
    const out = { blindedMessage: { B_: 'B-late-out', amount: 50, id: 'keyset-stub' }, fixtureProof: recoveredProof };
    const record = {
      operation: 'receive',
      mint: MINT_A,
      inputs: [inputProof],
      outputs: [out],
      incomingToken: sdk.getEncodedToken({ mint: MINT_A, proofs: [inputProof] }),
    };

    // Case 1: initial restore returns empty while swap is still finishing, then groupProofsByState
    // sees inputs spent, then second restore returns the newly signed output -> funds MUST be recovered.
    await store._setMeta('pendingSwap', record);
    stub.spent.add(inputProof.secret);
    const MintCtor = sdk.Mint!;
    let restoreCalls = 0;
    const origRestore = MintCtor.prototype.restore;
    MintCtor.prototype.restore = async function(req: { outputs: Array<{ B_: string }> }) {
      restoreCalls++;
      if (restoreCalls === 1) return { outputs: [], signatures: [] };
      return {
        outputs: req.outputs,
        signatures: [{ C_: 'sig-late-out', id: 'keyset-stub', amount: 50, fixtureProof: recoveredProof }],
      };
    };
    try {
      const res = await store._recoverPendingSwapUnlocked();
      expect(restoreCalls).toBe(2);
      expect(res.recovered).toBe(50);
      expect(res.pending).toBe(false);
      expect(await wallet.getWalletBalance()).toBe(50);
    } finally {
      MintCtor.prototype.restore = origRestore;
    }

    // Case 2: initial restore returns empty, inputs look spent, second restore throws -> journal MUST be retained.
    await store._setMeta('pendingSwap', record);
    let restoreCalls2 = 0;
    MintCtor.prototype.restore = async function() {
      restoreCalls2++;
      if (restoreCalls2 === 1) return { outputs: [], signatures: [] };
      throw new Error('mint unreachable during recheck');
    };
    try {
      const res = await store._recoverPendingSwapUnlocked();
      expect(restoreCalls2).toBe(2);
      expect(res).toEqual({ recovered: 0, pending: true });
      const retainedEntries = await store._getMetaEntries('pendingReceive:');
      expect(retainedEntries.length).toBe(1);
    } finally {
      MintCtor.prototype.restore = origRestore;
    }
  });

  it('handleRemovePpqKey surfaces error and stays retryable if clearing credit ID or key fails partway through', async () => {
    const panels = await import('../js/provider-ppq-panels.js');
    const { buildPpqSettingsSnapshot } = await import('../js/ppq-settings-view.js');
    localStorage.setItem('labcharts-ai-provider', 'ppq');
    await savePpqKey('sk-ppq-rem');
    await savePpqCreditId('cred-rem');

    const host = document.createElement('div');
    document.body.append(host);
    mountPpqSettings(host, buildPpqSettingsSnapshot());
    panels.configurePpqPanels({
      requestProviderActivation: async () => true,
      returnToChatIfOnboarding: () => {},
    });
    globalThis.fetch = vi.fn(async () => jsonResponse({ balance: 0 }));

    const confirmOpenDialog = async () => {
      await vi.waitFor(() => {
        const ok = document.querySelector<HTMLElement>('.confirm-overlay.show #confirm-ok');
        expect(ok).not.toBeNull();
        ok!.click();
      });
    };

    // Fail clearing credit ID first -> key remains intact, error shown, and retry clears both
    let failCreditOnce = true;
    const prevDeps = configureApiProviderStorageRuntimeDeps({
      encryptedSetItem: async (k, v) => {
        if (k === 'labcharts-ppq-credit-id' && v === '' && failCreditOnce) {
          failCreditOnce = false;
          throw new Error('credit-id clear failed');
        }
        return encryptedSetCredentialItem(k, v);
      },
    });
    try {
      const p1 = panels.handleRemovePpqKey();
      await confirmOpenDialog();
      await p1;
      expect(getPpqKey()).toBe('sk-ppq-rem');
      expect(getPpqCreditId()).toBe('cred-rem');
      expect(host.textContent).toContain('Could not remove this key. Please retry.');

      const p2 = panels.handleRemovePpqKey();
      await confirmOpenDialog();
      await p2;
      expect(getPpqKey()).toBe('');
      expect(getPpqCreditId()).toBe('');
    } finally {
      configureApiProviderStorageRuntimeDeps(prevDeps);
    }

    // Fail clearing key after clearing credit ID -> rolls back credit ID and stays retryable
    await savePpqKey('sk-ppq-rem2');
    await savePpqCreditId('cred-rem2');
    let failKeyOnce = true;
    const prevDeps2 = configureApiProviderStorageRuntimeDeps({
      encryptedSetItem: async (k, v) => {
        if (k === 'labcharts-ppq-key' && v === '' && failKeyOnce) {
          failKeyOnce = false;
          throw new Error('key clear failed');
        }
        return encryptedSetCredentialItem(k, v);
      },
    });
    try {
      const p3 = panels.handleRemovePpqKey();
      await confirmOpenDialog();
      await p3;
      expect(getPpqKey()).toBe('sk-ppq-rem2');
      expect(getPpqCreditId()).toBe('cred-rem2');
      expect(host.textContent).toContain('Could not remove this key. Please retry.');
    } finally {
      configureApiProviderStorageRuntimeDeps(prevDeps2);
    }
  });
});
