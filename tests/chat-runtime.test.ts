import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type LinkFixture = {rel: string; href: string; dataset: Record<string, string>; isConnected: boolean; sheet: object | null; addEventListener: EventTarget['addEventListener']; dispatchEvent: EventTarget['dispatchEvent']; remove(): void};
type RoundThreadFixture = {id: string; messageCount: number; updatedAt?: string; discussionEnded?: boolean; messagesUpdatedAt?: unknown};
type FlowOptions = {abortController?: AbortController | null; pickerSelection?: {allPersonas: {id: string}[]; newPersonas: {id: string}[]; addingToExisting: boolean} | null; discussionState?: {personas: {id: string}[]; originalPersonality: string} | null};
type MarkerStateFixture = {currentProfile: string; importedData: {entries: unknown[]; supplements: unknown[]; contextSourceSettings?: Record<string, boolean>}; selectedCorrelationSupplements: string[]; correlationView: object; currentThreadId: string; chatThreads: {id: string}[]; chatHistory: unknown[]; markerRegistry: Record<string, unknown>; selectedCorrelationMarkers: string[]};

const MOCK_PATHS = [
  '../js/api.js',
  '../js/state.js',
  '../js/chat-threads.js',
  '../js/crypto.js',
  '../js/chat-history.js',
  '../js/chat-discussion-round-runner.js',
  '../js/chat-discussion-round-state.js',
  '../js/chat-discussion-round-prompts.js',
  '../js/chat-discussion-lifecycle.js',
  '../js/chat-discussion-state.js',
  '../js/chat-discussion-callbacks.js',
  '../js/chat-discussion-ui.js',
  '../js/chat-discussion-turns.js',
  '../js/chat-system-prompt.js',
  '../js/constants.js',
  '../js/schema.js',
  '../js/lab-context.js',
  '../js/lab-context-output.js',
  '../js/lens.js',
  '../js/chat-personalities.js',
  '../js/chat-prompt-context.js',
  '../js/chat-panel.js',
  '../js/utils.js',
  '../js/data.js',
  '../js/marker-analysis.js',
];

const realGetElementById = globalThis.document?.getElementById;

beforeEach(async () => {
  await vi.resetModules();
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  if (globalThis.document && realGetElementById) {
    globalThis.document.getElementById = realGetElementById;
  }
});

afterEach(() => {
  for (const path of MOCK_PATHS) vi.doUnmock(path);
  vi.restoreAllMocks();
  vi.useRealTimers();
  if (globalThis.document && realGetElementById) {
    globalThis.document.getElementById = realGetElementById;
  }
});

async function loadContinuation(callClaudeAPI: unknown) {
  vi.doMock('../js/api.js', () => ({ callClaudeAPI }));
  return import('../js/chat-continuation.js');
}

describe('chat continuation runtime behavior', () => {
  it('detects hard token stops and likely incomplete prose', async () => {
    const mod = await loadContinuation(vi.fn());

    expect(mod.responseLimitNote()).toContain('output limit reached');
    expect(mod.isAIResponseTruncated({ truncated: true })).toBe(true);
    expect(mod.isAIResponseTruncated({ finishReason: 'length' })).toBe(true);
    expect(mod.isAIResponseTruncated({ finishReason: 'MAX_COMPLETION_TOKENS' })).toBe(true);
    expect(mod.isAIResponseTruncated({ finishReason: 'provider_token_limit' })).toBe(true);
    expect(mod.isAIResponseTruncated({ finishReason: 'stop' })).toBe(false);

    const longPrefix = `${'context '.repeat(90)}`;
    expect(mod.isLikelyIncompleteResponse('short unfinished because')).toBe(false);
    expect(mod.isLikelyIncompleteResponse(`${longPrefix}complete sentence.`)).toBe(false);
    expect(mod.isLikelyIncompleteResponse(`${longPrefix}\n## New section`)).toBe(true);
    expect(mod.isLikelyIncompleteResponse(`${longPrefix}because`)).toBe(true);
    expect(mod.isLikelyIncompleteResponse(`${longPrefix}Items:`)).toBe(true);
    expect(mod.isLikelyIncompleteResponse(`${longPrefix}\n\`\`\``)).toBe(false);
    expect(mod.shouldAutoContinueResponse({ finishReason: 'stop' }, `${longPrefix}and`)).toBe(true);
  });

  it('continues truncated responses, streams merged text, and accumulates usage', async () => {
    const callClaudeAPI = vi.fn<(input: Parameters<typeof import('../js/api.js').callClaudeAPI>[0]) => Promise<unknown>>()
      .mockResolvedValueOnce({
        text: 'first half ',
        finishReason: 'length',
        usage: { inputTokens: 10, outputTokens: 20 },
      })
      .mockImplementationOnce(async ({ onStream }) => {
        onStream?.('second half.');
        return {
          text: 'second half.',
          finishReason: 'stop',
          usage: { inputTokens: 3, outputTokens: 7 },
        };
      });
    const mod = await loadContinuation(callClaudeAPI);
    const onStream = vi.fn();

    const result = await mod.callChatAPIWithContinuation({
      system: 'system prompt',
      messages: [{ role: 'user', content: 'question' }],
      maxTokens: mod.CHAT_RESPONSE_MAX_TOKENS,
      signal: new AbortController().signal,
      onStream,
      webSearch: true,
      provider: 'openrouter',
      reasoningEffort: 'high',
    });

    expect(callClaudeAPI).toHaveBeenCalledTimes(2);
    expect(callClaudeAPI.mock.calls[0]![0].reasoningEffort).toBe('high');
    expect(callClaudeAPI.mock.calls[0]![0].webSearch).toBe(true);
    expect(callClaudeAPI.mock.calls[1]![0].reasoningEffort).toBe('high');
    expect(callClaudeAPI.mock.calls[1]![0].webSearch).toBe(false);
    expect(callClaudeAPI.mock.calls[1]![0].messages).toEqual([
      { role: 'user', content: 'question' },
      { role: 'assistant', content: 'first half ' },
      {
        role: 'user',
        content: 'Continue exactly where you stopped. Do not repeat anything already written. Finish the interrupted sentence first, then complete the answer.',
      },
    ]);
    expect(onStream).toHaveBeenCalledWith('first half second half.');
    expect(result).toMatchObject({
      text: 'first half second half.',
      usage: { inputTokens: 13, outputTokens: 27 },
      continued: 1,
      truncated: false,
    });
  });

  it('keeps the explicit model on the initial call and every automatic continuation', async () => {
    const callClaudeAPI = vi.fn()
      .mockResolvedValueOnce({ text: 'first ', finishReason: 'length' })
      .mockResolvedValueOnce({ text: 'second ', finishReason: 'length' })
      .mockResolvedValueOnce({ text: 'done.', finishReason: 'stop' });
    const mod = await loadContinuation(callClaudeAPI);

    const result = await mod.callChatAPIWithContinuation({
      system: 'system', messages: [{ role: 'user', content: 'question' }],
      maxTokens: 100, provider: 'ollama', modelOverride: 'accepted-model',
    });

    expect(result.text).toBe('first second done.');
    expect(result.continued).toBe(2);
    expect(callClaudeAPI).toHaveBeenCalledTimes(3);
    for (const [options, provider] of callClaudeAPI.mock.calls) {
      expect(options.modelOverride).toBe('accepted-model');
      expect(provider).toBe('ollama');
    }
  });

  it('does not auto-continue when the caller aborts after the first response', async () => {
    const callClaudeAPI = vi.fn(async () => ({
      text: 'partial',
      finishReason: 'length',
      usage: { inputTokens: 1, outputTokens: 2 },
    }));
    const controller = new AbortController();
    controller.abort();
    const mod = await loadContinuation(callClaudeAPI);

    const result = await mod.callChatAPIWithContinuation({
      system: '',
      messages: [],
      maxTokens: 100,
      signal: controller.signal,
      provider: 'venice',
    });

    expect(callClaudeAPI).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ text: 'partial', continued: 0, truncated: true });
  });
});

