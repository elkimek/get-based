// @vitest-environment node

import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type {AgentHostServiceOptions} from '../lib/agent-host-turn-state.js';
import type {ACPAgentClient} from '../lib/acp-agent-client.js';
import type {ClaudeAgentClient} from '../lib/claude-agent-client.js';
type ServiceFixtureOptions = Omit<AgentHostServiceOptions, 'appServer' | 'agents' | 'controlHandler' | 'runtimeInfo'> & {appServer: FakeAppServer | null; agents?: unknown[]; controlHandler?: (...args: Parameters<NonNullable<AgentHostServiceOptions['controlHandler']>>) => unknown; runtimeInfo?: () => Record<string, unknown>};
import {
  createAgentHostService, getAgentHostToolSpecs, isAllowedAgentHostOrigin,
} from '../lib/agent-host-service.js';
import { getCodexDynamicTools } from '../js/agent-tool-runtime.js';
import { AGENT_TOOL_CONTRACT_VERSION } from '../shared/agent-tool-contract.js';
import {
  AGENT_HOST_CAPABILITIES, AGENT_HOST_PROTOCOL_VERSION,
} from '../shared/agent-host-protocol.js';

import { companionChatPairingCode, companionManagementCode } from '../lib/agent-host-boundary.js';
const TOKEN = 'test-pairing-token';
const discoveryAuthorization = `Bearer ${companionChatPairingCode(TOKEN, 'http://127.0.0.1:8324')}`;

it('grants origin-bound lifecycle authority to paired browser sessions while rejecting cross-origin replay', async () => {
  const controlHandler = vi.fn(async (action: unknown) => ({ action }));
  const service = (createAgentHostService as unknown as (options: ServiceFixtureOptions) => ReturnType<typeof createAgentHostService>)({ appServer: new FakeAppServer(), token: TOKEN, workspaceRoot: '/tmp/agent-test', controlHandler });
  for (const origin of ['http://localhost:9876', 'https://app.getbased.health']) {
    const discovery = await service.handleRequest(new Request('http://127.0.0.1:8324/v1/discovery', { headers: { Authorization: discoveryAuthorization, Origin: origin } }));
    const payload = await (discovery.json as () => Promise<{controlAuthorized?: unknown; token?: unknown}>)();
    expect(payload.controlAuthorized).toBe(true);
    const wrongOrigin = origin === 'https://app.getbased.health' ? 'http://localhost:9876' : 'https://app.getbased.health';
    const replayed = await service.handleRequest(new Request('http://127.0.0.1:8324/v1/control', {
      method: 'POST', headers: { Origin: wrongOrigin, Authorization: `Bearer ${payload.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'pause' }),
    }));
    expect(replayed.status).toBe(401);
    const unauthenticated = await service.handleRequest(new Request('http://127.0.0.1:8324/v1/control', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'pause' }),
    }));
    expect(unauthenticated.status).toBe(401);
    for (const action of ['pause', 'resume', 'install', 'update', 'restart', 'restart-companion', 'uninstall']) {
      const result = await service.handleRequest(new Request('http://127.0.0.1:8324/v1/control', {
        method: 'POST', headers: { Origin: origin, Authorization: `Bearer ${payload.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      }));
      expect(result.status).toBe(200);
    }
    const chatStatus = await service.handleRequest(new Request('http://127.0.0.1:8324/v1/status', {
      headers: { Origin: origin, Authorization: `Bearer ${payload.token}` },
    }));
    expect(chatStatus.status).toBe(200);
  }
  expect(controlHandler).toHaveBeenCalledTimes(10);
});

it('keeps configured chat origins out of embedded management', async () => {
  const service = (createAgentHostService as unknown as (options: ServiceFixtureOptions) => ReturnType<typeof createAgentHostService>)({ appServer: new FakeAppServer(), token: TOKEN,
    workspaceRoot: '/tmp/agent-test', allowedOrigins: ['https://custom-chat.example'] });
  for (const [origin, expected] of [['https://app.getbased.health', 200], ['http://127.0.0.1:8000', 200], ['http://iobqafpywmncin7m2wpvbemouvulaeb7jnvtvugxnru4gpneushb5jyd.onion', 200], ['http://localhost:9999', 403], ['https://custom-chat.example', 403]] as const) {
    const response = await service.handleRequest(new Request(`http://127.0.0.1:8324/manage/embed?parentOrigin=${encodeURIComponent(origin)}`, {
      headers: { Host: '127.0.0.1:8324', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'iframe' },
    }));
    expect(response.status).toBe(expected);
  }
});

class FakeAppServer extends EventEmitter {
  declare requests: {method: string; params: Record<string, unknown>}[];
  declare responses: {id: unknown; result: unknown}[];
  constructor() {
    super();
    this.requests = [];
    this.responses = [];
  }

  async initialize(): Promise<unknown> { return { userAgent: 'fake' }; }

  async request(method: string, params: Record<string, unknown>) {
    this.requests.push({ method, params });
    if (method === 'thread/start') return { thread: { id: 'thread-1' }, model: 'gpt-5.4' };
    if (method === 'thread/resume') return { thread: { id: params.threadId }, model: 'gpt-5.4' };
    if (method === 'model/list') return { data: [{
      id: 'gpt-5.6-sol', model: 'gpt-5.6-sol', displayName: 'GPT-5.6-Sol', isDefault: true,
      inputModalities: ['text', 'image'],
      defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'Fast' }],
    }, {
      id: 'retired-model', model: 'retired-model', displayName: 'Retired', available: false,
    }] };
    if (method === 'turn/start') return { turn: { id: 'turn-1' } };
    if (method === 'thread/inject_items') return {};
    if (method === 'turn/interrupt') return {};
    throw new Error(`Unexpected method ${method}`);
  }

  respond(id: unknown, result: unknown) { this.responses.push({ id, result }); }
}

