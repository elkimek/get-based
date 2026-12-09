// @vitest-environment node

import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { ACPAgentClient, normalizeACPModelCatalog } from '../lib/acp-agent-client.js';

describe('ACP agent model catalogs', () => {
  it('rejects a removed model rather than silently using a different one', async () => {
    const client = new ACPAgentClient({ id: 'hermes', command: 'hermes', args: [], cwd: '/tmp' });
    client.request = vi.fn() as typeof client.request;
    await expect(client.configureSession('s', [], 'removed', '', {
      currentModelId: 'available', availableModels: [{ modelId: 'available' }],
    })).rejects.toThrow('model is unavailable');
    expect(client.request).not.toHaveBeenCalled();
  });

  it('refreshes the catalog from a fresh session without restarting active chats', async () => {
    const client = new ACPAgentClient({ id: 'hermes', command: 'hermes', args: [], cwd: '/tmp' });
    client.initialize = vi.fn(async () => ({}));
    client.request = vi.fn(async () => ({ sessionId: 'catalog', models: {
      currentModelId: 'a', availableModels: [{ modelId: 'a' }],
    } })) as typeof client.request;
    await client.getModelCatalog();
    await client.getModelCatalog();
    expect(client.request).toHaveBeenCalledTimes(1);
    await client.getModelCatalog({ refresh: true });
    expect(client.request).toHaveBeenCalledTimes(2);
    expect((client.request as ReturnType<typeof vi.fn>).mock.calls.map(([method]) => method)).toEqual(['session/new', 'session/new']);
  });

  it('grants only active-turn Grok MCP tools once and denies unrelated permissions', async () => {
    const client = new ACPAgentClient({ id: 'grok', command: 'grok', args: [], cwd: '/tmp' });
    const write = vi.fn();
    const controller = new AbortController();
    client.child = { stdin: { write } } as unknown as ChildProcessWithoutNullStreams;
    const permission = (tool = 'getbased__getbased_lab_context', sessionId = 'turn', variant = 'UseTool') => {
      client.handleLine(JSON.stringify({ id: 1, method: 'session/request_permission', params: {
        sessionId, toolCall: { title: 'getbased__getbased_lab_context', rawInput: { variant, tool_name: tool } },
        options: [{ optionId: 'always', kind: 'allow_always' }, { optionId: 'once', kind: 'allow_once' }],
      } }));
      return JSON.parse(write.mock.lastCall![0]).result.outcome;
    };
    client.request = vi.fn(async () => {
      expect(permission()).toEqual({ outcome: 'selected', optionId: 'once' });
      expect(permission('getbased__getbased_save_draft')).toEqual({ outcome: 'cancelled' });
      expect(permission('terminal')).toEqual({ outcome: 'cancelled' });
      expect(permission(undefined, 'different-session')).toEqual({ outcome: 'cancelled' });
      expect(permission(undefined, 'turn', 'RunCommand')).toEqual({ outcome: 'cancelled' });
      controller.abort();
      expect(permission()).toEqual({ outcome: 'cancelled' });
      return { stopReason: 'end_turn' };
    }) as typeof client.request;
    expect(permission()).toEqual({ outcome: 'cancelled' });
    await client.prompt({ sessionId: 'turn', prompt: [], allowedToolNames: ['getbased_lab_context'], signal: controller.signal, onNotification() {} });
    expect(permission()).toEqual({ outcome: 'cancelled' });
  });

  it('normalizes standard session config options', () => {
    expect(normalizeACPModelCatalog({ configOptions: [
      { id: 'model', category: 'model', currentValue: 'model-a', options: [
        { value: 'model-a', name: 'Model A' }, { value: 'model-b', name: 'Model B' },
        { value: 'model-disabled', name: 'Disabled model', available: false },
      ] },
      { id: 'thought_level', category: 'thought_level', currentValue: 'medium', options: [
        { value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' },
      ] },
    ] })).toEqual([
      expect.objectContaining({ id: 'model-a', displayName: 'Model A', isDefault: true, defaultReasoningEffort: 'medium' }),
      expect.objectContaining({ id: 'model-b', displayName: 'Model B', isDefault: false }),
    ]);
  });

  it('normalizes Grok model metadata and model-specific reasoning', () => {
    const models = normalizeACPModelCatalog({ _meta: { modelState: {
      currentModelId: 'grok-4.6', availableModels: [{
        id: 'grok-4.6', name: 'Grok 4.6', _meta: {
          reasoningEfforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High', selected: true }],
        },
      }],
    } } });
    expect(models[0]).toMatchObject({
      id: 'grok-4.6', isDefault: true, defaultReasoningEffort: 'high',
      supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }],
    });
  });

  it('recognizes OpenCode effort options and applies them per session', async () => {
    const models = normalizeACPModelCatalog({ configOptions: [
      { id: 'model', category: 'model', currentValue: 'opencode/free', options: [
        { value: 'opencode/free', name: 'OpenCode/Free' },
      ] },
      { id: 'effort', category: 'thought_level', currentValue: 'medium', options: [
        { value: 'low', name: 'Low' }, { value: 'high', name: 'High' },
      ] },
    ] });
    expect(models[0]).toMatchObject({
      defaultReasoningEffort: 'medium',
      supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }],
    });

    const client = new ACPAgentClient({ id: 'opencode', command: 'opencode', args: ['acp'], cwd: '/tmp' });
    client.request = vi.fn(async () => ({ configOptions: [] })) as typeof client.request;
    await client.configureSession('session-1', [{
      id: 'effort', category: 'thought_level', currentValue: 'medium', options: [],
    }], '', 'high');
    expect(client.request).toHaveBeenCalledWith('session/set_config_option', {
      sessionId: 'session-1', configId: 'effort', value: 'high',
    });
  });

  it('uses the ACP model extension for Hermes session-local model choices', async () => {
    const client = new ACPAgentClient({ id: 'hermes', command: 'hermes', args: ['acp'], cwd: '/tmp' });
    client.request = vi.fn(async () => ({})) as typeof client.request;
    await client.configureSession('session-2', [], 'openai-codex:gpt-5.6-terra', '', {
      currentModelId: 'openai-codex:gpt-5.6-sol',
      availableModels: [
        { modelId: 'openai-codex:gpt-5.6-sol' }, { modelId: 'openai-codex:gpt-5.6-terra' },
      ],
    });
    expect(client.request).toHaveBeenCalledWith('session/set_model', {
      sessionId: 'session-2', modelId: 'openai-codex:gpt-5.6-terra',
    });
  });

  it('starts a fresh session when an ACP session can no longer be loaded', async () => {
    const client = new ACPAgentClient({ id: 'opencode', command: 'opencode', args: ['acp'], cwd: '/tmp/current' });
    client.initialize = vi.fn(async () => ({ agentCapabilities: { loadSession: true } }));
    client.request = vi.fn(async (method: string) => {
      if (method === 'session/load') throw new Error('Previous workspace no longer exists.');
      if (method === 'session/new') return { sessionId: 'fresh-session', configOptions: [] };
      throw new Error(`Unexpected request: ${method}`);
    }) as typeof client.request;

    await expect(client.ensureSession({ requestedSessionId: 'stale-session', mcpServers: [] }))
      .resolves.toMatchObject({ sessionId: 'fresh-session' });
    expect(client.request).toHaveBeenNthCalledWith(1, 'session/load', {
      sessionId: 'stale-session', cwd: '/tmp/current', mcpServers: [],
    });
    expect(client.request).toHaveBeenNthCalledWith(2, 'session/new', {
      cwd: '/tmp/current', mcpServers: [],
    });
  });

  it('reuses one private catalog session across per-model option refreshes', async () => {
    const client = new ACPAgentClient({ id: 'opencode', command: 'opencode', args: ['acp'], cwd: '/tmp/current' });
    client.initialize = vi.fn(async () => ({ agentCapabilities: { promptCapabilities: { image: true } } }));
    client.request = vi.fn(async (method: string, params: unknown) => {
      if (method === 'session/new') return {
        sessionId: 'catalog-session',
        configOptions: [{ id: 'model', category: 'model', currentValue: 'model-a', options: [
          { value: 'model-a', name: 'Model A' }, { value: 'model-b', name: 'Model B' },
        ] }],
      };
      if (method === 'session/set_config_option') return {
        configOptions: [{ id: 'model', category: 'model', currentValue: (params as { value?: unknown }).value, options: [
          { value: 'model-a', name: 'Model A' }, { value: 'model-b', name: 'Model B' },
        ] }],
      };
      throw new Error(`Unexpected request: ${method}`);
    }) as typeof client.request;

    await client.loadModelCatalog({ model: 'model-a' });
    await client.loadModelCatalog({ model: 'model-b' });

    expect((client.request as ReturnType<typeof vi.fn>).mock.calls.filter(([method]) => method === 'session/new')).toHaveLength(1);
    expect(client.request).toHaveBeenCalledWith('session/set_config_option', {
      sessionId: 'catalog-session', configId: 'model', value: 'model-b',
    });
  });
});

