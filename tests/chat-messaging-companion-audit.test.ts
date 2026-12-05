// @vitest-environment jsdom

import type { ChildProcess, ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ACPAgentClient } from '../lib/acp-agent-client.js';
import { startExternalAgentTurn } from '../lib/agent-host-external-turn.js';
import { createAgentHostService } from '../lib/agent-host-service.js';
import type { CodexHostMessage, ExternalAgentTurnOptions } from '../lib/agent-host-turn-state.js';
import { runAgentMCPBridge } from '../lib/agent-mcp-bridge.js';
import { observeAgentProcess } from '../lib/agent-process-lifecycle.js';
import type { AgentTurnOptions } from '../lib/agent-turn-types.js';
import { attachBoundedLineReader, readBoundedLines } from '../lib/bounded-line-reader.js';
import { ClaudeAgentClient } from '../lib/claude-agent-client.js';
import { CodexAppServerClient } from '../lib/codex-app-server-client.js';
import { OpenClawAgentClient } from '../lib/openclaw-agent-client.js';

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function makeFakeChild() {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const stdin = new PassThrough();
  const proc = Object.assign(new EventEmitter(), {
    stdout,
    stderr,
    stdin,
    pid: 12345,
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    kill: vi.fn((signal?: NodeJS.Signals) => {
      if (signal) proc.signalCode = signal;
      return true;
    }),
  });
  return proc;
}

async function readNdjsonStream(response: Response): Promise<Record<string, unknown>[]> {
  const text = await response.text();
  return text.split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>);
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.doUnmock('../js/crypto.js');
  vi.doUnmock('../js/utils.js');
  vi.doUnmock('../js/chat-threads.js');
  vi.doUnmock('../js/chat-runtime.js');
  vi.doUnmock('../js/chat-summaries.js');
  vi.doUnmock('../js/chat-personalities.js');
  vi.doUnmock('../js/data.js');
  vi.doUnmock('../js/data-merge.js');
  vi.doUnmock('../js/public-demo-mode.js');
  vi.doUnmock('../js/app-ai-interaction-modules.js');
  vi.doUnmock('../js/ai-execution-routing.js');
  vi.doUnmock('../js/agent-chat-backend.js');
  vi.doUnmock('../js/direct-chat-tools.js');
  vi.doUnmock('../js/api.js');
  vi.doUnmock('../js/lens.js');
  vi.doUnmock('../js/chat-panel.js');
  vi.doUnmock('../js/chat-model-preferences.js');
  vi.doUnmock('../js/chat-context-summary.js');
  vi.doUnmock('../js/chat-prompt-context.js');
  vi.doUnmock('../js/agent-model-catalog.js');
  vi.doUnmock('../js/agent-tool-runtime.js');
  vi.doUnmock('../js/schema.js');
  vi.doUnmock('../js/chat-discussion-callbacks.js');
  vi.doUnmock('../js/chat-discussion-round-prompts.js');
  vi.doUnmock('../js/chat-discussion-round-request.js');
  vi.doUnmock('../js/chat-discussion-round-state.js');
  vi.doUnmock('../js/chat-discussion-round-view.js');
  vi.doUnmock('../js/chat-live-message-component.js');
  vi.doUnmock('../js/chat-scroll.js');
  vi.doUnmock('../js/chat-discussion-ui.js');
  vi.doUnmock('../js/chat-stream-status.js');
  vi.doUnmock('../js/chat-thinking-status.js');
  vi.doUnmock('../js/ai-feature-routing.js');
  vi.doUnmock('../js/api-provider-storage.js');
  vi.doUnmock('../vendor/venice-e2ee.js');
  vi.doUnmock('../vendor/venice-dcap.js');
  vi.doUnmock('../vendor/venice-nvidia.js');
});

