// Shared installation operations; platform launchers and service commands stay explicit.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { accessSync, chmodSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { LOCAL_AGENT_SPECS, isLocalAgentSpecEnabled, resolveLocalAgentCommand } from './local-agent-registry.js';

export type CompanionServiceCommand = 'start' | 'stop' | 'restart' | 'status';
export type CompanionServiceExecutor = (
  command: string,
  args: readonly string[],
  options: { stdio: 'inherit' | 'ignore' | ('ignore' | 'pipe')[]; encoding?: BufferEncoding; env?: NodeJS.ProcessEnv; timeout?: number },
) => unknown;
export interface CompanionLocationOptions { env?: NodeJS.ProcessEnv; homeDirectory?: string | undefined }
export interface CompanionServiceOptions extends CompanionLocationOptions {
  platform?: NodeJS.Platform;
  uid?: number;
  stopService?: boolean;
  execFileSyncImpl?: CompanionServiceExecutor;
}
export interface CompanionInstallOptions extends CompanionServiceOptions {
  bundlePath: string;
  nodePath?: string;
  dryRun?: boolean;
  startService?: boolean;
}
export interface CompanionLaunch { nodePath: string; bundlePath: string }
export interface CompanionServiceSource extends CompanionLaunch {
  codexCommand?: string;
  sourceCodexHome?: string;
  agentCommands?: Record<string, string>;
  pidFile?: string;
}
export interface PosixCompanionPaths { runtimeDirectory: string; installedBundle: string; serviceFile: string; launcher: string }
export interface CompanionRuntimeOptions {
  appServer: { restart(): unknown; initialize(): unknown };
  bundlePath: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  fetchImpl?: (url: string, options: RequestInit) => Promise<Response>;
  installImpl?: (options: CompanionInstallOptions) => unknown;
  uninstallImpl?: (options: CompanionServiceOptions) => unknown;
  serviceCommandImpl?: (command: CompanionServiceCommand, options: CompanionServiceOptions) => unknown;
  scheduleImpl?: (callback: () => unknown, delay: number) => unknown;
  stopRuntime?: () => Promise<void>;
  recoverRuntime?: () => Promise<void>;
  exitRuntime?: () => void;
}

export function requireSafeAbsolutePath(value: unknown, label: string) {
  const raw = String(value || '');
  if (!value || /[\r\n\0]/.test(raw) || !isAbsolute(raw)) {
    throw new Error(`${label} must be a specific absolute path.`);
  }
  const normalized = resolve(raw);
  if (normalized === '/') {
    throw new Error(`${label} must be a specific absolute path.`);
  }
  return normalized;
}

export function prepareCompanionAgentCommands(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, homeDirectory: string) {
  const agentCommands: Record<string, string> = Object.fromEntries(LOCAL_AGENT_SPECS.filter(spec => isLocalAgentSpecEnabled(spec, env)).flatMap(spec => {
    const command = resolveLocalAgentCommand(spec, { env, platform, homeDirectory });
    return command ? [[spec.env, command]] : [];
  }));
  if (!Object.keys(agentCommands).length) throw new Error('No supported CLI agent was found. Install Codex, OpenCode, Hermes, Grok, OpenClaw, or Antigravity first.');
  if (String(env.GETBASED_ENABLE_CLAUDE_AGENT || '').trim().toLowerCase() === 'api-console') {
    agentCommands.GETBASED_ENABLE_CLAUDE_AGENT = 'api-console';
  }
  return agentCommands;
}

export function shellQuote(value: string) {
  return `'${String(value).replaceAll("'", "'\\''").replace(/[\r\n\0]/g, '')}'`;
}

export function mergeServicePath(existingPath: string, extraDirectories: readonly string[], separator: string) {
  const seen = new Set<string>();
  const entries: string[] = [];
  const normalize = separator === ';' ? (v: string) => v.toLowerCase() : (v: string) => v;
  const add = (value: string) => {
    const trimmed = String(value || '').trim();
    if (!trimmed || trimmed === '.') return;
    const key = normalize(trimmed);
    if (seen.has(key)) return;
    seen.add(key);
    entries.push(trimmed);
  };
  for (const dir of String(existingPath || '').split(separator)) add(dir);
  for (const dir of extraDirectories) add(dir);
  return entries.join(separator);
}

export function readCompanionPid(pidFile: string): number | null {
  try {
    if (!pidFile || !existsSync(pidFile)) return null;
    const pid = Number(readFileSync(pidFile, 'utf8').trim());
    return Number.isInteger(pid) && pid > 1 ? pid : null;
  } catch { return null; }
}