it('normalizes grouped models while ignoring null and malformed option containers', () => {
  expect(normalizeACPModelCatalog({configOptions:[{id:'model',options:[null,{options:[{value:'nested',name:'Nested model'}]}]}]})).toEqual([expect.objectContaining({id:'nested'})]);
  expect(normalizeACPModelCatalog({configOptions:[{id:'model',options:null}]})).toEqual([]);
});
it('evicts all metadata of the oldest tracked session while retaining bounded new sessions', () => {
  const client=new ACPAgentClient({id:'grok',command:'unused',args:[],cwd:'/tmp'});
  for(let i=0;i<129;i++) client.rememberSession(`session-${i}`,{configOptions:[{id:'model'}],models:{currentModelId:String(i)}});
  expect(client.sessions.size).toBe(128);expect(client.sessions.has('session-0')).toBe(false);
  expect(client.sessionCatalogs.has('session-0')).toBe(false);expect(client.sessionModelStates.has('session-0')).toBe(false);
  expect(client.sessions.has('session-128')).toBe(true);expect(client.sessionModelStates.get('session-128')).toMatchObject({currentModelId:'128'});
});
it('resumes a saved session before considering a new session', async () => {
  const client=new ACPAgentClient({id:'grok',command:'unused',args:[],cwd:'/tmp'});
  client.initialize=vi.fn(async()=>({agentCapabilities:{sessionCapabilities:{resume:true}}}));
  const request=vi.fn(async()=>({configOptions:[{id:'model'}],models:{currentModelId:'original'}}));client.request=request as typeof client.request;
  await expect(client.ensureSession({requestedSessionId:'saved',mcpServers:[]})).resolves.toMatchObject({sessionId:'saved',modelState:{currentModelId:'original'}});
  expect(request).toHaveBeenCalledExactlyOnceWith('session/resume',{sessionId:'saved',cwd:'/tmp',mcpServers:[]});
  expect(client.sessions.has('saved')).toBe(true);
});

