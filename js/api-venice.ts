// api-venice.js - Venice provider adapter, including E2EE mode.

import { AIToolsUnsupportedError } from '../shared/ai-tool-protocol.js';
import { getErrorMessage, getErrorName } from './caught-error.js';
import { readWithStallTimeout, waitForAbort } from './api-transport.js';
import {
  getVeniceE2EE,
  getVeniceKey,
  getVeniceModel,
  isE2EEModel,
  readStoredArray,
  syncVeniceModelSelection,
  veniceModelsCacheStale,
} from './api-provider-storage.js';
import { fetchVeniceModels } from './api-models.js';
import { getProxyApiUrl } from './proxy-runtime.js';
import {
  callOpenAICompatibleAPI,
  fetchWithApiRetry,
  isTokenLimitFinish,
  redactApiSecretText,
} from './api-openai-compatible.js';

import type { ProviderRequestOptions } from './api-openai-compatible.js';
import type { createVeniceE2EE } from '../vendor/venice-e2ee.js';

type VeniceClient = ReturnType<typeof createVeniceE2EE>;
interface VeniceApiWindow {
  _veniceE2EE?: VeniceClient;
  _veniceE2EEDcapRequired?: boolean; _veniceE2EEGpuRequired?: boolean;
  _veniceAttestation?: unknown; _veniceLastStreamDiagnostics?: unknown;
}
let _veniceE2EEKey: string | null = null;
const _veniceE2EEClients = new Map<string, VeniceClient>();
const VENICE_MAX_SSE_BUFFER = 4 * 1024 * 1024;
interface EncryptedChoice {
  finish_reason?: unknown; native_finish_reason?: unknown;
  message?: { content?: string; reasoning_content?: string };
  delta?: { content?: string; reasoning_content?: string };
}
interface EncryptedResponse { choices?: EncryptedChoice[]; error?: { message?: unknown };
  usage?: { prompt_tokens?: number; completion_tokens?: number } }
interface EncryptedRequest extends Record<string, unknown> { reasoning?: { enabled: boolean };
  reasoning_effort?: string; stream_options?: { include_usage: boolean } }
interface StreamDiagnostics { model: string; eventCount: number; contentChunks: number; reasoningChunks: number;
  deltaFields: string[]; finishReason: unknown; usageSeen: boolean; doneSeen: boolean; status: string }
const apiWindow = (typeof window !== 'undefined' ? window : {}) as VeniceApiWindow;

const VENICE_ATTESTATION_RETRY_DELAYS_MS = [250, 750];
const NVIDIA_NRAS_GPU_URL = 'https://nras.attestation.nvidia.com/v3/attest/gpu';

/**
 * NVIDIA's GPU endpoint rejects browser CORS preflights. Relay only the fixed
 * NRAS request through the same-origin proxy; signed-token/JWKS verification
 * still runs in this browser after the response returns.
 * @param {string | URL} url
 * @param {RequestInit} [options]
 */
function fetchVeniceNrasAttestation(url: RequestInfo | URL, options: RequestInit = {}) {
  if (String(url) !== NVIDIA_NRAS_GPU_URL || String(options.method || '').toUpperCase() !== 'POST'
      || typeof options.body !== 'string') {
    return Promise.reject(new Error('Blocked unexpected NVIDIA NRAS proxy request'));
  }
  return fetch(getProxyApiUrl(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      url: NVIDIA_NRAS_GPU_URL,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: options.body,
    }),
    signal: options.signal,
  } as RequestInit);
}

function veniceAttestationStatus(error: unknown) {
  const match = getErrorMessage(error).match(
    /(?:TEE attestation failed|NRAS rejected the GPU evidence) \((502|503|504)\)/i
  );
  return match?.[1] || '';
}

function veniceRetryAbortError(signal: AbortSignal | undefined) {
  return signal?.reason instanceof Error
    ? signal.reason
    : new DOMException('Venice E2EE request cancelled.', 'AbortError');
}