describe('P1-1: deleted conversation persistence & rollback safety', () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
  });

  it('refuses saving when thread is missing and rolls back orphaned body written mid-delete', async () => {
    const gate = deferred();
    const setItemMock = vi.fn(async (key: string, value: string) => {
      await gate.promise;
      localStorage.setItem(key, value);
    });
    const saveIndexMock = vi.fn(async () => true);

    vi.doMock('../js/crypto.js', () => ({
      encryptedGetItem: vi.fn(async () => null),
      encryptedSetItem: setItemMock,
      encryptedRemoveItem: vi.fn(async (key: string) => { localStorage.removeItem(key); }),
    }));
    vi.doMock('../js/utils.js', async original => ({
      ...await original<typeof import('../js/utils.js')>(),
      showConfirmDialog: vi.fn(async () => true),
      showNotification: vi.fn(),
    }));
    vi.doMock('../js/chat-threads.js', async () => {
      const { state } = await import('../js/state.js');
      return {
        getChatThreadKey: (id: unknown) => `labcharts-${state.currentProfile}-chat-t_${id}`,
        invalidateThreadContentCache: vi.fn(),
        renderThreadList: vi.fn(),
        saveChatThreadIndex: saveIndexMock,
      };
    });
    vi.doMock('../js/chat-runtime.js', () => ({
      renderChatMessagesRuntime: vi.fn(),
      stopChatGenerationRuntime: vi.fn(),
      updateDiscussButtonRuntime: vi.fn(),
    }));
    vi.doMock('../js/chat-summaries.js', () => ({ renderSavedSummaries: vi.fn() }));
    vi.doMock('../js/chat-personalities.js', () => ({
      getActivePersonality: () => ({ name: 'Default', icon: '' }),
      updateChatHeaderTitle: vi.fn(),
    }));

    const { state } = await import('../js/state.js');
    const { saveChatHistory, waitForPendingChatHistoryWrite } = await import('../js/chat-history.js');

    state.currentProfile = 'p-del';
    state.currentThreadId = 't-missing';
    state.chatThreads = [];
    state.chatHistory = [{ role: 'user', content: 'orphan' }];
    expect(await saveChatHistory()).toBe(false);
    expect(setItemMock).not.toHaveBeenCalled();

    state.currentThreadId = 't-live';
    (state as { chatThreads: unknown }).chatThreads = [
      { id: 't-live', name: 'Live', createdAt: '2026-01-01', updatedAt: '2026-01-01', messageCount: 0 },
    ];
    const key = 'labcharts-p-del-chat-t_t-live';
    const savePromise = saveChatHistory();
    await vi.waitFor(() => expect(setItemMock).toHaveBeenCalledOnce());

    // Delete the thread while encryptedSetItem is still in flight
    state.chatThreads = [];
    const waitPromise = waitForPendingChatHistoryWrite('t-live');
    gate.resolve();

    expect(await savePromise).toBe(false);
    await waitPromise;
    expect(localStorage.getItem(key)).toBeNull();
    expect(saveIndexMock).not.toHaveBeenCalled();
  });

  it('deleteThread clears active thread and awaits pending history write before removing storage key', async () => {
    const events: string[] = [];
    const pendingWrite = deferred();
    const { state } = await import('../js/state.js');
    const { configureChatThreadDeps, deleteThread, getChatThreadKey } = await import('../js/chat-threads.js');
    const { markProfileChatIndexReady } = await import('../js/profile-chat-state.js');
    const utils = await import('../js/utils.js');
    vi.spyOn(utils, 'showConfirmDialog').mockResolvedValue(true);
    vi.spyOn(utils, 'showNotification').mockImplementation(() => {});

    state.currentProfile = 'p-del-order';
    markProfileChatIndexReady('p-del-order');
    state.currentThreadId = 't-1';
    state.chatHistory = [{ role: 'user', content: 'hello' }];
    (state as { chatThreads: unknown }).chatThreads = [
      { id: 't-1', name: 'One', createdAt: '2026-01-01', updatedAt: '2026-01-01', messageCount: 1 },
      { id: 't-2', name: 'Two', createdAt: '2026-01-02', updatedAt: '2026-01-02', messageCount: 0 },
    ];
    const key = getChatThreadKey('t-1');
    localStorage.setItem(key, 'encrypted-body');

    const prevDeps = configureChatThreadDeps({
      stopChatGeneration: () => { events.push('stop'); },
      cleanupDiscussionState: () => { events.push(`cleanup:${String(state.currentThreadId)}`); },
      waitForPendingChatHistoryWrite: async (id: string) => {
        events.push(`wait-start:${id}:${String(state.currentThreadId)}`);
        await pendingWrite.promise;
        localStorage.setItem(key, 'late-body');
        events.push('wait-end');
      },
      loadChatHistory: async () => { events.push(`load:${String(state.currentThreadId)}`); },
      renderSavedSummaries: () => {},
      deleteAttachmentDraft: () => {},
      restoreDiscussionContinuePrompt: () => {},
      updateChatHeaderTitle: () => {},
      updatePersonalityBar: () => {},
      refreshAttachmentDraft: () => {},
    });
    try {
      const deleting = deleteThread('t-1');
      await vi.waitFor(() => expect(events).toContain('wait-start:t-1:null'));
      pendingWrite.resolve();
      expect(await deleting).toBe(true);
      expect(localStorage.getItem(key)).toBeNull();
      expect(state.currentThreadId).toBe('t-2');
      expect(events.indexOf('wait-end')).toBeLessThan(events.indexOf('load:t-2'));
    } finally {
      configureChatThreadDeps(prevDeps);
    }
  });

  it('preserves existing messages when a history write rolls back during a failed deleteThread index save', async () => {
    const historyGate = deferred();
    const indexGate = deferred();
    const { state } = await import('../js/state.js');
    const { configureChatThreadDeps, deleteThread, getChatThreadKey } = await import('../js/chat-threads.js');
    const { saveChatHistory } = await import('../js/chat-history.js');
    const { markProfileChatIndexReady } = await import('../js/profile-chat-state.js');
    const cryptoMod = await import('../js/crypto.js');
    const utils = await import('../js/utils.js');
    vi.spyOn(utils, 'showConfirmDialog').mockResolvedValue(true);
    vi.spyOn(utils, 'showNotification').mockImplementation(() => {});

    state.currentProfile = 'p-del-fail';
    markProfileChatIndexReady('p-del-fail');
    state.currentThreadId = 't-keep';
    state.chatHistory = [{ role: 'user', content: 'updated message' }];
    (state as { chatThreads: unknown }).chatThreads = [
      { id: 't-keep', name: 'Keep', createdAt: '2026-01-01', updatedAt: '2026-01-01', messageCount: 1 },
    ];
    const key = getChatThreadKey('t-keep');
    const originalBytes = JSON.stringify([{ role: 'user', content: 'original saved message' }]);
    localStorage.setItem(key, originalBytes);

    let historyWriteInFlight = false;
    let indexWriteInFlight = false;
    const setItemSpy = vi.spyOn(cryptoMod, 'encryptedSetItem').mockImplementationOnce(async (k: string, v: string) => {
      historyWriteInFlight = true;
      await historyGate.promise;
      localStorage.setItem(k, v);
    });
    const prepSpy = vi.spyOn(cryptoMod, 'prepareEncryptedLocalStorageValue').mockImplementationOnce(async () => {
      indexWriteInFlight = true;
      await indexGate.promise;
      throw new Error('disk full');
    });
    const prevDeps = configureChatThreadDeps({
      stopChatGeneration: () => {},
      cleanupDiscussionState: () => {},
      waitForPendingChatHistoryWrite: async () => {},
      loadChatHistory: async () => {},
      renderSavedSummaries: () => {},
      deleteAttachmentDraft: () => {},
      restoreDiscussionContinuePrompt: () => {},
      updateChatHeaderTitle: () => {},
      updatePersonalityBar: () => {},
      refreshAttachmentDraft: () => {},
    });
    try {
      const saving = saveChatHistory();
      await vi.waitFor(() => expect(historyWriteInFlight).toBe(true));

      const deleting = deleteThread('t-keep');
      await vi.waitFor(() => expect(indexWriteInFlight).toBe(true));

      // Pending history write finishes and rolls back while deleteThread index save is still pending
      historyGate.resolve();
      expect(await saving).toBe(false);
      expect(localStorage.getItem(key)).toBe(originalBytes);

      // Now deleteThread index save fails and restores previousThreads
      indexGate.resolve();
      expect(await deleting).toBe(false);
      expect(state.chatThreads.map(t => t.id)).toEqual(['t-keep']);
      expect(localStorage.getItem(key)).toBe(originalBytes);
    } finally {
      setItemSpy.mockRestore();
      prepSpy.mockRestore();
      configureChatThreadDeps(prevDeps);
    }
  });
});

