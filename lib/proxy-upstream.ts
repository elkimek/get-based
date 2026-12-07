import { readBoundedEnvInteger } from './runtime-env.js';

// Shared upstream lifecycle for every server-side proxy branch. Redirect
// validation, DNS pinning, cancellation, timeouts, and byte caps belong here
// so secret-bearing relays cannot accidentally bypass the generic safeguards.

import { fetchWithPinnedProxyDns } from './proxy-network.js';
import type { ProxyRequestOptions } from './proxy-network.js';
import { createErrorWithCode } from './error-utils.js';
import { isAllowedProxyUrl } from './proxy-policy.js';

const PROXY_REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);
const PROXY_MAX_REDIRECTS = 5;
const DEFAULT_PROXY_UPSTREAM_TIMEOUT_MS = 180_000;

export const PROXY_MAX_CREDENTIAL_RESPONSE_BYTES = 256 * 1024;

function proxyRuntimeError(code: string, message: string) {
  return createErrorWithCode(code, message);
}

function requestTooLargeError() {
  return proxyRuntimeError('PROXY_REQUEST_TOO_LARGE', 'Proxy request body too large');
}

function responseTooLargeError() {
  return proxyRuntimeError('PROXY_RESPONSE_TOO_LARGE', 'Proxy response exceeds size cap');
}

function redirectRequestOptions(status: number, options: ProxyRequestOptions): ProxyRequestOptions {
  const method = String(options.method || 'GET').toUpperCase();
  if (method === 'HEAD' || (status !== 303 && !((status === 301 || status === 302) && method === 'POST'))) {
    return options;
  }
  const headers = { ...(options.headers || {}) };
  for (const name of Object.keys(headers)) {
    if (['content-length', 'content-type'].includes(name.toLowerCase())) delete headers[name];
  }
  return { ...options, method: 'GET', headers, body: undefined };
}

function stripProxyCredentialHeaders(options: ProxyRequestOptions) {
  const headers = { ...(options.headers || {}) };
  for (const name of Object.keys(headers)) {
    if (['api-key', 'authorization', 'x-api-key', 'xi-api-key'].includes(name.toLowerCase())) {
      delete headers[name];
    }
  }
  return { ...options, headers };
}

async function discardResponseBody(response: Pick<ProxyTextSource, 'body'>) {
  try {
    await response.body?.cancel?.();
  } catch {}
}

function createUpstreamLifecycle(externalSignal: AbortSignal | null | undefined) {
  const timeoutMs = readBoundedEnvInteger(
    'PROXY_UPSTREAM_TIMEOUT_MS',
    DEFAULT_PROXY_UPSTREAM_TIMEOUT_MS,
    10,
    180_000,
  );
  const controller = new AbortController();
  let timedOut = false;
  let settled = false;
  const abortFromCaller = () => {
    controller.abort(externalSignal?.reason || proxyRuntimeError(
      'PROXY_CLIENT_ABORTED',
      'Proxy client disconnected',
    ));
  };
  if (externalSignal?.aborted) abortFromCaller();
  else externalSignal?.addEventListener?.('abort', abortFromCaller, { once: true });
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort(proxyRuntimeError('PROXY_UPSTREAM_TIMEOUT', 'Proxy upstream timed out'));
  }, timeoutMs);

  return {
    signal: controller.signal,
    mapError(error: unknown) {
      if (timedOut) {
        return proxyRuntimeError('PROXY_UPSTREAM_TIMEOUT', 'Proxy upstream timed out');
      }
      if (externalSignal?.aborted) {
        return proxyRuntimeError('PROXY_CLIENT_ABORTED', 'Proxy client disconnected');
      }
      return error;
    },
    settle() {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      externalSignal?.removeEventListener?.('abort', abortFromCaller);
    },
    abort(reason: unknown) {
      if (!controller.signal.aborted) controller.abort(reason);
    },
  };
}

function bindResponseLifecycle(response: Response, lifecycle: ReturnType<typeof createUpstreamLifecycle>, finalUrl: string) {
  if (NULL_BODY_STATUSES.has(response.status)) {
    void response.body?.cancel?.().catch(() => {});
    lifecycle.settle();
    const empty = new Response(null, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
    Object.defineProperty(empty, 'url', { value: finalUrl });
    return empty;
  }
  if (!response.body?.getReader || typeof ReadableStream !== 'function') {
    lifecycle.settle();
    if (response.url !== finalUrl) Object.defineProperty(response, 'url', { value: finalUrl });
    return response;
  }
  const reader = response.body.getReader();
  let settled = false;
  const settle = () => {
    if (settled) return;
    settled = true;
    lifecycle.settle();
  };
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          settle();
          controller.close();
          return;
        }
        controller.enqueue(value);
      } catch (error) {
        const mapped = lifecycle.mapError(error);
        settle();
        controller.error(mapped);
      }
    },
    async cancel(reason) {
      lifecycle.abort(reason instanceof Error ? reason : new Error('Proxy response cancelled'));
      try {
        await reader.cancel(reason);
      } finally {
        settle();
      }
    },
  });
  const bounded = new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
  Object.defineProperty(bounded, 'url', { value: finalUrl });
  return bounded;
}

