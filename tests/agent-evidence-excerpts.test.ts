// Evidence shortened with an ellipsis must still be complete sentences of one user message.
import { expect, it } from 'vitest';
import { createAgentToolRuntime } from '../js/agent-tool-runtime.js';

const message = 'I was off the example tablets from 19 November until 11 December.\nThe clinic gave the second dose on 10 December\nThe doctor confirmed I am not allergic to the example drug. From 15 December I am back on the usual example dose.';
async function draft(evidence: string) {
  let prepared = 0;
  const runtime = createAgentToolRuntime({ readContext: () => '', userMessage: message, recentUserMessages: [message],
    prepareContextChange: async () => { prepared++; return { available: false, reason: 'reached' }; } });
  const result = await runtime.execute({ tool: 'getbased_draft_context', arguments: { card: 'diagnoses', snapshotId: 's', reason: 'r', evidence,
    changes: [{ field: 'note', value: 'x' }] } });
  return { prepared, text: result.contentItems[0].text };
}
it('accepts ordered complete sentences joined by an ellipsis', async () => {
  for (const evidence of [
    'I was off the example tablets from 19 November until 11 December. ... From 15 December I am back on the usual example dose.',
    'I was off the example tablets from 19 November until 11 December. […] The clinic gave the second dose on 10 December',
    'The clinic gave the second dose on 10 December … From 15 December I am back on the usual example dose.',
    'The clinic gave the second dose on 10 December [...] The doctor confirmed I am not allergic to the example drug. From 15 December I am back on the usual example dose.',
  ]) expect((await draft(evidence)).prepared, evidence).toBe(1);
});
it('rejects excerpts that start or end inside a sentence', async () => {
  for (const evidence of [
    'The doctor confirmed I am ... allergic to the example drug.',
    'The doctor confirmed I am not allergic ... From 15 December I am back on the usual example dose.',
    'I was off the example tablets … the second dose on 10 December',
    'I was off the example tablets from 19 November until 11 December. ... back on the usual example dose.',
  ]) {
    const result = await draft(evidence);
    expect(result.prepared, evidence).toBe(0);
    expect(result.text).toContain('evidence must quote');
  }
});
it('still rejects invented, reordered or tiny excerpts', async () => {
  for (const evidence of [
    'I was off the example tablets from 19 November until 11 December. ... I felt much worse afterwards.',
    'From 15 December I am back on the usual example dose. ... I was off the example tablets from 19 November until 11 December.',
    'I was off ... dose.',
    'The patient stopped the tablets in November.',
  ]) {
    const result = await draft(evidence);
    expect(result.prepared, evidence).toBe(0);
    expect(result.text).toContain('evidence must quote');
  }
});
