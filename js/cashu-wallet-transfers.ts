// Cashu outbound transfers, recovery journals, Lightning melts, and fee handling.


import type * as Cashu from '@cashu/cashu-ts';
import type { PendingDeposit, ApprovedWithdraw, FeeMeltJournal, WalletProof } from './cashu-wallet-storage-types.js';
import type { CashuRuntime, CashuWalletTransferDeps, PendingWithdraw, MeltQuote } from './cashu-wallet-runtime-types.js';

import { positiveSats, canonicalRoutstrUrl, validateLightningInvoice } from './routstr-validation.js';
import { isValidExternalUrl } from './url-safety.js';
import { getRoutstrSessionKey } from './routstr-session.js';
import { submitRoutstrDeposit, reconcileRoutstrDeposit, depositExternalTokenToNode, requestNodeRefund, completeNodeRefund, verifyNodeDepositSession, prepareNewNodeSession, pendingNodeRefundForSession, pendingNodeRefundsForNode } from './routstr-node-payments.js';
import { getErrorMessage } from './caught-error.js';
import {
  PENDING_SWAP_KEY,
  _amountToNumber,
  _normalizeMintUrl,
  _getAllProofs,
  _getAllFeeProofs,
  _getMeta,
  _setMeta,
  _deleteMeta,
  _prepareDurableSwap,
  _ensureNoPendingSwap,
  _saveProofs,
  _replaceProofs,
  _pruneSpentProofs,
  _saveFeeProofs,
  _replaceFeeProofs,
} from './cashu-wallet-store.js';

const FEE_LN_ADDRESS = 'denimgecko11@primal.net';
const FEE_MELT_MIN_SATS = 100;
const FEE_LOCK_NAME = 'getbased-cashu-fees';

const cashuWalletTransferDeps: CashuWalletTransferDeps = {
  cashuLib: null,
  encodeRecoveryToken: null,
  extractTokenMintUrl: null,
  getMintUrl: null,
  getWallet: null,
  getWalletBalance: null,
  sumProofsAsNumber: null,
  withWalletLock: null,
};

export function configureCashuWalletTransferDependencies(deps: Partial<CashuWalletTransferDeps> = {}) {
  const previous = { ...cashuWalletTransferDeps };
  if (deps.cashuLib === null || typeof deps.cashuLib === 'function') cashuWalletTransferDeps.cashuLib = deps.cashuLib;
  if (deps.encodeRecoveryToken === null || typeof deps.encodeRecoveryToken === 'function') {
    cashuWalletTransferDeps.encodeRecoveryToken = deps.encodeRecoveryToken;
  }
  if (deps.extractTokenMintUrl === null || typeof deps.extractTokenMintUrl === 'function') {
    cashuWalletTransferDeps.extractTokenMintUrl = deps.extractTokenMintUrl;
  }
  if (deps.getMintUrl === null || typeof deps.getMintUrl === 'function') cashuWalletTransferDeps.getMintUrl = deps.getMintUrl;
  if (deps.getWallet === null || typeof deps.getWallet === 'function') cashuWalletTransferDeps.getWallet = deps.getWallet;
  if (deps.getWalletBalance === null || typeof deps.getWalletBalance === 'function') {
    cashuWalletTransferDeps.getWalletBalance = deps.getWalletBalance;
  }
  if (deps.sumProofsAsNumber === null || typeof deps.sumProofsAsNumber === 'function') {
    cashuWalletTransferDeps.sumProofsAsNumber = deps.sumProofsAsNumber;
  }
  if (deps.withWalletLock === null || typeof deps.withWalletLock === 'function') {
    cashuWalletTransferDeps.withWalletLock = deps.withWalletLock;
  }
  return previous;
}

function _cashuLib() {
  if (!cashuWalletTransferDeps.cashuLib) throw new Error('Cashu transfers require cashuLib');
  return cashuWalletTransferDeps.cashuLib();
}

function _encodeRecoveryToken(cashuts: CashuRuntime, mintUrl: string | undefined, proofs: WalletProof[]) {
  if (!cashuWalletTransferDeps.encodeRecoveryToken) throw new Error('Cashu transfers require encodeRecoveryToken');
  return cashuWalletTransferDeps.encodeRecoveryToken(cashuts, mintUrl, proofs);
}

function _extractTokenMintUrl(cashuts: CashuRuntime, tokenString: string) {
  if (!cashuWalletTransferDeps.extractTokenMintUrl) throw new Error('Cashu transfers require extractTokenMintUrl');
  return cashuWalletTransferDeps.extractTokenMintUrl(cashuts, tokenString);
}

