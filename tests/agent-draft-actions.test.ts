// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ save: vi.fn(), apply: vi.fn(), undo: vi.fn(), notify: vi.fn(), render: vi.fn(), claim: vi.fn(), upgrade: vi.fn() }));
vi.mock('../js/agent-draft-upgrade.js', () => ({ isLegacyAgentDraft: (draft: {kind?: string}) => ['note', 'meal', 'biometric', 'supplement'].includes(draft.kind || ''), prepareLegacyAgentDraftReview: mocks.upgrade }));
vi.mock('../js/agent-draft-claims.js', () => ({ claimAgentDraft: mocks.claim }));
vi.mock('../js/chat-history.js', () => ({ saveChatHistory: mocks.save }));
vi.mock('../js/agent-drafts.js', () => ({ applyAgentDraft: mocks.apply, undoAgentDraft: mocks.undo, renderAgentDraftCards: () => '' }));
vi.mock('../js/utils.js', async importOriginal => ({ ...await importOriginal<typeof import('../js/utils.js')>(), escapeHTML: (s: unknown) => s, showNotification: mocks.notify }));
vi.mock('../js/emf-runtime.js', () => ({ openEMFAssessmentEditor: vi.fn() }));
vi.mock('../js/chat-composer.js', () => ({ setChatInputValue: vi.fn() }));
vi.mock('../js/chat-images.js', () => ({ restoreMessageAttachments: vi.fn() }));
import { state } from '../js/state.js';
import { configureChatMessageActionDeps } from '../js/chat-actions.js';
import { normalizeChatMessages } from '../js/chat-storage-safety.js';
let draft: Pick<NonNullable<ReturnType<typeof normalizeChatMessages>[number]['agentDrafts']>[number], 'id' | 'profileId' | 'kind'> & { status: string; payload: Record<string, unknown> };
const deferred = () => { let resolve: ((value?: unknown) => void) | undefined; const promise = new Promise<unknown>(r => { resolve = r; }); return { promise, resolve }; };
function click(action = 'apply-agent-draft', index = 0, id = 'draft-1') {
  document.body.innerHTML = `<button data-chat-message-action="${action}" data-chat-message-index="${index}" data-chat-message-draft-id="${id}">Apply</button>`;
  document.querySelector('button')!.click();
}
beforeEach(() => {
  vi.resetAllMocks(); localStorage.removeItem('getbased-chat-controls');
  mocks.save.mockResolvedValue(true);
  mocks.apply.mockResolvedValue('Saved');
  configureChatMessageActionDeps({ renderChatMessages: mocks.render });
  state.currentProfile = 'a'; state.currentThreadId = 'thread-a';
  state.chatThreads = [{ id: 'thread-a', name: 'Source conversation', createdAt: '2026-10-23T00:00:00Z', updatedAt: '2026-10-23T00:00:00Z', messageCount: 1 }];
  draft = { id: 'draft-1', profileId: 'a', kind: 'data', status: 'pending', payload: { resource: 'profileNotes', operation: 'update', recordId: '', baseline: '""', patch: '{"text":"Note"}', effectiveDate: '2026-10-23', recordedAt: 1, evidence: 'Note', reason: 'Explicit note.' } };
  state.chatHistory = [{ role: 'assistant', content: '', agentDrafts: [draft] }];
});
it('persists a claim before applying and rejects duplicate clicks while pending', async () => {
  const gate = deferred(); mocks.save.mockReturnValueOnce(gate.promise);
  click(); click();
  expect(draft.status).toBe('pending'); expect(mocks.apply).not.toHaveBeenCalled();
  gate.resolve!(true);
  await vi.waitFor(() => expect(draft.status).toBe('applied'));
  expect(mocks.apply).toHaveBeenCalledTimes(1); expect(mocks.save).toHaveBeenCalledTimes(2);
});
it.each([false, 'throw'])('does not claim or mutate when the preparatory save fails: %s', async result => {
  if (result === 'throw') mocks.save.mockRejectedValueOnce(new Error('Disk full'));
  else mocks.save.mockResolvedValueOnce(false);
  click();
  await vi.waitFor(() => expect(mocks.notify).toHaveBeenCalled());
  expect(draft.status).toBe('pending');
  expect(mocks.claim).not.toHaveBeenCalled();
  expect(mocks.apply).not.toHaveBeenCalled();
  click(); await vi.waitFor(() => expect(draft.status).toBe('applied'));
});
it.each(['profile', 'thread', 'history'])('does not apply after a %s switch during claim persistence', async scope => {
  const gate = deferred(); mocks.save.mockReturnValueOnce(gate.promise); click();
  await vi.waitFor(() => expect(mocks.save).toHaveBeenCalled());
  expect(mocks.claim).not.toHaveBeenCalled();
  expect(draft.status).toBe('pending');
  if (scope === 'profile') state.currentProfile = 'b';
  if (scope === 'thread') state.currentThreadId = 'thread-b';
  if (scope === 'history') state.chatHistory = [];
  gate.resolve!(true);
  await new Promise(r => setTimeout(r, 0));
  expect(mocks.apply).not.toHaveBeenCalled(); expect(mocks.save).toHaveBeenCalledTimes(1);
});
it('never saves the destination conversation when application finishes after navigation', async () => {
  const gate = deferred(); mocks.apply.mockReturnValue(gate.promise); click();
  await vi.waitFor(() => expect(mocks.apply).toHaveBeenCalled());
  state.currentProfile = 'b'; state.currentThreadId = 'thread-b'; state.chatHistory = [];
  mocks.render.mockClear(); gate.resolve!('Saved');
  await vi.waitFor(() => expect(draft.status).toBe('applied'));
  expect(mocks.save).toHaveBeenCalledTimes(1); expect(mocks.render).not.toHaveBeenCalled(); expect(mocks.notify).not.toHaveBeenCalled();
});
it('does not re-enable application after the data committed but the status save failed', async () => {
  mocks.save.mockResolvedValueOnce(true).mockRejectedValueOnce(new Error('Disk full'));
  click();
  await vi.waitFor(() => expect(mocks.notify).toHaveBeenCalled());
  expect(draft.status).toBe('applied'); click(); expect(mocks.apply).toHaveBeenCalledTimes(1);
});
it('keeps uncertain mutation failures out of the retry path', async () => {
  mocks.apply.mockRejectedValue(new Error('Partial write'));
  click(); await vi.waitFor(() => expect(draft.status).toBe('failed'));
  click(); expect(mocks.apply).toHaveBeenCalledTimes(1);
});
it('handles discard persistence failure without losing the pending proposal', async () => {
  mocks.save.mockRejectedValue(new Error('Disk full')); click('discard-agent-draft');
  await vi.waitFor(() => expect(draft.status).toBe('pending'));
  expect(mocks.apply).not.toHaveBeenCalled(); expect(mocks.notify).toHaveBeenCalled();
});
it.each(['applying', 'failed'])('restores persisted %s proposals as non-actionable uncertain outcomes', status => {
  draft.status = status;
  const messages = normalizeChatMessages(state.chatHistory);
  expect(messages[0]!.agentDrafts![0]!.status).toBe('failed');
});

