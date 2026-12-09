// tinfoil-secure-fetch.js - Verified EHBP transport with plaintext proxy-error preservation.

import { SecureClient } from '../vendor/tinfoil-browser.js';
import {
  Identity,
  KeyConfigMismatchError,
  PROTOCOL,
  decryptResponseWithToken,
  extractSessionRecoveryToken,
} from '../vendor/ehbp-browser.js';

export interface TinfoilSecureOptions {
  baseUrl: string;
  attestationBundleURL?: string; enclaveURL?: string; configRepo?: string;
}

interface TinfoilClientContext {
  client: SecureClient;
  verification: ReturnType<SecureClient['getVerificationDocument']>;
  reattestPromise: Promise<void> | null;
}
interface NormalizedFetchArgs { url: string; init?: RequestInit | undefined }

const clientCache = new Map<string, Promise<TinfoilClientContext>>();
const ATTESTATION_REFRESH_TIMEOUT_MS = 15_000;
const MAX_ATTESTATION_BUNDLE_BYTES = 1_048_576;

function normalizeBaseUrl(value: string) {
  return String(value || '').replace(/\/+$/, '');
}

function resolveOptions(options: TinfoilSecureOptions) {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  if (!baseUrl) throw new Error('Tinfoil proxy base URL is required');
  return { ...options, baseUrl };
}

function optionsCacheKey(options: TinfoilSecureOptions) {
  return JSON.stringify(resolveOptions(options));
}

async function consumeBoundedResponse(response: Response, maxBytes: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const declared = Number(response.headers?.get?.('content-length') || 0);
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error('Tinfoil attestation bundle exceeded size limit');
  }
  if (!response.body?.getReader) {
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > maxBytes) {
      throw new Error('Tinfoil attestation bundle exceeded size limit');
    }
    return;
  }
  const reader = response.body.getReader();
  const onAbort = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', onAbort, { once: true });
  let total = 0;
  try {
    while (true) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          throw new Error('Tinfoil attestation bundle exceeded size limit');
        }
      }
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
    try { await reader.cancel(); } catch {}
  }
}

/**
 * Force the browser HTTP cache to refresh a custom attestation bundle before
 * re-attesting after an enclave key rotation. SecureClient verifies the bundle
 * again itself; this preflight only prevents its subsequent fetch from reusing
 * the stale response that caused the key-config mismatch.
 */
async function refreshAttestationBundleCache(options: TinfoilSecureOptions, signal?: AbortSignal) {
  if (!options.attestationBundleURL) return;
  signal?.throwIfAborted();
  const attestationURL = `${normalizeBaseUrl(options.attestationBundleURL)}/attestation`;
  const timeoutController = new AbortController();
  const onCallerAbort = () => timeoutController.abort(signal?.reason);
  signal?.addEventListener('abort', onCallerAbort, { once: true });
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeoutId = setTimeout(() => {
      const error = new Error('Tinfoil attestation bundle refresh timed out');
      timeoutController.abort(error);
      reject(error);
    }, ATTESTATION_REFRESH_TIMEOUT_MS);
  });
  try {
    const work = (async () => {
      const fetchInit: RequestInit = signal
        ? { cache: 'reload', redirect: 'error', signal: timeoutController.signal }
        : { cache: 'reload', redirect: 'error' };
      const response = await fetch(attestationURL, fetchInit);
      if (!response.ok) {
        throw new Error(`Failed to refresh Tinfoil attestation bundle: HTTP ${response.status}`);
      }
      // Fully consume the response so the browser can commit the refreshed entry.
      await consumeBoundedResponse(response, MAX_ATTESTATION_BUNDLE_BYTES, timeoutController.signal);
    })();
    await Promise.race([work, timeoutPromise]);
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId);
    signal?.removeEventListener('abort', onCallerAbort);
  }
}

async function prepareTinfoilClient(options: TinfoilSecureOptions) {
  const resolved = resolveOptions(options);
  const key = optionsCacheKey(resolved);
  let pending = clientCache.get(key);
  if (!pending) {
    pending = (async () => {
      const client = new SecureClient({
        baseURL: resolved.baseUrl,
        attestationBundleURL: resolved.attestationBundleURL,
        enclaveURL: resolved.enclaveURL,
        configRepo: resolved.configRepo,
        transport: 'ehbp',
      } as ConstructorParameters<typeof SecureClient>[0]);
      await client.ready();
      const verification = client.getVerificationDocument();
      if (!verification?.securityVerified || !verification?.hpkePublicKey) {
        throw new Error('Tinfoil attestation did not produce a verified EHBP key');
      }
      return { client, verification, reattestPromise: null };
    })();
    clientCache.set(key, pending);
  }
  try {
    return await pending;
  } catch (error) {
    clientCache.delete(key);
    throw error;
  }
}

async function bufferReadableStream(stream: ReadableStream): Promise<Uint8Array<ArrayBuffer>> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        const bytes = value instanceof Uint8Array
          ? value
          : ArrayBuffer.isView(value)
            ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
            : new Uint8Array(value as ArrayBuffer);
        chunks.push(bytes);
        total += bytes.byteLength;
      }
    }
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  const buffered = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    buffered.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return buffered;
}

