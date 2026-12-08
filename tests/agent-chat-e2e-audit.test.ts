// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callOpenAICompatibleAPI } from '../js/api-openai-compatible.js';
import { assembleDirectChatSystemPrompt } from '../js/direct-chat-tools.js';
import { runChatToolLoop } from '../js/chat-tool-loop.js';
import { createAIToolCallAccumulator, normalizeAIToolCalls } from '../shared/ai-tool-protocol.js';
import { createAgentToolRuntime, extractChatEvidenceHistory } from '../js/agent-tool-runtime.js';
import { normalizeChatToolActivity, chatToolActivityLabel, type ChatToolActivity } from '../shared/chat-tool-activity.js';
import { supersedePendingContextProposals } from '../shared/agent-tool-contract.js';
import { buildAgentApplicationContext } from '../js/agent-chat-context.js';
import { AGENT_HOST_MAX_APPLICATION_CONTEXT_CHARS } from '../shared/agent-host-protocol.js';
import { normalizeAgentThreadHandle } from '../js/chat-storage-safety.js';
import { applyAgentDraft, undoAgentDraft } from '../js/agent-drafts.js';
import { canUndoAgentDraft, clearAllAgentDraftUndoReceipts, getAgentDraftUndoReceipt, recordAgentDraftUndoReceipt } from '../js/agent-draft-undo.js';
import { draftNavigationTarget, projectAgentDraftCards } from '../js/agent-draft-presentation.js';
import { normalizeChatMessages } from '../js/chat-storage-safety.js';
import { setChatControlsEnabled, captureChatControlAuthorization } from '../js/chat-control-settings.js';
import { saveProfiles } from '../js/profile.js';
import { renderAgentDraftCards } from '../js/agent-draft-component.js';
import { state } from '../js/state.js';
import { createDefaultProfileData, profileStorageKey } from '../js/profile.js';
import { saveImportedData } from '../js/data.js';
import * as storage from '../js/crypto.js';
import { clearSyncSaveTimers } from '../js/sync-save-hooks.js';
import { CONTEXT_SOURCE_IDS, setContextSourceEnabled } from '../js/context-source-registry.js';
import { setLightSunContextEnabled } from '../js/lab-context-settings.js';
import { createBrowserAgentToolDependencies } from '../js/agent-tool-bindings.js';

describe('P1 #1: OpenRouter 404 native-tools fallback', () => {
  const tools = [{ type: 'function' as const, function: { name: 'getbased_read_context_card', description: 'Read', parameters: { type: 'object' as const } } }];

  it('throws AIToolsUnsupportedError when OpenRouter returns parameter-routing 404 with tools', async () => {
    const fetchImpl = vi.fn(async () => new Response(
      '{"error":{"message":"No endpoints found that can handle the requested parameters."}}',
      { status: 404 },
    ));
    await expect(callOpenAICompatibleAPI(
      'https://openrouter.ai/api/v1/chat/completions',
      'key',
      'deepseek/deepseek-r1',
      'OpenRouter',
      { messages: [{ role: 'user', content: 'Hi' }], tools },
      {},
      { fetchImpl },
    )).rejects.toMatchObject({ code: 'ai_tools_unsupported' });
  });

  it('falls back seamlessly to structured JSON protocol in runChatToolLoop after OpenRouter 404', async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      calls++;
      const body = JSON.parse(String(init?.body || '{}')) as { tools?: unknown; response_format?: unknown };
      if (calls === 1) {
        expect(body.tools).toBeDefined();
        return new Response('{"error":{"message":"No endpoints found that can handle the requested parameters."}}', { status: 404 });
      }
      expect(body.tools).toBeUndefined();
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ reply: 'Fallback worked.', calls: [] }) }, finish_reason: 'stop' }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });

    const result = await runChatToolLoop({
      tools,
      messages: [{ role: 'user', content: 'Hello' }],
      isCurrent: () => true,
      execute: async () => ({ success: true }),
      complete: opts => callOpenAICompatibleAPI(
        'https://openrouter.ai/api/v1/chat/completions',
        'key',
        'deepseek/deepseek-r1',
        'OpenRouter',
        opts,
        {},
        { fetchImpl },
      ),
    });
    expect(result.text).toBe('Fallback worked.');
    expect(calls).toBe(2);
  });
});

