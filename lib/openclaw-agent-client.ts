// Restricted, one-shot OpenClaw adapter for the getbased companion.

import type { ChildProcess } from 'node:child_process';
import type { FileHandle } from 'node:fs/promises';
import type { ObservedAgentProcess } from './agent-process-lifecycle.js';
import type { AgentTurnOptions, AgentMcpConfig, AgentPromptBlock, ProcessAdapterOptions, ProcessAdapterState, FileAgentSpawner } from './agent-turn-types.js';

import { agentAbortError, assertAgentNotAborted, observeAgentProcess } from './agent-process-lifecycle.js';
import { spawn as spawnChild } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { open, unlink, writeFile } from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { readBoundedFile } from './read-bounded-file.js';

interface OpenClawPayload extends Record<string, unknown> {
  models?: (Record<string, unknown> | null)[] | null;
  payloads?: ({ text?: unknown } | null)[] | null;
  usage?: { input?: unknown; output?: unknown } | null;
  result?: {
    payloads?: ({ text?: unknown } | null)[] | null;
    meta?: {
      aborted?: unknown;
      finalAssistantVisibleText?: unknown;
      agentMeta?: {
        sessionId?: unknown;
        provider?: unknown;
        model?: unknown;
        usage?: { input?: unknown; output?: unknown } | null;
      } | null;
    } | null;
  } | null;
}
interface OpenClawClientOptions extends ProcessAdapterOptions<FileAgentSpawner> {
  mode?: 'isolated' | 'gateway';
  gatewayAgentId?: string;
  privateDir?: string;
  catalogTimeoutMs?: number;
  turnTimeoutMs?: number;
}
type OpenClawModelCatalog = ReturnType<typeof normalizeOpenClawModelCatalog>;

const OPENCLAW_REASONING_EFFORTS = Object.freeze([
  'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'adaptive',
]);
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const MODEL_CATALOG_TIMEOUT_MS = 30_000;
const PROMPT_TIMEOUT_MS = 10 * 60_000;

function cleanText(value: unknown, max = 500) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function normalizeOpenClawModelCatalog(payload: OpenClawPayload | null | undefined) {
  if (!Array.isArray(payload?.models)) return [];
  return (payload.models.filter(model => model && typeof model === 'object'
    && model.available !== false && model.missing !== true) as Record<string, unknown>[]).flatMap(model => {
    const id = cleanText(model.key || model.id, 160);
    if (!id) return [];
    const tags = Array.isArray(model.tags) ? model.tags.map(value => cleanText(value, 40)) : [];
    return [{
      id,
      model: id,
      displayName: cleanText(model.name, 180) || id,
      description: model.local === true ? 'Local model configured in OpenClaw' : 'Model configured in OpenClaw',
      isDefault: tags.includes('default'),
      defaultReasoningEffort: '',
      supportedReasoningEfforts: OPENCLAW_REASONING_EFFORTS.map(reasoningEffort => ({
        reasoningEffort, description: reasoningEffort === 'adaptive' ? 'Let OpenClaw choose dynamically.' : '',
      })),
      // OpenClaw's isolated agent-exec interface currently accepts text prompts only.
      inputModalities: ['text'],
    }];
  }).slice(0, 500);
}

