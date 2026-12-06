// api-transport.js - Shared AI API fetch retry and stream timeout helpers

import { getErrorMessage, getErrorName } from './caught-error.js';
import { getProxyApiUrl } from './proxy-runtime.js';
import { isDebugMode } from './utils.js';
import { HOSTED_PLAINTEXT_RELAY_MESSAGE, isOfficialGetbasedHost } from './url-safety.js';

export interface ApiStreamReader<T> {
  read(): Promise<ReadableStreamReadResult<T>>;
  cancel(): unknown;
}
export type ApiRequestOptions = RequestInit & { signal: AbortSignal };
export type ApiRequestFetch = (url: RequestInfo | URL, options: ApiRequestOptions) => Promise<Response>;
export interface ApiRetryOptions {
  retries?: number;
  useProxy?: boolean;
  requestTimeoutMs?: number;
  proxyFetch?: ApiRequestFetch;
  directFetch?: ApiRequestFetch;
  debug?: () => boolean;
}

// Mid-stream stall timeout. Streaming SSE / NDJSON readers can hang
// indefinitely on `reader.read()` if the network drops between chunks
// (airplane-mode toggle, lost cell signal, server crash without close).
// Wrap each read in this helper so the loop fails loud after 30 s of
// silence instead of leaving the chat message stuck in "typing..." forever.
// Cancels the reader on timeout so the connection releases.
export const STREAM_STALL_TIMEOUT_MS = 30000;
// First-read allowance for local inference servers: prompt prefill legitimately
// produces zero stream bytes for many minutes on long inputs (a dense 31B on
// Apple silicon prefills ~11k tokens in ~5 minutes), which is silence the 30s
// guard would misread as a dead connection. Connection-level failures are
// still caught by the initial-response timeout, and the user can always Stop.
export const LOCAL_AI_FIRST_TOKEN_STALL_MS = 900000;
export function readWithStallTimeout<T>(reader: ApiStreamReader<T>, label = 'AI stream', timeoutMs = STREAM_STALL_TIMEOUT_MS) {
  return new Promise<ReadableStreamReadResult<T>>((resolve, reject) => {
    const timer = setTimeout(() => {
      try { Promise.resolve(reader.cancel()).catch(() => {}); } catch (e) {}
      reject(new Error(`${label} stalled — no data for ${Math.round(timeoutMs / 1000)}s. Check your connection, tap Stop in the chat header, then try again.`));
    }, timeoutMs);
    reader.read().then(
      (result) => { clearTimeout(timer); resolve(result); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}

// Initial-response timeout for AI API calls. Browsers without explicit
// timeouts can hang for minutes on a stalled connection (airplane mode,
// dropped cell signal, server unresponsive) before the OS TCP layer
// gives up. 60s is generous for slow models (long prompts still respond
// within ~10s) but short enough to surface offline state quickly.
export const FETCH_REQUEST_TIMEOUT_MS = 60000;
export const AI_IMPORT_REQUEST_TIMEOUT_MS = 180000;

/** Settle a caller-owned wait on abort even when an SDK cannot accept a signal. */
export function waitForAbort<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending;
  return new Promise<T>((resolve, reject) => {
    const cleanup = () => signal.removeEventListener('abort', onAbort);
    const onAbort = () => {cleanup(); reject(signal.reason ?? new DOMException('Operation cancelled.', 'AbortError'));};
    if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, {once: true});
    // Always observe late settlement, including rejection after cancellation.
    pending.then(value => {cleanup(); resolve(value);}, error => {cleanup(); reject(error);});
  });
}

export function createProxyFetch(shouldUseProxy: () => boolean) {
  return function proxyFetch(url: RequestInfo | URL, options: RequestInit) {
    if (!shouldUseProxy()) return fetch(url, options);
    if (isOfficialGetbasedHost()) return Promise.reject(new Error(HOSTED_PLAINTEXT_RELAY_MESSAGE));
    // Extract headers (minus Content-Type which the proxy sets) and body.
    const { 'Content-Type': _ct, ...fwdHeaders } = (options.headers as Record<string, unknown> | null | undefined) || {};
    const proxyBody = {
      url,
      headers: fwdHeaders,
      body: options.body, // already JSON string
    };
    return fetch(getProxyApiUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(proxyBody),
      signal: options.signal,
    } as RequestInit);
  };
}

export function createInitialResponseTimeout(options: RequestInit, requestTimeoutMs: number) {
  const timeoutMs = Number.isFinite(requestTimeoutMs) && requestTimeoutMs > 0 ? requestTimeoutMs : FETCH_REQUEST_TIMEOUT_MS;
  const timeoutController = new AbortController();
  const timeoutId = setTimeout(() => {
    timeoutController.abort(new DOMException('The operation timed out.', 'TimeoutError'));
  }, timeoutMs);
  const timeoutSig = timeoutController.signal;
  let signal;
  if (!options.signal) {
    signal = timeoutSig;
  } else if (typeof AbortSignal.any === 'function') {
    signal = AbortSignal.any([options.signal, timeoutSig]);
  } else {
    // Manual polyfill for browsers without AbortSignal.any (Safari
    // <17.4, etc.). Without this the request timeout would silently
    // disappear when the caller passed their own signal - exactly
    // the "hang on flaky network" regression this code is meant to
    // prevent. Don't trust the .any check alone.
    const ctl = new AbortController();
    const fwd = (sig: AbortSignal) => sig.addEventListener('abort', () => ctl.abort(sig.reason), { once: true });
    if (options.signal.aborted) ctl.abort(options.signal.reason);
    else fwd(options.signal);
    if (timeoutSig.aborted) ctl.abort(timeoutSig.reason);
    else fwd(timeoutSig);
    signal = ctl.signal;
  }
  return {
    fetchOptions: { ...options, signal },
    clearRequestTimeout() { clearTimeout(timeoutId); },
  };
}

const MAX_RETRY_AFTER_MS = 60000;

export function parseRetryAfterMs(headerValue: string | null, maxMs = MAX_RETRY_AFTER_MS): number {
  const raw = String(headerValue || '').trim();
  if (!raw) return 0;
  if (/^-?\d+(?:\.\d+)?$/.test(raw)) {
    const seconds = Number(raw);
    if (!Number.isFinite(seconds) || seconds <= 0) return 0;
    return Math.min(Math.round(seconds * 1000), maxMs);
  }
  const parsedDate = Date.parse(raw);
  if (!Number.isFinite(parsedDate)) return 0;
  const deltaMs = parsedDate - Date.now();
  if (!Number.isFinite(deltaMs) || deltaMs <= 0) return 0;
  return Math.min(deltaMs, maxMs);
}

function sleepWithAbort(delayMs: number, signal?: AbortSignal | null): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(signal.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
  }
  if (!Number.isFinite(delayMs) || delayMs <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function fetchWithRetry(
  url: RequestInfo | URL,
  options: RequestInit,
  {
    retries = 2,
    useProxy = true,
    requestTimeoutMs = FETCH_REQUEST_TIMEOUT_MS,
    proxyFetch = fetch,
    directFetch = fetch,
    debug = isDebugMode,
  }: ApiRetryOptions = {},
) {
  const fetchFn = useProxy ? proxyFetch : directFetch;
  for (let i = 0; i <= retries; i++) {
    let res;
    const requestState = createInitialResponseTimeout(options, requestTimeoutMs);
    try {
      res = await fetchFn(url, requestState.fetchOptions);
    } catch (e) {
      // User-initiated abort - surface immediately without retry.
      if (options.signal?.aborted) throw e;
      // Transient network errors: TypeError ("Failed to fetch") from a
      // dropped connection, or timeout abort from FETCH_REQUEST_TIMEOUT_MS.
      // Retry with backoff before giving up - matches the airplane-mode
      // toggle pattern where one attempt fails but the next succeeds.
      const isTimeout = getErrorName(e) === 'TimeoutError' || (getErrorName(e) === 'AbortError' && !options.signal?.aborted);
      const isNetwork = e instanceof TypeError || /Failed to fetch|Load failed|NetworkError/.test(getErrorMessage(e, ''));
      if ((isTimeout || isNetwork) && i < retries) {
        const delay = (i + 1) * 1500; // 1.5s, 3s
        if (debug()) console.log(`[API] Network error ${getErrorName(e) || getErrorMessage(e)}, retry ${i + 1}/${retries} in ${delay}ms`);
        await sleepWithAbort(delay, options.signal);
        continue;
      }
      if (isTimeout) {
        const timeoutMs = Number.isFinite(requestTimeoutMs) && requestTimeoutMs > 0 ? requestTimeoutMs : FETCH_REQUEST_TIMEOUT_MS;
        throw new Error(`request timed out after ${Math.round(timeoutMs / 1000)}s — check your network`);
      }
      throw e;
    } finally {
      // The timeout protects only the wait for response headers. Leaving its
      // signal armed after fetch() resolves aborts legitimate long streams.
      // The caller's signal remains composed into fetchOptions.signal, so the
      // Stop button can still cancel the response body at any time.
      requestState.clearRequestTimeout();
    }
    if (res.status !== 429 || i === retries) return res;
    const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
    const delay = Math.min(Math.max(retryAfterMs, (i + 1) * 5000), MAX_RETRY_AFTER_MS);
    if (debug()) console.log(`[API] Rate limited, retry ${i + 1}/${retries} in ${delay / 1000}s`);
    await sleepWithAbort(delay, options.signal);
  }
  throw new Error('request retry loop exhausted unexpectedly');
}