describe('P1-2, P1-4, P3-12: external agent turn sanitization, ACP MCP retention, and Hermes activity', () => {
  function baseOptions(agent: ExternalAgentTurnOptions['agent']) {
    const send = vi.fn();
    const close = vi.fn();
    const cleanup = vi.fn();
    const options: ExternalAgentTurnOptions = {
      agent,
      agentId: agent.id,
      targetId: 'local',
      requestedThreadId: '',
      requestedActiveKey: `${agent.id}:local:`,
      dynamicTools: [{ name: 'getbased_lab_context', description: 'Read context', access: 'read', inputSchema: { type: 'object' } }],
      sessionMcp: new Map(),
      mcpSessions: new Map(),
      maxMcpSessions: 8,
      activeTurns: new Map(),
      pendingTools: new Map(),
      turnUploads: [],
      cleanup,
      origin: 'http://127.0.0.1:8324',
      bridgePath: '/tmp/getbased-companion.mjs',
      baseInstructions: 'Base',
      requestedInstructions: '',
      history: [],
      outputSchema: null,
      prompt: 'Hello',
      model: '',
      effort: '',
      send,
      close,
      cleanError: (error: unknown) => error instanceof Error ? error.message : String(error),
      createHandle: (sessionId: string) => `handle:${sessionId}`,
    };
    return { options, send, close, cleanup };
  }

  it('P1-2: sanitizes raw Claude stream error events instead of forwarding event.message', async () => {
    const { options, send, close } = baseOptions({
      id: 'claude',
      name: 'Claude Agent',
      description: 'Claude',
      protocol: 'claude',
      client: {
        getModelCatalog: async () => [],
        prompt: async ({ onEvent }: AgentTurnOptions) => {
          onEvent({ type: 'session', sessionId: 's-1', model: 'sonnet' });
          onEvent({ type: 'error', message: 'API_KEY=sk-secret /home/user/.claude/private.json stacktrace' });
          return { sessionId: 's-1' };
        },
      },
    });
    startExternalAgentTurn(options);
    await vi.waitFor(() => expect(close).toHaveBeenCalled());
    const errorCall = send.mock.calls.find(([ev]) => (ev as { type?: string })?.type === 'error');
    expect(errorCall).toBeDefined();
    expect((errorCall![0] as { message: string }).message).toBe(
      'The selected agent could not complete this response. Try another model or check the agent’s provider connection.',
    );
    expect(JSON.stringify(send.mock.calls)).not.toContain('sk-secret');
    expect(JSON.stringify(send.mock.calls)).not.toContain('/home/user/.claude');
  });

  it('P1-4: preserves reused MCP session token when a resumed ACP turn aborts or fails early', async () => {
    const existingSession = { activeKey: 'opencode:local:sess-live', tools: [] };
    const existingMcp = { token: 'live-mcp-token', session: existingSession };
    const { options, close } = baseOptions({
      id: 'opencode',
      name: 'OpenCode',
      description: 'OpenCode',
      protocol: 'acp',
      client: {
        getModelCatalog: async () => [],
        ensureSession: vi.fn(async () => ({ sessionId: 'sess-live', configOptions: [], modelState: null })),
        configureSession: vi.fn(async () => { throw new Error('configure boom'); }),
        prompt: vi.fn(),
      },
    });
    options.requestedThreadId = 'sess-live';
    options.requestedActiveKey = 'opencode:local:sess-live';
    options.sessionMcp.set('opencode:local:sess-live', existingMcp);
    options.mcpSessions.set('live-mcp-token', existingSession);

    startExternalAgentTurn(options);
    await vi.waitFor(() => expect(close).toHaveBeenCalled());

    expect(options.mcpSessions.get('live-mcp-token')).toBe(existingSession);
    expect(options.sessionMcp.get('opencode:local:sess-live')).toBe(existingMcp);
  });

  it('P3-12: forwards activity events from HermesGatewayClient', async () => {
    const { options, send, close } = baseOptions({
      id: 'hermes',
      name: 'Hermes',
      description: 'Hermes',
      protocol: 'hermes-gateway',
      client: {
        getModelCatalog: async () => [],
        prompt: async ({ onEvent }: AgentTurnOptions) => {
          onEvent({ type: 'session', sessionId: 'h-1', model: 'hermes-pro' });
          onEvent({ type: 'activity', activity: 'tool', status: 'start', query: 'search_pubmed' });
          onEvent({ type: 'text_delta', delta: 'Done' });
          onEvent({ type: 'done', finishReason: 'stop' });
          return { sessionId: 'h-1' };
        },
      },
    });
    startExternalAgentTurn(options);
    await vi.waitFor(() => expect(close).toHaveBeenCalled());
    expect(send).toHaveBeenCalledWith({
      type: 'activity',
      activity: 'tool',
      status: 'start',
      query: 'search_pubmed',
    });
  });
});

describe('P1-3 & P3-11: Codex turn/start notification race and Companion upload auth pre-check', () => {
  it('P1-3: buffers synchronous notifications emitted during Codex turn/start and drains after session', async () => {
    const emitter = new EventEmitter();
    const respond = vi.fn();
    const appServer = Object.assign(emitter, {
      initialize: vi.fn(async () => ({})),
      respond,
      request: vi.fn(async <T = unknown>(method: string): Promise<T> => {
        if (method === 'thread/start') return { thread: { id: 'codex-thread-1' }, model: 'gpt-5' } as T;
        if (method === 'turn/start') {
          // Simulate synchronous stdout chunk delivering turn/start response followed
          // immediately by delta and turn/completed before microtask continuation.
          emitter.emit('notification', {
            method: 'item/agentMessage/delta',
            params: { threadId: 'codex-thread-1', turnId: 'turn-1', delta: 'Early ' },
          } as CodexHostMessage);
          emitter.emit('notification', {
            method: 'item/agentMessage/delta',
            params: { threadId: 'codex-thread-1', turnId: 'turn-1', delta: 'reply!' },
          } as CodexHostMessage);
          emitter.emit('notification', {
            method: 'turn/completed',
            params: { threadId: 'codex-thread-1', turn: { id: 'turn-1', status: 'completed' } },
          } as CodexHostMessage);
          return { turn: { id: 'turn-1' } } as T;
        }
        return {} as T;
      }),
    });

    const workspaceRoot = mkdtempSync(join(tmpdir(), 'gb-audit-codex-'));
    try {
      const service = createAgentHostService({
        appServer: appServer as unknown as Parameters<typeof createAgentHostService>[0]['appServer'],
        token: 'install-secret-token',
        workspaceRoot,
      });
      const response = await service.handleRequest(new Request('http://127.0.0.1:8324/v1/turns', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer install-secret-token',
          Origin: 'http://localhost:8000',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          prompt: 'Hello Codex',
          chatControlsEnabled: false,
          tools: [],
        }),
      }));
      expect(response.status).toBe(200);
      const events = await readNdjsonStream(response);
      expect(events.map(e => e.type)).toEqual(['session', 'text_delta', 'text_delta', 'done']);
      expect(events.filter(e => e.type === 'text_delta').map(e => e.delta).join('')).toBe('Early reply!');
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });

  it('P3-11: canAcceptUpload enforces real token and origin validation before reading upload body', () => {
    const workspaceRoot = mkdtempSync(join(tmpdir(), 'gb-audit-auth-'));
    try {
      const service = createAgentHostService({
        appServer: null,
        token: 'real-install-token',
        workspaceRoot,
        allowedOrigins: ['https://allowed.example'],
      });
      // Arbitrary fake bearer token must be rejected
      expect(service.canAcceptUpload(new Headers({
        Authorization: 'Bearer fake-token',
        Origin: 'http://localhost:8000',
      }))).toBe(false);
      // Disallowed origin with real token must be rejected
      expect(service.canAcceptUpload(new Headers({
        Authorization: 'Bearer real-install-token',
        Origin: 'https://evil.example',
      }))).toBe(false);
      // Real installation token on loopback origin must be accepted
      expect(service.canAcceptUpload(new Headers({
        Authorization: 'Bearer real-install-token',
        Origin: 'http://localhost:8000',
      }))).toBe(true);
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });
});