describe('chat discussion callback bridge runtime behavior', () => {
  it('defaults to no-op callbacks and can be configured by chat-send', async () => {
    const callbacks = await import('../js/chat-discussion-callbacks.js');
    expect(callbacks.getChatAbortController()).toBeNull();
    const defaultTypewriter = (callbacks.createDiscussionTypewriter as (...args: unknown[]) => ReturnType<typeof callbacks.createDiscussionTypewriter>)({}, {}, {});
    expect(() => {
      defaultTypewriter.update('ignored');
      defaultTypewriter.stop();
    }).not.toThrow();

    const controller = new AbortController();
    const setChatAbortController = vi.fn();
    const renderChatMessages = vi.fn();
    const setSendButtonMode = vi.fn();
    const typewriter = { update: vi.fn(), stop: vi.fn() };
    const createTypewriter = vi.fn(() => typewriter);
    callbacks.configureChatDiscussion({
      createTypewriter,
      getChatAbortController: () => controller,
      renderChatMessages,
      setChatAbortController,
      setSendButtonMode,
    });

    const btn = {};
    expect(callbacks.getChatAbortController()).toBe(controller);
    callbacks.setChatAbortController(null);
    callbacks.renderChatMessages();
    (callbacks.setSendButtonMode as (button: unknown, mode: string) => ReturnType<typeof callbacks.setSendButtonMode>)(btn, 'streaming');
    expect((callbacks.createDiscussionTypewriter as (...args: unknown[]) => ReturnType<typeof callbacks.createDiscussionTypewriter>)('msg', 'typing', 'container')).toBe(typewriter);
    expect(setChatAbortController).toHaveBeenCalledWith(null);
    expect(renderChatMessages).toHaveBeenCalled();
    expect(setSendButtonMode).toHaveBeenCalledWith(btn, 'streaming');
    expect(createTypewriter).toHaveBeenCalledWith('msg', 'typing', 'container');
  });
});

describe('chat presentation stylesheet runtime behavior', () => {
  it('loads the ordered group, resets after failure, and reuses successful links', async () => {
    const originalCreateElement = document.createElement;
    const originalQuerySelector = document.querySelector;
    const originalQuerySelectorAll = document.querySelectorAll;
    const originalHeadInsertBefore = document.head.insertBefore;
    const links: LinkFixture[] = [];
    const failOnce = new Set(['onboarding']);
    const anchorParent = {
      insertBefore(link: LinkFixture) {
        links.push(link);
        link.isConnected = true;
        queueMicrotask(() => {
          if (failOnce.delete(link.dataset.chatPresentationStylesheet!)) {
            link.dispatchEvent(new Event('error'));
          } else {
            link.sheet = {};
            link.dispatchEvent(new Event('load'));
          }
        });
      },
    };
    const anchor = { parentNode: anchorParent };

    function createLink(): LinkFixture {
      const events = new EventTarget();
      return {
        rel: '',
        href: '',
        dataset: {},
        isConnected: false,
        sheet: null,
        addEventListener: events.addEventListener.bind(events),
        dispatchEvent: events.dispatchEvent.bind(events),
        remove() {
          this.isConnected = false;
          const index = links.indexOf(this);
          if (index >= 0) links.splice(index, 1);
        },
      };
    }

    (document as unknown as {createElement: (tag: string) => unknown}).createElement = vi.fn((tag: string) => tag === 'link' ? createLink() : originalCreateElement(tag));
    (document as unknown as {querySelector: (selector: string) => unknown}).querySelector = vi.fn((selector: string) => {
      if (selector === '[data-chat-presentation-stylesheet-anchor]') return anchor;
      if (selector === '[data-chat-redesign-open-stylesheet-anchor]') return anchor;
      const match = selector.match(/^link\[data-chat-presentation-stylesheet="([^"]+)"\]$/);
      return match ? links.find(link => link.dataset.chatPresentationStylesheet === match[1]) || null : null;
    });
    (document as unknown as {querySelectorAll: (selector: string) => unknown}).querySelectorAll = vi.fn((selector: string) => (
      selector === 'link[rel="stylesheet"][href]' ? links : []
    ));
    (document.head as unknown as {insertBefore: typeof anchorParent.insertBefore}).insertBefore = anchorParent.insertBefore;

    try {
      const chatPanel = await import('../js/chat-panel.js');
      expect(chatPanel.configureChatPanel({})).toEqual({
        restoreDiscussionContinuePrompt: null,
        isChatStreaming: null,
        isVoicePlaybackActive: null,
        refreshMobileDashboardActiveTab: null,
        restoreChatGenerationUI: null,
        restoreVoicePlaybackUi: null,
        stopVoiceActivity: null,
      });
      expect(chatPanel.isChatThreadInputBlocked()).toBe(false);
      await expect(chatPanel.loadChatPresentationStylesheets()).rejects.toThrow(
        'Chat onboarding stylesheet could not be loaded',
      );
      expect(chatPanel.areChatPresentationStylesheetsLoaded()).toBe(false);
      expect(links).toHaveLength(8);

      const loaded = await chatPanel.loadChatPresentationStylesheets();
      expect(loaded).toHaveLength(9);
      expect(chatPanel.areChatPresentationStylesheetsLoaded()).toBe(true);
      expect(links).toHaveLength(9);
      expect(links.find(link => link.dataset.chatPresentationStylesheet === 'onboarding')?.href)
        .toContain('lazy-retry=1');

      await expect(chatPanel.loadChatPresentationStylesheetsForAction()).resolves.toBe(true);
      await expect(chatPanel.loadChatPresentationStylesheets()).resolves.toEqual(loaded);

      const chatImages = await import('../js/chat-images.js');
      chatImages.removeImageAttachment(0);
      expect(chatImages.hasPendingAttachments()).toBe(false);
    } finally {
      document.createElement = originalCreateElement;
      document.querySelector = originalQuerySelector;
      document.querySelectorAll = originalQuerySelectorAll;
      document.head.insertBefore = originalHeadInsertBefore;
    }
  });
});

function installRoundStateMocks() {
  const deps = {
    state: {
      currentProfile: 'round-profile',
      currentThreadId: 'active-thread',
      chatThreads: [
        { id: 'active-thread', messageCount: 1 },
        {
          id: 'background-thread',
          messageCount: 1,
          updatedAt: '2026-01-01T00:00:00.000Z',
          discussionEnded: true,
        },
      ] as RoundThreadFixture[],
      chatHistory: [{ role: 'user', content: 'old' }],
    },
    getChatThreadKey: vi.fn((threadId: unknown) => `chat-thread:${threadId}`),
    invalidateThreadContentCache: vi.fn(),
    renderThreadList: vi.fn(),
    saveChatThreadIndex: vi.fn(),
    encryptedGetItem: vi.fn(async (): Promise<string | null> => null),
    encryptedSetItem: vi.fn(async () => {}),
    saveChatHistory: vi.fn(async (_options?: Parameters<typeof import('../js/chat-history.js').saveChatHistory>[0]) => true),
  };

  vi.doMock('../js/state.js', () => ({ state: deps.state }));
  vi.doMock('../js/chat-threads.js', () => ({
    getChatThreadKey: deps.getChatThreadKey,
    invalidateThreadContentCache: deps.invalidateThreadContentCache,
    renderThreadList: deps.renderThreadList,
    saveChatThreadIndex: deps.saveChatThreadIndex,
  }));
  vi.doMock('../js/crypto.js', () => ({
    encryptedGetItem: deps.encryptedGetItem,
    encryptedSetItem: deps.encryptedSetItem,
  }));
  vi.doMock('../js/chat-history.js', () => ({
    saveChatHistory: deps.saveChatHistory,
  }));
  return deps;
}

