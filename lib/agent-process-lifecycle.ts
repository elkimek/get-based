/** Only the process events, cancellation and stdin errors used by the observer. */
export interface AgentProcess {
  stdin?: { on(event: 'error', listener: (error: Error) => void): unknown } | null;
  kill(signal: 'SIGTERM' | 'SIGKILL'): unknown;
  once(event: 'close', listener: () => void): unknown;
  once(event: 'error', listener: (error: Error) => void): unknown;
  once(event: 'exit', listener: (code: number | null) => void): unknown;
}

export interface ObservedAgentProcess {
  completion: Promise<number | null>;
  stop(): void;
  dispose(retryCleanup?: () => Promise<unknown>): void;
}

const FORCE_KILL_ESCALATION_MS = 2_000;

export function agentAbortError(signal?: AbortSignal): Error {
  if ((signal?.reason as { name?: unknown } | null | undefined)?.name === 'TimeoutError') {
    const error = new Error('Agent request timed out.');
    error.name = 'TimeoutError';
    return error;
  }
  const error = new Error('Agent request cancelled.');
  error.name = 'AbortError';
  return error;
}
export function assertAgentNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw agentAbortError(signal);
}

/**
 * Observe process failure immediately and settle cancellation even if the CLI
 * ignores SIGTERM. The caller still owns stdout parsing and private-file cleanup.
 */
export function observeAgentProcess(child: AgentProcess, signal?: AbortSignal): ObservedAgentProcess {
  let exited = false;
  let closed = false;
  let forceKillTimer: ReturnType<typeof setTimeout> | null = null;
  const clearForceKill = () => {
    if (forceKillTimer !== null) {
      clearTimeout(forceKillTimer);
      forceKillTimer = null;
    }
  };
  child.once('close', () => { closed = true; clearForceKill(); });
  let terminated = false;
  let rejectCompletion: (reason: Error) => void = () => {};
  const completion = new Promise<number | null>((resolve, reject) => {
    rejectCompletion = reject;
    child.once('error', error => { clearForceKill(); reject(error); });
    child.stdin?.on('error', reject);
    child.once('exit', code => { exited = true; clearForceKill(); resolve(code); });
  });
  // File and stream setup may still be in progress when the process fails.
  void completion.catch(() => {});
  const stop = () => {
    rejectCompletion(agentAbortError(signal));
    if (!exited && !terminated) {
      terminated = true;
      try { child.kill('SIGTERM'); } catch {}
      forceKillTimer = setTimeout(() => {
        forceKillTimer = null;
        if (!exited) {
          try { child.kill('SIGKILL'); } catch {}
        }
      }, FORCE_KILL_ESCALATION_MS);
      forceKillTimer.unref?.();
    }
  };
  signal?.addEventListener('abort', stop, { once: true });
  if (signal?.aborted) stop();
  return {
    completion,
    stop,
    dispose(retryCleanup?: () => Promise<unknown>): void {
      // On Windows an inherited file may remain locked until stdio closes.
      if (retryCleanup && !closed) child.once('close', () => { void retryCleanup().catch(() => {}); });
      signal?.removeEventListener('abort', stop);
      if (!exited) stop();
    },
  };
}