function getMintUrl() {
  if (!cashuWalletTransferDeps.getMintUrl) throw new Error('Cashu transfers require getMintUrl');
  return cashuWalletTransferDeps.getMintUrl();
}

/** Check the initiating mint inside the wallet lock before any transfer writes. */
async function transferMint(expectedMint?: string): Promise<string> {
  const mint = await getMintUrl();
  if (expectedMint !== undefined && _normalizeMintUrl(expectedMint) !== mint) throw new Error('Wallet mint changed. Reopen the controls for the selected mint.');
  return mint;
}

function _getWallet(mintUrl?: string) {
  if (!cashuWalletTransferDeps.getWallet) throw new Error('Cashu transfers require getWallet');
  return cashuWalletTransferDeps.getWallet(mintUrl);
}

function getWalletBalance() {
  if (!cashuWalletTransferDeps.getWalletBalance) throw new Error('Cashu transfers require getWalletBalance');
  return cashuWalletTransferDeps.getWalletBalance();
}

function _sumProofsAsNumber(cashuts: Pick<CashuRuntime, 'sumProofs'>, proofs: WalletProof[]) {
  if (!cashuWalletTransferDeps.sumProofsAsNumber) throw new Error('Cashu transfers require sumProofsAsNumber');
  return cashuWalletTransferDeps.sumProofsAsNumber(cashuts, proofs);
}

function _withWalletLock<Value>(fn: () => Promise<Value>): Promise<Value> {
  if (!cashuWalletTransferDeps.withWalletLock) throw new Error('Cashu transfers require withWalletLock');
  return cashuWalletTransferDeps.withWalletLock(fn);
}

let _feeLock = Promise.resolve();

function _withFeeLock<Value>(fn: () => Promise<Value>): Promise<Value> {
  if (navigator.locks?.request) {
    return navigator.locks.request(FEE_LOCK_NAME, { mode: 'exclusive' }, () => _withModuleFeeLock(fn));
  }
  return _withModuleFeeLock(fn);
}

function _withModuleFeeLock<Value>(fn: () => Promise<Value>): Promise<Value> {
  let release!: () => void;
  const gate = new Promise<void>(r => release = r);
  const prev = _feeLock;
  _feeLock = prev.then(() => gate);
  return prev.then(async () => {
    try { return await fn(); } finally { release(); }
  });
}

/** Deposit sats to a Routstr node. Uses topup if session key exists, otherwise creates new.
 *  Returns { api_key, balance } from the node. */
export async function depositToNode(nodeUrl: string, amountSats: number, existingKey?: string, expectedMint?: string, expectedKey?: string) {
  nodeUrl = canonicalRoutstrUrl(nodeUrl);
  positiveSats(amountSats);
  if ((existingKey && existingKey !== getRoutstrSessionKey(nodeUrl)) || (expectedKey !== undefined && expectedKey !== getRoutstrSessionKey(nodeUrl))) throw new Error('Deposit credential does not belong to this node');
  existingKey = getRoutstrSessionKey(nodeUrl);
  return _withWalletLock(async () => {
    const mintUrl = await transferMint(expectedMint);
    if (existingKey !== getRoutstrSessionKey(nodeUrl)) throw new Error('Node session changed before this deposit. Wallet funds were not moved.');
    await _ensureNoPendingSwap();
    const cashuts = await _cashuLib();
    if ((await _getMeta('pendingDeposit') as PendingDeposit | string | null)) throw new Error('Recover or clear the previous pending deposit first');
    await verifyNodeDepositSession(nodeUrl, existingKey);
    const proofs = await _pruneSpentProofs(true, mintUrl);
    const total = _sumProofsAsNumber(cashuts, proofs);
    if (total < amountSats) throw new Error('Insufficient wallet balance: ' + total + ' sats, need ' + amountSats);

    const wallet = await _getWallet(mintUrl);
    const prepared = await _prepareDurableSwap(
      wallet,
      cashuts,
      'deposit',
      mintUrl,
      wallet.ops?.send(amountSats, proofs).includeFees(true),
      proofs
    );
    const { keep, send } = await wallet.completeSwap(prepared.preview as Cashu.SwapPreview);

    const token = _encodeRecoveryToken(cashuts, mintUrl, send);
    const recoveryToken = _encodeRecoveryToken(cashuts, mintUrl, [...keep, ...send]);

    // Save recovery token BEFORE calling the node
    const pendingDeposit = { token, recoveryToken, localCommit: false, mint: mintUrl, nodeUrl, createdAt: Date.now() };
    await _setMeta('pendingDeposit', pendingDeposit);

    // Update wallet: old proofs spent (mint swapped), save change
    await _replaceProofs(proofs, keep, mintUrl);
    await _setMeta('pendingDeposit', { ...pendingDeposit, localCommit: true });
    if (prepared) await _deleteMeta(PENDING_SWAP_KEY);

    return submitRoutstrDeposit({ ...pendingDeposit, localCommit: true, existingKey });
  });
}