// Fetch redirects manually so every destination passes the same SSRF policy.
// Credentialed/body-bearing cross-origin redirects are constrained so API
// secrets and request payloads never migrate to a new host. Safe GET redirects
// remain supported for ordinary product pages that canonicalize to `www`.
export async function fetchWithValidatedRedirects(initialUrl: string | URL, initialOptions: ProxyRequestOptions = {}, {
  signal: externalSignal,
  maxRedirects = PROXY_MAX_REDIRECTS,
  validateUrl,
}: {
  signal?: AbortSignal | undefined;
  maxRedirects?: number | undefined;
  validateUrl?: ((url: string) => boolean) | undefined;
} = {}) {
  const lifecycle = createUpstreamLifecycle(externalSignal);
  const redirectLimit = Number.isInteger(maxRedirects) && maxRedirects >= 0
    ? Math.min(maxRedirects, PROXY_MAX_REDIRECTS)
    : PROXY_MAX_REDIRECTS;
  let url = '';
  let options = { ...initialOptions };
  let redirects = 0;

  try {
    url = new URL(initialUrl).toString();
    while (true) {
      if (!isAllowedProxyUrl(url) || (validateUrl && !validateUrl(url))) {
        throw proxyRuntimeError('PROXY_REDIRECT_BLOCKED', 'Proxy redirect target not allowed');
      }
      const response = await fetchWithPinnedProxyDns(url, {
        ...options,
        redirect: 'manual',
        signal: lifecycle.signal,
      });

      if (!PROXY_REDIRECT_STATUSES.has(response.status)) {
        return bindResponseLifecycle(response, lifecycle, url);
      }
      const location = response.headers.get('location');
      if (!location) return bindResponseLifecycle(response, lifecycle, url);
      if (redirects >= redirectLimit) {
        await discardResponseBody(response);
        throw proxyRuntimeError('PROXY_REDIRECT_LIMIT', 'Proxy redirect limit exceeded');
      }

      let nextUrl;
      try {
        nextUrl = new URL(location, url).toString();
      } catch {
        await discardResponseBody(response);
        throw proxyRuntimeError('PROXY_REDIRECT_BLOCKED', 'Proxy redirect target not allowed');
      }
      if (!isAllowedProxyUrl(nextUrl) || (validateUrl && !validateUrl(nextUrl))) {
        await discardResponseBody(response);
        throw proxyRuntimeError('PROXY_REDIRECT_BLOCKED', 'Proxy redirect target not allowed');
      }
      let nextOptions = redirectRequestOptions(response.status, options);
      if (new URL(nextUrl).origin !== new URL(url).origin && nextOptions.body != null) {
        await discardResponseBody(response);
        throw proxyRuntimeError(
          'PROXY_CROSS_ORIGIN_BODY_REDIRECT',
          'Cross-origin proxy redirects with a request body are not allowed',
        );
      }
      if (new URL(nextUrl).origin !== new URL(url).origin) {
        nextOptions = stripProxyCredentialHeaders(nextOptions);
      }

      await discardResponseBody(response);
      options = nextOptions;
      url = nextUrl;
      redirects++;
    }
  } catch (error) {
    lifecycle.settle();
    throw lifecycle.mapError(error);
  }
}

interface ProxyTextSource { headers: Pick<Headers, 'get'>; body?: ReadableStream<Uint8Array> | null; text?: () => Promise<string> }

export async function readRequestTextWithCap(request: ProxyTextSource, maxBytes: number) {
  const contentLength = Number.parseInt(request.headers.get('content-length') || '0', 10);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    try {
      await request.body?.cancel?.();
    } catch {}
    throw requestTooLargeError();
  }
  const reader = request.body?.getReader?.();
  if (!reader) {
    const body = await request.text!();
    if (new TextEncoder().encode(body).length > maxBytes) throw requestTooLargeError();
    return body;
  }

  const decoder = new TextDecoder();
  let body = '';
  let bytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value?.byteLength || 0;
    if (bytes > maxBytes) {
      try {
        await reader.cancel();
      } catch {}
      throw requestTooLargeError();
    }
    body += decoder.decode(value, { stream: true });
  }
  return body + decoder.decode();
}

export async function readResponseTextWithCap(response: ProxyTextSource, maxBytes: number) {
  const contentLength = Number.parseInt(response.headers.get('content-length') || '0', 10);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await discardResponseBody(response);
    throw responseTooLargeError();
  }
  const reader = response.body?.getReader?.();
  if (!reader) {
    const body = await response.text!();
    if (new TextEncoder().encode(body).length > maxBytes) throw responseTooLargeError();
    return body;
  }

  const decoder = new TextDecoder();
  let body = '';
  let bytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value?.byteLength || 0;
    if (bytes > maxBytes) {
      try {
        await reader.cancel();
      } catch {}
      throw responseTooLargeError();
    }
    body += decoder.decode(value, { stream: true });
  }
  return body + decoder.decode();
}

export function capReadableStream(body: ReadableStream<Uint8Array> | null | undefined, maxBytes: number) {
  if (!body?.getReader || typeof ReadableStream !== 'function') return body;
  const reader = body.getReader();
  let bytes = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        bytes += value?.byteLength || 0;
        if (bytes > maxBytes) {
          try {
            await reader.cancel();
          } catch {}
          controller.error(responseTooLargeError());
          return;
        }
        controller.enqueue(value);
      } catch (error) {
        controller.error(error);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}
