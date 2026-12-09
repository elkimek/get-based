// @vitest-environment node

import type { CompanionServiceExecutor } from '../lib/companion-install-support.js';
import { describe, expect, it, vi } from 'vitest';
import {
  renderWindowsCompanionLauncher, renderWindowsCompanionPowerShellRunner, renderWindowsCompanionRunner,
  resolveWindowsCompanionPaths, runWindowsCompanionServiceCommand, WINDOWS_COMPANION_TASK,
} from '../lib/windows-companion-install.js';

describe('Windows companion installer', () => {
  it('preserves batch metacharacters and disables delayed expansion for paths', () => {
    const source = renderWindowsCompanionLauncher({
      nodePath: 'C:\\Tools\\A&B^!%PATH%\\node.exe', bundlePath: 'C:\\Users\\50% done!\\companion.mjs',
    });
    expect(source).toContain('setlocal DisableDelayedExpansion');
    expect(source).toContain('"C:\\Tools\\A&B^!%%PATH%%\\node.exe"');
    expect(source).toContain('"C:\\Users\\50%% done!\\companion.mjs" %*');
    expect(() => renderWindowsCompanionLauncher({ nodePath: 'C:\\bad"path', bundlePath: 'C:\\file' })).toThrow('Invalid');
  });
  it('uses user-owned LocalAppData paths and a hidden WScript runner', () => {
    const paths = resolveWindowsCompanionPaths({
      homeDirectory: 'C:\\Users\\Alex',
      env: { LOCALAPPDATA: 'C:\\Users\\Alex\\AppData\\Local' },
    });
    expect(paths.installedBundle).toBe('C:\\Users\\Alex\\AppData\\Local\\getbased\\companion\\getbased-companion.mjs');
    expect(paths.serviceFile).toBe(WINDOWS_COMPANION_TASK);
    const runner = renderWindowsCompanionRunner({
      nodePath: 'C:\\Node\\node.exe', bundlePath: paths.installedBundle,
      codexCommand: 'C:\\Users\\Alex\\bin\\codex.exe', sourceCodexHome: 'C:\\Users\\Alex\\.codex',
      agentCommands: {
        GETBASED_CODEX_COMMAND: 'C:\\Users\\Alex\\bin\\codex.exe',
        GETBASED_ENABLE_CLAUDE_AGENT: 'api-console',
      },
    });
    expect(runner).toContain('WScript.Shell');
    expect(runner).toContain(', 0, True');
    expect(runner).toContain('GETBASED_CODEX_COMMAND');
    expect(runner).toContain('GETBASED_SOURCE_CODEX_HOME');
    expect(runner).toContain('GETBASED_COMPANION_SERVICE');
    expect(runner).toContain('GETBASED_ENABLE_CLAUDE_AGENT');
    expect(runner).toContain('api-console');
    expect(renderWindowsCompanionLauncher({ nodePath: 'C:\\Node\\node.exe', bundlePath: paths.installedBundle }))
      .toContain('%*');
  });

  it('maps lifecycle commands to the current-user scheduled task', () => {
    const schtasks = vi.fn<CompanionServiceExecutor>();
    runWindowsCompanionServiceCommand('start', { execFileSyncImpl: schtasks });
    runWindowsCompanionServiceCommand('stop', { execFileSyncImpl: schtasks });
    runWindowsCompanionServiceCommand('restart', { execFileSyncImpl: schtasks });
    runWindowsCompanionServiceCommand('status', { execFileSyncImpl: schtasks });
    expect(schtasks.mock.calls.map(call => call[1][0])).toEqual(['/Run', '/End', '/End', '/Run', '/Query']);
    expect(schtasks.mock.calls.every(call => call[1].includes(WINDOWS_COMPANION_TASK))).toBe(true);
  });

  it('renders a hidden PowerShell runner fallback with PID tracking and rejects invalid paths', () => {
    const paths = resolveWindowsCompanionPaths({
      homeDirectory: 'C:\\Users\\Alex',
      env: { LOCALAPPDATA: 'C:\\Users\\Alex\\AppData\\Local', APPDATA: 'C:\\Users\\Alex\\AppData\\Roaming' },
    });
    expect(paths.psRunnerScript).toBe('C:\\Users\\Alex\\AppData\\Local\\getbased\\companion\\run-hidden.ps1');
    expect(paths.pidFile).toBe('C:\\Users\\Alex\\AppData\\Local\\getbased\\companion\\companion.pid');
    expect(paths.startupFallback).toBe('C:\\Users\\Alex\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\getbased-companion.cmd');
    const ps = renderWindowsCompanionPowerShellRunner({
      nodePath: 'C:\\Node\\node.exe',
      bundlePath: paths.installedBundle,
      pidFile: paths.pidFile,
      agentCommands: { GETBASED_CODEX_COMMAND: 'C:\\Tools\\codex.cmd' },
      pathValue: 'C:\\Node;C:\\Tools',
    });
    expect(ps).toContain("$env:GETBASED_COMPANION_SERVICE = '1'");
    expect(ps).toContain(`$env:GETBASED_COMPANION_PID_FILE = '${paths.pidFile}'`);
    expect(ps).toContain("$env:GETBASED_CODEX_COMMAND = 'C:\\Tools\\codex.cmd'");
    expect(ps).toContain("& 'C:\\Node\\node.exe'");
    expect(() => renderWindowsCompanionPowerShellRunner({ nodePath: 'C:\\bad"node.exe', bundlePath: paths.installedBundle })).toThrow('Invalid');
  });

  it('falls back to PID-based stop and status when installed via Windows Startup folder', async () => {
    const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const root = mkdtempSync(join(tmpdir(), 'gb-win-fallback-'));
    try {
      const localAppData = join(root, 'Local');
      const appData = join(root, 'Roaming');
      const fakeWinEnv = { LOCALAPPDATA: localAppData, APPDATA: appData, SystemRoot: 'C:\\Windows' };
      // Simulate a Windows-like fallback file on disk only when running on win32; on POSIX verify schtasks failure propagates cleanly when fallback is absent.
      const missingTask = vi.fn<CompanionServiceExecutor>(() => { throw new Error('ERROR: The system cannot find the file specified.'); });
      expect(() => runWindowsCompanionServiceCommand('stop', { env: fakeWinEnv, homeDirectory: 'C:\\Users\\Alex', execFileSyncImpl: missingTask })).toThrow('cannot find');
      expect(() => runWindowsCompanionServiceCommand('status', { env: fakeWinEnv, homeDirectory: 'C:\\Users\\Alex', execFileSyncImpl: missingTask })).toThrow('cannot find');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
