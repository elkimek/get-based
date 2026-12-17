// A sync pull must not reload chat history while a reply is still generating.
import { expect, it } from 'vitest';
import { configureSyncPullActiveRefreshDeps, refreshPulledChatRuntime } from '../js/sync-pull-active-refresh-runtime.js';

function run(streaming: boolean) {
  const calls: string[] = [];
  const previous = configureSyncPullActiveRefreshDeps({
    buildSidebar: () => {}, navigate: () => {},
    refreshChatPersonalities: () => { calls.push('personalities'); },
    loadChatThreads: () => { calls.push('threads'); return true; },
    ensureActiveThread: () => { calls.push('ensure'); },
    renderThreadList: () => { calls.push('render'); },
    loadChatHistory: () => { calls.push('history'); return true; },
    isChatStreaming: () => streaming,
  });
  try { return { result: refreshPulledChatRuntime(), calls }; }
  finally { configureSyncPullActiveRefreshDeps(previous as never); }
}
it('keeps the live history while a reply is generating', () => {
  const { result, calls } = run(true);
  expect(calls).toEqual(['personalities', 'threads', 'ensure', 'render']);
  expect(result).toBe(false);
});
it('reloads history after a pull when idle', () => {
  expect(run(false).calls).toEqual(['personalities', 'threads', 'ensure', 'render', 'history']);
});
