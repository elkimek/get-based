// @vitest-environment node

import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CompanionServiceExecutor } from '../lib/companion-install-support.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  installMacOSCompanion, MACOS_COMPANION_LABEL, resolveMacOSCompanionPaths,
  runMacOSCompanionServiceCommand, uninstallMacOSCompanion,
} from '../lib/macos-companion-install.js';

const roots: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'getbased-macos-companion-'));
  roots.push(root);
  const homeDirectory = join(root, 'home');
  const binDirectory = join(root, 'bin');
  const bundlePath = join(root, 'getbased-companion.mjs');
  const codexCommand = join(binDirectory, 'codex');
  const codexHome = join(root, 'codex-home');
  mkdirSync(homeDirectory, { recursive: true });
  mkdirSync(binDirectory, { recursive: true });
  mkdirSync(codexHome, { recursive: true });
  writeFileSync(bundlePath, '#!/usr/bin/env node\n');
  writeFileSync(codexCommand, '#!/bin/sh\n');
  writeFileSync(join(codexHome, 'auth.json'), '{}');
  chmodSync(codexCommand, 0o755);
  return {
    homeDirectory, bundlePath, nodePath: process.execPath, platform: ('darwin' as const), uid: 501,
    env: { PATH: binDirectory, GETBASED_CODEX_COMMAND: codexCommand, GETBASED_SOURCE_CODEX_HOME: codexHome },
  };
}

afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe('macOS companion installer', () => {
  it('installs a user LaunchAgent and supports lifecycle controls', () => {
    const setup = fixture();
    const launchctl = vi.fn<CompanionServiceExecutor>();
    const result = installMacOSCompanion({ ...setup, execFileSyncImpl: launchctl });
    expect(result.installed).toBe(true);
    expect(readFileSync(result.serviceFile, 'utf8')).toContain(`<string>${MACOS_COMPANION_LABEL}</string>`);
    expect(readFileSync(result.serviceFile, 'utf8')).toContain('<key>RunAtLoad</key><true/>');
    expect(readFileSync(result.serviceFile, 'utf8')).toContain('<key>GETBASED_COMPANION_SERVICE</key><string>1</string>');
    expect(readFileSync(result.launcher, 'utf8')).toContain(result.installedBundle);
    expect(launchctl.mock.calls.map(call => call[1][0])).toEqual(['bootout', 'bootstrap', 'kickstart']);

    runMacOSCompanionServiceCommand('status', { ...setup, execFileSyncImpl: launchctl });
    runMacOSCompanionServiceCommand('restart', { ...setup, execFileSyncImpl: launchctl });
    expect(launchctl).toHaveBeenCalledWith('launchctl', ['print', `gui/501/${MACOS_COMPANION_LABEL}`], expect.anything());
    expect(launchctl).toHaveBeenCalledWith('launchctl', ['kickstart', '-k', `gui/501/${MACOS_COMPANION_LABEL}`], expect.anything());

    uninstallMacOSCompanion({ ...setup, execFileSyncImpl: launchctl });
    expect(existsSync(result.runtimeDirectory)).toBe(false);
    expect(existsSync(result.serviceFile)).toBe(false);
  });

  it('can write a LaunchAgent without starting a duplicate bridge', () => {
    const setup = fixture();
    const launchctl = vi.fn<CompanionServiceExecutor>();
    const result = installMacOSCompanion({ ...setup, startService: false, execFileSyncImpl: launchctl });
    expect(existsSync(result.serviceFile)).toBe(true);
    expect(launchctl).not.toHaveBeenCalled();
    launchctl.mockImplementation((_command, args) => {
      if (args[0] === 'print') throw new Error('Service not loaded');
    });
    runMacOSCompanionServiceCommand('restart', { ...setup, execFileSyncImpl: launchctl });
    expect(launchctl.mock.calls.map(call => call[1][0])).toEqual(['print', 'bootstrap', 'kickstart']);
    expect(launchctl).toHaveBeenCalledWith('launchctl', ['bootstrap', 'gui/501', result.serviceFile], expect.anything());
  });

  it('preserves the explicit Claude Agent API/Console gate in the LaunchAgent', () => {
    const setup = fixture();
    const result = installMacOSCompanion({
      ...setup,
      env: { ...setup.env, GETBASED_ENABLE_CLAUDE_AGENT: 'api-console' },
      dryRun: true,
    });
    expect(result.serviceSource)
      .toContain('<key>GETBASED_ENABLE_CLAUDE_AGENT</key><string>api-console</string>');
  });

  it('resolves user-owned macOS paths', () => {
    const paths = resolveMacOSCompanionPaths({ homeDirectory: '/Users/alex' });
    expect(paths.runtimeDirectory).toBe('/Users/alex/Library/Application Support/getbased/companion');
    expect(paths.serviceFile).toBe(`/Users/alex/Library/LaunchAgents/${MACOS_COMPANION_LABEL}.plist`);
  });

  it('retries launchctl bootstrap after transient bootout race and falls back to user domain when gui domain fails', () => {
    const setup = fixture();
    let bootstrapAttempts = 0;
    const launchctl = vi.fn<CompanionServiceExecutor>((_cmd, args) => {
      if (args[0] === 'bootstrap' && args[1] === 'gui/501') {
        bootstrapAttempts += 1;
        throw new Error('Bootstrap failed: 5: Input/output error');
      }
    });
    const result = installMacOSCompanion({ ...setup, execFileSyncImpl: launchctl });
    expect(result.installed).toBe(true);
    expect(bootstrapAttempts).toBe(3);
    expect(launchctl).toHaveBeenCalledWith('launchctl', ['bootstrap', 'user/501', result.serviceFile], expect.anything());
    expect(launchctl).toHaveBeenCalledWith('launchctl', ['kickstart', '-k', `user/501/${MACOS_COMPANION_LABEL}`], expect.anything());

    // Subsequent status, stop, restart, and uninstall target the saved user/501 headless domain.
    launchctl.mockClear();
    launchctl.mockImplementation(() => '');
    runMacOSCompanionServiceCommand('status', { ...setup, execFileSyncImpl: launchctl });
    runMacOSCompanionServiceCommand('stop', { ...setup, execFileSyncImpl: launchctl });
    runMacOSCompanionServiceCommand('restart', { ...setup, execFileSyncImpl: launchctl });
    expect(launchctl.mock.calls.map(call => call[1])).toEqual([
      ['print', `user/501/${MACOS_COMPANION_LABEL}`],
      ['kill', 'SIGTERM', `user/501/${MACOS_COMPANION_LABEL}`],
      ['print', `user/501/${MACOS_COMPANION_LABEL}`],
      ['kickstart', '-k', `user/501/${MACOS_COMPANION_LABEL}`],
    ]);

    launchctl.mockClear();
    uninstallMacOSCompanion({ ...setup, execFileSyncImpl: launchctl });
    expect(launchctl).toHaveBeenCalledWith('launchctl', ['bootout', `gui/501/${MACOS_COMPANION_LABEL}`], expect.anything());
    expect(launchctl).toHaveBeenCalledWith('launchctl', ['bootout', `user/501/${MACOS_COMPANION_LABEL}`], expect.anything());
  });
});
