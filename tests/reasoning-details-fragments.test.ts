// Streamed reasoning-text fragments are joined before the reasoning metadata size limit applies.
import { expect, it } from 'vitest';
import { callOpenAICompatibleAPI } from '../js/api-openai-compatible.js';

const line = (delta: unknown, finish?: string) => `data: ${JSON.stringify({ choices: [{ delta, ...(finish ? { finish_reason: finish } : {}) }] })}\n`;
const toolCall = { tool_calls: [{ index: 0, id: 'call-1', type: 'function', function: { name: 'lookup', arguments: '{}' } }] };
const tools = [{ type: 'function', function: { name: 'lookup', description: 'Looks up a value.', parameters: { type: 'object', properties: {} } } }];
function run(sse: string) {
  return callOpenAICompatibleAPI('https://custom.example/v1/chat/completions', 'sk-test', 'model-a', 'Custom',
    { messages: [{ role: 'user', content: 'hi' }], onStream: () => {}, tools } as never, {},
    { fetchImpl: async () => new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }) });
}
const fragment = (text: string, extra: Record<string, unknown> = {}) => ({ type: 'reasoning.text', format: 'example-v1', index: 0, text, ...extra });

it('joins fragments of one reasoning block and keeps its signature', async () => {
  const pieces = Array.from({ length: 2500 }, (_, index) => `step ${index} "quoted" `);
  const rawBytes = pieces.reduce((total, text) => total + JSON.stringify(fragment(text)).length + 1, 0);
  expect(rawBytes).toBeGreaterThan(128000);
  const sse = pieces.map(text => line({ reasoning_details: [fragment(text)] })).join('')
    + line({ reasoning_details: [fragment('', { signature: 'sig-1' })] }) + line(toolCall, 'tool_calls') + 'data: [DONE]\n';
  const result = await run(sse) as { assistantMessage?: { reasoning_details?: unknown[] } };
  expect(result.assistantMessage?.reasoning_details).toEqual([fragment(pieces.join(''), { signature: 'sig-1' })]);
});
it('starts a new item after a signature, on another index, or for an unknown shape', async () => {
  const items = [fragment('a'), fragment('b', { signature: 's' }), fragment('c'), { ...fragment('d'), index: 1 }, { ...fragment('e'), index: 1, id: 'x' }, { type: 'reasoning.encrypted', data: 'z' }];
  const result = await run(items.map(item => line({ reasoning_details: [item] })).join('') + line(toolCall, 'tool_calls') + 'data: [DONE]\n') as { assistantMessage?: { reasoning_details?: unknown[] } };
  expect(result.assistantMessage?.reasoning_details).toEqual([fragment('ab', { signature: 's' }), fragment('c'), { ...fragment('d'), index: 1 }, { ...fragment('e'), index: 1, id: 'x' }, { type: 'reasoning.encrypted', data: 'z' }]);
});
it('still enforces the limit on the joined reasoning and on items that cannot be joined', async () => {
  const big = 'x'.repeat(1000);
  const joined = Array.from({ length: 140 }, () => line({ reasoning_details: [fragment(big)] })).join('') + line(toolCall, 'tool_calls');
  await expect(run(joined)).rejects.toThrow('AI reasoning metadata exceeded its size limit.');
  const opaque = Array.from({ length: 140 }, () => line({ reasoning_details: [{ type: 'reasoning.encrypted', data: big }] })).join('') + line(toolCall, 'tool_calls');
  await expect(run(opaque)).rejects.toThrow('AI reasoning metadata exceeded its size limit.');
});
