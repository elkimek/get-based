import { afterEach, describe, expect, it, vi } from 'vitest';

import { callOpenAICompatibleAPI } from '../js/api-openai-compatible.js';

afterEach(() => {
  vi.useRealTimers();
});


describe('custom secure fetch request timeout lifecycle', () => {
  it('sends schema-constrained JSON output to cloud-compatible vision models', async () => {
    const compatibleFetch = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: '{"mealName":"Soup"}' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

    await callOpenAICompatibleAPI(
      'https://provider.example.test/v1/chat/completions',
      'test-key',
      'x-ai/grok-4.6',
      'OpenRouter',
      {
        messages: [{ role: 'user', content: 'analyze' }],
        maxTokens: 64,
        forceNonStream: true,
        jsonMode: true,
        jsonSchema: { type: 'object', properties: { mealName: { type: 'string' } } },
        temperature: 0,
        reasoningEffort: 'low',
      },
      {},
      { useProxy: false, fetchImpl: compatibleFetch },
    );

    const body = JSON.parse((compatibleFetch.mock.calls as unknown as Parameters<typeof fetch>[])[0]![1]!.body as string);
    expect(body.model).toBe('x-ai/grok-4.6');
    expect(body.temperature).toBe(0);
    expect(body.reasoning_effort).toBe('low');
    expect(body.response_format).toMatchObject({
      type: 'json_schema',
      json_schema: {
        name: 'structured_response',
        strict: true,
        schema: { type: 'object' },
      },
    });
  });

  const validationRetries = [
    {
      name: 'retries without temperature when a compatible provider does not support the control',
      endpoint: 'https://provider.example.test/v1/chat/completions', model: 'fixed-temperature-model', provider: 'Custom',
      error: { error: { message: 'temperature is not supported for this model' } },
      reply: { choices: [{ message: { content: '{"mealName":"Soup"}' }, finish_reason: 'stop' }] },
      options: { messages: [{ role: 'user', content: 'analyze' }], forceNonStream: true, temperature: 0 },
      diagnostics: { temperatureControlFallback: true },
      assertRequests(bodies: Record<string, unknown>[]) {
        expect(bodies).toHaveLength(2);
        expect(bodies[0]!.temperature).toBe(0);
        expect(bodies[1]).not.toHaveProperty('temperature');
      },
    },
    {
      name: 'retries without structured output when Venice rejects its translated schema',
      endpoint: 'https://api.venice.ai/api/v1/chat/completions', model: 'claude-opus-4.8', provider: 'Venice',
      error: { error: { message: "output_config.format.schema: For 'anyOf', 'minimum' is not supported" } },
      reply: { choices: [{ message: { content: '{"mealName":"Soup"}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } },
      options: { messages: [{ role: 'user', content: 'analyze' }], forceNonStream: true, jsonMode: true, jsonSchema: { type: 'object' } },
      diagnostics: { structuredOutputFallback: true },
      assertRequests(bodies: Record<string, unknown>[]) {
        expect(bodies).toHaveLength(2);
        expect(bodies[0]).toHaveProperty('response_format');
        expect(bodies[1]).not.toHaveProperty('response_format');
      },
    },
    {
      name: 'recognizes the Gemini any_of sibling-field rejection and retries without the schema',
      endpoint: 'https://api.venice.ai/api/v1/chat/completions', model: 'gemini-3-7-flash', provider: 'Venice',
      error: { error: { message: 'Unable to submit request because one or more response schemas specified other fields alongside any_of. When using any_of, it must be the only field set.' } },
      reply: { choices: [{ message: { content: '{"mealName":"Soup"}' }, finish_reason: 'stop' }] },
      options: { messages: [{ role: 'user', content: 'analyze' }], forceNonStream: true, jsonMode: true, jsonSchema: { type: 'object' } },
      diagnostics: { structuredOutputFallback: true },
      assertRequests(bodies: Record<string, unknown>[]) {
        expect(bodies).toHaveLength(2);
        expect(bodies[0]).toHaveProperty('response_format');
        expect(bodies[1]).not.toHaveProperty('response_format');
      },
    },
  ];

  it.each(validationRetries)('$name', async contract => {
    const bodies: Record<string, unknown>[] = [];
    const compatibleFetch = vi.fn(async (_url: Parameters<typeof fetch>[0], options: Parameters<typeof fetch>[1]) => {
      bodies.push(JSON.parse(options!.body as string));
      if (bodies.length === 1) {
        return new Response(JSON.stringify(contract.error), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify(contract.reply), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });

    await expect(callOpenAICompatibleAPI(
      contract.endpoint, 'test-key', contract.model, contract.provider, contract.options,
      {}, { useProxy: false, fetchImpl: compatibleFetch },
    )).resolves.toMatchObject({ diagnostics: contract.diagnostics });
    contract.assertRequests(bodies);
  });

  it('does not abort a PPQ/Routstr-style decrypted stream after headers arrive', async () => {
    vi.useFakeTimers();
    const encoder = new TextEncoder();
    let capturedSignal: RequestInit['signal'];
    const secureFetch = vi.fn(async (_url: Parameters<typeof fetch>[0], options: Parameters<typeof fetch>[1]) => {
      capturedSignal = options!.signal;
      return new Response(new ReadableStream({
        start(controller) {
          const responseTimer = setTimeout(() => {
            controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"secure stream ok"},"finish_reason":"stop"}]}\n\n'));
            controller.enqueue(encoder.encode('data: [DONE]\n\n'));
            controller.close();
          }, 1500);
          options!.signal!.addEventListener('abort', () => {
            clearTimeout(responseTimer);
            controller.error(options!.signal!.reason);
          }, { once: true });
        },
      }), {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    });

    const pending = callOpenAICompatibleAPI(
      'https://private.example.test/v1/chat/completions',
      'sk-private-test',
      'glm-5-2',
      'Private TEE',
      {
        messages: [{ role: 'user', content: 'long private request' }],
        maxTokens: 32,
        onStream: vi.fn(),
        requestTimeoutMs: 1000,
      },
      {},
      { useProxy: false, fetchImpl: secureFetch },
    );

    await vi.advanceTimersByTimeAsync(1600);
    await expect(pending).resolves.toMatchObject({
      text: 'secure stream ok',
      finishReason: 'stop',
    });
    expect(capturedSignal!.aborted).toBe(false);
  });

  it('still times out a secure fetch that has not returned response headers', async () => {
    vi.useFakeTimers();
    const secureFetch = vi.fn(async (_url: Parameters<typeof fetch>[0], options: Parameters<typeof fetch>[1]) => new Promise<Response>((_resolve, reject) => {
      options!.signal!.addEventListener('abort', () => reject(options!.signal!.reason), { once: true });
    }));
    const pending = callOpenAICompatibleAPI(
      'https://private.example.test/v1/chat/completions',
      'sk-private-test',
      'glm-5-2',
      'Private TEE',
      {
        messages: [{ role: 'user', content: 'slow headers' }],
        maxTokens: 32,
        forceNonStream: true,
        requestTimeoutMs: 1000,
      },
      {},
      { useProxy: false, fetchImpl: secureFetch },
    );

    const rejection = expect(pending).rejects.toThrow('request timed out after 1s');
    await vi.advanceTimersByTimeAsync(1001);
    await rejection;
  });

  it('surfaces reasoning-only secure responses when the stream ends', async () => {
    const onStream = vi.fn();
    const secureFetch = vi.fn(async () => new Response(
      'data: {"choices":[{"delta":{"reasoning_content":"reasoning fallback"}}]}\n\n'
      + 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n'
      + 'data: [DONE]\n\n',
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
    ));

    await expect(callOpenAICompatibleAPI(
      'https://private.example.test/v1/chat/completions',
      'sk-private-test',
      'glm-5-2',
      'Private TEE',
      {
        messages: [{ role: 'user', content: 'reason only' }],
        maxTokens: 32,
        onStream,
        requestTimeoutMs: 1000,
      },
      {},
      { useProxy: false, fetchImpl: secureFetch },
    )).resolves.toMatchObject({ text: 'reasoning fallback', finishReason: 'stop' });
    expect(onStream).toHaveBeenCalledWith('reasoning fallback');
  });

  it('reports an empty secure stream instead of accepting a blank answer', async () => {
    const secureFetch = vi.fn(async () => new Response(
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n'
      + 'data: [DONE]\n\n',
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
    ));

    await expect(callOpenAICompatibleAPI(
      'https://private.example.test/v1/chat/completions',
      'sk-private-test',
      'glm-5-2',
      'Private TEE',
      {
        messages: [{ role: 'user', content: 'empty result' }],
        maxTokens: 32,
        onStream: vi.fn(),
        requestTimeoutMs: 1000,
      },
      {},
      { useProxy: false, fetchImpl: secureFetch },
    )).rejects.toThrow('stream ended without response content');
  });
});

describe('stream stall guard', () => {


  it('applies the first-read allowance to Local AI streams then guards subsequent reads', async () => {
    const { LOCAL_AI_FIRST_TOKEN_STALL_MS, STREAM_STALL_TIMEOUT_MS } = await import('../js/api-transport.js');
    vi.useFakeTimers();
    const encoder = new TextEncoder();
    let readCount = 0;
    const chunks = [
      'data: {"choices":[{"delta":{"role":"assistant","content":""}}]}\n',
      'data: {"choices":[{"delta":{"content":"par"}}]}\n',
      'data: {"choices":[{"delta":{"content":"tial"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n',
    ];
    const stream = new ReadableStream({
      async pull(controller) {
        readCount++;
        if (readCount <= 2) {
          // Simulate a role-only metadata event, then continued prompt prefill:
          // both reads need the first-token allowance.
          await vi.advanceTimersByTimeAsync(STREAM_STALL_TIMEOUT_MS * 3);
          controller.enqueue(encoder.encode(chunks[readCount - 1]));
          return;
        }
        controller.enqueue(encoder.encode(chunks[2]));
        controller.close();
      },
    });
    const result = await callOpenAICompatibleAPI(
      'http://localhost:1234/v1/chat/completions',
      '',
      'local-model',
      'Local AI',
      {
        messages: [{ role: 'user', content: 'long prompt' }],
        maxTokens: 32,
        onStream: vi.fn(),
        requestTimeoutMs: 1000,
      },
      {},
      {
        useProxy: false,
        firstReadStallMs: LOCAL_AI_FIRST_TOKEN_STALL_MS,
        fetchImpl: async () => new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
      },
    );
    expect(result.text).toBe('partial');
    expect(result.finishReason).toBe('stop');
  });
});

it('honors an explicit feature token ceiling for thinking models without changing chat defaults', async () => {
  const limits: unknown[] = [];
  const fetchImpl = async (_url: Parameters<typeof fetch>[0], options: Parameters<typeof fetch>[1]) => {
    limits.push(JSON.parse(options!.body as string).max_tokens);
    return new Response(JSON.stringify({ choices: [{ message: { content: 'Complete answer' }, finish_reason: 'stop' }] }));
  };
  for (const strictTokenLimit of [true, false]) await callOpenAICompatibleAPI('https://example.test', 'test-key', 'claude-opus-5.5', 'Routstr', { messages: [{ role: 'user', content: 'Explain' }], maxTokens: 900, strictTokenLimit }, {}, { fetchImpl });
  expect(limits).toEqual([900, 16384]);
});

// Native function-call transport is shared by regular and secure-fetch adapters.
describe('native tool-call transport', () => {
  const tools = [{ type: 'function' as const, function: { name: 'getbased_read_context_card', description: 'Read', parameters: { type: 'object' as const } } }];
  const tool = { id: 'call-1', type: 'function' as const, function: { name: 'getbased_read_context_card', arguments: '{"card":"healthGoals"}' } };
  it('accepts tool-only responses and retains tool IDs in subsequent messages', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [tool] }, finish_reason: 'tool_calls' }] })));
    const result = await callOpenAICompatibleAPI('https://synthetic.test', 'key', 'model', 'Custom', { messages: [{ role: 'assistant', content: null, tool_calls: [tool] }, { role: 'tool', tool_call_id: tool.id, content: '{}' }], tools }, {}, { fetchImpl });
    expect(result).toMatchObject({ text: '', toolCalls: [tool], assistantMessage: { content: null, tool_calls: [tool] } });
    const body = JSON.parse((fetchImpl.mock.calls as unknown as Parameters<typeof fetch>[])[0]![1]!.body as string);
    expect(body).toMatchObject({ tools, tool_choice: 'auto', messages: [{ role: 'assistant', tool_calls: [tool] }, { role: 'tool', tool_call_id: tool.id }] });
  });
  it('collects fragmented streaming names, arguments and multiple indexed calls', async () => {
    const events = [
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call-', type: 'function', function: { name: 'getbased_read_', arguments: '{"card":' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 1, id: 'call-2', type: 'function', function: { name: 'getbased_read_context_card', arguments: '{}' } }, { index: 0, id: '1', function: { name: 'context_card', arguments: '"healthGoals"}' } }] }, finish_reason: 'tool_calls' }] },
      { usage: { prompt_tokens: 8, completion_tokens: 4 } },
    ];
    const fetchImpl = async () => new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n');
    const result = await callOpenAICompatibleAPI('https://synthetic.test', 'key', 'model', 'PPQ Private', { messages: [], tools, onStream: vi.fn() }, {}, { fetchImpl });
    expect(result).toMatchObject({ toolCalls: [tool, { id: 'call-2' }], usage: { inputTokens: 8, outputTokens: 4 } });
  });
  it('rejects unfinished JSON and excessive streamed calls', async () => {
    for (const delta of [{ index: 0, id: 'call-1', function: { name: 'getbased_read_context_card', arguments: '{' } }, { index: 999 }]) {
      const fetchImpl = async () => new Response(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [delta] } }] })}\n\n`);
      await expect(callOpenAICompatibleAPI('https://synthetic.test', 'key', 'model', 'Custom', { messages: [], tools, onStream: vi.fn() }, {}, { fetchImpl })).rejects.toThrow();
    }
  });
  it('reports explicit native-tool incompatibility without retrying without tools', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"error":{"message":"tools not supported by this model"}}', { status: 400 }));
    await expect(callOpenAICompatibleAPI('https://synthetic.test', 'key', 'model', 'Custom', { messages: [], tools }, {}, { fetchImpl })).rejects.toMatchObject({ code: 'ai_tools_unsupported' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it('does not dispatch after a recipient change', async () => {
    const fetchImpl = vi.fn();
    await expect(callOpenAICompatibleAPI('https://synthetic.test', 'key', 'model', 'Custom', { messages: [], tools, requestCurrent: () => false }, {}, { fetchImpl })).rejects.toThrow('changed');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it('expands low maxTokens for DeepSeek v4 thinking models unless strictTokenLimit is set', async () => {
    const bodies: Record<string, unknown>[] = [];
    const fetchImpl = vi.fn(async (_url: Parameters<typeof fetch>[0], options: Parameters<typeof fetch>[1]) => {
      bodies.push(JSON.parse(options!.body as string));
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    await callOpenAICompatibleAPI(
      'https://api.venice.ai/api/v1/chat/completions',
      'test-key',
      'deepseek-v4-1-flash-1017',
      'Venice',
      { messages: [{ role: 'user', content: 'summarize' }], maxTokens: 500, forceNonStream: true },
      {},
      { useProxy: false, fetchImpl },
    );
    await callOpenAICompatibleAPI(
      'https://api.venice.ai/api/v1/chat/completions',
      'test-key',
      'deepseek-v4-1-flash-1017',
      'Venice',
      { messages: [{ role: 'user', content: 'summarize' }], maxTokens: 500, strictTokenLimit: true, forceNonStream: true },
      {},
      { useProxy: false, fetchImpl },
    );
    await callOpenAICompatibleAPI(
      'https://openrouter.ai/api/v1/chat/completions',
      'test-key',
      '~deepseek/deepseek-flash-latest',
      'OpenRouter',
      { messages: [{ role: 'user', content: 'summarize' }], maxTokens: 500, forceNonStream: true },
      {},
      { useProxy: false, fetchImpl },
    );
    await callOpenAICompatibleAPI(
      'https://openrouter.ai/api/v1/chat/completions',
      'test-key',
      'deepseek/deepseek-v4.1-flash-1214',
      'OpenRouter',
      { messages: [{ role: 'user', content: 'summarize' }], maxTokens: 500, forceNonStream: true },
      {},
      { useProxy: false, fetchImpl },
    );

    expect(bodies[0]!.max_tokens).toBe(16384);
    expect(bodies[1]!.max_tokens).toBe(500);
    expect(bodies[2]!.max_tokens).toBe(16384);
    expect(bodies[3]!.max_tokens).toBe(16384);
  });
});
