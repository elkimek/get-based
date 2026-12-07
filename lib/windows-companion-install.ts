// Windows Task Scheduler installer for the single-file getbased Companion.

import { execFileSync } from 'node:child_process';
import {
  copyFileSync, existsSync, mkdirSync, rmSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { win32 } from 'node:path';
import type { CompanionInstallOptions, CompanionLocationOptions, CompanionServiceOptions, CompanionServiceCommand, CompanionLaunch, CompanionServiceSource } from './companion-install-support.js';
import { prepareCompanionAgentCommands } from './companion-install-support.js';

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
  const homeDirectory = requireWindowsAbsolutePath(options.homeDirectory || env.USERPROFILE || homedir(), 'Home directory');
  const localAppData = requireWindowsAbsolutePath(env.LOCALAPPDATA || win32.join(homeDirectory, 'AppData', 'Local'), 'LOCALAPPDATA');
  const runtimeDirectory = win32.join(localAppData, 'getbased', 'companion');
  return Object.freeze({
    runtimeDirectory,
    installedBundle: win32.join(runtimeDirectory, 'getbased-companion.mjs'),
    runnerScript: win32.join(runtimeDirectory, 'run-hidden.vbs'),
    launcher: win32.join(runtimeDirectory, 'getbased-companion.cmd'),
    serviceFile: WINDOWS_COMPANION_TASK,
  });
}

function vbsString(value: string) {
  return `"${String(value).replaceAll('"', '""').replace(/[\r\n\0]/g, '')}"`;
}