describe('chat discussion round state runtime behavior', () => {
  it('persists thread discussion metadata and renders only for the active thread', async () => {
    const deps = installRoundStateMocks();
    const mod = await import('../js/chat-discussion-round-state.js');
    const personas = [{ id: 'a' }, { id: 'b' }];

    expect(mod.isRoundThreadActive()).toBe(true);
    expect(mod.isRoundThreadActive('active-thread')).toBe(true);
    expect(mod.isRoundThreadActive('background-thread')).toBe(false);

    mod.persistDiscussionThreadState('background-thread', personas, 'default');
    expect(deps.state.chatThreads[1]).toMatchObject({
      discussionPersonas: personas,
      discussionOriginalPersonality: 'default',
    });
    expect(deps.state.chatThreads[1]!.discussionEnded).toBeUndefined();
    expect(deps.saveChatThreadIndex).toHaveBeenCalledTimes(1);

    const renderMessages = vi.fn();
    mod.renderRoundMessages('background-thread', [{ role: 'assistant' }], renderMessages);
    expect(renderMessages).not.toHaveBeenCalled();
    expect(deps.state.chatHistory).toEqual([{ role: 'user', content: 'old' }]);

    mod.renderRoundMessages('active-thread', [{ role: 'assistant', content: 'new' }], renderMessages);
    expect(deps.state.chatHistory).toEqual([{ role: 'assistant', content: 'new' }]);
    expect(renderMessages).toHaveBeenCalled();
  });

  it('saves active and background histories through the same transactional writer', async () => {
    const deps = installRoundStateMocks();
    const mod = await import('../js/chat-discussion-round-state.js');
    const active = [{ role: 'user', content: 'active' }];
    const background = [{ role: 'user', content: 'background' }, { role: 'assistant', content: 'saved' }];
    expect(await mod.saveRoundChatHistory('active-thread', active)).toBe(true);
    expect(deps.state.chatHistory).toBe(active);
    expect(deps.saveChatHistory).toHaveBeenCalledWith(expect.objectContaining({ threadId: 'active-thread', history: active, preservePersonality: true, current: expect.any(Function) }));
    expect(await mod.saveRoundChatHistory('background-thread', background)).toBe(true);
    expect(deps.state.chatHistory).toBe(active);
    expect(deps.saveChatHistory).toHaveBeenLastCalledWith(expect.objectContaining({ threadId: 'background-thread', history: background, preservePersonality: true, current: expect.any(Function) }));
    expect(deps.encryptedSetItem).not.toHaveBeenCalled();
    expect(localStorage.getItem('chat-thread:background-thread')).toBeNull();
  });

  it.each(['profile', 'history', 'thread-record'])('rejects a retired origin after %s replacement, even when the thread ID matches', async replacement => {
    const deps = installRoundStateMocks();
    const mod = await import('../js/chat-discussion-round-state.js');
    const { captureDiscussionOrigin } = await import('../js/chat-discussion-origin.js');
    const origin = captureDiscussionOrigin('active-thread');
    if (replacement === 'profile') deps.state.currentProfile = 'destination';
    if (replacement === 'history') deps.state.chatHistory = [];
    if (replacement === 'thread-record') deps.state.chatThreads = [...deps.state.chatThreads.slice(1), { id: 'active-thread', messageCount: 0 }];
    const render = vi.fn();
    const destination = deps.state.chatHistory;
    mod.renderRoundMessages('active-thread', origin.history, render, origin);
    mod.persistDiscussionThreadState('active-thread', [{ id: 'foreign' }], 'foreign', origin);
    mod.persistDiscussionPendingPersonas('active-thread', [{ id: 'foreign' }], origin);
    expect(await mod.saveRoundChatHistory('active-thread', origin.history, origin)).toBe(false);
    expect(deps.state.chatHistory).toBe(destination);
    expect(render).not.toHaveBeenCalled();
    expect(deps.saveChatHistory).not.toHaveBeenCalled();
    expect(deps.saveChatThreadIndex).not.toHaveBeenCalled();
    expect(origin.isValid()).toBe(false);
    deps.state.currentProfile = 'round-profile';
    deps.state.chatHistory = origin.history as typeof deps.state.chatHistory;
    expect(origin.isValid()).toBe(false);
  });

});

function installDiscussionTurnMocks() {
  const deps = {
    state: {
      currentProfile: 'turn-profile',
      chatThreads: [{ id: 'thread-1' }, { id: 'thread-2' }],
      currentChatPersonality: 'baseline',
      currentThreadId: 'thread-1',
      chatHistory: [],
    },
    runDiscussionRound: vi.fn(async () => ({ remainingPersonas: [] })),
    persistDiscussionThreadState: vi.fn(),
    persistDiscussionPendingPersonas: vi.fn(),
    buildDiscussionJoinMessage: vi.fn((persona: {name?: unknown; icon?: unknown}) => ({
      joined: true,
      joinName: persona.name,
      joinIcon: persona.icon,
    })),
    finishDiscussionRound: vi.fn(),
    showDiscussContinuePrompt: vi.fn(),
  };
  vi.doMock('../js/state.js', () => ({ state: deps.state }));
  vi.doMock('../js/chat-discussion-round-runner.js', () => ({
    runDiscussionRound: deps.runDiscussionRound,
  }));
  vi.doMock('../js/chat-discussion-round-state.js', () => ({
    persistDiscussionThreadState: deps.persistDiscussionThreadState,
    persistDiscussionPendingPersonas: deps.persistDiscussionPendingPersonas,
  }));
  vi.doMock('../js/chat-discussion-round-prompts.js', () => ({
    buildDiscussionJoinMessage: deps.buildDiscussionJoinMessage,
    DISCUSSION_JOIN_PROMPT: 'join prompt',
  }));
  vi.doMock('../js/chat-discussion-lifecycle.js', () => ({
    finishDiscussionRound: deps.finishDiscussionRound,
    showDiscussContinuePrompt: deps.showDiscussContinuePrompt,
  }));
  return deps;
}