async function reconcileSubmittedTopupDepositUnlocked(pending: PendingDeposit | string | null) {
  if (!pending || typeof pending === 'string') return pending;
  if (!pending.submitted || !pending.existingKey || !pending.localCommit || !pending.token) return pending;
  const cashuts = await _cashuLib();
  const extractedMint = _extractTokenMintUrl(cashuts, pending.token);
  const mintUrl = typeof pending.mint === 'string' && isValidExternalUrl(pending.mint)
    ? _normalizeMintUrl(pending.mint)
    : extractedMint && isValidExternalUrl(extractedMint)
      ? _normalizeMintUrl(extractedMint)
      : await getMintUrl();
  const wallet = await _getWallet(mintUrl);
  const decoded = cashuts.getDecodedToken(pending.token, wallet.keyChain.getKeysets().map(keyset => keyset.id));
  if (!Array.isArray(decoded?.proofs) || !decoded.proofs.length) return pending;
  const state = await wallet.groupProofsByState(decoded.proofs);
  if (state.pending.length) return pending;
  if (state.spent.length === decoded.proofs.length) {
    await _setMeta('pendingDeposit', null);
    return null;
  }
  if (state.spent.length && state.unspent.length) {
    return _encodeRecoveryToken(cashuts, mintUrl, state.unspent);
  }
  return pending;
}

/** Recover a failed deposit. Returns the pending token string or null. */
export async function recoverPendingDeposit(expectedNode?: string) {
  const node = expectedNode === undefined ? undefined : canonicalRoutstrUrl(expectedNode);
  return _withWalletLock(async () => {
    const saved = await _getMeta('pendingDeposit') as PendingDeposit | string | null;
    if (node && saved && (typeof saved === 'string' || saved.nodeUrl !== node)) throw new Error('This recovery belongs to a different or unknown node. Open its original wallet recovery.');
    let pending;
    try { pending = await reconcileRoutstrDeposit(); } catch { pending = (await _getMeta('pendingDeposit') as PendingDeposit | string | null); }
    try { pending = await reconcileSubmittedTopupDepositUnlocked(pending); } catch {}
    if (typeof pending === 'string') return pending;
    return (pending?.localCommit ? pending?.token : pending?.recoveryToken) || pending?.token || null;
  });
}
export async function clearPendingDeposit() {
  return _withWalletLock(async () => {
    let pending = await _getMeta('pendingDeposit') as PendingDeposit | string | null;
    if (!pending) return;
    try { pending = await reconcileRoutstrDeposit(); } catch {}
    try { pending = await reconcileSubmittedTopupDepositUnlocked(pending); } catch {}
    if ((await _getMeta('pendingDeposit') as PendingDeposit | string | null)) throw new Error('Recover or reconcile the deposit before clearing it');
  });
}

/** Recover a failed withdraw. Returns the pending token string or null. */
export async function recoverPendingWithdraw() {
  return _withWalletLock(() => _recoverPendingWithdrawUnlocked());
}

export async function _recoverPendingWithdrawUnlocked() {
  const raw = (await _getMeta('pendingWithdraw') as string | null);
  if (!raw) return null;
  const pending = JSON.parse(raw) as PendingWithdraw;
  const wallet = await _getWallet(pending.mint || await getMintUrl());
  const cashuts = await _cashuLib();
  if (pending.quoteId && Array.isArray(pending.meltOutputs)) {
    // An unavailable quote is ambiguous, never proof that the melt failed.
    const quote = await wallet.checkMeltQuoteBolt11(pending.quoteId);
    const quoteState = String(quote.state || '').toUpperCase();
    if (quoteState === 'PAID') {
      for (const signature of quote.change || []) await wallet.keyChain.ensureKeysetKeys(signature.id);
      const outputData = pending.meltOutputs.map(output => cashuts.OutputData.deserialize(output));
      const change = wallet.createMeltChangeProofs(outputData, quote.change || []);
      await _replaceProofs([], change, pending.mint, { deleteKeys: ['pendingWithdraw', 'withdrawQuote:' + pending.quoteId] });
      return null;
    }
    if (quoteState !== 'UNPAID') return null;
  }
  const token = (pending.localCommit ? pending.token : pending.recoveryToken) || pending.token;
  if (!token) return null;
  const decoded = cashuts.getDecodedToken(token, wallet.keyChain.getKeysets().map(keyset => keyset.id));
  const state = await wallet.groupProofsByState(decoded.proofs);
  if (state.pending.length) return null;
  if (state.spent.length === decoded.proofs.length) {
    await _setMeta('pendingWithdraw', null);
    return null;
  }
  return state.spent.length ? _encodeRecoveryToken(cashuts, pending.mint, state.unspent) : token;
}

