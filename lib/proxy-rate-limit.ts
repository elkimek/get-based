import { readBoundedEnvInteger } from './runtime-env.js';

// Shared proxy abuse control. Hosted Vercel deployments can use a dedicated
// Vercel Blob store so the limit spans function instances. The single-process
// Node relay and explicitly opted-in deployments use a bounded in-process
// fallback.

import {
  BlobPreconditionFailedError,
  del as deleteBlobs,
  list as listBlobs,
  put as putBlob,
} from '@vercel/blob';
import type { ProxyCaller } from './proxy-policy.js';

export type ProxyRateLimitResult =
  | { limited: boolean; retryAfterSeconds: number; scope: 'distributed' | 'instance'; unavailable?: false }
  | { limited: false; unavailable: true; retryAfterSeconds: number; scope: 'unavailable' };
interface RateLimitBucket { count: number; resetAt: number }


const DEFAULT_PROXY_RATE_LIMIT_WINDOW_MS = 60_000;
const DEFAULT_PROXY_RATE_LIMIT_MAX = 300;
const MAX_DISTRIBUTED_RATE_LIMIT_SLOTS = 1_000;
const MAX_LOCAL_RATE_LIMIT_BUCKETS = 4_096;
const DISTRIBUTED_RATE_LIMIT_TIMEOUT_MS = 5_000;
const RATE_LIMIT_PREFIX = 'proxy-rate/v2/';
const RATE_LIMIT_CLEANUP_PREFIX = 'proxy-rate-cleanup/v2/';
const localRateLimitBuckets = new Map<string, RateLimitBucket>();

function normalizeRateLimitSubject(rawIp: string) {
  let ip = String(rawIp || '').trim().toLowerCase();
  if (!ip) return 'unknown-client';
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
  const zoneIndex = ip.indexOf('%');
  if (zoneIndex !== -1) ip = ip.slice(0, zoneIndex);
  if (ip.startsWith('::ffff:')) {
    const mapped = ip.slice('::ffff:'.length);
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(mapped)) return mapped;
  }
  if (!ip.includes(':')) return ip.slice(0, 128);
  const halves = ip.split('::');
  if (halves.length > 2) return ip.slice(0, 128);
  const parsePart = (part: string) => {
    if (!part) return [];
    const segs = part.split(':');
    const out: number[] = [];
    for (const seg of segs) {
      if (!/^[0-9a-f]{1,4}$/.test(seg)) return null;
      out.push(Number.parseInt(seg, 16));
    }
    return out;
  };
  const left = parsePart(halves[0]!);
  const right = halves.length === 2 ? parsePart(halves[1]!) : [];
  if (!left || !right) return ip.slice(0, 128);
  const total = left.length + right.length;
  const words = halves.length === 1
    ? (total === 8 ? left : null)
    : (total <= 7 ? [...left, ...new Array<number>(8 - total).fill(0), ...right] : null);
  if (!words) return ip.slice(0, 128);
  if (words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0 && words[4] === 0 && words[5] === 0xffff) {
    return `${(words[6]! >> 8) & 0xff}.${words[6]! & 0xff}.${(words[7]! >> 8) & 0xff}.${words[7]! & 0xff}`;
  }
  // Aggregate IPv6 clients at /64 so rotating interface identifiers cannot bypass rate limits.
  return `${words.slice(0, 4).map(w => w.toString(16).padStart(4, '0')).join(':')}::/64`;
}

export function getProxyRateLimitSubject(req: Pick<ProxyCaller, 'headers'>) {
  const forwarded = req.headers.get('x-vercel-forwarded-for')
    || req.headers.get('x-forwarded-for')
    || '';
  const ip = forwarded.split(',')[0]?.trim()
    || req.headers.get('x-real-ip')
    || req.headers.get('cf-connecting-ip')
    || 'unknown-client';
  return normalizeRateLimitSubject(ip);
}

async function sha256Hex(value: unknown) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value || '')));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function windowStartFor(now: number, windowMs: number) {
  return Math.floor(now / windowMs) * windowMs;
}

function windowPrefix(subjectHash: string, windowStart: number) {
  return `${RATE_LIMIT_PREFIX}${windowStart}/${subjectHash}/`;
}

function markerPath(subjectHash: string, windowStart: number, slot: number) {
  return `${windowPrefix(subjectHash, windowStart)}${slot}.json`;
}