export function renderWindowsCompanionRunner(options: CompanionServiceSource & { pathValue?: string }) {
  for (const candidate of [options.nodePath, options.bundlePath]) {
    if (/["%\r\n\0]/.test(String(candidate || ''))) throw new Error('Invalid Windows runner path.');
  }
  const command = `"${options.nodePath}" "${options.bundlePath}" run`;
  const commands = options.agentCommands || (options.codexCommand ? { GETBASED_CODEX_COMMAND: options.codexCommand } : {});
  const commandEnvironment = Object.entries(commands).map(([name, value]) => `shell.Environment("Process")(${vbsString(name)}) = ${vbsString(value)}\r\n`).join('');
  return `Set shell = CreateObject("WScript.Shell")\r\nshell.Environment("Process")("GETBASED_COMPANION_SERVICE") = "1"\r\n${commandEnvironment}${options.sourceCodexHome ? `shell.Environment("Process")("GETBASED_SOURCE_CODEX_HOME") = ${vbsString(options.sourceCodexHome)}\r\n` : ''}${options.pathValue ? `shell.Environment("Process")("PATH") = ${vbsString(options.pathValue)}\r\n` : ''}shell.Run ${vbsString(command)}, 0, True\r\n`;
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
  const extensions = ['', ...String(env.PATHEXT || '.EXE;.CMD;.BAT').split(';').map(value => value.toLowerCase())];
  for (const directory of String(env.PATH || '').split(';').filter(Boolean)) {
    for (const extension of extensions) {
      const candidate = win32.join(directory, command.toLowerCase().endsWith(extension) ? command : `${command}${extension}`);
      if (isExistingFile(candidate)) return candidate;
    }
  }
  return '';
}

export function installWindowsCompanion(options: CompanionInstallOptions) {
  if ((options.platform || process.platform) !== 'win32') throw new Error('This companion installer requires Windows.');
  const env = options.env || process.env;
  const bundlePath = requireWindowsAbsolutePath(options.bundlePath, 'Companion bundle');
  if (!existsSync(bundlePath)) throw new Error(`Companion bundle was not found: ${bundlePath}`);
  const nodePath = findWindowsExecutable(options.nodePath || process.execPath, env);
  if (!nodePath) throw new Error('Node.js was not found. Install Node.js 20 or newer first.');
  const homeDirectory = requireWindowsAbsolutePath(options.homeDirectory || env.USERPROFILE || homedir(), 'Home directory');
  const agentCommands = prepareCompanionAgentCommands(env, 'win32', homeDirectory);
  const codexCommand = agentCommands.GETBASED_CODEX_COMMAND || '';
  const sourceCodexHome = requireWindowsAbsolutePath(env.GETBASED_SOURCE_CODEX_HOME || env.CODEX_HOME || win32.join(homeDirectory, '.codex'), 'Codex home');
  const paths = resolveWindowsCompanionPaths({ env, homeDirectory });
  const runnerSource = renderWindowsCompanionRunner({
    nodePath, bundlePath: paths.installedBundle, codexCommand, sourceCodexHome, agentCommands,
    pathValue: env.PATH || win32.dirname(codexCommand || Object.values(agentCommands)[0]!),
  });
  if (options.dryRun) return { ...paths, nodePath, codexCommand, runnerSource, installed: false };

  const systemRoot = requireWindowsAbsolutePath(env.SystemRoot || 'C:\\Windows', 'SystemRoot');
  const wscript = win32.join(systemRoot, 'System32', 'wscript.exe');
  const schtasks = win32.join(systemRoot, 'System32', 'schtasks.exe');
  const powershell = win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  for (const candidate of [wscript, paths.runnerScript]) {
    if (/["%\r\n\0]/.test(candidate)) throw new Error('Invalid Windows scheduled task path.');
  }
  mkdirSync(paths.runtimeDirectory, { recursive: true });
  copyFileSync(bundlePath, paths.installedBundle);
  writeFileSync(paths.runnerScript, runnerSource);
  writeFileSync(paths.launcher, renderWindowsCompanionLauncher({ nodePath, bundlePath: paths.installedBundle }));
  const taskAction = `"${wscript}" "${paths.runnerScript}"`;
  const run = options.execFileSyncImpl || execFileSync;
  run(schtasks, ['/Create', '/TN', WINDOWS_COMPANION_TASK, '/TR', taskAction, '/SC', 'ONLOGON', '/RL', 'LIMITED', '/F'], { stdio: 'inherit', env });
  const settingsCommand = `$settings=New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries; Set-ScheduledTask -TaskName '${WINDOWS_COMPANION_TASK.replaceAll("'", "''")}' -Settings $settings | Out-Null`;
  run(powershell, ['-NoProfile', '-NonInteractive', '-Command', settingsCommand], { stdio: 'inherit', env });
  if (options.startService !== false) {
    try { run(schtasks, ['/End', '/TN', WINDOWS_COMPANION_TASK], { stdio: 'ignore', env }); } catch {}
    run(schtasks, ['/Run', '/TN', WINDOWS_COMPANION_TASK], { stdio: 'inherit', env });
  }
  return { ...paths, nodePath, codexCommand, runnerSource, installed: true };
}

export function uninstallWindowsCompanion(options: CompanionServiceOptions = {}) {
  const env = options.env || process.env;
  const paths = resolveWindowsCompanionPaths({ env, homeDirectory: options.homeDirectory });
  if (win32.basename(paths.runtimeDirectory) !== 'companion') throw new Error('Refusing an unsafe runtime path.');
  const schtasks = win32.join(requireWindowsAbsolutePath(env.SystemRoot || 'C:\\Windows', 'SystemRoot'), 'System32', 'schtasks.exe');
  const run = options.execFileSyncImpl || execFileSync;
  if (options.stopService !== false) {
    try { run(schtasks, ['/End', '/TN', WINDOWS_COMPANION_TASK], { stdio: 'ignore', env }); } catch {}
  }
  try { run(schtasks, ['/Delete', '/TN', WINDOWS_COMPANION_TASK, '/F'], { stdio: 'ignore', env }); } catch {}
  if (existsSync(paths.runnerScript)) unlinkSync(paths.runnerScript);
  if (existsSync(paths.launcher)) unlinkSync(paths.launcher);
  rmSync(paths.runtimeDirectory, { recursive: true, force: true });
  return paths;
}

export function runWindowsCompanionServiceCommand(command: CompanionServiceCommand, options: CompanionServiceOptions = {}) {
  if (!['start', 'stop', 'restart', 'status'].includes(command)) throw new Error('Unsupported companion service command.');
  const env = options.env || process.env;
  const schtasks = win32.join(requireWindowsAbsolutePath(env.SystemRoot || 'C:\\Windows', 'SystemRoot'), 'System32', 'schtasks.exe');
  const run = options.execFileSyncImpl || execFileSync;
  if (command === 'status') run(schtasks, ['/Query', '/TN', WINDOWS_COMPANION_TASK, '/FO', 'LIST'], { stdio: 'inherit', env });
  else if (command === 'stop') run(schtasks, ['/End', '/TN', WINDOWS_COMPANION_TASK], { stdio: 'inherit', env });
  else {
    if (command === 'restart') {
      try { run(schtasks, ['/End', '/TN', WINDOWS_COMPANION_TASK], { stdio: 'ignore', env }); } catch {}
    }
    run(schtasks, ['/Run', '/TN', WINDOWS_COMPANION_TASK], { stdio: 'inherit', env });
  }
}