export async function clearPendingWithdraw() {
  return _withWalletLock(async () => {
    if (!(await _getMeta('pendingWithdraw') as string | null)) return;
    await _recoverPendingWithdrawUnlocked();
    if ((await _getMeta('pendingWithdraw') as string | null)) throw new Error('The outgoing token is still unspent or pending. Keep it until delivered or recovered.');
  });
}

/** Persist a recoverable Cashu token before attempting risky refund/import flows. */
export async function savePendingWithdrawToken(token: string, source = 'manual') {
  return _withWalletLock(async () => {
    if (!token) return false;
    if ((await _getMeta('pendingWithdraw') as string | null)) return false;
    await _setMeta('pendingWithdraw', JSON.stringify({ quoteId: null, token, source,
      mint: _extractTokenMintUrl(await _cashuLib(), token), savedAt: Date.now() }));
    return true;
  });
}

/** Create a melt quote for paying a Lightning invoice.
 *  Returns { quote, amount, fee_reserve, state } */
export async function createWithdrawQuote(bolt11Invoice: string, expectedMint?: string) {
  const invoice = validateLightningInvoice(bolt11Invoice);
  return _withWalletLock(async () => {
    const mintUrl = await transferMint(expectedMint);
    const wallet = await _getWallet(mintUrl);
    const quote = await wallet.createMeltQuoteBolt11(invoice.invoice) as MeltQuote;
    const quoteAmount = _amountToNumber(quote.amount);
    const feeReserve = _amountToNumber(quote.fee_reserve);
    if (quoteAmount * 1000 !== invoice.msats || !Number.isSafeInteger(feeReserve) || feeReserve < 0) throw new Error('Invalid withdrawal quote amount');
    await _setMeta('withdrawQuote:' + quote.quote, { ...invoice, mint: mintUrl, amount: quoteAmount, feeReserve });
    return {
      quote: quote.quote,
      amount: quoteAmount,
      fee_reserve: feeReserve,
      state: quote.state
    };
  });
}

/** Execute withdrawal — pays the Lightning invoice from wallet proofs.
 *  Returns { paid, change } */
