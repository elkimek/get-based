import { captureChatControlAuthorization } from './chat-control-settings.js';
// Local durable proposal claims survive stale conversation saves and reloads.
// The journal intentionally contains identifiers only, never proposal payloads.
import { encryptedGetItem, encryptedSetItem, getEncryptionEnabled, isUnlocked } from './crypto.js';
import { normalizeChatRecordId } from './chat-storage-safety.js';
import { runNativeCommandWithLocks } from './native-command-locks.js';

interface StoredClaims { version?: unknown; claims?: Record<string, unknown> | null }

const INFLIGHT_CLAIM_TTL_MS = 30_000;
const fallbackQueues = new Map<string, Promise<unknown>>();
function runWithFallbackQueue<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = fallbackQueues.get(key) || Promise.resolve();
  const next = previous.catch(() => {}).then(task);
  const tracked = next.catch(() => {}).finally(() => { if (fallbackQueues.get(key) === tracked) fallbackQueues.delete(key); });
  fallbackQueues.set(key, tracked);
  return next;
}

function readInflightClaim(markerKey: string): string | null {
  try {
    const raw = localStorage.getItem(markerKey);
    if (!raw) return null;
    const sep = raw.lastIndexOf(':');
    const ts = sep > 0 ? Number(raw.slice(sep + 1)) : NaN;
    if (!Number.isFinite(ts) || Date.now() - ts > INFLIGHT_CLAIM_TTL_MS) return null;
    return raw;
  } catch {
    return null;
  }
}

export async function claimAgentDraft(profileId: string, draftId: string) {
  const authorization = captureChatControlAuthorization(draftId); authorization.assert();
  if (!normalizeChatRecordId(profileId) || !normalizeChatRecordId(draftId)) {
    throw new Error('The proposal has an invalid identifier.');
  }
  const locks = globalThis.navigator?.locks;
  const hasWebLocks = typeof locks?.request === 'function';
  const key = `labcharts-${profileId}-agent-draft-claims`;
  const markerKey = `labcharts-${profileId}-agent-draft-inflight-${draftId}`;
  const runClaim = async () => {
    authorization.assert();
    if (getEncryptionEnabled() && !isUnlocked()) throw Object.assign(new Error('Unlock your data before applying a proposal.'), { retryablePrecondition: true });
    let inflightToken: string | null = null;
    if (!hasWebLocks) {
      if (readInflightClaim(markerKey) !== null) {
        throw new Error('This proposal was already attempted. Check your data before proposing the change again.');
      }
      const nonce = typeof crypto?.randomUUID === 'function' ? crypto.randomUUID() : `${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
      const token = `${nonce}:${Date.now()}`;
      try {
        localStorage.setItem(markerKey, token);
        inflightToken = token;
      } catch {
        throw new Error('Proposal history could not be saved.');
      }
    }
    try {
      const stored = await encryptedGetItem(key, { throwOnDecryptError: true }); authorization.assert();
      if (inflightToken !== null && localStorage.getItem(markerKey) !== inflightToken) {
        throw new Error('This proposal was already attempted. Check your data before proposing the change again.');
      }
      if (stored === null && localStorage.getItem(key) !== null) throw new Error('Proposal history could not be read.');
      const journal = stored === null ? { version: 1, claims: {} } : JSON.parse(stored) as StoredClaims | null;
      if (journal?.version !== 1 || !journal.claims || typeof journal.claims !== 'object' || Array.isArray(journal.claims)) {
        throw new Error('Proposal history could not be read.');
      }
      if (Object.hasOwn(journal.claims, draftId)) {
        throw new Error('This proposal was already attempted. Check your data before proposing the change again.');
      }
      journal.claims[draftId] = true;
      // A failed or interrupted mutation keeps its claim: storage and the actual
      // change are not an atomic transaction, so retrying may duplicate the data.
      await encryptedSetItem(key, JSON.stringify(journal));
    } finally {
      if (inflightToken !== null) {
        try { if (localStorage.getItem(markerKey) === inflightToken) localStorage.removeItem(markerKey); } catch {}
      }
    }
  };
  return hasWebLocks ? runNativeCommandWithLocks(locks!, [key], runClaim) : runWithFallbackQueue(key, runClaim);
}