export function extractOpenClawResult(payload: OpenClawPayload | null | undefined) {
  if (!payload || typeof payload !== 'object') throw new Error('OpenClaw returned an invalid response.');
  // `openclaw agent exec --json` returns `{ ok: true, status: 'ok', final, payloads, model, provider, sessionId, usage }`.
  // `openclaw agent --json` (gateway mode) omits `ok` and nests data under `result.payloads` / `result.meta.agentMeta`.
  const gatewayResult = payload.result && typeof payload.result === 'object' ? payload.result : null;
  const gatewayMeta = gatewayResult?.meta && typeof gatewayResult.meta === 'object' ? gatewayResult.meta : null;
  const agentMeta = gatewayMeta?.agentMeta && typeof gatewayMeta.agentMeta === 'object' ? gatewayMeta.agentMeta : null;
  const isGatewayOk = payload.ok === undefined && payload.status === 'ok' && Boolean(gatewayResult);
  const isExecOk = payload.ok === true && payload.status === 'ok';
  if ((!isExecOk && !isGatewayOk) || gatewayMeta?.aborted === true) {
    throw new Error(cleanText((payload.error as { message?: unknown } | null | undefined)?.message || payload.error, 1_000) || 'OpenClaw could not complete the request.');
  }
  const payloads = Array.isArray(payload.payloads)
    ? payload.payloads
    : Array.isArray(gatewayResult?.payloads)
      ? gatewayResult.payloads
      : [];
  const payloadText = payloads.map(item => cleanText(item?.text, MAX_OUTPUT_BYTES)).filter(Boolean).join('\n\n');
  const rawUsage = payload.usage && typeof payload.usage === 'object'
    ? payload.usage
    : agentMeta?.usage && typeof agentMeta.usage === 'object'
      ? agentMeta.usage
      : null;
  return {
    text: cleanText(payload.final, MAX_OUTPUT_BYTES)
      || cleanText(gatewayMeta?.finalAssistantVisibleText, MAX_OUTPUT_BYTES)
      || payloadText,
    model: cleanText(payload.model, 160) || cleanText(agentMeta?.model, 160),
    provider: cleanText(payload.provider, 80) || cleanText(agentMeta?.provider, 80),
    sessionId: cleanText(payload.sessionId, 200) || cleanText(agentMeta?.sessionId, 200),
    usage: rawUsage ? {
      inputTokens: Number(rawUsage.input || 0),
      outputTokens: Number(rawUsage.output || 0),
    } : null,
  };
}

function promptText(prompt: AgentPromptBlock[]) {
  const blocks = Array.isArray(prompt) ? prompt : [];
  if (blocks.some(block => block?.type === 'image')) {
    throw new Error('OpenClaw image input is not available through its headless CLI yet. Choose a vision-capable provider for this image.');
  }
  return blocks.filter(block => block?.type === 'text').map(block => String(block.text || '')).join('\n\n').trim();
}

export function resolveOpenClawAmbientConfig(env: NodeJS.ProcessEnv = process.env) {
  const explicit = cleanText(env.OPENCLAW_CONFIG_PATH, 4_096);
  if (explicit && isAbsolute(explicit)) return explicit;
  const home = cleanText(env.OPENCLAW_HOME || env.HOME || env.USERPROFILE, 4_096);
  const state = cleanText(env.OPENCLAW_STATE_DIR, 4_096);
  if (state && isAbsolute(state)) return join(state, 'openclaw.json');
  if (!home || !isAbsolute(home)) return '';
  const profile = cleanText(env.OPENCLAW_PROFILE, 80);
  return join(home, profile && profile !== 'default' ? `.openclaw-${profile}` : '.openclaw', 'openclaw.json');
}

export function buildOpenClawTurnConfig(mcpConfig: AgentMcpConfig | null | undefined, allowedToolNames: string[] = [], ambientConfigPath = '') {
  const source = mcpConfig?.mcpServers?.getbased || {};
  const include = [...new Set(allowedToolNames.map(value => cleanText(value, 160)).filter(Boolean))];
  const allow = include.length ? ['web_search', 'getbased__*'] : ['web_search'];
  return {
    ...(ambientConfigPath ? { $include: ambientConfigPath } : {}),
    // Restrict isolated turns to search and explicitly allowed getbased MCP
    // tools; omit web_fetch and clear ambient alsoAllow/elevated overrides.
    tools: { allow, alsoAllow: [], elevated: { enabled: false } },
    mcp: { servers: { getbased: {
      command: String(source.command || ''),
      args: Array.isArray(source.args) ? source.args.map(String) : [],
      env: source.env && typeof source.env === 'object' ? source.env : {},
      enabled: include.length > 0,
      ...(include.length ? { toolFilter: { include } } : {}),
    } } },
  };
}

export interface OpenClawAgentClient extends ProcessAdapterState<ChildProcess, FileAgentSpawner> {}