export async function executeWithdraw(quoteId: string, expectedMint?: string) {
  return _withWalletLock(async () => {
    const mintUrl = await transferMint(expectedMint);
    await _ensureNoPendingSwap();
    const cashuts = await _cashuLib();
    if ((await _getMeta('pendingWithdraw') as string | null)) await _recoverPendingWithdrawUnlocked();
    if ((await _getMeta('pendingWithdraw') as string | null)) throw new Error('Recover the previous pending withdrawal first');
    const wallet = await _getWallet(mintUrl);
    if (typeof wallet.prepareMelt !== 'function' || !cashuts.OutputData) throw new Error('Cashu runtime must support durable melting');
    const approved = (await _getMeta('withdrawQuote:' + quoteId) as ApprovedWithdraw | null);
    if (!approved || approved.mint !== mintUrl) throw new Error('Withdrawal quote is not approved for this mint');
    validateLightningInvoice(approved.invoice);
    const quote = await wallet.checkMeltQuoteBolt11(quoteId) as MeltQuote;
    if (String(quote.state || '').toUpperCase() !== 'UNPAID' || _amountToNumber(quote.amount) !== approved.amount || _amountToNumber(quote.fee_reserve) !== approved.feeReserve || (quote.request && quote.request.toLowerCase() !== approved.invoice)) throw new Error('Withdrawal quote changed or is no longer unpaid');
    const amountNeeded = _amountToNumber(quote.amount) + _amountToNumber(quote.fee_reserve);
    const proofs = await _pruneSpentProofs(true, mintUrl);
    const total = _sumProofsAsNumber(cashuts, proofs);
    if (total < amountNeeded) throw new Error('Insufficient balance: ' + total + ' sats, need ' + amountNeeded);

    const prepared = await _prepareDurableSwap(
      wallet,
      cashuts,
      'withdraw',
      mintUrl,
      wallet.ops?.send(amountNeeded, proofs).includeFees(true),
      proofs
    );
    const { keep, send } = await wallet.completeSwap(prepared.preview as Cashu.SwapPreview);

    const token = _encodeRecoveryToken(cashuts, mintUrl, send);
    const recoveryToken = _encodeRecoveryToken(cashuts, mintUrl, [...keep, ...send]);
    const pendingWithdraw: PendingWithdraw = {
      quoteId,
      token,
      recoveryToken,
      localCommit: false,
      mint: mintUrl,
      savedAt: Date.now(),
    };
    await _setMeta('pendingWithdraw', JSON.stringify(pendingWithdraw));

    await _replaceProofs(proofs, keep, mintUrl);
    await _setMeta('pendingWithdraw', JSON.stringify({ ...pendingWithdraw, localCommit: true }));
    if (prepared) await _deleteMeta(PENDING_SWAP_KEY);

    const meltPreview = await wallet.prepareMelt('bolt11', quote, send);
    pendingWithdraw.meltOutputs = (meltPreview.outputData || []).map(output => cashuts.OutputData.serialize(output));
    await _setMeta('pendingWithdraw', JSON.stringify({ ...pendingWithdraw, localCommit: true }));
    const result = await wallet.completeMelt(meltPreview);

    if (String(result.quote?.state || '').toUpperCase() !== 'PAID') {
      throw new Error('Lightning payment is not confirmed paid. Its recovery record has been retained.');
    }
    if (result.change && result.change.length) {
      await _saveProofs(result.change, mintUrl);
    }

    await _setMeta('pendingWithdraw', null);
    await _deleteMeta('withdrawQuote:' + quoteId);

    const balance = _sumProofsAsNumber(cashuts, await _pruneSpentProofs(false, mintUrl));
    return { paid: true, change: balance };
  });
}

async function _estimateMintInputFees(mint: string) {
  try {
    return await _withWalletLock(async () => {
      await transferMint(mint);
      const wallet = await _getWallet(mint);
      const proofs = await _getAllProofs(mint);
      return _amountToNumber(wallet.getFeesForProofs?.(proofs) || 0);
    });
  } catch {
    return 0;
  }
}

function _isInsufficientSwapBalanceError(error: unknown) {
  const message = getErrorMessage(error, String(error || ''));
  return /insufficient|not enough|balance too low|funds/i.test(message);
}

/** Withdraw to a Lightning address (user@domain).
 *  Auto-reduces amount if balance can't cover fee reserve or mint input fees.
 *  Returns { paid, amount, balance } */
export async function withdrawToAddress(address: string, amountSats: number, expectedMint?: string) {
  positiveSats(amountSats);
  const mint = await transferMint(expectedMint);
  const balance = await getWalletBalance();
  await transferMint(mint);
  // Try full amount first, reduce if fee reserve or mint input fees exceed balance
  let tryAmount = amountSats;
  for (let attempt = 0; attempt < 3; attempt++) {
    const invoice = await _lnAddressToInvoice(address, tryAmount);
    if (!invoice) throw new Error('Amount out of range for this Lightning address');
    const quote = await createWithdrawQuote(invoice, mint);
    const quoteMetaKey = 'withdrawQuote:' + quote.quote;
    if (quote.amount !== tryAmount) {
      await _withWalletLock(() => _deleteMeta(quoteMetaKey)).catch(() => {});
      throw new Error('Invoice does not match the requested withdrawal amount');
    }
    const inputFees = await _estimateMintInputFees(mint);
    const needed = quote.amount + quote.fee_reserve + inputFees;
    if (balance >= needed) {
      try {
        const result = await executeWithdraw(quote.quote, mint);
        return { paid: true, amount: tryAmount, balance: result.change };
      } catch (error) {
        const hasPending = await _withWalletLock(async () => Boolean(await _getMeta('pendingWithdraw') || await _getMeta(PENDING_SWAP_KEY)));
        if (!hasPending) {
          await _withWalletLock(() => _deleteMeta(quoteMetaKey)).catch(() => {});
          if (_isInsufficientSwapBalanceError(error) && attempt < 2) {
            tryAmount = tryAmount - Math.max(1, inputFees) - 2;
            if (tryAmount < 1) throw new Error('Balance too low to cover Lightning routing fees');
            continue;
          }
        }
        throw error;
      }
    }
    await _withWalletLock(() => _deleteMeta(quoteMetaKey)).catch(() => {});
    // Reduce by the fee reserve shortfall + small buffer
    tryAmount = tryAmount - (needed - balance) - 2;
    if (tryAmount < 1) throw new Error('Balance too low to cover Lightning routing fees');
  }
  throw new Error('Cannot fit withdrawal within balance after fee reserve');
}

