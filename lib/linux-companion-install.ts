// Linux user-service installer for the single-file getbased Companion bundle.

import { execFileSync, spawn } from 'node:child_process';
import {
  chmodSync, closeSync, existsSync, mkdirSync, openSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { CompanionInstallOptions, CompanionLocationOptions, CompanionServiceOptions, CompanionServiceCommand, CompanionServiceSource } from './companion-install-support.js';
import {
  findExecutable, installPosixCompanionFiles, isProcessAlive, mergeServicePath,
  prepareCompanionAgentCommands, readCompanionPid, requireSafeAbsolutePath, shellQuote, stopCompanionPid,
} from './companion-install-support.js';

export const LINUX_COMPANION_SERVICE = 'getbased-companion.service';

function systemdQuote(value: string) {
  return `"${String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%').replaceAll('$', '$$').replace(/[\r\n\0]/g, '')}"`;
}

export { findExecutable } from './companion-install-support.js';

export function resolveLinuxCompanionPaths(options: CompanionLocationOptions = {}) {
  const env = options.env || process.env;
  const homeDirectory = requireSafeAbsolutePath(options.homeDirectory || homedir(), 'Home directory');
  const dataRoot = env.XDG_DATA_HOME
    ? requireSafeAbsolutePath(env.XDG_DATA_HOME, 'XDG_DATA_HOME')
    : join(homeDirectory, '.local', 'share');
  const configRoot = env.XDG_CONFIG_HOME
    ? requireSafeAbsolutePath(env.XDG_CONFIG_HOME, 'XDG_CONFIG_HOME')
    : join(homeDirectory, '.config');
  const runtimeDirectory = join(dataRoot, 'getbased-companion');
  return Object.freeze({
    runtimeDirectory,
    installedBundle: join(runtimeDirectory, 'getbased-companion.mjs'),
    runnerScript: join(runtimeDirectory, 'run-service.sh'),
    pidFile: join(runtimeDirectory, 'companion.pid'),
    logFile: join(runtimeDirectory, 'companion.log'),
    autostartFile: join(configRoot, 'autostart', 'getbased-companion.desktop'),
    serviceFile: join(configRoot, 'systemd', 'user', LINUX_COMPANION_SERVICE),
    launcher: join(homeDirectory, '.local', 'bin', 'getbased-companion'),
  });
}

function renderLinuxFallbackRunner(options: CompanionServiceSource & { pathValue: string; pidFile: string }) {
  const commands = options.agentCommands || (options.codexCommand ? { GETBASED_CODEX_COMMAND: options.codexCommand } : {});
  const exports = [
    `export PATH=${shellQuote(options.pathValue)}`,
    ...Object.entries(commands).map(([name, value]) => `export ${name}=${shellQuote(value)}`),
    ...(options.sourceCodexHome ? [`export GETBASED_SOURCE_CODEX_HOME=${shellQuote(options.sourceCodexHome)}`] : []),
    'export GETBASED_COMPANION_SERVICE=1',
    `export GETBASED_COMPANION_PID_FILE=${shellQuote(options.pidFile)}`,
  ].join('\n');
  return `#!/bin/sh\nset -eu\n${exports}\nexec ${shellQuote(options.nodePath)} ${shellQuote(options.bundlePath)} run\n`;
}

function renderLinuxAutostartEntry(runnerScript: string) {
  return `[Desktop Entry]\nType=Application\nName=getbased Companion\nComment=Local bridge for getbased CLI agents\nExec=${runnerScript}\nTerminal=false\nX-GNOME-Autostart-enabled=true\n`;
}

function isSystemdUnavailableError(error: unknown) {
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
  if (code === 'ENOENT') return true;
  const text = `${error instanceof Error ? error.message : String(error)}\n${error && typeof error === 'object' && 'stderr' in error ? String(error.stderr || '') : ''}`;
  return /failed to connect to bus|system has not been booted with systemd|no medium found|cannot find|not found|d-bus|xdg_runtime_dir/i.test(text);
}

function startLinuxFallbackDaemon(paths: ReturnType<typeof resolveLinuxCompanionPaths>, env: NodeJS.ProcessEnv) {
  stopCompanionPid(paths.pidFile);
  mkdirSync(paths.runtimeDirectory, { recursive: true, mode: 0o700 });
  const logFd = openSync(paths.logFile, 'a', 0o600);
  try {
    const child = spawn(paths.runnerScript, [], {
      detached: true,
      stdio: ['ignore', logFd, logFd],
      env,
    });
    if (typeof child.pid === 'number' && child.pid > 0) {
      writeFileSync(paths.pidFile, `${child.pid}\n`, { mode: 0o600 });
    }
    child.unref();
  } finally {
    closeSync(logFd);
  }
}

export function renderLinuxCompanionService(options: CompanionServiceSource & { pathValue: string }) {
  const commands = options.agentCommands || (options.codexCommand ? { GETBASED_CODEX_COMMAND: options.codexCommand } : {});
  const commandEnvironment = Object.entries(commands).map(([name, value]) => `Environment=${systemdQuote(`${name}=${value}`)}\n`).join('');
  return `[Unit]
Description=getbased Companion for local AI agents
After=network-online.target

[Service]
Type=simple
ExecStart=${systemdQuote(options.nodePath)} ${systemdQuote(options.bundlePath)} run
Restart=on-failure
RestartSec=2
UMask=0077
Environment=${systemdQuote(`PATH=${options.pathValue}`)}
${commandEnvironment}${options.sourceCodexHome ? `Environment=${systemdQuote(`GETBASED_SOURCE_CODEX_HOME=${options.sourceCodexHome}`)}\n` : ''}Environment=${systemdQuote('GETBASED_COMPANION_SERVICE=1')}

[Install]
WantedBy=default.target
`;
}

export function installLinuxCompanion(options: CompanionInstallOptions) {
  if ((options.platform || process.platform) !== 'linux') {
    throw new Error('Automatic companion installation currently supports Linux only.');
  }
  const env = options.env || process.env;
  const bundlePath = requireSafeAbsolutePath(options.bundlePath, 'Companion bundle');
  if (!existsSync(bundlePath)) throw new Error(`Companion bundle was not found: ${bundlePath}`);
  const nodePath = findExecutable(options.nodePath || process.execPath, env.PATH || '');
  if (!nodePath) throw new Error('Node.js was not found. Install Node.js 20 or newer first.');
  const homeDirectory = requireSafeAbsolutePath(options.homeDirectory || homedir(), 'Home directory');
  const agentCommands = prepareCompanionAgentCommands(env, 'linux', homeDirectory);
  const codexCommand = agentCommands.GETBASED_CODEX_COMMAND || '';
  const sourceCodexHome = requireSafeAbsolutePath(env.GETBASED_SOURCE_CODEX_HOME || env.CODEX_HOME || join(homeDirectory, '.codex'), 'Codex home');

  const paths = resolveLinuxCompanionPaths({ env, homeDirectory });
  const pathValue = mergeServicePath(env.PATH || '', [
    dirname(nodePath),
    ...Object.entries(agentCommands).filter(([name]) => name.endsWith('_COMMAND')).map(([, value]) => dirname(value)),
  ], ':');
  const serviceSource = renderLinuxCompanionService({
    nodePath, bundlePath: paths.installedBundle, codexCommand, sourceCodexHome, agentCommands,
    pathValue,
  });
  if (options.dryRun) return { ...paths, nodePath, codexCommand, serviceSource, installed: false };

  installPosixCompanionFiles(paths, bundlePath, serviceSource, nodePath);

  const run = options.execFileSyncImpl || execFileSync;
  const startService = options.startService !== false;
  try {
    run('systemctl', ['--user', 'daemon-reload'], { stdio: 'inherit', env });
    run('systemctl', ['--user', 'enable', LINUX_COMPANION_SERVICE], { stdio: 'inherit', env });
    if (startService) {
      // `enable --now` leaves an already-running older bundle in memory. An
      // explicit restart makes the same one-line install command also update it.
      run('systemctl', ['--user', 'restart', LINUX_COMPANION_SERVICE], { stdio: 'inherit', env });
      run('systemctl', ['--user', 'is-active', '--quiet', LINUX_COMPANION_SERVICE], { stdio: 'inherit', env });
    }
  } catch (error) {
    if (!isSystemdUnavailableError(error)) throw error;
    // Non-systemd Linux (WSL without systemd, containers, Alpine/OpenRC, headless SSH):
    // install a private runner script + XDG autostart entry and manage via PID file.
    writeFileSync(paths.runnerScript, renderLinuxFallbackRunner({
      nodePath, bundlePath: paths.installedBundle, codexCommand, sourceCodexHome, agentCommands,
      pathValue, pidFile: paths.pidFile,
    }), { mode: 0o700 });
    chmodSync(paths.runnerScript, 0o700);
    mkdirSync(dirname(paths.autostartFile), { recursive: true, mode: 0o700 });
    writeFileSync(paths.autostartFile, renderLinuxAutostartEntry(paths.runnerScript), { mode: 0o600 });
    if (startService) startLinuxFallbackDaemon(paths, env);
  }
  return { ...paths, nodePath, codexCommand, serviceSource, installed: true };
}

// Remove only installed runtime/service files; preserve private pairing state.
export function uninstallLinuxCompanion(options: CompanionServiceOptions = {}) {
  const env = options.env || process.env;
  const paths = resolveLinuxCompanionPaths({ env, homeDirectory: options.homeDirectory });
  if (basename(paths.runtimeDirectory) !== 'getbased-companion') throw new Error('Refusing an unsafe runtime path.');
  const run = options.execFileSyncImpl || execFileSync;
  if (options.stopService !== false) stopCompanionPid(paths.pidFile);
  let systemdAvailable = true;
  try { run('systemctl', ['--user', 'disable', ...(options.stopService === false ? [] : ['--now']), LINUX_COMPANION_SERVICE], { stdio: 'inherit', env }); }
  catch (error) { if (isSystemdUnavailableError(error)) systemdAvailable = false; }
  if (existsSync(paths.serviceFile)) unlinkSync(paths.serviceFile);
  if (existsSync(paths.autostartFile)) unlinkSync(paths.autostartFile);
  if (existsSync(paths.launcher)) unlinkSync(paths.launcher);
  rmSync(paths.runtimeDirectory, { recursive: true, force: true });
  if (systemdAvailable) {
    try { run('systemctl', ['--user', 'daemon-reload'], { stdio: 'inherit', env }); } catch (error) {
      if (!isSystemdUnavailableError(error)) throw error;
    }
  }
  return paths;
}

export function runLinuxCompanionServiceCommand(command: CompanionServiceCommand, options: CompanionServiceOptions = {}) {
  if (!['start', 'stop', 'restart', 'status'].includes(command)) throw new Error('Unsupported companion service command.');
  const env = options.env || process.env;
  const run = options.execFileSyncImpl || execFileSync;
  const args = command === 'status'
    ? ['--user', 'status', '--no-pager', LINUX_COMPANION_SERVICE]
    : ['--user', command, LINUX_COMPANION_SERVICE];
  try {
    run('systemctl', args, { stdio: 'inherit', env });
  } catch (error) {
    if (!isSystemdUnavailableError(error)) throw error;
    const paths = resolveLinuxCompanionPaths({ env, homeDirectory: options.homeDirectory });
    if (command === 'stop') {
      stopCompanionPid(paths.pidFile);
    } else if (command === 'start' || command === 'restart') {
      if (!existsSync(paths.runnerScript)) throw new Error('getbased Companion is not installed. Run the install command first.');
      if (command === 'start') {
        const pid = readCompanionPid(paths.pidFile);
        if (pid && isProcessAlive(pid)) return;
      }
      startLinuxFallbackDaemon(paths, env);
    } else {
      const pid = readCompanionPid(paths.pidFile);
      if (pid && isProcessAlive(pid)) {
        process.stdout.write(`getbased Companion is running (PID ${pid}).\n`);
      } else {
        throw new Error('getbased Companion is not running.');
      }
    }
  }
}
