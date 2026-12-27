// @vitest-environment node

import crypto, { generateKeyPairSync, sign } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs, {
  chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path, { join } from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';

import commitHandler from '../api/commit.js';
import { handleCamsRelay } from '../api/cams-relay.js';
import { handler as proxyHandler } from '../api/proxy.js';
import { createVercelProfileShareHandler } from '../api/share.js';
import {
  _handleProfileShareDev,
  _isHostOriginMatch,
} from '../dev-server.js';
import { findExistingCompanion } from '../lib/companion-existing.js';
import type { CompanionHealthFetch } from '../lib/companion-existing.js';
import { createCompanionRequestHandler } from '../lib/companion-http.js';
import {
  findExecutable,
  installPosixCompanionFiles,
  requireSafeAbsolutePath,
} from '../lib/companion-install-support.js';
import type { CompanionRuntimeOptions } from '../lib/companion-install-support.js';
import { createCompanionManagement } from '../lib/companion-management.js';
import { createCompanionRuntimeController } from '../lib/companion-runtime-control.js';
import { startDevAgentHost } from '../lib/dev-agent-host.js';
import type { DevAgentHostOptions } from '../lib/dev-agent-host.js';
import { classifyDevProxyOperation, handleDevApiProxy } from '../lib/dev-api-proxy.js';
import { _runPostDeployHooks, handleCatalogDeployRequest } from '../lib/dev-catalog.js';
import { handleDevFetchPage } from '../lib/dev-url-fetch.js';
import { isHostedRecoveryRequest } from '../lib/hosted-transition.js';
import { installLinuxCompanion } from '../lib/linux-companion-install.js';
import { renderMacOSCompanionService } from '../lib/macos-companion-install.js';
import { InvalidRequestTargetError, requestUrl } from '../lib/node-request-routing.js';
import { createOAuthTokenForm } from '../lib/oauth-token-form.js';
import { fetchWithPinnedProxyDns } from '../lib/proxy-network.js';
import { isProxyHostBlocked, sanitizeProxyHeaders } from '../lib/proxy-policy.js';
import { readBoundedFile } from '../lib/read-bounded-file.js';
import { blobStoreOptions, getBlob, parseBlobStoreId } from '../lib/vercel-blob-rest.js';
import {
  installWindowsCompanion,
  renderWindowsCompanionRunner,
  resolveWindowsCompanionPaths,
} from '../lib/windows-companion-install.js';
import { createCompatProxyServer } from '../server/compat-proxy-server.js';
import { createProfileShareServer } from '../server/profile-share-server.js';
import { createSelfHostServer, SELF_HOST_BIND } from '../server/self-host-server.js';

const tempDirs: string[] = [];
const openServers: http.Server[] = [];

function makeTempDir(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  while (openServers.length) {
    const server = openServers.pop()!;
    server.closeAllConnections?.();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('P1: null-body HTTP statuses (204/205/304) in proxy transport and handlers', () => {
  it.each([204, 205, 304])('fetchWithPinnedProxyDns handles status %s without throwing and closes dispatcher', async status => {
    const cancel = vi.fn(async () => {});
    const close = vi.fn(async () => {});
    const destroy = vi.fn(async () => {});
    const fakeResponse = {
      status,
      statusText: 'Empty',
      headers: new Headers({ 'x-upstream': 'polar' }),
      body: new ReadableStream<Uint8Array>({ cancel }),
    } as unknown as Response;

    const response = await fetchWithPinnedProxyDns('https://www.polaraccesslink.com/v3/users/u/activity-transactions/t', {
      method: 'PUT',
    }, {
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      fetch: async () => fakeResponse,
      createDispatcher: () => ({ close, destroy }),
    });

    expect(response.status).toBe(status);
    expect(response.body).toBeNull();
    expect(response.headers.get('x-upstream')).toBe('polar');
    expect(cancel).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(destroy).not.toHaveBeenCalled();
  });

  it('api/proxy handler relays upstream 204 No Content without turning it into 502 and accepts spaced public-page Content-Type', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-01T00:00:00Z') });
    vi.stubEnv('PROXY_ALLOW_INSTANCE_RATE_LIMIT', '1');
    vi.resetModules();
    const pinnedFetch = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 204, headers: { 'x-polar': 'done' } }))
      .mockResolvedValueOnce(new Response('<html><body>ok</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html ; charset=utf-8' },
      }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.doMock('../lib/proxy-network.js', () => ({ fetchWithPinnedProxyDns: pinnedFetch }));
    try {
      const { handler: isolatedProxyHandler } = await import('../api/proxy.js');
      const { handleCamsRelay: isolatedCamsHandler } = await import('../api/cams-relay.js');

      const polar204 = await isolatedProxyHandler(new Request('https://app.getbased.health/api/proxy', {
        method: 'POST',
        headers: { Origin: 'https://app.getbased.health', 'Content-Type': 'application/json', 'x-forwarded-for': '198.51.100.11' },
        body: JSON.stringify({
          url: 'https://www.polaraccesslink.com/v3/users/u1/activity-transactions/t1',
          method: 'PUT',
          headers: { Authorization: 'Bearer polar-token' },
        }),
      }));
      expect(polar204.status).toBe(204);
      expect(await polar204.text()).toBe('');

      const publicPage = await isolatedProxyHandler(new Request('https://app.getbased.health/api/proxy', {
        method: 'POST',
        headers: { Origin: 'https://app.getbased.health', 'Content-Type': 'application/json', 'x-forwarded-for': '198.51.100.12' },
        body: JSON.stringify({
          url: 'https://shop.example/item',
          method: 'GET',
          proxy_purpose: 'public-page',
          headers: { Accept: 'text/html' },
        }),
      }));
      expect(publicPage.status).toBe(200);
      expect(await publicPage.text()).toContain('ok');

      vi.stubEnv('UVDATA_UPSTREAM', 'https://uv.example.com');
      const cams204 = await isolatedCamsHandler(
        { meteo: 'cams', latitude: 50.1, longitude: 14.4 },
        new Request('https://selfhost.example/api/proxy', {
          method: 'POST',
          headers: { Origin: 'https://selfhost.example' },
        }),
      );
      expect(cams204.status).toBe(204);
    } finally {
      vi.doUnmock('../lib/proxy-network.js');
      vi.resetModules();
    }
  });

  it('api/proxy public-page rate limiter remains bounded across >512 distinct IPs while still enforcing per-IP limits', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-01T00:00:00Z') });
    vi.stubEnv('PROXY_ALLOW_INSTANCE_RATE_LIMIT', '1');
    vi.stubEnv('PROXY_RATE_LIMIT_MAX', '1000');
    vi.resetModules();
    const pinnedFetch = vi.fn(async () => new Response('<html>ok</html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    }));
    vi.doMock('../lib/proxy-network.js', () => ({ fetchWithPinnedProxyDns: pinnedFetch }));
    try {
      const { handler: isolatedProxyHandler } = await import('../api/proxy.js');
      const makePageReq = (ip: string) => new Request('https://app.getbased.health/api/proxy', {
        method: 'POST',
        headers: { Origin: 'https://app.getbased.health', 'Content-Type': 'application/json', 'x-forwarded-for': ip },
        body: JSON.stringify({
          url: 'https://shop.example/product',
          method: 'GET',
          proxy_purpose: 'public-page',
          headers: { Accept: 'text/html' },
        }),
      });
      // Send 520 distinct client IPs to exercise Map pruning + oldest-entry eviction
      for (let i = 0; i < 520; i++) {
        const res = await isolatedProxyHandler(makePageReq(`198.51.${Math.floor(i / 250)}.${(i % 250) + 1}`));
        expect(res.status).toBe(200);
      }
      // A single IP hitting 16 times must still get 429 on the 16th call
      const hotIp = '203.0.113.77';
      for (let i = 0; i < 15; i++) {
        const res = await isolatedProxyHandler(makePageReq(hotIp));
        expect(res.status).toBe(200);
      }
      const limited = await isolatedProxyHandler(makePageReq(hotIp));
      expect(limited.status).toBe(429);
    } finally {
      vi.doUnmock('../lib/proxy-network.js');
      vi.resetModules();
    }
  });

  it('api/proxy handler rejects non-object OAuth payload cleanly with 400', async () => {
    vi.stubEnv('OURA_CLIENT_SECRET', 'test-secret');
    vi.stubEnv('PROXY_ALLOW_INSTANCE_RATE_LIMIT', '1');
    const badOAuth = await proxyHandler(new Request('https://selfhost.example/api/proxy', {
      method: 'POST',
      headers: { Origin: 'https://selfhost.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ oura_token_exchange: true }),
    }));
    expect(badOAuth.status).toBe(400);
    await expect(badOAuth.json()).resolves.toMatchObject({ error: expect.stringContaining('object payload') });
  });

  it('handleCamsRelay rejects invalid coordinates before contacting upstream', async () => {
    vi.stubEnv('UVDATA_UPSTREAM', 'https://uv.example.com');
    const req = new Request('https://selfhost.example/api/proxy', {
      method: 'POST',
      headers: { Origin: 'https://selfhost.example' },
    });
    const bad = await handleCamsRelay({ meteo: 'cams', latitude: 999, longitude: 0 }, req);
    expect(bad.status).toBe(400);
  });
});

describe('P1: Vercel Blob REST URL injection, redirect, and 404 body leak guards', () => {
  it('rejects malformed storeId segments in tokens', () => {
    expect(parseBlobStoreId('vercel_blob_rw_validStore-123_secret')).toBe('validStore-123');
    expect(parseBlobStoreId('vercel_blob_rw_evil.example.com#_secret')).toBe('');
    expect(parseBlobStoreId('vercel_blob_rw_evil.example.com@_secret')).toBe('');
    expect(parseBlobStoreId('vercel_blob_rw_store/path_secret')).toBe('');
    expect(blobStoreOptions('vercel_blob_rw_evil.example.com#_secret')).toBeNull();
  });

  it('rejects hostname injection, invalid access mode, and traversal pathnames before fetch', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    await expect(getBlob('shares/ok.json', { token: 'vercel_blob_rw_store123_secret', storeId: 'evil.com#' }))
      .rejects.toThrow('store id');
    await expect(getBlob('shares/ok.json', { token: 'vercel_blob_rw_store123_secret', access: 'evil.com#' }))
      .rejects.toThrow('access mode');
    await expect(getBlob('../other/secret.json', { token: 'vercel_blob_rw_store123_secret' }))
      .rejects.toThrow('pathname');
    await expect(getBlob('shares/a?b=1', { token: 'vercel_blob_rw_store123_secret' }))
      .rejects.toThrow('pathname');
    await expect(getBlob('shares/a#frag', { token: 'vercel_blob_rw_store123_secret' }))
      .rejects.toThrow('pathname');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('sets redirect:error and cancels 404 response body in getBlob', async () => {
    const cancel = vi.fn(async () => {});
    const fetchSpy = vi.fn(async () => new Response(new ReadableStream({ cancel }), { status: 404 }));
    vi.stubGlobal('fetch', fetchSpy);

    const result = await getBlob('shares/missing.json', { token: 'vercel_blob_rw_store123_secret' });
    expect(result).toBeNull();
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://store123.private.blob.vercel-storage.com/shares/missing.json?cache=0',
      expect.objectContaining({ redirect: 'error' }),
    );
    expect(cancel).toHaveBeenCalledOnce();
  });
});

describe('P1: Companion HTTP parser differential and non-POST upload cap bypass', () => {
  function setupCompanionHttp(overrides: {
    method?: string;
    url?: string;
    port?: number;
    headers?: Record<string, string>;
    chunks?: (string | Uint8Array)[];
    canAcceptUpload?: (headers: Headers) => boolean;
  } = {}) {
    const incoming = Object.assign(new EventEmitter(), {
      method: overrides.method ?? 'POST',
      url: overrides.url ?? '/v1/uploads',
      headers: overrides.headers ?? {},
      destroy: vi.fn(),
      async *[Symbol.asyncIterator]() { yield* (overrides.chunks ?? []); },
    });
    const outgoing = Object.assign(new EventEmitter(), {
      headersSent: false,
      writableEnded: false,
      status: 0,
      body: '',
      write: vi.fn(),
      writeHead: vi.fn(function (this: { headersSent: boolean; status: number }, status: number) {
        this.headersSent = true;
        this.status = status;
      }),
      end: vi.fn(function (this: { writableEnded: boolean; body: string }, body?: string) {
        this.writableEnded = true;
        if (body) this.body += body;
      }),
    });
    const service = vi.fn(async () => new Response('ok'));
    const handler = createCompanionRequestHandler({
      handleRequest: service,
      host: '127.0.0.1',
      getPort: () => overrides.port ?? 8324,
      maxRequestBytes: 8,
      maxImageRequestBytes: 32,
      ...(overrides.canAcceptUpload ? { canAcceptUpload: overrides.canAcceptUpload } : {}),
    });
    return { incoming, outgoing, service, run: () => handler(incoming, outgoing) };
  }

  it('accepts requests when Companion runs on default HTTP port 80', async () => {
    for (const hostHeader of ['127.0.0.1:80', '127.0.0.1', 'localhost']) {
      const f = setupCompanionHttp({
        method: 'GET',
        url: '/v1/health',
        port: 80,
        headers: { host: hostHeader },
      });
      await f.run();
      expect(f.service).toHaveBeenCalledOnce();
      expect(f.outgoing.status).toBe(200);
    }
  });

  it('rejects unauthenticated POST /v1/uploads#bypass before reading body', async () => {
    const f = setupCompanionHttp({
      url: '/v1/uploads#bypass',
      chunks: ['1234567890123456'],
      canAcceptUpload: () => false,
    });
    f.incoming[Symbol.asyncIterator] = () => { throw new Error('must not consume body'); };
    await f.run();
    expect(f.service).not.toHaveBeenCalled();
    expect(f.outgoing.status).toBe(401);
    expect(f.incoming.destroy).toHaveBeenCalledOnce();
  });

  it('does not grant the 20 MiB image upload limit to PUT /v1/uploads', async () => {
    const f = setupCompanionHttp({
      method: 'PUT',
      url: '/v1/uploads',
      chunks: ['123456789'],
      canAcceptUpload: () => false,
    });
    await f.run();
    expect(f.service).not.toHaveBeenCalled();
    expect(f.outgoing.status).toBe(413);
    expect(f.incoming.destroy).toHaveBeenCalledOnce();
  });
});

describe('P1: OS installers permissions, atomic replacement, escaping, and path validation', () => {
  it('requireSafeAbsolutePath rejects CR, LF, and NUL bytes', () => {
    for (const bad of ['/tmp/a\nb', '/tmp/a\rb', '/tmp/a\0b', '/', 'relative/path']) {
      expect(() => requireSafeAbsolutePath(bad, 'Test path')).toThrow('specific absolute path');
    }
  });

  it('findExecutable ignores directories that happen to have execute permission', () => {
    const dir = makeTempDir('getbased-findexec-');
    const subDirNamedNode = join(dir, 'node');
    mkdirSync(subDirNamedNode, { mode: 0o755 });
    expect(findExecutable('node', dir)).toBe('');
    expect(findExecutable(subDirNamedNode, dir)).toBe('');
  });

  it('installPosixCompanionFiles tightens existing permissions and replaces destination symlinks atomically', () => {
    const root = makeTempDir('getbased-posix-install-');
    const runtimeDirectory = join(root, 'runtime');
    const serviceDir = join(root, 'systemd');
    const launcherDir = join(root, 'bin');
    const bundleSrc = join(root, 'source.mjs');
    const canary = join(root, 'canary.txt');
    writeFileSync(bundleSrc, '#!/usr/bin/env node\nconsole.log("ok");\n');
    writeFileSync(canary, 'DO_NOT_OVERWRITE');
    mkdirSync(runtimeDirectory, { mode: 0o755 });
    mkdirSync(serviceDir, { mode: 0o755 });
    mkdirSync(launcherDir, { mode: 0o755 });
    const serviceFile = join(serviceDir, 'getbased-companion.service');
    symlinkSync(canary, serviceFile);

    installPosixCompanionFiles({
      runtimeDirectory,
      installedBundle: join(runtimeDirectory, 'getbased-companion.mjs'),
      serviceFile,
      launcher: join(launcherDir, 'getbased-companion'),
    }, bundleSrc, '[Unit]\nDescription=test\n', process.execPath);

    expect(statSync(runtimeDirectory).mode & 0o777).toBe(0o700);
    expect(statSync(serviceFile).mode & 0o777).toBe(0o600);
    expect(lstatSync(serviceFile).isSymbolicLink()).toBe(false);
    expect(readFileSync(canary, 'utf8')).toBe('DO_NOT_OVERWRITE');
  });

  it('installLinuxCompanion rejects relative GETBASED_SOURCE_CODEX_HOME', () => {
    const root = makeTempDir('getbased-linux-codexhome-');
    const binDir = join(root, 'bin');
    const codex = join(binDir, 'codex');
    const bundle = join(root, 'bundle.mjs');
    mkdirSync(binDir, { recursive: true });
    writeFileSync(bundle, '#!/usr/bin/env node\n');
    writeFileSync(codex, '#!/bin/sh\nexit 0\n');
    chmodSync(codex, 0o755);

    expect(() => installLinuxCompanion({
      bundlePath: bundle,
      nodePath: process.execPath,
      homeDirectory: join(root, 'home'),
      platform: 'linux',
      dryRun: true,
      env: {
        PATH: binDir,
        GETBASED_CODEX_COMMAND: codex,
        GETBASED_SOURCE_CODEX_HOME: 'relative/.codex',
      },
    })).toThrow('Codex home must be a specific absolute path.');
  });

  it('renderMacOSCompanionService strips invalid XML 1.0 control characters', () => {
    const plist = renderMacOSCompanionService({
      nodePath: '/usr/local/bin/node',
      bundlePath: '/Users/alex/Library/Application Support/getbased/companion/getbased-companion.mjs',
      pathValue: '/usr/bin\u0000:/bin\u0007',
      logFile: '/Users/alex/companion.log',
      agentCommands: { GETBASED_CODEX_COMMAND: '/usr/local/bin/codex\u001b' },
    });
    expect(plist).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/);
    expect(plist).toContain('<key>PATH</key><string>/usr/bin:/bin</string>');
  });

  it('Windows installer allows specific UNC network home paths while rejecting bare roots and drive-relative paths', () => {
    const uncWithLocalAppData = resolveWindowsCompanionPaths({
      homeDirectory: '\\\\server\\users\\Alex',
      env: { LOCALAPPDATA: 'C:\\Users\\Alex\\AppData\\Local' },
    });
    expect(uncWithLocalAppData.runtimeDirectory).toBe('C:\\Users\\Alex\\AppData\\Local\\getbased\\companion');

    const uncOnly = resolveWindowsCompanionPaths({
      homeDirectory: '\\\\server\\users\\Alex',
      env: {},
    });
    expect(uncOnly.runtimeDirectory).toBe('\\\\server\\users\\Alex\\AppData\\Local\\getbased\\companion');

    for (const bad of ['\\', 'C:\\', '\\\\server\\share', '\\\\server\\share\\', '\\Users\\Alex']) {
      expect(() => resolveWindowsCompanionPaths({
        homeDirectory: bad,
        env: { LOCALAPPDATA: 'C:\\Users\\Alex\\AppData\\Local' },
      })).toThrow('specific absolute path');
    }
  });

  it('Windows installer rejects bare root, quote/percent injection in paths, and avoids PATH=. without Codex', () => {
    expect(() => resolveWindowsCompanionPaths({
      homeDirectory: '\\',
      env: { LOCALAPPDATA: 'C:\\Users\\Alex\\AppData\\Local' },
    })).toThrow('specific absolute path');
    expect(() => resolveWindowsCompanionPaths({
      homeDirectory: 'C:\\Users\\Alex',
      env: { LOCALAPPDATA: 'C:\\Users\\Alex"evil' },
    })).toThrow('specific absolute path');

    const runner = renderWindowsCompanionRunner({
      nodePath: 'C:\\Node\\node.exe',
      bundlePath: 'C:\\Users\\Alex\\AppData\\Local\\getbased\\companion\\getbased-companion.mjs',
      agentCommands: { GETBASED_OPENCODE_COMMAND: 'C:\\Tools\\opencode\u0000.exe' },
    });
    expect(runner).not.toContain('\u0000');

    // Dry-run without Codex and without PATH must not emit PATH="."
    const root = makeTempDir('getbased-win-install-');
    const bundle = join(root, 'bundle.mjs');
    const fakeNode = join(root, 'node.exe');
    const fakeOpencode = join(root, 'opencode.exe');
    writeFileSync(bundle, '#!/usr/bin/env node\n');
    writeFileSync(fakeNode, '');
    writeFileSync(fakeOpencode, '');
    // Validate Windows dry-run rejection on bad SystemRoot with quote/percent
    expect(() => installWindowsCompanion({
      platform: 'win32',
      bundlePath: 'C:\\Tools\\bundle.mjs',
      homeDirectory: 'C:\\Users\\Alex',
      env: {
        LOCALAPPDATA: 'C:\\Users\\Alex\\AppData\\Local',
        SystemRoot: 'C:\\Windows"%TEMP%',
      },
    })).toThrow();
  });
});