/** Estimate max withdrawable amount (balance minus ~1% fee reserve estimate).
 *  Returns sats. Actual max depends on the specific invoice/route. */
export async function getMaxWithdrawable(expectedMint?: string) {
  const mint = await transferMint(expectedMint);
  const balance = await getWalletBalance();
  await transferMint(mint);
  // Lightning fee reserve is typically ~1% but varies. Use conservative 2% estimate.
  return Math.max(0, Math.floor(balance * 0.98) - 2);
}

/** Retry melting accumulated fee proofs. Returns { melted, remaining } */
export async function retryFeeAutoMelt(operationMint: string | undefined = undefined) {
  return _withWalletLock(() => _withFeeLock(async () => {
    const cashuts = await _cashuLib();
    const mintUrl = _normalizeMintUrl(operationMint || await getMintUrl());
    await _reconcileFeeMelt(mintUrl);
    const total = _sumProofsAsNumber(cashuts, await _getAllFeeProofs(mintUrl));
    if (!total) return { melted: 0, remaining: 0 };
    try {
      let amount = Math.max(1, total - 5);
      const wallet = await _getWallet(mintUrl);
      for (let attempt = 0; attempt < 3; attempt++) {
        const invoice = await _lnAddressToInvoice(FEE_LN_ADDRESS, amount);
        if (!invoice) return { melted: 0, remaining: total, reason: 'below minimum' };
        const quote = await wallet.createMeltQuoteBolt11(invoice);
        const inputs = await _getAllFeeProofs(mintUrl);
        const fees = _amountToNumber(wallet.getFeesForProofs?.(inputs) || 0);
        const needed = _amountToNumber(quote.amount) + _amountToNumber(quote.fee_reserve) + fees;
        if (needed > total) { amount -= needed - total; if (amount < 1) break; continue; }
        await _meltFeePool(wallet, cashuts, mintUrl, inputs, quote);
        return { melted: amount, remaining: await getFeeBalance(mintUrl) };
      }
      return { melted: 0, remaining: total, reason: 'insufficient routing fee reserve' };
    } catch (error) { return { melted: 0, remaining: total, reason: getErrorMessage(error), error: true }; }
  }));
}

/** Send sats from wallet as a Cashu token string.
 *  Returns { token, amount, remaining } */
export async function sendAsToken(amountSats: number, expectedMint?: string) {
  positiveSats(amountSats);
  return _withWalletLock(async () => {
    const mintUrl = await transferMint(expectedMint);
    await _ensureNoPendingSwap();
    const cashuts = await _cashuLib();
    if ((await _getMeta('pendingWithdraw') as string | null)) await _recoverPendingWithdrawUnlocked();
    if ((await _getMeta('pendingWithdraw') as string | null)) throw new Error('Deliver or recover the previous outgoing token first');
    const proofs = await _pruneSpentProofs(true, mintUrl);
    const total = _sumProofsAsNumber(cashuts, proofs);
    if (total < amountSats) throw new Error('Insufficient balance: ' + total + ' sats, need ' + amountSats);
    const wallet = await _getWallet(mintUrl);
    const prepared = await _prepareDurableSwap(
      wallet,
      cashuts,
      'send',
      mintUrl,
      wallet.ops?.send(amountSats, proofs).includeFees(true),
      proofs
    );
    const { keep, send } = await wallet.completeSwap(prepared.preview as Cashu.SwapPreview);
    const token = _encodeRecoveryToken(cashuts, mintUrl, send);
    const recoveryToken = _encodeRecoveryToken(cashuts, mintUrl, [...keep, ...send]);
    const pendingWithdraw: PendingWithdraw = {
      quoteId: null,
      token,
      recoveryToken,
      localCommit: false,
      source: 'cashu-send',
      mint: mintUrl,
      savedAt: Date.now(),
    };
    await _setMeta('pendingWithdraw', JSON.stringify(pendingWithdraw));
    await _replaceProofs(proofs, keep, mintUrl);
    await _setMeta('pendingWithdraw', JSON.stringify({ ...pendingWithdraw, localCommit: true }));
    if (prepared) await _deleteMeta(PENDING_SWAP_KEY);
    const remaining = _sumProofsAsNumber(cashuts, await _pruneSpentProofs(false, mintUrl));
    return { token, amount: _sumProofsAsNumber(cashuts, send), remaining };
  });
}