function turnRequest(body = {}) {
  return new Request('http://127.0.0.1:8324/v1/turns', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
      Origin: 'http://127.0.0.1:8000',
    },
    body: JSON.stringify({
      prompt: 'What changed in my labs?',
      tools: [{
        type: 'function',
        name: 'getbased_lab_context',
        description: 'Read context',
        inputSchema: { type: 'object', additionalProperties: false },
      }],
      ...body,
    }),
  });
}

async function nextEvent(reader: ReadableStreamDefaultReader<Uint8Array>, decoder: TextDecoder, bufferRef: {value: string}): Promise<Record<string, unknown>> {
  while (true) {
    const newline = bufferRef.value.indexOf('\n');
    if (newline >= 0) {
      const line = bufferRef.value.slice(0, newline);
      bufferRef.value = bufferRef.value.slice(newline + 1);
      return (JSON.parse as (text: string) => Record<string, unknown>)(line);
    }
    const { value, done } = await reader.read();
    if (done) throw new Error('Stream ended before the next event.');
    bufferRef.value += decoder.decode(value, { stream: true });
  }
}

describe('agent host service', () => {
  it('refreshes installed versions without replacing clients or waiting on gateways', async () => {
    const client = { restart: vi.fn(), close: vi.fn() };
    const listRoutes = vi.fn(() => new Promise(() => {}));
    const refreshAgentVersions = vi.fn(async () => new Map([['codex', 'codex-cli 0.163.0']]));
    const options = { appServer: null, token: TOKEN, workspaceRoot: '/tmp/agent-test', refreshAgentVersions,
      agents: [{ id: 'codex', name: 'Codex CLI', description: 'CLI', protocol: 'codex', client,
        version: 'codex-cli 0.156.1', routeProvider: { listRoutes, resolve: vi.fn() } }] };
    const service = (createAgentHostService as unknown as (options: ServiceFixtureOptions) => ReturnType<typeof createAgentHostService>)(options);
    const request = (query = '') => service.handleRequest(new Request(`http://127.0.0.1:8324/v1/discovery${query}`, {
      headers: { Authorization: discoveryAuthorization, Origin: 'https://app.getbased.health' },
    }));
    expect(await (await request()).json()).toMatchObject({ agents: [{ version: 'codex-cli 0.156.1' }] });
    expect(refreshAgentVersions).not.toHaveBeenCalled();
    expect(await (await request('?refresh=true')).json()).toMatchObject({ agents: [{ version: 'codex-cli 0.163.0' }] });
    expect(await (await request()).json()).toMatchObject({ agents: [{ version: 'codex-cli 0.163.0' }] });
    expect(refreshAgentVersions).toHaveBeenCalledOnce();
    expect(client.restart).not.toHaveBeenCalled();
    expect(client.close).not.toHaveBeenCalled();
    expect(listRoutes).not.toHaveBeenCalled();
    for (const origin of ['', 'https://untrusted.example']) {
      expect((await service.handleRequest(new Request('http://127.0.0.1:8324/v1/discovery?refresh=true', {
        headers: origin ? { Origin: origin } : {},
      }))).status).toBe(403);
    }
    expect(refreshAgentVersions).toHaveBeenCalledOnce();
  });

  it('clears stale version text when refresh fails without hiding the configured agent', async () => {
    const options = { appServer: null, token: TOKEN, workspaceRoot: '/tmp/agent-test',
      refreshAgentVersions: vi.fn(async () => { throw new Error('private command failure'); }),
      agents: [{ id: 'codex', name: 'Codex CLI', description: 'CLI', protocol: 'codex', client: null,
        version: 'codex-cli 0.156.1', status: 'login_required', compatible: true }] };
    const service = (createAgentHostService as unknown as (options: ServiceFixtureOptions) => ReturnType<typeof createAgentHostService>)(options);
    const response = await service.handleRequest(new Request('http://127.0.0.1:8324/v1/discovery?refresh=true', {
      headers: { Authorization: discoveryAuthorization, Origin: 'https://app.getbased.health' },
    }));
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload).toMatchObject({ agents: [{ id: 'codex', version: '', compatible: true, status: 'login_required' }] });
    expect(JSON.stringify(payload)).not.toContain('private command failure');
  });

  it('discovers local CLIs without waiting for an unreachable personal gateway', async () => {
    const listRoutes = vi.fn(() => new Promise(() => {}));
    const service = (createAgentHostService as unknown as (options: ServiceFixtureOptions) => ReturnType<typeof createAgentHostService>)({
      appServer: null, token: TOKEN, workspaceRoot: '/tmp/agent-test',
      agents: [{ id: 'hermes', name: 'Hermes', description: 'Agent', protocol: 'acp', client: {},
        routeProvider: { listRoutes, resolve: vi.fn() } }],
    });
    const response = await service.handleRequest(new Request('http://127.0.0.1:8324/v1/discovery', {
      headers: { Authorization: discoveryAuthorization, Origin: 'http://127.0.0.1:8000' },
    }));
    expect(response.status).toBe(200);
    expect((await (response.json as () => Promise<{agents: {id?: unknown}[]}>)()).agents[0]!.id).toBe('hermes');
    expect(listRoutes).not.toHaveBeenCalled();
  });
  it('blocks restart and duplicate requests while a resumed conversation is still initializing', async () => {
    const appServer = new FakeAppServer();
    let finishInitialization: ((value: unknown) => void) | undefined;
    appServer.initialize = () => new Promise(resolve => { finishInitialization = resolve; });
    const service = (createAgentHostService as unknown as (options: ServiceFixtureOptions) => ReturnType<typeof createAgentHostService>)({ appServer, token: TOKEN, workspaceRoot: '/tmp/agent-test' });
    const { createThreadHandle } = await import('../lib/agent-host-boundary.js');
    const threadId = createThreadHandle('thread-1', TOKEN);
    const response = await service.handleRequest(turnRequest({ threadId }));
    const duplicate = await service.handleRequest(turnRequest({ threadId }));
    expect(duplicate.status).toBe(409);
    const control = await service.handleRequest(new Request('http://127.0.0.1:8324/v1/control', {
      method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, Origin: 'http://127.0.0.1:8000' },
      body: JSON.stringify({ action: 'restart-companion' }),
    }));
    expect(control.status).toBe(409);
    await response.body!.cancel();
    finishInitialization!({});
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(appServer.requests).toEqual([]);
  });
  it('keeps the host-side allowlist identical to the browser tool contract', () => {
    expect(getAgentHostToolSpecs()).toEqual(getCodexDynamicTools());
  });

  it('accepts only local development and official getbased origins', () => {
    expect(isAllowedAgentHostOrigin('http://localhost:8080')).toBe(true);
    expect(isAllowedAgentHostOrigin('http://127.0.0.1:4173')).toBe(true);
    expect(isAllowedAgentHostOrigin('https://getbased.health')).toBe(true);
    expect(isAllowedAgentHostOrigin('https://app.getbased.health')).toBe(true);
    expect(isAllowedAgentHostOrigin('https://beta.getbased.health')).toBe(true);
    expect(isAllowedAgentHostOrigin('https://get-based.vercel.app')).toBe(true);
    expect(isAllowedAgentHostOrigin('https://self-host.example', ['https://self-host.example'])).toBe(true);
    expect(isAllowedAgentHostOrigin('https://evil.example')).toBe(false);
    expect(isAllowedAgentHostOrigin('https://getbased.health.evil.example')).toBe(false);
    expect(isAllowedAgentHostOrigin('https://untrusted.getbased.health')).toBe(false);
  });

  it('requires a bearer token for turn requests', async () => {
    const appServer = new FakeAppServer();
    const service = (createAgentHostService as unknown as (options: ServiceFixtureOptions) => ReturnType<typeof createAgentHostService>)({ appServer, token: TOKEN, workspaceRoot: '/tmp/agent-test' });
    const response = await service.handleRequest(new Request('http://127.0.0.1:8324/v1/turns', {
      method: 'POST',
      headers: { Origin: 'https://getbased.health' },
      body: '{}',
    }));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'unauthorized' });
  });

  it('advertises a versioned companion only to an allowed browser origin', async () => {
    const appServer = new FakeAppServer();
    const service = (createAgentHostService as unknown as (options: ServiceFixtureOptions) => ReturnType<typeof createAgentHostService>)({ appServer, token: TOKEN, workspaceRoot: '/tmp/agent-test' });
    const missingOrigin = await service.handleRequest(new Request('http://127.0.0.1:8324/v1/discovery'));
    expect(missingOrigin.status).toBe(403);
    const unpaired = await service.handleRequest(new Request('http://127.0.0.1:8324/v1/discovery', {headers:{Origin:'https://getbased.health'}}));
    expect(unpaired.status).toBe(401);
    expect(await unpaired.json()).toEqual({error:'pairing_required'});

    const response = await service.handleRequest(new Request('http://127.0.0.1:8324/v1/discovery', {
      headers: { Authorization: discoveryAuthorization, Origin: 'https://getbased.health' },
    }));
    expect(response.status).toBe(200);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://getbased.health');
    const discovery = await (response.json as () => Promise<{token?: unknown}>)();
    expect(discovery).toMatchObject({
      service: 'getbased-agent-host',
      protocolVersion: AGENT_HOST_PROTOCOL_VERSION,
      toolContractVersion: AGENT_TOOL_CONTRACT_VERSION,
      capabilities: expect.arrayContaining([
        AGENT_HOST_CAPABILITIES.CHAT_STREAM,
        AGENT_HOST_CAPABILITIES.APPLICATION_CONTEXT,
        AGENT_HOST_CAPABILITIES.IMAGE_UPLOAD,
        AGENT_HOST_CAPABILITIES.STRUCTURED_OUTPUT,
      ]),
      endpoint: 'http://127.0.0.1:8324',
      token: expect.stringMatching(/^[0-9a-f-]{36}$/),
      tokenExpiresAt: expect.any(String),
      agents: [expect.objectContaining({ id: 'codex', compatible: true, status: 'available' })],
    });

    const sessionStatus = await service.handleRequest(new Request('http://127.0.0.1:8324/v1/status', {
      headers: { Authorization: `Bearer ${discovery.token}`, Origin: 'https://getbased.health' },
    }));
    expect(sessionStatus.status).toBe(200);
    const wrongOrigin = await service.handleRequest(new Request('http://127.0.0.1:8324/v1/status', {
      headers: { Authorization: `Bearer ${discovery.token}`, Origin: 'https://app.getbased.health' },
    }));
    expect(wrongOrigin.status).toBe(401);

    const rejectedInstallToken = await service.handleRequest(new Request('http://127.0.0.1:8324/v1/status', {
      headers: { Authorization: `Bearer ${TOKEN}`, Origin: 'https://getbased.health' },
    }));
    expect(rejectedInstallToken.status).toBe(401);

    const status = await service.handleRequest(new Request('http://127.0.0.1:8324/v1/status', {
      headers: { Authorization: `Bearer ${TOKEN}`, Origin: 'http://127.0.0.1:8000' },
    }));
    expect(await status.json()).toMatchObject({
      protocolVersion: AGENT_HOST_PROTOCOL_VERSION,
      capabilities: expect.arrayContaining([AGENT_HOST_CAPABILITIES.DYNAMIC_TOOLS]),
    });
  });

  it('returns the sanitized Codex model and reasoning catalog', async () => {
    const appServer = new FakeAppServer();
    const service = (createAgentHostService as unknown as (options: ServiceFixtureOptions) => ReturnType<typeof createAgentHostService>)({ appServer, token: TOKEN, workspaceRoot: '/tmp/agent-test' });
    const response = await service.handleRequest(new Request('http://127.0.0.1:8324/v1/models', {
      headers: { Authorization: `Bearer ${TOKEN}`, Origin: 'http://127.0.0.1:8000' },
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ models: [{
      id: 'gpt-5.6-sol', model: 'gpt-5.6-sol', displayName: 'GPT-5.6-Sol', isDefault: true,
      inputModalities: ['text', 'image'],
      defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'Fast' }],
    }] });
  });

  it('lists safe execution targets and routes model discovery without exposing gateway credentials', async () => {
    const local = { getModelCatalog: vi.fn(async () => [{ id: 'local-model', model: 'local-model', displayName: 'Local', inputModalities: ['text'] }]) };
    const gateway = {
      getModelCatalog: vi.fn(async () => [{ id: 'remote-model', model: 'remote-model', displayName: 'Remote', inputModalities: ['text'] }]),
      prompt: vi.fn(async (options: Parameters<ClaudeAgentClient['prompt']>[0]) => {
        options.onEvent({ type: 'session', sessionId: 'personal-session', model: 'remote-model' });
        options.onEvent({ type: 'text_delta', delta: 'Personal answer' });
        options.onEvent({ type: 'done', finishReason: 'stop' });
      }),
    };
    const service = (createAgentHostService as unknown as (options: ServiceFixtureOptions) => ReturnType<typeof createAgentHostService>)({
      appServer: null, token: TOKEN, workspaceRoot: '/tmp/agent-test',
      agents: [{
        id: 'hermes', name: 'Hermes Agent', description: 'Agent', protocol: 'acp', client: local,
        routes: [{
          id: 'gateway-home', label: 'Omer · Homelab', description: 'Personal assistant',
          kind: 'gateway', protocol: 'hermes-gateway', status: 'available', supportsLocalTools: false,
          supportsFeatureJobs: false, supportsTextFeatureJobs: true,
          client: gateway, token: 'must-not-leak',
        }],
      }],
    });
    const headers = { Authorization: `Bearer ${TOKEN}`, Origin: 'http://127.0.0.1:8000' };
    const targetsResponse = await service.handleRequest(new Request('http://127.0.0.1:8324/v1/targets?agent=hermes', { headers }));
    expect(targetsResponse.status).toBe(200);
    const targetsText = await targetsResponse.text();
    expect(targetsText).not.toContain('must-not-leak');
    expect(JSON.parse(targetsText)).toEqual({ targets: [
      expect.objectContaining({ id: 'local', kind: 'local', supportsLocalTools: true }),
      expect.objectContaining({ id: 'gateway-home', kind: 'gateway', supportsLocalTools: false }),
    ] });

    const modelsResponse = await service.handleRequest(new Request('http://127.0.0.1:8324/v1/models?agent=hermes&target=gateway-home', { headers }));
    expect(await modelsResponse.json()).toEqual({ models: [expect.objectContaining({ id: 'remote-model' })] });
    expect(gateway.getModelCatalog).toHaveBeenCalled();
    expect(local.getModelCatalog).not.toHaveBeenCalled();

    await service.handleRequest(new Request('http://127.0.0.1:8324/v1/models?agent=hermes&target=gateway-home&refresh=true', { headers }));
    expect(gateway.getModelCatalog).toHaveBeenLastCalledWith({ refresh: true });

    const turn = await service.handleRequest(turnRequest({
      agent: 'hermes', target: 'gateway-home', instructions: 'Enabled context: Ferritin 42 ng/mL.',
    }));
    const reader = turn.body!.getReader();
    const decoder = new TextDecoder();
    const buffer = { value: '' };
    await nextEvent(reader, decoder, buffer);
    await nextEvent(reader, decoder, buffer);
    await nextEvent(reader, decoder, buffer);
    expect(gateway.prompt).toHaveBeenCalledWith(expect.objectContaining({
      instructions: expect.stringContaining('Enabled context: Ferritin 42 ng/mL.'),
    }));
    expect(gateway.prompt.mock.calls[0]![0].instructions).toContain('existing personal agent');
    const feature = await service.handleRequest(turnRequest({ agent: 'hermes', target: 'gateway-home', purpose: 'feature', tools: [], instructions: 'Explain synthetic markers only.' }));
    expect(feature.status).toBe(200);
    expect(await feature.text()).toContain('Personal answer');
    expect(gateway.prompt).toHaveBeenLastCalledWith(expect.objectContaining({ instructions: expect.stringContaining('Explain synthetic markers only.'), allowedToolNames: [] }));
    const imageFeature = await service.handleRequest(turnRequest({ agent: 'hermes', target: 'gateway-home', purpose: 'feature', tools: [], imageUploadIds: ['synthetic-image'] }));
    expect(imageFeature.status).toBe(400);
    expect(await imageFeature.text()).toContain('text explanations only');
  });

  it('routes model discovery and streaming turns through an ACP agent', async () => {
    const acp = {
      getModelCatalog: vi.fn(async () => [{
        id: 'open-model', model: 'open-model', displayName: 'Open Model', isDefault: true,
        inputModalities: ['text'], supportedReasoningEfforts: [],
      }]),
      ensureSession: vi.fn<(options: Parameters<ACPAgentClient['ensureSession']>[0]) => Promise<{sessionId: string; configOptions: unknown[]}>>(async () => ({ sessionId: 'acp/session:1', configOptions: [] })),
      configureSession: vi.fn(async () => []),
      prompt: vi.fn(async (options: Omit<Parameters<ACPAgentClient['prompt']>[0], 'onNotification'> & {onNotification(message: unknown): void}) => {
        options.onNotification({ params: { sessionId: options.sessionId, update: {
          sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'From OpenCode' },
        } } });
        return { stopReason: 'end_turn' };
      }),
    };
    const service = (createAgentHostService as unknown as (options: ServiceFixtureOptions) => ReturnType<typeof createAgentHostService>)({
      appServer: null, token: TOKEN, workspaceRoot: '/tmp/agent-test', bundlePath: '/tmp/getbased-companion.mjs',
      agents: [{ id: 'opencode', name: 'OpenCode', description: 'Agent', protocol: 'acp', client: acp }],
    });
    const models = await service.handleRequest(new Request('http://127.0.0.1:8324/v1/models?agent=opencode&model=open-model', {
      headers: { Authorization: `Bearer ${TOKEN}`, Origin: 'http://127.0.0.1:8000' },
    }));
    expect(await models.json()).toMatchObject({ models: [expect.objectContaining({ id: 'open-model' })] });
    expect(acp.getModelCatalog).toHaveBeenCalledWith({ model: 'open-model' });

    const response = await service.handleRequest(turnRequest({ agent: 'opencode', model: 'open-model' }));
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const buffer = { value: '' };
    const session = await nextEvent(reader, decoder, buffer);
    expect(session).toMatchObject({ type: 'session', model: 'open-model' });
    expect(session.threadId).toMatch(/^v3\.opencode\./);
    expect(await nextEvent(reader, decoder, buffer)).toEqual({ type: 'text_delta', delta: 'From OpenCode' });
    expect(await nextEvent(reader, decoder, buffer)).toEqual({ type: 'done', finishReason: 'end_turn' });
    expect(acp.ensureSession.mock.calls[0]![0].mcpServers[0]).toMatchObject({ name: 'getbased', command: process.execPath });

    const resumed = await service.handleRequest(turnRequest({
      agent: 'opencode', threadId: session.threadId,
      instructions: 'Updated enabled context: ferritin is now 46 ng/mL.',
    }));
    const resumedReader = resumed.body!.getReader();
    const resumedBuffer = { value: '' };
    expect(await nextEvent(resumedReader, decoder, resumedBuffer)).toMatchObject({ type: 'session', resumed: true });
    expect(acp.ensureSession).toHaveBeenLastCalledWith(expect.objectContaining({ requestedSessionId: 'acp/session:1' }));
    await nextEvent(resumedReader, decoder, resumedBuffer);
    await nextEvent(resumedReader, decoder, resumedBuffer);
    expect((acp.prompt.mock.calls[1]![0].prompt[0] as {text?: unknown}).text)
      .toContain('Updated enabled context: ferritin is now 46 ng/mL.');

    const restartedService = (createAgentHostService as unknown as (options: ServiceFixtureOptions) => ReturnType<typeof createAgentHostService>)({
      appServer: null, token: TOKEN, workspaceRoot: '/tmp/agent-test-new', bundlePath: '/tmp/getbased-companion.mjs',
      agents: [{ id: 'opencode', name: 'OpenCode', description: 'Agent', protocol: 'acp', client: acp }],
    });
    const stale = await restartedService.handleRequest(turnRequest({ agent: 'opencode', threadId: session.threadId }));
    expect(stale.status).toBe(400);
    expect(await stale.json()).toEqual({ error: 'invalid_thread_session' });
  });

  it('pauses and resumes new AI work through the authenticated control endpoint', async () => {
    const appServer = new FakeAppServer();
    const service = (createAgentHostService as unknown as (options: ServiceFixtureOptions) => ReturnType<typeof createAgentHostService>)({
      appServer, token: TOKEN, workspaceRoot: '/tmp/agent-test',
      runtimeInfo: () => ({ companionVersion: '1.0.0', runtimeMode: 'installed', platform: 'linux' }),
    });
    const control = (action: string) => service.handleRequest(new Request('http://127.0.0.1:8324/v1/control', {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:8000' },
      body: JSON.stringify({ action }),
    }));

    const paused = await control('pause');
    expect(await paused.json()).toMatchObject({
      state: 'paused', paused: true, companionVersion: '1.0.0', runtimeMode: 'installed',
    });
    const blockedTurn = await service.handleRequest(turnRequest());
    expect(blockedTurn.status).toBe(503);
    expect(await blockedTurn.json()).toEqual({ error: 'companion_paused' });
    const resumed = await control('resume');
    expect(await resumed.json()).toMatchObject({ state: 'running', paused: false });
  });

  it('delegates installation controls but rejects them while a turn is active', async () => {
    const appServer = new FakeAppServer();
    const controlHandler = vi.fn(async (action: unknown) => ({ action, installed: true }));
    const service = (createAgentHostService as unknown as (options: ServiceFixtureOptions) => ReturnType<typeof createAgentHostService>)({
      appServer, token: TOKEN, workspaceRoot: '/tmp/agent-test', controlHandler,
    });
    const request = (action: string) => service.handleRequest(new Request('http://127.0.0.1:8324/v1/control', {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:8000' },
      body: JSON.stringify({ action }),
    }));
    const installed = await request('install');
    expect(await installed.json()).toMatchObject({ action: 'install', installed: true });
    expect(controlHandler).toHaveBeenCalledWith('install', { origin: 'http://127.0.0.1:8000' });
    const restarted = await request('restart-companion');
    expect(await restarted.json()).toMatchObject({ action: 'restart-companion' });
    expect(controlHandler).toHaveBeenCalledWith('restart-companion', { origin: 'http://127.0.0.1:8000' });

    const turn = await service.handleRequest(turnRequest());
    const reader = turn.body!.getReader();
    await nextEvent(reader, new TextDecoder(), { value: '' });
    const managementEndpoint = 'http://127.0.0.1:8324';
    const pair = await service.handleRequest(new Request(managementEndpoint + '/manage/pair', {
      method:'POST', headers: { Host:'127.0.0.1:8324', Origin:managementEndpoint, 'Sec-Fetch-Site':'same-origin', Authorization:`Bearer ${companionManagementCode(TOKEN, managementEndpoint)}` },
    }));
    expect(pair.status).toBe(200);
    const {token:managementToken} = await pair.json() as {token:string};
    for (const action of ['install', 'uninstall', 'restart-companion', 'pause']) {
      const blocked = await request(action);
      expect(blocked.status).toBe(409);
      expect(await blocked.json()).toEqual({ error: 'finish_the_active_response_first' });
      const localBlocked = await service.handleRequest(new Request('http://127.0.0.1:8324/manage/control', {
        method: 'POST', headers: {
          Host: '127.0.0.1:8324', Origin: 'http://127.0.0.1:8324', 'Sec-Fetch-Site': 'same-origin',
          Authorization: `Bearer ${managementToken}`, 'Content-Type': 'application/json',
        }, body: JSON.stringify({ action }),
      }));
      expect(localBlocked.status).toBe(409);
      expect(await localBlocked.json()).toEqual({ error: 'finish_the_active_response_first' });
    }
    appServer.emit('notification', {
      method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } },
    });
  });

  it('starts a read-only Codex turn and relays text and completion', async () => {
    const appServer = new FakeAppServer();
    const service = (createAgentHostService as unknown as (options: ServiceFixtureOptions) => ReturnType<typeof createAgentHostService>)({ appServer, token: TOKEN, workspaceRoot: '/tmp/agent-test' });
    const response = await service.handleRequest(turnRequest({ model: 'gpt-5.6-sol', effort: 'high' }));
    expect(response.status).toBe(200);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('http://127.0.0.1:8000');
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const buffer = { value: '' };
    const session = await nextEvent(reader, decoder, buffer);
    expect(session).toMatchObject({ type: 'session', turnId: 'turn-1' });
    expect(session.threadId).toMatch(/^v1\.thread-1\.[A-Za-z0-9_-]{43}$/);

    const start = appServer.requests.find(entry => entry.method === 'thread/start');
    expect(start!.params).toMatchObject({
      sandbox: 'read-only',
      approvalPolicy: 'never',
      runtimeWorkspaceRoots: [],
      environments: [],
    });
    expect((start!.params.dynamicTools as {name?: unknown}[]).map(tool => tool.name)).toEqual(['getbased_lab_context']);
    const turn = appServer.requests.find(entry => entry.method === 'turn/start');
    expect(turn!.params).toMatchObject({ model: 'gpt-5.6-sol', effort: 'high' });

    appServer.emit('notification', {
      method: 'model/rerouted',
      params: { threadId: 'thread-1', turnId: 'turn-1', fromModel: 'gpt-5.6-sol', toModel: 'gpt-5.6-terra' },
    });
    expect(await nextEvent(reader, decoder, buffer)).toEqual({ type: 'model', model: 'gpt-5.6-terra' });
    appServer.emit('notification', {
      method: 'item/started',
      params: { threadId: 'thread-1', turnId: 'turn-1', item: { type: 'webSearch', query: 'generic research' } },
    });
    expect(await nextEvent(reader, decoder, buffer)).toEqual({
      type: 'activity', activity: 'web_search', status: 'started', query: 'generic research',
    });
    appServer.emit('notification', {
      method: 'item/agentMessage/delta',
      params: { threadId: 'thread-1', turnId: 'turn-1', delta: 'Your ApoB improved.' },
    });
    expect(await nextEvent(reader, decoder, buffer)).toEqual({ type: 'text_delta', delta: 'Your ApoB improved.' });
    appServer.emit('notification', {
      method: 'turn/completed',
      params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } },
    });
    expect(await nextEvent(reader, decoder, buffer)).toEqual({ type: 'done', finishReason: 'stop' });
    expect((await reader.read()).done).toBe(true);
  });

  it('surfaces failed Codex turns without echoing private provider diagnostics', async () => {
    const appServer = new FakeAppServer();
    const service = (createAgentHostService as unknown as (options: ServiceFixtureOptions) => ReturnType<typeof createAgentHostService>)({ appServer, token: TOKEN, workspaceRoot:'/tmp/agent-test' });
    const response = await service.handleRequest(turnRequest());
    const reader = response.body!.getReader(), decoder = new TextDecoder(), buffer = {value:''};
    await nextEvent(reader, decoder, buffer);
    appServer.emit('notification', {method:'turn/completed', params:{threadId:'thread-1', turn:{id:'turn-1', status:'failed', error:{message:'private path /home/private secret-token'}}}});
    expect(await nextEvent(reader, decoder, buffer)).toEqual({type:'error', message:'The selected agent could not complete this response. Try again, or choose another model in AI settings.'});
    expect((await reader.read()).done).toBe(true);
  });

  it('validates a temporary image upload and supplies it to a structured feature turn', async () => {
    const workspaceRoot = mkdtempSync(join(tmpdir(), 'getbased-agent-host-test-'));
    try {
      const appServer = new FakeAppServer();
      const service = (createAgentHostService as unknown as (options: ServiceFixtureOptions) => ReturnType<typeof createAgentHostService>)({ appServer, token: TOKEN, workspaceRoot });
      const upload = await service.handleRequest(new Request('http://127.0.0.1:8324/v1/uploads', {
        method: 'POST',
        headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'image/png', Origin: 'http://127.0.0.1:8000' },
        body: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      }));
      expect(upload.status).toBe(201);
      const { uploadId } = await upload.json();

      const response = await service.handleRequest(turnRequest({
        purpose: 'feature', tools: [], imageUploadIds: [uploadId],
        outputSchema: { type: 'object', properties: { mealName: { type: 'string' } } },
      }));
      const reader = response.body!.getReader();
      const buffer = { value: '' };
      await nextEvent(reader, new TextDecoder(), buffer);
      const turn = appServer.requests.find(entry => entry.method === 'turn/start');
      expect((turn!.params.input as {path: string}[])[0]!).toMatchObject({ type: 'localImage' });
      expect(existsSync((turn!.params.input as {path: string}[])[0]!.path)).toBe(true);
      expect(turn!.params.outputSchema).toMatchObject({ type: 'object' });
      expect(appServer.requests.find(entry => entry.method === 'thread/start')!.params.dynamicTools).toEqual([]);

      appServer.emit('notification', {
        method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } },
      });
      await nextEvent(reader, new TextDecoder(), buffer);
      await vi.waitFor(() => expect(existsSync((turn!.params.input as {path: string}[])[0]!.path)).toBe(false));
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });

  it('injects bounded visible history only when starting a new Codex thread', async () => {
    const appServer = new FakeAppServer();
    const service = (createAgentHostService as unknown as (options: ServiceFixtureOptions) => ReturnType<typeof createAgentHostService>)({ appServer, token: TOKEN, workspaceRoot: '/tmp/agent-test' });
    const response = await service.handleRequest(turnRequest({
      history: [
        { role: 'user', content: 'Earlier question' },
        { role: 'assistant', content: 'Earlier answer' },
      ],
    }));
    const reader = response.body!.getReader();
    const buffer = { value: '' };
    await nextEvent(reader, new TextDecoder(), buffer);
    expect(appServer.requests).toContainEqual({
      method: 'thread/inject_items',
      params: {
        threadId: 'thread-1',
        items: [
          { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Earlier question' }] },
          { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Earlier answer' }] },
        ],
      },
    });
    appServer.emit('notification', {
      method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } },
    });
    await nextEvent(reader, new TextDecoder(), buffer);
  });

  it('interrupts and releases a Codex turn when its response stream is cancelled', async () => {
    const appServer = new FakeAppServer();
    const controlHandler = vi.fn(async (action: unknown) => ({ action }));
    const service = (createAgentHostService as unknown as (options: ServiceFixtureOptions) => ReturnType<typeof createAgentHostService>)({
      appServer, token: TOKEN, workspaceRoot: '/tmp/agent-test', controlHandler,
    });
    const response = await service.handleRequest(turnRequest());
    const reader = response.body!.getReader();
    await nextEvent(reader, new TextDecoder(), { value: '' });

    await reader.cancel();
    await vi.waitFor(() => expect(appServer.requests).toContainEqual({
      method: 'turn/interrupt', params: { threadId: 'thread-1', turnId: 'turn-1' },
    }));

    const control = await service.handleRequest(new Request('http://127.0.0.1:8324/v1/control', {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:8000' },
      body: JSON.stringify({ action: 'restart' }),
    }));
    expect(control.status).toBe(200);
    expect(controlHandler).toHaveBeenCalledWith('restart', { origin: 'http://127.0.0.1:8000' });
  });

  it('does not start a Codex thread after the browser cancels during initialization', async () => {
    const appServer = new FakeAppServer();
    let finishInitialization: ((value: unknown) => void) | undefined;
    appServer.initialize = vi.fn(() => new Promise(resolve => { finishInitialization = resolve; }));
    const service = (createAgentHostService as unknown as (options: ServiceFixtureOptions) => ReturnType<typeof createAgentHostService>)({ appServer, token: TOKEN, workspaceRoot: '/tmp/agent-test' });
    const response = await service.handleRequest(turnRequest());

    await response.body!.getReader().cancel();
    finishInitialization!({ userAgent: 'fake' });

    await vi.waitFor(() => expect(appServer.initialize).toHaveBeenCalledOnce());
    expect(appServer.requests).toEqual([]);
  });

  it('round-trips an allowlisted dynamic tool and declines other requests', async () => {
    vi.useFakeTimers();
    const appServer = new FakeAppServer();
    const service = (createAgentHostService as unknown as (options: ServiceFixtureOptions) => ReturnType<typeof createAgentHostService>)({ appServer, token: TOKEN, workspaceRoot: '/tmp/agent-test' });
    const response = await service.handleRequest(turnRequest());
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const buffer = { value: '' };
    await nextEvent(reader, decoder, buffer);

    appServer.emit('serverRequest', {
      id: 41,
      method: 'item/tool/call',
      params: {
        threadId: 'thread-1', turnId: 'turn-1', callId: 'call-1',
        tool: 'getbased_lab_context', namespace: null, arguments: {},
      },
    });
    const toolCall = await nextEvent(reader, decoder, buffer);
    expect(toolCall).toMatchObject({ type: 'tool_call', tool: 'getbased_lab_context' });

    const toolResponse = await service.handleRequest(new Request(`http://127.0.0.1:8324/v1/responses/${toolCall.responseId}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ success: true, contentItems: [{ type: 'inputText', text: 'ApoB: 80 mg/dL' }] }),
    }));
    expect(toolResponse.status).toBe(200);
    expect(appServer.responses).toContainEqual({
      id: 41,
      result: { success: true, contentItems: [{ type: 'inputText', text: 'ApoB: 80 mg/dL' }] },
    });

    appServer.emit('serverRequest', { id: 42, method: 'item/commandExecution/requestApproval', params: {} });
    expect(appServer.responses).toContainEqual({ id: 42, result: { decision: 'decline' } });
    vi.useRealTimers();
    appServer.emit('notification', {
      method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } },
    });
    await nextEvent(reader, decoder, buffer);
  });

  it('does not resume an unsigned Codex thread identifier', async () => {
    const appServer = new FakeAppServer();
    const service = (createAgentHostService as unknown as (options: ServiceFixtureOptions) => ReturnType<typeof createAgentHostService>)({ appServer, token: TOKEN, workspaceRoot: '/tmp/agent-test' });
    const response = await service.handleRequest(turnRequest({ threadId: 'thread-from-another-client' }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'invalid_thread_session' });
    expect(appServer.requests).toEqual([]);
  });

  it('resumes only a host-signed thread handle', async () => {
    const appServer = new FakeAppServer();
    const service = (createAgentHostService as unknown as (options: ServiceFixtureOptions) => ReturnType<typeof createAgentHostService>)({ appServer, token: TOKEN, workspaceRoot: '/tmp/agent-test' });
    const first = await service.handleRequest(turnRequest({ applicationContext: '{"status":"pending","reviewActions":["Apply","Discard"]}' }));
    const firstReader = first.body!.getReader();
    const firstBuffer = { value: '' };
    const session = await nextEvent(firstReader, new TextDecoder(), firstBuffer);
    appServer.emit('notification', {
      method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } },
    });
    await nextEvent(firstReader, new TextDecoder(), firstBuffer);

    const second = await service.handleRequest(turnRequest({ threadId: session.threadId, prompt: 'Now remove the indexed document.', applicationContext: '{"status":"discarded","reviewActions":[]}' }));
    const secondReader = second.body!.getReader();
    const secondBuffer = { value: '' };
    await nextEvent(secondReader, new TextDecoder(), secondBuffer);
    expect(appServer.requests).toContainEqual({
      method: 'thread/resume',
      params: expect.objectContaining({ threadId: 'thread-1', sandbox: 'read-only', runtimeWorkspaceRoots: [] }),
    });
    const currentInput = appServer.requests.filter(entry => entry.method === 'turn/start').at(-1)!.params.input;
    expect(currentInput).toEqual([
      { type: 'text', text: expect.stringContaining('{"status":"discarded","reviewActions":[]}') },
      { type: 'text', text: 'Now remove the indexed document.' },
    ]);
    expect(JSON.stringify(currentInput)).not.toContain('"status":"pending"');
    appServer.emit('notification', {
      method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } },
    });
    await nextEvent(secondReader, new TextDecoder(), secondBuffer);
  });
  it.each([null, 42, 'x'.repeat(100001)])('rejects malformed or oversized application state without truncation', async applicationContext => {
    const appServer = new FakeAppServer();
    const service = (createAgentHostService as unknown as (options: ServiceFixtureOptions) => ReturnType<typeof createAgentHostService>)({ appServer, token: TOKEN, workspaceRoot: '/tmp/agent-test' });
    const response = await service.handleRequest(turnRequest({ applicationContext })); expect(response.status).toBe(400); expect(await response.json()).toEqual({ error: 'invalid_application_context' }); expect(appServer.requests).toEqual([]);
  });
});

it('requires explicit no-tools chat and does not resume a session with the opposite tool permission', async () => {
  const appServer = new FakeAppServer();
  const service = (createAgentHostService as unknown as (options: ServiceFixtureOptions) => ReturnType<typeof createAgentHostService>)({ appServer, token: TOKEN, workspaceRoot: '/tmp/agent-test' });
  const missing = await service.handleRequest(turnRequest({ tools: [] })); expect(await missing.json()).toEqual({ error: 'no_allowed_tools' });
  const forged = await service.handleRequest(turnRequest({ chatControlsEnabled: false })); expect(await forged.json()).toEqual({ error: 'chat_controls_disabled' });
  for (const enabled of [false, true]) {
    const response = await service.handleRequest(turnRequest({ ...(enabled ? {} : { tools: [], chatControlsEnabled: false }) }));
    expect(response.status).toBe(200); const reader = response.body!.getReader(), buffer = { value: '' };
    const session = await nextEvent(reader, new TextDecoder(), buffer);
    expect(appServer.requests.filter(r => r.method === 'thread/start').at(-1)!.params.dynamicTools).toEqual(enabled ? expect.arrayContaining([expect.objectContaining({ name: 'getbased_lab_context' })]) : []);
    appServer.emit('notification', { method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } } });
    await nextEvent(reader, new TextDecoder(), buffer);
    const switched = await service.handleRequest(turnRequest({ threadId: session.threadId, ...(!enabled ? {} : { tools: [], chatControlsEnabled: false }) }));
    expect(switched.status).toBe(400); expect(await switched.json()).toEqual({ error: 'invalid_thread_session' });
    if (!enabled) {
      const stripped = await service.handleRequest(turnRequest({ threadId: String(session.threadId).slice(6) }));
      expect(stripped.status).toBe(400); expect(await stripped.json()).toEqual({ error: 'invalid_thread_session' });
    }
  }
});

it('starts a fresh Codex session when bound tool capabilities change and replays visible history', async () => {
  const appServer = new FakeAppServer(), original = appServer.request.bind(appServer); let starts = 0;
  appServer.request = async (method, params) => {
    const result = await original(method, params);
    if (method === 'thread/start' && result.thread) result.thread.id = `scope-thread-${++starts}`;
    return result;
  };
  const service = (createAgentHostService as unknown as (options: ServiceFixtureOptions) => ReturnType<typeof createAgentHostService>)({ appServer, token: TOKEN, workspaceRoot: '/tmp/agent-test' });
  const run = async (body: Record<string, unknown>) => {
    const response = await service.handleRequest(turnRequest(body)); expect(response.status).toBe(200);
    const reader = response.body!.getReader(), decoder = new TextDecoder(), buffer = { value: '' };
    const session = await nextEvent(reader, decoder, buffer); expect(session.type).toBe('session');
    const threadId = appServer.requests.findLast(request => request.method === 'turn/start')!.params.threadId;
    appServer.emit('notification', { method: 'turn/completed', params: { threadId, turn: { id: 'turn-1', status: 'completed' } } });
    expect((await nextEvent(reader, decoder, buffer)).type).toBe('done'); await reader.cancel(); return session;
  };
  const first = await run({}); expect(first.resumed).toBe(false);
  const tools = [{ name: 'getbased_read_context_card' }];
  const second = await run({ threadId: first.threadId, tools, history: [{ role: 'user', content: 'Visible context retained.' }] });
  expect(second.resumed).toBe(false); expect(second.threadId).not.toBe(first.threadId);
  expect(appServer.requests.filter(request => request.method === 'thread/start')).toHaveLength(2);
  expect(appServer.requests.findLast(request => request.method === 'thread/start')!.params.dynamicTools).toEqual(getCodexDynamicTools().filter(tool => tool.name === 'getbased_read_context_card'));
  expect(appServer.requests.findLast(request => request.method === 'thread/inject_items')!.params).toEqual({ threadId: 'scope-thread-2', items: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Visible context retained.' }] }] });
  const third = await run({ threadId: second.threadId, tools }); expect(third.resumed).toBe(true);
  expect(appServer.requests.filter(request => request.method === 'thread/start')).toHaveLength(2);
  expect(appServer.requests.filter(request => request.method === 'thread/resume')).toHaveLength(1);
});
