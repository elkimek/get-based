// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { state } from '../js/state.js';
import { saveNativeChatThreadIndex, chatThreadIndexStorageKey, markNativeChatThreadIndexLoaded } from '../js/chat-thread-index-storage.js';
import { collectDiscussionPersonas, getCurrentDiscussionState } from '../js/chat-discussion-state.js';
import { ownChatDiscussion, publishDiscussionPicker, currentChatDiscussion, closeDiscussionPickerView, configureChatDiscussionContext } from '../js/chat-discussion-view.js';
import { renderChatMessageActions, ensureChatMessageActions } from '../js/chat-message-actions-component.js';
import { projectChatTranscript, projectChatTranscriptMessage } from '../js/chat-transcript-presentation.js';
import { renderChatTranscript, disposeChatTranscript } from '../js/chat-transcript-component.js';
import { createChatLiveMessage, publishChatLiveText } from '../js/chat-live-message-component.js';
import { projectSavedSummaries } from '../js/chat-summary-presentation.js';
import { autoNameThread } from '../js/chat-threads.js';
import { handleChatKeydown, setChatAbortController, isChatStreaming } from '../js/chat-send.js';
import { renderMarkdown } from '../js/markdown.js';
import { runChatToolLoop } from '../js/chat-tool-loop.js';
import { initChatScrollControls, notifyChatContentAdded } from '../js/chat-scroll.js';
import '../js/chat-actions.js';
import { configureChatRuntimeCallbacks } from '../js/chat-runtime.js';
import { deleteSavedSummary, summarizeThread } from '../js/chat-summaries.js';
import { renderHTML as renderChatShellHTML } from '../js/components/ChatShell.svelte.html.js';
import { ensureChatShell } from '../js/chat-shell-component.js';
import { updateSummaryButton } from '../js/chat-header-presentation.js';
import { readProfileForLoad, clearProfileReadBlock } from '../js/profile-load-safety.js';

const originalState = {
  currentProfile: state.currentProfile,
  currentThreadId: state.currentThreadId,
  chatThreads: state.chatThreads,
  chatHistory: state.chatHistory,
  currentChatPersonality: state.currentChatPersonality,
};

let seq = 0;

beforeEach(() => {
  localStorage.clear();
  document.body.replaceChildren();
  state.currentProfile = `phase1-test-${++seq}`;
  state.currentThreadId = 't_1';
  state.chatThreads = [{
    id: 't_1',
    name: 'New Conversation',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    messageCount: 0,
  }];
  state.chatHistory = [];
  state.currentChatPersonality = 'default';
});

afterEach(() => {
  setChatAbortController(null);
  disposeChatTranscript();
  document.body.replaceChildren();
  localStorage.clear();
  Object.assign(state, originalState);
  vi.restoreAllMocks();
});