it('never mutates when the durable proposal claim is already taken or cannot be saved', async () => {
  mocks.claim.mockRejectedValue(new Error('Already attempted'));
  click(); await vi.waitFor(() => expect(draft.status).toBe('failed'));
  expect(mocks.apply).not.toHaveBeenCalled();
});
it('does not mutate a different view after waiting for a cross-tab claim', async () => {
  const gate = deferred(); mocks.claim.mockReturnValue(gate.promise); click();
  await vi.waitFor(() => expect(mocks.claim).toHaveBeenCalled());
  state.currentProfile = 'b'; state.chatHistory = [];
  gate.resolve!(); await vi.waitFor(() => expect(draft.status).toBe('failed'));
  expect(mocks.apply).not.toHaveBeenCalled();
});

it('keeps persisted history pending until a durable claim exists', async () => {
  const gate = deferred(); mocks.claim.mockReturnValueOnce(gate.promise);
  const persisted = structuredClone(state.chatHistory);
  click();
  await vi.waitFor(() => expect(mocks.claim).toHaveBeenCalled());
  state.currentThreadId = 'thread-b'; state.chatHistory = [];
  gate.resolve!();
  await vi.waitFor(() => expect(draft.status).toBe('failed'));
  expect(mocks.save).toHaveBeenCalledTimes(1);
  expect(mocks.apply).not.toHaveBeenCalled();
  expect(normalizeChatMessages(persisted)[0]!.agentDrafts![0]!.status).toBe('pending');
});

