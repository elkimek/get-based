// api-openai-compatible.js - shared OpenAI-compatible provider transport.

import { createAIToolCallAccumulator, normalizeAIToolCalls, AIToolsUnsupportedError } from '../shared/ai-tool-protocol.js';
import type { AIChatMessage, AIFunctionTool } from '../shared/ai-tool-protocol.js';
import { getErrorMessage, getErrorName } from './caught-error.js';
import { isDebugMode } from './utils.js';
import {
  FETCH_REQUEST_TIMEOUT_MS,
  createInitialResponseTimeout,
  createProxyFetch,
  fetchWithRetry,
  readWithStallTimeout,
} from './api-transport.js';
import { gpt62BaseModelId, needsMaxCompletionTokens } from './api-models.js';
import { getAIProvider, getCustomApiUrl } from './api-provider-storage.js';
import { showOpenRouterInsufficientBalanceDialogRuntime } from './api-runtime.js';
import { redactApiSecretText } from './local-ai-provider-shared.js';

export { redactApiSecretText };

export function isTokenLimitFinish(reason: unknown) {
  const r = String(reason || '').toLowerCase();
  return r === 'length'
    || r === 'max_tokens'
    || r === 'max_completion_tokens'
    || r.includes('token_limit')
    || r.includes('max token');
}

function localReasoningBudgetExhaustedError(
  finishReason: unknown,
  usage?: { inputTokens: number; outputTokens: number },
) {
  const error = new Error(
    'Local AI returned reasoning but no final answer. Reasoning used the output budget; disable thinking for this task or increase the model context/output limit.',
  ) as Error & { code?: string; usage?: { inputTokens: number; outputTokens: number } };
  if (isTokenLimitFinish(finishReason)) {
    error.code = 'local_reasoning_budget_exhausted';
    if (usage) error.usage = usage;
  }
  return error;
}

export function shouldProxyCustomApiUrl(rawUrl: string) {
  try {
    const u = new URL(rawUrl);
    return !['localhost', '127.0.0.1'].includes(u.hostname) && !u.hostname.startsWith('192.168.');
  } catch {
    return false;
  }
}

// Legacy proxy-selection predicate retained for callers of the shared
// transport. The current Custom API adapter passes `useProxy: false` and calls
// its configured endpoint directly; known providers also use their reviewed
// browser-direct paths.
export function useCustomApiProxy() {
  return getAIProvider() === 'custom' && shouldProxyCustomApiUrl(getCustomApiUrl());
}

const proxyFetch = createProxyFetch(useCustomApiProxy);

export interface OpenAICompatibleOptions {
  system?: unknown; messages: AIChatMessage[];
  tools?: AIFunctionTool[] | undefined;
  requestCurrent?: (() => boolean) | undefined;
  maxTokens?: number | undefined; onStream?: ((text: string) => unknown) | undefined;
  signal?: AbortSignal | undefined; requestTimeoutMs?: number | undefined; requestRetries?: number | undefined;
  jsonMode?: boolean | undefined; jsonSchema?: unknown; forceNonStream?: boolean | undefined;
  temperature?: number | undefined; reasoningEffort?: string | undefined; strictTokenLimit?: boolean | undefined;
}
export interface ProviderRequestOptions extends OpenAICompatibleOptions {
  modelOverride?: unknown;
  webSearch?: boolean | undefined;
  onModelSynced?: ((fromModel: string, toModel: string) => void) | undefined;
}
export interface OpenAICompatibleTransportOptions {
  useProxy?: boolean; extraBody?: Record<string, unknown>; fetchImpl?: typeof fetch | null;
  firstReadStallMs?: number;
}
interface RequestBody extends Record<string, unknown> { response_format?: ReturnType<typeof jsonResponseFormat> }
interface CompletionChoice { delta?: { content?: string; reasoning_content?: string; reasoning?: string; tool_calls?: unknown; reasoning_details?: unknown[] }; finish_reason?: unknown;
  native_finish_reason?: unknown; message?: { content?: string; reasoning_content?: string; reasoning?: string; tool_calls?: unknown; reasoning_details?: unknown[] } }
