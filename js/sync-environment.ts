// sync-environment.js - relay URL and browser capability helpers.

import { getUtilsRuntimeHostname } from './utils-runtime.js';

const SYNC_RELAY_KEY = 'labcharts-sync-relay';
const DEFAULT_RELAY = 'wss://sync.getbased.health';
const ONION_RELAY = 'ws://udou6gehyfpfccdjpibmuttaoauawmh5cgzszffnskbvczppvr2sfjad.onion';

export function normalizeSyncRelayUrl(value: string): string {
  const text = String(value ?? '').trim();
  if (!text) return '';
  let url: URL;
  try { url = new URL(text); } catch {
    throw new Error('Enter a valid wss:// relay URL (ws:// is allowed only for localhost or .onion).');
  }
  const isLocalOrOnion = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.hostname.endsWith('.onion');
  if (url.protocol !== 'wss:' && !(url.protocol === 'ws:' && isLocalOrOnion)) {
    throw new Error('Relay URL must use wss:// (ws:// is allowed only for localhost or .onion).');
  }
  if (url.username || url.password || url.href.includes('?') || url.href.includes('#')) {
    throw new Error('Relay URL cannot contain credentials, query parameters, or fragments.');
  }
  return url.toString().replace(/\/+$/, '');
}

export function getSyncRelayError(): string | null {
  if (getUtilsRuntimeHostname().endsWith('.onion')) return null;
  const custom = localStorage.getItem(SYNC_RELAY_KEY);
  if (!custom || !custom.trim()) return null;
  try {
    normalizeSyncRelayUrl(custom);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : 'Stored custom sync relay URL is invalid.';
  }
}

export function getSyncRelay() {
  // On .onion, always use the onion relay (ignore stored clearnet relay)
  if (getUtilsRuntimeHostname().endsWith('.onion')) return ONION_RELAY;
  const custom = localStorage.getItem(SYNC_RELAY_KEY);
  if (!custom || !custom.trim()) return DEFAULT_RELAY;
  // Never silently reroute a user who configured a custom relay back to the operated default relay.
  try { return normalizeSyncRelayUrl(custom); } catch { return ''; }
}

export function setSyncRelay(url: string) {
  const normalized = normalizeSyncRelayUrl(url);
  if (!normalized) localStorage.removeItem(SYNC_RELAY_KEY);
  else localStorage.setItem(SYNC_RELAY_KEY, normalized);
}

// Probe relay connectivity via a test WebSocket
export function checkRelayConnection(timeout = 4000) {
  return new Promise<boolean>(resolve => {
    const relay = getSyncRelay().replace(/\/+$/, '');
    if (!relay) { resolve(false); return; }
    let settled = false;
    try {
      const ws = new WebSocket(relay + '/ping');
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        ws.onopen = null;
        ws.onerror = null;
        try { ws.close(); } catch {}
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), timeout);
      ws.onopen = () => finish(true);
      ws.onerror = () => finish(false);
    } catch { resolve(false); }
  });
}

/**
 * Returns null when sync is supported, or a human-readable reason string
 * when it isn't. Used to fail-fast with a clear message instead of letting
 * Evolu's worker hang for 30s on a missing primitive.
 *
 * Evolu 7 uses dedicated Workers coordinated via BroadcastChannel and Web
 * Locks. Evolu 8 uses SharedWorker when available and installs a Web Worker
 * one-tab fallback when it is not. Both paths still require locks, OPFS, and
 * WebCrypto, so SharedWorker itself is not a capability gate.
 */
export function getSyncBlocker() {
  if (!navigator.locks?.request) return 'navigator.locks not available — browser missing Web Locks API';
  if (!navigator.storage) return 'navigator.storage not available — browser missing StorageManager API. Upgrade to a current browser (Chrome 86+, Firefox 105+, Safari 15.2+) for cross-device sync.';
  if (!navigator.storage.getDirectory) return 'OPFS (Origin Private File System) not available. Upgrade to a current browser for cross-device sync.';
  if (!crypto?.subtle) return 'crypto.subtle (WebCrypto) not available';
  return null;
}