/** Resolve a Lightning address to a BOLT11 invoice via LNURL-pay */
async function _lnAddressToInvoice(address: string, amountSats: number) {
  positiveSats(amountSats);
  const parts = String(address).trim().split('@');
  if (parts.length !== 2 || !/^[a-zA-Z0-9._+-]+$/.test(parts[0]!) || !/^[a-zA-Z0-9.-]+$/.test(parts[1]!)) throw new Error('Invalid Lightning address');
  const [user, domain] = parts;
  const url = canonicalRoutstrUrl('https://' + domain) + '/.well-known/lnurlp/' + encodeURIComponent(user!);
  const request = (target: string) => fetch(target, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(30000) });
  const res = await request(url);
  if (!res.ok) throw new Error('Lightning address lookup failed');
  const lnurl = await res.json() as { status?: unknown; tag?: unknown; metadata?: unknown; callback: string; minSendable: number; maxSendable: number };
  if (lnurl.status === 'ERROR' || lnurl.tag !== 'payRequest' || typeof lnurl.metadata !== 'string') throw new Error('Invalid LNURL payment response');
  const callback = new URL(lnurl.callback);
  canonicalRoutstrUrl(callback.origin);
  if (callback.username || callback.password || callback.hash) throw new Error('Invalid LNURL callback');
  if (!Number.isSafeInteger(lnurl.minSendable) || !Number.isSafeInteger(lnurl.maxSendable) || lnurl.minSendable < 1 || lnurl.maxSendable < lnurl.minSendable) throw new Error('Invalid LNURL payment limits');
  const amountMsats = amountSats * 1000;
  if (!Number.isSafeInteger(amountMsats)) throw new Error('Amount is too large');
  if (amountMsats < lnurl.minSendable || amountMsats > lnurl.maxSendable) return null;
  callback.searchParams.set('amount', String(amountMsats));
  const cbRes = await request(callback.href);
  if (!cbRes.ok) throw new Error('Invoice request failed');
  const cbData = await cbRes.json() as { status?: unknown; pr: string };
  if (cbData.status === 'ERROR') throw new Error('Lightning address refused the invoice request');
  // Current LUD-06 requires the requested amount, not SHA256(metadata), to
  // match the invoice. Providers may use a different description/hash.
  // https://github.com/lnurl/luds/blob/luds/06.md
  return validateLightningInvoice(cbData.pr, amountSats).invoice;
}

/** Recover fee melts before any reuse of the fee pool. */
async function _reconcileFeeMelt(mintUrl: string) {
  const record = (await _getMeta('pendingFeeMelt') as FeeMeltJournal | null);
  if (!record) return;
  if (record.mint !== mintUrl) throw new Error('Recover fees at their original mint first');
  const wallet = await _getWallet(mintUrl);
  const cashuts = await _cashuLib();
  const quote = await wallet.checkMeltQuoteBolt11(record.quoteId);
  const quoteState = String(quote.state || '').toUpperCase();
  if (quoteState === 'PAID') {
    for (const signature of quote.change || []) await wallet.keyChain.ensureKeysetKeys(signature.id);
    const outputs = record.outputs.map(output => cashuts.OutputData.deserialize(output));
    const change = wallet.createMeltChangeProofs(outputs, quote.change || []);
    await _replaceFeeProofs(record.inputs, change, mintUrl, ['pendingFeeMelt']);
    return;
  }
  if (quoteState === 'UNPAID') {
    const state = await wallet.groupProofsByState(record.inputs);
    if (state.unspent.length === record.inputs.length && !state.pending.length) {
      await _deleteMeta('pendingFeeMelt');
      return;
    }
  }
  throw new Error('Fee payment remains unconfirmed; proofs and recovery outputs are retained');
}
async function _meltFeePool(wallet: Cashu.Wallet, cashuts: CashuRuntime, mintUrl: string, inputs: WalletProof[], quote: MeltQuote) {
  validateLightningInvoice(quote.request, _amountToNumber(quote.amount));
  if (!wallet.prepareMelt || !cashuts.OutputData) throw new Error('Durable fee melts are unavailable');
  const preview = await wallet.prepareMelt('bolt11', quote, inputs);
  await _setMeta('pendingFeeMelt', {
    mint: mintUrl, quoteId: quote.quote,
    inputs: inputs.map(proof => ({ ...proof, amount: _amountToNumber(proof.amount) })),
    outputs: preview.outputData.map(output => cashuts.OutputData.serialize(output)),
  });
  const result = await wallet.completeMelt(preview);
  if (String(result.quote?.state || '').toUpperCase() !== 'PAID') throw new Error('Fee payment is not confirmed paid');
  await _replaceFeeProofs(inputs, result.change || [], mintUrl, ['pendingFeeMelt']);
}