interface CompletionResponse { choices?: CompletionChoice[]; error?: { type?: unknown; message?: unknown };
  usage?: { prompt_tokens?: number; completion_tokens?: number; completion_tokens_details?: { reasoning_tokens?: unknown } };
  stats?: Record<string, unknown> }
interface PerformanceDiagnostics { tokensPerSecond: number; timeToFirstTokenMs: number; modelLoadMs: number; reasoningTokens: number }

export async function fetchWithApiRetry(url: RequestInfo | URL, options: RequestInit, retries = 2, useProxy = false, requestTimeoutMs = FETCH_REQUEST_TIMEOUT_MS) {
  return fetchWithRetry(url, options, {
    retries,
    useProxy,
    requestTimeoutMs,
    proxyFetch,
    directFetch: fetch,
    debug: isDebugMode,
  });
}

async function fetchWithOptionalTimeout(fetchImpl: typeof fetch, endpoint: string, requestInit: RequestInit, requestTimeoutMs: number | undefined) {
  const timeoutMs = Number.isFinite(requestTimeoutMs) && requestTimeoutMs! > 0 ? requestTimeoutMs! : FETCH_REQUEST_TIMEOUT_MS;
  const requestState = createInitialResponseTimeout(requestInit, timeoutMs);
  try {
    return await fetchImpl(endpoint, requestState.fetchOptions);
  } catch (e) {
    const callerAborted = requestInit.signal?.aborted;
    const isTimeout = getErrorName(e) === 'TimeoutError' || (getErrorName(e) === 'AbortError' && !callerAborted);
    if (isTimeout) throw new Error(`request timed out after ${Math.round(timeoutMs / 1000)}s - check your network`);
    throw e;
  } finally {
    // Private TEE fetch wrappers return a streaming decrypted Response. The
    // initial-response timeout must stop once those headers arrive or it will
    // abort a legitimate long PPQ/Routstr response body later.
    requestState.clearRequestTimeout();
  }
}

function jsonResponseFormat(schema: unknown) {
  return {
    type: 'json_schema',
    json_schema: {
      name: 'structured_response',
      strict: true,
      schema: schema || { type: 'object' },
    },
  };
}

function isOpenRouterParameterRouting404(res: Response, errorText: string, providerName: string) {
  return providerName === 'OpenRouter'
    && res.status === 404
    && /No endpoints found that can handle the requested parameters\b/i.test(errorText);
}

