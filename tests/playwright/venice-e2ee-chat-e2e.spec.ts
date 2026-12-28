import { expect, coverageOnlyTest as test } from './coverage-fixture.js';
import {
  decryptChunk,
  deriveAESKey,
  deriveEthAddress,
  encryptMessage,
  generateKeypair,
  toHex,
} from 'venice-e2ee';

function base64UrlEncode(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

function derLen(length: number): Uint8Array {
  if (length < 0x80) return new Uint8Array([length]);
  if (length < 0x100) return new Uint8Array([0x81, length]);
  return new Uint8Array([0x82, (length >> 8) & 0xff, length & 0xff]);
}

function derTlv(tag: number, content: Uint8Array): Uint8Array {
  const len = derLen(content.length);
  const out = new Uint8Array(1 + len.length + content.length);
  out[0] = tag;
  out.set(len, 1);
  out.set(content, 1 + len.length);
  return out;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function formatUtcTime(date: Date): Uint8Array {
  const pad = (n: number) => String(n).padStart(2, '0');
  const yy = pad(date.getUTCFullYear() % 100);
  const text = `${yy}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  return new TextEncoder().encode(text);
}

/** Build a minimal RFC 5280 DER leaf certificate embedding a real SPKI DER block. */
function buildLeafCertDer(spkiDer: Uint8Array, notBefore: Date, notAfter: Date): Uint8Array {
  const version = derTlv(0xa0, derTlv(0x02, new Uint8Array([2])));
  const serial = derTlv(0x02, new Uint8Array([1]));
  const sigAlg = derTlv(0x30, new Uint8Array());
  const issuer = derTlv(0x30, new Uint8Array());
  const validity = derTlv(0x30, concatBytes(
    derTlv(0x17, formatUtcTime(notBefore)),
    derTlv(0x17, formatUtcTime(notAfter)),
  ));
  const subject = derTlv(0x30, new Uint8Array());
  const tbs = derTlv(0x30, concatBytes(version, serial, sigAlg, issuer, validity, subject, spkiDer));
  const signature = derTlv(0x03, new Uint8Array([0, 0]));
  return derTlv(0x30, concatBytes(tbs, sigAlg, signature));
}

/** Build a TDX Quote v5 (TD10 body at offset 54) binding enclaveAddress + nonce. */
function buildTdxQuoteV5Hex(enclaveAddress: Uint8Array, nonceBytes: Uint8Array): string {
  const headerLen = 48;
  const v5BodyHeaderLen = 6;
  const bodyLen = 584;
  const bodyOffset = headerLen + v5BodyHeaderLen;
  const quote = new Uint8Array(bodyOffset + bodyLen);
  // Header: version = 5 (uint16LE), teeType = 0x00000081 (uint32LE)
  quote[0] = 5;
  quote[1] = 0;
  quote[4] = 0x81;
  // v5 body header: bodyType = 2 (TD10), bodySize = 584 (uint32LE)
  quote[headerLen] = 2;
  quote[headerLen + 1] = 0;
  quote[headerLen + 2] = bodyLen & 0xff;
  quote[headerLen + 3] = (bodyLen >> 8) & 0xff;
  // tdAttributes at bodyOffset + 120 stays 0 (debug mode disabled)
  // reportData at bodyOffset + 520: bytes 0..19 = eth address, bytes 32..63 = nonce
  quote.set(enclaveAddress, bodyOffset + 520);
  quote.set(nonceBytes, bodyOffset + 520 + 32);
  return toHex(quote);
}

async function signEs384Jwt(
  privateKey: CryptoKey,
  kid: string,
  payload: Record<string, unknown>,
): Promise<string> {
  const header = base64UrlEncode(new TextEncoder().encode(JSON.stringify({ alg: 'ES384', typ: 'JWT', kid })));
  const body = base64UrlEncode(new TextEncoder().encode(JSON.stringify(payload)));
  const signingInput = new TextEncoder().encode(`${header}.${body}`);
  const sig = new Uint8Array(await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-384' },
    privateKey,
    signingInput,
  ));
  return `${header}.${body}.${base64UrlEncode(sig)}`;
}

async function createNrasFixture() {
  const kid = 'nras-e2e-test-kid';
  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-384' },
    true,
    ['sign', 'verify'],
  );
  const jwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', keyPair.publicKey));
  const now = Date.now();
  const leafDer = buildLeafCertDer(spki, new Date(now - 60_000), new Date(now + 3600_000));
  const jwks = {
    keys: [{
      kty: 'EC',
      crv: 'P-384',
      kid,
      x: jwk.x,
      y: jwk.y,
      x5c: [Buffer.from(leafDer).toString('base64')],
    }],
  };
  return {
    jwks,
    async buildEatBundle(eatNonceHex: string) {
      const exp = Math.floor(Date.now() / 1000) + 600;
      const iss = 'https://nras.attestation.nvidia.com';
      const overall = await signEs384Jwt(keyPair.privateKey, kid, {
        iss,
        exp,
        eat_nonce: eatNonceHex,
        'x-nvidia-overall-att-result': true,
      });
      const gpu0 = await signEs384Jwt(keyPair.privateKey, kid, {
        iss,
        exp,
        eat_nonce: eatNonceHex,
        hwmodel: 'H100',
        secboot: true,
        dbgstat: 'disabled',
        measres: 'success',
        'x-nvidia-gpu-attestation-report-nonce-match': true,
      });
      return [['JWT', overall], { 'GPU-0': gpu0 }];
    },
  };
}

test('Venice E2EE v0.5.7 verifies TDX v5 + signed NRAS SPKI, encrypts chat prompts, decrypts streamed replies, and renders TEE + GPU badge', async ({ page }) => {
  const enclaveKeypair = generateKeypair();
  const enclaveAddress = deriveEthAddress(enclaveKeypair.pubKeyHex);
  const enclaveAddressHex = `0x${toHex(enclaveAddress)}`;
  const nras = await createNrasFixture();
  const modelId = 'e2ee-glm-5-2-p';
  const promptText = 'Summarize my synthetic ferritin level 42 ng/mL privately.';
  const replyPart1 = 'Your synthetic ferritin is 42 ng/mL, ';
  const replyPart2 = 'verified end-to-end inside Venice TEE.';

  let seenNonceHex = '';
  let seenProxyNrasRequest = false;
  let seenJwksRequest = false;
  let decryptedUserPrompt = '';
  let rawCompletionBody = '';

  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));

  await page.addInitScript(({ modelId }) => {
    localStorage.setItem('labcharts-active-profile', 'default');
    localStorage.setItem('labcharts-profiles', JSON.stringify([
      { id: 'default', name: 'Synthetic E2EE User', sex: 'male', dob: '1987-11-22', createdAt: 1 },
    ]));
    localStorage.setItem('labcharts-default-imported', JSON.stringify({
      entries: [{ date: '2026-10-20', markers: { 'iron.ferritin': 42 } }],
    }));
    localStorage.setItem('labcharts-ai-provider', 'venice');
    localStorage.setItem('labcharts-ai-paused', 'false');
    localStorage.setItem('labcharts-chat-backend', 'direct');
    localStorage.setItem('labcharts-venice-e2ee', 'on');
    localStorage.setItem('labcharts-venice-model', modelId);
    localStorage.setItem('labcharts-venice-model-e2ee', modelId);
    localStorage.setItem('labcharts-venice-models', JSON.stringify([{ id: 'llama-3.3-70b', name: 'Llama 3.3 70B' }]));
    localStorage.setItem('labcharts-venice-e2ee-models', JSON.stringify([
      { id: modelId, name: 'GLM 5.2 Encrypted', model_spec: { capabilities: { supportsE2EE: true } } },
    ]));
    localStorage.setItem('labcharts-venice-models-fetched-at', String(Date.now()));
    localStorage.setItem('labcharts-default-emptyTour', 'completed');
    localStorage.setItem('labcharts-default-tour', 'completed');
    localStorage.setItem('labcharts-encryption-nudge-dismissed', 'true');
    localStorage.setItem('labcharts-last-manual-backup', new Date().toISOString());
    localStorage.setItem('labcharts-backup-nudge-snoozed-until', String(Date.now() + 86_400_000));
    localStorage.setItem('labcharts-analytics-consent-seen', '1');
    localStorage.setItem('labcharts-legal-acceptance', JSON.stringify({
      accepted: true,
      termsVersion: '2026-08-22',
      privacyVersion: '2026-08-22',
      policyScope: 'self-hosted-notice',
      acceptedAt: '2026-10-06T00:00:00Z',
      appVersion: 'e2ee-e2e-test',
      location: 'local-test',
    }));
    localStorage.setItem('labcharts-ai-transparency-acknowledgement', JSON.stringify({
      version: '2026-08-31',
      acknowledged: true,
      acknowledgedAt: '2026-10-06T00:00:00Z',
    }));
  }, { modelId });

  // Keep vendor/venice-e2ee.js and vendor/venice-nvidia.js 100% real; only stub
  // Intel PCK DCAP signature validation for our synthetic TDX Quote v5 bytes.
  await page.route('**/vendor/venice-dcap.js', route => route.fulfill({
    status: 200,
    contentType: 'application/javascript',
    body: `
      export const PHALA_PCCS_URL = 'https://pccs.phala.network';
      export function createDcapVerifier() {
        return async function verifyDcapQuote(quoteBytes) {
          if (!(quoteBytes instanceof Uint8Array) || quoteBytes.length < 638 || quoteBytes[0] !== 5) {
            throw new Error('Expected TDX Quote v5 bytes');
          }
          return { status: 'UpToDate', advisoryIds: [] };
        };
      }
    `,
  }));

  await page.route('https://api.venice.ai/api/v1/tee/attestation*', async route => {
    const reqUrl = new URL(route.request().url());
    expect(reqUrl.searchParams.get('model')).toBe(modelId);
    seenNonceHex = reqUrl.searchParams.get('nonce') || '';
    expect(seenNonceHex).toMatch(/^[0-9a-f]{64}$/);
    const nonceBytes = new Uint8Array(Buffer.from(seenNonceHex, 'hex'));
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        verified: true,
        nonce: seenNonceHex,
        model: modelId,
        signing_key: enclaveKeypair.pubKeyHex,
        signing_address: enclaveAddressHex,
        intel_quote: buildTdxQuoteV5Hex(enclaveAddress, nonceBytes),
        nvidia_payload: JSON.stringify({ nonce: seenNonceHex, arch: 'HOPPER', evidence_list: [] }),
        server_verification: {
          tdx: { valid: true, signatureValid: true, certificateChainValid: true, attestationKeyMatch: true },
          nvidia: { valid: true },
          signingAddressBinding: { bound: true },
          nonceBinding: { bound: true, method: 'raw' },
          verifiedAt: new Date().toISOString(),
          verificationDurationMs: 12,
        },
      }),
    });
  });

  await page.route('**/api/proxy', async route => {
    const envelope = JSON.parse(route.request().postData() || '{}') as {
      url?: string;
      method?: string;
      body?: string;
    };
    if (envelope.url === 'https://nras.attestation.nvidia.com/v3/attest/gpu' && envelope.method === 'POST') {
      seenProxyNrasRequest = true;
      const payload = JSON.parse(envelope.body || '{}') as { nonce?: string };
      expect(payload.nonce).toBe(seenNonceHex);
      const bundle = await nras.buildEatBundle(seenNonceHex);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(bundle),
      });
      return;
    }
    await route.abort();
  });

  await page.route('https://nras.attestation.nvidia.com/.well-known/jwks.json', async route => {
    seenJwksRequest = true;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: JSON.stringify(nras.jwks),
    });
  });

  await page.route('https://api.venice.ai/api/v1/chat/completions', async route => {
    const headers = route.request().headers();
    const clientPubKeyHex = headers['x-venice-tee-client-pub-key'] || '';
    expect(clientPubKeyHex).toMatch(/^04[0-9a-f]{128}$/);
    expect(headers['x-venice-tee-model-pub-key']).toBe(enclaveKeypair.pubKeyHex);
    expect(headers['x-venice-tee-signing-algo']).toBe('ecdsa');

    rawCompletionBody = route.request().postData() || '';
    // User prompt plaintext must never appear in the HTTP request body.
    expect(rawCompletionBody).not.toContain(promptText);
    expect(rawCompletionBody).not.toContain('ferritin');

    const parsed = JSON.parse(rawCompletionBody) as {
      model: string;
      messages: Array<{ role: string; content: string }>;
      venice_parameters?: { enable_e2ee?: boolean };
    };
    expect(parsed.model).toBe(modelId);
    expect(parsed.venice_parameters?.enable_e2ee).toBe(true);
    const userMsg = parsed.messages.find(m => m.role === 'user');
    expect(userMsg).toBeDefined();
    decryptedUserPrompt = await decryptChunk(enclaveKeypair.privateKey, userMsg!.content);
    expect(decryptedUserPrompt).toContain(promptText);

    // Venice E2EE carries getbased's structured chat envelope inside encrypted chunks.
    // Exercise real unconstrained model formatting (<think> + ```json fence) split across chunks.
    const structuredReply = `<think>Evaluating ferritin privately.</think>\n\`\`\`json\n${JSON.stringify({ reply: `${replyPart1}${replyPart2}`, calls: [] })}\n\`\`\``;
    const splitAt = Math.floor(structuredReply.length / 2);

    // Encrypt two streaming chunks using fresh server ephemeral keys to the client's pubkey.
    const eph1 = generateKeypair();
    const key1 = await deriveAESKey(eph1.privateKey, clientPubKeyHex);
    const ct1 = await encryptMessage(key1, eph1.publicKey, structuredReply.slice(0, splitAt));

    const eph2 = generateKeypair();
    const key2 = await deriveAESKey(eph2.privateKey, clientPubKeyHex);
    const ct2 = await encryptMessage(key2, eph2.publicKey, structuredReply.slice(splitAt));

    // Exercise both space-free `data:{...}\r\n` and standard `data: {...}\n\n` SSE lines.
    const sse =
      `data:${JSON.stringify({ choices: [{ delta: { content: ct1 } }] })}\r\n\r\n` +
      `data: ${JSON.stringify({ choices: [{ delta: { content: ct2 }, finish_reason: 'stop' }], usage: { prompt_tokens: 42, completion_tokens: 18 } })}\n\n` +
      `data:[DONE]\r\n`;

    await route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: sse,
    });
  });

  await page.goto('/app');
  await expect(page.locator('html[data-app-ready]')).toBeAttached({ timeout: 30_000 });

  // Populate Venice API key into runtime key cache (mirrors unlocked credential state).
  await page.evaluate(async () => {
    const { updateKeyCache } = await import('/js/crypto-key-cache.js');
    updateKeyCache('labcharts-venice-key', 'sk-venice-synthetic-e2ee-test');
  });

  // Open chat panel and send a real message through the UI.
  await page.locator('#chat-fab').click();
  const input = page.getByRole('textbox', { name: 'Chat message' });
  await expect(input).toBeVisible();
  await input.fill(promptText);
  await page.getByRole('button', { name: 'Send message' }).click();

  // Approve the real Venice cloud AI processing prompt in the UI.
  const approvalCheckbox = page.getByRole('checkbox', { name: /approve sending relevant sensitive data to Venice/i });
  await expect(approvalCheckbox).toBeVisible();
  await approvalCheckbox.check();
  await page.getByRole('button', { name: 'Approve & send' }).click();

  // Verify the decrypted reply renders in the chat transcript.
  await expect(page.locator('#chat-messages')).toContainText(`${replyPart1}${replyPart2}`, { timeout: 20_000 });

  // Verify full attestation chain ran through NRAS proxy + JWKS SPKI verifier + TDX Quote v5.
  expect(seenProxyNrasRequest).toBe(true);
  expect(seenJwksRequest).toBe(true);
  expect(decryptedUserPrompt).toContain(promptText);
  expect(rawCompletionBody).not.toContain(promptText);

  // Verify rendered TEE + GPU attestation badge and tooltip copy in the real DOM.
  const badges = page.locator('.e2ee-attestation-badge[data-attestation-tooltip]');
  await expect(badges.first()).toBeVisible();
  await expect(badges.first()).toContainText('TEE + GPU');
  const tooltip = await badges.first().getAttribute('data-attestation-tooltip');
  expect(tooltip).toContain('TEE + GPU checks passed');
  expect(tooltip).toContain('Intel TDX environment (DCAP: UpToDate)');
  expect(tooltip).toContain('NVIDIA GPU evidence (NRAS, ES384 signed, HOPPER)');

  const attestation = await page.evaluate(() => (window as unknown as { _veniceAttestation?: Record<string, unknown> })._veniceAttestation);
  expect(attestation).toMatchObject({
    verificationLevel: 'dcap',
    nonceVerified: true,
    signingKeyBound: true,
    debugMode: false,
    dcapVerified: true,
    gpuVerified: true,
    errors: [],
  });
  expect(pageErrors).toEqual([]);
});

