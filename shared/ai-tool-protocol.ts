// Provider transport data only. Execution and approval stay in the browser runtime.
import type { AgentToolDefinition } from './agent-tool-contract.js';

export interface AIFunctionTool { type: 'function'; function: { name: string; description: string; parameters: AgentToolDefinition['inputSchema'] } }
export interface AIToolCall { id: string; type: 'function'; function: { name: string; arguments: string } }
export interface AIChatMessage {
  role?: unknown; content?: unknown;
  tool_calls?: AIToolCall[]; tool_call_id?: string;
  reasoning_content?: string; reasoning_details?: unknown[];
}
export const MAX_AI_TOOL_CALLS = 16;
const MAX_TOOL_ARGUMENT_CHARS = 32000;
const MAX_TOOL_RESPONSE_CHARS = 128000;

export function normalizeAIToolCalls(value: unknown): AIToolCall[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_AI_TOOL_CALLS || JSON.stringify(value).length > MAX_TOOL_RESPONSE_CHARS) throw new Error('Invalid or oversized AI tool calls.');
  const ids = new Set<string>();
  return value.map(raw => {
    if (!raw || typeof raw !== 'object') throw new Error('Invalid AI tool call.');
    const call = raw as Record<string, unknown>, fn = call.function as Record<string, unknown> | undefined;
    if (call.type !== 'function' || typeof call.id !== 'string' || !/^[A-Za-z0-9_.:/+=-]{1,128}$/.test(call.id) || ids.has(call.id)
      || !fn || typeof fn.name !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(fn.name)
      || typeof fn.arguments !== 'string' || fn.arguments.length > MAX_TOOL_ARGUMENT_CHARS) throw new Error('Invalid AI tool call.');
    const rawArgs = fn.arguments.trim() === '' ? '{}' : fn.arguments;
    let args: unknown;
    try { args = JSON.parse(rawArgs); } catch { throw new Error('AI tool arguments are incomplete or invalid JSON.'); }
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('AI tool arguments must be an object.');
    ids.add(call.id);
    return { id: call.id, type: 'function', function: { name: fn.name, arguments: rawArgs } };
  });
}

/** SSE function names, IDs and JSON arguments can each span multiple deltas. */
export function createAIToolCallAccumulator() {
  const calls = new Map<number, { id: string; type: string; function: { name: string; arguments: string } }>();
  let chars = 0;
  return {
    append(value: unknown) {
      if (!Array.isArray(value) || value.length > MAX_AI_TOOL_CALLS) throw new Error('Invalid AI tool stream.');
      for (const raw of value) {
        if (!raw || typeof raw !== 'object') throw new Error('Invalid AI tool stream.');
        const part = raw as Record<string, unknown>;
        const rawIndex = part.index === undefined && value.length === 1 ? 0 : part.index;
        if (!Number.isInteger(rawIndex) || Number(rawIndex) < 0 || Number(rawIndex) >= MAX_AI_TOOL_CALLS) throw new Error('Invalid AI tool stream index.');
        const index = Number(rawIndex), call = calls.get(index) || { id: '', type: 'function', function: { name: '', arguments: '' } };
        if (part.type !== undefined && part.type !== 'function') throw new Error('Unsupported AI tool type.');
        const fn = part.function as Record<string, unknown> | undefined;
        const append = (previous: string, fragment: unknown) => {
          if (fragment === undefined || fragment === null) return previous;
          if (typeof fragment !== 'string') throw new Error('Invalid AI tool stream fragment.');
          chars += fragment.length;
          if (chars > MAX_TOOL_RESPONSE_CHARS) throw new Error('AI tool stream exceeded its size limit.');
          return previous + fragment;
        };
        call.id = append(call.id, part.id);
        call.function.name = append(call.function.name, fn?.name);
        call.function.arguments = append(call.function.arguments, fn?.arguments);
        calls.set(index, call);
      }
    },
    finish: () => normalizeAIToolCalls([...calls].sort(([a], [b]) => a - b).map(([, call]) => call)),
  };
}

export class AIToolsUnsupportedError extends Error { readonly code = 'ai_tools_unsupported'; }

export interface WebCitation { url: string; title?: string; content?: string }
function appendWebCitation(target: WebCitation[], rawUrl: unknown, rawTitle?: unknown, rawContent?: unknown) {
  if (typeof rawUrl !== 'string') return;
  const raw = rawUrl.trim();
  if (!raw || raw.length > 2048 || /[\s\u0000-\u001f\u007f]/.test(raw)) return;
  let url = '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return;
    url = parsed.href;
  } catch { return; }
  const clean = (v: unknown, max: number, re: RegExp) => typeof v === 'string' ? v.replace(re, '').trim().slice(0, max) : '';
  const title = clean(rawTitle, 300, /[\u0000-\u001f\u007f]/g);
  const content = clean(rawContent, 1000, /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g);
  const existing = target.find(item => item.url === url);
  if (existing) {
    if (!existing.title && title) existing.title = title;
    if (!existing.content && content) existing.content = content;
    return;
  }
  if (target.length < 25) target.push({ url, ...(title ? { title } : {}), ...(content ? { content } : {}) });
}
export function mergeWebCitations(target: WebCitation[], incoming: unknown) {
  if (!Array.isArray(incoming)) return;
  for (const item of incoming) {
    if (typeof item === 'string') { appendWebCitation(target, item); continue; }
    if (!item || typeof item !== 'object') continue;
    const rec = item as { url?: unknown; title?: unknown; content?: unknown; snippet?: unknown; url_citation?: { url?: unknown; title?: unknown; content?: unknown } };
    const nested = rec.url_citation && typeof rec.url_citation === 'object' ? rec.url_citation : rec;
    appendWebCitation(target, nested.url, nested.title, nested.content ?? rec.snippet);
  }
}