/**
 * @param {number} delayMs
 * @param {AbortSignal | undefined} signal
 * @returns {Promise<void>}
 */
function waitForVeniceAttestationRetry(delayMs: number, signal: AbortSignal | undefined): Promise<void> {
  if (!signal) return new Promise(resolve => setTimeout(resolve, delayMs));
  if (signal.aborted) return Promise.reject(veniceRetryAbortError(signal));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(veniceRetryAbortError(signal));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function createVeniceE2EESessionWithRetry(client: VeniceClient, modelId: string, signal: AbortSignal | undefined) {
  for (let attempt = 0; attempt <= VENICE_ATTESTATION_RETRY_DELAYS_MS.length; attempt++) {
    try {
      if (signal?.aborted) throw veniceRetryAbortError(signal);
      return await waitForAbort(client.createSession(modelId), signal);
    } catch (error) {
      if (signal?.aborted) throw veniceRetryAbortError(signal);
      const status = veniceAttestationStatus(error);
      if (!status) throw error;
      if (attempt === VENICE_ATTESTATION_RETRY_DELAYS_MS.length) {
        throw new Error(`Venice E2EE attestation stayed unavailable (${status}) after ${attempt + 1} attempts. Retry shortly or choose another E2EE model.`);
      }
      await waitForVeniceAttestationRetry(VENICE_ATTESTATION_RETRY_DELAYS_MS[attempt]!, signal);
    }
  }
  throw new Error('Venice E2EE attestation retry ended unexpectedly.');
}

export function clearVeniceE2EESession() {
  let cleared = false;
  const seen = new Set<unknown>();
  const clearClient = (client: VeniceClient | undefined) => {
    if (!client || seen.has(client)) return;
    seen.add(client);
    if (typeof client.clearSession === 'function') {
      client.clearSession();
      cleared = true;
    }
  };
  try {
    for (const client of _veniceE2EEClients.values()) clearClient(client);
    const liveWindow = typeof window !== 'undefined' ? (window as unknown as VeniceApiWindow) : null;
    clearClient(apiWindow._veniceE2EE);
    if (liveWindow && liveWindow !== apiWindow) clearClient(liveWindow._veniceE2EE);
  } finally {
    _veniceE2EEClients.clear();
    delete apiWindow._veniceE2EE;
    apiWindow._veniceAttestation = null;
    if (typeof window !== 'undefined') {
      const liveWindow = window as unknown as VeniceApiWindow;
      delete liveWindow._veniceE2EE;
      liveWindow._veniceAttestation = null;
    }
    _veniceE2EEKey = null;
  }
  return cleared;
}

const VENICE_BALANCE_TIMEOUT_MS = 15000;

export async function getVeniceBalance() {
  const key = getVeniceKey();
  if (!key) return null;
  try {
    const res = await fetch('https://api.venice.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'llama-3.3-70b', messages: [{ role: 'user', content: '' }], max_tokens: 1 }),
      signal: AbortSignal.timeout(VENICE_BALANCE_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    await res.text();
    const diem = res.headers.get('x-venice-balance-diem');
    if (diem != null) return { diem: parseFloat(diem), canConsume: true };
    return null;
  } catch {
    return null;
  }
}

export async function callVeniceAPI(opts: ProviderRequestOptions) {
  const key = getVeniceKey();
  if (!key) throw new Error('No Venice API key configured. Add your key in Settings.');
  const veniceRequestCurrent = () => getVeniceKey() === key && opts.requestCurrent?.() !== false;
  const regularModels = readStoredArray('labcharts-venice-models');
  const e2eeModels = readStoredArray('labcharts-venice-e2ee-models');
  if (regularModels.length || e2eeModels.length) {
    const modelBeforeSync = getVeniceModel();
    syncVeniceModelSelection(regularModels, e2eeModels);
    const modelAfterSync = getVeniceModel();
    if (modelAfterSync !== modelBeforeSync) opts.onModelSynced?.(modelBeforeSync, modelAfterSync);
  }
  const modelOverride = String(opts?.modelOverride || '').trim();
  const savedModel = getVeniceModel();
  let modelId = modelOverride || savedModel;
  // A feature-specific model override must never downgrade the user's saved
  // transport preference. In particular, meal-photo routing can select a
  // regular vision model; fail closed below instead of sending it in clear.
  let e2eeRequested = getVeniceE2EE() || isE2EEModel(savedModel) || isE2EEModel(modelId);
  if (!modelOverride && e2eeRequested && veniceModelsCacheStale()) {
    const modelBeforeRefresh = getVeniceModel();
    let refreshCommitted = false;
    await fetchVeniceModels(key, {
      isCurrent: () => {
        const ok = !opts.signal?.aborted && veniceRequestCurrent();
        if (ok) refreshCommitted = true;
        return ok;
      },
    });
    opts.signal?.throwIfAborted();
    const modelAfterRefresh = getVeniceModel();
    if (refreshCommitted && modelAfterRefresh !== modelBeforeRefresh) {
      opts.onModelSynced?.(modelBeforeRefresh, modelAfterRefresh);
    }
    if (!veniceRequestCurrent()) throw new Error('The AI request recipient or owner changed.');
    modelId = modelAfterRefresh;
    e2eeRequested = getVeniceE2EE() || isE2EEModel(modelId);
  }
  if (e2eeRequested && !isE2EEModel(modelId)) {
    throw new Error('Venice E2EE is enabled, but no current Venice E2EE model is available. Refresh Venice models in Settings and choose an E2EE model.');
  }

  if (!isE2EEModel(modelId)) {
    const requestOpts: ProviderRequestOptions = { ...opts, requestCurrent: veniceRequestCurrent };
    const enableWebSearch = opts.webSearch === true && !opts.jsonMode;
    const extraBody = {
      ...(enableWebSearch ? {
        venice_parameters: {
          enable_web_search: 'auto',
          enable_web_citations: true,
          include_search_results_in_stream: true,
        },
      } : {}),
      // Venice recommends its provider-level switch over effort "none".
      // Models with built-in reasoning can then use their native behavior
      // without rejecting an unsupported effort value.
      ...(opts.reasoningEffort === 'none' ? { reasoning: { enabled: false } } : {}),
    };
    if (opts.reasoningEffort === 'none') {
      delete requestOpts.reasoningEffort;
    }
    return callOpenAICompatibleAPI('https://api.venice.ai/api/v1/chat/completions', key, modelId, 'Venice', requestOpts, {}, { useProxy: false, extraBody });
  }

  if (opts.tools?.length) {
    throw new AIToolsUnsupportedError('Venice E2EE does not support native tools.');
  }
  if (!crypto?.subtle) throw new Error('E2EE requires a secure context (HTTPS). Cannot encrypt on this page.');
  const [e2eeModule, dcapModule, nvidiaModule] = await Promise.all([
    import('../vendor/venice-e2ee.js'),
    import('../vendor/venice-dcap.js'),
    import('../vendor/venice-nvidia.js'),
  ]);
  const { createVeniceE2EE, encryptMessage, decryptChunk } = e2eeModule;
  if (_veniceE2EEKey !== key || !apiWindow._veniceE2EEDcapRequired || !apiWindow._veniceE2EEGpuRequired) {
    _veniceE2EEClients.clear();
    _veniceE2EEKey = key;
    apiWindow._veniceE2EEDcapRequired = true;
    apiWindow._veniceE2EEGpuRequired = true;
  }
  let client = _veniceE2EEClients.get(modelId);
  if (!client) {
    const tokenVerifier = nvidiaModule.createNrasTokenVerifier();
    client = createVeniceE2EE({
      apiKey: key,
      dcapVerifier: dcapModule.createDcapVerifier(),
      requireDcap: true,
      gpuVerifier: nvidiaModule.createNvidiaVerifier({
        tokenVerifier,
        fetchImpl: fetchVeniceNrasAttestation,
      }),
      requireGpu: true,
    });
    _veniceE2EEClients.set(modelId, client);
  }
  apiWindow._veniceE2EE = client;
  let session;
  try {
    session = await createVeniceE2EESessionWithRetry(client, modelId, opts.signal);
  } catch (e) {
    if (getErrorName(e) === 'AbortError' || opts.signal?.aborted) throw e;
    throw new Error(`Venice E2EE setup failed: ${redactApiSecretText(getErrorMessage(e), [key])}`);
  }
  if (opts.signal?.aborted) throw veniceRetryAbortError(opts.signal);
  if (session.modelId && session.modelId !== modelId) {
    throw new Error('Venice E2EE session model mismatch.');
  }
  apiWindow._veniceAttestation = session.attestation ?? null;
  document.querySelector('.chat-header-model')?.dispatchEvent(new CustomEvent('e2ee-attestation'));

  // Snapshot the session private key before any further awaits so a model switch
  // or clearVeniceE2EESession() while awaiting headers or streaming cannot zeroize
  // the key needed to decrypt this in-flight reply.
  const requestKey = session.privateKey instanceof Uint8Array
    ? new Uint8Array(session.privateKey)
    : session.privateKey;
  try {
    const contentStr = (c: unknown) => c == null
      ? ''
      : typeof c === 'string'
        ? c
        : Array.isArray(c)
          ? c.filter((b: { type?: unknown; text?: unknown }) => b?.type === 'text').map((b: { text?: unknown }) => b.text ?? '').join('')
          : String(c);
    const { system, messages, maxTokens, onStream, signal, forceNonStream, requestTimeoutMs } = opts;
    const apiMessages: Array<{ role: unknown; content: string }> = [];
    if (system) apiMessages.push({ role: 'system', content: await encryptMessage(session.aesKey, session.publicKey, system as string) });
    for (const msg of messages) {
      apiMessages.push({ role: msg.role, content: await encryptMessage(session.aesKey, session.publicKey, contentStr(msg.content)) });
    }

    opts.signal?.throwIfAborted();
    if (!veniceRequestCurrent()) throw new Error('The AI request recipient or owner changed.');
    const useStream = !forceNonStream;
    const isGlmE2EE = /(?:^|-)glm(?:-|$)/i.test(modelId);
    const isGlm52E2EE = /(?:^|-)glm-5-2(?:-|$)/i.test(modelId);
    const isGlm53AlwaysReasoningE2EE = /(?:^|-)glm-5-3(?!-flash)(?:-|$)/i.test(modelId);
    // Venice's live GLM 5.2 and GLM 5.3 (non-flash) E2EE gateways reject
    // thinking-disable controls (invalid zero-token budget / reasoning cannot
    // be disabled). Let those models use their native reasoning path; the
    // stream reader below handles reasoning_content.
    const disableGlmThinking = isGlmE2EE && !isGlm52E2EE && !isGlm53AlwaysReasoningE2EE;
    const requestedReasoningEffort = String(opts.reasoningEffort || '').trim();
    const disableRequestedReasoning = requestedReasoningEffort === 'none' && !isGlm52E2EE && !isGlm53AlwaysReasoningE2EE;
    const isOtherReasoningE2EE = /(?:^|-)(?:qwen3|qwen4|gpt-oss|deepseek-(?:r1|v4|flash|pro))(?:-|$)/i.test(modelId);
    const thinkingActive = !disableGlmThinking && !disableRequestedReasoning && (isGlm52E2EE || isGlm53AlwaysReasoningE2EE || isOtherReasoningE2EE);
    const effectiveMaxTokens = thinkingActive && !opts.strictTokenLimit
      ? Math.max(maxTokens || 4096, 16384)
      : (maxTokens || 4096);
    const body: EncryptedRequest = {
      model: modelId,
      messages: apiMessages,
      max_tokens: effectiveMaxTokens,
      stream: useStream,
      venice_parameters: {
        enable_e2ee: true,
        ...(disableGlmThinking || disableRequestedReasoning
          ? { disable_thinking: true, strip_thinking_response: true } : {}),
      },
    };
    const requestedTemperature = Number(opts.temperature);
    if (opts.temperature !== undefined && Number.isFinite(requestedTemperature) && requestedTemperature >= 0 && requestedTemperature <= 2) {
      body.temperature = requestedTemperature;
    }
    if (opts.jsonMode) {
      body.response_format = opts.jsonSchema
        ? { type: 'json_schema', json_schema: { name: 'structured_response', strict: true, schema: opts.jsonSchema } }
        : { type: 'json_object' };
    }
    if (disableRequestedReasoning) body.reasoning = { enabled: false };
    else if (!disableGlmThinking && requestedReasoningEffort && requestedReasoningEffort !== 'none') body.reasoning_effort = requestedReasoningEffort;
    if (useStream) body.stream_options = { include_usage: true };
    let res;
    const sendE2EERequest = (payload: EncryptedRequest) => fetchWithApiRetry('https://api.venice.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${key}`,
        'X-Venice-TEE-Client-Pub-Key': session.pubKeyHex,
        'X-Venice-TEE-Model-Pub-Key': session.modelPubKeyHex,
        'X-Venice-TEE-Signing-Algo': 'ecdsa'
      },
      body: JSON.stringify(payload),
      redirect: 'error',
      signal
    } as RequestInit, opts.requestRetries ?? 2, false, requestTimeoutMs);
    try {
      res = await sendE2EERequest(body);
      if (body.response_format && (res.status === 400 || res.status === 422)) {
        const errBody = await res.clone().text().catch(() => '');
        if (/response[_ ]format|json[_ ]schema|structured output/i.test(errBody)) {
          const fallbackBody: EncryptedRequest = { ...body };
          delete fallbackBody.response_format;
          res = await sendE2EERequest(fallbackBody);
        }
      }
    } catch (e) {
      if (getErrorName(e) === 'AbortError' || signal?.aborted) throw e;
      throw new Error(`Cannot reach Venice API: ${redactApiSecretText(getErrorMessage(e), [key])}`);
    }

    if (!res.ok) {
      if (res.status === 401) throw new Error('Invalid Venice API key. Check your settings.');
      if (res.status === 429) throw new Error('Rate limited. Please wait a moment and try again.');
      let errMsg = `Venice API error (${res.status})`;
      try {
        const b = await res.json();
        errMsg += `: ${redactApiSecretText(b.error?.message || JSON.stringify(b.error), [key])}`;
      } catch {}
      throw new Error(errMsg);
    }

    if (!useStream) {
      const data = await res.json() as EncryptedResponse;
      const usage = data.usage || {};
      const choice = data.choices?.[0];
      const encryptedContent = choice?.message?.content || choice?.message?.reasoning_content || '';
      if (!encryptedContent) throw new Error('Venice E2EE returned no encrypted response content.');
      const text = await decryptChunk(requestKey, encryptedContent);
      const finishReason = choice?.finish_reason || choice?.native_finish_reason || null;
      return {
        text,
        usage: { inputTokens: usage.prompt_tokens || 0, outputTokens: usage.completion_tokens || 0 },
        finishReason,
        truncated: isTokenLimitFinish(finishReason)
      };
    }

    if (!res.body) throw new Error('Venice E2EE returned no response stream.');
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullText = '';
    let reasoningBuf = '';
    let hasContent = false;
    let inputTokens = 0;
    let outputTokens = 0;
    let finishReason: unknown = null;
    let streamDone = false;
    const streamDiagnostics: StreamDiagnostics = {
      model: modelId,
      eventCount: 0,
      contentChunks: 0,
      reasoningChunks: 0,
      deltaFields: [],
      finishReason: null,
      usageSeen: false,
      doneSeen: false,
      status: 'reading',
    };
    apiWindow._veniceLastStreamDiagnostics = streamDiagnostics;
    const handleVeniceLine = async (line: string, boundary: boolean) => {
      if (!line.startsWith('data:')) return;
      const data = (line.startsWith('data: ') ? line.slice(6) : line.slice(5)).trim();
      if (data === '[DONE]') {
        streamDiagnostics.doneSeen = true;
        return;
      }
      try {
        const parsed = JSON.parse(data) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('Venice E2EE stream contained a malformed event.');
        }
        const event = parsed as EncryptedResponse;
        streamDiagnostics.eventCount += 1;
        if (event.error) throw new Error(redactApiSecretText(event.error.message || JSON.stringify(event.error), [key]));
        const choice = event.choices?.[0];
        if (choice?.finish_reason) finishReason = choice.finish_reason;
        else if (choice?.native_finish_reason) finishReason = choice.native_finish_reason;
        streamDiagnostics.finishReason = finishReason;
        const delta = choice?.delta || choice?.message;
        if (delta && typeof delta === 'object') {
          for (const field of Object.keys(delta)) {
            if (!streamDiagnostics.deltaFields.includes(field)) streamDiagnostics.deltaFields.push(field);
          }
        }
        if (delta?.content) {
          streamDiagnostics.contentChunks += 1;
          const chunk = await decryptChunk(requestKey, delta.content);
          hasContent = true;
          fullText += chunk;
          if (onStream) onStream(fullText);
        } else if (delta?.reasoning_content && !hasContent) {
          streamDiagnostics.reasoningChunks += 1;
          // SSE chunk boundaries are transport details, not token counts. Long but
          // valid GLM reasoning can span hundreds of small chunks; max_tokens
          // bounds generation while readWithStallTimeout bounds a stalled stream.
          const reasoningChunk = await decryptChunk(requestKey, delta.reasoning_content);
          reasoningBuf += reasoningChunk;
        }
        if (event.usage) {
          streamDiagnostics.usageSeen = true;
          inputTokens = event.usage.prompt_tokens || inputTokens;
          outputTokens = event.usage.completion_tokens || outputTokens;
        }
      } catch (e) {
        if (getErrorName(e) === 'OperationError') throw new Error('E2EE decryption failed - session may be stale. Try sending again.');
        if (boundary && e instanceof SyntaxError) return;
        if (streamDiagnostics.status === 'reading') streamDiagnostics.status = 'error';
        throw e;
      }
    };
    try {
      while (true) {
        const { done, value } = await readWithStallTimeout<Uint8Array>(reader, 'Venice stream');
        if (done) {
          streamDone = true;
          buffer += decoder.decode();
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        if (buffer.length > VENICE_MAX_SSE_BUFFER) {
          throw new Error('Venice E2EE stream exceeded maximum SSE buffer size.');
        }
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const line of lines) await handleVeniceLine(line, true);
      }
      if (buffer.startsWith('data:')) await handleVeniceLine(buffer, false);
    } finally {
      if (!streamDone) await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    if (!fullText && reasoningBuf) {
      fullText = reasoningBuf;
      if (onStream) onStream(fullText);
    }
    if (!fullText.trim()) {
      streamDiagnostics.status = 'empty';
      const fields = streamDiagnostics.deltaFields.length ? streamDiagnostics.deltaFields.join(', ') : 'none';
      throw new Error(`Venice E2EE stream ended without encrypted response content (events: ${streamDiagnostics.eventCount}, fields: ${fields}, finish: ${finishReason || 'none'}, usage: ${streamDiagnostics.usageSeen ? 'yes' : 'no'}).`);
    }
    streamDiagnostics.status = 'complete';
    return { text: fullText, usage: { inputTokens, outputTokens }, finishReason, truncated: isTokenLimitFinish(finishReason) };
  } finally {
    if (requestKey instanceof Uint8Array) requestKey.fill(0);
  }
}