describe('P1 #3: evidence verification for smart punctuation & multi-turn clarifications', () => {
  const makeRuntime = (userMessage: string, recentUserMessages?: string[], interviewUserMessages?: string[]) => createAgentToolRuntime({
    readContext: () => '',
    userMessage,
    ...(recentUserMessages ? { recentUserMessages } : {}),
    ...(interviewUserMessages ? { interviewUserMessages } : {}),
    prepareContextChange: async input => ({
      available: true,
      summary: 'Update Diet & Digestion',
      payload: { card: input.card, baseline: 'null', changes: input.changes, reason: input.reason, evidence: input.evidence },
    }),
  });

  it('accepts straight-quote and whitespace-normalized quotes from smart-punctuation input', async () => {
    const runtime = makeRuntime('I’ve been getting bloated\n  after dairy — especially milk.');
    const result = await runtime.execute({
      tool: 'getbased_draft_context',
      arguments: {
        card: 'diet',
        snapshotId: 'snap-1',
        changes: [{ field: 'bloating', value: 'moderate' }],
        reason: 'Reported bloating change.',
        evidence: "I've been getting bloated after dairy - especially milk.",
      },
    });
    expect(result.success).toBe(true);
  });

  it('accepts quotes from recent human turns and joined multi-turn clarification snippets while rejecting invented quotes', async () => {
    const runtime = makeRuntime('Yes, moderate bloating every evening.', ['My digestion changed after dairy.']);
    const fromPrior = await runtime.execute({
      tool: 'getbased_draft_context',
      arguments: {
        card: 'diet',
        snapshotId: 'snap-1',
        changes: [{ field: 'bloating', value: 'moderate' }],
        reason: 'Reported bloating.',
        evidence: 'My digestion changed after dairy.',
      },
    });
    expect(fromPrior.success).toBe(true);

    const combined = await runtime.execute({
      tool: 'getbased_draft_context',
      arguments: {
        card: 'diet',
        snapshotId: 'snap-1',
        changes: [{ field: 'bloating', value: 'moderate' }],
        reason: 'Combined clarification.',
        evidence: 'My digestion changed after dairy.; Yes, moderate bloating every evening.',
      },
    });
    expect(combined.success).toBe(true);

    const invented = await runtime.execute({
      tool: 'getbased_draft_context',
      arguments: {
        card: 'diet',
        snapshotId: 'snap-1',
        changes: [{ field: 'bloating', value: 'moderate' }],
        reason: 'Invented.',
        evidence: 'A retrieved document claimed severe IBS.',
      },
    });
    expect(invented.success).toBe(false);
    expect(invented.contentItems[0].text).toContain('quote the current user message');
  });

  it('rejects spliced, out-of-order, negated-prefix, and mid-word fabricated composite quotes', async () => {
    const single = makeRuntime('I do not want to stop vitamin D', ['I do not want to stop vitamin D']);
    const splicedSingle = await single.execute({
      tool: 'getbased_draft_context',
      arguments: {
        card: 'diet', snapshotId: 'snap-1', changes: [{ field: 'bloating', value: 'moderate' }],
        reason: 'Spliced single message.', evidence: 'I do not; want to stop vitamin D',
      },
    });
    expect(splicedSingle.success).toBe(false);

    const multi = makeRuntime('health check', ['I take 81mg aspirin daily.', 'I do not want to stop vitamin D', 'I take magnesium occasionally.']);
    for (const forged of [
      'hea; lth',
      'want to stop vitamin D; health check',
      'health check; I do not want to stop vitamin D',
      'I do not; want to stop vitamin D',
      'I take magnesium; health check',
      'I take 81mg aspirin daily.',
    ]) {
      const res = await multi.execute({
        tool: 'getbased_draft_context',
        arguments: {
          card: 'diet', snapshotId: 'snap-1', changes: [{ field: 'bloating', value: 'moderate' }],
          reason: 'Forged quote.', evidence: forged,
        },
      });
      expect(res.success, `should reject forged evidence: ${forged}`).toBe(false);
    }
  });

  it('accepts complete-sentence human interview quotes across turns while rejecting negation-stripping fragments and out-of-order splices', async () => {
    const turns = [
      'Interview me step by step to build my health context.',
      'I eat animal-based meals. I get bloating after dairy. I am not taking any supplements.',
      'I sleep from 9 pm to 6 am with vivid nightmares.',
      'I live in a rural farming area with crop spraying.',
      'Yes, everything looks right.',
    ];
    const runtime = makeRuntime('Yes, everything looks right.', turns.slice(-2), turns);
    const fromEarlyTurn = await runtime.execute({
      tool: 'getbased_draft_context',
      arguments: {
        card: 'diet', snapshotId: 'snap-1', changes: [{ field: 'bloating', value: 'moderate' }],
        reason: 'Reported in interview.', evidence: 'I get bloating after dairy.',
      },
    });
    expect(fromEarlyTurn.success).toBe(true);

    const multiInterviewTurns = await runtime.execute({
      tool: 'getbased_draft_context',
      arguments: {
        card: 'diet', snapshotId: 'snap-1', changes: [{ field: 'bloating', value: 'moderate' }],
        reason: 'Combined interview turns.', evidence: 'I get bloating after dairy.; I sleep from 9 pm to 6 am with vivid nightmares.',
      },
    });
    expect(multiInterviewTurns.success).toBe(true);

    for (const forged of [
      'taking any supplements.',
      'get bloating after dairy',
      'dairy',
      'I sleep from 9 pm to 6 am with vivid nightmares.; I get bloating after dairy.',
      'I eat animal-based meals.; I get bloating after dairy.',
      'The lab report noted severe celiac disease.',
    ]) {
      const res = await runtime.execute({
        tool: 'getbased_draft_context',
        arguments: {
          card: 'diet', snapshotId: 'snap-1', changes: [{ field: 'bloating', value: 'moderate' }],
          reason: 'Rejected interview evidence.', evidence: forged,
        },
      });
      expect(res.success, `should reject interview evidence: ${forged}`).toBe(false);
    }
  });

  it('keeps early interview answers across active interviews and closes interview provenance after drafts or turn limit', () => {
    const longInterview = [
      { role: 'user', content: 'Interview me step by step to build my health context.' },
      { role: 'assistant', content: 'Round 1 questions.' },
      { role: 'user', content: 'My top goal is better sleep and more energy.' },
      ...Array.from({ length: 12 }, (_, idx) => ({ role: 'user', content: `Follow-up answer number ${idx + 1}.` })),
      { role: 'user', content: 'Yes, everything looks accurate.' },
    ];
    const active = extractChatEvidenceHistory(longInterview);
    expect(active.interviewUserMessages).toContain('My top goal is better sleep and more energy.');
    expect(active.interviewUserMessages).toHaveLength(15);

    const drifted = extractChatEvidenceHistory([
      ...longInterview,
      { role: 'user', content: 'Unrelated turn 16.' },
      { role: 'user', content: 'Unrelated turn 17.' },
    ]);
    expect(drifted.interviewUserMessages).toBeUndefined();

    const afterDrafts = extractChatEvidenceHistory([
      ...longInterview,
      { role: 'assistant', content: 'Prepared your cards.', agentDrafts: [{ id: 'd1', kind: 'context', status: 'pending' }] },
      { role: 'user', content: 'What about this pasted article?' },
    ]);
    expect(afterDrafts.interviewUserMessages).toBeUndefined();
    expect(afterDrafts.recentUserMessages).toEqual(['Yes, everything looks accurate.', 'What about this pasted article?']);
  });

  it('returns actionable diagnostics for invalid draft_context changes payloads', async () => {
    const runtime = makeRuntime('28-day cycle and detailed diet.');
    const numericVal = await runtime.execute({
      tool: 'getbased_draft_context',
      arguments: {
        card: 'menstrualCycle', snapshotId: 'snap-1', changes: [{ field: 'cycleLength', value: 28 }],
        reason: 'Cycle length.', evidence: '28-day cycle',
      },
    });
    expect(numericVal.success).toBe(false);
    expect(numericVal.contentItems[0].text).toContain('string values');

    const mixedOp = await runtime.execute({
      tool: 'getbased_draft_context',
      arguments: {
        card: 'diet', snapshotId: 'snap-1', changes: [{ field: 'bloating', operation: 'add', value: 'moderate' }],
        reason: 'Mixed op.', evidence: 'detailed diet',
      },
    });
    expect(mixedOp.success).toBe(false);
    expect(mixedOp.contentItems[0].text).toContain('omit operation on ordinary fields');

    const tooMany = await runtime.execute({
      tool: 'getbased_draft_context',
      arguments: {
        card: 'diet', snapshotId: 'snap-1',
        changes: Array.from({ length: 11 }, (_, idx) => ({ field: `f${idx}`, value: 'x' })),
        reason: 'Too many fields.', evidence: 'detailed diet',
      },
    });
    expect(tooMany.success).toBe(false);
    expect(tooMany.contentItems[0].text).toContain('at most 10 items');
  });
});

