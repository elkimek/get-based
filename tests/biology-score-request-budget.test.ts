// @vitest-environment node
import './_node-shim.js';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAgentHostService } from '../lib/agent-host-service.js';
import { AGENT_HOST_MAX_PROMPT_CHARS } from '../shared/agent-host-protocol.js';
import { state } from '../js/state.js';
import { getActiveData, invalidateActiveDataCache } from '../js/data.js';
import { computeBiologyScoreAssessments } from '../js/biology-scores.js';
import { configureBiologyScoreAIDeps, generateBiologyScoreAIAnswers, generateBiologyScoreAIAnswer, scoreLine } from '../js/biology-score-ai.js';
import { configureBiologyScoreContextAIDeps, generateBiologyScoreContextReview } from '../js/biology-score-context-ai.js';

const answer = { summary: 'The pattern varies across dates. Check the available core markers.', explanation: '## Main signal\nReview the supplied ranges.\n## Context\nResults span several dates.\n## Next check\nCompare the core markers together.' };
type BudgetRequest={jsonSchema:{properties:Record<string,unknown>};messages:Array<{content:string}>;maxTokens:number;consentKind?:unknown};
type BudgetCall=(options:BudgetRequest)=>{text:string}|Promise<{text:string}>;
let previous:ReturnType<typeof configureBiologyScoreAIDeps>|null|undefined;
beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-09-16T12:00:00Z'));
  state.profileSex = 'male'; state.profileDob = '1987-11-22'; state.rangeMode = 'optimal'; state.unitSystem = 'EU';
  (state as {importedData:unknown}).importedData = (JSON.parse as (text:unknown)=>unknown)(readFileSync(new URL('../data/demo-male.json', import.meta.url)));
  invalidateActiveDataCache();
});
afterEach(() => { if (previous) configureBiologyScoreAIDeps(previous); previous = null; vi.restoreAllMocks(); });
function profileAcrossDates() {
  const data = getActiveData(); data.dates = ['2025-06-01', '2025-12-01', '2026-04-01', '2026-08-01'];
  let index = 0;
  for (const category of Object.values(data.categories)) for (const marker of Object.values(category.markers)) {
    const value = marker.values?.filter(v => v != null).at(-1);
    if (value == null) continue;
    marker.values = [null, null, null, null]; marker.values[index++ % 4] = value;
    delete marker.canonicalScoring; delete marker.contextRefRanges; delete marker.contextOptimalRanges;
  }
  const assessments = computeBiologyScoreAssessments(data);
  // Add realistic multi-draw comparison flags so the combined 13-score payload exceeds Companion's 100k limit
  return assessments.map(score => ({
    ...score,
    aiViews: score.aiViews.map((view, idx) => ({
      ...view,
      score: {
        ...view.score,
        flags: [...(view.score.flags || []), `Comparison window note ${idx}: ${'clinical context detail '.repeat(24)}`],
      },
    })),
  }));
}
function configure(call:BudgetCall) {
  previous = (configureBiologyScoreAIDeps as unknown as (config:Omit<NonNullable<Parameters<typeof configureBiologyScoreAIDeps>[0]>,"callClaudeAPI">&{callClaudeAPI:BudgetCall})=>ReturnType<typeof configureBiologyScoreAIDeps>)({ callClaudeAPI: call, hasAIProvider: () => true, isAIPaused: () => false });
}
function validResponse(options:BudgetRequest) {
  return { text: JSON.stringify(Object.fromEntries(Object.keys(options.jsonSchema.properties).map(id => [id, answer]))) };
}
function turnRequest(prompt:string) {
  return new Request('http://127.0.0.1:8324/v1/turns', { method: 'POST', headers: { Authorization: 'Bearer budget-test', Origin: 'http://127.0.0.1:8000', 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt, purpose: 'feature', tools: [] }) });
}

it('reproduces the Companion rejection and sends complete bounded comparison groups through the real HTTP boundary', async () => {
  // No live provider or user data: test the actual Companion validation with a fake CLI.
  const appServer = new EventEmitter() as EventEmitter & {request(method:string):Promise<unknown>}; appServer.request = async method => method === 'thread/start' ? { thread: { id: 'budget-thread' } } : { turn: { id: 'budget-turn' } };
  const service = (createAgentHostService as unknown as (config:Omit<Parameters<typeof createAgentHostService>[0],"appServer">&{appServer:typeof appServer})=>ReturnType<typeof createAgentHostService>)({ appServer, token: 'budget-test', workspaceRoot: '/tmp' });
  const scores = profileAcrossDates();
  const oldPrompt = 'User request:\n' + scores.map(s => `Score ID: ${s.id}\n${scoreLine(s)}`).join('\n\n');
  expect(oldPrompt.length).toBeGreaterThan(AGENT_HOST_MAX_PROMPT_CHARS);
  const rejected = await service.handleRequest(turnRequest(oldPrompt));
  expect(rejected.status).toBe(400); expect(await rejected.json()).toEqual({ error: 'invalid_prompt' });
  const call = vi.fn(async (options:BudgetRequest) => {
    const prompt = `User request:\n${options.messages[0]!.content}`;
    expect(prompt.length).toBeLessThanOrEqual(AGENT_HOST_MAX_PROMPT_CHARS);
    const accepted = await service.handleRequest(turnRequest(prompt));
    expect(accepted.status).toBe(200); await accepted.body!.cancel();
    return validResponse(options);
  });
  configure(call);
  const result = await generateBiologyScoreAIAnswers(scores, { automatic: true });
  expect(result.failedIds).toEqual([]); expect(Object.keys(result.answers)).toHaveLength(13);
  expect(call.mock.calls.length).toBeGreaterThan(1); expect(call.mock.calls.length).toBeLessThan(19);
  for (const score of scores) {
    const matching = call.mock.calls.filter(([options]) => options.jsonSchema.properties[score.id]);
    expect(matching).toHaveLength(1);
    expect(matching[0]![0].messages[0]!.content).toContain(scoreLine(score));
    expect(matching[0]![0].consentKind).toBe('automatic-insight');
  }
});