it('retains an explicit non-applied conflict result and persists it for reload', async () => {
  mocks.apply.mockRejectedValue(Object.assign(new Error('This context card changed. No change was applied.'), { noChangeApplied: true }));
  click();
  await vi.waitFor(() => expect(draft.status).toBe('conflict'));
  expect(mocks.notify).toHaveBeenCalledWith('This context card changed. No change was applied.', 'error');
  expect(mocks.save).toHaveBeenCalledTimes(2);
  expect(normalizeChatMessages(state.chatHistory)[0]!.agentDrafts![0]!.status).toBe('conflict');
});

it('does not apply a stale control when the preparatory save retires its proposal', async () => {
  mocks.save.mockImplementation(async () => { draft.status = 'superseded'; return true; });
  click();
  await vi.waitFor(() => expect(draft.status).toBe('superseded'));
  expect(mocks.claim).not.toHaveBeenCalled();
  expect(mocks.apply).not.toHaveBeenCalled();
});
it('refreshes an old proposal without a claim and requires a second explicit Apply', async () => {
  draft.kind = 'note'; draft.payload = { scope: 'profile', mode: 'append', text: 'Reported note' };
  const fresh = { ...draft, id: 'fresh', kind: 'data', payload: { resource: 'profileNotes', operation: 'update', recordId: '', baseline: '""', patch: '{"text":"Reported note"}', effectiveDate: '2026-10-23', recordedAt: 1, reason: 'Report.', evidence: 'Save my note.' } };
  state.chatHistory.unshift({ role: 'user', content: 'Save my note.' }); mocks.upgrade.mockResolvedValue([fresh]);
  click('apply-agent-draft', 1); await vi.waitFor(() => expect(draft.status).toBe('superseded'));
  expect(mocks.upgrade).toHaveBeenCalledWith(draft, 'Save my note.'); expect(mocks.claim).not.toHaveBeenCalled(); expect(mocks.apply).not.toHaveBeenCalled();
  expect(state.chatHistory[1]!.agentDrafts).toHaveLength(2); expect(fresh.status).toBe('pending');
  click('apply-agent-draft', 1, 'fresh'); await vi.waitFor(() => expect(fresh.status).toBe('applied')); expect(mocks.claim).toHaveBeenCalledExactlyOnceWith('a', 'fresh'); expect(mocks.apply).toHaveBeenCalledOnce();
});
it('rolls a failed refreshed-review save back without claiming or losing the old card', async () => {
  draft.kind = 'note'; state.chatHistory.unshift({ role: 'user', content: 'Save my note.' }); mocks.upgrade.mockResolvedValue([{ ...draft, id: 'fresh', kind: 'data' }]); mocks.save.mockResolvedValue(false);
  click('apply-agent-draft', 1); await vi.waitFor(() => expect(mocks.notify).toHaveBeenCalled());
  expect(draft.status).toBe('pending'); expect(state.chatHistory[1]!.agentDrafts).toEqual([draft]); expect(mocks.claim).not.toHaveBeenCalled(); expect(mocks.apply).not.toHaveBeenCalled();
});
it('leaves the origin untouched if navigation occurs during refreshed-review preparation', async () => {
  draft.kind = 'note'; state.chatHistory.unshift({ role: 'user', content: 'Save my note.' }); const gate = deferred(); mocks.upgrade.mockReturnValue(gate.promise);
  click('apply-agent-draft', 1); await vi.waitFor(() => expect(mocks.upgrade).toHaveBeenCalled()); state.currentProfile = 'b'; state.chatHistory = [];
  gate.resolve!([{ ...draft, id: 'fresh', kind: 'data' }]); await new Promise(resolve => setTimeout(resolve, 0)); expect(draft.status).toBe('pending'); expect(mocks.save).not.toHaveBeenCalled(); expect(mocks.claim).not.toHaveBeenCalled();
});