function randomSlot(maxRequests: number) {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  return bytes[0]! % maxRequests;
}

function isSlotConflict(error: unknown) {
  return error instanceof BlobPreconditionFailedError
    || /precondition|already exists|overwrite/i.test(String((error as { message?: unknown } | null | undefined)?.message || ''));
}

function cleanupLeasePath(windowStart: number) {
  return `${RATE_LIMIT_CLEANUP_PREFIX}${windowStart}.json`;
}

function markerWindowStart(pathname: unknown, prefix: string) {
  const relative = String(pathname || '').slice(prefix.length);
  return Number(relative.split('/')[0]?.replace(/\.json$/, ''));
}

const MAX_CLEANUP_PAGES_PER_REQUEST = 2;
const inFlightCleanups = new Map<number, Promise<void>>();

async function deleteExpiredPrefix(prefix: string, currentWindowStart: number, token: string, abortSignal: AbortSignal) {
  let cursor: string | undefined;
  let pages = 0;
  let reachedCurrentWindow = false;
  do {
    // The SDK omits an undefined cursor from its query; preserve the original options object.
    const page = await listBlobs({ prefix, cursor, limit: 1_000, token, abortSignal } as Parameters<typeof listBlobs>[0]);
    const stale: string[] = [];
    for (const blob of page.blobs || []) {
      const windowStart = markerWindowStart(blob.pathname, prefix);
      if (Number.isFinite(windowStart) && windowStart < currentWindowStart) {
        stale.push(blob.pathname);
      } else if (Number.isFinite(windowStart) && windowStart >= currentWindowStart) {
        reachedCurrentWindow = true;
        break;
      }
    }
    if (stale.length) await deleteBlobs(stale, { token, abortSignal });
    if (reachedCurrentWindow) return true;
    cursor = page.hasMore ? page.cursor : undefined;
    pages++;
  } while (cursor && pages < MAX_CLEANUP_PAGES_PER_REQUEST);
  return !cursor;
}

async function runCleanupExpiredMarkers(currentWindowStart: number, token: string, abortSignal: AbortSignal) {
  const completionPath = cleanupLeasePath(currentWindowStart);
  const completion = await listBlobs({
    prefix: completionPath,
    limit: 1,
    token,
    abortSignal,
  });
  if ((completion.blobs || []).some(blob => blob.pathname === completionPath)) {
    return;
  }

  // Write the completion marker only after both global sweeps completely drain.
  // Bounding pages per request avoids 5s fail-closed outages under traffic spikes.
  const markersDrained = await deleteExpiredPrefix(
    RATE_LIMIT_PREFIX,
    currentWindowStart,
    token,
    abortSignal,
  );
  const cleanupDrained = await deleteExpiredPrefix(
    RATE_LIMIT_CLEANUP_PREFIX,
    currentWindowStart,
    token,
    abortSignal,
  );
  if (!markersDrained || !cleanupDrained) return;
  try {
    await putBlob(completionPath, '{}', {
      access: 'private',
      addRandomSuffix: false,
      allowOverwrite: false,
      cacheControlMaxAge: 60,
      contentType: 'application/json',
      token,
      abortSignal,
    });
  } catch (error) {
    if (!isSlotConflict(error)) throw error;
  }
}

async function cleanupExpiredMarkers(currentWindowStart: number, token: string, abortSignal: AbortSignal) {
  const existing = inFlightCleanups.get(currentWindowStart);
  if (existing) {
    await existing;
    return;
  }
  const sweep = runCleanupExpiredMarkers(currentWindowStart, token, abortSignal)
    .finally(() => { if (inFlightCleanups.get(currentWindowStart) === sweep) inFlightCleanups.delete(currentWindowStart); });
  inFlightCleanups.set(currentWindowStart, sweep);
  await sweep;
}