describe('Phase 1 chat reliability fixes', () => {
  it('blocks saving an unloaded thread index over an existing persisted index', async () => {
    const profile = state.currentProfile;
    const key = chatThreadIndexStorageKey(profile);
    const existingRaw = JSON.stringify([{ id: 't_old', name: 'Existing chat', createdAt: '2026-01-01', updatedAt: '2026-01-01', messageCount: 2 }]);
    localStorage.setItem(key, existingRaw);

    await expect(saveNativeChatThreadIndex(profile, state.chatThreads, () => true))
      .rejects.toMatchObject({ noChangeApplied: true });
    expect(localStorage.getItem(key)).toBe(existingRaw);

    // Once the native view actually owns the loaded baseline, saving succeeds.
    markNativeChatThreadIndexLoaded(profile, state.chatThreads, existingRaw);
    await expect(saveNativeChatThreadIndex(profile, state.chatThreads, () => true)).resolves.toBe(true);
  });

  it('does not hijack single-persona threads into multi-persona discussions after a persona switch', () => {
    state.chatHistory = [
      { role: 'user', content: 'Explain ferritin' },
      { role: 'assistant', content: 'Analyst answer', personalityName: 'AI Lab Analyst', personalityIcon: '🧬' },
      { role: 'user', content: 'Now give me another take' },
      { role: 'assistant', content: 'House answer', personalityName: 'Dr. Gregory House', personalityIcon: '🩺' },
    ];
    expect(collectDiscussionPersonas()).toEqual([]);
    expect(getCurrentDiscussionState()).toBeNull();

    // Legacy discussions with discussion: true still restore cleanly.
    state.chatHistory[3]!.discussion = true;
    const restored = collectDiscussionPersonas();
    expect(restored.map(p => p.id)).toEqual(['default', 'house']);
    expect(getCurrentDiscussionState()?.personas).toHaveLength(2);
  });

  it('does not abort active streaming when pressing Enter in the composer', () => {
    const controller = new AbortController();
    setChatAbortController(controller);
    expect(isChatStreaming()).toBe(true);

    const preventDefault = vi.fn();
    handleChatKeydown({ key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13, preventDefault } as unknown as KeyboardEvent);

    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(controller.signal.aborted).toBe(false);
    expect(isChatStreaming()).toBe(true);
  });

  it('renders the batch Apply all / Discard all toolbar when a message has multiple pending data proposals', () => {
    state.chatHistory = [
      { role: 'user', content: 'Save two notes' },
      {
        role: 'assistant',
        content: 'Prepared two notes.',
        agentDrafts: [
          {
            id: 'draft-1',
            kind: 'context',
            profileId: state.currentProfile,
            status: 'pending',
            summary: 'Update Diet context',
            payload: { card: 'diet', changes: [{ field: 'dietPattern', value: 'Mediterranean', baseline: null }], evidence: 'I eat Mediterranean', reason: 'Reported diet' },
          },
          {
            id: 'draft-2',
            kind: 'context',
            profileId: state.currentProfile,
            status: 'pending',
            summary: 'Update Sleep context',
            payload: { card: 'sleepRest', changes: [{ field: 'sleepDuration', value: '7-8h', baseline: null }], evidence: 'I sleep 7-8 hours', reason: 'Reported sleep' },
          },
        ],
      },
    ];
    document.body.innerHTML = renderChatMessageActions(1, 'assistant');
    ensureChatMessageActions();

    const batch = document.querySelector('[data-chat-agent-draft-batch]');
    expect(batch).not.toBeNull();
    expect(batch?.querySelector('[data-chat-message-action="apply-all-agent-drafts"]')?.textContent).toContain('Apply all (2)');
    expect(batch?.querySelector('[data-chat-message-action="discard-all-agent-drafts"]')).not.toBeNull();
    expect(document.querySelectorAll('.chat-agent-draft')).toHaveLength(2);
  });

  it('projects errorDetail into a collapsible details block and stops tool-activity spinning once text streams', () => {
    const errMsg = { role: 'assistant' as const, content: "I couldn't complete this response. Check your provider connection and try again.", error: true, errorDetail: 'HTTP 429: Rate limit exceeded' };
    state.chatHistory = [errMsg];
    const projected = projectChatTranscriptMessage(errMsg, 0);
    expect(projected.errorDetail).toBe('HTTP 429: Rate limit exceeded');

    const host = document.createElement('div');
    document.body.append(host);
    renderChatTranscript(host, projectChatTranscript(0));
    const details = host.querySelector<HTMLDetailsElement>('.chat-error-details');
    expect(details).not.toBeNull();
    expect(details?.open).toBe(false);
    expect(details?.textContent).toContain('HTTP 429: Rate limit exceeded');

    // Tool activity stops spinning once tools complete and live text begins streaming
    const liveHost = document.createElement('div');
    document.body.append(liveHost);
    const live = createChatLiveMessage(liveHost, {}, () => true);
    live.setToolActivity([{ id: '1', tool: 'getbased_read_context_card', card: 'environment', status: 'completed' }]);
    publishChatLiveText(live.element, 'Here is your analysis.');
    const activity = liveHost.querySelector('[data-chat-tool-activity]');
    expect(activity?.querySelector('.chat-tool-running')).toBeNull();
    expect(activity?.querySelector('summary')?.textContent).toContain('1 action completed');
    live.dispose();
  });

  it('counts only non-hidden messages in earlier transcript count and wraps prose in .chat-msg-body', () => {
    state.chatHistory = [
      { role: 'user', content: 'Hidden prompt', hidden: true },
      { role: 'user', content: 'Visible 1' },
      { role: 'assistant', content: 'Visible reply' },
    ];
    const view = projectChatTranscript(2);
    expect(view.earlier).toBe(1);

    const host = document.createElement('div');
    document.body.append(host);
    renderChatTranscript(host, projectChatTranscript(0));
    const body = host.querySelector('#chat-msg-2 .chat-msg-body');
    expect(body).not.toBeNull();
    expect(body?.textContent).toContain('Visible reply');
    expect(body?.querySelector('.chat-action-bar')).toBeNull();
  });

  it('clears Svelte-owned discussion picker state via closeDiscussionPickerView', () => {
    const root = document.createElement('div');
    root.setAttribute('data-chat-discussion-view', '');
    document.body.append(root);
    const scope = JSON.stringify([state.currentProfile, state.currentThreadId]);
    configureChatDiscussionContext(() => scope);
    const views: Array<ReturnType<typeof currentChatDiscussion>> = [];
    const owned = ownChatDiscussion(root, next => { views.push(next); });
    publishDiscussionPicker(scope, {
      options: [{ id: 'default', name: 'Analyst', icon: '🧬', locked: true }, { id: 'house', name: 'House', icon: '🩺', locked: false }],
      selected: [],
      addingToExisting: false,
    });
    expect(currentChatDiscussion()?.picker).not.toBeNull();
    closeDiscussionPickerView();
    expect(currentChatDiscussion()?.picker).toBeNull();
    expect(views.at(-1)?.picker).toBeNull();
    owned.destroy();
  });

  it('preserves New Conversation name on empty/whitespace first messages and handles missing summary createdAt', () => {
    autoNameThread('t_1', '   ');
    expect(state.chatThreads[0]?.name).toBe('New Conversation');

    const rows = projectSavedSummaries([
      { id: 's1', threadName: 'No Date', model: 'TestModel' },
      { id: 's2', threadName: 'Valid Date', createdAt: '2026-05-01T12:00:00.000Z', model: 'TestModel' },
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.name).toBe('Valid Date');
    expect(rows[1]?.meta).toBe('TestModel');
  });
});

describe('Phase 2 & 3 chat performance and UX upgrades', () => {
  it('supports h4-h6 headings with ARIA levels, bold-italic, strikethrough, and caches rendered markdown within the tag allowlist', () => {
    const html = renderMarkdown('#### Deep Section\n\n***critical*** and ~~deprecated~~');
    expect(html).toContain('<div class="chat-h3" role="heading" aria-level="6">Deep Section</div>');
    expect(html).toContain('<strong><em>critical</em></strong>');
    expect(html).toContain('<del>deprecated</del>');
    expect(renderMarkdown('#### Deep Section\n\n***critical*** and ~~deprecated~~')).toBe(html);
  });

  it('renders a 1-click Continue button on truncated assistant replies', () => {
    state.chatHistory = [{ role: 'assistant', content: 'Partial answer', truncated: true }];
    const host = document.createElement('div');
    document.body.append(host);
    renderChatTranscript(host, projectChatTranscript(0));
    const btn = host.querySelector<HTMLButtonElement>('[data-chat-message-action="continue-truncated"]');
    expect(btn).not.toBeNull();
    expect(btn?.textContent).toBe('Continue');
  });

  it('disengages auto-follow immediately when the user scrolls up during streaming', () => {
    document.body.innerHTML = '<div id="chat-messages"></div><button id="chat-jump-latest" hidden><span class="chat-jump-latest-label">Jump to latest</span></button>';
    const container = document.getElementById('chat-messages')!;
    Object.defineProperties(container, {
      scrollHeight: { configurable: true, value: 1000 },
      clientHeight: { configurable: true, value: 200 },
      scrollTop: { configurable: true, writable: true, value: 800 },
    });
    initChatScrollControls();
    expect(notifyChatContentAdded(container)).toBe(true);
    // User scrolls up by just 40px (still inside the 80px NEAR_LATEST_PX threshold)
    container.scrollTop = 760;
    container.dispatchEvent(new Event('scroll'));
    expect(notifyChatContentAdded(container)).toBe(false);
    expect(container.scrollTop).toBe(760);
  });

  it('executes batched read-only tool calls concurrently while preserving result order', async () => {
    const order: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });
    let round = 0;
    const result = await runChatToolLoop({
      system: 'sys',
      messages: [{ role: 'user', content: 'Check labs and diet' }],
      tools: [
        { type: 'function', function: { name: 'getbased_read_labs', description: 'Read labs', parameters: { type: 'object', properties: {} } } },
        { type: 'function', function: { name: 'getbased_read_context_card', description: 'Read card', parameters: { type: 'object', properties: {} } } },
      ],
      isCurrent: () => true,
      complete: async () => {
        round += 1;
        if (round === 1) {
          return {
            text: '',
            toolCalls: [
              { id: 'c1', type: 'function', function: { name: 'getbased_read_labs', arguments: '{}' } },
              { id: 'c2', type: 'function', function: { name: 'getbased_read_context_card', arguments: '{}' } },
            ],
          };
        }
        return { text: 'Done!' };
      },
      execute: async call => {
        order.push(`start:${call.tool}`);
        if (call.tool === 'getbased_read_labs') await firstGate;
        else releaseFirst();
        order.push(`end:${call.tool}`);
        return { success: true, tool: call.tool };
      },
    });
    expect(result.text).toBe('Done!');
    expect(order.slice(0, 2)).toEqual(['start:getbased_read_labs', 'start:getbased_read_context_card']);
    expect(result.toolCalls.map(t => t.tool)).toEqual(['getbased_read_labs', 'getbased_read_context_card']);
  });

  it('lets Enter insert a newline on coarse touch pointers instead of submitting', () => {
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: query === '(pointer: coarse)' })));
    const preventDefault = vi.fn();
    handleChatKeydown({ key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13, preventDefault } as unknown as KeyboardEvent);
    expect(preventDefault).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('shows Continue only on the latest truncated reply, ignores clicks while streaming, and preserves composer drafts', () => {
    state.chatHistory = [
      { role: 'assistant', content: 'Older truncated answer', truncated: true },
      { role: 'user', content: 'Follow up' },
      { role: 'assistant', content: 'Latest truncated answer', truncated: true },
    ];
    document.body.innerHTML = '<div id="chat-messages"></div><textarea id="chat-input"></textarea>';
    const host = document.getElementById('chat-messages')!;
    const input = document.getElementById('chat-input') as HTMLTextAreaElement;
    input.value = 'Unsent draft message';
    renderChatTranscript(host, projectChatTranscript(0));

    expect(host.querySelectorAll('[data-chat-message-action="continue-truncated"]')).toHaveLength(1);
    expect(host.querySelector('#chat-msg-0 [data-chat-message-action="continue-truncated"]')).toBeNull();
    const btn = host.querySelector<HTMLButtonElement>('#chat-msg-2 [data-chat-message-action="continue-truncated"]')!;
    expect(btn).not.toBeNull();

    const sendChatMessage = vi.fn();
    const prevRuntime = configureChatRuntimeCallbacks({
      renderChatMessages: vi.fn(),
      sendChatMessage,
      isChatStreaming: () => true,
    });
    try {
      btn.click();
      expect(sendChatMessage).not.toHaveBeenCalled();

      configureChatRuntimeCallbacks({ isChatStreaming: () => false });
      btn.click();
      expect(sendChatMessage).toHaveBeenCalledTimes(1);
      expect(sendChatMessage).toHaveBeenCalledWith({ retry: { content: 'Continue', attachments: [] } });
      expect(input.value).toBe('Unsent draft message');
    } finally {
      configureChatRuntimeCallbacks(prevRuntime);
    }
  });

  it('keeps saved summary and restores thread metadata when saving the thread index fails during deleteSavedSummary', async () => {
    const profile = state.currentProfile;
    const key = chatThreadIndexStorageKey(profile);
    // Unloaded thread index over existing localStorage forces saveChatThreadIndex() to fail safely.
    localStorage.setItem(key, JSON.stringify([{ id: 't_1', name: 'Existing', createdAt: '2026-01-01', updatedAt: '2026-01-01', messageCount: 1 }]));
    state.chatThreads = [{
      id: 't_1',
      name: 'Existing',
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
      messageCount: 1,
      summary: 'Saved clinical summary',
      summaryDate: '2026-05-01T12:00:00.000Z',
      summaryModel: 'TestModel',
    }];
    const prevSummaries = state.importedData.chatSummaries;
    state.importedData.chatSummaries = [{
      id: 'sum_1',
      threadId: 't_1',
      threadName: 'Existing',
      content: 'Saved clinical summary',
      createdAt: '2026-05-01T12:00:00.000Z',
      model: 'TestModel',
    }];
    try {
      await deleteSavedSummary('sum_1');
      expect(state.importedData.chatSummaries).toHaveLength(1);
      expect(state.importedData.chatSummaries[0]?.id).toBe('sum_1');
      expect(state.chatThreads[0]?.summary).toBe('Saved clinical summary');
      expect(state.chatThreads[0]?.summaryModel).toBe('TestModel');
    } finally {
      if (prevSummaries === undefined) delete state.importedData.chatSummaries;
      else state.importedData.chatSummaries = prevSummaries;
    }
  });

  it('exposes Delete when viewing a saved summary from the header and clears orphaned thread.summary metadata on deletion', async () => {
    const profile = state.currentProfile;
    const key = chatThreadIndexStorageKey(profile);
    const existingThreads = [{
      id: 't_1',
      name: 'Existing',
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
      messageCount: 4,
      summary: 'Saved clinical summary',
      summaryDate: '2026-05-01T12:00:00.000Z',
      summaryModel: 'TestModel',
      summaryAttribution: 'AI-generated' as const,
    }];
    const raw = JSON.stringify(existingThreads);
    localStorage.setItem(key, raw);
    localStorage.setItem('labcharts-ai-provider', 'ollama');
    localStorage.setItem('labcharts-ai-paused', 'false');
    state.chatThreads = structuredClone(existingThreads);
    markNativeChatThreadIndexLoaded(profile, state.chatThreads, raw);
    state.chatHistory = [
      { role: 'user', content: 'q1' },
      { role: 'assistant', content: 'a1' },
      { role: 'user', content: 'q2' },
      { role: 'assistant', content: 'a2' },
    ];
    const host = document.createElement('div');
    host.id = 'chat-shell-host';
    host.innerHTML = renderChatShellHTML();
    document.body.append(host);
    ensureChatShell();
    updateSummaryButton();
    const prevSummaries = state.importedData.chatSummaries;
    state.importedData.chatSummaries = [{
      id: 'sum_1',
      threadId: 't_1',
      threadName: 'Existing',
      content: 'Saved clinical summary',
      createdAt: '2026-05-01T12:00:00.000Z',
      model: 'TestModel',
      attribution: 'AI-generated',
    }];
    try {
      expect(document.querySelector('.chat-summary-btn')?.getAttribute('aria-label')).toBe('View summary');
      expect(document.querySelector('.chat-summary-btn')?.classList.contains('has-summary')).toBe(true);

      await summarizeThread();
      const deleteBtn = document.querySelector<HTMLButtonElement>('#summary-modal-overlay [data-chat-message-action="delete-summary"]');
      expect(deleteBtn).not.toBeNull();
      expect(deleteBtn?.getAttribute('data-chat-message-summary-id')).toBe('sum_1');

      await deleteSavedSummary('sum_1');
      expect(state.importedData.chatSummaries).toHaveLength(0);
      expect(state.chatThreads[0]?.summary).toBeUndefined();
      expect(state.chatThreads[0]?.summaryDate).toBeUndefined();
      expect(state.chatThreads[0]?.summaryModel).toBeUndefined();
      expect(state.chatThreads[0]?.summaryAttribution).toBeUndefined();
      const persisted = JSON.parse(localStorage.getItem(key)!) as Record<string, unknown>[];
      expect(persisted[0]?.summary).toBeUndefined();
      expect(document.querySelector('.chat-summary-btn')?.getAttribute('aria-label')).toBe('Summarize this conversation');
      expect(document.querySelector('.chat-summary-btn')?.classList.contains('has-summary')).toBe(false);
    } finally {
      if (prevSummaries === undefined) delete state.importedData.chatSummaries;
      else state.importedData.chatSummaries = prevSummaries;
    }
  });

  it('rolls back both saved summary and thread metadata when saveImportedData fails during deleteSavedSummary', async () => {
    const profile = state.currentProfile;
    const threadsKey = chatThreadIndexStorageKey(profile);
    const existingThreads = [{
      id: 't_1',
      name: 'Existing',
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
      messageCount: 4,
      summary: 'Saved clinical summary',
      summaryDate: '2026-05-01T12:00:00.000Z',
      summaryModel: 'TestModel',
      summaryAttribution: 'AI-generated' as const,
    }];
    const raw = JSON.stringify(existingThreads);
    localStorage.setItem(threadsKey, raw);
    localStorage.setItem('labcharts-ai-provider', 'ollama');
    localStorage.setItem('labcharts-ai-paused', 'false');
    state.chatThreads = structuredClone(existingThreads);
    markNativeChatThreadIndexLoaded(profile, state.chatThreads, raw);
    state.currentThreadId = 't_1';
    state.chatHistory = [
      { role: 'user', content: 'q1' },
      { role: 'assistant', content: 'a1' },
      { role: 'user', content: 'q2' },
      { role: 'assistant', content: 'a2' },
    ];

    const host = document.createElement('div');
    host.id = 'chat-shell-host';
    host.innerHTML = renderChatShellHTML();
    document.body.append(host);
    ensureChatShell();
    updateSummaryButton();

    const prevSummaries = state.importedData.chatSummaries;
    const prevDeleted = (state.importedData as Record<string, unknown>)._deleted;
    const prevDeletedAt = (state.importedData as Record<string, unknown>)._deletedAt;
    state.importedData.chatSummaries = [
      {
        id: 'sum_1',
        threadId: 't_1',
        threadName: 'Existing',
        content: 'Saved clinical summary',
        createdAt: '2026-05-01T12:00:00.000Z',
        model: 'TestModel',
        attribution: 'AI-generated',
      },
      {
        id: 'sum_other',
        threadId: 't_other',
        threadName: 'Other conversation',
        content: 'Other summary',
        createdAt: '2026-05-02T12:00:00.000Z',
        model: 'TestModel',
        attribution: 'AI-generated',
      },
    ];
    // Simulate a concurrent deletion marker on an unrelated summary already present on root.
    (state.importedData as Record<string, unknown>)._deleted = { chatSummaries: ['sum_concurrent'] };
    (state.importedData as Record<string, unknown>)._deletedAt = { chatSummaries: { sum_concurrent: 12345 } };

    // Force saveImportedData() to return false while saveChatThreadIndex() succeeds.
    await expect(readProfileForLoad(profile, () => Promise.reject(new Error('read failed')), () => {})).rejects.toThrow();
    try {
      await summarizeThread();
      const overlay = document.getElementById('summary-modal-overlay');
      expect(overlay?.classList.contains('show')).toBe(true);

      await deleteSavedSummary('sum_1');
      expect(state.importedData.chatSummaries.map((s: { id?: unknown }) => s.id)).toEqual(['sum_1', 'sum_other']);
      expect(((state.importedData as Record<string, unknown>)._deleted as Record<string, unknown>)?.chatSummaries).toEqual(['sum_concurrent']);
      expect(((state.importedData as Record<string, unknown>)._deletedAt as Record<string, Record<string, unknown>>)?.chatSummaries).toEqual({ sum_concurrent: 12345 });
      expect(state.chatThreads[0]?.summary).toBe('Saved clinical summary');
      expect(state.chatThreads[0]?.summaryModel).toBe('TestModel');
      const persistedThreads = JSON.parse(localStorage.getItem(threadsKey)!) as Record<string, unknown>[];
      expect(persistedThreads[0]?.summary).toBe('Saved clinical summary');
      expect(overlay?.classList.contains('show')).toBe(true);
      expect(document.querySelector('.chat-summary-btn')?.getAttribute('aria-label')).toBe('View summary');
    } finally {
      clearProfileReadBlock(profile);
      if (prevSummaries === undefined) delete state.importedData.chatSummaries;
      else state.importedData.chatSummaries = prevSummaries;
      if (prevDeleted === undefined) delete (state.importedData as Record<string, unknown>)._deleted;
      else (state.importedData as Record<string, unknown>)._deleted = prevDeleted;
      if (prevDeletedAt === undefined) delete (state.importedData as Record<string, unknown>)._deletedAt;
      else (state.importedData as Record<string, unknown>)._deletedAt = prevDeletedAt;
    }
  });

  it('clears pendingCaptureLoad when voice module loading fails so subsequent clicks retry', async () => {
    let attempts = 0;
    const toggleRecording = vi.fn(() => true);
    vi.resetModules();
    vi.doMock('../js/retrying-module-loader.js', () => ({
      createRetryingModuleLoader: () => {
        let mod: { toggleVoiceRecording: typeof toggleRecording } | null = null;
        return {
          get module() { return mod; },
          load: async () => {
            attempts += 1;
            if (attempts === 1) throw new Error('network failed');
            mod = { toggleVoiceRecording: toggleRecording };
            return mod;
          },
        };
      },
    }));
    try {
      document.body.innerHTML = '<div id="chat-panel" class="open"><textarea id="chat-input"></textarea></div>';
      const { toggleVoiceRecording } = await import('../js/voice-loader.js');
      await expect(toggleVoiceRecording()).rejects.toThrow('network failed');
      await expect(toggleVoiceRecording()).resolves.toBe(true);
      expect(attempts).toBe(2);
      expect(toggleRecording).toHaveBeenCalledTimes(1);
    } finally {
      vi.doUnmock('../js/retrying-module-loader.js');
      vi.resetModules();
    }
  });
});