import { setChatControlsEnabled } from '../js/chat-control-settings.js';
it('rejects Apply and Refresh while off but keeps Discard available', async () => {
  await setChatControlsEnabled(false); click();
  await vi.waitFor(() => expect(mocks.notify).toHaveBeenCalled());
  expect(draft.status).toBe('pending'); expect(mocks.apply).not.toHaveBeenCalled(); expect(mocks.claim).not.toHaveBeenCalled(); expect(mocks.save).not.toHaveBeenCalled();
  draft.kind = 'note'; mocks.notify.mockClear(); click();
  await vi.waitFor(() => expect(mocks.notify).toHaveBeenCalled()); expect(mocks.upgrade).not.toHaveBeenCalled();
  click('discard-agent-draft'); await vi.waitFor(() => expect(draft.status).toBe('discarded'));
  expect(mocks.apply).not.toHaveBeenCalled();
});

it('keeps a pending proposal retryable when claimAgentDraft rejects with a pre-write retryablePrecondition', async () => {
  mocks.claim.mockRejectedValueOnce(Object.assign(new Error('Unlock your data before applying a proposal.'), { retryablePrecondition: true }));
  click();
  await vi.waitFor(() => expect(mocks.notify).toHaveBeenCalledWith('Unlock your data before applying a proposal.', 'error'));
  expect(draft.status).toBe('pending');
  expect(mocks.apply).not.toHaveBeenCalled();
  // Retrying after unlock succeeds cleanly.
  mocks.claim.mockResolvedValueOnce(undefined);
  click();
  await vi.waitFor(() => expect(draft.status).toBe('applied'));
  expect(mocks.apply).toHaveBeenCalledTimes(1);
});

it('applies and discards multiple pending proposals sequentially via batch actions', async () => {
  const second = { ...structuredClone(draft), id: 'draft-2' };
  state.chatHistory = [{ role: 'assistant', content: '', agentDrafts: [draft, second] }];
  document.body.innerHTML = `<button data-chat-message-action="apply-all-agent-drafts" data-chat-message-index="0">Apply all</button>`;
  document.querySelector('button')!.click();
  await vi.waitFor(() => expect([draft.status, second.status]).toEqual(['applied', 'applied']));
  expect(mocks.claim).toHaveBeenCalledTimes(2);
  expect(mocks.apply).toHaveBeenCalledTimes(2);
  expect(mocks.notify).toHaveBeenCalledWith('Applied 2 proposed changes.', 'success');

  const d3 = { ...structuredClone(draft), id: 'draft-3', status: 'pending' };
  const d4 = { ...structuredClone(draft), id: 'draft-4', status: 'pending' };
  state.chatHistory = [{ role: 'assistant', content: '', agentDrafts: [d3, d4] }];
  mocks.notify.mockClear();
  document.body.innerHTML = `<button data-chat-message-action="discard-all-agent-drafts" data-chat-message-index="0">Discard all</button>`;
  document.querySelector('button')!.click();
  await vi.waitFor(() => expect([d3.status, d4.status]).toEqual(['discarded', 'discarded']));
  expect(mocks.notify).toHaveBeenCalledWith('Discarded 2 proposed changes.', 'info');
});

it('undoes an applied proposal and persists undone status', async () => {
  draft.status = 'applied';
  mocks.undo.mockResolvedValueOnce('Profile Context Note change undone.');
  document.body.innerHTML = `<button data-chat-message-action="undo-agent-draft" data-chat-message-index="0" data-chat-message-draft-id="draft-1">Undo</button>`;
  document.querySelector('button')!.click();
  await vi.waitFor(() => expect(draft.status).toBe('undone'));
  expect(mocks.undo).toHaveBeenCalledTimes(1);
  expect(mocks.save).toHaveBeenCalledTimes(1);
  expect(mocks.notify).toHaveBeenCalledWith('Profile Context Note change undone.', 'info');
});