export function isProcessAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException)?.code === 'EPERM'; }
}

export function sleepSync(ms: number) {
  if (ms <= 0) return;
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* fallback no-op */ }
}

export interface PidCheckOptions {
  platform?: NodeJS.Platform;
  readFileSyncImpl?: (path: string, encoding: BufferEncoding) => string;
  execFileSyncImpl?: CompanionServiceExecutor;
}

export function isCompanionProcess(pid: number, options: PidCheckOptions = {}): boolean {
  const platform = options.platform || process.platform;
  const match = (text: unknown) => /getbased-companion(?:\.mjs)?\b/i.test(String(text || ''));
  if (platform === 'linux') {
    try {
      const cmdline = (options.readFileSyncImpl || readFileSync)(`/proc/${pid}/cmdline`, 'utf8');
      return match(String(cmdline).replace(/\0/g, ' '));
    } catch { return false; }
  }
  const run: CompanionServiceExecutor = options.execFileSyncImpl || execFileSync;
  if (platform === 'win32') {
    try {
      const out = run('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`,
      ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5_000 });
      return match(out);
    } catch {
      try {
        const out = run('wmic', ['process', 'where', `ProcessId=${pid}`, 'get', 'CommandLine'], {
          encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5_000,
        });
        return match(out);
      } catch { return false; }
    }
  }
  try {
    const out = run('ps', ['-p', String(pid), '-o', 'command='], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5_000,
    });
    return match(out);
  } catch { return false; }
}

export function isCompanionPidRunning(pidFile: string, options: PidCheckOptions = {}): number | null {
  const pid = readCompanionPid(pidFile);
  if (!pid) return null;
  if (!isProcessAlive(pid) || !isCompanionProcess(pid, options)) {
    try { rmSync(pidFile, { force: true }); } catch {}
    return null;
  }
  return pid;
}

export function stopCompanionPid(pidFile: string, options: PidCheckOptions = {}): boolean {
  const pid = readCompanionPid(pidFile);
  if (!pid) return false;
  if (pid === process.pid) return false;
  if (!isProcessAlive(pid) || !isCompanionProcess(pid, options)) {
    try { rmSync(pidFile, { force: true }); } catch {}
    return false;
  }
  try { process.kill(pid, 'SIGTERM'); } catch {}
  for (let i = 0; i < 15 && isProcessAlive(pid); i += 1) sleepSync(100);
  if (isProcessAlive(pid) && isCompanionProcess(pid, options)) {
    try { process.kill(pid, 'SIGKILL'); } catch {}
  }
  try { rmSync(pidFile, { force: true }); } catch {}
  return true;
}

function replaceFileAtomically(destination: string, mode: number, writeTemp: (tempPath: string) => void) {
  const tempPath = `${destination}.tmp-${randomBytes(8).toString('hex')}`;
  try {
    writeTemp(tempPath);
    chmodSync(tempPath, mode);
    renameSync(tempPath, destination);
  } finally {
    rmSync(tempPath, { force: true });
  }
}

export function installPosixCompanionFiles(paths: PosixCompanionPaths, bundlePath: string, serviceSource: string, nodePath: string) {
  mkdirSync(paths.runtimeDirectory, { recursive: true, mode: 0o700 });
  chmodSync(paths.runtimeDirectory, 0o700);
  mkdirSync(dirname(paths.serviceFile), { recursive: true, mode: 0o700 });
  mkdirSync(dirname(paths.launcher), { recursive: true, mode: 0o755 });
  replaceFileAtomically(paths.installedBundle, 0o700, tempPath => {
    copyFileSync(bundlePath, tempPath);
  });
  replaceFileAtomically(paths.serviceFile, 0o600, tempPath => {
    writeFileSync(tempPath, serviceSource, { mode: 0o600, flag: 'wx' });
  });
  replaceFileAtomically(paths.launcher, 0o755, tempPath => {
    writeFileSync(tempPath, `#!/bin/sh\nexec ${shellQuote(nodePath)} ${shellQuote(paths.installedBundle)} "$@"\n`, { mode: 0o755, flag: 'wx' });
  });
}

function isExecutableFile(candidate: string) {
  try {
    accessSync(candidate, constants.X_OK);
    return statSync(candidate).isFile();
  } catch {
    return false;
  }
}

export function findExecutable(command: string, pathValue = '') {
  if (isAbsolute(command)) {
    return isExecutableFile(command) ? resolve(command) : '';
  }
  for (const directory of String(pathValue).split(delimiter).filter(Boolean)) {
    const candidate = join(directory, command);
    if (isExecutableFile(candidate)) return resolve(candidate);
  }
  return '';
}
