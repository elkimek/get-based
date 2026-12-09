// Windows Task Scheduler installer for the single-file getbased Companion.

import { execFileSync, spawn } from 'node:child_process';
import {
  copyFileSync, existsSync, mkdirSync, rmSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { win32 } from 'node:path';
import type { CompanionInstallOptions, CompanionLocationOptions, CompanionServiceOptions, CompanionServiceCommand, CompanionLaunch, CompanionServiceSource } from './companion-install-support.js';
import { mergeServicePath, prepareCompanionAgentCommands, stopCompanionPid } from './companion-install-support.js';
import { readEnvValue } from './local-agent-registry.js';

export const WINDOWS_COMPANION_TASK = 'getbased Companion';

function requireWindowsAbsolutePath(value: unknown, label: string) {
  const raw = String(value || '');
  if (!value || /["\r\n\0]/.test(raw) || !win32.isAbsolute(raw)) {
    throw new Error(`${label} must be a specific absolute path.`);
  }
  const normalized = win32.resolve(raw);
  const parsed = win32.parse(normalized);
  const isDriveOrUnc = /^[A-Za-z]:\\/.test(normalized) || /^\\\\[^\\]+\\[^\\]+\\/.test(normalized);
  if (!isDriveOrUnc || normalized === parsed.root) {
    throw new Error(`${label} must be a specific absolute path.`);
  }
  return normalized;
}

export function resolveWindowsCompanionPaths(options: CompanionLocationOptions = {}) {
  const env = options.env || process.env;
  const homeDirectory = requireWindowsAbsolutePath(options.homeDirectory || readEnvValue(env, 'USERPROFILE', 'win32') || homedir(), 'Home directory');
  const localAppData = requireWindowsAbsolutePath(readEnvValue(env, 'LOCALAPPDATA', 'win32') || win32.join(homeDirectory, 'AppData', 'Local'), 'LOCALAPPDATA');
  const appData = requireWindowsAbsolutePath(readEnvValue(env, 'APPDATA', 'win32') || win32.join(homeDirectory, 'AppData', 'Roaming'), 'APPDATA');
  const runtimeDirectory = win32.join(localAppData, 'getbased', 'companion');
  return Object.freeze({
    runtimeDirectory,
    installedBundle: win32.join(runtimeDirectory, 'getbased-companion.mjs'),
    runnerScript: win32.join(runtimeDirectory, 'run-hidden.vbs'),
    psRunnerScript: win32.join(runtimeDirectory, 'run-hidden.ps1'),
    pidFile: win32.join(runtimeDirectory, 'companion.pid'),
    startupFallback: win32.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'getbased-companion.cmd'),
    launcher: win32.join(runtimeDirectory, 'getbased-companion.cmd'),
    serviceFile: WINDOWS_COMPANION_TASK,
  });
}

function vbsString(value: string) {
  return `"${String(value).replaceAll('"', '""').replace(/[\r\n\0]/g, '')}"`;
}

function psString(value: string) {
  return `'${String(value).replaceAll("'", "''").replace(/[\r\n\0]/g, '')}'`;
}

export function renderWindowsCompanionRunner(options: CompanionServiceSource & { pathValue?: string }) {
  for (const candidate of [options.nodePath, options.bundlePath]) {
    if (/["%\r\n\0]/.test(String(candidate || ''))) throw new Error('Invalid Windows runner path.');
  }
  const command = `"${options.nodePath}" "${options.bundlePath}" run`;
  const commands = options.agentCommands || (options.codexCommand ? { GETBASED_CODEX_COMMAND: options.codexCommand } : {});
  const commandEnvironment = Object.entries(commands).map(([name, value]) => `shell.Environment("Process")(${vbsString(name)}) = ${vbsString(value)}\r\n`).join('');
  return `Set shell = CreateObject("WScript.Shell")\r\nshell.Environment("Process")("GETBASED_COMPANION_SERVICE") = "1"\r\n${options.pidFile ? `shell.Environment("Process")("GETBASED_COMPANION_PID_FILE") = ${vbsString(options.pidFile)}\r\n` : ''}${commandEnvironment}${options.sourceCodexHome ? `shell.Environment("Process")("GETBASED_SOURCE_CODEX_HOME") = ${vbsString(options.sourceCodexHome)}\r\n` : ''}${options.pathValue ? `shell.Environment("Process")("PATH") = ${vbsString(options.pathValue)}\r\n` : ''}shell.Run ${vbsString(command)}, 0, True\r\n`;
}

export function renderWindowsCompanionPowerShellRunner(options: CompanionServiceSource & { pathValue?: string }) {
  for (const candidate of [options.nodePath, options.bundlePath]) {
    if (/["%\r\n\0]/.test(String(candidate || ''))) throw new Error('Invalid Windows runner path.');
  }
  const commands = options.agentCommands || (options.codexCommand ? { GETBASED_CODEX_COMMAND: options.codexCommand } : {});
  const envLines = [
    `$env:GETBASED_COMPANION_SERVICE = '1'`,
    ...(options.pidFile ? [`$env:GETBASED_COMPANION_PID_FILE = ${psString(options.pidFile)}`] : []),
    ...Object.entries(commands).map(([name, value]) => `$env:${name} = ${psString(value)}`),
    ...(options.sourceCodexHome ? [`$env:GETBASED_SOURCE_CODEX_HOME = ${psString(options.sourceCodexHome)}`] : []),
    ...(options.pathValue ? [`$env:PATH = ${psString(options.pathValue)}`] : []),
  ].join('\r\n');
  return `$ErrorActionPreference = 'Stop'\r\n${envLines}\r\n& ${psString(options.nodePath)} ${psString(options.bundlePath)} 'run'\r\n`;
}

export function renderWindowsCompanionLauncher(options: CompanionLaunch) {
  const batchPath = (value: string) => {
    if (/["\r\n\0]/.test(value)) throw new Error('Invalid Windows launcher path.');
    return `"${value.replaceAll('%', '%%')}"`;
  };
  // Quoting protects & and ^; disabled delayed expansion preserves literal !.
  return `@echo off\r\nsetlocal DisableDelayedExpansion\r\n${batchPath(options.nodePath)} ${batchPath(options.bundlePath)} %*\r\n`;
}

function isExistingFile(candidate: string) {
  try { return statSync(candidate).isFile(); } catch { return false; }
}

function findWindowsExecutable(command: string, env: NodeJS.ProcessEnv) {
  if (win32.isAbsolute(command) && isExistingFile(command)) return win32.resolve(command);
  const extensions = ['', ...String(readEnvValue(env, 'PATHEXT', 'win32') || '.EXE;.CMD;.BAT').split(';').map(value => value.toLowerCase())];
  for (const directory of String(readEnvValue(env, 'PATH', 'win32') || '').split(';').filter(Boolean)) {
    for (const extension of extensions) {
      const candidate = win32.join(directory, command.toLowerCase().endsWith(extension) ? command : `${command}${extension}`);
      if (isExistingFile(candidate)) return candidate;
    }
  }
  return '';
}

function stopWindowsCompanionProcess(paths: ReturnType<typeof resolveWindowsCompanionPaths>) {
  try { stopCompanionPid(paths.pidFile); } catch {}
}

function launchWindowsHiddenRunner(wscript: string, powershell: string, paths: ReturnType<typeof resolveWindowsCompanionPaths>, env: NodeJS.ProcessEnv) {
  const useWscript = existsSync(wscript) && existsSync(paths.runnerScript);
  const cmd = useWscript ? wscript : powershell;
  const args = useWscript
    ? [paths.runnerScript]
    : ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', paths.psRunnerScript];
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true, env });
  child.unref();
}

export function installWindowsCompanion(options: CompanionInstallOptions) {
  if ((options.platform || process.platform) !== 'win32') throw new Error('This companion installer requires Windows.');
  const env = options.env || process.env;
  const bundlePath = requireWindowsAbsolutePath(options.bundlePath, 'Companion bundle');
  if (!existsSync(bundlePath)) throw new Error(`Companion bundle was not found: ${bundlePath}`);
  const nodePath = findWindowsExecutable(options.nodePath || process.execPath, env);
  if (!nodePath) throw new Error('Node.js was not found. Install Node.js 20 or newer first.');
  const homeDirectory = requireWindowsAbsolutePath(options.homeDirectory || readEnvValue(env, 'USERPROFILE', 'win32') || homedir(), 'Home directory');
  const agentCommands = prepareCompanionAgentCommands(env, 'win32', homeDirectory);
  const codexCommand = agentCommands.GETBASED_CODEX_COMMAND || '';
  const sourceCodexHome = requireWindowsAbsolutePath(
    readEnvValue(env, 'GETBASED_SOURCE_CODEX_HOME', 'win32') || readEnvValue(env, 'CODEX_HOME', 'win32') || win32.join(homeDirectory, '.codex'),
    'Codex home',
  );
  const paths = resolveWindowsCompanionPaths({ env, homeDirectory });
  const pathValue = mergeServicePath(readEnvValue(env, 'PATH', 'win32') || '', [
    win32.dirname(nodePath),
    ...Object.entries(agentCommands).filter(([name]) => name.endsWith('_COMMAND')).map(([, value]) => win32.dirname(value)),
  ], ';');
  const runnerSource = renderWindowsCompanionRunner({
    nodePath, bundlePath: paths.installedBundle, codexCommand, sourceCodexHome, agentCommands,
    pathValue, pidFile: paths.pidFile,
  });
  const psRunnerSource = renderWindowsCompanionPowerShellRunner({
    nodePath, bundlePath: paths.installedBundle, codexCommand, sourceCodexHome, agentCommands,
    pathValue, pidFile: paths.pidFile,
  });
  if (options.dryRun) return { ...paths, nodePath, codexCommand, runnerSource, installed: false };

  const systemRoot = requireWindowsAbsolutePath(readEnvValue(env, 'SystemRoot', 'win32') || 'C:\\Windows', 'SystemRoot');
  const wscript = win32.join(systemRoot, 'System32', 'wscript.exe');
  const schtasks = win32.join(systemRoot, 'System32', 'schtasks.exe');
  const powershell = win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  for (const candidate of [wscript, powershell, paths.runnerScript, paths.psRunnerScript]) {
    if (/["%\r\n\0]/.test(candidate)) throw new Error('Invalid Windows scheduled task path.');
  }
  mkdirSync(paths.runtimeDirectory, { recursive: true });
  copyFileSync(bundlePath, paths.installedBundle);
  writeFileSync(paths.runnerScript, runnerSource);
  writeFileSync(paths.psRunnerScript, psRunnerSource);
  writeFileSync(paths.launcher, renderWindowsCompanionLauncher({ nodePath, bundlePath: paths.installedBundle }));
  const useWscript = existsSync(wscript);
  const taskAction = useWscript
    ? `"${wscript}" "${paths.runnerScript}"`
    : `"${powershell}" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${paths.psRunnerScript}"`;
  const run = options.execFileSyncImpl || execFileSync;
  let scheduledTaskCreated = false;
  try {
    run(schtasks, ['/Create', '/TN', WINDOWS_COMPANION_TASK, '/TR', taskAction, '/SC', 'ONLOGON', '/RL', 'LIMITED', '/F'], { stdio: 'inherit', env });
    scheduledTaskCreated = true;
    const settingsCommand = `$settings=New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries; Set-ScheduledTask -TaskName '${WINDOWS_COMPANION_TASK.replaceAll("'", "''")}' -Settings $settings | Out-Null`;
    try {
      run(powershell, ['-NoProfile', '-NonInteractive', '-Command', settingsCommand], { stdio: 'inherit', env });
    } catch { /* Non-fatal on editions or policies where ScheduledTasks module is restricted. */ }
  } catch {
    // Non-admin or restricted Windows accounts may deny `schtasks /Create /SC ONLOGON`.
    // Fall back to the user's Startup folder so login autostart works without elevation.
    mkdirSync(win32.dirname(paths.startupFallback), { recursive: true });
    const startupCommand = useWscript
      ? `@echo off\r\nstart "" "${wscript.replaceAll('%', '%%')}" "${paths.runnerScript.replaceAll('%', '%%')}"\r\n`
      : `@echo off\r\nstart "" /b "${powershell.replaceAll('%', '%%')}" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${paths.psRunnerScript.replaceAll('%', '%%')}"\r\n`;
    writeFileSync(paths.startupFallback, startupCommand);
  }
  if (options.startService !== false) {
    if (scheduledTaskCreated) {
      try { run(schtasks, ['/End', '/TN', WINDOWS_COMPANION_TASK], { stdio: 'ignore', env }); } catch {}
      stopWindowsCompanionProcess(paths);
      run(schtasks, ['/Run', '/TN', WINDOWS_COMPANION_TASK], { stdio: 'inherit', env });
    } else {
      stopWindowsCompanionProcess(paths);
      launchWindowsHiddenRunner(wscript, powershell, paths, env);
    }
  }
  return { ...paths, nodePath, codexCommand, runnerSource, installed: true };
}

export function uninstallWindowsCompanion(options: CompanionServiceOptions = {}) {
  const env = options.env || process.env;
  const paths = resolveWindowsCompanionPaths({ env, homeDirectory: options.homeDirectory });
  if (win32.basename(paths.runtimeDirectory) !== 'companion') throw new Error('Refusing an unsafe runtime path.');
  const schtasks = win32.join(requireWindowsAbsolutePath(readEnvValue(env, 'SystemRoot', 'win32') || 'C:\\Windows', 'SystemRoot'), 'System32', 'schtasks.exe');
  const run = options.execFileSyncImpl || execFileSync;
  if (options.stopService !== false) {
    try { run(schtasks, ['/End', '/TN', WINDOWS_COMPANION_TASK], { stdio: 'ignore', env }); } catch {}
    stopWindowsCompanionProcess(paths);
  }
  try { run(schtasks, ['/Delete', '/TN', WINDOWS_COMPANION_TASK, '/F'], { stdio: 'ignore', env }); } catch {}
  if (existsSync(paths.startupFallback)) unlinkSync(paths.startupFallback);
  if (existsSync(paths.runnerScript)) unlinkSync(paths.runnerScript);
  if (existsSync(paths.psRunnerScript)) unlinkSync(paths.psRunnerScript);
  if (existsSync(paths.launcher)) unlinkSync(paths.launcher);
  rmSync(paths.runtimeDirectory, { recursive: true, force: true });
  return paths;
}

export function runWindowsCompanionServiceCommand(command: CompanionServiceCommand, options: CompanionServiceOptions = {}) {
  if (!['start', 'stop', 'restart', 'status'].includes(command)) throw new Error('Unsupported companion service command.');
  const env = options.env || process.env;
  const systemRoot = requireWindowsAbsolutePath(readEnvValue(env, 'SystemRoot', 'win32') || 'C:\\Windows', 'SystemRoot');
  const schtasks = win32.join(systemRoot, 'System32', 'schtasks.exe');
  const run = options.execFileSyncImpl || execFileSync;
  let paths: ReturnType<typeof resolveWindowsCompanionPaths> | null = null;
  try { paths = resolveWindowsCompanionPaths({ env, homeDirectory: options.homeDirectory }); } catch {}
  if (command === 'status') run(schtasks, ['/Query', '/TN', WINDOWS_COMPANION_TASK, '/FO', 'LIST'], { stdio: 'inherit', env });
  else if (command === 'stop') {
    run(schtasks, ['/End', '/TN', WINDOWS_COMPANION_TASK], { stdio: 'inherit', env });
    if (paths) stopWindowsCompanionProcess(paths);
  } else {
    if (command === 'restart') {
      try { run(schtasks, ['/End', '/TN', WINDOWS_COMPANION_TASK], { stdio: 'ignore', env }); } catch {}
      if (paths) stopWindowsCompanionProcess(paths);
    }
    try {
      run(schtasks, ['/Run', '/TN', WINDOWS_COMPANION_TASK], { stdio: 'inherit', env });
    } catch (error) {
      if (!paths || !existsSync(paths.startupFallback)) throw error;
      const wscript = win32.join(systemRoot, 'System32', 'wscript.exe');
      const powershell = win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      launchWindowsHiddenRunner(wscript, powershell, paths, env);
    }
  }
}
