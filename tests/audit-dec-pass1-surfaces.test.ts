// @vitest-environment jsdom

import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ACPAgentClient } from '../lib/acp-agent-client.js';
import type { CompanionServiceExecutor } from '../lib/companion-install-support.js';
import { installLinuxCompanion, resolveLinuxCompanionPaths } from '../lib/linux-companion-install.js';
import { renderPosixCompanionInstaller, renderWindowsCompanionInstaller } from '../scripts/companion-bootstrap-scripts.mjs';
import { createAgentToolRuntime } from '../js/agent-tool-runtime.js';
import { callOpenAICompatibleAPI } from '../js/api-openai-compatible.js';
import {
  AI_TRANSPARENCY_KEY,
  AI_TRANSPARENCY_VERSION,
  CLOUD_AI_CONSENT_KEY,
  CLOUD_AI_CONSENT_VERSION,
} from '../js/cloud-ai-consent.js';
import { state } from '../js/state.js';
import { VoiceCaptureSession } from '../js/voice-capture.js';
import { stopVoiceActivity, toggleVoiceRecording } from '../js/voice-controller.js';
import '../js/chat-actions.js';

const execFileAsync = promisify(execFile);
const realFetch = globalThis.fetch;
const tempRoots: string[] = [];

function approveVoiceProvider(provider: string) {
  localStorage.setItem(AI_TRANSPARENCY_KEY, JSON.stringify({
    version: AI_TRANSPARENCY_VERSION,
    acknowledged: true,
  }));
  localStorage.setItem(CLOUD_AI_CONSENT_KEY, JSON.stringify({
    version: CLOUD_AI_CONSENT_VERSION,
    approvals: { [provider]: { accepted: true, provider } },
  }));
}

function makeTempRoot(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  tempRoots.push(root);
  return root;
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  document.body.innerHTML = '<div id="notification-container"></div>';
});

