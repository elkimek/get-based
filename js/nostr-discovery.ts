export interface RoutstrNode {
  id: string;
  pubkey: string;
  name: unknown;
  about: unknown;
  urls: string[];
  onion: string | null;
  mints: Array<string | undefined>;
  version: string | null;
  createdAt: number;
  online: boolean | null;
  models: Array<{ id: unknown; name: unknown }>;
  modelCount: number;
}
interface NodeAnnouncement {
  kind: number;
  pubkey: string;
  content: string;
  tags: string[][];
  created_at: number;
}
interface NodeCatalog { data?: Array<{ id?: unknown; name?: unknown; enabled?: unknown }> }

// nostr-discovery.js — Discover Routstr AI nodes via Nostr relays (NIP-91 / Kind 38421)
// Queries multiple relays in parallel, parses provider announcements, health-checks endpoints.

import { canonicalRoutstrUrl, verifyRoutstrAnnouncement } from './routstr-validation.js';
import { getCachedKey } from './crypto-key-cache.js';
import { isDebugMode } from './utils.js';
import { isValidExternalUrl } from './url-safety.js';
import {
  dispatchAISettingsLocalChangedRuntime,
  touchRoutstrSessionClock,
} from './api-provider-storage-runtime.js';
import { clearRoutstrModelCaches } from './routstr-model-cache.js';

// ═══════════════════════════════════════════════
// CONSTANTS
// ═══════════════════════════════════════════════
const ROUTSTR_EVENT_KIND = 38421;
const DEFAULT_RELAYS = [
  'wss://relay.damus.io',
  'wss://relay.nostr.band',
  'wss://nos.lol',
  'wss://relay.routstr.com',
];
const RELAY_TIMEOUT = 5000; // ms per relay
const HEALTH_TIMEOUT = 4000;
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes
const MAX_RELAY_EVENTS = 50;
const MAX_RELAY_MESSAGE_BYTES = 256 * 1024;
const MAX_MODELS_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_HEALTH_CHECK_CONCURRENCY = 10;

// ═══════════════════════════════════════════════
// CACHE
// ═══════════════════════════════════════════════
let _cachedNodes: RoutstrNode[] | null = null;
let _cacheTime = 0;
let _discoveryInFlight: Promise<RoutstrNode[]> | null = null;
const _verifiedAnnouncements = new WeakSet<object>();

// ═══════════════════════════════════════════════
// RELAY QUERY
// ═══════════════════════════════════════════════

/** Query a single relay for Kind 38421 events */
function _queryRelay(relayUrl: string) {
  return new Promise<unknown[]>((resolve) => {
    const events: unknown[] = [];
    let ws: WebSocket | undefined;
    let settled = false;
    const finish = (closeSocket: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (closeSocket) {
        try { ws?.close(); } catch {}
      }
      resolve(events);
    };
    const timer = setTimeout(() => finish(true), RELAY_TIMEOUT);

    try {
      ws = new WebSocket(relayUrl);
      const subId = 'routstr-' + Math.random().toString(36).slice(2, 8);

      ws.onopen = () => {
        ws!.send(JSON.stringify(['REQ', subId, { kinds: [ROUTSTR_EVENT_KIND], limit: MAX_RELAY_EVENTS }]));
      };

      ws.onmessage = (msg) => {
        try {
          if (settled || events.length >= MAX_RELAY_EVENTS) return;
          if (typeof msg.data !== 'string' || msg.data.length > MAX_RELAY_MESSAGE_BYTES) return;
          const data = JSON.parse(msg.data);
          if (!Array.isArray(data)) return;
          const verified = verifyRoutstrAnnouncement(data[2]);
          if (data[0] === 'EVENT' && data[1] === subId && verified) {
            if (data[2] && typeof data[2] === 'object') _verifiedAnnouncements.add(data[2] as object);
            events.push(data[2]);
            if (events.length >= MAX_RELAY_EVENTS) {
              finish(true);
            }
          } else if (data[0] === 'EOSE' && data[1] === subId) {
            // End of stored events — close connection
            finish(true);
          }
        } catch {}
      };

      ws.onerror = () => finish(false);
      ws.onclose = () => finish(false);
    } catch {
      finish(false);
    }
  });
}

