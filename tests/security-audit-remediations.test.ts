import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IncomingMessage } from 'node:http';
import type { execFileSync } from 'node:child_process';
import {
  InvalidRequestTargetError,
  parseOriginFormRequestTarget,
  requestUrl,
} from '../lib/node-request-routing.js';
import { createCompanionManagement } from '../lib/companion-management.js';
import {
  encryptProfileShareEnvelope,
  decryptProfileShareEnvelope,
} from '../js/profile-share.js';
import {
  deriveKey,
  encryptAesGcmString,
  decryptAesGcmString,
  formatEncryptedStringEnvelope,
  parseEncryptedStringEnvelope,
} from '../js/crypto-passphrase-key.js';
import {
  prepareBackupRestore,
  stripAgentAccessSecretsFromImportedJson,
} from '../js/backup-restore-plan.js';
import { mergeScalarRowsIntoImported } from '../js/sync-delta-scalar-merge.js';
import { pickWearableRedirectUri } from '../js/wearable-oauth-state.js';
import { applyInlineMarkdown } from '../js/markdown.js';
import { buildModelOptions } from '../js/provider-panel-renderers.js';
import { detectLocalAgents } from '../lib/local-agent-registry.js';
import { handleProfileShareRequest, type ProfileShareObjectStore } from '../lib/profile-share-service.js';
import type { DeltaImportedData, DeltaItemRow } from '../js/sync-delta-row-codec.js';