afterEach(() => {
  stopVoiceActivity();
  globalThis.fetch = realFetch;
  document.body.innerHTML = '';
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('Pass 1 audit #1: Antigravity ACP permission gating', () => {
  it('blocks non-MCP toolCall names and kinds even when rawInput.tool_name matches an allowed getbased tool', async () => {
    const client = new ACPAgentClient({ id: 'antigravity', command: 'agy', args: ['acp', '--stdio'], cwd: '/tmp' });
    const write = vi.fn();
    client.child = { stdin: { write } } as unknown as ChildProcessWithoutNullStreams;

    const permission = (
      rawInput: Record<string, unknown>,
      options: { name?: unknown; kind?: unknown } = {},
    ) => {
      client.handleLine(JSON.stringify({
        id: 7,
        method: 'session/request_permission',
        params: {
          sessionId: 'agy-turn',
          toolCall: {
            ...('name' in options ? { name: options.name } : { name: 'call_mcp_tool' }),
            ...('kind' in options ? { kind: options.kind } : {}),
            rawInput,
          },
          options: [
            { optionId: 'always', kind: 'allow_always' },
            { optionId: 'once', kind: 'allow_once' },
          ],
        },
      }));
      return JSON.parse(String(write.mock.lastCall?.[0] || '{}')).result.outcome;
    };

    client.request = vi.fn(async () => {
      // Built-in non-MCP tool name must NEVER be auto-approved via rawInput.tool_name.
      expect(permission({ tool_name: 'getbased__getbased_lab_context' }, { name: 'run_command' }))
        .toEqual({ outcome: 'cancelled' });
      expect(permission({ tool_name: 'mcp__getbased__getbased_lab_context' }, { name: 'run_command' }))
        .toEqual({ outcome: 'cancelled' });

      // Non-MCP toolCall.kind values (including terminal/search/loadSchema/other) must be rejected by fail-closed allowlist.
      for (const kind of ['execute', 'edit', 'delete', 'move', 'fetch', 'write', 'command', 'EXECUTE', 'terminal', 'search', 'loadSchema', 'other']) {
        expect(permission({ ServerName: 'getbased', ToolName: 'getbased_lab_context' }, { name: 'call_mcp_tool', kind }))
          .toEqual({ outcome: 'cancelled' });
        expect(permission({ tool_name: 'mcp__getbased__getbased_lab_context' }, { name: '', kind }))
          .toEqual({ outcome: 'cancelled' });
      }

      // Non-getbased ServerName must not fall through to rawInput.tool_name.
      expect(permission({ ServerName: 'other', ToolName: 'x', tool_name: 'getbased__getbased_lab_context' }))
        .toEqual({ outcome: 'cancelled' });

      // Legitimate MCP tool calls (absent/empty/mcp/tool/call_mcp_tool kind) remain approved once.
      for (const kind of [undefined, '', 'mcp', 'tool', 'call_mcp_tool']) {
        const opts = kind === undefined ? { name: 'call_mcp_tool' } : { name: 'call_mcp_tool', kind };
        expect(permission({ ServerName: 'getbased', ToolName: 'getbased_lab_context' }, opts))
          .toEqual({ outcome: 'selected', optionId: 'once' });
      }
      expect(permission({ tool_name: 'mcp__getbased__getbased_lab_context' }, { name: '' }))
        .toEqual({ outcome: 'selected', optionId: 'once' });
      return { stopReason: 'end_turn' };
    }) as typeof client.request;

    await client.prompt({
      sessionId: 'agy-turn',
      prompt: [],
      allowedToolNames: ['getbased_lab_context'],
      signal: new AbortController().signal,
      onNotification() {},
    });
  });
});

describe('Pass 1 audit #2: OpenAI-compatible streaming <think> suppression and OpenRouter server-tool fallback', () => {
  const clientTools = [{
    type: 'function' as const,
    function: {
      name: 'getbased_read_context_card',
      description: 'Read context card',
      parameters: { type: 'object' as const },
    },
  }];

  it('buffers partial opening think tags and suppresses <think> during Local AI streaming even when tools are supplied', async () => {
    const chunks = [
      { choices: [{ delta: { content: '  <' } }] },
      { choices: [{ delta: { content: 'think' } }] },
      { choices: [{ delta: { content: '>private reasoning</think>' } }] },
      { choices: [{ delta: { content: 'Clean answer' }, finish_reason: 'stop' }] },
    ];
    const onStream = vi.fn();
    const fetchImpl = vi.fn(async () => new Response(
      chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n',
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
    ));

    const result = await callOpenAICompatibleAPI(
      'http://localhost:1234/v1/chat/completions',
      '',
      'qwen3-8b',
      'Local AI',
      { messages: [{ role: 'user', content: 'Hi' }], tools: clientTools, onStream },
      {},
      { fetchImpl },
    );

    expect(result.text).toBe('Clean answer');
    expect(onStream).toHaveBeenCalled();
    for (const [emitted] of onStream.mock.calls) {
      expect(String(emitted)).not.toContain('<');
      expect(String(emitted)).not.toContain('think');
      expect(String(emitted)).not.toContain('private reasoning');
    }
    expect(onStream.mock.lastCall?.[0]).toBe('Clean answer');
  });

  it('buffers partial <thinking>/<thought> prefixes and flushes genuine non-tag < output cleanly', async () => {
    const onStreamThought = vi.fn();
    const thoughtChunks = [
      { choices: [{ delta: { content: '<tho' } }] },
      { choices: [{ delta: { content: 'ught>step 1</thought>' } }] },
      { choices: [{ delta: { content: 'Visible' }, finish_reason: 'stop' }] },
    ];
    await expect(callOpenAICompatibleAPI(
      'http://localhost:1234/v1/chat/completions',
      '',
      'local-model',
      'Local AI',
      { messages: [{ role: 'user', content: 'Hi' }], onStream: onStreamThought },
      {},
      {
        fetchImpl: async () => new Response(
          thoughtChunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n',
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        ),
      },
    )).resolves.toMatchObject({ text: 'Visible' });
    expect(onStreamThought.mock.calls.map(([text]) => text)).toEqual(['Visible']);

    const onStreamToolTurn = vi.fn();
    const toolTurnChunks = [
      { choices: [{ delta: { content: '<' } }] },
      { choices: [{ delta: { content: 'thinking>need context card</thinking>' } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'getbased_read_context_card', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] },
    ];
    const toolTurnResult = await callOpenAICompatibleAPI(
      'http://localhost:1234/v1/chat/completions',
      '',
      'local-model',
      'Local AI',
      { messages: [{ role: 'user', content: 'Check diet' }], tools: clientTools, onStream: onStreamToolTurn },
      {},
      {
        fetchImpl: async () => new Response(
          toolTurnChunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n',
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        ),
      },
    );
    expect(onStreamToolTurn).not.toHaveBeenCalled();
    expect(toolTurnResult.toolCalls).toHaveLength(1);

    const onStreamLiteral = vi.fn();
    await expect(callOpenAICompatibleAPI(
      'http://localhost:1234/v1/chat/completions',
      '',
      'local-model',
      'Local AI',
      { messages: [{ role: 'user', content: 'Symbol?' }], onStream: onStreamLiteral },
      {},
      {
        fetchImpl: async () => new Response(
          `data: ${JSON.stringify({ choices: [{ delta: { content: '<' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        ),
      },
    )).resolves.toMatchObject({ text: '<' });
    expect(onStreamLiteral).toHaveBeenCalledWith('<');
  });

  it('strips openrouter:web_search server tool on 400/422 tools rejection before retrying client function tools', async () => {
    const sentBodies: Array<{ tools?: Array<{ type?: string }> }> = [];
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}')) as { tools?: Array<{ type?: string }> };
      sentBodies.push(body);
      if (sentBodies.length === 1) {
        return new Response(
          JSON.stringify({ error: { message: 'Invalid tools[1]: unsupported tool type' } }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: 'Recovered without web search tool' }, finish_reason: 'stop' }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });

    const result = await callOpenAICompatibleAPI(
      'https://openrouter.ai/api/v1/chat/completions',
      'or-key',
      'openai/gpt-4o-mini',
      'OpenRouter',
      { messages: [{ role: 'user', content: 'Check labs' }], tools: clientTools, forceNonStream: true },
      {},
      { fetchImpl, serverTools: [{ type: 'openrouter:web_search' }] },
    );

    expect(result.text).toBe('Recovered without web search tool');
    expect(result.diagnostics).toMatchObject({ webSearchFallback: true });
    expect(sentBodies).toHaveLength(2);
    expect(sentBodies[0]!.tools?.map(t => t.type)).toEqual(['function', 'openrouter:web_search']);
    expect(sentBodies[1]!.tools?.map(t => t.type)).toEqual(['function']);
  });
});

describe('Pass 1 audit #3: multi-line and bulleted interview evidence boundaries', () => {
  it('preserves newline boundaries in normalizeEvidenceText for multi-line interview answers while rejecting mid-line fragments', async () => {
    const interviewTurns = [
      'Interview me step by step to build my health context.',
      '- Sleep: 6 hours, wake at 3am\n- Diet: animal-based, bloating after dairy\n- Supplements: none currently',
      '- Goals: better sleep\n- Exercise: 3x strength training weekly',
      'Yes, save all of these.',
    ];
    const runtime = createAgentToolRuntime({
      readContext: () => '',
      userMessage: 'Yes, save all of these.',
      recentUserMessages: interviewTurns.slice(-2),
      interviewUserMessages: interviewTurns,
      prepareContextChange: async input => ({
        available: true,
        summary: 'Update Diet & Digestion',
        payload: { card: input.card, baseline: 'null', changes: input.changes, reason: input.reason, evidence: input.evidence },
      }),
    });

    const bulletLine = await runtime.execute({
      tool: 'getbased_draft_context',
      arguments: {
        card: 'diet',
        snapshotId: 'snap-1',
        changes: [{ field: 'bloating', value: 'moderate' }],
        reason: 'Reported in bulleted interview answer.',
        evidence: '- Diet: animal-based, bloating after dairy',
      },
    });
    expect(bulletLine.success).toBe(true);

    const multiTurnLines = await runtime.execute({
      tool: 'getbased_draft_context',
      arguments: {
        card: 'diet',
        snapshotId: 'snap-1',
        changes: [{ field: 'bloating', value: 'moderate' }],
        reason: 'Combined bulleted interview answers.',
        evidence: '- Diet: animal-based, bloating after dairy; - Goals: better sleep',
      },
    });
    expect(multiTurnLines.success).toBe(true);

    const midLineFragment = await runtime.execute({
      tool: 'getbased_draft_context',
      arguments: {
        card: 'diet',
        snapshotId: 'snap-1',
        changes: [{ field: 'bloating', value: 'moderate' }],
        reason: 'Fragment should fail.',
        evidence: 'bloating after dairy',
      },
    });
    expect(midLineFragment.success).toBe(false);
  });
});

describe('Pass 1 audit #4 & #5: voice segment short-circuit and AudioContext leak cleanup', () => {
  it('closes AudioContext when createMediaStreamSource or createAnalyser throws during VoiceCaptureSession.start()', async () => {
    const closeSpyA = vi.fn();
    class FailingSourceAudioContext {
      sampleRate = 16_000;
      close = closeSpyA;
      createMediaStreamSource() { throw new Error('source failed'); }
      createAnalyser() { return { fftSize: 128, smoothingTimeConstant: 0.72, getByteTimeDomainData() {} }; }
    }

    const closeSpyB = vi.fn();
    class FailingAnalyserAudioContext {
      sampleRate = 16_000;
      close = closeSpyB;
      createMediaStreamSource() { return { connect() {} }; }
      createAnalyser() { throw new Error('analyser failed'); }
    }

    class MinimalRecorder extends EventTarget {
      static isTypeSupported = () => true;
      state = 'inactive';
      mimeType = 'audio/webm';
      start() { this.state = 'recording'; }
      stop() { this.state = 'inactive'; this.dispatchEvent(new Event('stop')); }
    }

    const makeStream = () => ({ getTracks: () => [{ stop: vi.fn() }] }) as unknown as MediaStream;

    for (const [AudioCtxClass, closeSpy] of [
      [FailingSourceAudioContext, closeSpyA],
      [FailingAnalyserAudioContext, closeSpyB],
    ] as const) {
      vi.stubGlobal('AudioContext', AudioCtxClass);
      const session = new VoiceCaptureSession({
        mediaDevices: { getUserMedia: vi.fn().mockResolvedValue(makeStream()) } as unknown as MediaDevices,
        MediaRecorderClass: MinimalRecorder as unknown as typeof MediaRecorder,
        onLevel: () => {},
      });
      await session.start();
      expect(closeSpy).toHaveBeenCalledOnce();
      session.cancel();
    }
  });

  it('short-circuits queued and later streaming STT segments after the first segment fails', async () => {
    const savedProfile = state.currentProfile;
    const savedThread = state.currentThreadId;
    state.currentProfile = 'voice-shortcircuit-profile';
    state.currentThreadId = 'voice-shortcircuit-thread';
    localStorage.setItem('labcharts-voice-input-provider', 'local-server');
    localStorage.setItem('labcharts-voice-local-server-url', 'http://127.0.0.1:8000');
    approveVoiceProvider('local-server');
    document.body.innerHTML = '<div id="notification-container"></div><textarea id="chat-input"></textarea>';

    let processorHandler: ((event: { inputBuffer: { getChannelData(ch: number): Float32Array } }) => void) | null = null;
    class ControllableAudioContext {
      sampleRate = 16_000;
      destination = {};
      close = vi.fn();
      createMediaStreamSource() { return { connect() {} }; }
      createAnalyser() { return { fftSize: 128, smoothingTimeConstant: 0.72, getByteTimeDomainData() {} }; }
      createGain() { return { gain: { value: 1 }, connect() {} }; }
      createScriptProcessor() {
        const node = {
          connect() {},
          disconnect() {},
          set onaudioprocess(fn: typeof processorHandler) { processorHandler = fn; },
          get onaudioprocess() { return processorHandler; },
        };
        return node;
      }
    }
    class StubMediaRecorder extends EventTarget {
      static isTypeSupported = () => true;
      state = 'inactive';
      mimeType = 'audio/webm';
      start() { this.state = 'recording'; }
      stop() {
        const dataEvent = new Event('dataavailable');
        Object.defineProperty(dataEvent, 'data', { value: new Blob(['full-audio'], { type: this.mimeType }) });
        this.dispatchEvent(dataEvent);
        this.state = 'inactive';
        this.dispatchEvent(new Event('stop'));
      }
    }

    vi.stubGlobal('AudioContext', ControllableAudioContext);
    vi.stubGlobal('MediaRecorder', StubMediaRecorder);
    const prevMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
    const stream = { getTracks: () => [{ stop: vi.fn() }] };
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn().mockResolvedValue(stream) },
    });

    let resolveFirstFetch!: (res: Response) => void;
    let fetchCount = 0;
    globalThis.fetch = vi.fn().mockImplementation(() => {
      fetchCount += 1;
      if (fetchCount === 1) {
        return new Promise<Response>(resolve => { resolveFirstFetch = resolve; });
      }
      return Promise.resolve(new Response(JSON.stringify({ text: 'Full fallback transcript' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
    });

    const emitSegment = () => {
      const loud = new Float32Array(4096).fill(0.15);
      for (let i = 0; i < 18; i += 1) {
        processorHandler!({ inputBuffer: { getChannelData: () => loud } });
      }
    };

    try {
      await expect(toggleVoiceRecording()).resolves.toBe(true);
      expect(processorHandler).toBeTypeOf('function');

      // Emit segment 1 (in-flight) and segment 2 (queued behind segment 1).
      emitSegment();
      emitSegment();
      await vi.waitFor(() => expect(fetchCount).toBe(1));

      // Fail segment 1; queued segment 2 must short-circuit without calling fetch.
      resolveFirstFetch(new Response('server failure', { status: 500 }));
      await new Promise(resolve => setTimeout(resolve, 25));
      expect(fetchCount).toBe(1);

      // Emit segment 3 after segmentFailed=true; must short-circuit before enqueueing.
      emitSegment();
      await new Promise(resolve => setTimeout(resolve, 25));
      expect(fetchCount).toBe(1);

      // Finish recording -> falls back once to the full MediaRecorder blob.
      await expect(toggleVoiceRecording()).resolves.toBe(true);
      expect(fetchCount).toBe(2);
      expect((document.getElementById('chat-input') as HTMLTextAreaElement).value).toBe('Full fallback transcript');
    } finally {
      if (prevMediaDevices) Object.defineProperty(navigator, 'mediaDevices', prevMediaDevices);
      else delete (navigator as unknown as Record<string, unknown>).mediaDevices;
      state.currentProfile = savedProfile;
      state.currentThreadId = savedThread;
    }
  });
});

describe('Pass 1 audit #6: start-blood-tests-next-step disabled composer guard', () => {
  it('notifies instead of mutating a disabled composer input or clicking a disabled send button', () => {
    document.body.innerHTML = `
      <div id="notification-container"></div>
      <textarea id="chat-input" disabled></textarea>
      <button id="chat-send-btn" type="button"></button>
      <button id="next-step-btn" type="button" data-chat-message-action="start-blood-tests-next-step">Start</button>
    `;
    const input = document.getElementById('chat-input') as HTMLTextAreaElement;
    const sendBtn = document.getElementById('chat-send-btn') as HTMLButtonElement;
    const nextStepBtn = document.getElementById('next-step-btn') as HTMLButtonElement;
    const onSendClick = vi.fn();
    sendBtn.addEventListener('click', onSendClick);

    nextStepBtn.click();
    expect(input.value).toBe('');
    expect(onSendClick).not.toHaveBeenCalled();
    expect(document.getElementById('notification-container')!.textContent).toContain('unavailable');

    // Also guard when input is enabled but sendBtn is disabled.
    document.getElementById('notification-container')!.textContent = '';
    input.disabled = false;
    sendBtn.disabled = true;
    nextStepBtn.click();
    expect(input.value).toBe('');
    expect(onSendClick).not.toHaveBeenCalled();
    expect(document.getElementById('notification-container')!.textContent).toContain('unavailable');

    // When both are enabled and empty, populates prompt and triggers send.
    sendBtn.disabled = false;
    nextStepBtn.click();
    expect(input.value).toContain('starter blood test panel');
    expect(onSendClick).toHaveBeenCalledOnce();
  });
});

describe('Pass 1 audit #7: companion bootstrap origin hardening and Windows same-volume staging', () => {
  it('rejects @, whitespace, control characters, and loopback userinfo/path bypasses in POSIX installer', async () => {
    const root = makeTempRoot('getbased-pass1-posix-');
    const shPath = join(root, 'install-companion.sh');
    writeFileSync(shPath, renderPosixCompanionInstaller(), 'utf8');
    chmodSync(shPath, 0o755);

    expect(() => execFileSync('sh', ['-n', shPath], { encoding: 'utf8' })).not.toThrow();
    expect(() => execFileSync('bash', ['-n', shPath], { encoding: 'utf8' })).not.toThrow();

    const rejectedOrigins = [
      'http://localhost:80@attacker.example',
      'http://127.0.0.1:80@attacker.example',
      'http://[::1]:80@attacker.example',
      'http://localhost:80/evil',
      'http://localhost:foo:80',
      'http://localhost:',
      'https://user@attacker.example',
      'https://app.getbased.health evil',
      'https://app.getbased.health\nfoo',
      'https://app.getbased.health\x01',
      'https://',
      'https:///evil',
    ];

    for (const origin of rejectedOrigins) {
      let failed = false;
      try {
        await execFileAsync('sh', [shPath, 'help', '--origin', origin], { encoding: 'utf8' });
      } catch (err) {
        failed = true;
        const stderr = err && typeof err === 'object' && 'stderr' in err ? String(err.stderr || '') : '';
        expect(stderr, `expected untrusted origin error for ${JSON.stringify(origin)}`).toContain('Refusing untrusted companion origin');
      }
      expect(failed, `origin should have been rejected: ${JSON.stringify(origin)}`).toBe(true);
    }
  });

  it('stages Windows Install-LocalNode ZIP extraction inside $runtimeDir and cleans up in finally', () => {
    const ps1 = renderWindowsCompanionInstaller();
    const fnStart = ps1.indexOf('function Install-LocalNode');
    const fnEnd = ps1.indexOf('$nodeExe = Find-CompatibleNode');
    const fnBody = ps1.slice(fnStart, fnEnd);

    expect(fnBody).not.toContain("Join-Path $tempWork 'extract'");
    expect(fnBody).toContain('Join-Path $runtimeDir (".node-stage-"');
    expect(fnBody).toContain('if ($extractDir)');
    expect(fnBody).toContain('if ($stagingDir)');
    expect(fnBody.indexOf('New-Item -ItemType Directory -Path $runtimeDir')).toBeLessThan(
      fnBody.indexOf('Expand-Archive -LiteralPath $zipPath -DestinationPath $extractDir'),
    );
  });
});

describe('Pass 1 audit #8: Linux autostart Desktop Entry escaping and stale autostart cleanup', () => {
  function linuxFixture(dataDirName: string) {
    const root = makeTempRoot('getbased-pass1-linux-');
    const homeDirectory = join(root, 'home');
    const binDirectory = join(root, 'commands');
    const bundlePath = join(root, 'getbased-companion.mjs');
    const codexCommand = join(binDirectory, 'codex');
    const codexHome = join(root, 'codex-home');
    mkdirSync(homeDirectory, { recursive: true });
    mkdirSync(binDirectory, { recursive: true });
    mkdirSync(codexHome, { recursive: true });
    writeFileSync(bundlePath, '#!/usr/bin/env node\n');
    writeFileSync(codexCommand, '#!/bin/sh\nexit 0\n');
    chmodSync(codexCommand, 0o755);
    const env = {
      PATH: binDirectory,
      XDG_DATA_HOME: join(root, dataDirName),
      XDG_CONFIG_HOME: join(root, 'config'),
      GETBASED_CODEX_COMMAND: codexCommand,
      GETBASED_SOURCE_CODEX_HOME: codexHome,
    };
    return { root, homeDirectory, bundlePath, env };
  }

  it('quotes and escapes Exec in .desktop autostart entries per Freedesktop Desktop Entry spec', () => {
    const setup = linuxFixture('data dir $a `b` "c" 100% \\d');
    const noBus = vi.fn<CompanionServiceExecutor>(() => {
      throw Object.assign(new Error('Command failed: systemctl'), {
        stderr: 'Failed to connect to bus: No medium found\n',
      });
    });

    const result = installLinuxCompanion({
      ...setup,
      nodePath: process.execPath,
      platform: 'linux',
      startService: false,
      execFileSyncImpl: noBus,
    });
    const desktop = readFileSync(result.autostartFile, 'utf8');
    const execLine = desktop.split('\n').find(line => line.startsWith('Exec=')) || '';
    expect(execLine.startsWith('Exec="')).toBe(true);
    expect(execLine.endsWith('"')).toBe(true);
    expect(execLine).toContain('\\\\$a');
    expect(execLine).toContain('\\\\`b\\\\`');
    expect(execLine).toContain('\\\\"c\\\\"');
    expect(execLine).toContain('100%%');
    expect(execLine).toContain('\\\\\\\\d');
  });

  it('removes a stale autostart .desktop file when systemd user service install succeeds', () => {
    const setup = linuxFixture('data');
    const paths = resolveLinuxCompanionPaths(setup);
    mkdirSync(join(setup.env.XDG_CONFIG_HOME, 'autostart'), { recursive: true });
    writeFileSync(paths.autostartFile, '[Desktop Entry]\nExec=stale\n');
    expect(existsSync(paths.autostartFile)).toBe(true);

    const systemctl = vi.fn<CompanionServiceExecutor>();
    installLinuxCompanion({
      ...setup,
      nodePath: process.execPath,
      platform: 'linux',
      startService: false,
      execFileSyncImpl: systemctl,
    });
    expect(existsSync(paths.autostartFile)).toBe(false);
  });
});

describe('Pass 1 audit #9: Windows Startup-fallback duplicate guard and stale fallback cleanup', () => {
  it('removes stale startupFallback on schtasks /Create success and avoids duplicate runners on Startup-fallback start', async () => {
    vi.resetModules();
    const files = new Map<string, string>();
    const spawnMock = vi.fn(() => ({ unref: vi.fn() }));

    vi.doMock('node:fs', async () => {
      const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
      return {
        ...actual,
        accessSync: (p: Parameters<typeof actual.accessSync>[0]) => {
          if (!files.has(String(p))) throw Object.assign(new Error(`ENOENT: ${String(p)}`), { code: 'ENOENT' });
        },
        existsSync: (p: Parameters<typeof actual.existsSync>[0]) => files.has(String(p)),
        statSync: (p: Parameters<typeof actual.statSync>[0]) => {
          if (!files.has(String(p))) throw Object.assign(new Error(`ENOENT: ${String(p)}`), { code: 'ENOENT' });
          return { isFile: () => true };
        },
        readFileSync: (p: Parameters<typeof actual.readFileSync>[0]) => {
          const val = files.get(String(p));
          if (val === undefined) throw Object.assign(new Error(`ENOENT: ${String(p)}`), { code: 'ENOENT' });
          return val;
        },
        writeFileSync: (p: Parameters<typeof actual.writeFileSync>[0], data: Parameters<typeof actual.writeFileSync>[1]) => {
          files.set(String(p), String(data));
        },
        copyFileSync: (src: Parameters<typeof actual.copyFileSync>[0], dest: Parameters<typeof actual.copyFileSync>[1]) => {
          files.set(String(dest), files.get(String(src)) || '');
        },
        unlinkSync: (p: Parameters<typeof actual.unlinkSync>[0]) => {
          files.delete(String(p));
        },
        mkdirSync: () => undefined,
        rmSync: (p: Parameters<typeof actual.rmSync>[0]) => {
          files.delete(String(p));
        },
      };
    });
    vi.doMock('node:child_process', async () => {
      const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
      return {
        ...actual,
        spawn: spawnMock,
      };
    });

    try {
      const winInstall = await import('../lib/windows-companion-install.js');
      const env = {
        LOCALAPPDATA: 'C:\\Users\\Alex\\AppData\\Local',
        APPDATA: 'C:\\Users\\Alex\\AppData\\Roaming',
        PATH: 'C:\\Node;C:\\Tools',
        GETBASED_CODEX_COMMAND: 'C:\\Tools\\codex.exe',
        SystemRoot: 'C:\\Windows',
      };
      const paths = winInstall.resolveWindowsCompanionPaths({ env, homeDirectory: 'C:\\Users\\Alex' });
      files.set('C:\\bundle\\getbased-companion.mjs', '// bundle');
      files.set('C:\\Node\\node.exe', 'node');
      files.set('C:\\Tools\\codex.exe', 'codex');
      files.set('C:\\Windows\\System32\\wscript.exe', 'wscript');
      files.set(paths.startupFallback, '@echo off\r\nstale\r\n');

      // 1. Installing via schtasks /Create removes the stale Startup fallback file.
      const schtasksOk = vi.fn<CompanionServiceExecutor>();
      winInstall.installWindowsCompanion({
        platform: 'win32',
        bundlePath: 'C:\\bundle\\getbased-companion.mjs',
        nodePath: 'C:\\Node\\node.exe',
        homeDirectory: 'C:\\Users\\Alex',
        env,
        startService: false,
        execFileSyncImpl: schtasksOk,
      });
      expect(files.has(paths.startupFallback)).toBe(false);

      // 2. Startup-fallback `start` must not launch a duplicate runner when companion PID is already running.
      files.set(paths.startupFallback, '@echo off\r\nfallback\r\n');
      files.set(paths.pidFile, `${process.pid}\n`);
      const fallbackExec = vi.fn<CompanionServiceExecutor>((cmd, args) => {
        if (cmd.toLowerCase().endsWith('schtasks.exe')) {
          throw new Error('ERROR: The system cannot find the file specified.');
        }
        if (cmd.toLowerCase().includes('powershell') && args.some(a => a.includes('Win32_Process'))) {
          return `"C:\\Node\\node.exe" "${paths.installedBundle}" run\r\n`;
        }
        return '';
      });

      winInstall.runWindowsCompanionServiceCommand('start', {
        env,
        homeDirectory: 'C:\\Users\\Alex',
        execFileSyncImpl: fallbackExec,
      });
      expect(spawnMock).not.toHaveBeenCalled();

      // 3. When no companion PID is running, Startup-fallback `start` launches the hidden runner once.
      files.delete(paths.pidFile);
      winInstall.runWindowsCompanionServiceCommand('start', {
        env,
        homeDirectory: 'C:\\Users\\Alex',
        execFileSyncImpl: fallbackExec,
      });
      expect(spawnMock).toHaveBeenCalledOnce();
    } finally {
      vi.doUnmock('node:fs');
      vi.doUnmock('node:child_process');
      vi.resetModules();
    }
  });
});