async function normalizeFetchArgs(input: RequestInfo | URL, init: RequestInit | undefined): Promise<NormalizedFetchArgs> {
  if (typeof input === 'string' || input instanceof URL) {
    const url = typeof input === 'string' ? input : input.toString();
    if (init?.body instanceof ReadableStream) {
      return { url, init: { ...init, body: await bufferReadableStream(init.body) } };
    }
    return { url, init };
  }
  if (init?.body !== undefined) {
    const body = init.body instanceof ReadableStream
      ? await bufferReadableStream(init.body)
      : init.body;
    return {
      url: input.url,
      init: {
        method: input.method,
        headers: new Headers(input.headers),
        redirect: input.redirect,
        signal: input.signal,
        ...init,
        body,
      },
    };
  }
  const cloned = input.clone();
  const bufferedBody = cloned.body !== null ? new Uint8Array(await cloned.arrayBuffer()) : null;
  return {
    url: cloned.url,
    init: {
      method: cloned.method,
      headers: new Headers(cloned.headers),
      redirect: cloned.redirect,
      signal: cloned.signal,
      ...init,
      ...(bufferedBody !== null ? { body: bufferedBody } : {}),
    },
  };
}

async function isKeyConfigMismatchResponse(response: Response) {
  if (response.status !== 422) return false;
  const mediaType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  if (mediaType !== PROTOCOL.PROBLEM_JSON_MEDIA_TYPE) return false;
  try {
    const text = await response.clone().text();
    if (text.length > 65_536) return false;
    const problem = JSON.parse(text) as { type?: unknown } | null;
    return problem?.type === PROTOCOL.KEY_CONFIG_PROBLEM_TYPE;
  } catch {
    return false;
  }
}

async function fetchEhbpOnce(context: TinfoilClientContext, options: TinfoilSecureOptions, normalized: NormalizedFetchArgs) {
  const resolved = resolveOptions(options);
  const baseURL = context.client.getBaseURL?.() || resolved.baseUrl;
  const enclaveURL = context.client.getEnclaveURL?.() || '';
  const baseOrigin = new URL(baseURL).origin;
  const allowedOrigins = new Set([baseOrigin]);
  if (enclaveURL) allowedOrigins.add(new URL(enclaveURL).origin);

  const targetUrl = new URL(normalized.url, baseURL);
  if (!allowedOrigins.has(targetUrl.origin)) {
    throw new Error(`Refusing Tinfoil request to unverified origin ${targetUrl.origin}`);
  }

  const headers = new Headers(normalized.init?.headers);
  if (enclaveURL && new URL(enclaveURL).origin !== baseOrigin) {
    headers.set('X-Tinfoil-Enclave-Url', enclaveURL);
  }
  const requestInit = {
    method: normalized.init?.method || 'GET',
    headers,
    body: normalized.init?.body,
    redirect: 'error' as RequestRedirect,
    signal: normalized.init?.signal,
    duplex: 'half',
  } as RequestInit & { duplex?: string };
  const request = new Request(targetUrl.toString(), requestInit);
  const serverIdentity = await Identity.fromPublicKeyHex(context.verification.hpkePublicKey);
  const encrypted = await serverIdentity.encryptRequestWithContext(request);
  const response = await fetch(encrypted.request, {
    signal: normalized.init?.signal,
    redirect: 'error',
  } as RequestInit);

  if (await isKeyConfigMismatchResponse(response)) {
    throw new KeyConfigMismatchError('EHBP key configuration mismatch');
  }
  if (!encrypted.context) return response;
  if (!response.headers.get(PROTOCOL.RESPONSE_NONCE_HEADER)) {
    if (response.status >= 400) return response;
    throw new Error(`Missing ${PROTOCOL.RESPONSE_NONCE_HEADER} on successful Tinfoil response`);
  }
  const token = await extractSessionRecoveryToken(encrypted.context);
  return decryptResponseWithToken(response, token);
}

async function reattestClient(context: TinfoilClientContext, options: TinfoilSecureOptions, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (!context.reattestPromise) {
    let pending: Promise<void> | null = null;
    pending = (async () => {
      try {
        await refreshAttestationBundleCache(options);
        context.client.reset();
        await context.client.ready();
        const nextVerification = context.client.getVerificationDocument();
        if (!nextVerification?.securityVerified || !nextVerification?.hpkePublicKey) {
          throw new Error('Tinfoil re-attestation did not produce a verified EHBP key');
        }
        context.verification = nextVerification;
      } catch (reattestError) {
        clientCache.delete(optionsCacheKey(options));
        throw reattestError;
      } finally {
        if (context.reattestPromise === pending) context.reattestPromise = null;
      }
    })();
    context.reattestPromise = pending;
  }
  if (!signal) {
    await context.reattestPromise;
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    if (signal.aborted) { onAbort(); return; }
    signal.addEventListener('abort', onAbort, { once: true });
    context.reattestPromise!.then(
      () => { signal.removeEventListener('abort', onAbort); resolve(); },
      error => { signal.removeEventListener('abort', onAbort); reject(error); },
    );
  });
}

/**
 * Attest a Tinfoil enclave and return an EHBP fetch bound to the verified proxy/enclave origins.
 * Plaintext proxy-side errors are returned unchanged because only the enclave can encrypt replies.
 */
export async function createTinfoilSecureFetch(options: TinfoilSecureOptions) {
  const context = await prepareTinfoilClient(options);
  return {
    get verification() {
      return context.verification;
    },
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const normalized = await normalizeFetchArgs(input, init);
      try {
        return await fetchEhbpOnce(context, options, normalized);
      } catch (error) {
        if (!(error instanceof KeyConfigMismatchError)) throw error;
        await reattestClient(context, options, normalized.init?.signal ?? undefined);
        try {
          return await fetchEhbpOnce(context, options, normalized);
        } catch (retryError) {
          if (retryError instanceof KeyConfigMismatchError) {
            clientCache.delete(optionsCacheKey(options));
            context.client.reset();
          }
          throw retryError;
        }
      }
    },
  };
}

export function clearTinfoilSecureFetchCache() {
  for (const pending of clientCache.values()) {
    pending.then(context => context.client.reset?.()).catch(() => {});
  }
  clientCache.clear();
}