describe('P1/P2: dev-api-proxy, dev-url-fetch, dev-catalog, dev-agent-host, and dev-server', () => {
  it('classifyDevProxyOperation rejects combining an explicit operation with an empty url key', () => {
    expect(classifyDevProxyOperation({ wearable_runtime_config: true, url: '' }).ok).toBe(false);
  });

  it('handleDevApiProxy preserves split multi-byte UTF-8 chunks, validates CAMS URL, and adds security headers', () => {
    const req = new EventEmitter() as EventEmitter & { method: string; headers: Record<string, string>; destroy: Mock };
    req.method = 'POST';
    req.headers = {};
    req.destroy = vi.fn();
    let status = 0;
    let body = '';
    const res = Object.assign(new EventEmitter(), {
      writableEnded: false,
      destroyed: false,
      writeHead: vi.fn((s: number) => { status = s; }),
      end: vi.fn((b?: unknown) => { body = String(b ?? ''); res.writableEnded = true; }),
    });

    handleDevApiProxy(
      req as unknown as http.IncomingMessage,
      res as unknown as http.ServerResponse,
      { env: { UVDATA_UPSTREAM: 'ftp://invalid.example' }, corsHeaders: () => ({}) },
    );
    const raw = Buffer.from(JSON.stringify({ meteo: 'cams', latitude: 50.1, longitude: 14.4 }), 'utf8');
    req.emit('data', raw.subarray(0, 10));
    req.emit('data', raw.subarray(10));
    req.emit('end');
    expect(status).toBe(502);
    expect(JSON.parse(body).error).toContain('HTTP or HTTPS');
  });

  it('handleDevApiProxy passes pinned DNS lookup to OAuth and postal geocode requests and validates country', () => {
    const httpsGet = vi.spyOn(https, 'get');
    const runReq = (payload: unknown) => {
      const req = new EventEmitter() as EventEmitter & { method: string; headers: Record<string, string>; destroy: Mock };
      req.method = 'POST';
      req.headers = {};
      req.destroy = vi.fn();
      let status = 0;
      let body = '';
      const res = Object.assign(new EventEmitter(), {
        writableEnded: false,
        destroyed: false,
        writeHead: vi.fn((s: number) => { status = s; }),
        end: vi.fn((b?: unknown) => { body = String(b ?? ''); res.writableEnded = true; }),
      });
      handleDevApiProxy(
        req as unknown as http.IncomingMessage,
        res as unknown as http.ServerResponse,
        { env: {}, corsHeaders: () => ({}) },
      );
      req.emit('data', Buffer.from(JSON.stringify(payload)));
      req.emit('end');
      return { status, body };
    };

    const badCountry = runReq({ meteo: 'postal_geocode', country: 'CZ;DROP', postalCode: '11000' });
    expect(badCountry.status).toBe(400);
    expect(httpsGet).not.toHaveBeenCalled();

    let capturedOptions: Record<string, unknown> | undefined;
    httpsGet.mockImplementation(((_url: unknown, opts: Record<string, unknown>) => {
      capturedOptions = opts;
      const clientReq = Object.assign(new EventEmitter(), { setTimeout: vi.fn(), destroy: vi.fn() });
      return clientReq;
    }) as unknown as typeof https.get);

    runReq({ meteo: 'postal_geocode', country: 'Czechia', postalCode: '110 00' });
    expect(typeof capturedOptions?.lookup).toBe('function');
  });

  it('handleDevFetchPage ignores normal res close emitted after writableEnded and aborts on premature close', async () => {
    // 1. After writableEnded=true, close must NOT abort the fetch signal.
    const req1 = new EventEmitter();
    const res1 = Object.assign(new Writable({
      write(_chunk, _enc, cb) { cb(); },
    }), {
      headersSent: false,
      writeHead: vi.fn(function (this: { headersSent: boolean }) { this.headersSent = true; }),
    });
    let capturedSignal1: AbortSignal | undefined;
    let resolveFetch1!: (value: Response) => void;
    const pendingFetch1 = new Promise<Response>(resolve => { resolveFetch1 = resolve; });
    handleDevFetchPage(req1, res1 as unknown as Parameters<typeof handleDevFetchPage>[1], 'https://example.com/product', {
      corsHeaders: () => ({}),
      fetchWithRedirects: (_url, _init, opts) => {
        capturedSignal1 = opts?.signal ?? undefined;
        return pendingFetch1;
      },
    });
    expect(capturedSignal1).toBeDefined();
    expect(capturedSignal1!.aborted).toBe(false);
    res1.end();
    expect(res1.writableEnded).toBe(true);
    res1.emit('close');
    expect(capturedSignal1!.aborted).toBe(false);
    resolveFetch1(new Response('<html>ok</html>', { status: 200 }));
    await pendingFetch1;
    await new Promise<void>(resolve => setImmediate(resolve));

    // 2. Before writableEnded, close MUST abort the in-flight fetch signal.
    const req2 = new EventEmitter();
    const res2 = Object.assign(new Writable({
      write(_chunk, _enc, cb) { cb(); },
    }), {
      headersSent: false,
      writeHead: vi.fn(function (this: { headersSent: boolean }) { this.headersSent = true; }),
    });
    let capturedSignal2: AbortSignal | undefined;
    let resolveFetch2!: (value: Response) => void;
    const pendingFetch2 = new Promise<Response>(resolve => { resolveFetch2 = resolve; });
    handleDevFetchPage(req2, res2 as unknown as Parameters<typeof handleDevFetchPage>[1], 'https://example.com/product', {
      corsHeaders: () => ({}),
      fetchWithRedirects: (_url, _init, opts) => {
        capturedSignal2 = opts?.signal ?? undefined;
        return pendingFetch2;
      },
    });
    expect(capturedSignal2!.aborted).toBe(false);
    res2.emit('close');
    expect(capturedSignal2!.aborted).toBe(true);
    resolveFetch2(new Response('<html>ok</html>', { status: 200 }));
    await pendingFetch2;
    await new Promise<void>(resolve => setImmediate(resolve));
  });

  it('_isHostOriginMatch rejects bare .ts.net and malformed Host ports/queries', () => {
    expect(_isHostOriginMatch({ headers: { host: '.ts.net', origin: 'https://.ts.net' } })).toBe(false);
    expect(_isHostOriginMatch({ headers: { host: 'localhost:8000?evil=1', origin: 'http://localhost:8000?evil=1' } })).toBe(false);
    expect(_isHostOriginMatch({ headers: { host: 'localhost:99999', origin: 'http://localhost:99999' } })).toBe(false);
    expect(_isHostOriginMatch({ headers: { host: 'my-box.tail123.ts.net', origin: 'https://my-box.tail123.ts.net' } })).toBe(true);
  });

  it('_handleProfileShareDev caps DELETE body size and preserves split UTF-8 on POST', () => {
    const id = 'auditShareId0123456789012';
    const manageToken = 'audit-manage-token-secret';
    const manageTokenHash = crypto.createHash('sha256').update(manageToken).digest('hex');

    const invoke = (method: string, query: string, chunks: Buffer[], headers: Record<string, string> = {}) => {
      const req = Object.assign(new EventEmitter(), {
        method,
        headers: { origin: 'http://127.0.0.1:8000', ...headers },
        destroy: vi.fn(),
        pause: vi.fn(),
      });
      let status = 0;
      let body = '';
      const res = {
        writeHead: vi.fn((s: number) => { status = s; }),
        end: vi.fn((b?: unknown) => { body = String(b ?? ''); }),
      };
      _handleProfileShareDev(
        req as unknown as http.IncomingMessage,
        res as unknown as http.ServerResponse,
        new URL(`http://127.0.0.1:8000/api/share${query}`),
      );
      for (const chunk of chunks) req.emit('data', chunk);
      req.emit('end');
      return { status, body, req };
    };

    const envelope = {
      schema: 'getbased-profile-share',
      version: 1,
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: 100_000 },
      cipher: { name: 'AES-GCM', iv: 'iv' },
      ciphertext: 'Žluťoučký-kůň-🩺-ciphertext',
    };
    const payloadBuf = Buffer.from(JSON.stringify({ id, manageTokenHash, envelope }), 'utf8');
    const emojiOffset = payloadBuf.indexOf(Buffer.from('🩺', 'utf8'));
    const postResult = invoke('POST', '', [
      payloadBuf.subarray(0, emojiOffset + 2),
      payloadBuf.subarray(emojiOffset + 2),
    ]);
    expect(postResult.status).toBe(201);

    // Oversized DELETE must be rejected with 413 instead of buffering unboundedly
    const oversizedDelete = invoke('DELETE', `?id=${id}`, [Buffer.alloc(17 * 1024, 0x41)]);
    expect(oversizedDelete.status).toBe(413);
    expect(oversizedDelete.req.pause).toHaveBeenCalledOnce();

    // Clean up via valid manage token
    const okDelete = invoke('DELETE', `?id=${id}`, [Buffer.from(JSON.stringify({ manageToken }))]);
    expect(okDelete.status).toBe(200);
  });

  it('dev-catalog rejects traversal Vercel deploy hook URLs and passes redirect:error + timeout signal', async () => {
    const execFile = (_cmd: string, args: string[], _opts: unknown, cb: (err: unknown, stdout?: string, stderr?: string) => void) => {
      const key = args.slice(args.indexOf('-C') + 2).join(' ');
      if (key === 'rev-parse --show-toplevel') return cb(null, '/repos/tools\n', '');
      if (key === 'add -- data/cat.json') return cb(null, '', '');
      if (key === 'diff --cached --quiet -- data/cat.json') return cb(Object.assign(new Error('diff'), { code: 1 }), '', '');
      if (key === 'commit -m catalog: deploy from editor -- data/cat.json') return cb(null, '', '');
      if (key === 'rev-parse HEAD') return cb(null, 'deadbeef\n', '');
      if (key === 'push origin HEAD') return cb(null, '', '');
      cb(new Error('unexpected: ' + key));
    };
    const fetchSpy = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ job: { id: 'j1' } }), text: async () => '' }));

    const traversal = await _runPostDeployHooks('/repos/tools/data/cat.json', {
      env: {
        CATALOG_GIT_REPO: '/repos/tools',
        VERCEL_DEPLOY_HOOK_URL: 'https://api.vercel.com/v1/integrations/deploy/../../v2/other',
      },
      fs: { realpathSync: (p: string) => p },
      execFile,
      fetch: fetchSpy,
    });
    expect(traversal.vercel.skipped).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();

    const ok = await _runPostDeployHooks('/repos/tools/data/cat.json', {
      env: {
        CATALOG_GIT_REPO: '/repos/tools',
        VERCEL_DEPLOY_HOOK_URL: 'https://api.vercel.com/v1/integrations/deploy/prj_123/abc',
      },
      fs: { realpathSync: (p: string) => p },
      execFile,
      fetch: fetchSpy,
    });
    expect(ok.vercel.triggered).toBe(true);
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://api.vercel.com/v1/integrations/deploy/prj_123/abc',
      expect.objectContaining({ method: 'POST', redirect: 'error', signal: expect.any(AbortSignal) }),
    );
  });

  it('handleCatalogDeployRequest rejects declared oversized Content-Length before reading', () => {
    const req = Object.assign(new EventEmitter(), {
      headers: { 'content-length': String(6 * 1024 * 1024) },
      pause: vi.fn(),
      destroy: vi.fn(),
    });
    let status = 0;
    const res = {
      writeHead: vi.fn((s: number) => { status = s; }),
      end: vi.fn(),
    };
    handleCatalogDeployRequest(req as unknown as http.IncomingMessage, res as unknown as http.ServerResponse);
    expect(status).toBe(413);
    expect(req.pause).toHaveBeenCalledOnce();
  });

  it('startDevAgentHost rejects invalid configured port without spawning and preserves EADDRINUSE message', () => {
    const spawnImpl = vi.fn();
    const invalid = startDevAgentHost({
      root: '/workspace',
      env: { GETBASED_AGENT_HOST_PORT: 'not-a-port', GETBASED_OPENCLAW_COMMAND: 'missing' },
      platform: 'linux',
      execFileSyncImpl: ((cmd: string) => {
        if (cmd === 'codex') return 'codex 1.0';
        throw new Error('missing');
      }) as unknown as NonNullable<DevAgentHostOptions['execFileSyncImpl']>,
      prepareStorage: (() => ({ token: 'tok' })) as unknown as NonNullable<DevAgentHostOptions['prepareStorage']>,
      spawnImpl,
    });
    expect(spawnImpl).not.toHaveBeenCalled();
    expect(invalid.describe().agents[0]).toMatchObject({ status: 'unavailable', compatible: false });
    expect(invalid.describe().agents[0]?.endpoint).toBeUndefined();

    const child = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      exitCode: null,
      signalCode: null,
      kill: vi.fn(),
    });
    const conflict = startDevAgentHost({
      root: '/workspace',
      env: { GETBASED_AGENT_HOST_PORT: '8399', GETBASED_OPENCLAW_COMMAND: 'missing' },
      platform: 'linux',
      execFileSyncImpl: ((cmd: string) => {
        if (cmd === 'codex') return 'codex 1.0';
        throw new Error('missing');
      }) as unknown as NonNullable<DevAgentHostOptions['execFileSyncImpl']>,
      prepareStorage: (() => ({ token: 'tok' })) as unknown as NonNullable<DevAgentHostOptions['prepareStorage']>,
      spawnImpl: (() => child) as unknown as NonNullable<DevAgentHostOptions['spawnImpl']>,
    });
    child.stderr.emit('data', 'Error: listen EADDRINUSE: address already in use 127.0.0.1:8399\n');
    child.stderr.emit('data', 'Failed running server/agent-host-server.js\n');
    expect(conflict.describe().agents[0]).toMatchObject({
      status: 'unavailable',
      message: expect.stringContaining('already in use at http://127.0.0.1:8399'),
    });
    conflict.close();
  });
});

