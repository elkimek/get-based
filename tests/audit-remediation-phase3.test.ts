// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AI_ROUTE_CONFIRMATION_KEY,
  CLOUD_AI_CONSENT_KEY,
  requestAIProcessingApproval,
  requireAIProcessingApproval,
  withdrawAIRouteConfirmations,
  withdrawAITransparencyAcknowledgement,
  withdrawCloudAIConsent,
} from '../js/cloud-ai-consent.js';
import { updateKeyCache } from '../js/crypto-key-cache.js';
import { encryptedGetItem } from '../js/crypto.js';
import { loadFocusCard } from '../js/focus-card.js';
import { state } from '../js/state.js';

describe('Phase 3 local-AI UX & locked-storage hardening checks', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    localStorage.clear();
    withdrawCloudAIConsent();
    withdrawAIRouteConfirmations();
    withdrawAITransparencyAcknowledgement();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
    localStorage.clear();
  });

  it('skips blocking modals for same-device Ollama while keeping LAN and cloud-tagged Ollama gated', async () => {
    updateKeyCache('labcharts-ollama', JSON.stringify({
      url: 'http://localhost:11434',
      model: 'qwen3.5:9b',
      apiKey: '',
    }));

    await expect(requestAIProcessingApproval('ollama')).resolves.toBe(true);
    await expect(requireAIProcessingApproval('ollama', { kind: 'automatic-insight' })).resolves.toBe(true);
    expect(document.querySelectorAll('.legal-consent-overlay')).toHaveLength(0);
    expect(localStorage.getItem(CLOUD_AI_CONSENT_KEY)).toBeNull();
    expect(localStorage.getItem(AI_ROUTE_CONFIRMATION_KEY)).toBeNull();

    // Cloud-tagged model through localhost Ollama still requires explicit remote consent
    await expect(requireAIProcessingApproval('ollama', { kind: 'automatic-insight', modelId: 'gpt-oss:120b-cloud' }))
      .rejects.toMatchObject({ name: 'AITransparencyDeclinedError' });

    // Private-network LAN Ollama still requires explicit route confirmation
    updateKeyCache('labcharts-ollama', JSON.stringify({
      url: 'http://192.168.1.44:11434',
      model: 'qwen3.5:9b',
      apiKey: '',
    }));
    await expect(requireAIProcessingApproval('ollama', { kind: 'automatic-insight' }))
      .rejects.toMatchObject({ name: 'AITransparencyDeclinedError' });

    // codex-agent routes through the loopback Companion to remote OpenAI Codex — must stay remote & gated
    await expect(requireAIProcessingApproval('codex-agent', { kind: 'automatic-insight', endpoint: 'http://127.0.0.1:8324' }))
      .rejects.toMatchObject({ name: 'AITransparencyDeclinedError' });
  });

  it('renders a calm refresh prompt instead of a raw error when automatic Focus Card awaits remote consent', async () => {
    const previousProfile = state.currentProfile;
    const previousData = state.importedData;
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      state.currentProfile = 'phase3-focus';
      state.importedData = {
        ...structuredClone(previousData),
        entries: [{ date: '2026-12-01', markers: { 'biochemistry.glucose': 5.9 } }],
      };
      localStorage.setItem('labcharts-ai-provider', 'openrouter');
      updateKeyCache('labcharts-openrouter-key', 'sk-or-test-key');
      document.body.innerHTML = '<div id="focus-card-body"></div>';

      await loadFocusCard();
      const bodyText = document.getElementById('focus-card-body')?.textContent || '';
      expect(bodyText).toContain('Click Refresh to approve AI insights');
      expect(bodyText).not.toContain('Could not load insight');
      expect(bodyText).not.toContain('AI transparency was not acknowledged');
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      state.currentProfile = previousProfile;
      state.importedData = previousData;
    }
  });

  it('enforces strict locked read failure while preserving generic ciphertext access in encryptedGetItem', async () => {
    const key = 'labcharts-phase3-locked-key';
    const fakeEnvelope = 'v1:AAAAAAAAAAAAAAAA:BBBBBBBBBBBBBBBBBBBBBB==';
    localStorage.setItem(key, fakeEnvelope);

    await expect(encryptedGetItem(key)).resolves.toBe(fakeEnvelope);
    await expect(encryptedGetItem(key, { throwOnDecryptError: true }))
      .rejects.toThrow(/locked/i);
  });
});