test('real browser venice-e2ee and venice-dcap bundles fail closed on signing_address mismatch and invalid DCAP quotes', async ({ page }) => {
  const enclaveKeypair = generateKeypair();
  const enclaveAddress = deriveEthAddress(enclaveKeypair.pubKeyHex);
  const modelId = 'e2ee-fail-closed-model';
  let completionsCalled = false;

  await page.addInitScript(({ modelId }) => {
    localStorage.setItem('labcharts-active-profile', 'default');
    localStorage.setItem('labcharts-profiles', JSON.stringify([
      { id: 'default', name: 'Synthetic E2EE User', sex: 'male', dob: '1987-11-22', createdAt: 1 },
    ]));
    localStorage.setItem('labcharts-default-imported', JSON.stringify({
      entries: [{ date: '2026-10-20', markers: { 'iron.ferritin': 42 } }],
    }));
    localStorage.setItem('labcharts-ai-provider', 'venice');
    localStorage.setItem('labcharts-venice-e2ee', 'on');
    localStorage.setItem('labcharts-venice-model', modelId);
    localStorage.setItem('labcharts-venice-e2ee-models', JSON.stringify([
      { id: modelId, name: 'Fail Closed', model_spec: { capabilities: { supportsE2EE: true } } },
    ]));
    localStorage.setItem('labcharts-venice-models-fetched-at', String(Date.now()));
    localStorage.setItem('labcharts-legal-acceptance', JSON.stringify({
      accepted: true,
      termsVersion: '2026-08-22',
      privacyVersion: '2026-08-22',
      policyScope: 'self-hosted-notice',
      acceptedAt: '2026-10-06T00:00:00Z',
      appVersion: 'e2ee-e2e-test',
      location: 'local-test',
    }));
  }, { modelId });

  await page.route('https://api.venice.ai/api/v1/tee/attestation*', async route => {
    const nonceHex = new URL(route.request().url()).searchParams.get('nonce') || '';
    const nonceBytes = new Uint8Array(Buffer.from(nonceHex, 'hex'));
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        verified: true,
        nonce: nonceHex,
        model: modelId,
        signing_key: enclaveKeypair.pubKeyHex,
        // Tampered signing_address that does not match signing_key (0.5.6 hardening).
        signing_address: '0x1111111111111111111111111111111111111111',
        intel_quote: buildTdxQuoteV5Hex(enclaveAddress, nonceBytes),
      }),
    });
  });

  await page.route('https://api.venice.ai/api/v1/chat/completions', async route => {
    completionsCalled = true;
    await route.abort();
  });

  await page.goto('/app');
  await expect(page.locator('html[data-app-ready]')).toBeAttached({ timeout: 30_000 });

  const outcome = await page.evaluate(async (dcapUrl: string) => {
    const [{ updateKeyCache }, { callVeniceAPI }, dcap] = await Promise.all([
      import('/js/crypto-key-cache.js'),
      import('/js/api-venice.js'),
      (import(dcapUrl) as Promise<unknown>) as Promise<Pick<typeof import('../../vendor/venice-dcap.js'), 'createDcapVerifier'>>,
    ]);
    updateKeyCache('labcharts-venice-key', 'sk-venice-fail-closed');

    let dcapError = '';
    try {
      await dcap.createDcapVerifier()(new Uint8Array(4));
    } catch (error) {
      dcapError = (error as Error).message;
    }

    let apiError = '';
    try {
      await callVeniceAPI({
        messages: [{ role: 'user', content: 'must not be sent' }],
        maxTokens: 32,
        requestRetries: 0,
      });
    } catch (error) {
      apiError = (error as Error).message;
    }
    return { dcapError, apiError };
  }, '/vendor/venice-dcap.js');

  expect(outcome.dcapError).toContain('Not enough data');
  expect(outcome.apiError).toContain('signing_address');
  expect(completionsCalled).toBe(false);
});