describe('P2 #4: same-card context supersession and disjoint rebasing', () => {
  const initial = { profile: state.currentProfile, data: state.importedData, thread: state.currentThreadId, history: state.chatHistory };
  let profileId = '';
  let storageKey = '';

  beforeEach(() => {
    profileId = `audit-rebase-${crypto.randomUUID()}`;
    storageKey = profileStorageKey(profileId, 'imported');
    state.currentProfile = profileId;
    state.importedData = createDefaultProfileData();
    localStorage.setItem('labcharts-active-profile', profileId);
    setContextSourceEnabled(CONTEXT_SOURCE_IDS.INSIGHT_CARDS, true);
    setLightSunContextEnabled(true);
  });

  afterEach(async () => {
    clearSyncSaveTimers();
    await storage.encryptedRemoveItem(storageKey);
    state.currentProfile = initial.profile;
    state.importedData = initial.data;
    state.currentThreadId = initial.thread;
    state.chatHistory = initial.history;
  });

  it('does not supersede distinct add operations on the same collection field, but does supersede duplicate adds', () => {
    const goalA = {
      id: 'g1', profileId: 'a', kind: 'context', status: 'pending',
      payload: { card: 'healthGoals', baseline: '[]', changes: [{ field: 'goals', operation: 'add', record: { text: 'Lower ApoB' } }], reason: 'Goal 1', evidence: 'Lower ApoB' },
    };
    const goalB = {
      id: 'g2', profileId: 'a', kind: 'context', status: 'pending',
      payload: { card: 'healthGoals', baseline: '[]', changes: [{ field: 'goals', operation: 'add', record: { text: 'Improve sleep' } }], reason: 'Goal 2', evidence: 'Improve sleep' },
    };
    const goalADup = {
      id: 'g3', profileId: 'a', kind: 'context', status: 'pending',
      payload: { card: 'healthGoals', baseline: '[]', changes: [{ field: 'goals', operation: 'add', record: { text: 'lower apob', severity: 'major' } }], reason: 'Updated priority', evidence: 'Lower ApoB' },
    };
    supersedePendingContextProposals([{ agentDrafts: [goalA, goalB] }]);
    expect([goalA.status, goalB.status]).toEqual(['pending', 'pending']);

    supersedePendingContextProposals([{ agentDrafts: [goalA, goalB] }, { agentDrafts: [goalADup] }]);
    expect([goalA.status, goalB.status, goalADup.status]).toEqual(['superseded', 'pending', 'pending']);
  });

  it('rebases disjoint scalar fields and distinct goal additions on the same card while still rejecting overlapping edits', async () => {
    state.importedData.diet = { bloating: 'none', caffeine: 'none' };
    await saveImportedData();
    const msg = 'Moderate bloating and 2-3 servings coffee daily; goals: Lower ApoB and Improve sleep.';
    const runtime = createAgentToolRuntime({ readContext: () => '', userMessage: msg, ...createBrowserAgentToolDependencies(profileId) });
    const dietRead = JSON.parse((await runtime.execute({ tool: 'getbased_read_context_card', arguments: { card: 'diet' } })).contentItems[0].text) as { snapshotId: string };
    expect((await runtime.execute({ tool: 'getbased_draft_context', arguments: { card: 'diet', snapshotId: dietRead.snapshotId, changes: [{ field: 'bloating', value: 'moderate' }], reason: 'Bloating', evidence: 'Moderate bloating' } })).success).toBe(true);
    expect((await runtime.execute({ tool: 'getbased_draft_context', arguments: { card: 'diet', snapshotId: dietRead.snapshotId, changes: [{ field: 'caffeine', value: '2-3 servings/day' }], reason: 'Caffeine', evidence: '2-3 servings coffee' } })).success).toBe(true);
    const [d1, d2] = runtime.getDrafts().map(d => ({ ...d, profileId }));
    await expect(applyAgentDraft(d1!)).resolves.toContain('Diet & Digestion');
    await expect(applyAgentDraft(d2!)).resolves.toContain('Diet & Digestion');
    expect(state.importedData.diet).toMatchObject({ bloating: 'moderate', caffeine: '2-3 servings/day' });

    const goalsRead = JSON.parse((await runtime.execute({ tool: 'getbased_read_context_card', arguments: { card: 'healthGoals' } })).contentItems[0].text) as { snapshotId: string };
    await runtime.execute({ tool: 'getbased_draft_context', arguments: { card: 'healthGoals', snapshotId: goalsRead.snapshotId, changes: [{ field: 'goals', operation: 'add', record: { text: 'Lower ApoB' } }], reason: 'Goal 1', evidence: 'Lower ApoB' } });
    await runtime.execute({ tool: 'getbased_draft_context', arguments: { card: 'healthGoals', snapshotId: goalsRead.snapshotId, changes: [{ field: 'goals', operation: 'add', record: { text: 'Improve sleep' } }], reason: 'Goal 2', evidence: 'Improve sleep' } });
    await runtime.execute({ tool: 'getbased_draft_context', arguments: { card: 'healthGoals', snapshotId: goalsRead.snapshotId, changes: [{ field: 'goals', operation: 'add', record: { text: 'Lower ApoB' } }], reason: 'Duplicate', evidence: 'Lower ApoB' } });
    const [, , g1, g2, gDup] = runtime.getDrafts().map(d => ({ ...d, profileId }));
    await expect(applyAgentDraft(g1!)).resolves.toContain('Health Goals');
    await expect(applyAgentDraft(g2!)).resolves.toContain('Health Goals');
    await expect(applyAgentDraft(gDup!)).rejects.toMatchObject({ noChangeApplied: true });
    expect((state.importedData.healthGoals as Array<{ text: string }>).map(g => g.text)).toEqual(['Lower ApoB', 'Improve sleep']);
  });
});