it('surfaces an actionable Grok sign-in error when ACP rejects unauthenticated sessions', async () => {
  const client = new ACPAgentClient({ id: 'grok', command: 'grok', args: ['agent', 'stdio'], cwd: '/tmp' });
  const write = vi.fn();
  client.child = { stdin: { write } } as unknown as ChildProcessWithoutNullStreams;
  const promise = client.request('session/new', { cwd: '/tmp', mcpServers: [] });
  client.handleLine(JSON.stringify({
    jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'Authentication required' },
  }));
  await expect(promise).rejects.toThrow('Grok requires sign-in. Run `grok login` once, then check the connection again.');
});

it('normalizes Antigravity auth errors and denies non-getbased tools on session/request_permission', async () => {
  const client = new ACPAgentClient({ id: 'antigravity', command: 'agy', args: ['acp', '--stdio'], cwd: '/tmp' });
  const write = vi.fn();
  client.child = { stdin: { write } } as unknown as ChildProcessWithoutNullStreams;

  const authPromise = client.request('session/new', { cwd: '/tmp', mcpServers: [] });
  client.handleLine(JSON.stringify({
    jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'Authentication required' },
  }));
  await expect(authPromise).rejects.toThrow('Antigravity requires sign-in. Run `agy acp --login` once, then check the connection again.');

  const permission = (rawInput: Record<string, unknown>, name = 'call_mcp_tool', sessionId = 'agy-turn') => {
    client.handleLine(JSON.stringify({
      id: 2, method: 'session/request_permission', params: {
        sessionId,
        toolCall: { name, rawInput },
        options: [{ optionId: 'always', kind: 'allow_always' }, { optionId: 'once', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }],
      },
    }));
    return JSON.parse(write.mock.lastCall![0]).result.outcome;
  };
  client.request = vi.fn(async () => {
    expect(permission({ ServerName: 'getbased', ToolName: 'getbased_lab_context' })).toEqual({ outcome: 'selected', optionId: 'once' });
    expect(permission({ serverName: 'getbased', toolName: 'getbased_lab_context' })).toEqual({ outcome: 'selected', optionId: 'once' });
    expect(permission({ tool_name: 'mcp__getbased__getbased_lab_context' }, '')).toEqual({ outcome: 'selected', optionId: 'once' });
    expect(permission({ ServerName: 'getbased', ToolName: 'getbased_lab_context' }, 'run_command')).toEqual({ outcome: 'cancelled' });
    expect(permission({ ServerName: 'other', ToolName: 'getbased_lab_context' })).toEqual({ outcome: 'cancelled' });
    expect(permission({ command: 'rm -rf /' }, 'run_command')).toEqual({ outcome: 'cancelled' });
    expect(permission({ ServerName: 'getbased', ToolName: 'undeclared_tool' })).toEqual({ outcome: 'cancelled' });
    return { stopReason: 'end_turn' };
  }) as typeof client.request;
  await client.prompt({
    sessionId: 'agy-turn', prompt: [], allowedToolNames: ['getbased_lab_context'],
    signal: new AbortController().signal, onNotification() {},
  });

  // Prefer configOptions (matching session/set_config_option) over effort-suffixed legacy models list.
  expect(normalizeACPModelCatalog({
    models: {
      currentModelId: 'gemini-4-neon-high',
      availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }],
    },
    configOptions: [
      { id: 'model', category: 'model', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }] },
      { id: 'thought_level', category: 'thought_level', currentValue: 'high', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
    ],
  })).toEqual([expect.objectContaining({
    id: 'gemini-4-neon',
    displayName: 'Gemini 4 Neon',
    isDefault: true,
    defaultReasoningEffort: 'high',
    supportedReasoningEfforts: [{ reasoningEffort: 'low', description: '' }, { reasoningEffort: 'high', description: '' }],
  })]);

  // Reusing a session whose configOptions model already matches must not fall back to legacy modelState.
  const cfgRequest = vi.fn(async () => ({ configOptions: [] }));
  client.request = cfgRequest as typeof client.request;
  await client.configureSession(
    'agy-resume',
    [
      { id: 'model', category: 'model', currentValue: 'gemini-4-hydrogen', options: [{ value: 'gemini-4-hydrogen' }] },
      { id: 'thought_level', category: 'thought_level', currentValue: 'low', options: [{ value: 'low' }] },
    ],
    'gemini-4-hydrogen',
    'low',
    { currentModelId: 'gemini-4-neon-high', availableModels: [{ modelId: 'gemini-4-neon-high' }] },
  );
  expect(cfgRequest).not.toHaveBeenCalled();
});
