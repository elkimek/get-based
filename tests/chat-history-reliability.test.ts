// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), index: vi.fn(), render: vi.fn(), list: vi.fn(), notify: vi.fn(), confirm: vi.fn() }));
vi.mock('../js/crypto.js', async original => ({ ...await original<typeof import('../js/crypto.js')>(), encryptedGetItem: m.get, encryptedSetItem: m.set }));
vi.mock('../js/data.js', () => ({ saveImportedData: vi.fn() }));
vi.mock('../js/data-merge.js', () => ({ deleteImportedArrayItems: vi.fn() }));
vi.mock('../js/utils.js', async original => ({ ...await original<typeof import('../js/utils.js')>(), showConfirmDialog: m.confirm, showNotification: m.notify }));
vi.mock('../js/chat-threads.js', async () => {
  const { state } = await import('../js/state.js');
  return { getChatThreadKey: (id: unknown) => `${state.currentProfile}:${id}`, invalidateThreadContentCache: vi.fn(), renderThreadList: m.list, saveChatThreadIndex: m.index };
});
vi.mock('../js/chat-summaries.js', () => ({ renderSavedSummaries: vi.fn() }));
vi.mock('../js/chat-personalities.js', () => ({ getActivePersonality: () => ({ name: 'Helper', icon: 'H' }), updateChatHeaderTitle: vi.fn() }));
vi.mock('../js/chat-runtime.js', () => ({ renderChatMessagesRuntime: m.render, stopChatGenerationRuntime: vi.fn(), updateDiscussButtonRuntime: vi.fn() }));
import { state } from '../js/state.js';
import { saveRoundChatHistory } from '../js/chat-discussion-round-state.js';
import { loadChatHistory, saveChatHistory, canSaveChatHistory, clearChatHistory } from '../js/chat-history.js';
function deferred() { let resolve: ((value?: unknown) => void) | undefined, reject: ((reason?: unknown) => void) | undefined; const promise = new Promise<unknown>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
let counter = 0;
beforeEach(() => {
  vi.clearAllMocks(); localStorage.clear();
  state.currentProfile = `profile-${++counter}`; state.currentThreadId = 'thread';
  state.chatHistory = [{ role: 'user', content: 'Hello' }];
  (state as { chatThreads: unknown }).chatThreads = [{ id: 'thread', name: 'Chat', messageCount: 1, updatedAt: 'old', messagesUpdatedAt: 'old' }];
  (state as { importedData: unknown }).importedData = {}; state.currentChatPersonality = 'default';
  m.get.mockResolvedValue('[]'); m.set.mockResolvedValue(undefined); m.index.mockResolvedValue(true); m.confirm.mockResolvedValue(true);
});
it('returns false without writing when no conversation is selected', async () => {
  state.currentThreadId = null; expect(await saveChatHistory()).toBe(false); expect(m.set).not.toHaveBeenCalled();
});
it('refuses a save whose caller has already lost the conversation', async () => {
  expect(await saveChatHistory({ current: () => false })).toBe(false);
  expect(m.set).not.toHaveBeenCalled(); expect(m.index).not.toHaveBeenCalled();
});
it('does not replace live history that cannot be serialized for the ownership check', async () => {
  const history = state.chatHistory;
  Object.defineProperty(history, 'toJSON', { value: () => { throw new Error('unreadable history'); } });
  localStorage.setItem(`${state.currentProfile}:thread`, 'stored');
  m.get.mockResolvedValue('[{"role":"user","content":"Older saved message"}]');
  expect(await loadChatHistory()).toBe(false);
  expect(state.chatHistory).toBe(history); expect(m.render).not.toHaveBeenCalled();
});
it('reports index write failure after persisting messages', async () => {
  m.index.mockResolvedValue(false); expect(await saveChatHistory()).toBe(false); expect(m.set).toHaveBeenCalledOnce();
});
it('indexes only the message snapshot actually persisted', async () => {
  const gate = deferred(); m.set.mockReturnValueOnce(gate.promise);
  const saving = saveChatHistory(); await vi.waitFor(() => expect(m.set).toHaveBeenCalled());
  state.chatHistory.push({ role: 'assistant', content: 'Later' }); gate.resolve!(); await saving;
  expect(JSON.parse(m.set.mock.calls[0]![1])).toHaveLength(1); expect(state.chatThreads[0]!.messageCount).toBe(1);
});
it.each(['profile', 'thread', 'history'])('does not update destination metadata after a %s change during writing', async scope => {
  const gate = deferred(); m.set.mockReturnValueOnce(gate.promise); const key = `${state.currentProfile}:thread`;
  const saving = saveChatHistory(); await vi.waitFor(() => expect(m.set).toHaveBeenCalled());
  if (scope === 'profile') state.currentProfile = 'destination';
  if (scope === 'thread') state.currentThreadId = 'destination';
  if (scope === 'history') state.chatHistory = [];
  gate.resolve!(); expect(await saving).toBe(false); expect(m.set.mock.calls[0]![0]).toBe(key); expect(m.index).not.toHaveBeenCalled();
});
it.each(['profile', 'thread'])('does not render a different %s after index persistence', async scope => {
  const gate = deferred(); m.index.mockReturnValueOnce(gate.promise);
  const saving = saveChatHistory(); await vi.waitFor(() => expect(m.index).toHaveBeenCalled());
  if (scope === 'profile') state.currentProfile = 'destination'; else state.currentThreadId = 'destination';
  gate.resolve!(true); expect(await saving).toBe(false); expect(m.list).not.toHaveBeenCalled();
});
it.each(['bad JSON', '{}', 'null'])('blocks overwriting unreadable history: %s', async raw => {
  const key = `${state.currentProfile}:thread`; localStorage.setItem(key, 'stored'); m.get.mockResolvedValue(raw);
  expect(await loadChatHistory()).toBe(false); expect(canSaveChatHistory()).toBe(false); expect(await saveChatHistory()).toBe(false);
  expect(m.set).not.toHaveBeenCalled(); expect(m.notify).toHaveBeenCalledOnce();
});
it('blocks a missing history that still has indexed messages', async () => {
  expect(await loadChatHistory()).toBe(false); expect(await saveChatHistory()).toBe(false); expect(m.set).not.toHaveBeenCalled();
});
it('unblocks writes after a successful reload', async () => {
  const key = `${state.currentProfile}:thread`; localStorage.setItem(key, 'stored'); m.get.mockRejectedValueOnce(new Error('locked'));
  expect(await loadChatHistory()).toBe(false); m.get.mockResolvedValue('[{"role":"user","content":"Recovered"}]');
  expect(await loadChatHistory()).toBe(true); expect(canSaveChatHistory()).toBe(true); expect(state.chatHistory[0]!.content).toBe('Recovered');
});
it('keeps an unchanged live history for a pull that lands during a reply', async () => {
  const key = `${state.currentProfile}:thread`, live = state.chatHistory; localStorage.setItem(key, 'stored');
  m.get.mockResolvedValue(JSON.stringify(live));
  expect(await loadChatHistory({ keepUnchangedLive: true })).toBe(true);
  expect(state.chatHistory).toBe(live); expect(m.render).not.toHaveBeenCalled();
  expect(await loadChatHistory()).toBe(true); expect(state.chatHistory).not.toBe(live); expect(state.chatHistory[0]!.content).toBe('Hello');
});
it('still replaces the live history during a reply when another device changed the thread', async () => {
  const key = `${state.currentProfile}:thread`, live = state.chatHistory; localStorage.setItem(key, 'stored');
  m.get.mockResolvedValue('[{"role":"user","content":"Edited elsewhere"}]');
  expect(await loadChatHistory({ keepUnchangedLive: true })).toBe(true);
  expect(state.chatHistory).not.toBe(live); expect(state.chatHistory[0]!.content).toBe('Edited elsewhere'); expect(m.render).toHaveBeenCalledOnce();
  m.get.mockResolvedValue('[]');
  expect(await loadChatHistory({ keepUnchangedLive: true })).toBe(true); expect(state.chatHistory).toEqual([]);
});
it.each(['resolve', 'reject'])('ignores a stale history load that later %ss', async outcome => {
  const key = `${state.currentProfile}:thread`; localStorage.setItem(key, 'stored'); const gate = deferred(); m.get.mockReturnValueOnce(gate.promise);
  const loading = loadChatHistory(); state.currentThreadId = 'other'; const destination = [{ role: 'user', content: 'Destination' }]; state.chatHistory = destination;
  if (outcome === 'resolve') gate.resolve!('[{"role":"user","content":"Old"}]'); else gate.reject!(new Error('old failure'));
  expect(await loading).toBe(false); expect(state.chatHistory).toBe(destination); expect(m.render).not.toHaveBeenCalled(); expect(m.notify).not.toHaveBeenCalled();
});
it('does not clear a conversation after navigating during confirmation', async () => {
  const gate = deferred(); m.confirm.mockReturnValueOnce(gate.promise); const clearing = clearChatHistory();
  state.currentThreadId = 'other'; gate.resolve!(true); expect(await clearing).toBe(false); expect(m.index).not.toHaveBeenCalled();
});
it('rolls back a clear when the index cannot be saved', async () => {
  const history = state.chatHistory; const thread = { ...state.chatThreads[0]! }; m.index.mockResolvedValue(false);
  expect(await clearChatHistory()).toBe(false); expect(state.chatHistory).toBe(history); expect(state.chatThreads[0]!).toEqual(thread);
});
it('serializes overlapping writes so an older encryption result cannot overwrite newer messages', async () => {
  const gate = deferred(); let durable = '';
  m.set.mockImplementationOnce(async (_key, value) => { await gate.promise; durable = value; })
    .mockImplementation(async (_key, value) => { durable = value; });
  const first = saveChatHistory(); await vi.waitFor(() => expect(m.set).toHaveBeenCalledOnce());
  state.chatHistory.push({ role: 'assistant', content: 'New reply' }); const second = saveChatHistory();
  await Promise.resolve(); await Promise.resolve();
  expect(m.set).toHaveBeenCalledOnce(); gate.resolve!(); await Promise.all([first, second]);
  expect(JSON.parse(durable)).toHaveLength(2); expect(state.chatThreads[0]!.messageCount).toBe(2);
});
it.each(['read', 'write', 'index'])('reports a %s exception as a failed save and allows a later retry', async phase => {
  const dependency = phase === 'read' ? m.get : phase === 'write' ? m.set : m.index;
  dependency.mockRejectedValueOnce(new Error('storage unavailable'));
  expect(await saveChatHistory()).toBe(false); expect(await saveChatHistory()).toBe(true);
});
it('blocks saving when the raw storage read itself throws', async () => {
  const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementationOnce(() => { throw new Error('denied'); });
  try { expect(await loadChatHistory()).toBe(false); expect(canSaveChatHistory()).toBe(false); }
  finally { spy.mockRestore(); }
});
it('keeps the captured personality when it changes during encryption', async () => {
  const gate = deferred(); m.set.mockReturnValueOnce(gate.promise); const saving = saveChatHistory();
  await vi.waitFor(() => expect(m.set).toHaveBeenCalled()); state.currentChatPersonality = 'new'; gate.resolve!(); await saving;
  expect(state.chatThreads[0]!.personality).toBe('default');
});
it('does not change message timestamps when saving an identical history', async () => {
  m.get.mockResolvedValue(JSON.stringify(state.chatHistory)); expect(await saveChatHistory()).toBe(true);
  expect(state.chatThreads[0]!.messagesUpdatedAt).toBe('old');
});
it('waits for a pending write before clearing so it cannot resurrect the cleared conversation', async () => {
  const key = `${state.currentProfile}:thread`; const gate = deferred();
  m.set.mockImplementationOnce(async (_key, value) => { await gate.promise; localStorage.setItem(key, value); });
  const saving = saveChatHistory(); await vi.waitFor(() => expect(m.set).toHaveBeenCalled());
  const clearing = clearChatHistory(); await Promise.resolve(); gate.resolve!(); await Promise.all([saving, clearing]);
  expect(localStorage.getItem(key)).toBeNull(); expect(state.chatHistory).toEqual([]);
});
it('rolls back a clear when the index save throws', async () => {
  const original = state.chatHistory; m.index.mockRejectedValueOnce(new Error('index failure'));
  expect(await clearChatHistory()).toBe(false); expect(state.chatHistory).toBe(original); expect(state.chatThreads[0]!.messageCount).toBe(1);
});
it('loads an empty new conversation without blocking later saves', async () => {
  state.chatThreads[0]!.messageCount = 0; expect(await loadChatHistory()).toBe(true); expect(state.chatHistory).toEqual([]); expect(await saveChatHistory()).toBe(true);
});
it('loads the threadless state as an empty conversation', async () => {
  state.currentThreadId = null; expect(await loadChatHistory()).toBe(true); expect(state.chatHistory).toEqual([]); expect(m.get).not.toHaveBeenCalled();
});
it('leaves storage and metadata untouched when clearing is declined', async () => {
  m.confirm.mockResolvedValue(false); expect(await clearChatHistory()).toBe(false); expect(state.chatHistory).toHaveLength(1); expect(m.index).not.toHaveBeenCalled();
});
it('clears persisted history and summary metadata after index persistence', async () => {
  const key = `${state.currentProfile}:thread`; localStorage.setItem(key, 'messages'); state.chatThreads[0]!.summary = 'Summary';
  state.importedData.chatSummaries = [{ threadId: 'thread', text: 'Summary' }];
  expect(await clearChatHistory()).toBe(true); expect(localStorage.getItem(key)).toBeNull(); expect(state.chatThreads[0]!.summary).toBeUndefined(); expect(state.chatThreads[0]!.messageCount).toBe(0);
});
it.each(['missing-index', 'threadless'])('clears a %s in-memory conversation', async mode => {
  if (mode === 'missing-index') (state as { chatThreads: unknown }).chatThreads = []; else state.currentThreadId = null;
  expect(await clearChatHistory()).toBe(true); expect(state.chatHistory).toEqual([]);
});
it('prevents duplicate clear and new saves while a clear is pending', async () => {
  const gate = deferred(); m.index.mockReturnValueOnce(gate.promise); const clearing = clearChatHistory();
  await vi.waitFor(() => expect(m.index).toHaveBeenCalled());
  expect(await clearChatHistory()).toBe(false); expect(await saveChatHistory()).toBe(false);
  gate.resolve!(true); expect(await clearing).toBe(true); expect(m.index).toHaveBeenCalledOnce(); expect(canSaveChatHistory()).toBe(true);
});
it('abandons a queued clear when navigation occurs while waiting for a write', async () => {
  const gate = deferred(); m.set.mockReturnValueOnce(gate.promise); const saving = saveChatHistory();
  await vi.waitFor(() => expect(m.set).toHaveBeenCalled()); const clearing = clearChatHistory(); await Promise.resolve();
  state.currentThreadId = 'other'; const destination = [{ role: 'user', content: 'Other' }]; state.chatHistory = destination;
  gate.resolve!(); expect(await clearing).toBe(false); await saving; expect(state.chatHistory).toBe(destination);
});
it('does not write a queued snapshot after its history has been replaced', async () => {
  const gate = deferred(); m.set.mockReturnValueOnce(gate.promise); const first = saveChatHistory(); await vi.waitFor(() => expect(m.set).toHaveBeenCalled());
  const second = saveChatHistory(); state.chatHistory = []; gate.resolve!(); await first; expect(await second).toBe(false); expect(m.set).toHaveBeenCalledOnce();
});
it.each([null, 'encrypted-original'])('compensates a failed index write by restoring exact original body bytes: %s', async previous => {
  const key = `${state.currentProfile}:thread`; if (previous !== null) localStorage.setItem(key, previous);
  const metadata = { ...state.chatThreads[0]! };
  m.set.mockImplementation(async (_key, value) => localStorage.setItem(key, value)); m.index.mockResolvedValue(false);
  expect(await saveChatHistory()).toBe(false); expect(localStorage.getItem(key)).toBe(previous); expect(state.chatThreads[0]!).toEqual(metadata);
});
it('a later queued save follows completed rollback and persists the newer snapshot', async () => {
  const key = `${state.currentProfile}:thread`; localStorage.setItem(key, 'original');
  m.set.mockImplementation(async (_key, value) => localStorage.setItem(key, value)); const gate = deferred(); m.index.mockReturnValueOnce(gate.promise);
  const first = saveChatHistory(); await vi.waitFor(() => expect(m.index).toHaveBeenCalled());
  state.chatHistory.push({ role: 'assistant', content: 'New' }); const second = saveChatHistory(); gate.resolve!(false);
  expect(await first).toBe(false); expect(await second).toBe(true); expect(JSON.parse(localStorage.getItem(key)!)).toHaveLength(2);
});
it('blocks additional writes if compensation is refused by storage', async () => {
  const key = `${state.currentProfile}:thread`; localStorage.setItem(key, 'original');
  m.set.mockImplementation(async (_key, value) => localStorage.setItem(key, value));
  m.index.mockImplementation(async () => { vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied'); }); return false; });
  try { expect(await saveChatHistory()).toBe(false); expect(canSaveChatHistory()).toBe(false); }
  finally { vi.restoreAllMocks(); }
});
it('does not overwrite a different writer while compensating an index failure', async () => {
  const key = `${state.currentProfile}:thread`; localStorage.setItem(key, 'original');
  m.set.mockImplementation(async (_key, value) => localStorage.setItem(key, value));
  m.index.mockImplementation(async () => { localStorage.setItem(key, 'external update'); return false; });
  expect(await saveChatHistory()).toBe(false); expect(localStorage.getItem(key)).toBe('external update'); expect(canSaveChatHistory()).toBe(false);
});
it('does not roll back metadata changed by another operation while the index save was pending', async () => {
  m.index.mockImplementation(async () => { state.chatThreads[0]!.personality = 'newer'; return false; });
  expect(await saveChatHistory()).toBe(false); expect(state.chatThreads[0]!.personality).toBe('newer'); expect(state.chatThreads[0]!.updatedAt).toBe('old');
});

it('reports no selected conversation as unsaveable and uses the profile storage key', async () => {
  const {getChatStorageKey} = await import('../js/chat-history.js');
  expect(getChatStorageKey()).toBe(`labcharts-${state.currentProfile}-chat`);
  state.currentThreadId = null;
  expect(canSaveChatHistory()).toBe(false);
  expect(m.set).not.toHaveBeenCalled();
});
it('protects indexed messages when an encrypted stored history cannot be decrypted', async () => {
  localStorage.setItem(`${state.currentProfile}:thread`, 'ciphertext');
  m.get.mockResolvedValueOnce(null);
  expect(await loadChatHistory()).toBe(false);
  expect(canSaveChatHistory()).toBe(false);
  expect(await saveChatHistory()).toBe(false);
  expect(m.set).not.toHaveBeenCalled();
});
it('leaves destination history intact when navigation occurs during clear index persistence', async () => {
  const gate = deferred();
  m.index.mockReturnValueOnce(gate.promise);
  const clearing = clearChatHistory();
  await vi.waitFor(() => expect(m.index).toHaveBeenCalledOnce());
  const destination = [{role: 'user', content: 'Destination messages'}];
  state.currentThreadId = 'destination'; state.chatHistory = destination;
  gate.resolve!(true);
  expect(await clearing).toBe(false);
  expect(state.chatHistory).toBe(destination);
  expect(m.list).not.toHaveBeenCalled();
});

function backgroundThread() {
  const thread = { id: 'background', name: 'Background', createdAt: 'old', updatedAt: 'old', messagesUpdatedAt: 'old', messageCount: 1, personality: 'origin-persona', personalityName: 'Origin', personalityIcon: 'O' };
  state.chatThreads.push(thread);
  return thread;
}
it('persists background discussion through encryption without replacing destination history or persona', async () => {
  const thread = backgroundThread();
  const destination = state.chatHistory;
  const messages = [{ role: 'user', content: { api_key: 'sensitive-value' } }, { role: 'assistant', content: 'saved' }];
  expect(await saveRoundChatHistory('background', messages)).toBe(true);
  expect(m.set).toHaveBeenCalledWith(`${state.currentProfile}:background`, JSON.stringify(messages));
  expect(localStorage.getItem(`${state.currentProfile}:background`)).toBeNull();
  expect(state.chatHistory).toBe(destination);
  expect(thread.messageCount).toBe(2);
  expect(thread.personality).toBe('origin-persona');
  expect(thread.personalityName).toBe('Origin');
  expect(thread.personalityIcon).toBe('O');
  expect(m.index).toHaveBeenCalledOnce();
  expect(m.list).toHaveBeenCalledOnce();
});
it('advances the background body clock for same-length edits and preserves unchanged save clocks', async () => {
  const thread = backgroundThread();
  const messages = [{ role: 'assistant', content: 'edited reply' }];
  m.get.mockResolvedValue(JSON.stringify([{ role: 'assistant', content: 'old reply' }]));
  expect(await saveRoundChatHistory(thread.id, messages)).toBe(true);
  expect(thread.messagesUpdatedAt).toBe(thread.updatedAt);
  expect(thread.messagesUpdatedAt).not.toBe('old');
  thread.updatedAt = '2026-09-13T00:00:00.000Z';
  thread.messagesUpdatedAt = '2026-09-12T00:00:00.000Z';
  m.get.mockResolvedValue(JSON.stringify(messages));
  expect(await saveRoundChatHistory(thread.id, messages)).toBe(true);
  expect(thread.updatedAt).toBe('2026-09-13T00:00:00.000Z');
  expect(thread.messagesUpdatedAt).toBe('2026-09-12T00:00:00.000Z');
});
it('does not start a background write after profile replacement during decryption', async () => {
  backgroundThread();
  const gate = deferred(); m.get.mockReturnValueOnce(gate.promise);
  const saving = saveRoundChatHistory('background', [{ role: 'assistant', content: 'origin reply' }]);
  state.currentProfile = 'destination';
  const destination = state.chatHistory;
  gate.resolve!('[]');
  expect(await saving).toBe(false);
  expect(m.set).not.toHaveBeenCalled();
  expect(m.index).not.toHaveBeenCalled();
  expect(state.chatHistory).toBe(destination);
});
it('restores exact background bytes and metadata when index persistence fails', async () => {
  const thread = backgroundThread(); const before = { ...thread };
  const key = `${state.currentProfile}:background`;
  localStorage.setItem(key, 'encrypted-before');
  m.set.mockImplementation(async (_key, value) => { localStorage.setItem(key, `encrypted:${value}`); });
  m.index.mockResolvedValue(false);
  expect(await saveRoundChatHistory(thread.id, [{ role: 'assistant', content: 'new reply' }])).toBe(false);
  expect(localStorage.getItem(key)).toBe('encrypted-before');
  expect(thread).toEqual(before);
});
it('serializes background and selected-conversation writes through the same queue', async () => {
  const thread = backgroundThread(); const gate = deferred(); let durable = '';
  const messages = [{ role: 'assistant', content: 'first reply' }];
  m.set.mockImplementationOnce(async (_key, value) => { await gate.promise; durable = value; }).mockImplementation(async (_key, value) => { durable = value; });
  const first = saveRoundChatHistory(thread.id, messages);
  await vi.waitFor(() => expect(m.set).toHaveBeenCalledOnce());
  state.currentThreadId = thread.id; state.chatHistory = messages;
  messages.push({ role: 'assistant', content: 'second reply' });
  const second = saveChatHistory();
  await Promise.resolve(); expect(m.set).toHaveBeenCalledOnce();
  gate.resolve!(); expect(await first).toBe(true); expect(await second).toBe(true);
  expect(JSON.parse(durable)).toHaveLength(2);
  expect(thread.messageCount).toBe(2);
});

it('does not resurrect a deleted background conversation after pending encryption completes', async () => {
  const thread = backgroundThread(); const gate = deferred(); const key = `${state.currentProfile}:background`;
  localStorage.setItem(key, 'encrypted-before');
  m.set.mockImplementationOnce(async (_key, value) => { await gate.promise; localStorage.setItem(key, `encrypted:${value}`); });
  const saving = saveRoundChatHistory(thread.id, [{ role: 'assistant', content: 'late reply' }]);
  await vi.waitFor(() => expect(m.set).toHaveBeenCalled());
  state.chatThreads = state.chatThreads.filter(item => item.id !== thread.id);
  localStorage.removeItem(key);
  gate.resolve!(); expect(await saving).toBe(false);
  expect(localStorage.getItem(key)).toBeNull();
  expect(m.index).not.toHaveBeenCalled();
});

it('preserves established persona metadata and its independent revision when saving message bodies', async () => {
  Object.assign(state.chatThreads[0]!, { personality: 'custom_saved', personalityName: 'Saved reviewer', personalityIcon: 'S', personalityUpdatedAt: '2200-01-01', updatedAt: '2190-01-01', messagesUpdatedAt: '2020-01-01' });
  state.currentChatPersonality = 'custom_saved'; expect(await saveChatHistory()).toBe(true);
  expect(state.chatThreads[0]).toMatchObject({ personality: 'custom_saved', personalityName: 'Saved reviewer', personalityIcon: 'S', personalityUpdatedAt: '2200-01-01' }); expect(Date.parse(state.chatThreads[0]!.updatedAt)).toBeGreaterThanOrEqual(Date.parse('2200-01-01'));
});
it('does not restore a captured persona over a newer selection completed during body encryption', async () => {
  const gate = deferred(); m.set.mockReturnValueOnce(gate.promise); const saving = saveChatHistory(); await vi.waitFor(() => expect(m.set).toHaveBeenCalled());
  Object.assign(state.chatThreads[0]!, { personality: 'custom_newer', personalityName: 'Newer reviewer', personalityIcon: 'N', personalityUpdatedAt: '2200-01-01', updatedAt: '2200-01-01' }); state.currentChatPersonality = 'custom_newer'; gate.resolve!(); expect(await saving).toBe(true);
  expect(state.chatThreads[0]).toMatchObject({ personality: 'custom_newer', personalityName: 'Newer reviewer', personalityIcon: 'N', personalityUpdatedAt: '2200-01-01', updatedAt: '2200-01-01' });
});
it('preserves partial legacy persona fields rather than replacing them from current cached metadata', async () => {
  state.chatThreads[0]!.personalityName = 'Unresolved historical reviewer'; expect(await saveChatHistory()).toBe(true);
  expect(state.chatThreads[0]!.personalityName).toBe('Unresolved historical reviewer'); expect(state.chatThreads[0]).not.toHaveProperty('personality'); expect(state.chatThreads[0]).not.toHaveProperty('personalityUpdatedAt');
});
it('does not regress a future saved body clock on another edited message save', async () => {
  state.chatThreads[0]!.personality = 'default'; state.chatThreads[0]!.messagesUpdatedAt = '2200-01-01'; state.chatThreads[0]!.updatedAt = '2200-01-01';
  expect(await saveChatHistory()).toBe(true); expect(Date.parse(String(state.chatThreads[0]!.messagesUpdatedAt))).toBeGreaterThan(Date.parse('2200-01-01')); expect(state.chatThreads[0]!.updatedAt).toBe(state.chatThreads[0]!.messagesUpdatedAt);
});


it.each(['replace', 'append', 'edit', 'remove'] as const)('a delayed same-thread read preserves newer live history after %s', async mutation => {
  for (const outcome of ['resolve', 'reject'] as const) {
    const key = `${state.currentProfile}:thread`; localStorage.setItem(key, 'original stored bytes');
    state.chatHistory = [{role: 'user', content: 'Original live message'}];
    const gate = deferred(); m.get.mockReturnValueOnce(gate.promise);
    const loading = loadChatHistory();
    if (mutation === 'replace') state.chatHistory = [{role: 'assistant', content: 'New pending review'}];
    if (mutation === 'append') state.chatHistory.push({role: 'assistant', content: 'New live reply'});
    if (mutation === 'edit') state.chatHistory[0]!.content = 'Edited live message';
    if (mutation === 'remove') state.chatHistory.splice(0, 1);
    const live = state.chatHistory, expected = structuredClone(live);
    if (outcome === 'resolve') gate.resolve!('[{"role":"assistant","content":"Obsolete stored reply"}]');
    else gate.reject!(new Error('Obsolete read failure'));
    expect(await loading).toBe(false);
    expect(state.chatHistory).toBe(live); expect(state.chatHistory).toEqual(expected);
    expect(localStorage.getItem(key)).toBe('original stored bytes'); expect(canSaveChatHistory()).toBe(true);
    expect(m.set).not.toHaveBeenCalled(); expect(m.index).not.toHaveBeenCalled();
    expect(m.render).not.toHaveBeenCalled(); expect(m.notify).not.toHaveBeenCalled();
  }
});

it('an unchanged live owner still accepts its delayed native history read', async () => {
  const key = `${state.currentProfile}:thread`; localStorage.setItem(key, 'original stored bytes');
  const gate = deferred(); m.get.mockReturnValueOnce(gate.promise);
  const loading = loadChatHistory(); gate.resolve!('[{"role":"assistant","content":"Stored reply"}]');
  expect(await loading).toBe(true); expect(state.chatHistory).toEqual([{role: 'assistant', content: 'Stored reply', joinIcon: '', joinName: '', personalityIcon: '', personalityName: '', modelDisplay: '', modelId: '', provider: '', agentId: '', imageCount: 0, thumbnails: [], hasImages: false}]);
  expect(m.render).toHaveBeenCalledOnce(); expect(canSaveChatHistory()).toBe(true);
  expect(localStorage.getItem(key)).toBe('original stored bytes'); expect(m.set).not.toHaveBeenCalled();
});


it('a delayed read cannot revert proposal status changed in the live message object', async () => {
  const key = `${state.currentProfile}:thread`; localStorage.setItem(key, 'original stored bytes');
  const profile = state.currentProfile; if (!profile) throw new Error('Missing fixture profile');
  const review = {role: 'assistant', content: 'Reviewed change', agentDrafts: [{id: 'review', profileId: profile, kind: 'context', status: 'pending',
    payload: {card: 'diet', baseline: '{"bloating":"none"}', changes: [{field: 'bloating', value: 'moderate'}], reason: 'Reported change', evidence: 'My bloating is moderate.'}}]};
  state.chatHistory = [review];
  const old = JSON.stringify(state.chatHistory), gate = deferred(); m.get.mockReturnValueOnce(gate.promise);
  const loading = loadChatHistory(); review.agentDrafts[0]!.status = 'applied';
  const live = state.chatHistory, expected = structuredClone(live); gate.resolve!(old);
  expect(await loading).toBe(false); expect(state.chatHistory).toBe(live); expect(state.chatHistory).toEqual(expected);
  expect(m.render).not.toHaveBeenCalled(); expect(m.notify).not.toHaveBeenCalled();
  expect(m.set).not.toHaveBeenCalled(); expect(m.index).not.toHaveBeenCalled();
  expect(localStorage.getItem(key)).toBe('original stored bytes'); expect(canSaveChatHistory()).toBe(true);
});