/** Parse a Nostr event into a node descriptor */
function _parseNodeEvent(event: NodeAnnouncement): RoutstrNode {
  const tags = Array.isArray(event.tags) ? event.tags : [];
  const rawUrls = tags
    .filter(t => Array.isArray(t) && t[0] === 'u' && typeof t[1] === 'string' && t[1].trim())
    .map(t => t[1]!.trim());
  const mints = tags
    .filter(t => Array.isArray(t) && t[0] === 'mint' && typeof t[1] === 'string')
    .map(t => t[1]!);
  const dTag = tags.find(t => Array.isArray(t) && t[0] === 'd' && typeof t[1] === 'string')?.[1] || event.pubkey;
  const version = tags.find(t => Array.isArray(t) && t[0] === 'version' && typeof t[1] === 'string')?.[1] || null;

  let name: unknown = dTag;
  let about: unknown = '';
  try {
    const content = JSON.parse(event.content || '{}');
    if (content && typeof content === 'object') {
      if (typeof content.name === 'string' && content.name) name = content.name;
      if (typeof content.about === 'string') about = content.about;
    }
  } catch {}

  const validUrls: string[] = [];
  for (const rawUrl of rawUrls) {
    try {
      const canonical = canonicalRoutstrUrl(rawUrl);
      if (canonical && isValidExternalUrl(canonical)) validUrls.push(canonical);
    } catch { /* ignore malformed/non-canonical node URLs */ }
  }

  return {
    id: dTag,
    pubkey: event.pubkey,
    name,
    about,
    // Filter and canonicalize URLs at parse-time so untrusted Nostr events
    // cannot inject query strings, credentials, or internal/non-HTTPS origins.
    urls: [...new Set(validUrls)],
    onion: rawUrls.find(u => u.includes('.onion')) || null,
    mints,
    version,
    createdAt: event.created_at,
    // Populated by health check:
    online: null,
    models: [],
    modelCount: 0,
  };
}

/** Keep the newest signed event per operator and addressable event identifier. */
function _deduplicateNodes(events: unknown[]) {
  const byId: Record<string, RoutstrNode> = Object.create(null);
  for (const event of events) {
    try {
      const alreadyVerified = event != null && typeof event === 'object' && _verifiedAnnouncements.has(event);
      if (!alreadyVerified && !verifyRoutstrAnnouncement(event as Parameters<typeof verifyRoutstrAnnouncement>[0])) continue;
      const node = _parseNodeEvent(event as NodeAnnouncement);
      node.id = `${(event as NodeAnnouncement).kind}:${(event as NodeAnnouncement).pubkey}:${node.id}`;
      if (!byId[node.id] || node.createdAt > byId[node.id]!.createdAt) {
        byId[node.id] = node;
      }
    } catch { /* isolate malformed announcements so one bad event cannot break discovery */ }
  }
  return Object.values(byId);
}

// ═══════════════════════════════════════════════
// HEALTH CHECK
// ═══════════════════════════════════════════════

const MAX_DISCOVERED_MODELS = 2_000;

async function _readBoundedJson<T>(res: Response, maxBytes: number): Promise<T> {
  const declared = Number(res.headers?.get?.('content-length') || 0);
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error('Model catalog response exceeded size limit.');
  }
  if (!res.body?.getReader) {
    const text = await res.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      throw new Error('Model catalog response exceeded size limit.');
    }
    return JSON.parse(text) as T;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) throw new Error('Model catalog response exceeded size limit.');
        chunks.push(value);
      }
    }
  } finally {
    try { await reader.cancel(); } catch {}
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(combined)) as T;
}

/** Check if a node is online and get its models */
async function _healthCheck(node: RoutstrNode) {
  const url = node.urls[0];
  if (!url) { node.online = false; return node; }
  // Skip URLs that can't be reached from a browser (reduces console noise)
  if (url.includes('.onion') || url.startsWith('http://localhost') || url.includes('//v1')) {
    node.online = false; return node;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HEALTH_TIMEOUT);
  try {
    const res = await fetch(url.replace(/\/+$/, '') + '/v1/models', {
      signal: controller.signal,
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
    });
    if (!res.ok) { node.online = false; return node; }
    const json = await _readBoundedJson<NodeCatalog>(res, MAX_MODELS_RESPONSE_BYTES);
    const seen = new Set<string>();
    const models: Array<{ id: string; name: string }> = [];
    for (const m of Array.isArray(json?.data) ? json.data : []) {
      if (!m || typeof m.id !== 'string' || !m.id || m.enabled === false) continue;
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      models.push({ id: m.id, name: typeof m.name === 'string' && m.name ? m.name : m.id });
      if (models.length >= MAX_DISCOVERED_MODELS) break;
    }
    node.online = true;
    node.models = models;
    node.modelCount = models.length;
  } catch {
    node.online = false;
  } finally {
    clearTimeout(timer);
  }
  return node;
}