it('removes an individual change from a multi-change context proposal before Apply', async () => {
  const ctxDraft = {
    id: 'ctx-1', profileId: 'a', kind: 'context', status: 'pending', summary: 'Update Diet & Digestion: Bloating, Caffeine',
    payload: {
      card: 'diet', baseline: 'null',
      changes: [{ field: 'bloating', value: 'moderate' }, { field: 'caffeine', value: '2-3 servings/day' }],
      reason: 'Reported changes.', evidence: 'Bloating and coffee.',
    },
  };
  state.chatHistory = [{ role: 'assistant', content: '', agentDrafts: [ctxDraft] }];
  document.body.innerHTML = `<button data-chat-message-action="omit-context-change" data-chat-message-index="0" data-chat-message-draft-id="ctx-1" data-chat-change-index="1">Remove</button>`;
  document.querySelector('button')!.click();
  await vi.waitFor(() => expect((ctxDraft.payload as { changes: unknown[] }).changes).toHaveLength(1));
  expect((ctxDraft.payload as { changes: Array<{ field: string }> }).changes[0]!.field).toBe('bloating');
  expect(ctxDraft.summary).toBe('Update Diet & Digestion: Bloating');
  expect(mocks.save).toHaveBeenCalledTimes(1);

  // Removing the last remaining change is ignored (must Discard instead).
  mocks.save.mockClear();
  document.body.innerHTML = `<button data-chat-message-action="omit-context-change" data-chat-message-index="0" data-chat-message-draft-id="ctx-1" data-chat-change-index="0">Remove</button>`;
  document.querySelector('button')!.click();
  await new Promise(r => setTimeout(r, 0));
  expect((ctxDraft.payload as { changes: unknown[] }).changes).toHaveLength(1);
  expect(mocks.save).not.toHaveBeenCalled();
});

it('rolls back omit-context-change when saving chat history fails', async () => {
  const ctxDraft = {
    id: 'ctx-rb', profileId: 'a', kind: 'context', status: 'pending', summary: 'Update Diet & Digestion: Bloating, Caffeine',
    payload: {
      card: 'diet', baseline: 'null',
      changes: [{ field: 'bloating', value: 'moderate' }, { field: 'caffeine', value: '2-3 servings/day' }],
      reason: 'Reported changes.', evidence: 'Bloating and coffee.',
    },
  };
  state.chatHistory = [{ role: 'assistant', content: '', agentDrafts: [ctxDraft] }];
  mocks.save.mockResolvedValueOnce(false);
  document.body.innerHTML = `<button data-chat-message-action="omit-context-change" data-chat-message-index="0" data-chat-message-draft-id="ctx-rb" data-chat-change-index="0">Remove</button>`;
  document.querySelector('button')!.click();
  await vi.waitFor(() => expect(mocks.notify).toHaveBeenCalledWith('Could not update the proposal.', 'error'));
  expect((ctxDraft.payload as { changes: unknown[] }).changes).toHaveLength(2);
  expect(ctxDraft.summary).toBe('Update Diet & Digestion: Bloating, Caffeine');
});

it('keeps applied status and notifies when Undo fails, and reports partial batch failures', async () => {
  draft.status = 'applied';
  mocks.undo.mockRejectedValueOnce(new Error('Changed since apply.'));
  document.body.innerHTML = `<button data-chat-message-action="undo-agent-draft" data-chat-message-index="0" data-chat-message-draft-id="draft-1">Undo</button>`;
  document.querySelector('button')!.click();
  await vi.waitFor(() => expect(mocks.notify).toHaveBeenCalledWith('Changed since apply.', 'error'));
  expect(draft.status).toBe('applied');

  const d1 = { ...structuredClone(draft), id: 'b-1', status: 'pending' };
  const d2 = { ...structuredClone(draft), id: 'b-2', status: 'pending' };
  state.chatHistory = [{ role: 'assistant', content: '', agentDrafts: [d1, d2] }];
  mocks.apply.mockResolvedValueOnce('Saved 1').mockRejectedValueOnce(Object.assign(new Error('Conflict'), { noChangeApplied: true }));
  mocks.notify.mockClear();
  document.body.innerHTML = `<button data-chat-message-action="apply-all-agent-drafts" data-chat-message-index="0">Apply all</button>`;
  document.querySelector('button')!.click();
  await vi.waitFor(() => expect([d1.status, d2.status]).toEqual(['applied', 'conflict']));
  expect(mocks.notify).toHaveBeenCalledWith('Applied 1 of 2 proposed changes (1 need review).', 'error');
});