it('sends the full 13-score catalog in one shared pass when it fits the input limit, with thinking-model output headroom', async () => {
  const scores = computeBiologyScoreAssessments(getActiveData()); const call = vi.fn(validResponse); configure(call);
  expect((await generateBiologyScoreAIAnswers(scores)).failedIds).toEqual([]);
  expect(call).toHaveBeenCalledTimes(1);
  const [options] = call.mock.calls[0]!;
  expect(Object.keys(options.jsonSchema.properties)).toHaveLength(13);
  expect(options.maxTokens).toBeGreaterThanOrEqual(900 * 13);
  expect(options.maxTokens).toBeLessThanOrEqual(16_384);
  expect(options).toMatchObject({ requestRetries: 0, reasoningEffort: 'low', preferNativeContext: true });
  expect((options as Record<string, unknown>).strictTokenLimit).toBeUndefined();
  const before = call.mock.calls.length;
  call.mockResolvedValueOnce({ text: JSON.stringify(answer) });
  await generateBiologyScoreAIAnswer(scores[1]); expect(call).toHaveBeenCalledTimes(before + 1);
  const contextCall = vi.fn(async (_options: Record<string, unknown>) => ({ text: JSON.stringify({ summary: 'Reviewed.', suggestions: [] }) }));
  const restoreContext = configureBiologyScoreContextAIDeps({
    callClaudeAPI: contextCall as unknown as NonNullable<NonNullable<Parameters<typeof configureBiologyScoreContextAIDeps>[0]>['callClaudeAPI']>,
    hasAIProvider: () => true,
    isAIPaused: () => false,
  });
  try {
    await generateBiologyScoreContextReview(getActiveData());
    expect(contextCall).toHaveBeenCalledOnce();
    expect(contextCall.mock.calls[0]![0]).toMatchObject({
      jsonMode: true,
      maxTokens: 1800,
      requestRetries: 0,
      reasoningEffort: 'low',
      preferNativeContext: true,
      jsonSchema: { type: 'object', required: ['summary', 'suggestions'] },
    });
  } finally {
    configureBiologyScoreContextAIDeps(restoreContext);
  }
});

it('stops purchasing more groups after a provider failure without automatically retrying', async () => {
  const scores = profileAcrossDates();
  const call = vi.fn(async () => { throw new Error('Gateway disconnected'); });
  configure(call); const result = await generateBiologyScoreAIAnswers(scores);
  expect(result.failedIds).toEqual(scores.map(score => score.id));
  expect(result.errors[scores[0]!.id]).toBe('Gateway disconnected');
  expect(Object.keys(result.answers)).toHaveLength(0);
  expect(call).toHaveBeenCalledTimes(1);
});

it('isolates an individually oversized score without truncation or blocking other scores', async () => {
  const scores = computeBiologyScoreAssessments(getActiveData()).slice(0, 2);
  (scores as unknown as Array<{aiViews:unknown;methodology:string}>)[0] = { ...scores[0]!, aiViews: undefined, methodology: 'x'.repeat(100_001) };
  const call = vi.fn(validResponse); configure(call);
  const result = await generateBiologyScoreAIAnswers(scores);
  expect(result.failedIds).toEqual([scores[0]!.id]); expect(result.errors[scores[0]!.id]).toContain('too large');
  expect(result.answers[scores[1]!.id]).toBeDefined(); expect(call).toHaveBeenCalledTimes(1);
  await expect(generateBiologyScoreAIAnswer(scores[0])).rejects.toThrow('too large'); expect(call).toHaveBeenCalledTimes(1);
});

it('checkpoints each group before requesting the next and stops on a profile change', async () => {
  const scores = profileAcrossDates(); let active = true;
  const events:string[] = [], saved:string[] = [];
  const call = vi.fn(async (options:BudgetRequest) => { events.push('request'); return validResponse(options); }); configure(call);
  const result = await generateBiologyScoreAIAnswers(scores, {
    shouldContinue: () => active,
    onBatch: async (_group, result) => { events.push('save'); saved.push(...Object.keys(result.answers)); active = false; },
  });
  expect(events).toEqual(['request', 'save']);
  expect(saved.length).toBeGreaterThan(0); expect(saved.length).toBeLessThan(scores.length);
  expect(Object.keys(result.answers)).toEqual(saved);
  expect(result.failedIds.every(id => result.errors[id]!.includes('Profile changed'))).toBe(true);
});

it('stops purchasing further groups if the first checkpoint cannot be saved', async () => {
  const scores = profileAcrossDates(); let count = 0;
  const call = vi.fn(validResponse); configure(call);
  const result = await generateBiologyScoreAIAnswers(scores, {
    onBatch: async () => { if (++count === 1) throw new Error('Could not save the explanation.'); },
  });
  const unsaved = Object.keys(call.mock.calls[0]![0].jsonSchema.properties);
  expect(result.failedIds).toEqual(scores.map(score => score.id));
  expect(unsaved.every(id => !result.answers[id] && result.errors[id]!.includes('Could not save'))).toBe(true);
  expect(Object.keys(result.answers).length).toBe(0);
  expect(call).toHaveBeenCalledTimes(1);
});