async function _runWithConcurrency<T>(items: readonly T[], limit: number, worker: (item: T) => Promise<unknown>) {
  if (!items.length) return;
  let nextIndex = 0;
  const workerCount = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (nextIndex < items.length) {
      const current = items[nextIndex++]!;
      await worker(current);
    }
  }));
}

// ═══════════════════════════════════════════════
// PUBLIC API
// ═══════════════════════════════════════════════

/** Discover Routstr nodes from Nostr relays.
 *  Returns array of node descriptors with health status.
 *  Caches results for 5 minutes. */
export async function discoverNodes(forceRefresh?: boolean) {
  if (!forceRefresh && _cachedNodes && (Date.now() - _cacheTime < CACHE_TTL)) {
    return _cachedNodes;
  }

  // Reopening Browse while relay/health checks are running shares that work.
  if (_discoveryInFlight) return _discoveryInFlight;
  const discovery = _discoverNodes();
  _discoveryInFlight = discovery;
  try {
    const nodes = await discovery;
    // A cache clear may have started a newer search; do not replace its result.
    if (_discoveryInFlight === discovery) {
      _cachedNodes = nodes;
      _cacheTime = Date.now();
    }
    return nodes;
  } finally {
    if (_discoveryInFlight === discovery) _discoveryInFlight = null;
  }
}

async function _discoverNodes() {
  if (isDebugMode()) console.log('[nostr] Discovering Routstr nodes from', DEFAULT_RELAYS.length, 'relays');

  // Query all relays in parallel
  const results = await Promise.all(DEFAULT_RELAYS.map(r => _queryRelay(r)));
  const allEvents = results.flat();

  if (isDebugMode()) console.log('[nostr] Found', allEvents.length, 'events');

  // Deduplicate by provider ID
  const nodes = _deduplicateNodes(allEvents);

  if (isDebugMode()) console.log('[nostr] Unique nodes:', nodes.length);

  // Health check nodes with bounded concurrency
  await _runWithConcurrency(nodes, MAX_HEALTH_CHECK_CONCURRENCY, n => _healthCheck(n));

  // Sort: online first, then by model count
  nodes.sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1;
    return b.modelCount - a.modelCount;
  });

  return nodes;
}

/** Get the currently selected node URL */
export function getSelectedNodeUrl() {
  return localStorage.getItem('labcharts-routstr-node') || null;
}

/** Set the selected node URL */
export function setSelectedNodeUrl(url: string) {
  // Routstr node URLs originate from untrusted Nostr Kind 38421 events
  // (or wallet-backup imports), so a malicious relay can advertise a node
  // pointing at internal services. Block private/loopback/link-local IP
  // literals; HTTPS required so DNS-rebound hosts fail at the TLS layer
  // before our Cashu token leaves the device.
  if (!isValidExternalUrl(url)) {
    if (typeof console !== 'undefined') console.warn('[Nostr] Refusing Routstr node URL — must be public https://', url);
    return;
  }
  url = canonicalRoutstrUrl(url);
  const legacyKey = getCachedKey('labcharts-routstr-key');
  if (getSelectedNodeUrl() && canonicalRoutstrUrl(getSelectedNodeUrl()) !== url && /^(sk-|cashu)/.test(legacyKey || '')) {
    throw new Error('Save the existing node session before switching nodes');
  }
  if (getSelectedNodeUrl() !== url) clearRoutstrModelCaches();
  localStorage.setItem('labcharts-routstr-node', url);
  touchRoutstrSessionClock();
  dispatchAISettingsLocalChangedRuntime();
}

/** Clear node cache (force re-discovery on next call) */
export function clearNodeCache() {
  _cachedNodes = null;
  _cacheTime = 0;
  _discoveryInFlight = null;
}