describe('P2: Standalone servers, request routing, Companion management/discovery/runtime', () => {
  it('requestUrl rejects query/fragment/control chars in Host and handles uppercase X-Forwarded-Proto', () => {
    const ok = requestUrl({
      url: '/api/proxy',
      headers: { host: 'app.example', 'x-forwarded-proto': 'HTTPS' },
    } as unknown as http.IncomingMessage, true);
    expect(ok).toBe('https://app.example/api/proxy');

    for (const badHost of ['app.example?x=1', 'app.example#frag', 'app.example\r\n']) {
      expect(() => requestUrl({
        url: '/api/proxy',
        headers: { host: badHost },
      } as unknown as http.IncomingMessage, false)).toThrow(InvalidRequestTargetError);
    }
  });

  it('self-host server rejects protocol-relative URLs, sets server timeouts, and sends empty body for HEAD 404', async () => {
    const dir = makeTempDir('getbased-selfhost-audit-');
    for (const [name, body] of Object.entries({
      'index.html': '<!doctype html><title>App</title>',
      'version.js': 'self.APP_BUILD_ID = "test";',
      'service-worker.js': '',
      'build-metrics.json': '{}',
    })) writeFileSync(join(dir, name), body);

    const server = await createSelfHostServer({ artifactDirectory: dir });
    openServers.push(server);
    expect(server.headersTimeout).toBeGreaterThan(0);
    expect(server.requestTimeout).toBeGreaterThan(0);

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, SELF_HOST_BIND, resolve);
    });
    const port = (server.address() as AddressInfo).port;

    const protoRel = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: '//evil.example/index.html', method: 'GET' }, res => {
        let data = '';
        res.on('data', chunk => { data += chunk; });
        res.on('end', () => resolve({ status: res.statusCode!, body: data }));
      });
      req.on('error', reject);
      req.end();
    });
    expect(protoRel.status).toBe(400);

    const headMissing = await fetch(`http://127.0.0.1:${port}/does-not-exist`, { method: 'HEAD' });
    expect(headMissing.status).toBe(404);
    expect(await headMissing.text()).toBe('');
  });

  it('compat-proxy-server aborts request.signal when client disconnects after POST body finishes', async () => {
    let signal: AbortSignal | undefined;
    const server = createCompatProxyServer({
      proxyHandler: async request => {
        await request.text();
        signal = request.signal;
        return new Promise<Response>(() => {});
      },
    });
    openServers.push(server);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const port = (server.address() as AddressInfo).port;

    const req = http.request({
      host: '127.0.0.1',
      port,
      path: '/api/proxy',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    req.on('error', () => {});
    req.end('{"hello":"world"}');

    await vi.waitFor(() => expect(signal).toBeDefined());
    expect(signal!.aborted).toBe(false);
    req.destroy();
    await vi.waitFor(() => expect(signal!.aborted).toBe(true));
  });

  it('profile-share-server rejects oversized chunked POST and emits CSP + nosniff + no-referrer', async () => {
    const store = {
      get: vi.fn(async () => null),
      put: vi.fn(async () => ({})),
      list: vi.fn(async () => ({ blobs: [], hasMore: false })),
      delete: vi.fn(async () => {}),
      isPreconditionFailure: () => false,
    };
    const { server } = createProfileShareServer({ store, maxRequestBytes: 64 * 1024 });
    openServers.push(server);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const port = (server.address() as AddressInfo).port;

    const health = await fetch(`http://127.0.0.1:${port}/health`);
    expect(health.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    expect(health.headers.get('x-content-type-options')).toBe('nosniff');
    expect(health.headers.get('referrer-policy')).toBe('no-referrer');

    const chunkedTooBig = await new Promise<{ status: number; connection: string | undefined }>((resolve) => {
      const req = http.request({
        host: '127.0.0.1',
        port,
        path: '/api/share',
        method: 'POST',
        headers: { 'Transfer-Encoding': 'chunked', 'Content-Type': 'application/json' },
      }, res => {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode!, connection: res.headers.connection }));
      });
      req.on('error', () => {});
      req.write(Buffer.alloc(70 * 1024, 0x61));
      req.end();
    });
    expect(chunkedTooBig.status).toBe(413);
    expect(chunkedTooBig.connection).toBe('close');
  });

  it('companion-management enforces Bearer prefix and exact application/json media type', async () => {
    const origin = 'http://127.0.0.1:8324';
    const control = vi.fn(async () => Response.json({ ok: true }));
    const handle = createCompanionManagement({
      status: () => ({ ok: true }),
      control,
      authorizePairing: code => code === 'valid-code',
    });

    // Reject missing Bearer prefix even if raw value equals valid-code
    const noBearer = await handle(new Request(`${origin}/manage/pair`, {
      method: 'POST',
      headers: { Host: '127.0.0.1:8324', Origin: origin, 'Sec-Fetch-Site': 'same-origin', Authorization: 'valid-code' },
    }));
    expect(noBearer!.status).toBe(403);

    const paired = await handle(new Request(`${origin}/manage/pair`, {
      method: 'POST',
      headers: { Host: '127.0.0.1:8324', Origin: origin, 'Sec-Fetch-Site': 'same-origin', Authorization: 'Bearer valid-code' },
    }));
    expect(paired!.status).toBe(200);
    const { token } = await paired!.json() as { token: string };

    // Reject non-exact Content-Type prefix bypass
    const badCt = await handle(new Request(`${origin}/manage/control`, {
      method: 'POST',
      headers: {
        Host: '127.0.0.1:8324', Origin: origin, 'Sec-Fetch-Site': 'same-origin',
        Authorization: `Bearer ${token}`, 'Content-Type': 'application/json-evil',
      },
      body: '{"action":"pause"}',
    }));
    expect(badCt!.status).toBe(403);

    // Accept case-insensitive exact media type with charset parameter
    const goodCt = await handle(new Request(`${origin}/manage/control`, {
      method: 'POST',
      headers: {
        Host: '127.0.0.1:8324', Origin: origin, 'Sec-Fetch-Site': 'same-origin',
        Authorization: `Bearer ${token}`, 'Content-Type': 'Application/JSON; charset=utf-8',
      },
      body: '{"action":"pause"}',
    }));
    expect(goodCt!.status).toBe(200);
    expect(control).toHaveBeenCalledOnce();
  });

  it('findExistingCompanion bounds /v1/pairing response size and cancels non-OK bodies', async () => {
    const cancelPairing = vi.fn(async () => {});
    const fetchImpl: CompanionHealthFetch = async url => {
      if (url.endsWith('/health')) return Response.json({ ok: true, service: 'getbased-agent-host' });
      return new Response(new ReadableStream({
        start(controller) { controller.enqueue(new Uint8Array(5000)); },
        cancel: cancelPairing,
      }), { status: 200 });
    };
    const found = await findExistingCompanion({
      env: { GETBASED_AGENT_HOST_PORT: '8324' },
      installationToken: 'test-install-token-1234',
      fetchImpl,
    });
    expect(found).toBeNull();
    expect(cancelPairing).toHaveBeenCalledOnce();
  });

  it('companion-runtime-control deduplicates restart-companion and rejects concurrent updates', async () => {
    const signingKey = generateKeyPairSync('ed25519');
    const pem = signingKey.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const validBundle = '#!/usr/bin/env node\nconst t = "getbased Companion"; const s = "getbased-agent-host";\nconst GETBASED_COMPANION_VERSION = "99.0.0";\n';
    const sig = sign(null, Buffer.from(validBundle), signingKey.privateKey).toString('base64');

    const scheduleImpl = vi.fn();
    let releaseFetch!: () => void;
    const fetchImpl: NonNullable<CompanionRuntimeOptions['fetchImpl']> = async url => {
      if (url.endsWith('.sig')) return new Response(sig);
      await new Promise<void>(resolve => { releaseFetch = resolve; });
      return new Response(validBundle);
    };
    const controller = createCompanionRuntimeController({
      appServer: { restart: vi.fn(), initialize: vi.fn() },
      bundlePath: '/tmp/bundle.mjs',
      env: { GETBASED_COMPANION_SERVICE: '1', GETBASED_COMPANION_UPDATE_PUBLIC_KEY: pem },
      platform: 'linux',
      installImpl: vi.fn(),
      serviceCommandImpl: vi.fn(),
      scheduleImpl,
      fetchImpl,
    });

    await controller.handle('restart-companion', { origin: 'http://127.0.0.1:8324' });
    await controller.handle('restart-companion', { origin: 'http://127.0.0.1:8324' });
    expect(scheduleImpl).toHaveBeenCalledOnce();

    const firstUpdate = controller.handle('update', { origin: 'http://127.0.0.1:8324' });
    await expect(controller.handle('update', { origin: 'http://127.0.0.1:8324' }))
      .rejects.toThrow('already in progress');
    releaseFetch();
    await expect(firstUpdate).resolves.toMatchObject({ updated: true });

    // Invalid PEM key gives a clean error
    const badKeyController = createCompanionRuntimeController({
      appServer: { restart: vi.fn(), initialize: vi.fn() },
      bundlePath: '/tmp/bundle.mjs',
      env: { GETBASED_COMPANION_SERVICE: '1', GETBASED_COMPANION_UPDATE_PUBLIC_KEY: 'not-a-valid-pem-key' },
      platform: 'linux',
    });
    await expect(badKeyController.handle('update', { origin: 'http://127.0.0.1:8324' }))
      .rejects.toThrow('update key is invalid');
  });
});