async function enforceDistributedRateLimit(
  subject: string,
  now: number,
  windowMs: number,
  maxRequests: number,
  token: string,
  abortSignal: AbortSignal,
): Promise<ProxyRateLimitResult> {
  const subjectHash = await sha256Hex(subject);
  const windowStart = windowStartFor(now, windowMs);
  const resetAt = windowStart + windowMs;
  const prefix = windowPrefix(subjectHash, windowStart);
  // Cleanup is a fail-closed prerequisite, not post-request maintenance.
  // A request that receives 503 because cleanup failed must not consume one
  // of the client's atomic slots.
  await cleanupExpiredMarkers(windowStart, token, abortSignal);
  const page = await listBlobs({
    prefix,
    limit: Math.min(maxRequests + 1, 1_000),
    token,
    abortSignal,
  });
  const occupied = new Set<number>();
  for (const blob of page.blobs || []) {
    const match = String(blob.pathname || '').slice(prefix.length).match(/^(\d+)\.json$/);
    if (match) occupied.add(Number(match[1]));
  }
  if (occupied.size >= maxRequests) {
    return {
      limited: true,
      retryAfterSeconds: Math.max(1, Math.ceil((resetAt - now) / 1000)),
      scope: 'distributed',
    };
  }

  const offset = randomSlot(maxRequests);
  for (let attempt = 0; attempt < maxRequests; attempt++) {
    const slot = (offset + attempt) % maxRequests;
    if (occupied.has(slot)) continue;
    try {
      await putBlob(markerPath(subjectHash, windowStart, slot), '{}', {
        access: 'private',
        addRandomSuffix: false,
        allowOverwrite: false,
        cacheControlMaxAge: 60,
        contentType: 'application/json',
        token,
        abortSignal,
      });
      return {
        limited: false,
        retryAfterSeconds: Math.max(1, Math.ceil((resetAt - now) / 1000)),
        scope: 'distributed',
      };
    } catch (error) {
      if (isSlotConflict(error)) continue;
      throw error;
    }
  }

  return {
    limited: true,
    retryAfterSeconds: Math.max(1, Math.ceil((resetAt - now) / 1000)),
    scope: 'distributed',
  };
}

function enforceLocalRateLimit(subject: string, now: number, windowMs: number, maxRequests: number): ProxyRateLimitResult {
  let bucket = localRateLimitBuckets.get(subject);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + windowMs };
  }
  bucket.count++;
  localRateLimitBuckets.set(subject, bucket);

  if (localRateLimitBuckets.size > MAX_LOCAL_RATE_LIMIT_BUCKETS) {
    for (const [key, candidate] of localRateLimitBuckets) {
      if (candidate.resetAt <= now || localRateLimitBuckets.size > MAX_LOCAL_RATE_LIMIT_BUCKETS) {
        localRateLimitBuckets.delete(key);
      }
    }
  }

  return {
    limited: bucket.count > maxRequests,
    retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
    scope: 'instance',
  };
}

export async function enforceProxyRateLimit(
  req: Pick<ProxyCaller, 'headers'>, { allowInstanceFallback = false }: { allowInstanceFallback?: boolean } = {},
): Promise<ProxyRateLimitResult> {
  const now = Date.now();
  const windowMs = readBoundedEnvInteger(
    'PROXY_RATE_LIMIT_WINDOW_MS',
    DEFAULT_PROXY_RATE_LIMIT_WINDOW_MS,
    1_000,
    60 * 60 * 1000,
  );
  const maxRequests = readBoundedEnvInteger(
    'PROXY_RATE_LIMIT_MAX',
    DEFAULT_PROXY_RATE_LIMIT_MAX,
    1,
    MAX_DISTRIBUTED_RATE_LIMIT_SLOTS,
  );
  const subject = getProxyRateLimitSubject(req);
  const env = typeof process !== 'undefined' ? process.env || {} : {};
  // Never reuse the profile-sharing store implicitly. Proxy and voice traffic
  // is much higher volume and its per-request markers can otherwise exhaust
  // the Blob operations needed to create and read encrypted profile shares.
  const token = env.PROXY_RATE_LIMIT_BLOB_TOKEN || '';

  if (token) {
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort(new Error('Proxy distributed rate limit timed out'));
    }, DISTRIBUTED_RATE_LIMIT_TIMEOUT_MS);
    try {
      return await enforceDistributedRateLimit(
        subject,
        now,
        windowMs,
        maxRequests,
        token,
        controller.signal,
      );
    } finally {
      clearTimeout(timeout);
    }
  }
  if (env.VERCEL && env.PROXY_ALLOW_INSTANCE_RATE_LIMIT !== '1' && !allowInstanceFallback) {
    return {
      limited: false,
      unavailable: true,
      retryAfterSeconds: 60,
      scope: 'unavailable',
    };
  }
  return enforceLocalRateLimit(subject, now, windowMs, maxRequests);
}