describe('chat discussion turn runtime behavior', () => {
  it('runs continuations with explicit thread state and restores original personality', async () => {
    const deps = installDiscussionTurnMocks();
    const turns = await import('../js/chat-discussion-turns.js');
    const personas = [{ id: 'one' }, { id: 'two' }];

    await turns.runDiscussionContinuation(personas, 'starter', 'steer this', {
      suppressAutoMsg: true,
      threadId: 'thread-2',
    });

    expect(deps.persistDiscussionThreadState).toHaveBeenCalledWith('thread-2', personas, 'starter', expect.objectContaining({ profileId: 'turn-profile', threadId: 'thread-2' }));
    expect(deps.persistDiscussionPendingPersonas).toHaveBeenCalledWith('thread-2', [], expect.objectContaining({ profileId: 'turn-profile', threadId: 'thread-2' }));
    expect(deps.runDiscussionRound).toHaveBeenCalledWith(personas, 'steer this', {
      suppressAutoMsg: true,
      threadId: 'thread-2',
      origin: expect.objectContaining({ profileId: 'turn-profile', threadId: 'thread-2' }),
    });
    expect(deps.finishDiscussionRound).toHaveBeenCalledWith(personas, 'starter', 'thread-2', expect.objectContaining({ profileId: 'turn-profile', threadId: 'thread-2' }));
  });

  it('runs a single joined persona turn and regular full discussion rounds', async () => {
    const deps = installDiscussionTurnMocks();
    const turns = await import('../js/chat-discussion-turns.js');
    const newPersona = { id: 'reviewer', name: 'Reviewer', icon: 'R' };
    const allPersonas = [{ id: 'main', name: 'Main' }, newPersona];

    await turns.runSingleDiscussionTurn(newPersona, allPersonas);
    expect(deps.persistDiscussionThreadState).toHaveBeenCalledWith('thread-1', allPersonas, 'baseline', expect.objectContaining({ profileId: 'turn-profile', threadId: 'thread-1' }));
    expect(deps.state.chatHistory).toEqual([{ joined: true, joinName: 'Reviewer', joinIcon: 'R' }]);
    expect(deps.runDiscussionRound).toHaveBeenCalledWith([newPersona], 'join prompt', {
      hideAutoMsg: true,
      threadId: 'thread-1',
      origin: expect.objectContaining({ profileId: 'turn-profile', threadId: 'thread-1' }),
    });
    expect(deps.finishDiscussionRound).toHaveBeenCalledWith(allPersonas, 'baseline', 'thread-1', expect.objectContaining({ profileId: 'turn-profile', threadId: 'thread-1' }));

    deps.runDiscussionRound.mockClear();
    await turns.runDiscussion(allPersonas);
    expect(deps.runDiscussionRound).toHaveBeenCalledWith(allPersonas, null, {
      suppressAutoMsg: undefined,
      threadId: 'thread-1',
      origin: expect.objectContaining({ profileId: 'turn-profile', threadId: 'thread-1' }),
    });
  });
});

function installDiscussionFlowMocks({ abortController = null, pickerSelection = null, discussionState = null }: FlowOptions = {}) {
  const deps = {
    state: {
      currentThreadId: 'thread-flow',
      _discussionPersonas: [{ id: 'one' }, { id: 'two' }],
      _discussionOriginalPersonality: 'original',
    },
    getCurrentDiscussionState: vi.fn(() => discussionState),
    reopenCurrentDiscussionThread: vi.fn(),
    getChatAbortController: vi.fn(() => abortController),
    readDiscussPersonaPickerSelection: vi.fn(() => pickerSelection),
    removeDiscussContinuePrompt: vi.fn(),
    removeDiscussPersonaPicker: vi.fn(),
    showDiscussPersonaPicker: vi.fn(),
    runDiscussion: vi.fn(async () => 'discussion'),
    runDiscussionContinuation: vi.fn(async () => 'continuation'),
    runSingleDiscussionTurn: vi.fn(async () => 'single'),
  };
  vi.doMock('../js/state.js', () => ({ state: deps.state }));
  vi.doMock('../js/chat-discussion-state.js', () => ({
    getCurrentDiscussionState: deps.getCurrentDiscussionState,
    reopenCurrentDiscussionThread: deps.reopenCurrentDiscussionThread,
  }));
  vi.doMock('../js/chat-discussion-callbacks.js', () => ({
    getChatAbortController: deps.getChatAbortController,
  }));
  vi.doMock('../js/chat-discussion-ui.js', () => ({
    readDiscussPersonaPickerSelection: deps.readDiscussPersonaPickerSelection,
    removeDiscussContinuePrompt: deps.removeDiscussContinuePrompt,
    removeDiscussPersonaPicker: deps.removeDiscussPersonaPicker,
    showDiscussPersonaPicker: deps.showDiscussPersonaPicker,
  }));
  vi.doMock('../js/chat-discussion-turns.js', () => ({
    runDiscussion: deps.runDiscussion,
    runDiscussionContinuation: deps.runDiscussionContinuation,
    runSingleDiscussionTurn: deps.runSingleDiscussionTurn,
  }));
  vi.doMock('../js/chat-discussion-lifecycle.js', () => ({
    cleanupDiscussionState: vi.fn(),
    endDiscussion: vi.fn(),
    restoreDiscussionContinuePrompt: vi.fn(),
    showDiscussContinuePrompt: vi.fn(),
  }));
  return deps;
}

describe('chat discussion flow runtime behavior', () => {
  it('routes user turns through the discussion continuation helper and keeps one composer', async () => {
    const discussionState = {
      personas: [{ id: 'alpha' }, { id: 'beta' }],
      originalPersonality: 'base',
    };
    const deps = installDiscussionFlowMocks({ discussionState });
    const composer = { focus: vi.fn() };
    (globalThis.document as unknown as {getElementById: (id: string) => unknown}).getElementById = vi.fn((id: string) => id === 'chat-input' ? composer : null);
    const flow = await import('../js/chat-discussion-flow.js');

    await flow.sendDiscussionUserTurn('follow-up');
    expect(deps.removeDiscussContinuePrompt).toHaveBeenCalledTimes(1);
    expect(deps.runDiscussionContinuation).toHaveBeenCalledWith(
      discussionState.personas,
      'base',
      'follow-up',
      { suppressAutoMsg: true, threadId: 'thread-flow' },
    );

    await flow.continueDiscussion();
    expect(deps.removeDiscussContinuePrompt).toHaveBeenCalledTimes(1);
    expect(deps.runDiscussionContinuation).toHaveBeenCalledTimes(1);
    expect(composer.focus).toHaveBeenCalled();
  });

  it('does nothing while streaming', async () => {
    const blocked = installDiscussionFlowMocks({ abortController: new AbortController() });
    const flow = await import('../js/chat-discussion-flow.js');

    await flow.sendDiscussionUserTurn('ignored', { personas: [{ id: 'a' }, { id: 'b' }], originalPersonality: 'base' });
    await flow.continueDiscussion();
    await flow.startDiscussion();
    expect(blocked.runDiscussionContinuation).not.toHaveBeenCalled();
    expect(blocked.showDiscussPersonaPicker).not.toHaveBeenCalled();
  });

  it('opens the persona picker when idle', async () => {
    const idle = installDiscussionFlowMocks();
    const idleFlow = await import('../js/chat-discussion-flow.js');

    await idleFlow.startDiscussion();

    expect(idle.reopenCurrentDiscussionThread).toHaveBeenCalled();
    expect(idle.showDiscussPersonaPicker).toHaveBeenCalled();
  });

  it('lets only the newly added persona answer when starting from an existing reply', async () => {
    const selection = {
      allPersonas: [{ id: 'analyst' }, { id: 'house' }],
      newPersonas: [{ id: 'house' }],
      addingToExisting: false,
    };
    const deps = installDiscussionFlowMocks({ pickerSelection: selection });
    const flow = await import('../js/chat-discussion-flow.js');

    await expect(flow.startDiscussionFromPicker()).resolves.toBe('single');
    expect(deps.removeDiscussPersonaPicker).toHaveBeenCalled();
    expect(deps.runSingleDiscussionTurn).toHaveBeenCalledWith(selection.newPersonas[0], selection.allPersonas);
    expect(deps.runDiscussion).not.toHaveBeenCalled();
  });

  it('runs a full discussion from picker selection when no new personas are selected', async () => {
    const selection = {
      allPersonas: [{ id: 'one' }, { id: 'two' }],
      newPersonas: [],
      addingToExisting: false,
    };
    const existing = installDiscussionFlowMocks({
      pickerSelection: selection,
    });
    const flowExisting = await import('../js/chat-discussion-flow.js');

    await expect(flowExisting.startDiscussionFromPicker()).resolves.toBe('discussion');

    expect(existing.runDiscussion).toHaveBeenCalledWith(selection.allPersonas);
  });
});