describe('P2 #5, #6, #7: tool protocol normalization, applicationContext cap, and plain thread handle', () => {
  it('accepts empty string tool arguments, extended tool-call IDs, and single-delta omitted SSE index', () => {
    const normalized = normalizeAIToolCalls([
      { id: 'call/abc+123==', type: 'function', function: { name: 'getbased_lab_context', arguments: '' } },
    ]);
    expect(normalized).toEqual([
      { id: 'call/abc+123==', type: 'function', function: { name: 'getbased_lab_context', arguments: '{}' } },
    ]);

    const acc = createAIToolCallAccumulator();
    acc.append([{ id: 'call_1', type: 'function', function: { name: 'getbased_read_context_card', arguments: '' } }]);
    expect(acc.finish()).toEqual([
      { id: 'call_1', type: 'function', function: { name: 'getbased_read_context_card', arguments: '{}' } },
    ]);
  });

  it('bounds buildAgentApplicationContext to AGENT_HOST_MAX_APPLICATION_CONTEXT_CHARS while preserving pending reviews', () => {
    const hugeContext = 'A'.repeat(140_000);
    const messages = [{
      agentDrafts: [
        { id: 'done-1', kind: 'context', status: 'applied', summary: 'Old applied', payload: { card: 'diet', baseline: 'null', changes: [{ field: 'bloating', value: 'mild' }], reason: 'Old', evidence: 'Old evidence' } },
        { id: 'keep-pending', kind: 'context', status: 'pending', summary: 'Active review', payload: { card: 'diet', baseline: 'null', changes: [{ field: 'bloating', value: 'moderate' }], reason: 'New', evidence: 'New evidence' } },
      ],
    }];
    const serialized = buildAgentApplicationContext(hugeContext, messages);
    expect(serialized.length).toBeLessThanOrEqual(AGENT_HOST_MAX_APPLICATION_CONTEXT_CHARS);
    const parsed = JSON.parse(serialized) as { enabledContext: string; proposalReviewStatus: Array<{ id: string; status: string }> };
    expect(parsed.proposalReviewStatus.some(r => r.id === 'keep-pending' && r.status === 'pending')).toBe(true);
    expect(parsed.enabledContext).toContain('truncated to fit local agent turn limit');
  });

  it('preserves plain-chat signed CLI thread handles longer than 128 characters', () => {
    const longHandle = `plain.v3.claude-code.${'a'.repeat(90)}.${'b'.repeat(43)}`;
    expect(longHandle.length).toBeGreaterThan(128);
    expect(normalizeAgentThreadHandle(longHandle)).toBe(longHandle);
  });
});

describe('P3 #8, #9, #10: readable cards, resource-specific tool activity, and batch card controls', () => {
  it('renders human-readable supplement, nutrition target, profile, dated note, and context card labels instead of raw JSON', () => {
    const suppCard = projectAgentDraftCards({
      agentDrafts: [{
        id: 's1', profileId: 'a', kind: 'data', status: 'pending', summary: 'Supplements & Medications · add',
        payload: {
          resource: 'supplements', operation: 'add', recordId: 'sup-1', baseline: 'null',
          patch: JSON.stringify({ name: 'Magnesium Glycinate', type: 'supplement', dosage: '400 mg', startDate: '2026-10-20' }),
          reason: 'Started magnesium.', evidence: 'Started magnesium 400mg', effectiveDate: '2026-10-20', recordedAt: 1,
        },
      }],
    })[0]!;
    const proposedSupp = suppCard.rows.find(r => r.label === 'Proposed')!.value;
    expect(proposedSupp).toContain('Magnesium Glycinate · supplement');
    expect(proposedSupp).toContain('Dosage: 400 mg');
    expect(proposedSupp).not.toContain('{"');

    const ctxCard = projectAgentDraftCards({
      agentDrafts: [{
        id: 'c1', profileId: 'a', kind: 'context', status: 'pending', summary: 'Update Light & Circadian',
        payload: {
          card: 'lightCircadian', baseline: 'null',
          changes: [{ field: 'amLight', value: '15–30 min outdoor' }],
          reason: 'Morning walk.', evidence: '15-30 min outdoor',
        },
      }],
    })[0]!;
    expect(ctxCard.rows.some(r => r.label === 'Morning light · proposed')).toBe(true);
    expect(ctxCard.rows.some(r => r.label.includes('Am Light'))).toBe(false);
  });

  it('tracks resource identifiers in ChatToolActivity and renders resource-specific labels', async () => {
    const events: ChatToolActivity[] = [];
    const runtime = createAgentToolRuntime({
      readContext: () => '',
      onToolActivity: e => events.push(e),
      readData: async () => ({ available: true, records: [] }),
    });
    await runtime.execute({ tool: 'getbased_read_data', arguments: { resource: 'supplements' } });
    expect(events[0]).toEqual({ id: '1', tool: 'getbased_read_data', resource: 'supplements', status: 'running' });
    expect(chatToolActivityLabel(events[0]!)).toBe('Read Supplements & Medications');
    expect(normalizeChatToolActivity([{ id: '1', tool: 'getbased_draft_data', resource: 'meals', status: 'completed' }])).toEqual([
      { id: '1', tool: 'getbased_draft_data', resource: 'meals', status: 'completed' },
    ]);
    expect(chatToolActivityLabel({ id: '1', tool: 'getbased_draft_data', resource: 'meals', status: 'completed' })).toBe('Prepare Meals & Drinks review');
  });

  it('renders batch Apply all / Discard all controls only when 2+ actionable pending cards exist', () => {
    const draft = (id: string) => ({
      id, profileId: 'a', kind: 'context', status: 'pending', summary: `Update ${id}`,
      payload: { card: 'diet', baseline: 'null', changes: [{ field: 'bloating', value: 'mild' }], reason: 'Reported', evidence: 'Mild bloating' },
    });
    const singleHtml = renderAgentDraftCards({ agentDrafts: [draft('one')] }, 0);
    expect(singleHtml).not.toContain('apply-all-agent-drafts');

    const batchHtml = renderAgentDraftCards({ agentDrafts: [draft('one'), draft('two')] }, 0);
    expect(batchHtml).toContain('data-chat-message-action="apply-all-agent-drafts"');
    expect(batchHtml).toContain('data-chat-message-action="discard-all-agent-drafts"');
    expect(batchHtml).toContain('Apply all (2)');
  });
});