function createMemoryShareStore(): ProfileShareObjectStore {
  const blobs = new Map<string, { body: string; uploadedAt: Date }>();
  return {
    async get(pathname) {
      return blobs.get(pathname)?.body ?? null;
    },
    async put(pathname, body, options) {
      if (options?.allowOverwrite === false && blobs.has(pathname)) {
        const error = new Error('precondition failed') as Error & { code?: string };
        error.code = 'precondition_failed';
        throw error;
      }
      blobs.set(pathname, { body, uploadedAt: new Date() });
      return { pathname };
    },
    async list(options) {
      const prefix = options?.prefix || '';
      const limit = options?.limit || 100;
      const matches = [...blobs.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .sort(([a], [b]) => a.localeCompare(b));
      const slice = matches.slice(0, limit).map(([pathname, value]) => ({
        pathname,
        uploadedAt: value.uploadedAt,
      }));
      return { blobs: slice, hasMore: matches.length > limit };
    },
    async delete(pathnames) {
      for (const pathname of pathnames) blobs.delete(pathname);
    },
    isPreconditionFailure(error) {
      return (error as { code?: string } | null)?.code === 'precondition_failed';
    },
  };
}

describe('security audit remediations', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects protocol-relative and authority-smuggling request targets in node request routing', () => {
    expect(parseOriginFormRequestTarget('/api/proxy?url=1').pathname).toBe('/api/proxy');
    for (const bad of ['//evil.example/api/proxy', '/\\evil.example/x', 'https://evil.example/api/proxy', '/ok\r\nX: 1', '/bad space']) {
      expect(() => parseOriginFormRequestTarget(bad)).toThrow(InvalidRequestTargetError);
    }
    const forgedIncoming = {
      url: '//evil.example/api/proxy',
      headers: { host: '127.0.0.1:8787' },
    } as unknown as IncomingMessage;
    expect(() => requestUrl(forgedIncoming, false)).toThrow(InvalidRequestTargetError);
    const badHostIncoming = {
      url: '/api/proxy',
      headers: { host: 'evil.example/injected' },
    } as unknown as IncomingMessage;
    expect(() => requestUrl(badHostIncoming, false)).toThrow(InvalidRequestTargetError);
  });

  it('does not reflect parentOrigin when non-embedded and escapes script tags in companion management HTML', async () => {
    const handle = createCompanionManagement({
      allowParentOrigin: origin => origin === 'https://app.getbased.health',
      status: () => ({
        version: '1.3.9',
        installed: false,
        running: true,
        port: 8324,
        agentIds: [],
      }),
      control: async () => new Response('{"ok":true}', { status: 200 }),
    });
    const res = await handle(new Request('http://127.0.0.1:8324/manage?parentOrigin=https://app.getbased.health</script><script>alert(1)</script>', {
      method: 'GET',
      headers: {
        Host: '127.0.0.1:8324',
        'Sec-Fetch-Mode': 'navigate',
        'Sec-Fetch-Dest': 'document',
      },
    }));
    expect(res?.status).toBe(200);
    const standalone = await res!.text();
    expect(standalone).toContain('const parentOrigin="";');
    expect(standalone).not.toContain('app.getbased.health');
    expect(standalone).not.toContain('alert(1)');
  });

  it('binds profile share envelope metadata and share ID via AES-GCM AAD', async () => {
    const shareId = 'shareAadTestId012345678901';
    const secret = 'correct-horse-battery-staple-99';
    const payload = { version: 2, profile: { name: 'Synthetic' }, entries: [] };
    const envelope = await encryptProfileShareEnvelope(payload, secret, {
      expiresDays: 7,
      iterations: 100_000,
      id: shareId,
    });
    expect(envelope.aad).toBe('v1:id');
    await expect(decryptProfileShareEnvelope(envelope, secret, shareId)).resolves.toEqual(payload);
    await expect(decryptProfileShareEnvelope(
      { ...envelope, expiresAt: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString() },
      secret,
      shareId,
    )).rejects.toThrow();
    await expect(decryptProfileShareEnvelope(
      envelope,
      secret,
      'differentShareId0123456789',
    )).rejects.toThrow();
  });

  it('binds encrypted storage strings to their storage key via AES-GCM AAD', async () => {
    const salt = new Uint8Array(16).fill(7);
    const key = await deriveKey('passphrase-aad-test', salt);
    const { iv, ciphertext } = await encryptAesGcmString(key, 'secret-value', 'labcharts-api-key');
    const encoded = formatEncryptedStringEnvelope(iv, ciphertext, true);
    expect(encoded.startsWith('v1:aad:')).toBe(true);
    const parsed = parseEncryptedStringEnvelope(encoded);
    expect(parsed?.aadBound).toBe(true);
    await expect(decryptAesGcmString(key, parsed!.iv, parsed!.ciphertext, 'labcharts-api-key')).resolves.toBe('secret-value');
    await expect(decryptAesGcmString(key, parsed!.iv, parsed!.ciphertext, 'labcharts-venice-key')).rejects.toThrow();
  });

  it('rejects plaintext sensitive payloads in encrypted backups and strips agentAccess secrets from unencrypted backups', () => {
    expect(() => prepareBackupRestore({
      encrypted: true,
      encryptionSalt: btoa('0'.repeat(16)),
      profileList: 'v1:encrypted',
      profiles: [{ profileId: 'default', keys: { imported: '{"plaintext":true}' } }],
    }, () => false)).toThrow('Encrypted backup contains unencrypted profile data.');

    const stripped = JSON.parse(stripAgentAccessSecretsFromImportedJson(JSON.stringify({
      entries: [],
      agentAccess: { enabled: true, token: 'secret-token', contextKey: 'secret-key', relayUrl: 'https://relay.example' },
    }))) as { agentAccess: Record<string, unknown> };
    expect(stripped.agentAccess.token).toBeNull();
    expect(stripped.agentAccess.contextKey).toBeNull();
    expect(stripped.agentAccess.enabled).toBe(false);
    expect(stripped.agentAccess.relayUrl).toBe('https://relay.example');
  });

  it('prevents an older restored agentAccess credential with a newer syncedAt from resurrecting a revoked token', async () => {
    const imported: DeltaImportedData = {
      agentAccess: { enabled: false, revokedAt: 2000 },
    };
    const staleCredRow: DeltaItemRow = {
      profileId: 'default',
      arrayName: 'agentAccess',
      itemId: 'agentAccess',
      payload: JSON.stringify({
        v: { enabled: true, token: 'revoked-token', createdAt: 1000 },
      }),
      syncedAt: new Date(Date.parse('2029-01-01T00:00:00Z')).toISOString(),
    };
    await mergeScalarRowsIntoImported(imported, 'agentAccess', [staleCredRow]);
    expect((imported.agentAccess as { enabled?: boolean; revokedAt?: number }).enabled).toBe(false);
    expect((imported.agentAccess as { enabled?: boolean; revokedAt?: number }).revokedAt).toBe(2000);
  });

  it('enforces exact origin equality in pickWearableRedirectUri against prefix-confusion domains', () => {
    expect(() => pickWearableRedirectUri(
      ['https://app.getbased.health/'],
      { origin: 'https://app.getbased.health.evil.example', pathname: '/' },
      'Oura',
    )).toThrow(/No registered Oura redirect URI matches current origin/);
  });

  it('neutralizes NUL-byte obfuscated javascript links in markdown and escapes model IDs in option HTML', () => {
    const rendered = applyInlineMarkdown('[click](java\u0000script:alert(1))');
    expect(rendered).toContain('href="#"');
    expect(rendered.toLowerCase()).not.toContain('javascript:');

    const optionsHtml = buildModelOptions(
      'custom',
      [{ id: 'bad" onmouseover="alert(1)', name: 'Safe Name' }],
      '',
      model => model.name || model.id,
    );
    expect(optionsHtml).not.toContain('" onmouseover="');
    expect(optionsHtml).toContain('&quot;');
  });

  it('fails closed when OpenCode version detection fails', () => {
    const agents = detectLocalAgents({
      env: { PATH: '', GETBASED_OPENCODE_COMMAND: process.execPath },
      execFileSyncImpl: (() => { throw new Error('version check failed'); }) as unknown as typeof execFileSync,
    });
    const opencode = agents.find(agent => agent.id === 'opencode');
    expect(opencode).toBeDefined();
    expect(opencode?.compatible).toBe(false);
    expect(opencode?.status).toBe('unavailable');
  });

  it('aggregates IPv6 /64 share rate limits and blocks deleted share ID resurrection with tombstones', async () => {
    const store = createMemoryShareStore();
    const validEnvelope = {
      schema: 'getbased-profile-share',
      version: 1,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: 600000 },
      cipher: { name: 'AES-GCM' },
      salt: 'AAAAAAAAAAAAAAAAAAAAAA==',
      iv: 'AAAAAAAAAAAAAAAA',
      ciphertext: 'AAAAAAAAAAAAAAAAAAAAAA==',
    };
    const manageToken = 'secret-manage-token';
    const manageTokenHash = Array.from(
      new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(manageToken))),
      b => b.toString(16).padStart(2, '0'),
    ).join('');
    const id = 'tombstoneRegressionId01234';
    const createRes = await handleProfileShareRequest(new Request('https://app.getbased.health/api/profile-share', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://app.getbased.health',
        'x-forwarded-for': '2001:db8:abcd:1234::1',
      },
      body: JSON.stringify({ id, manageTokenHash, envelope: validEnvelope }),
    }), store);
    expect(createRes.status).toBe(201);

    const deleteRes = await handleProfileShareRequest(new Request(`https://app.getbased.health/api/profile-share?id=${id}`, {
      method: 'DELETE',
      headers: {
        'content-type': 'application/json',
        origin: 'https://app.getbased.health',
      },
      body: JSON.stringify({ manageToken }),
    }), store);
    expect(deleteRes.status).toBe(200);

    const resurrectRes = await handleProfileShareRequest(new Request('https://app.getbased.health/api/profile-share', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://app.getbased.health',
        'x-forwarded-for': '2001:db8:abcd:1234::99',
      },
      body: JSON.stringify({ id, manageTokenHash, envelope: validEnvelope }),
    }), store);
    expect(resurrectRes.status).toBe(409);

    // Both IPv6 hosts in the same /64 share one rate-limit subject prefix.
    const rateKeys = await store.list({ prefix: 'profile-share-rate/v2/', limit: 100 });
    const subjects = new Set(rateKeys.blobs.map(blob => blob.pathname.split('/')[3]));
    expect(subjects.size).toBe(1);
  });
});

describe('OpenRouter OAuth missing-state fail-closed', () => {
  beforeEach(() => {
    vi.stubGlobal('sessionStorage', (() => {
      const data = new Map<string, string>();
      return {
        getItem: (k: string) => data.get(k) ?? null,
        setItem: (k: string, v: string) => { data.set(k, String(v)); },
        removeItem: (k: string) => { data.delete(k); },
        clear: () => { data.clear(); },
      };
    })());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('rejects callback exchange when expected state is missing and consumes verifier', async () => {
    const { exchangeOpenRouterCode } = await import('../js/api-openrouter-oauth.js');
    sessionStorage.setItem('or_pkce_verifier', 'pkce-verifier-value');
    await expect(exchangeOpenRouterCode('auth-code', 'returned-state')).rejects.toThrow(/OAuth state mismatch/i);
    expect(sessionStorage.getItem('or_pkce_verifier')).toBeNull();
  });
});