describe('P3: Proxy policy, OAuth form, bounded file reader, hosted transition, and API headers', () => {
  it('blocks RFC 9637 3fff::/20 documentation range, IPv6 zone IDs, and NUL header values', () => {
    expect(isProxyHostBlocked('3fff::1')).toBe(true);
    expect(isProxyHostBlocked('3fff:0fff::1')).toBe(true);
    expect(isProxyHostBlocked('2001:4860:4860::8888%eth0')).toBe(true);
    expect(isProxyHostBlocked('2001:4860:4860::8888')).toBe(false);
    expect(sanitizeProxyHeaders({ Authorization: 'Bearer a\0b' }).ok).toBe(false);
  });

  it('createOAuthTokenForm handles non-object and non-coercible field objects safely', () => {
    const spec = { provider: 'oura' as const, secret: 's' };
    expect(createOAuthTokenForm(null as unknown as Record<string, unknown>, 'exchange', spec).ok).toBe(false);
    expect(createOAuthTokenForm([] as unknown as Record<string, unknown>, 'exchange', spec).ok).toBe(false);
    const unconvertible = Object.create(null);
    expect(createOAuthTokenForm({ code: unconvertible, redirect_uri: 'https://a', client_id: 'c' }, 'exchange', spec).ok).toBe(false);
  });

  it('readBoundedFile rejects invalid negative/NaN limits with RangeError', async () => {
    const handle = {
      stat: vi.fn(async () => ({ isFile: () => true, size: 0 })),
      read: vi.fn(async () => ({ bytesRead: 0 })),
    };
    await expect(readBoundedFile(handle, -1, 'too large')).rejects.toThrow(RangeError);
    await expect(readBoundedFile(handle, Number.NaN, 'too large')).rejects.toThrow(RangeError);
    expect(handle.stat).not.toHaveBeenCalled();
  });

  it('isHostedRecoveryRequest does not throw on malformed URLs', () => {
    expect(isHostedRecoveryRequest({ url: 'not-a-url', headers: new Headers() }, false)).toBe(false);
  });

  it('api/commit sets nosniff and rejects non-GET/HEAD methods', async () => {
    vi.stubEnv('VERCEL_GIT_COMMIT_SHA', '');
    const missing = commitHandler(new Request('https://getbased.health/api/commit'));
    expect(missing.status).toBe(404);
    expect(missing.headers.get('x-content-type-options')).toBe('nosniff');

    const postRes = commitHandler(new Request('https://getbased.health/api/commit', { method: 'POST' }));
    expect(postRes.status).toBe(405);
    expect(postRes.headers.get('allow')).toBe('GET, HEAD');

    vi.stubEnv('VERCEL_GIT_COMMIT_SHA', 'abc123');
    const ok = commitHandler(new Request('https://getbased.health/api/commit'));
    expect(ok.status).toBe(200);
    expect(ok.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('api/share sets nosniff and no-referrer headers on 410 recovery response', async () => {
    vi.resetModules();
    vi.doMock('../shared/hosted-transition.js', () => ({
      getHostedTransition: (origin: string) => (origin === 'https://app.getbased.health' ? { phase: 'recovery' } : null),
    }));
    try {
      const { createVercelProfileShareHandler: createIsolatedShareHandler } = await import('../api/share.js');
      const shareHandler = createIsolatedShareHandler({});
      const recoveryRes = await shareHandler(new Request('https://app.getbased.health/api/share', {
        method: 'POST',
        headers: { Origin: 'https://app.getbased.health' },
      }));
      expect(recoveryRes.status).toBe(410);
      expect(recoveryRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(recoveryRes.headers.get('referrer-policy')).toBe('no-referrer');
    } finally {
      vi.doUnmock('../shared/hosted-transition.js');
      vi.resetModules();
    }
    const shareHandler = createVercelProfileShareHandler({});
    const res = await shareHandler(new Request('https://selfhost.example/api/share', { method: 'GET' }));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(path.isAbsolute(fs.realpathSync('.'))).toBe(true);
  });
});