function structuredOutputRejected(res: Response, errorText: string) {
  return (res.status === 400 || res.status === 422)
    && /response[_ ]format|json[_ ]schema|structured output|output_config(?:\.format)?\.schema|schema[^\n]{0,120}(?:not supported|unsupported|invalid)|for ['"]?anyof|any[_ ]?of[^\n]{0,160}(?:alongside|only field)|(?:alongside|only field)[^\n]{0,160}any[_ ]?of/i.test(errorText);
}

function reasoningControlRejected(res: Response, errorText: string) {
  return (res.status === 400 || res.status === 422)
    && /reasoning[_ .-]?(?:effort|control)|invalid.*reasoning|reasoning[^\n]{0,120}(?:mandatory|required|cannot be disabled|can't be disabled|must (?:be|remain) enabled)/i.test(errorText);
}

function temperatureControlRejected(res: Response, errorText: string) {
  return (res.status === 400 || res.status === 422)
    && /temperature[^\n]{0,120}(?:not supported|unsupported|not permitted|not allowed|invalid|fixed)|(?:not supported|unsupported|invalid)[^\n]{0,120}temperature/i.test(errorText);
}

export async function callOpenAICompatibleAPI(endpoint: string, key: unknown, model: unknown, providerName: string, { system, messages, maxTokens, onStream, signal, requestTimeoutMs, requestRetries, jsonMode, jsonSchema, forceNonStream, temperature, reasoningEffort, strictTokenLimit, tools, requestCurrent }: OpenAICompatibleOptions, extraHeaders: Record<string, string> = {}, { useProxy = false, extraBody = {}, fetchImpl = null, firstReadStallMs = 0 } : OpenAICompatibleTransportOptions = {}) {
  const directOpenAIGpt62 = endpoint === 'https://api.openai.com/v1/chat/completions' && !!gpt62BaseModelId(model);
  // OpenAI requires Responses for native tools on these models. Chat can use
  // its structured tool protocol on the same Chat Completions endpoint.
  if (directOpenAIGpt62 && tools?.length) throw new AIToolsUnsupportedError('GPT-6.2 native tools require the OpenAI Responses API.');

  const apiMessages: AIChatMessage[] = [];
  if (system) apiMessages.push({ role: 'system', content: system });
  for (const msg of messages) apiMessages.push({ role: msg.role, content: msg.content,
    ...(msg.tool_calls ? { tool_calls: normalizeAIToolCalls(msg.tool_calls) } : {}),
    ...(msg.tool_call_id ? { tool_call_id: msg.tool_call_id } : {}),
    ...(msg.reasoning_content ? { reasoning_content: msg.reasoning_content } : {}),
    ...(msg.reasoning_details ? { reasoning_details: msg.reasoning_details } : {}),
  });

  // Thinking models burn reasoning tokens against max_tokens, so low caps need
  // extra room while still constraining total output.
  const isThinkingModel = /deepseek-(?:r1|v4)|kimi-k|qwq|qwen3(?:[.\-:]|$)|glm-[45]|claude-.*sonnet|claude-.*opus|(?:^|[/:_.-])cloud(?:$|[/:_.-])/i.test(model as string);
  const effectiveMaxTokens = isThinkingModel && !strictTokenLimit && providerName !== 'Local AI'
    ? Math.max(maxTokens || 4096, 16384)
    : (maxTokens || 4096);
  const tokenLimitField = needsMaxCompletionTokens(model) ? 'max_completion_tokens' : 'max_tokens';
  const body: RequestBody = { model, messages: apiMessages, [tokenLimitField]: effectiveMaxTokens || 4096, ...extraBody };
  if (tools?.length) { body.tools = tools; body.tool_choice = 'auto'; }
  if (typeof reasoningEffort === 'string' && reasoningEffort) {
    body.reasoning_effort = directOpenAIGpt62 && (reasoningEffort === 'none' || reasoningEffort === 'minimal') ? 'low' : reasoningEffort;
  }
  const requestedTemperature = Number(temperature);
  if (!directOpenAIGpt62 && temperature !== undefined && Number.isFinite(requestedTemperature) && requestedTemperature >= 0 && requestedTemperature <= 2) {
    body.temperature = requestedTemperature;
  }
  if (jsonMode) {
    body.response_format = jsonResponseFormat(jsonSchema);
  }
  const useStream = !!onStream && !forceNonStream;
  if (useStream) {
    body.stream = true;
    // OpenRouter includes usage automatically, so strict routing can omit this option.
    if (providerName !== 'OpenRouter' || (!jsonMode && !tools?.length)) {
      body.stream_options = { include_usage: true };
    }
  }

  const fetchRequest = async (requestBody: RequestBody) => {
    signal?.throwIfAborted();
    if (requestCurrent && !requestCurrent()) throw new Error('The AI request recipient or owner changed.');
    const requestInit = {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        ...(key ? { 'Authorization': `Bearer ${key}` } : {}),
        ...extraHeaders
      },
      body: JSON.stringify(requestBody),
      signal
    } as RequestInit;
    return fetchImpl
      ? fetchWithOptionalTimeout(fetchImpl, endpoint, requestInit, requestTimeoutMs)
      : fetchWithApiRetry(
        endpoint,
        requestInit,
        Number.isInteger(requestRetries) ? Math.max(0, requestRetries!) : providerName === 'Local AI' ? 0 : 2,
        useProxy,
        requestTimeoutMs,
      );
  };

  let res!: Response;
  let structuredOutputFallback = false;
  let reasoningControlFallback = false;
  let temperatureControlFallback = false;
  try {
    let requestBody = { ...body };
    for (let attempt = 0; attempt < 4; attempt++) {
      res = await fetchRequest(requestBody);
      if (res.ok) break;
      const errorText = await res.clone().text();
      if (isOpenRouterParameterRouting404(res, errorText, providerName)) {
        if (requestBody.temperature !== undefined) {
          delete requestBody.temperature;
          temperatureControlFallback = true;
          continue;
        }
        if (requestBody.reasoning_effort || requestBody.reasoning) {
          delete requestBody.reasoning_effort;
          delete requestBody.reasoning;
          reasoningControlFallback = true;
          continue;
        }
        if (requestBody.response_format?.type === 'json_schema') {
          delete requestBody.response_format;
          structuredOutputFallback = true;
          continue;
        }
      }
      if ((requestBody.reasoning_effort || requestBody.reasoning) && reasoningControlRejected(res, errorText)) {
        delete requestBody.reasoning_effort;
        delete requestBody.reasoning;
        reasoningControlFallback = true;
        continue;
      }
      if (requestBody.temperature !== undefined && temperatureControlRejected(res, errorText)) {
        delete requestBody.temperature;
        temperatureControlFallback = true;
        continue;
      }
      if (requestBody.response_format?.type === 'json_schema' && structuredOutputRejected(res, errorText)) {
        delete requestBody.response_format;
        structuredOutputFallback = true;
        continue;
      }
      break;
    }
  } catch (e) {
    if (getErrorName(e) === 'AbortError' || signal?.aborted) throw e;
    throw new Error(`Cannot reach ${providerName} API: ${redactApiSecretText(getErrorMessage(e), [key])}`);
  }

  if (!res.ok) {
    if (tools?.length) {
      if ([400, 422].includes(res.status)) {
        const detail = await res.clone().text();
        if (/tools?|tool_choice|function[_ -]?call/i.test(detail) && /not support|unsupported|not allowed|unknown (?:field|parameter)|unrecognized|not available/i.test(detail)) {
          throw new AIToolsUnsupportedError(`${providerName} does not support native tools for this model.`);
        }
      } else if (providerName === 'OpenRouter' && res.status === 404) {
        const detail = await res.clone().text();
        if (isOpenRouterParameterRouting404(res, detail, providerName)) {
          throw new AIToolsUnsupportedError('OpenRouter has no endpoint supporting native tools for this model.');
        }
      }
    }
    if (res.status === 401) {
      let errType: unknown = '';
      try { const b = await res.clone().json() as CompletionResponse; errType = b?.error?.type || ''; } catch {}
      if (!errType || errType === 'AuthError' || errType === 'authentication_error') {
        throw new Error(`Invalid ${providerName} API key. Check your settings.`);
      }
      throw new Error(`${providerName} API error: ${redactApiSecretText(errType, [key])}`);
    }
    if (res.status === 402) {
      const hint = providerName === 'OpenRouter' ? ' Add credits at openrouter.ai/settings/credits'
        : providerName === 'Routstr' ? ' Top up with Lightning or Cashu.'
        : (providerName === 'PPQ' || providerName === 'PPQ Private') ? ' Top up in Settings -> AI -> PPQ.'
        : providerName === 'Venice' ? ' Check your Venice balance and credits in Settings -> AI -> Venice.'
        : providerName === 'Custom' ? ' Check your Custom API account billing or credits.'
        : ' Check your provider account balance or billing.';
      const modalShown = providerName === 'OpenRouter'
        && showOpenRouterInsufficientBalanceDialogRuntime();
      const balanceErr = new Error(`Insufficient ${providerName} balance.${hint}`) as Error & { _modalShown?: boolean };
      if (modalShown) balanceErr._modalShown = true;
      throw balanceErr;
    }
    if (res.status === 429) throw new Error('Rate limited. Please wait a moment and try again.');
    let errMsg = `${providerName} API error (${res.status})`;
    try {
      const errBody = await res.json() as CompletionResponse & { message?: unknown; detail?: unknown };
      const detail = errBody?.error?.message
        || errBody?.message
        || errBody?.detail
        || (errBody?.error ? (typeof errBody.error === 'string' ? errBody.error : JSON.stringify(errBody.error)) : '');
      if (detail) errMsg += `: ${redactApiSecretText(detail, [key])}`;
    } catch {}
    throw new Error(errMsg);
  }

  if (useStream) {
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullText = '';
    let hasContent = false;
    let reasoningBuf = '';
    let finishReason: unknown = null;
    let inputTokens = 0;
    let outputTokens = 0;
    let performance: PerformanceDiagnostics | null = null;
    let receivedFirstToken = false;
    const toolAccumulator = createAIToolCallAccumulator();
    const reasoningDetails: unknown[] = [];
    let reasoningDetailsBytes = 2;
    const handleSSELine = (line: string, boundary: boolean) => {
      const cleanLine = line.endsWith('\r') ? line.slice(0, -1) : line;
      if (!cleanLine.startsWith('data:')) return;
      const data = (cleanLine.startsWith('data: ') ? cleanLine.slice(6) : cleanLine.slice(5)).trim();
      if (data === '[DONE]') return;
      try {
        const event = JSON.parse(data) as CompletionResponse;
        if (event.error) throw new Error(redactApiSecretText(event.error.message || JSON.stringify(event.error), [key]));
        const choice = event.choices?.[0];
        const delta = choice?.delta;
        if (choice?.finish_reason) finishReason = choice.finish_reason;
        else if (choice?.native_finish_reason) finishReason = choice.native_finish_reason;
        if (delta?.tool_calls !== undefined) { receivedFirstToken = true; toolAccumulator.append(delta.tool_calls); }
        if (Array.isArray(delta?.reasoning_details)) {
          for (const item of delta.reasoning_details) {
            const itemSize = (JSON.stringify(item) ?? 'null').length + (reasoningDetails.length > 0 ? 1 : 0);
            reasoningDetailsBytes += itemSize;
            if (reasoningDetailsBytes > 128000) throw new Error('AI reasoning metadata exceeded its size limit.');
            reasoningDetails.push(item);
          }
        }
        if (delta?.content) {
          receivedFirstToken = true;
          if (!hasContent) hasContent = true;
          fullText += delta.content;
          onStream!(fullText);
        } else if (delta?.reasoning_content || delta?.reasoning) {
          receivedFirstToken = true;
          if (!hasContent) reasoningBuf += delta.reasoning_content || delta.reasoning;
        }
        if (event.usage) {
          inputTokens = event.usage.prompt_tokens || inputTokens;
          outputTokens = event.usage.completion_tokens || outputTokens;
        }
        if (event.stats) {
          performance = {
            tokensPerSecond: Number(event.stats.tokens_per_second) || 0,
            timeToFirstTokenMs: Number(event.stats.time_to_first_token_seconds) > 0 ? Math.round(Number(event.stats.time_to_first_token_seconds) * 1000) : 0,
            modelLoadMs: Number(event.stats.model_load_time_seconds) > 0 ? Math.round(Number(event.stats.model_load_time_seconds) * 1000) : 0,
            reasoningTokens: Number(event.stats.reasoning_output_tokens) || 0,
          };
        }
      } catch (parseErr) {
        if (boundary && parseErr instanceof SyntaxError) return;
        throw parseErr;
      }
    };
    const MAX_SSE_BUFFER = 4 * 1024 * 1024;
    let streamDone = false;
    try {
      while (true) {
        // Metadata and role-only SSE events can arrive before prefill finishes;
        // keep the extended allowance until an actual response token arrives.
        const stallMs = !receivedFirstToken && firstReadStallMs > 0 ? firstReadStallMs : undefined;
        const { done, value } = await readWithStallTimeout(reader, `${providerName} stream`, stallMs);
        if (done) {
          streamDone = true;
          buffer += decoder.decode();
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        if (buffer.length > MAX_SSE_BUFFER) {
          throw new Error(`${providerName} stream exceeded ${MAX_SSE_BUFFER} bytes without a newline - aborting.`);
        }
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const line of lines) handleSSELine(line, true);
      }
      if (buffer.startsWith('data:')) handleSSELine(buffer, false);
    } finally {
      if (!streamDone) {
        try { await Promise.resolve(reader.cancel()).catch(() => {}); } catch {}
      }
      reader.releaseLock();
    }
    const toolCalls = toolAccumulator.finish();
    if (toolCalls.length && !tools?.length) throw new Error('The provider returned unrequested tool calls.');
    if (!fullText && reasoningBuf && !toolCalls.length) {
      if (providerName === 'Local AI') {
        throw localReasoningBudgetExhaustedError(finishReason, { inputTokens, outputTokens });
      }
      fullText = reasoningBuf;
      onStream!(fullText);
    }
    if (!fullText.trim() && !toolCalls.length) {
      throw new Error(`${providerName} stream ended without response content. No usage was reported by the app; check the provider account before retrying.`);
    }
    return {
      text: fullText,
      ...(toolCalls.length ? { toolCalls, assistantMessage: { role: 'assistant', content: fullText || null, tool_calls: toolCalls,
        ...(reasoningBuf ? { reasoning_content: reasoningBuf } : {}), ...(reasoningDetails.length ? { reasoning_details: reasoningDetails } : {}) } } : {}),
      usage: { inputTokens, outputTokens },
      finishReason,
      truncated: isTokenLimitFinish(finishReason),
      ...((structuredOutputFallback || reasoningControlFallback || temperatureControlFallback || performance) ? { diagnostics: { structuredOutputFallback, reasoningControlFallback, temperatureControlFallback, ...(performance ? { performance } : {}) } } : {}),
    };
  }

  const data = await res.json() as CompletionResponse;
  const usage = data.usage || {};
  const choice = data.choices?.[0];
  const msg = choice?.message;
  const toolCalls = normalizeAIToolCalls(msg?.tool_calls);
  if (toolCalls.length && !tools?.length) throw new Error('The provider returned unrequested tool calls.');
  const finishReason = choice?.finish_reason || choice?.native_finish_reason || null;
  let text = msg?.content || '';
  const reasoningText = msg?.reasoning_content || msg?.reasoning || '';
  if (!text && reasoningText && !toolCalls.length) {
    if (providerName === 'Local AI') {
      throw localReasoningBudgetExhaustedError(finishReason, {
        inputTokens: usage.prompt_tokens || 0,
        outputTokens: usage.completion_tokens || 0,
      });
    }
    text = reasoningText.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  }
  if (!String(text).trim() && !toolCalls.length) {
    throw new Error(`${providerName} returned no response content. No usage was reported by the app; check the provider account before retrying.`);
  }
  const stats = data.stats || {};
  const performance = Object.keys(stats).length ? {
    tokensPerSecond: Number(stats.tokens_per_second) || 0,
    timeToFirstTokenMs: Number(stats.time_to_first_token_seconds) > 0 ? Math.round(Number(stats.time_to_first_token_seconds) * 1000) : 0,
    modelLoadMs: Number(stats.model_load_time_seconds) > 0 ? Math.round(Number(stats.model_load_time_seconds) * 1000) : 0,
    reasoningTokens: Number(stats.reasoning_output_tokens || usage.completion_tokens_details?.reasoning_tokens) || 0,
  } : null;
  return {
    text,
    ...(toolCalls.length ? { toolCalls, assistantMessage: { role: 'assistant', content: text || null, tool_calls: toolCalls,
      ...(msg?.reasoning_content ? { reasoning_content: msg.reasoning_content } : {}), ...(msg?.reasoning_details ? { reasoning_details: msg.reasoning_details } : {}) } } : {}),
    usage: { inputTokens: usage.prompt_tokens || 0, outputTokens: usage.completion_tokens || 0 },
    finishReason,
    truncated: isTokenLimitFinish(finishReason),
    ...((structuredOutputFallback || reasoningControlFallback || temperatureControlFallback || performance) ? { diagnostics: { structuredOutputFallback, reasoningControlFallback, temperatureControlFallback, ...(performance ? { performance } : {}) } } : {}),
  };
}