export class OpenClawAgentClient {
  declare mode: 'isolated' | 'gateway';
  declare gatewayAgentId: string;
  declare privateDir: string;
  declare modelCatalogPromise: Promise<OpenClawModelCatalog> | null;
  declare ambientConfigPath: string;
  declare catalogTimeoutMs: number;
  declare turnTimeoutMs: number;
  constructor(options: OpenClawClientOptions) {
    this.command = options.command;
    this.args = options.args || [];
    this.cwd = options.cwd;
    this.privateDir = options.privateDir || options.cwd;
    this.env = options.env;
    this.spawnImpl = options.spawnImpl || spawnChild;
    this.mode = options.mode === 'gateway' ? 'gateway' : 'isolated';
    this.gatewayAgentId = cleanText(options.gatewayAgentId, 80);
    this.catalogTimeoutMs = options.catalogTimeoutMs && options.catalogTimeoutMs > 0 ? options.catalogTimeoutMs : MODEL_CATALOG_TIMEOUT_MS;
    this.turnTimeoutMs = options.turnTimeoutMs && options.turnTimeoutMs > 0 ? options.turnTimeoutMs : PROMPT_TIMEOUT_MS;
    this.children = new Set();
    this.cancellations = new Map();
    this.modelCatalogPromise = null;
    const ambientConfigPath = resolveOpenClawAmbientConfig(options.env);
    this.ambientConfigPath = ambientConfigPath && existsSync(ambientConfigPath) ? ambientConfigPath : '';
  }

  async readBoundedOutput(path: string) {
    const handle = await open(path, 'r');
    try {
      return await readBoundedFile(handle, MAX_OUTPUT_BYTES, 'OpenClaw response exceeded the companion limit.');
    } finally { await handle.close(); }
  }

  async runCommand(args: string[], signal: AbortSignal | undefined, privatePaths: string[] = [], timeoutMs?: number) {
    assertAgentNotAborted(signal);
    const privateId = randomUUID();
    const stdoutPath = join(this.privateDir, `openclaw-stdout-${privateId}.json`);
    const stderrPath = join(this.privateDir, `openclaw-stderr-${privateId}.txt`);
    const cleanup = () => Promise.all([stdoutPath, stderrPath, ...privatePaths].map(path => unlink(path).catch(() => {})));
    let stdoutHandle: FileHandle | undefined;
    let stderrHandle: FileHandle | undefined;
    let child: ChildProcess | undefined;
    let lifecycle: ObservedAgentProcess | undefined;
    try {
      const opened = await Promise.allSettled([
        open(stdoutPath, 'wx', 0o600), open(stderrPath, 'wx', 0o600),
      ]);
      stdoutHandle = opened[0]!.status === 'fulfilled' ? opened[0]!.value : undefined;
      stderrHandle = opened[1]!.status === 'fulfilled' ? opened[1]!.value : undefined;
      for (const result of opened) if (result.status === 'rejected') throw result.reason;
      if (!stdoutHandle || !stderrHandle) throw new Error('Could not open agent output files.');
      assertAgentNotAborted(signal);
      const env = { ...this.env };
      if (this.ambientConfigPath) {
        const includeRoot = dirname(this.ambientConfigPath);
        env.OPENCLAW_INCLUDE_ROOTS = [...new Set([
          ...String(env.OPENCLAW_INCLUDE_ROOTS || '').split(delimiter).filter(Boolean), includeRoot,
        ])].join(delimiter);
      }
      // --config is authoritative only for isolated turns. Gateway turns must
      // retain OpenClaw's ambient routing so they reach the user's agent.
      if (this.mode === 'isolated') delete env.OPENCLAW_CONFIG_PATH;
      child = this.spawnImpl(this.command, [...this.args, ...args], {
        cwd: this.cwd, env, stdio: ['ignore', stdoutHandle.fd, stderrHandle.fd],
      });
      this.children.add(child);
      lifecycle = observeAgentProcess(child, signal, timeoutMs);
      this.cancellations.set(child, lifecycle.stop);
      const code = await lifecycle.completion;
      this.children.delete(child);
      await Promise.all([stdoutHandle.close(), stderrHandle.close()]);
      stdoutHandle = undefined;
      stderrHandle = undefined;
      const [stdout, stderr] = await Promise.all([
        this.readBoundedOutput(stdoutPath), this.readBoundedOutput(stderrPath),
      ]);
      if (signal?.aborted) throw agentAbortError(signal);
      if (code !== 0) throw new Error(cleanText(stderr, 4_000) || `OpenClaw exited with code ${code ?? 'unknown'}.`);
      return { stdout, stderr };
    } finally {
      lifecycle?.dispose(cleanup);
      if (child) this.cancellations.delete(child);
      if (child) this.children.delete(child);
      await Promise.all([
        stdoutHandle?.close().catch(() => {}), stderrHandle?.close().catch(() => {}),
      ]);
      await cleanup();
    }
  }