function installRoundRequestMocks({ lens = true, provider = 'venice', e2ee = true } = {}) {
  const deps = {
    trackUsage: vi.fn(),
    getAIProvider: vi.fn(() => provider),
    getActiveModelId: vi.fn(() => 'model-1'),
    getActiveModelDisplay: vi.fn(() => 'Model One'),
    supportsWebSearch: vi.fn(() => true),
    isVeniceE2EEActive: vi.fn(() => e2ee),
    buildLabContext: vi.fn(() => 'base lab context'),
    buildChatLabContext: vi.fn(() => 'base lab context'),
    getContextSummary: vi.fn(() => [{ label: 'Profile', detail: 'demographics' }]),
    injectLensChunks: vi.fn(() => 'lab context with lens'),
    hasLens: vi.fn(() => lens),
    queryLensMulti: vi.fn(async () => ({ chunks: [{ id: 'chunk-1' }] })),
    getActivePersonality: vi.fn(() => ({ id: 'analyst', name: 'Analyst', icon: 'A' })),
    getCustomPersonality: vi.fn(() => ({ id: 'custom' })),
    attachLensSources: vi.fn((message: {sourcesAttached?: number}, lensResult: {chunks?: unknown[]} | null) => { message.sourcesAttached = lensResult?.chunks?.length || 0; }),
    buildChatSystemPrompt: vi.fn((parts: {labContext?: unknown; webHint?: unknown}) => `system:${parts.labContext}:${parts.webHint}`),
    buildMultiPersonaInstruction: vi.fn(() => 'multi persona'),
    buildPersonalityPrompt: vi.fn(() => 'personality prompt'),
    buildTaggedChatMessages: vi.fn(() => [{ role: 'user', content: 'tagged' }]),
    buildWebSearchHint: vi.fn(() => 'web hint'),
    getChatWebSearchEnabled: vi.fn(() => true),
    getAssistantExecutionRoute: vi.fn((): Record<string, unknown> => ({ adapter: 'direct' })),
    isPersonalAgentTarget: vi.fn(() => false),
    callCodexAgent: vi.fn(),
    callDirectChatWithTools: vi.fn(),
    getAgentModelDisplay: vi.fn((model: unknown) => `Resolved ${model}`),
    getCachedAgentModelCatalog: vi.fn(() => []),
    mergeAgentContextReceipts: vi.fn((_calls: unknown, context: Iterable<unknown>) => [...context, { label: 'Tools', detail: 'getbased context read' }]),
  };

  vi.doMock('../js/chat-system-prompt.js', () => ({ CHAT_SYSTEM_PROMPT: 'base system' }));
  vi.doMock('../js/schema.js', () => ({ trackUsage: deps.trackUsage }));
  vi.doMock('../js/api.js', () => ({
    getAIProvider: deps.getAIProvider,
    getActiveModelId: deps.getActiveModelId,
    getActiveModelDisplay: deps.getActiveModelDisplay,
    supportsWebSearch: deps.supportsWebSearch,
    isVeniceE2EEActive: deps.isVeniceE2EEActive,
    isPpqPrivateModeActive: vi.fn(() => false),
    isRoutstrPrivateModeActive: vi.fn(() => false),
  }));
  vi.doMock('../js/lab-context.js', () => ({
    buildLabContext: deps.buildLabContext,
    getContextSummary: deps.getContextSummary,
  }));
  vi.doMock('../js/lab-context-output.js', () => ({ injectLensChunks: deps.injectLensChunks }));
  vi.doMock('../js/lens.js', () => ({
    hasLens: deps.hasLens,
    canQueryLens: deps.hasLens,
    queryLensMulti: deps.queryLensMulti,
  }));
  vi.doMock('../js/chat-personalities.js', () => ({
    getActivePersonality: deps.getActivePersonality,
    getCustomPersonality: deps.getCustomPersonality,
  }));
  vi.doMock('../js/chat-prompt-context.js', () => ({
    attachLensSources: deps.attachLensSources,
    buildChatLabContext: deps.buildChatLabContext,
    buildChatSystemPrompt: deps.buildChatSystemPrompt,
    buildMultiPersonaInstruction: deps.buildMultiPersonaInstruction,
    buildPersonalityPrompt: deps.buildPersonalityPrompt,
    buildTaggedChatMessages: deps.buildTaggedChatMessages,
    buildWebSearchHint: deps.buildWebSearchHint,
  }));
  vi.doMock('../js/chat-context-summary.js', () => ({ getContextSummary: deps.getContextSummary }));
  vi.doMock('../js/chat-panel.js', () => ({ getChatWebSearchEnabled: deps.getChatWebSearchEnabled }));
  vi.doMock('../js/ai-execution-routing.js', () => ({ getAssistantExecutionRoute: deps.getAssistantExecutionRoute }));
  vi.doMock('../js/agent-chat-context.js', () => ({ isPersonalAgentTarget: deps.isPersonalAgentTarget }));
  vi.doMock('../js/agent-chat-backend.js', () => ({ callCodexAgent: deps.callCodexAgent }));
  vi.doMock('../js/chat-continuation.js', () => ({ CHAT_RESPONSE_MAX_TOKENS: 8192 }));
  vi.doMock('../js/direct-chat-tools.js', () => ({ callDirectChatWithTools: deps.callDirectChatWithTools }));
  vi.doMock('../js/agent-model-catalog.js', () => ({
    getAgentModelDisplay: deps.getAgentModelDisplay,
    getCachedAgentModelCatalog: deps.getCachedAgentModelCatalog,
  }));
  vi.doMock('../js/agent-tool-runtime.js', () => ({ mergeAgentContextReceipts: deps.mergeAgentContextReceipts }));
  return deps;
}