describe('P2-5 & P2-6: profile-switch UI cleanup and clearChatHistory stream abort', () => {
  beforeEach(() => {
    vi.resetModules();
    document.body.innerHTML = '';
    localStorage.clear();
  });

  it('P2-5: labcharts-profile-switched aborts stale profile controller without cancelling a new profile send', async () => {
    const sendBtn = document.createElement('button');
    sendBtn.id = 'chat-send-btn';
    sendBtn.classList.add('streaming');
    document.body.appendChild(sendBtn);

    const { state } = await import('../js/state.js');
    const chatSend = await import('../js/chat-send.js');
    state.currentProfile = 'profile-a';
    const staleController = new AbortController();
    chatSend.setChatAbortController(staleController);
    expect(chatSend.isChatStreaming()).toBe(true);

    state.currentProfile = 'profile-b';
    globalThis.dispatchEvent(new CustomEvent('labcharts-profile-switched', { detail: { profileId: 'profile-b' } }));

    expect(staleController.signal.aborted).toBe(true);
    expect(chatSend.isChatStreaming()).toBe(false);
    expect(sendBtn.classList.contains('streaming')).toBe(false);

    // If a new send already started on profile-b before switchProfile emits labcharts-profile-switched, do not abort it
    const newProfileController = new AbortController();
    sendBtn.classList.add('streaming');
    chatSend.setChatAbortController(newProfileController);
    globalThis.dispatchEvent(new CustomEvent('labcharts-profile-switched', { detail: { profileId: 'profile-b' } }));

    expect(newProfileController.signal.aborted).toBe(false);
    expect(chatSend.isChatStreaming()).toBe(true);
    chatSend.setChatAbortController(null);
  });

  it('P2-5: labcharts-profile-switched closes Summary Modal and clears _activeSummary', async () => {
    const clipboardWrite = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: clipboardWrite },
      configurable: true,
    });
    const { state } = await import('../js/state.js');
    const summaries = await import('../js/chat-summaries.js');
    state.currentProfile = 'profile-a';
    state.importedData = {
      ...state.importedData,
      chatSummaries: [{
        id: 'sum-a',
        threadId: 't-a',
        threadName: 'Profile A Private Labs',
        content: 'Confidential ferritin summary for Profile A',
        createdAt: '2026-01-01T00:00:00.000Z',
        model: 'test',
        attribution: 'AI-generated',
        cost: null,
      }],
    };
    summaries.viewSavedSummary('sum-a');
    const overlay = document.getElementById('summary-modal-overlay');
    expect(overlay?.classList.contains('show')).toBe(true);

    globalThis.dispatchEvent(new CustomEvent('labcharts-profile-switched', { detail: { profileId: 'profile-b' } }));

    expect(overlay?.classList.contains('show')).toBe(false);
    summaries.copySummary();
    expect(clipboardWrite).not.toHaveBeenCalled();
  });

  it('P2-5: labcharts-profile-switched refreshes attachment view so Profile A previews do not leak to Profile B', async () => {
    const root = document.createElement('div');
    root.setAttribute('data-chat-attachment-view', '');
    document.body.appendChild(root);

    const { state } = await import('../js/state.js');
    const view = await import('../js/chat-attachment-view.js');
    const images = await import('../js/chat-images.js');

    const rendered: Array<{ scope: string; count: number }> = [];
    const owner = view.ownChatAttachments(root, next => {
      rendered.push({ scope: next.scope, count: next.attachments.length });
    });
    try {
      state.currentProfile = 'profile-a';
      state.currentThreadId = 't-1';
      images.getPendingAttachments().push({ name: 'secret-a.png', base64: 'AQ==', mediaType: 'image/png', sizeBytes: 4 });
      images.refreshAttachmentDraft();
      expect(rendered.at(-1)).toEqual({ scope: 'profile-a:t-1', count: 1 });

      state.currentProfile = 'profile-b';
      state.currentThreadId = 't-1';
      globalThis.dispatchEvent(new CustomEvent('labcharts-profile-switched', { detail: { profileId: 'profile-b' } }));
      expect(rendered.at(-1)).toEqual({ scope: 'profile-b:t-1', count: 0 });
    } finally {
      owner.destroy();
    }
  });

  it('P2-6: clearChatHistory aborts active chat generation upon confirmation', async () => {
    const stopSpy = vi.fn();
    vi.doMock('../js/utils.js', async original => ({
      ...await original<typeof import('../js/utils.js')>(),
      showConfirmDialog: vi.fn(async () => true),
      showNotification: vi.fn(),
    }));
    vi.doMock('../js/chat-runtime.js', () => ({
      renderChatMessagesRuntime: vi.fn(),
      stopChatGenerationRuntime: stopSpy,
      updateDiscussButtonRuntime: vi.fn(),
    }));
    vi.doMock('../js/chat-threads.js', async () => {
      const { state } = await import('../js/state.js');
      return {
        getChatThreadKey: (id: unknown) => `labcharts-${state.currentProfile}-chat-t_${id}`,
        invalidateThreadContentCache: vi.fn(),
        renderThreadList: vi.fn(),
        saveChatThreadIndex: vi.fn(async () => true),
      };
    });
    vi.doMock('../js/chat-summaries.js', () => ({ renderSavedSummaries: vi.fn() }));
    vi.doMock('../js/chat-personalities.js', () => ({
      getActivePersonality: () => ({ name: 'Default', icon: '' }),
      updateChatHeaderTitle: vi.fn(),
    }));

    const { state } = await import('../js/state.js');
    const { clearChatHistory } = await import('../js/chat-history.js');
    state.currentProfile = 'p-clear';
    state.currentThreadId = 't-clear';
    state.chatHistory = [{ role: 'user', content: 'hi' }];
    (state as { chatThreads: unknown }).chatThreads = [
      { id: 't-clear', name: 'Chat', createdAt: '2026-01-01', updatedAt: '2026-01-01', messageCount: 1 },
    ];
    expect(await clearChatHistory()).toBe(true);
    expect(stopSpy).toHaveBeenCalledOnce();
    expect(state.chatHistory).toEqual([]);
  });
});