/** Persist first; background remittance never owns the only copy of fee proofs. */
const _autoMeltFailuresByMint = new Map<string, number>();
function _recordAutoMeltResult(mintUrl: string, failed: boolean) {
  let _autoMeltConsecutiveFailures = 0;
  if (failed) _autoMeltConsecutiveFailures = (_autoMeltFailuresByMint.get(mintUrl) || 0) + 1;
  if (failed) _autoMeltFailuresByMint.set(mintUrl, _autoMeltConsecutiveFailures);
  else _autoMeltFailuresByMint.delete(mintUrl);
  if (_autoMeltConsecutiveFailures === 3 && typeof window !== 'undefined') {
    (window as Window & { showNotification?: (message: string, type: string, duration: number) => void }).showNotification?.('Cashu fee payments are repeatedly unconfirmed. Check Settings → AI → Routstr for recovery.', 'warning', 7000);
  }
}
export async function _autoMeltFees(feeProofs: WalletProof[], operationMint?: string) {
  let mintUrl!: string;
  void _withWalletLock(() => _withFeeLock(async () => {
    mintUrl = _normalizeMintUrl(operationMint || await getMintUrl());
    await _saveFeeProofs(feeProofs, mintUrl);
    const cashuts = await _cashuLib();
    return _sumProofsAsNumber(cashuts, await _getAllFeeProofs(mintUrl)) >= FEE_MELT_MIN_SATS;
  })).then(ready => ready ? retryFeeAutoMelt(mintUrl) : null).then(result => {
    _recordAutoMeltResult(mintUrl, !!result?.error);
  }).catch(() => { if (mintUrl) _recordAutoMeltResult(mintUrl, true); });
}
export async function getFeeBalance(forMint?: string) {
  return _sumProofsAsNumber(await _cashuLib(), await _getAllFeeProofs(forMint));
}
export async function redeemFees(bolt11Invoice: string) {
  const invoice = validateLightningInvoice(bolt11Invoice);
  return _withWalletLock(() => _withFeeLock(async () => {
    const mintUrl = await getMintUrl();
    await _reconcileFeeMelt(mintUrl);
    const cashuts = await _cashuLib();
    const inputs = await _getAllFeeProofs(mintUrl);
    if (!inputs.length) throw new Error('No fee proofs to redeem');
    const wallet = await _getWallet(mintUrl);
    const quote = await wallet.createMeltQuoteBolt11(invoice.invoice) as MeltQuote;
    if (_amountToNumber(quote.amount) * 1000 !== invoice.msats) throw new Error('Fee invoice amount mismatch');
    await _meltFeePool(wallet, cashuts, mintUrl, inputs, quote);
    return { paid: true, amount: invoice.msats / 1000 };
  }));
}
export function depositTokenToNode(nodeUrl: string, token: string, expectedKey?: string) {
  return _withWalletLock(async () => {
    let tokenMint: string | undefined;
    try {
      const extracted = _extractTokenMintUrl(await _cashuLib(), token);
      if (extracted && isValidExternalUrl(extracted)) tokenMint = _normalizeMintUrl(extracted);
    } catch {}
    return depositExternalTokenToNode(nodeUrl, token, expectedKey, tokenMint);
  });
}
export function refundNodeToToken(nodeUrl: unknown, recoveryId?: string, recoveryToken?: string, generation?: string, expectedKey?: string) {
  return _withWalletLock(async () => { await _ensureNoPendingSwap(); return requestNodeRefund(nodeUrl, recoveryId, recoveryToken, generation, expectedKey); });
}
export function finishNodeRefund(token: string) {
  return _withWalletLock(() => completeNodeRefund(token));
}
export function getPendingNodeRefund() { return pendingNodeRefundForSession(); }
export function startNewNodeSession(nodeUrl: string, expectedKey?: string) { return _withWalletLock(() => prepareNewNodeSession(nodeUrl, expectedKey)); }

export function getPendingNodeRefunds(nodeUrl?: unknown) { return _withWalletLock(() => pendingNodeRefundsForNode(nodeUrl)); }