describe('chat discussion round request runtime behavior', () => {
  it('builds persona-aware discussion API requests with lens and web-search context', async () => {
    const deps = installRoundRequestMocks();
    const mod = await import('../js/chat-discussion-round-request.js');
    const signal = new AbortController().signal;
    const roundHistory = [{ role: 'assistant', personalityName: 'Other' }];

    const request = await mod.buildDiscussionRoundRequest({ msgText: 'compare markers', roundHistory, signal });

    expect(deps.queryLensMulti).toHaveBeenCalledWith('compare markers', { signal });
    expect(deps.injectLensChunks).toHaveBeenCalledWith('base lab context', { chunks: [{ id: 'chunk-1' }] });
    expect(deps.getContextSummary).toHaveBeenCalledWith('lab context with lens');
    expect(deps.buildWebSearchHint).toHaveBeenCalledWith({
      isE2EE: true,
      webSearchEnabled: true,
      webSearchSupported: true,
    });
    expect(deps.buildChatSystemPrompt).toHaveBeenCalledWith(expect.objectContaining({
      basePrompt: 'base system',
      labContext: 'lab context with lens',
      personalityPrompt: 'personality prompt',
      multiPersonaInstruction: 'multi persona',
      webHint: 'web hint',
    }));
    expect(deps.buildTaggedChatMessages).toHaveBeenCalledWith(roundHistory, 'Analyst');
    expect(request).toMatchObject({
      apiMessages: [{ role: 'user', content: 'tagged' }],
      context: [{ label: 'Profile', detail: 'demographics' }],
      e2ee: true,
      modelDisplay: 'Model One',
      modelId: 'model-1',
      personality: { id: 'analyst', name: 'Analyst', icon: 'A' },
      provider: 'venice',
      systemPrompt: 'system:lab context with lens:web hint',
      webSearch: true,
    });
  });

  it('captures persona, history and selected request settings before a delayed knowledge lookup', async () => {
    const deps = installRoundRequestMocks();
    let finishLookup!: (result: { chunks: { id: string }[] }) => void;
    deps.queryLensMulti.mockImplementation(() => new Promise(resolve => { finishLookup = resolve; }));
    const mod = await import('../js/chat-discussion-round-request.js');
    const history = [{ role: 'user', content: 'accepted question' }];
    const acceptedPersona = deps.getActivePersonality();
    deps.getActivePersonality.mockReturnValue(acceptedPersona);
    const pending = mod.buildDiscussionRoundRequest({ msgText: 'accepted question', roundHistory: history });

    expect(deps.buildPersonalityPrompt).toHaveBeenCalledWith(acceptedPersona, { id: 'custom' });
    expect(deps.buildTaggedChatMessages).toHaveBeenCalledWith(history, 'Analyst');
    acceptedPersona.name = 'Changed persona';
    deps.getAIProvider.mockReturnValue('ollama');
    deps.getActiveModelId.mockReturnValue('different-model');
    deps.getActiveModelDisplay.mockReturnValue('Different Model');
    deps.isVeniceE2EEActive.mockReturnValue(false);
    deps.getChatWebSearchEnabled.mockReturnValue(false);
    deps.getAssistantExecutionRoute.mockReturnValue({ adapter: 'codex', provider: 'grok', target: 'remote' });
    history.push({ role: 'user', content: 'later question' });
    finishLookup({ chunks: [{ id: 'accepted-source' }] });

    const request = await pending;
    expect(request).toMatchObject({
      personality: { id: 'analyst', name: 'Analyst', icon: 'A' },
      provider: 'venice', modelId: 'model-1', modelDisplay: 'Model One',
      e2ee: true, webSearch: true, useCodexAgent: false,
      apiMessages: [{ role: 'user', content: 'tagged' }],
    });
    expect(deps.buildTaggedChatMessages).toHaveBeenCalledTimes(1);
    expect(deps.getAIProvider).toHaveBeenCalledTimes(1);
  });

  it('rejects cancellation before lookup and after a lookup that ignores its signal', async () => {
    const deps = installRoundRequestMocks();
    const mod = await import('../js/chat-discussion-round-request.js');
    const early = new AbortController();
    early.abort();
    await expect(mod.buildDiscussionRoundRequest({ msgText: 'early', roundHistory: [], signal: early.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(deps.queryLensMulti).not.toHaveBeenCalled();

    let finishLookup!: (result: { chunks: { id: string }[] }) => void;
    deps.queryLensMulti.mockImplementation(() => new Promise(resolve => { finishLookup = resolve; }));
    const controller = new AbortController();
    const pending = mod.buildDiscussionRoundRequest({ msgText: 'pending', roundHistory: [], signal: controller.signal });
    controller.abort();
    finishLookup({ chunks: [{ id: 'late-source' }] });
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(deps.injectLensChunks).not.toHaveBeenCalled();
    expect(deps.callDirectChatWithTools).not.toHaveBeenCalled();
    expect(deps.callCodexAgent).not.toHaveBeenCalled();
  });

  it('passes the accepted direct model and rejects late responses after cancellation', async () => {
    const deps = installRoundRequestMocks({ lens: false });
    const mod = await import('../js/chat-discussion-round-request.js');
    const request = await mod.buildDiscussionRoundRequest({ msgText: 'question', roundHistory: [] });
    const controller = new AbortController();
    let finishReply!: (result: unknown) => void;
    deps.callDirectChatWithTools.mockImplementation(() => new Promise(resolve => { finishReply = resolve; }));
    const pending = mod.callDiscussionRoundAssistant({ request, profileId: 'accepted-profile', signal: controller.signal });
    expect(deps.callDirectChatWithTools).toHaveBeenCalledWith(expect.objectContaining({ provider: 'venice', modelOverride: 'model-1' }));
    controller.abort();
    finishReply({ text: 'late reply', finishReason: 'stop' });
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });

    await expect(mod.callDiscussionRoundAssistant({ request, profileId: 'accepted-profile', signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(deps.callDirectChatWithTools).toHaveBeenCalledTimes(1);
  });

  it('does not dispatch a captured CLI turn through a newly selected agent or model', async () => {
    const deps = installRoundRequestMocks({ lens: false });
    const acceptedRoute = { adapter: 'codex', provider: 'grok', target: 'local', model: 'grok-default' };
    deps.getAssistantExecutionRoute.mockReturnValue(acceptedRoute);
    const mod = await import('../js/chat-discussion-round-request.js');
    const request = await mod.buildDiscussionRoundRequest({ msgText: 'question', roundHistory: [] });
    for (const changedRoute of [
      { ...acceptedRoute, provider: 'codex' },
      { ...acceptedRoute, target: 'remote' },
      { ...acceptedRoute, model: 'different-model' },
      { adapter: 'direct' },
    ]) {
      deps.getAssistantExecutionRoute.mockReturnValue(changedRoute);
      await expect(mod.callDiscussionRoundAssistant({ request, profileId: 'accepted-profile' })).rejects.toThrow('CLI agent selection changed');
    }
    expect(deps.callCodexAgent).not.toHaveBeenCalled();
  });

  it('does not replace CLI session metadata with a cancelled late response', async () => {
    const deps = installRoundRequestMocks({ lens: false });
    deps.getAssistantExecutionRoute.mockReturnValue({ adapter: 'codex', provider: 'grok', target: 'local', model: 'grok-default' });
    const mod = await import('../js/chat-discussion-round-request.js');
    const request = await mod.buildDiscussionRoundRequest({ msgText: 'question', roundHistory: [] });
    const thread = { agentThreadId: 'accepted-session', chatBackend: 'codex', agentModel: 'grok-default' };
    const controller = new AbortController();
    let finishReply!: (result: unknown) => void;
    deps.callCodexAgent.mockImplementation(() => new Promise(resolve => { finishReply = resolve; }));
    const pending = mod.callDiscussionRoundAssistant({ request, thread, profileId: 'accepted-profile', signal: controller.signal });
    controller.abort();
    finishReply({ text: 'late reply', threadId: 'wrong-session', model: 'different-model' });
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(thread).toEqual({ agentThreadId: 'accepted-session', chatBackend: 'codex', agentModel: 'grok-default' });
    expect(request.modelId).toBe('grok-default');
    expect(deps.mergeAgentContextReceipts).not.toHaveBeenCalled();
  });

  it('builds assistant messages with truncation, search, E2EE, and lens metadata', async () => {
    const deps = installRoundRequestMocks();
    const mod = await import('../js/chat-discussion-round-request.js');
    const message = (mod.buildDiscussionAssistantMessage as unknown as (input: {fullText: string; request: {e2ee: boolean; context: unknown[]; lensResult: {chunks: {id: string}[]}; modelDisplay: string; modelId: string; personality: {name: string; icon: string}; provider: string; webSearch: boolean}; aiResult: {finishReason: string}; responseTruncated: boolean; attestation: unknown}) => ReturnType<typeof mod.buildDiscussionAssistantMessage>)({
      fullText: 'analysis',
      request: {
        e2ee: true,
        context: [{ label: 'Genome', detail: 'APOE' }],
        lensResult: { chunks: [{ id: 'chunk-1' }] },
        modelDisplay: 'Model One',
        modelId: 'model-1',
        personality: { name: 'Analyst', icon: 'A' },
        provider: 'venice',
        webSearch: true,
      },
      aiResult: { finishReason: 'max_tokens' },
      responseTruncated: true,
      attestation: { verified: true },
    });

    expect(message).toMatchObject({
      role: 'assistant',
      content: 'analysis',
      context: [{ label: 'Genome', detail: 'APOE' }],
      personalityName: 'Analyst',
      personalityIcon: 'A',
      provider: 'venice',
      modelId: 'model-1',
      modelDisplay: 'Model One',
      truncated: true,
      finishReason: 'max_tokens',
      webSearch: true,
      e2ee: true,
      attestation: { verified: true },
      sourcesAttached: 1,
    });

    (mod.trackDiscussionUsage as (request: {provider: string; modelId: string}, usage: Parameters<typeof mod.trackDiscussionUsage>[1]) => void)({ provider: 'venice', modelId: 'model-1' }, {});
    expect(deps.trackUsage).not.toHaveBeenCalled();
    (mod.trackDiscussionUsage as (request: {provider: string; modelId: string}, usage: Parameters<typeof mod.trackDiscussionUsage>[1]) => void)({ provider: 'venice', modelId: 'model-1' }, { inputTokens: 2, outputTokens: 5 });
    expect(deps.trackUsage).toHaveBeenCalledWith('venice', 'model-1', 2, 5);
  });

  it('keeps discussion rounds on the selected CLI agent with tools and session continuity', async () => {
    const deps = installRoundRequestMocks({ lens: false, provider: 'ollama', e2ee: false });
    deps.getAssistantExecutionRoute.mockReturnValue({
      adapter: 'codex', provider: 'grok', target: 'local',
      model: 'grok-default', modelDisplay: 'Grok default', providerDisplay: 'Grok Build',
    });
    deps.callCodexAgent.mockResolvedValue({
      text: 'CLI discussion response', threadId: 'signed-thread', model: 'grok-4',
      toolCalls: [{ name: 'get_profile_context' }], webSearches: [{ query: 'study' }],
      drafts: [{ id: 'draft-1', kind: 'note' }], usage: { inputTokens: 4, outputTokens: 8 },
    });
    const mod = await import('../js/chat-discussion-round-request.js');
    const signal = new AbortController().signal;
    const request = await mod.buildDiscussionRoundRequest({
      msgText: 'compare markers',
      roundHistory: [{ role: 'user', content: 'compare markers' }],
      signal,
    });
    const thread = {
      id: 'thread-1', agentThreadId: 'existing-thread', chatBackend: 'codex',
      agentModel: 'grok-default', agentProvider: 'grok', agentTarget: 'local',
    };
    const result = await mod.callDiscussionRoundAssistant({
      request, thread, profileId: 'profile-1', signal, onStream: () => {},
    });
    const message = mod.buildDiscussionAssistantMessage({
      fullText: result.text, request, aiResult: result, responseTruncated: false, attestation: null,
    });

    expect(request).toMatchObject({
      useCodexAgent: true,
      provider: 'codex-agent',
      agentId: 'grok',
      target: 'local',
      modelId: 'grok-4',
      modelDisplay: 'Resolved grok-4',
      webSearch: true,
    });
    expect(deps.callCodexAgent).toHaveBeenCalledWith(expect.objectContaining({
      prompt: 'compare markers',
      profileId: 'profile-1',
      target: 'local',
      threadId: 'existing-thread',
      signal,
    }));
    expect(thread).toMatchObject({
      agentThreadId: 'signed-thread', chatBackend: 'codex', agentModel: 'grok-4',
      agentProvider: 'grok', agentTarget: 'local',
    });
    expect(message).toMatchObject({
      provider: 'codex-agent', agentId: 'grok', modelId: 'grok-4',
      webSearch: true, agentDrafts: [{ id: 'draft-1', kind: 'note' }],
    });
    expect(message.context.at(-1)).toEqual({ label: 'Tools', detail: 'getbased context read' });
    deps.trackUsage.mockClear();
    mod.trackDiscussionUsage(request, result.usage);
    expect(deps.trackUsage).not.toHaveBeenCalled();
  });
});

function installMarkerPromptMocks() {
  const state: MarkerStateFixture = {
    currentProfile: 'profile-test', importedData: { entries: [], supplements: [] }, selectedCorrelationSupplements: [], correlationView: {},
    currentThreadId: 'thread-marker',
    chatThreads: [{ id: 'thread-marker' }],
    chatHistory: [],
    markerRegistry: {},
    selectedCorrelationMarkers: [],
  };
  const deps = {
    state,
    formatValue: vi.fn((value: unknown) => `v${value}`),
    getStatus: vi.fn(() => 'optimal'),
    getActiveData: vi.fn(),
    getEffectiveRange: vi.fn(() => ({ min: 1, max: 5 })),
    getEffectiveRangeForDate: vi.fn(() => ({ min: 10, max: 20 })),
    getEffectiveRangeLabelForDate: vi.fn(() => 'Luteal range'),
    getLatestValueIndex: vi.fn((values: unknown[]) => values.length - 1),
    openChatPanel: vi.fn<(message: string) => Promise<void>>(async () => {}),
    createNewThread: vi.fn(() => { state.currentThreadId = 'thread-new'; }),
    ensureActiveThread: vi.fn(),
    loadChatThreads: vi.fn(),
    renameThread: vi.fn(),
    loadChatHistory: vi.fn(async () => {}),
    saveChatHistory: vi.fn(async () => {}),
  };
  vi.doMock('../js/state.js', () => ({ state: deps.state }));
  vi.doMock('../js/utils.js', () => ({
    formatValue: deps.formatValue,
    getStatus: deps.getStatus,
    showNotification: vi.fn(),
  }));
  vi.doMock('../js/data.js', () => ({ getActiveData: deps.getActiveData }));
  vi.doMock('../js/marker-analysis.js', () => ({
    getEffectiveRange: deps.getEffectiveRange,
    getEffectiveRangeForDate: deps.getEffectiveRangeForDate,
    getEffectiveRangeLabelForDate: deps.getEffectiveRangeLabelForDate,
    getLatestValueIndex: deps.getLatestValueIndex,
  }));
  vi.doMock('../js/chat-panel.js', () => ({ openChatPanel: deps.openChatPanel }));
  vi.doMock('../js/chat-threads.js', () => ({
    createNewThread: deps.createNewThread,
    ensureActiveThread: deps.ensureActiveThread,
    loadChatThreads: deps.loadChatThreads,
    renameThread: deps.renameThread,
  }));
  vi.doMock('../js/chat-history.js', () => ({
    loadChatHistory: deps.loadChatHistory,
    saveChatHistory: deps.saveChatHistory,
  }));
  vi.doMock('../js/lab-context-disclosure.js', () => ({
    createLabContextDisclosure: () => ({
      project: <T,>(value: T) => value,
      entries: <T,>(rows: T) => rows,
    }),
  }));
  return deps;
}

describe('chat marker prompt runtime behavior', () => {
  it('opens a marker-specific prompt with trends, phase ranges, and current status', async () => {
    const deps = installMarkerPromptMocks();
    deps.state.chatHistory = [{ role: 'user', content: 'existing' }];
    deps.state.markerRegistry.ferritin = {
      name: 'Ferritin',
      unit: 'ng/mL',
      values: [100, null, 150],
      refMin: 30,
      refMax: 200,
      optimalMin: 70,
      optimalMax: 120,
      phaseLabels: ['follicular', null, 'luteal'],
      phaseRefRanges: [{ min: 20, max: 100 }, null, { min: 40, max: 160 }],
    };
    deps.getActiveData.mockReturnValue({ dates: ['2026-01-01', '2026-02-01', '2026-03-01'] });
    const closeModal = vi.fn();
    const chatRuntime = await import('../js/chat-runtime.js');
    const previousChatRuntime = chatRuntime.configureChatRuntimeCallbacks({ closeModal });
    const mod = await import('../js/chat-marker-prompts.js');

    mod.askAIAboutMarker('ferritin');

    await vi.waitFor(() => expect(deps.openChatPanel).toHaveBeenCalled());
    expect(closeModal).toHaveBeenCalled();
    expect(deps.loadChatThreads).toHaveBeenCalled();
    expect(deps.ensureActiveThread).toHaveBeenCalled();
    expect(deps.saveChatHistory).toHaveBeenCalled();
    expect(deps.createNewThread).toHaveBeenCalled();
    expect(deps.renameThread).toHaveBeenCalledWith('thread-new', 'Ferritin');
    const prompt = deps.openChatPanel.mock.calls[0]![0];
    expect(prompt).toContain('Tell me about my Ferritin results.');
    expect(prompt).toContain('2026-01-01: v100 ng/mL (follicular phase, predicted; ref v20–v100)');
    expect(prompt).toContain('2026-03-01: v150 ng/mL (luteal phase, predicted; ref v40–v160)');
    expect(prompt).toContain('Luteal range: 10–20 ng/mL');
    expect(prompt).toContain('Optimal range: 70–120');
    expect(prompt).toContain('Current status: optimal');
    expect(prompt).toContain('Trend: up 50% from previous.');
    expect(prompt).toContain('phase-specific for the menstrual cycle');
    expect(prompt).toContain('What matters most, what does this mean, and should I be concerned?');
    expect(prompt).toContain('Lead with the main takeaway and keep range comparisons brief');
    expect(prompt).toContain('unless a different threshold changes the interpretation');
    chatRuntime.configureChatRuntimeCallbacks(previousChatRuntime);
  });

  it('opens a correlation prompt for selected markers and ignores missing markers', async () => {
    const deps = installMarkerPromptMocks();
    deps.state.selectedCorrelationMarkers = ['met.glucose', 'horm.cortisol', 'missing.marker'];
    deps.getActiveData.mockReturnValue({
      dates: ['2026-01-01', '2026-02-01'],
      categories: {
        met: {
          markers: {
            glucose: {
              name: 'Glucose',
              unit: 'mg/dL',
              values: [88, 92],
              refMin: 70,
              refMax: 99,
              optimalMin: 80,
              optimalMax: 90,
            },
          },
        },
        horm: {
          markers: {
            cortisol: {
              name: 'Cortisol',
              unit: 'ug/dL',
              values: [12, null],
              refMin: 5,
              refMax: 25,
            },
          },
        },
      },
    });
    const mod = await import('../js/chat-marker-prompts.js');

    mod.askAIAboutCorrelations();

    await vi.waitFor(() => expect(deps.openChatPanel).toHaveBeenCalled());
    expect(deps.renameThread).toHaveBeenCalledWith('thread-marker', 'Biomarker and dose exploration');
    const prompt = deps.openChatPanel.mock.calls[0]![0];
    const payload = (JSON.parse as (text: string) => {markers: {name: unknown; rows: {value: unknown}[]}[]; markerPairs: {n: unknown}[]; lagDays: unknown})(prompt!.slice(prompt!.indexOf('{')));
    expect(payload.markers.map(m => m.name)).toEqual(['Glucose', 'Cortisol']);
    expect(payload.markers[0]!.rows.map(r => r.value)).toEqual([88, 92]);
    expect(payload.markerPairs[0]!.n).toBe(1);
    expect(payload.lagDays).toBe(0);
    expect(prompt).toContain('Do not infer adherence, daily intake or causality');
    expect(prompt).not.toContain('missing.marker');
  });

  it.each(['supplements-meds', 'lab-markers'])('blocks correlation AI when %s is disabled', async source => {
    const deps = installMarkerPromptMocks();
    deps.state.selectedCorrelationMarkers = ['test.a'];
    deps.state.selectedCorrelationSupplements = ['treatment'];
    deps.state.importedData.contextSourceSettings = { [source]: false };
    await (await import('../js/chat-marker-prompts.js')).askAIAboutCorrelations();
    expect(deps.getActiveData).not.toHaveBeenCalled();
    expect(deps.openChatPanel).not.toHaveBeenCalled();
  });

  it('rechecks captured treatment permission after async chat preparation', async () => {
    const deps = installMarkerPromptMocks();
    deps.state.selectedCorrelationMarkers = ['test.a'];
    deps.state.selectedCorrelationSupplements = ['treatment'];
    deps.state.importedData.supplements = [{ id: 'treatment', name: 'Private therapy', periods: [{ start: '2026-01-01', end: null, dose: '500 mg', schedule: { mode: 'daily' } }] }];
    deps.getActiveData.mockReturnValue({ dates: ['2026-02-01'], categories: { test: { markers: { a: { name: 'A', unit: 'mg', values: [1] } } } } });
    deps.loadChatThreads.mockImplementation(async () => { deps.state.importedData.contextSourceSettings = { 'supplements-meds': false }; deps.state.selectedCorrelationSupplements = []; });
    await (await import('../js/chat-marker-prompts.js')).askAIAboutCorrelations();
    await vi.waitFor(() => expect(deps.loadChatThreads).toHaveBeenCalled());
    expect(deps.openChatPanel).not.toHaveBeenCalled();
  });

  it.each(['loadChatHistory', 'saveChatHistory'] as const)('does not create a thread when permission changes during %s', async operation => {
    const deps = installMarkerPromptMocks();
    deps.state.selectedCorrelationMarkers = ['test.a', 'test.b'];
    deps.state.chatHistory = [{ role: 'user', content: 'Existing conversation' }];
    deps.getActiveData.mockReturnValue({ dates: ['2026-02-01'], categories: { test: { markers: {
      a: { name: 'A', unit: 'mg', values: [1] }, b: { name: 'B', unit: 'mg', values: [2] },
    } } } });
    deps[operation].mockImplementation(async () => { deps.state.importedData.contextSourceSettings = { 'lab-markers': false }; });
    await (await import('../js/chat-marker-prompts.js')).askAIAboutCorrelations();
    await vi.waitFor(() => expect(deps[operation]).toHaveBeenCalled());
    expect(deps.createNewThread).not.toHaveBeenCalled();
    expect(deps.renameThread).not.toHaveBeenCalled();
    expect(deps.openChatPanel).not.toHaveBeenCalled();
    expect(deps.state.currentThreadId).toBe('thread-marker');
  });

  it('does not carry a prepared correlation prompt into a different profile', async () => {
    const deps = installMarkerPromptMocks();
    deps.state.selectedCorrelationMarkers = ['test.a', 'test.b'];
    deps.getActiveData.mockReturnValue({ dates: ['2026-01-01'], categories: { test: { markers: { a: { name: 'A', unit: 'mg', values: [1] }, b: { name: 'B', unit: 'mg', values: [2] } } } } });
    deps.loadChatThreads.mockImplementation(async () => { deps.state.currentProfile = 'other'; });
    const mod = await import('../js/chat-marker-prompts.js');
    await mod.askAIAboutCorrelations();
    await vi.waitFor(() => expect(deps.loadChatThreads).toHaveBeenCalled());
    expect(deps.openChatPanel).not.toHaveBeenCalled();
    expect(deps.renameThread).not.toHaveBeenCalled();
  });

  it('does not open prompt panels for unknown markers or too few selected correlations', async () => {
    const deps = installMarkerPromptMocks();
    const mod = await import('../js/chat-marker-prompts.js');

    mod.askAIAboutMarker('missing');
    mod.askAIAboutCorrelations();

    await vi.waitFor(() => {
      expect(deps.openChatPanel).not.toHaveBeenCalled();
    });
  });
});