describe('P2-7: discussion abort remainingPersonas & CLI cross-persona thread isolation', () => {
  beforeEach(() => {
    vi.resetModules();
    document.body.innerHTML = '';
  });

  it('advances remainingPersonas when abort commits tool-activity stopped message with empty partial text', async () => {
    const container = document.createElement('div');
    container.id = 'chat-messages';
    const sendBtn = document.createElement('button');
    sendBtn.id = 'chat-send-btn';
    document.body.append(container, sendBtn);

    let activeController: AbortController | null = null;
    const saveRoundChatHistory = vi.fn(async () => true);

    vi.doMock('../js/chat-discussion-callbacks.js', () => ({
      createDiscussionTypewriter: () => ({ update: vi.fn(), stop: vi.fn() }),
      getChatAbortController: () => activeController,
      setChatAbortController: (c: AbortController | null) => { activeController = c; },
      renderChatMessages: vi.fn(),
      setSendButtonMode: vi.fn(),
    }));
    vi.doMock('../js/chat-discussion-round-prompts.js', () => ({
      buildDiscussionAutoMessage: (text: string) => ({ role: 'user', content: text }),
      getDiscussionPromptText: () => 'Discuss this',
      hasExistingDiscussionResponses: () => false,
    }));
    vi.doMock('../js/chat-discussion-round-request.js', () => ({
      buildDiscussionRoundRequest: vi.fn(async ({ personalityId }: { personalityId?: string }) => ({
        personality: { name: personalityId === 'p1' ? 'Persona 1' : 'Persona 2', icon: '' },
        agentId: '',
        provider: 'venice',
        modelId: 'm1',
        modelDisplay: 'M1',
        context: [],
        useCodexAgent: false,
      })),
      callDiscussionRoundAssistant: vi.fn(async ({ onToolActivity, signal }: {
        onToolActivity?: (step: { id: string; label: string; status: string; kind: string }) => void;
        signal?: AbortSignal;
      }) => {
        onToolActivity?.({ id: 'step-1', label: 'Reading labs', status: 'done', kind: 'read' });
        const err = new Error('aborted');
        err.name = 'AbortError';
        if (signal && !signal.aborted) activeController?.abort();
        throw err;
      }),
      buildDiscussionAssistantMessage: vi.fn(({ fullText, request }: { fullText: string; request: { personality: { name: string } } }) => ({
        role: 'assistant',
        discussion: true,
        content: fullText,
        personalityName: request.personality.name,
      })),
      trackDiscussionUsage: vi.fn(),
    }));
    vi.doMock('../js/chat-discussion-round-state.js', () => ({
      renderRoundMessages: vi.fn(),
      saveRoundChatHistory,
    }));
    vi.doMock('../js/chat-live-message-component.js', () => ({
      createChatLiveMessage: () => ({
        element: document.createElement('div'),
        getText: () => '',
        setToolActivity: vi.fn(),
        restore: vi.fn(),
        detach: vi.fn(),
        dispose: vi.fn(),
      }),
      completeChatLiveMessage: vi.fn(),
    }));

    const { state } = await import('../js/state.js');
    const { runDiscussionRound } = await import('../js/chat-discussion-round-runner.js');
    state.currentProfile = 'p-disc';
    state.currentThreadId = 't-disc';
    state.chatHistory = [];
    (state as { chatThreads: unknown }).chatThreads = [{ id: 't-disc', name: 'Debate' }];

    const personas = [{ id: 'p1', name: 'Persona 1', icon: '' }, { id: 'p2', name: 'Persona 2', icon: '' }];
    const result = await runDiscussionRound(personas, 'Topic', { suppressAutoMsg: true });

    expect(result.outcome).toBe('stopped');
    expect(result.completedCount).toBe(1);
    expect(result.remainingPersonas).toEqual([personas[1]]);
    expect(saveRoundChatHistory).toHaveBeenCalledOnce();
    expect(state.chatHistory).toHaveLength(1);
    expect(state.chatHistory[0]).toMatchObject({ content: 'Response stopped.', stopped: true });
  });

  it('does not reuse CLI agentThreadId across different personas and marks direct turns as chatBackend=direct', async () => {
    const callCodexAgent = vi.fn()
      .mockResolvedValueOnce({ text: 'A reply', threadId: 'cli-sess-a', model: 'gpt-5', toolCalls: [], webSearches: [] })
      .mockResolvedValueOnce({ text: 'B reply', threadId: 'cli-sess-b', model: 'gpt-5', toolCalls: [], webSearches: [] });
    const callDirectChatWithTools = vi.fn(async () => ({ text: 'Direct reply', toolCalls: [], finishReason: 'stop' }));
    let route: Record<string, unknown> = {
      adapter: 'codex', provider: 'codex', target: 'local', model: 'gpt-5',
      modelDisplay: 'GPT-5', providerDisplay: 'Codex',
    };

    vi.doMock('../js/ai-execution-routing.js', () => ({ getAssistantExecutionRoute: () => route }));
    vi.doMock('../js/agent-chat-backend.js', () => ({ callCodexAgent }));
    vi.doMock('../js/direct-chat-tools.js', () => ({ callDirectChatWithTools }));
    vi.doMock('../js/api.js', () => ({
      getAIProvider: () => 'openrouter',
      getActiveModelId: () => 'or-model',
      getActiveModelDisplay: () => 'OR Model',
      supportsWebSearch: () => false,
      isPpqPrivateModeActive: () => false,
      isRoutstrPrivateModeActive: () => false,
      isVeniceE2EEActive: () => false,
    }));
    vi.doMock('../js/lens.js', () => ({ canQueryLens: () => false, queryLensMulti: vi.fn() }));
    vi.doMock('../js/chat-personalities.js', () => ({
      getActivePersonality: (id?: string) => ({ name: id === 'p2' ? 'Persona B' : 'Persona A', icon: '' }),
      getCustomPersonality: () => null,
    }));
    vi.doMock('../js/chat-panel.js', () => ({ getChatWebSearchEnabled: () => false }));
    vi.doMock('../js/chat-model-preferences.js', () => ({ getDirectChatReasoningEffort: () => '' }));
    vi.doMock('../js/chat-context-summary.js', () => ({ getContextSummary: () => [] }));
    vi.doMock('../js/chat-prompt-context.js', () => ({
      attachLensSources: vi.fn(),
      buildChatLabContext: () => '',
      buildChatSystemPrompt: () => 'sys',
      buildMultiPersonaInstruction: () => '',
      buildPersonalityPrompt: () => '',
      buildTaggedChatMessages: () => [{ role: 'user', content: 'q' }],
      buildWebSearchHint: () => '',
    }));
    vi.doMock('../js/agent-model-catalog.js', () => ({
      getAgentModelDisplay: (m: string) => m,
      getCachedAgentModelCatalog: () => [],
    }));
    vi.doMock('../js/agent-tool-runtime.js', () => ({ mergeAgentContextReceipts: (_t: unknown, c: unknown) => c }));

    const { buildDiscussionRoundRequest, callDiscussionRoundAssistant } = await import('../js/chat-discussion-round-request.js');
    const thread: Record<string, unknown> = { id: 't-cli' };

    const reqA = await buildDiscussionRoundRequest({ msgText: 'q1', roundHistory: [], personalityId: 'p1' });
    await callDiscussionRoundAssistant({ request: reqA, thread, profileId: 'p' });
    expect(callCodexAgent).toHaveBeenNthCalledWith(1, expect.objectContaining({ threadId: undefined }));
    expect(thread).toMatchObject({
      agentThreadId: 'cli-sess-a',
      chatBackend: 'codex',
      agentModel: 'gpt-5',
      agentProvider: 'codex',
      agentTarget: 'local',
    });

    // Switching to Persona B must NOT reuse Persona A's agentThreadId, and persists agentPersonaId = 'p2'
    const reqB = await buildDiscussionRoundRequest({ msgText: 'q2', roundHistory: [], personalityId: 'p2' });
    await callDiscussionRoundAssistant({ request: reqB, thread, profileId: 'p' });
    expect(callCodexAgent).toHaveBeenNthCalledWith(2, expect.objectContaining({ threadId: undefined }));
    expect(thread.agentThreadId).toBe('cli-sess-b');
    expect(thread.agentPersonaId).toBe('p2');

    // Simulate reload: normalize persisted thread (with restored original personality = 'p1'), then continue as Persona A.
    // Must NOT resume Persona B's CLI session even after reload!
    const { normalizeChatThreads } = await import('../js/chat-storage-safety.js');
    const [reloaded] = normalizeChatThreads([{
      ...thread,
      name: 'Discussion',
      createdAt: '2026-10-20T00:00:00Z',
      updatedAt: '2026-10-20T00:00:00Z',
      messageCount: 2,
      personality: 'p1',
      discussionPersonas: [{ id: 'p1', name: 'Persona A' }, { id: 'p2', name: 'Persona B' }],
    }]);
    expect(reloaded!.agentPersonaId).toBe('p2');
    callCodexAgent.mockResolvedValueOnce({ text: 'A after reload', threadId: 'cli-sess-a2', model: 'gpt-5', toolCalls: [], webSearches: [] });
    const reqAReload = await buildDiscussionRoundRequest({ msgText: 'q2b', roundHistory: [], personalityId: 'p1' });
    await callDiscussionRoundAssistant({ request: reqAReload, thread: reloaded, profileId: 'p' });
    expect(callCodexAgent).toHaveBeenNthCalledWith(3, expect.objectContaining({ threadId: undefined }));
    expect(reloaded!.agentPersonaId).toBe('p1');

    // Direct API turn must mark thread.chatBackend = 'direct' and clear agentPersonaId
    route = { adapter: 'direct' };
    const reqDirect = await buildDiscussionRoundRequest({ msgText: 'q3', roundHistory: [], personalityId: 'p1' });
    await callDiscussionRoundAssistant({ request: reqDirect, thread, profileId: 'p' });
    expect(thread.chatBackend).toBe('direct');
    expect(thread.agentPersonaId).toBeUndefined();
  });
});

