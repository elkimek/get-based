// A sync pull during a reply keeps the live history only when the pulled body is unchanged.
import { expect, it } from 'vitest';
import { configureSyncPullActiveRefreshDeps, refreshPulledChatRuntime } from '../js/sync-pull-active-refresh-runtime.js';

function run(streaming: boolean) {
  const calls: unknown[] = [];
  const previous = configureSyncPullActiveRefreshDeps({
    buildSidebar: () => {}, navigate: () => {},
    refreshChatPersonalities: () => { calls.push('personalities'); },
    loadChatThreads: () => { calls.push('threads'); return true; },
    ensureActiveThread: () => { calls.push('ensure'); },
    renderThreadList: () => { calls.push('render'); },
    loadChatHistory: options => { calls.push(['history', options]); return true; },
    isChatStreaming: () => streaming,
  });
  try { refreshPulledChatRuntime(); return calls; }
  finally { configureSyncPullActiveRefreshDeps(previous as never); }
}
it('asks for an identity-preserving reload while a reply is generating', () => {
  expect(run(true)).toEqual(['personalities', 'threads', 'ensure', 'render', ['history', { keepUnchangedLive: true }]]);
});
it('reloads history normally after a pull when idle', () => {
  expect(run(false)).toEqual(['personalities', 'threads', 'ensure', 'render', ['history', undefined]]);
});