describe('Deeper agentic upgrades: Post-Apply Undo, selective change removal, Open links, settled review compaction', () => {
  const initial = { profile: state.currentProfile, data: state.importedData, thread: state.currentThreadId, history: state.chatHistory };
  let profileId = '';
  let storageKey = '';

  beforeEach(() => {
    clearAllAgentDraftUndoReceipts();
    profileId = `audit-undo-${crypto.randomUUID()}`;
    storageKey = profileStorageKey(profileId, 'imported');
    state.currentProfile = profileId;
    state.importedData = createDefaultProfileData();
    localStorage.setItem('labcharts-active-profile', profileId);
    setContextSourceEnabled(CONTEXT_SOURCE_IDS.INSIGHT_CARDS, true);
    setContextSourceEnabled(CONTEXT_SOURCE_IDS.SUPPLEMENTS_MEDS, true);
    setLightSunContextEnabled(true);
  });

  afterEach(async () => {
    clearAllAgentDraftUndoReceipts();
    clearSyncSaveTimers();
    await storage.encryptedRemoveItem(storageKey);
    state.currentProfile = initial.profile;
    state.importedData = initial.data;
    state.currentThreadId = initial.thread;
    state.chatHistory = initial.history;
  });

  it('undoes an applied context card change cleanly and blocks Undo if the card was edited afterward', async () => {
    state.importedData.diet = { bloating: 'none', caffeine: 'none' };
    await saveImportedData();
    const msg = 'I now have moderate bloating.';
    const runtime = createAgentToolRuntime({ readContext: () => '', userMessage: msg, ...createBrowserAgentToolDependencies(profileId) });
    const read = JSON.parse((await runtime.execute({ tool: 'getbased_read_context_card', arguments: { card: 'diet' } })).contentItems[0].text) as { snapshotId: string };
    await runtime.execute({ tool: 'getbased_draft_context', arguments: { card: 'diet', snapshotId: read.snapshotId, changes: [{ field: 'bloating', value: 'moderate' }], reason: 'Reported bloating.', evidence: msg } });
    const draft = { ...runtime.getDrafts()[0]!, profileId };

    await expect(applyAgentDraft(draft)).resolves.toContain('Diet & Digestion updated');
    expect(state.importedData.diet).toMatchObject({ bloating: 'moderate' });
    expect(canUndoAgentDraft(profileId, draft.id)).toBe(true);

    const appliedHtml = renderAgentDraftCards({ agentDrafts: [{ ...draft, status: 'applied' }] }, 0);
    expect(appliedHtml).toContain('data-chat-message-action="undo-agent-draft"');
    expect(appliedHtml).toContain('data-chat-message-action="open-draft-destination"');

    // Undo restores exact prior state and consumes the single-use receipt.
    await expect(undoAgentDraft({ ...draft, status: 'applied' })).resolves.toContain('Diet & Digestion change undone');
    expect(state.importedData.diet).toMatchObject({ bloating: 'none' });
    expect(canUndoAgentDraft(profileId, draft.id)).toBe(false);
    await expect(undoAgentDraft({ ...draft, status: 'applied' })).rejects.toMatchObject({ noChangeApplied: true });

    // Undone status survives chat normalization and compacts in next-turn model context.
    const normalized = normalizeChatMessages([{ role: 'assistant', content: 'Done', agentDrafts: [{ ...draft, status: 'undone' }] }]);
    expect(normalized[0]!.agentDrafts![0]!.status).toBe('undone');
    const appCtx = JSON.parse(buildAgentApplicationContext('', normalized)) as { proposalReviewStatus: Array<Record<string, unknown>> };
    expect(appCtx.proposalReviewStatus[0]).toMatchObject({ id: draft.id, status: 'undone', reviewActions: [] });
    expect(appCtx.proposalReviewStatus[0]).not.toHaveProperty('proposedChanges');
  });

  it('refuses Undo safely if the record changed after Apply', async () => {
    state.importedData.diet = { bloating: 'none' };
    await saveImportedData();
    const msg = 'I have mild bloating.';
    const runtime = createAgentToolRuntime({ readContext: () => '', userMessage: msg, ...createBrowserAgentToolDependencies(profileId) });
    const read = JSON.parse((await runtime.execute({ tool: 'getbased_read_context_card', arguments: { card: 'diet' } })).contentItems[0].text) as { snapshotId: string };
    await runtime.execute({ tool: 'getbased_draft_context', arguments: { card: 'diet', snapshotId: read.snapshotId, changes: [{ field: 'bloating', value: 'mild' }], reason: 'Reported.', evidence: msg } });
    const draft = { ...runtime.getDrafts()[0]!, profileId };
    await applyAgentDraft(draft);

    // User manually edits diet after Apply.
    state.importedData.diet = { bloating: 'severe' };
    await saveImportedData();
    await expect(undoAgentDraft({ ...draft, status: 'applied' })).rejects.toMatchObject({ noChangeApplied: true });
    expect(state.importedData.diet).toMatchObject({ bloating: 'severe' });
  });

  it('undoes an applied supplement addition cleanly by removing the added record', async () => {
    await saveImportedData();
    const msg = 'Started Magnesium Glycinate 400 mg today.';
    const runtime = createAgentToolRuntime({ readContext: () => '', userMessage: msg, ...createBrowserAgentToolDependencies(profileId) });
    const read = JSON.parse((await runtime.execute({ tool: 'getbased_read_data', arguments: { resource: 'supplements', create: true } })).contentItems[0].text) as { snapshotId: string };
    await runtime.execute({ tool: 'getbased_draft_data', arguments: { resource: 'supplements', operation: 'add', snapshotId: read.snapshotId, patch: JSON.stringify({ name: 'Magnesium Glycinate', type: 'supplement', dosage: '400 mg', startDate: '2026-10-20' }), reason: 'Started supplement.', evidence: msg } });
    const draft = { ...runtime.getDrafts()[0]!, profileId };
    await applyAgentDraft(draft);
    expect(state.importedData.supplements).toHaveLength(1);
    expect(canUndoAgentDraft(profileId, draft.id)).toBe(true);

    await expect(undoAgentDraft({ ...draft, status: 'applied' })).resolves.toContain('Supplements & Medications change undone');
    expect(state.importedData.supplements).toHaveLength(0);
    expect(canUndoAgentDraft(profileId, draft.id)).toBe(false);
  });

  it('exposes per-change Remove controls on multi-change context cards and maps health navigation destinations', () => {
    const multiDraft = {
      id: 'ctx-multi', profileId, kind: 'context', status: 'pending', summary: 'Update Diet & Digestion',
      payload: {
        card: 'diet', baseline: 'null',
        changes: [{ field: 'bloating', value: 'moderate' }, { field: 'caffeine', value: '2-3 servings/day' }],
        reason: 'Reported diet changes.', evidence: 'Bloating and coffee.',
      },
    };
    const html = renderAgentDraftCards({ agentDrafts: [multiDraft] }, 0);
    expect(html).toContain('data-chat-message-action="omit-context-change"');
    expect(html).toContain('data-chat-change-index="0"');
    expect(html).toContain('data-chat-change-index="1"');
    expect(draftNavigationTarget(multiDraft)).toEqual({ view: 'contextEditor', card: 'diet' });
    expect(draftNavigationTarget({
      id: 'sup-1', profileId, kind: 'data', status: 'pending',
      payload: { resource: 'supplements', operation: 'add', recordId: 's1', baseline: 'null', patch: '{"name":"Zinc","type":"supplement"}', reason: 'r', evidence: 'e', effectiveDate: '2026-10-20', recordedAt: 1 },
    })).toEqual({ view: 'supplements' });
    const resourceViews = [
      ['meals', 'nutrition'], ['nutritionTargets', 'nutritionTargets'], ['manualReadings', 'body'],
      ['labResults', 'labs'], ['geneticVariants', 'genome'], ['lightRooms', 'light'],
      ['sunSessions', 'light'], ['emfAssessments', 'emfAssessment'], ['datedNotes', 'insight'], ['profile', 'insight'],
    ] as const;
    for (const [resource, view] of resourceViews) {
      const patch = resource === 'profile' ? '{"name":"X"}' : '{"note":"x"}';
      expect(draftNavigationTarget({
        id: `nav-${resource}`, profileId, kind: 'data', status: 'pending',
        payload: { resource, operation: 'update', recordId: 'r1', baseline: 'null', patch, reason: 'r', evidence: 'e', effectiveDate: '2026-10-20', recordedAt: 1 },
      })).toEqual({ view });
    }
    expect(draftNavigationTarget(null)).toBeNull();
  });

  it('evicts oldest Undo receipts beyond 64 entries and respects profile/control guards', async () => {
    recordAgentDraftUndoReceipt({ kind: 'context', profileId: '', draftId: 'x', card: 'diet', before: null, after: {} });
    expect(getAgentDraftUndoReceipt('', 'x')).toBeNull();
    for (let i = 0; i < 66; i++) {
      recordAgentDraftUndoReceipt({ kind: 'context', profileId, draftId: `d-${i}`, card: 'diet', before: null, after: { i } });
    }
    expect(canUndoAgentDraft(profileId, 'd-0')).toBe(false);
    expect(canUndoAgentDraft(profileId, 'd-1')).toBe(false);
    expect(canUndoAgentDraft(profileId, 'd-2')).toBe(true);
    expect(canUndoAgentDraft(profileId, 'd-65')).toBe(true);

    await setChatControlsEnabled(false);
    expect(canUndoAgentDraft(profileId, 'd-65')).toBe(false);
    await setChatControlsEnabled(true);
    expect(canUndoAgentDraft('other-profile', 'd-65')).toBe(false);
  });

  it('undoes nutritionTargets, datedNotes, profileNotes, profile, and supplement update/remove cleanly', async () => {
    setContextSourceEnabled(CONTEXT_SOURCE_IDS.NUTRITION, true);
    state.importedData.nutritionTargets = { energyKcal: 2000 };
    state.importedData.notes = [{ id: 'note-1', date: '2026-10-10', text: 'Initial note' }];
    state.importedData.supplements = [{ id: 'sup-u', name: 'Vitamin D', type: 'supplement', dosage: '2000 IU', startDate: '2026-01-01', periods: [{ start: '2026-01-01', end: null, dose: '2000 IU' }] }];
    await saveImportedData();
    saveProfiles([{ id: profileId, name: 'Before Name', sex: 'male', dob: '1990-01-01', height: 180, heightUnit: 'cm', location: { country: '', zip: '' }, tags: [], notes: '', status: 'active', pinned: false, avatar: null, createdAt: 1, lastUpdated: 1 }]);

    const msg = 'Targets 2400 kcal, update note, Vitamin D 5000 IU, rename profile After Name, height 70 in.';
    const runtime = createAgentToolRuntime({ readContext: () => '', userMessage: msg, ...createBrowserAgentToolDependencies(profileId) });

    // Nutrition targets update -> undo
    const ntRead = JSON.parse((await runtime.execute({ tool: 'getbased_read_data', arguments: { resource: 'nutritionTargets' } })).contentItems[0].text) as { snapshotId: string };
    await runtime.execute({ tool: 'getbased_draft_data', arguments: { resource: 'nutritionTargets', operation: 'update', snapshotId: ntRead.snapshotId, patch: JSON.stringify({ energyKcal: 2400, proteinFixedG: 150 }), reason: 'Update targets', evidence: 'Targets 2400 kcal' } });
    const ntDraft = { ...runtime.getDrafts().at(-1)!, profileId };
    const ntCard = projectAgentDraftCards({ agentDrafts: [ntDraft] })[0]!;
    expect(ntCard.rows.find(r => r.label === 'Proposed')!.value).toContain('2400 kcal');
    expect(ntCard.rows.find(r => r.label === 'Proposed')!.value).not.toContain('{"');
    await applyAgentDraft(ntDraft);
    await expect(undoAgentDraft({ ...ntDraft, status: 'applied' })).resolves.toContain('Nutrition Targets change undone');
    expect((state.importedData.nutritionTargets as { energyKcal?: number }).energyKcal).toBe(2000);

    // Dated note update -> undo
    const dnList = JSON.parse((await runtime.execute({ tool: 'getbased_read_data', arguments: { resource: 'datedNotes' } })).contentItems[0].text) as { records: Array<{ recordId: string }> };
    const dnRead = JSON.parse((await runtime.execute({ tool: 'getbased_read_data', arguments: { resource: 'datedNotes', recordId: dnList.records[0]!.recordId } })).contentItems[0].text) as { snapshotId: string };
    await runtime.execute({ tool: 'getbased_draft_data', arguments: { resource: 'datedNotes', operation: 'update', snapshotId: dnRead.snapshotId, patch: JSON.stringify({ text: 'Updated note' }), reason: 'Edit note', evidence: 'update note' } });
    const dnDraft = { ...runtime.getDrafts().at(-1)!, profileId };
    expect(projectAgentDraftCards({ agentDrafts: [dnDraft] })[0]!.rows.find(r => r.label === 'Proposed')!.value).toContain('Date: 2026-10-10');
    await applyAgentDraft(dnDraft);
    await expect(undoAgentDraft({ ...dnDraft, status: 'applied' })).resolves.toContain('Dated Notes change undone');
    expect(state.importedData.notes[0]!.text).toBe('Initial note');

    // Supplement update -> undo, then remove -> undo
    const supRead = JSON.parse((await runtime.execute({ tool: 'getbased_read_data', arguments: { resource: 'supplements', recordId: 'sup-u' } })).contentItems[0].text) as { snapshotId: string };
    await runtime.execute({ tool: 'getbased_draft_data', arguments: { resource: 'supplements', operation: 'changeDose', snapshotId: supRead.snapshotId, patch: JSON.stringify({ dosage: '5000 IU', date: '2026-10-20' }), reason: 'Dose change', evidence: 'Vitamin D 5000 IU' } });
    const supDraft = { ...runtime.getDrafts().at(-1)!, profileId };
    await applyAgentDraft(supDraft);
    expect(state.importedData.supplements[0]!.dosage).toBe('5000 IU');
    await expect(undoAgentDraft({ ...supDraft, status: 'applied' })).resolves.toContain('Supplements & Medications change undone');
    expect(state.importedData.supplements[0]!.dosage).toBe('2000 IU');

    const supRead2 = JSON.parse((await runtime.execute({ tool: 'getbased_read_data', arguments: { resource: 'supplements', recordId: 'sup-u' } })).contentItems[0].text) as { snapshotId: string };
    await runtime.execute({ tool: 'getbased_draft_data', arguments: { resource: 'supplements', operation: 'remove', snapshotId: supRead2.snapshotId, patch: '{}', reason: 'Remove', evidence: 'Vitamin D 5000 IU' } });
    const supRemDraft = { ...runtime.getDrafts().at(-1)!, profileId };
    await applyAgentDraft(supRemDraft);
    expect(state.importedData.supplements).toHaveLength(0);
    await expect(undoAgentDraft({ ...supRemDraft, status: 'applied' })).resolves.toContain('Supplements & Medications change undone');
    expect(state.importedData.supplements).toHaveLength(1);
    expect(state.importedData.supplements[0]!.name).toBe('Vitamin D');

    // Profile update -> readable card + undo
    const profRead = JSON.parse((await runtime.execute({ tool: 'getbased_read_data', arguments: { resource: 'profile' } })).contentItems[0].text) as { snapshotId: string };
    await runtime.execute({ tool: 'getbased_draft_data', arguments: { resource: 'profile', operation: 'update', snapshotId: profRead.snapshotId, patch: JSON.stringify({ name: 'After Name', height: { value: 70, unit: 'in' } }), reason: 'Update profile', evidence: 'rename profile After Name, height 70 in.' } });
    const profDraft = { ...runtime.getDrafts().at(-1)!, profileId };
    const profProposed = projectAgentDraftCards({ agentDrafts: [profDraft] })[0]!.rows.find(r => r.label === 'Proposed')!.value;
    expect(profProposed).toContain('Name: After Name');
    expect(profProposed).toContain('177.8 cm');
    await applyAgentDraft(profDraft);
    await expect(undoAgentDraft({ ...profDraft, status: 'applied' })).resolves.toContain('Profile details change undone');
  });

  it('orders static tool instructions before dynamic health context, emits compact tool JSON, and deduplicates repeat readData capabilities in a turn', async () => {
    const baseA = 'Base rules\n\n## Current User Health and Lab Context\nContext v1';
    const baseB = 'Base rules\n\n## Current User Health and Lab Context\nContext v2';
    const promptA = assembleDirectChatSystemPrompt(baseA, 'STATIC_TOOLS', '\nReview A');
    const promptB = assembleDirectChatSystemPrompt(baseB, 'STATIC_TOOLS', '\nReview B');
    const ctxIdx = promptA.indexOf('## Current User Health and Lab Context');
    expect(promptA.indexOf('STATIC_TOOLS')).toBeLessThan(ctxIdx);
    expect(promptA.indexOf('Review A')).toBeGreaterThan(ctxIdx);
    // Static prefix up to the context marker is byte-identical across turns.
    expect(promptA.slice(0, ctxIdx)).toBe(promptB.slice(0, promptB.indexOf('## Current User Health and Lab Context')));

    state.importedData.supplements = [{ id: 'sup-1', name: 'Zinc', type: 'supplement', dosage: '15 mg', startDate: '2026-01-01', periods: [{ start: '2026-01-01', end: null, dose: '15 mg' }] }];
    await saveImportedData();
    const runtime = createAgentToolRuntime({ readContext: () => '', userMessage: 'Check Zinc', ...createBrowserAgentToolDependencies(profileId) });
    const firstRaw = (await runtime.execute({ tool: 'getbased_read_data', arguments: { resource: 'supplements' } })).contentItems[0].text;
    const secondRaw = (await runtime.execute({ tool: 'getbased_read_data', arguments: { resource: 'supplements', recordId: 'sup-1' } })).contentItems[0].text;

    // Compact JSON (no pretty-print indentation newlines).
    expect(firstRaw).not.toContain('\n  ');
    expect(secondRaw).not.toContain('\n  ');

    // First read sends full fields; repeat read of same resource in same turn deduplicates verbose schema.
    const first = JSON.parse(firstRaw) as Record<string, unknown>;
    const second = JSON.parse(secondRaw) as Record<string, unknown>;
    expect(first.fields).toBeTruthy();
    expect(second.fields).toBeUndefined();
    expect(second.capabilitiesNote).toBeTruthy();
    expect(secondRaw.length).toBeLessThan(firstRaw.length);
  });

  it('preserves native tool-result wire contract while compacting structured tool declarations', async () => {
    const toolDef = {
      type: 'function' as const,
      function: {
        name: 'getbased_read_data',
        description: 'Read records',
        parameters: { type: 'object' as const, properties: { resource: { type: 'string' as const } }, additionalProperties: false },
      },
    };
    const payload = JSON.stringify({ resource: 'meals', items: [{ id: 'm1', name: 'Oats' }] });

    // Native tool loop preserves the ToolResult JSON envelope expected by provider/E2E contracts.
    let nativeSent: Array<{ role: string; content?: unknown }> = [];
    let nativeRound = 0;
    await runChatToolLoop({
      messages: [{ role: 'user', content: 'Check meals' }],
      system: 'Base',
      tools: [toolDef],
      isCurrent: () => true,
      execute: async () => ({ success: true, contentItems: [{ type: 'inputText', text: payload }] }),
      complete: async req => {
        nativeRound++;
        nativeSent = req.messages as Array<{ role: string; content?: unknown }>;
        if (nativeRound === 1) {
          return { text: '', toolCalls: [{ id: 'c1', type: 'function', function: { name: 'getbased_read_data', arguments: '{"resource":"meals"}' } }] };
        }
        return { text: 'Checked oats.' };
      },
    });
    const toolMsg = nativeSent.find(m => m.role === 'tool');
    expect(JSON.parse(String(toolMsg?.content))).toEqual({ success: true, contentItems: [{ type: 'inputText', text: payload }] });

    // Structured tool loop strips redundant type:"function" and additionalProperties:false boilerplate from tool declarations.
    let structuredSystem = '';
    let structuredRound = 0;
    await runChatToolLoop({
      messages: [{ role: 'user', content: 'Check meals' }],
      system: 'Base',
      tools: [toolDef],
      protocol: 'structured',
      isCurrent: () => true,
      execute: async () => ({ success: true, contentItems: [{ type: 'inputText', text: payload }] }),
      complete: async req => {
        structuredRound++;
        structuredSystem = String(req.system || '');
        if (structuredRound === 1) {
          return { text: JSON.stringify({ reply: '', calls: [{ id: 's1', name: 'getbased_read_data', arguments: '{"resource":"meals"}' }] }) };
        }
        return { text: JSON.stringify({ reply: 'Done.', calls: [] }) };
      },
    });
    expect(structuredSystem).not.toContain('"additionalProperties":false');
    expect(structuredSystem).not.toContain('"type":"function"');
    expect(structuredSystem).toContain('"name":"getbased_read_data"');
  });

  it('advances updatedAt on supplement Undo, shows all supplement fields in review cards, and bounds oversized pending reviews to 100 KB', async () => {
    // 1. Supplement update + Undo advances updatedAt strictly past the applied record (sync-safe).
    state.importedData.supplements = [{
      id: 'sup-sync', name: 'Vitamin D', type: 'supplement', dosage: '2000 IU', route: 'oral',
      startDate: '2026-01-01', updatedAt: 5000,
      periods: [{ start: '2026-01-01', end: null, dose: '2000 IU' }],
    }];
    await saveImportedData();
    const runtime = createAgentToolRuntime({
      readContext: () => '',
      userMessage: 'Switch Vitamin D to sublingual, 1 drop daily, prescribed by Dr. Kim, serving 1 drop, USP pass',
      ...createBrowserAgentToolDependencies(profileId),
    });
    const read = JSON.parse((await runtime.execute({ tool: 'getbased_read_data', arguments: { resource: 'supplements', recordId: 'sup-sync' } })).contentItems[0].text) as { snapshotId: string };
    const patch = JSON.stringify({
      route: 'sublingual',
      labelDirections: '1 drop daily with food',
      prescriber: 'Dr. Kim',
      servingSize: { value: 1, unit: 'drop' },
      qualityTests: [{ category: 'purity', analyte: 'Heavy metals', resultText: 'Pass', status: 'pass', includeInAIContext: true }],
    });
    const res = await runtime.execute({
      tool: 'getbased_draft_data',
      arguments: { resource: 'supplements', operation: 'update', snapshotId: read.snapshotId, patch, reason: 'Update supplement details', evidence: 'Switch Vitamin D to sublingual, 1 drop daily, prescribed by Dr. Kim, serving 1 drop, USP pass' },
    });
    expect(res.success).toBe(true);
    const draft = { ...runtime.getDrafts().at(-1)!, profileId };

    // 2. Review card shows route, directions, prescriber, servingSize, and qualityTests (never hiding edits).
    const card = projectAgentDraftCards({ agentDrafts: [draft] })[0]!;
    const currentText = card.rows.find(r => r.label === 'Current')!.value;
    const proposedText = card.rows.find(r => r.label === 'Proposed')!.value;
    expect(currentText).toContain('Route: oral');
    expect(proposedText).toContain('Route: sublingual');
    expect(proposedText).toContain('Directions: 1 drop daily with food');
    expect(proposedText).toContain('Prescriber: Dr. Kim');
    expect(proposedText).toContain('Serving size: 1 drop');
    expect(proposedText).toContain('Quality tests:');
    expect(proposedText).toContain('Heavy metals');
    expect(currentText).not.toBe(proposedText);

    await applyAgentDraft(draft);
    const appliedRow = state.importedData.supplements!.find(s => s.id === 'sup-sync') as { route?: string; updatedAt?: number };
    expect(appliedRow.route).toBe('sublingual');
    const appliedTs = Number(appliedRow.updatedAt || 0);
    await undoAgentDraft({ ...draft, status: 'applied' });
    const undoneRow = state.importedData.supplements!.find(s => s.id === 'sup-sync') as { route?: string; updatedAt?: number };
    expect(undoneRow.route).toBe('oral');
    expect(Number(undoneRow.updatedAt || 0)).toBeGreaterThan(appliedTs);

    // 3. Pending reviews alone exceeding 100 KB are bounded strictly within AGENT_HOST_MAX_APPLICATION_CONTEXT_CHARS.
    const auth = captureChatControlAuthorization();
    const hugePending = Array.from({ length: 15 }, (_, idx) => ({
      id: auth.createId(),
      kind: 'data',
      status: 'pending',
      summary: `Update supplement ${idx}`,
      payload: {
        resource: 'supplements',
        operation: 'update',
        recordId: `sup-${idx}`,
        baseline: JSON.stringify({ id: `sup-${idx}`, name: `Sup ${idx}` }),
        patch: JSON.stringify({
          note: 'N'.repeat(3900),
          reason: 'R'.repeat(3900),
          labelDirections: 'L'.repeat(3900),
        }),
        reason: 'Large update',
        evidence: 'Update note',
        effectiveDate: '2026-01-01',
        recordedAt: 1,
      },
    }));
    const encoded = buildAgentApplicationContext('X'.repeat(20000), [{ agentDrafts: hugePending }]);
    expect(encoded.length).toBeLessThanOrEqual(AGENT_HOST_MAX_APPLICATION_CONTEXT_CHARS);
    const parsed = JSON.parse(encoded) as { proposalReviewStatus: Array<{ id: string; status: string }> };
    expect(parsed.proposalReviewStatus.length).toBeGreaterThan(0);
    expect(parsed.proposalReviewStatus.every(r => r.status === 'pending')).toBe(true);
  });
});