describe('P2-8 & P3-11: CLI timeouts, SIGKILL escalation, cancel grace, and bounded stdio', () => {
  it('P2-8: observeAgentProcess escalates SIGTERM to SIGKILL after 2s when process ignores SIGTERM', async () => {
    vi.useFakeTimers();
    const proc = Object.assign(new EventEmitter(), {
      stdin: new EventEmitter(),
      kill: vi.fn(),
    });
    const observer = observeAgentProcess(proc);
    observer.stop();
    await expect(observer.completion).rejects.toMatchObject({ name: 'AbortError' });
    expect(proc.kill).toHaveBeenCalledTimes(1);
    expect(proc.kill).toHaveBeenLastCalledWith('SIGTERM');

    vi.advanceTimersByTime(2_000);
    expect(proc.kill).toHaveBeenCalledTimes(2);
    expect(proc.kill).toHaveBeenLastCalledWith('SIGKILL');
  });

  it('P2-8: OpenClawAgentClient aborts hanging model catalog and turn via AbortSignal.timeout', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gb-audit-oc-'));
    try {
      const children: Array<ReturnType<typeof makeFakeChild>> = [];
      const client = new OpenClawAgentClient({
        command: 'openclaw',
        cwd: dir,
        privateDir: dir,
        catalogTimeoutMs: 40,
        turnTimeoutMs: 40,
        spawnImpl: () => {
          const c = makeFakeChild();
          children.push(c);
          return c as unknown as ChildProcess;
        },
      });
      await expect(client.loadModelCatalog()).rejects.toMatchObject({ name: 'TimeoutError' });
      expect(children[0]!.kill).toHaveBeenCalledWith('SIGTERM');

      // Also verify turn timeout via turnTimeoutMs (with pre-cached catalog)
      client.modelCatalogPromise = Promise.resolve([{
        id: 'default-model', model: 'default-model', displayName: 'Default', description: '',
        isDefault: true, defaultReasoningEffort: '', supportedReasoningEfforts: [], inputModalities: ['text'],
      }]);
      await expect(client.prompt({
        prompt: [{ type: 'text', text: 'hello' }],
        instructions: 'Base',
        mcpConfig: { mcpServers: {} },
        allowedToolNames: [],
        onEvent: () => {},
      })).rejects.toMatchObject({ name: 'TimeoutError' });
      expect(children[1]!.kill).toHaveBeenCalledWith('SIGTERM');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('P2-8: ClaudeAgentClient aborts hanging turn via turnTimeoutMs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gb-audit-claude-timeout-'));
    try {
      const child = makeFakeChild();
      const client = new ClaudeAgentClient({
        command: 'claude',
        cwd: dir,
        privateDir: dir,
        turnTimeoutMs: 40,
        spawnImpl: () => child as unknown as ChildProcessWithoutNullStreams,
      });
      await expect(client.prompt({
        prompt: [{ type: 'text', text: 'Hi' }],
        instructions: 'Base',
        mcpConfig: { mcpServers: {} },
        allowedToolNames: [],
        onEvent: () => {},
      })).rejects.toMatchObject({ name: 'TimeoutError' });
      expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('P2-8: ClaudeAgentClient bounds post-exit stdout draining on exit code 0', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gb-audit-claude-'));
    try {
      const child = makeFakeChild();
      const client = new ClaudeAgentClient({
        command: 'claude',
        cwd: dir,
        privateDir: dir,
        stdoutDrainTimeoutMs: 40,
        spawnImpl: () => child as unknown as ChildProcessWithoutNullStreams,
      });
      const events: unknown[] = [];
      const pending = client.prompt({
        prompt: [{ type: 'text', text: 'Hi' }],
        instructions: 'Base',
        mcpConfig: { mcpServers: {} },
        allowedToolNames: [],
        onEvent: ev => events.push(ev),
      });
      await vi.waitFor(() => expect(child.stdout.listenerCount('data')).toBeGreaterThan(0));
      child.stdout.write(`${JSON.stringify({ type: 'result', subtype: 'stop', result: 'Hello', session_id: 's1' })}\n`);
      // Emit exit 0 WITHOUT closing child.stdout (simulating an inherited fd in a grandchild)
      child.emit('exit', 0, null);
      await expect(pending).resolves.toMatchObject({ sessionId: expect.any(String) });
      expect(events).toContainEqual(expect.objectContaining({ type: 'text_delta', delta: 'Hello' }));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('P2-8: ACPAgentClient.prompt tolerates stdin.write failure and rejects on abort after cancel grace', async () => {
    const client = new ACPAgentClient({
      id: 'opencode',
      command: 'opencode',
      args: ['acp'],
      cwd: '/tmp',
      cancelGraceMs: 30,
    });
    const controller = new AbortController();
    client.child = {
      stdin: {
        write: vi.fn(() => { throw new Error('EPIPE'); }),
      },
    } as unknown as ChildProcessWithoutNullStreams;
    client.request = vi.fn(() => new Promise(() => {})) as typeof client.request;

    const pending = client.prompt({
      sessionId: 'sess-1',
      prompt: [{ type: 'text', text: 'hello' }],
      signal: controller.signal,
      onNotification: () => {},
    });
    expect(() => controller.abort()).not.toThrow();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('P3-11: bounded line reader discards oversized lines without OOM and resumes cleanly on next line', async () => {
    const stream = new PassThrough();
    const lines: string[] = [];
    let overflows = 0;
    const handle = attachBoundedLineReader(stream, line => lines.push(line), {
      maxLineBytes: 16,
      onOverflow: () => { overflows += 1; },
    });
    stream.write('{"ok":1}\r\n');
    stream.write(`${'x'.repeat(40)}\n`);
    stream.write('{"ok":2}\n');
    stream.end();
    await new Promise(resolve => setImmediate(resolve));
    handle.close();

    expect(overflows).toBe(1);
    expect(lines).toEqual(['{"ok":1}', '{"ok":2}']);

    // Async iterable mode
    const stream2 = new PassThrough();
    const collected: string[] = [];
    const reader = readBoundedLines(stream2, { maxLineBytes: 12 });
    stream2.write('short\n');
    stream2.write('this-line-is-way-too-long\n');
    stream2.write('after\r\n');
    stream2.end();
    for await (const line of reader) collected.push(line);
    expect(collected).toEqual(['short', 'after']);

    // Backpressure: readBoundedLines pauses stream when queued lines reach maxQueuedLines and resumes on drain
    const stream3 = new PassThrough();
    const pauseSpy = vi.spyOn(stream3, 'pause');
    const resumeSpy = vi.spyOn(stream3, 'resume');
    const reader3 = readBoundedLines(stream3, { maxQueuedLines: 2 });
    stream3.emit('data', Buffer.from('one\ntwo\nthree\n'));
    expect(pauseSpy).toHaveBeenCalled();
    const iter = reader3[Symbol.asyncIterator]();
    expect((await iter.next()).value).toBe('one');
    expect((await iter.next()).value).toBe('two');
    expect(resumeSpy).toHaveBeenCalled();
    expect((await iter.next()).value).toBe('three');
    stream3.end();
    expect((await iter.next()).done).toBe(true);
  });

  it('P3-11: CodexAppServerClient bounds stderr diagnostics and emits protocolError on oversized stdout line', async () => {
    const child = makeFakeChild();
    const client = new CodexAppServerClient({
      spawnImpl: () => child as unknown as ChildProcessWithoutNullStreams,
    });
    const diagnostics: string[] = [];
    const protocolErrors: unknown[] = [];
    client.on('diagnostic', chunk => diagnostics.push(String(chunk)));
    client.on('protocolError', err => protocolErrors.push(err));
    client.start();
    child.stderr.write('E'.repeat(5_000));
    await vi.waitFor(() => expect(diagnostics).toHaveLength(1));
    expect(diagnostics[0]!.length).toBe(2_000);
    child.stdout.write(`${'x'.repeat(4 * 1024 * 1024 + 64)}\n`);
    await vi.waitFor(() => expect(protocolErrors).toHaveLength(1));
    await client.close();
  });

  it('P3-11: runAgentMCPBridge skips oversized lines using bounded line reader', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const written: string[] = [];
    output.on('data', chunk => written.push(String(chunk)));

    const running = runAgentMCPBridge({
      endpoint: 'http://127.0.0.1:8324',
      token: '0123456789abcdef',
      input,
      output,
    });
    // Send an oversized (> 1.1 MB) line followed by a valid ping
    input.write(`${'a'.repeat(1_200_000)}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'ping' })}\n`);
    input.end();
    await running;

    const replies = written.join('').trim().split('\n').map(l => JSON.parse(l) as { id: number; result: unknown });
    expect(replies).toEqual([{ jsonrpc: '2.0', id: 7, result: {} }]);
  });
});

describe('P2-9: AbortError preservation and SSE CRLF/reader cleanup', () => {
  it('callOpenAICompatibleAPI preserves AbortError during fetch setup, strips CRLF [DONE], and cancels reader on error', async () => {
    const { callOpenAICompatibleAPI } = await import('../js/api-openai-compatible.js');
    const controller = new AbortController();
    const abortErr = new DOMException('aborted', 'AbortError');
    const abortFetch = vi.fn(async () => {
      controller.abort();
      throw abortErr;
    });
    await expect(callOpenAICompatibleAPI(
      'https://example.test/v1/chat/completions',
      'sk-test',
      'gpt-4o',
      'TestProvider',
      { messages: [{ role: 'user', content: 'hi' }], signal: controller.signal },
      {},
      { fetchImpl: abortFetch as unknown as typeof fetch },
    )).rejects.toMatchObject({ name: 'AbortError' });

    // CRLF data: [DONE]\r\n must succeed cleanly
    const encoder = new TextEncoder();
    const crlfStream = new ReadableStream<Uint8Array>({
      start(ctrl) {
        ctrl.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Hello CRLF"},"finish_reason":"stop"}]}\r\n\r\n'));
        ctrl.enqueue(encoder.encode('data: [DONE]\r\n\r\n'));
        ctrl.close();
      },
    });
    const streamed: string[] = [];
    const okResult = await callOpenAICompatibleAPI(
      'https://example.test/v1/chat/completions',
      'sk-test',
      'gpt-4o',
      'TestProvider',
      { messages: [{ role: 'user', content: 'hi' }], onStream: t => streamed.push(t) },
      {},
      { fetchImpl: (async () => new Response(crlfStream, { status: 200 })) as typeof fetch },
    );
    expect(okResult.text).toBe('Hello CRLF');
    expect(streamed).toEqual(['Hello CRLF']);

    // Reader must be cancelled when an SSE error event throws mid-stream
    let cancelled = false;
    const errStream = new ReadableStream<Uint8Array>({
      start(ctrl) {
        ctrl.enqueue(encoder.encode('data: {"error":{"message":"upstream boom"}}\n'));
      },
      cancel() { cancelled = true; },
    });
    await expect(callOpenAICompatibleAPI(
      'https://example.test/v1/chat/completions',
      'sk-test',
      'gpt-4o',
      'TestProvider',
      { messages: [{ role: 'user', content: 'hi' }], onStream: () => {} },
      {},
      { fetchImpl: (async () => new Response(errStream, { status: 200 })) as typeof fetch },
    )).rejects.toThrow('upstream boom');
    expect(cancelled).toBe(true);
  });

  it('callVeniceAPI preserves AbortError during Venice E2EE session setup', async () => {
    vi.resetModules();
    vi.doMock('../js/api-provider-storage.js', async original => ({
      ...await original<typeof import('../js/api-provider-storage.js')>(),
      getVeniceKey: () => 'vk-secret',
      getVeniceModel: () => 'e2ee-venice-test',
      getVeniceE2EE: () => true,
      isE2EEModel: () => true,
      veniceModelsCacheStale: () => false,
      readStoredArray: () => [],
    }));
    vi.doMock('../vendor/venice-e2ee.js', () => ({
      createVeniceE2EE: () => ({
        createSession: () => new Promise(() => {}),
        clearSession: vi.fn(),
      }),
      encryptMessage: vi.fn(),
      decryptChunk: vi.fn(),
    }));
    vi.doMock('../vendor/venice-dcap.js', () => ({ createDcapVerifier: () => ({}) }));
    vi.doMock('../vendor/venice-nvidia.js', () => ({
      createNrasTokenVerifier: () => ({}),
      createNvidiaVerifier: () => ({}),
    }));
    if (!globalThis.crypto?.subtle) {
      Object.defineProperty(globalThis, 'crypto', { value: { subtle: {} }, configurable: true });
    }
    const { callVeniceAPI } = await import('../js/api-venice.js');
    const controller = new AbortController();
    const pending = callVeniceAPI({
      messages: [{ role: 'user', content: 'hi' }],
      signal: controller.signal,
    });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('P3-10: chat-loader handleChatKeydown IME composition & Public Demo guard', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('ignores Enter during CJK IME composition and blocks Public Demo sends', async () => {
    let demoMode = false;
    const notifyBlocked = vi.fn();
    const sendMock = vi.fn();
    vi.doMock('../js/public-demo-mode.js', () => ({
      isPublicDemoMode: () => demoMode,
      notifyPublicDemoBlocked: notifyBlocked,
    }));
    vi.doMock('../js/app-ai-interaction-modules.js', () => ({
      configureAppChatHooks: vi.fn(),
      sendChatMessage: sendMock,
    }));

    const loader = await import('../js/chat-loader.js');

    const composingPrevent = vi.fn();
    expect(loader.handleChatKeydown({ key: 'Enter', isComposing: true, preventDefault: composingPrevent })).toBe(false);
    expect(composingPrevent).not.toHaveBeenCalled();

    const imeKeyCodePrevent = vi.fn();
    expect(loader.handleChatKeydown({ key: 'Enter', keyCode: 229, preventDefault: imeKeyCodePrevent })).toBe(false);
    expect(imeKeyCodePrevent).not.toHaveBeenCalled();

    demoMode = true;
    const demoPrevent = vi.fn();
    expect(await loader.handleChatKeydown({ key: 'Enter', shiftKey: false, preventDefault: demoPrevent })).toBe(false);
    expect(demoPrevent).toHaveBeenCalledOnce();
    expect(notifyBlocked).toHaveBeenCalledWith('Live AI chat');
    expect(sendMock).not.toHaveBeenCalled();
  });
});

describe('P3-13: profile deletion evicts in-memory image & text drafts', () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
  });

  it('evicts deleted profile image attachment drafts and text drafts (cancelling pending writes)', async () => {
    vi.useFakeTimers();
    const { state } = await import('../js/state.js');
    const images = await import('../js/chat-images.js');
    const drafts = await import('../js/chat-draft-storage.js');

    state.currentProfile = 'profile-delete-me';
    state.currentThreadId = 't-1';
    images.getPendingAttachments().push({ name: 'private.png', base64: 'AQ==', mediaType: 'image/png', sizeBytes: 4 });
    drafts.rememberChatDraft('profile-delete-me', 't-1', 'Sensitive unsent text');

    state.currentProfile = 'profile-keep';
    state.currentThreadId = 't-1';
    images.getPendingAttachments().push({ name: 'keep.png', base64: 'Ag==', mediaType: 'image/png', sizeBytes: 4 });
    drafts.rememberChatDraft('profile-keep', 't-1', 'Kept draft');

    globalThis.dispatchEvent(new CustomEvent('labcharts-profile-deleted', { detail: { profileId: 'profile-delete-me' } }));

    // Advance past debounce timer: deleted profile draft must NOT flush to localStorage
    await vi.advanceTimersByTimeAsync(500);

    expect(drafts.getCachedChatDraft('profile-delete-me', 't-1')).toBeUndefined();
    expect(localStorage.getItem(drafts.chatDraftStorageKey('profile-delete-me', 't-1'))).toBeNull();
    expect(drafts.getCachedChatDraft('profile-keep', 't-1')).toBe('Kept draft');

    state.currentProfile = 'profile-delete-me';
    state.currentThreadId = 't-1';
    expect(images.hasPendingAttachments()).toBe(false);

    state.currentProfile = 'profile-keep';
    state.currentThreadId = 't-1';
    expect(images.hasPendingAttachments()).toBe(true);
  });

  it('prevents an already in-flight encrypted draft write from resurrecting after profile deletion', async () => {
    vi.useRealTimers();
    let releaseSet!: () => void;
    const setStarted = new Promise<void>(resolve => {
      vi.doMock('../js/crypto.js', () => ({
        encryptedGetItem: vi.fn(async (key: string) => localStorage.getItem(key)),
        encryptedSetItem: vi.fn(async (key: string, value: string) => {
          resolve();
          await new Promise<void>(done => { releaseSet = done; });
          localStorage.setItem(key, value);
        }),
        encryptedRemoveItem: vi.fn(async (key: string) => {
          localStorage.removeItem(key);
        }),
      }));
    });

    const drafts = await import('../js/chat-draft-storage.js');
    const key = drafts.chatDraftStorageKey('profile-inflight', 't-1');
    drafts.rememberChatDraft('profile-inflight', 't-1', 'Sensitive draft mid-write');
    const flushPromise = drafts.flushStoredChatDraft('profile-inflight', 't-1');
    await setStarted;

    // Profile deletion happens while encryptedSetItem is still awaiting async encryption
    localStorage.removeItem(key);
    const evictPromise = drafts.evictProfileChatDrafts('profile-inflight');

    // Now the in-flight encryptedSetItem resolves and writes to localStorage
    releaseSet();
    await flushPromise;
    await evictPromise;

    expect(drafts.getCachedChatDraft('profile-inflight', 't-1')).toBeUndefined();
    expect(localStorage.getItem(key)).toBeNull();
  });
});
