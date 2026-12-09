// @vitest-environment node

import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildCompanionBundle } from '../scripts/build-companion-bundle.mjs';
import { renderPosixCompanionInstaller, renderWindowsCompanionInstaller } from '../scripts/companion-bootstrap-scripts.mjs';
import { getCompanionCommand } from '../js/cli-companion-commands.js';
import { buildCliAgentSettingsSnapshot } from '../js/cli-agent-settings-presentation.js';
import { buildCliAgentModelsSnapshot } from '../js/cli-agent-models-presentation.js';
import { isAgentAllowedForDeployment } from '../js/agent-host-discovery.js';
import { createAgentHostService } from '../lib/agent-host-service.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('cross-platform companion prerequisite bootstrap scripts', () => {
  it('emits valid POSIX sh syntax and executes help and install --dry-run against a local companion origin', async () => {
    const root = mkdtempSync(join(tmpdir(), 'getbased-bootstrap-test-'));
    roots.push(root);
    const outDir = join(root, 'dist');
    await buildCompanionBundle({ outputRoot: outDir });
    const shPath = join(outDir, 'install-companion.sh');
    const bundleBytes = readFileSync(join(outDir, 'getbased-companion.mjs'));

    expect(() => execFileSync('sh', ['-n', shPath], { encoding: 'utf8' })).not.toThrow();
    expect(() => execFileSync('bash', ['-n', shPath], { encoding: 'utf8' })).not.toThrow();

    const shBytes = readFileSync(shPath);
    const server = createServer((req, res) => {
      if (req.url === '/getbased-companion.mjs') {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
        res.end(bundleBytes);
        return;
      }
      if (req.url === '/install-companion.sh') {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(shBytes);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    try {
      const origin = `http://127.0.0.1:${port}`;
      const fakeHome = join(root, 'home');
      const fakeBin = join(root, 'bin');
      const fakeTmp = join(root, 'tmp');
      mkdirSync(fakeHome, { recursive: true });
      mkdirSync(fakeBin, { recursive: true });
      mkdirSync(fakeTmp, { recursive: true });
      const fakeCodex = join(fakeBin, 'codex');
      writeFileSync(fakeCodex, '#!/bin/sh\necho "codex-cli 0.175.0"\n');
      chmodSync(fakeCodex, 0o755);

      const env = {
        ...process.env,
        HOME: fakeHome,
        TMPDIR: fakeTmp,
        XDG_DATA_HOME: join(fakeHome, '.local', 'share'),
        XDG_CONFIG_HOME: join(fakeHome, '.config'),
        PATH: `${dirname(process.execPath)}:${fakeBin}:/usr/bin:/bin`,
      };

      // Plant hostile symlinks at legacy fixed /tmp paths; neither installer nor one-liner may touch them.
      const sentinel = join(root, 'sentinel.txt');
      writeFileSync(sentinel, 'DO_NOT_OVERWRITE');
      symlinkSync(sentinel, join(fakeTmp, 'getbased-companion.mjs'));
      symlinkSync(sentinel, join(fakeTmp, 'getbased-install-companion.sh'));

      const execFileAsync = promisify(execFile);
      const { stdout: help } = await execFileAsync('sh', [shPath, 'help', '--origin', origin], { encoding: 'utf8', env });
      expect(help).toContain('getbased Companion');
      expect(help).toContain('getbased-companion install');

      const { stdout: dryRun } = await execFileAsync('sh', [shPath, 'install', '--origin', origin, '--dry-run'], { encoding: 'utf8', env });
      expect(dryRun).toContain('Dry run successful');
      expect(dryRun).toContain('getbased-companion.service');

      // Exercise the exact copied POSIX one-liner (with --dry-run appended) via sh -c.
      const oneLiner = getCompanionCommand('linux', 'install', { origin }).replace(' install ', ' install --dry-run ');
      const { stdout: copiedDryRun } = await execFileAsync('sh', ['-c', oneLiner], { encoding: 'utf8', env });
      expect(copiedDryRun).toContain('Dry run successful');

      // Sentinel must stay intact and no temporary installer/bundle directories may linger.
      expect(readFileSync(sentinel, 'utf8')).toBe('DO_NOT_OVERWRITE');
      expect(readdirSync(fakeTmp).sort()).toEqual(['getbased-companion.mjs', 'getbased-install-companion.sh']);

      await expect(execFileAsync('sh', [shPath, 'help', '--origin', 'http://untrusted.example'], {
        encoding: 'utf8', env,
      })).rejects.toThrow();
    } finally {
      server.close();
    }
  });

  it('covers Linux glibc/musl, macOS arm64/x64, and Windows PowerShell 5.1/7+ prerequisite bootstrapping', () => {
    const posix = renderPosixCompanionInstaller();
    expect(posix).toContain('curl -fsSL');
    expect(posix).toContain('wget -qO');
    expect(posix).toContain('python3');
    expect(posix).toContain('is_musl_linux');
    expect(posix).toContain('unofficial-builds.nodejs.org');
    expect(posix).toContain('https://nodejs.org/dist/latest-v24.x');
    expect(posix).toContain('SHASUMS256.txt');
    expect(posix).toContain('sha256sum');
    expect(posix).toContain('shasum -a 256');
    expect(posix).toContain('openssl dgst -sha256');
    expect(posix).toContain('Library/Application Support/getbased/companion');
    expect(posix).toContain('mktemp -d "${TMPDIR:-/tmp}/getbased-companion.XXXXXX"');
    expect(posix).not.toContain('TEMP_BUNDLE="${TMPDIR:-/tmp}/getbased-companion.mjs"');

    const posixCmd = getCompanionCommand('linux', 'run', { origin: 'https://app.getbased.health' });
    expect(posixCmd).toContain('mktemp "${TMPDIR:-/tmp}/getbased-install.XXXXXX"');
    expect(posixCmd).not.toContain('getbased-install-companion.sh');
    const winCmd = getCompanionCommand('windows', 'run', { origin: 'https://app.getbased.health' });
    expect(winCmd).toContain('[guid]::NewGuid()');
    expect(winCmd).not.toContain("'getbased-install-companion.ps1'");

    const ps1 = renderWindowsCompanionInstaller();
    expect(ps1).toContain('[guid]::NewGuid()');
    expect(ps1).not.toContain("Join-Path $env:TEMP 'getbased-companion.mjs'");
    expect(ps1).toContain("$Action -eq 'uninstall'");
    expect(ps1).toContain('Remove-Item -LiteralPath $runtimeDir -Recurse -Force');
    expect(ps1).toContain('[Net.SecurityProtocolType]::Tls12');
    expect(ps1).toContain('-UseBasicParsing');
    expect(ps1).toContain('OSArchitecture');
    expect(ps1).toContain('arm64');
    expect(ps1).toContain('https://nodejs.org/dist/latest-v24.x');
    expect(ps1).toContain('SHASUMS256.txt');
    expect(ps1).toContain('Get-FileHash -LiteralPath $zipPath -Algorithm SHA256');
    expect(ps1).toContain('Expand-Archive');
    expect(ps1).toContain("SetEnvironmentVariable('Path'");
    expect(ps1).toContain('Refusing untrusted companion origin');
  });

  it('offers Grok sign-in action and deduplicates OpenCode default reasoning effort option', () => {
    const settings = buildCliAgentSettingsSnapshot([{
      id: 'grok', name: 'Grok Build', description: 'SpaceXAI coding agent CLI', version: 'grok 1.0.106',
      status: 'login_required', compatible: true, endpoint: 'http://127.0.0.1:8324', token: '0123456789abcdef',
      message: 'Run `grok login` once, then check the connection again.', companionVersion: '1.3.3',
      runtimeMode: 'installed', platform: 'linux', paused: false, controlAuthorized: false,
      protocolVersion: 5, capabilities: ['companion-control', 'companion-restart', 'companion-management'],
    }], {
      selectedAgent: 'grok', backend: 'direct', collapsed: new Set(), platform: 'linux',
      origin: 'https://app.getbased.health', theme: 'dark',
    });
    expect(settings.rows[0]?.login).toBe(true);
    expect(settings.rows[0]?.status).toContain('grok login');

    const models = buildCliAgentModelsSnapshot([{
      id: 'openrouter/z-ai/glm-5.3-flashx', model: 'openrouter/z-ai/glm-5.3-flashx',
      displayName: 'OpenRouter / GLM-5.3-FlashX', description: '', isDefault: true,
      defaultReasoningEffort: 'default', inputModalities: ['text', 'image'],
      supportedReasoningEfforts: [
        { reasoningEffort: 'low', description: '' },
        { reasoningEffort: 'high', description: '' },
        { reasoningEffort: 'default', description: '' },
      ],
    }], [{ id: 'local', label: 'Local CLI', kind: 'local', status: 'available' }], {
      agent: 'opencode', target: 'local', model: '', effort: '', providerFilter: '',
    });
    const effortPicker = models.pickers.find(p => p.id === 'cli-agent-effort')!;
    expect(effortPicker.options).toEqual([
      { value: '', label: 'Default' },
      { value: 'low', label: 'low' },
      { value: 'high', label: 'high' },
    ]);
  });

  it('restricts Antigravity to self-hosted interactive chat only (no hosted exposure, no background feature jobs)', async () => {
    expect(isAgentAllowedForDeployment('antigravity', { hostname: 'localhost' })).toBe(true);
    expect(isAgentAllowedForDeployment('antigravity', { hostname: '127.0.0.1' })).toBe(true);
    expect(isAgentAllowedForDeployment('antigravity', { hostname: 'health.example.ts.net' })).toBe(true);
    expect(isAgentAllowedForDeployment('antigravity', { hostname: 'app.getbased.health' })).toBe(false);
    expect(isAgentAllowedForDeployment('antigravity', { hostname: 'getbased.health' })).toBe(false);

    const token = 'antigravity-test-token-0123456789';
    const service = createAgentHostService({
      appServer: null,
      token,
      workspaceRoot: tmpdir(),
      agents: [{
        id: 'antigravity',
        name: 'Antigravity',
        description: 'Google Antigravity CLI · interactive chat only',
        status: 'available',
        compatible: true,
        supportsFeatureJobs: false,
        protocol: 'acp',
        client: {
          ensureSession: async () => ({ sessionId: 's1', configOptions: [], modelState: null }),
          configureSession: async () => [],
          prompt: async () => ({ stopReason: 'end_turn' }),
          getModelCatalog: async () => [],
        },
      }],
    });

    const targetsRes = await service.handleRequest(new Request('http://127.0.0.1:8324/v1/targets?agent=antigravity', {
      headers: { Authorization: `Bearer ${token}` },
    }));
    const targetsBody = await targetsRes.json() as { targets: Array<{ id: string; supportsFeatureJobs: boolean }> };
    expect(targetsRes.status).toBe(200);
    expect(targetsBody.targets[0]).toMatchObject({ id: 'local', supportsFeatureJobs: false });

    const featureRes = await service.handleRequest(new Request('http://127.0.0.1:8324/v1/turns', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agent: 'antigravity',
        target: 'local',
        purpose: 'feature',
        prompt: 'Extract labs from text',
        tools: [],
      }),
    }));
    expect(featureRes.status).toBe(400);
    expect(await featureRes.json()).toEqual({
      error: 'Antigravity supports interactive chat only. Choose another provider for background feature jobs.',
    });
  });
});