  async loadModelCatalog() {
    const { stdout } = await this.runCommand(['models', 'list', '--json'], undefined, [], this.catalogTimeoutMs);
    let payload;
    try { payload = JSON.parse(String(stdout)); } catch { throw new Error('OpenClaw returned an invalid model catalog.'); }
    const catalog = normalizeOpenClawModelCatalog(payload);
    if (!catalog.length) throw new Error('OpenClaw has no available configured models. Open OpenClaw and connect a model provider first.');
    return catalog;
  }

  async getModelCatalog(options: { refresh?: boolean } = {}) {
    if (options.refresh) this.modelCatalogPromise = null;
    if (!this.modelCatalogPromise) this.modelCatalogPromise = this.loadModelCatalog()
      .catch(error => { this.modelCatalogPromise = null; throw error; });
    return this.modelCatalogPromise;
  }

  async prompt(options: AgentTurnOptions) {
    assertAgentNotAborted(options.signal);
    const catalog = await this.getModelCatalog();
    const requestedModel = cleanText(options.model, 160);
    if (requestedModel && (requestedModel.startsWith('-') || /[\s\0-\x1f\x7f]/.test(requestedModel))) {
      throw new Error('OpenClaw received an invalid model identifier.');
    }
    const model = requestedModel || catalog.find(entry => entry.isDefault)?.id || catalog[0]?.id || '';
    if (!model || model.startsWith('-')) throw new Error('OpenClaw has no model available for this request.');
    const safeEffort = options.effort && /^[A-Za-z0-9._-]+$/.test(options.effort) && !options.effort.startsWith('-') ? options.effort : '';
    assertAgentNotAborted(options.signal);
    const sessionId = options.sessionId || randomUUID();
    const privateId = randomUUID();
    const configPath = join(this.privateDir, `openclaw-config-${privateId}.json`);
    const promptPath = join(this.privateDir, `openclaw-prompt-${privateId}.txt`);
    const userPrompt = promptText(options.prompt);
    const schemaText = options.outputSchema
      ? `\n\nReturn only JSON matching this schema: ${JSON.stringify(options.outputSchema)}` : '';
    const completePrompt = `${options.instructions.trim()}\n\nUser request:\n${userPrompt}${schemaText}`.trim();
    const config = buildOpenClawTurnConfig(options.mcpConfig, options.allowedToolNames, this.ambientConfigPath);
    try {
      const writes = [writeFile(promptPath, completePrompt, { mode: 0o600, flag: 'wx' })];
      if (this.mode === 'isolated') writes.push(writeFile(configPath, JSON.stringify(config), { mode: 0o600, flag: 'wx' }));
      const written = await Promise.allSettled(writes);
      for (const result of written) if (result.status === 'rejected') throw result.reason;
      const args = this.mode === 'gateway'
        ? [
          'agent', ...(this.gatewayAgentId ? ['--agent', this.gatewayAgentId] : []),
          '--session-id', sessionId, '--message-file', promptPath, '--json', '--model', model,
          ...(safeEffort ? ['--thinking', safeEffort] : []),
        ]
        : [
          'agent', 'exec', '--config', configPath, '--code-mode', 'direct', '--json',
          '--cwd', this.cwd, '--message-file', promptPath, '--model', model,
          ...(safeEffort ? ['--thinking', safeEffort] : []),
        ];
      const { stdout } = await this.runCommand(args, options.signal, [configPath, promptPath], this.turnTimeoutMs);
      let payload;
      try { payload = JSON.parse(stdout); } catch { throw new Error('OpenClaw returned an invalid response.'); }
      const result = extractOpenClawResult(payload);
      const reportedModel = result.provider && result.model && !result.model.includes('/')
        ? `${result.provider}/${result.model}` : result.model || model;
      options.onEvent({ type: 'session', sessionId, model: reportedModel });
      if (result.text) options.onEvent({ type: 'text_delta', delta: result.text });
      if (result.usage) options.onEvent({ type: 'usage', ...result.usage });
      options.onEvent({ type: 'done', finishReason: 'stop' });
      return { sessionId };
    } finally {
      await Promise.all([unlink(configPath).catch(() => {}), unlink(promptPath).catch(() => {})]);
    }
  }

  async restart() {
    for (const child of this.children) this.cancellations.get(child)?.();
    this.children.clear();
    this.modelCatalogPromise = null;
  }

  async close() { await this.restart(); }
}
