// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AI_ROUTE_CONFIRMATION_VERSION,
  AI_TRANSPARENCY_KEY,
  AI_TRANSPARENCY_VERSION,
  CLOUD_AI_CONSENT_VERSION,
  getAIRouteConfirmationRecord,
  getCloudAIConsentRecord,
  hasAIRouteConfirmation,
  hasCloudAIConsent,
  requestAIProcessingApproval,
  requestAIProviderActivation,
  withdrawAIRouteConfirmations,
  withdrawAITransparencyAcknowledgement,
  withdrawCloudAIConsent,
} from '../js/cloud-ai-consent.js';
import {
  getCustomApiKey,
  getCustomApiUrl,
  getOllamaConfig,
  getOllamaPIIApiKey,
  getPpqCreditId,
  getPpqKey,
  saveCustomApiConnection,
  saveCustomApiKey,
  saveOllamaConfig,
  savePpqCreditId,
  savePpqKey,
  setCustomApiUrl,
  setOllamaPIIUrl,
} from '../js/api-provider-storage.js';
import { configureApiProviderStorageRuntimeDeps } from '../js/api-provider-storage-runtime.js';
import { updateKeyCache } from '../js/crypto-key-cache.js';
import {
  getPrivacyConsentSnapshot,
  installSunDataSourceDelegates,
  renderPrivacySection,
  renderSunDataSourceSettings,
} from '../js/settings-privacy.js';
import { disposePrivacySettingsPanel, mountPrivacySettingsPanel } from '../js/settings-privacy-panel.js';
import { configureSettingsRuntimeDeps } from '../js/settings-runtime.js';
import {
  buildAgentAccessSetupCommand,
  copyMessengerContextKey,
  copyMessengerToken,
} from '../js/settings-agent-access-panel.js';
import { getBackupSettingsSnapshot, getBackupSnapshotRows, getFolderBackupSnapshot } from '../js/settings-protection-view.js';
import { formatSettingsTokens, getDataEntriesSnapshot } from '../js/settings-records-view.js';
import { checkDirectAssistantConnection } from '../js/assistant-connection-readiness.js';
import { captureAssistantSelection, commitAssistantSelection } from '../js/assistant-selection.js';
import { readAssistantConnections } from '../js/assistant-connections.js';
import { createCliAgentSettingsController } from '../js/cli-agent-settings-controller.js';
import { buildCliAgentSettingsSnapshot } from '../js/cli-agent-settings-presentation.js';
import { normalizeDiscoveredAgent } from '../js/agent-host-discovery.js';
import type { CliAgentSettingsView } from '../js/cli-agent-settings-contract.js';
import CliAgentSettings, { mount as mountCliSettings, unmount as unmountCliSettings, flushSync as flushCliSettings } from '../js/components/CliAgentSettings.svelte.native.js';
import CliAgentModels, { mount as mountCliModels, unmount as unmountCliModels, flushSync as flushCliModels } from '../js/components/CliAgentModels.svelte.native.js';
import SettingsShell, { mount as mountShell, unmount as unmountShell, flushSync as flushShell } from '../js/components/SettingsShell.svelte.native.js';
import {
  assessModel,
  detectHardware,
  getHardwareOverride,
  saveHardwareOverride,
} from '../js/hardware.js';
import { confirmDisablePIIReview, removeImportedEntryFromSettings, renameImportedEntryDateFromSettings } from '../js/settings-data.js';
import { verifyRenderedLocalModels } from '../js/settings-voice-model-controller.js';
import { state } from '../js/state.js';
import { showAiActionDialog } from '../js/ai-action-dialog-component.js';
import { configureAppExtension, renderAppExtensionSettingsSlot } from '../js/app-extension-runtime.js';
import { configureSyncMessenger } from '../js/sync-messenger.js';
import { setAIProvider, setCustomApiModel } from '../js/api.js';
import { setChatBackend } from '../js/agent-chat-settings.js';
import { getLocalVoiceModelStatus, isLocalVoiceModelReady } from '../js/voice-local-engine.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function seedTransparency() {
  localStorage.setItem(AI_TRANSPARENCY_KEY, JSON.stringify({
    version: AI_TRANSPARENCY_VERSION,
    acknowledged: true,
    acknowledgedAt: '2026-08-31T00:00:00.000Z',
  }));
}

const originalData = state.importedData;
const originalProfile = state.currentProfile;
const originalThread = state.currentThreadId;

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = '';
  withdrawCloudAIConsent();
  withdrawAIRouteConfirmations();
  withdrawAITransparencyAcknowledgement();
  configureAppExtension(null);
  state.importedData = structuredClone(originalData);
  state.currentProfile = originalProfile;
  state.currentThreadId = originalThread;
  updateKeyCache('labcharts-ollama', JSON.stringify({
    url: 'http://localhost:11434',
    model: 'llama3.2',
    mode: 'ollama',
    apiKey: '',
  }));
  updateKeyCache('labcharts-ollama-pii-key', '');
  updateKeyCache('labcharts-custom-key', '');
  updateKeyCache('labcharts-ppq-key', '');
  updateKeyCache('labcharts-ppq-credit-id', '');
  updateKeyCache('labcharts-agent-host-token', '');
});

afterEach(() => {
  disposePrivacySettingsPanel();
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  configureAppExtension(null);
  state.importedData = originalData;
  state.currentProfile = originalProfile;
  state.currentThreadId = originalThread;
});

describe('Area 1: Cloud AI Consent & Privacy enforcement audit fixes', () => {
  it('settles and unblocks the prompt queue if an open consent overlay is removed externally', async () => {
    seedTransparency();
    const first = requestAIProcessingApproval('openrouter');
    const overlay = document.getElementById('cloud-ai-consent-overlay')!;
    expect(overlay).not.toBeNull();
    overlay.remove();

    await expect(first).resolves.toBe(false);
    expect(document.body.classList.contains('cloud-ai-consent-visible')).toBe(false);

    // Subsequent prompt must not deadlock.
    const second = requestAIProcessingApproval('ppq');
    const secondOverlay = document.getElementById('cloud-ai-consent-overlay')!;
    expect(secondOverlay).not.toBeNull();
    secondOverlay.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    secondOverlay.querySelector<HTMLButtonElement>('[data-ai-processing-action="approve"]')!.click();
    await expect(second).resolves.toBe(true);
    expect(hasCloudAIConsent('ppq')).toBe(true);
  });

  it('dismisses standalone consent prompt on Escape, restores focus, and cancels its pending focus timer', async () => {
    vi.useFakeTimers();
    seedTransparency();
    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    trigger.focus();

    const pending = requestAIProcessingApproval('venice');
    expect(document.getElementById('cloud-ai-consent-overlay')).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

    await expect(pending).resolves.toBe(false);
    expect(document.activeElement).toBe(trigger);
    vi.advanceTimersByTime(100);
    expect(document.activeElement).toBe(trigger);
    expect(hasCloudAIConsent('venice')).toBe(false);
  });

  it('pins resolved custom endpoint when queued so live setting edits cannot drift consent scope', async () => {
    seedTransparency();
    setCustomApiUrl('https://origin-a.example/v1');
    const first = requestAIProcessingApproval('openrouter');
    const queuedCustom = requestAIProcessingApproval('custom');

    // Change live custom URL while OpenRouter prompt is open.
    setCustomApiUrl('https://origin-b.example/v1');

    // Cancel OpenRouter so queued custom prompt opens.
    document.querySelector<HTMLButtonElement>('#cloud-ai-consent-overlay [data-ai-processing-action="cancel"]')!.click();
    await expect(first).resolves.toBe(false);

    const customOverlay = document.getElementById('cloud-ai-consent-overlay')!;
    expect(customOverlay.textContent).toContain('https://origin-a.example');
    expect(customOverlay.textContent).not.toContain('https://origin-b.example');
    customOverlay.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    customOverlay.querySelector<HTMLButtonElement>('[data-ai-processing-action="approve"]')!.click();
    await expect(queuedCustom).resolves.toBe(true);

    expect(hasCloudAIConsent('custom', { endpoint: 'https://origin-a.example/v1' })).toBe(true);
    expect(hasCloudAIConsent('custom', { endpoint: 'https://origin-b.example/v1' })).toBe(false);
  });

  it('exposes session-only approvals in consent records and PrivacySettings when localStorage writes fail', async () => {
    seedTransparency();
    const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });

    const remotePending = requestAIProviderActivation('openrouter');
    const remoteOverlay = document.getElementById('cloud-ai-consent-overlay')!;
    remoteOverlay.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    remoteOverlay.querySelector<HTMLButtonElement>('[data-ai-processing-action="approve"]')!.click();
    await expect(remotePending).resolves.toBe(true);

    updateKeyCache('labcharts-ollama', JSON.stringify({ url: 'http://192.168.1.50:11434', model: 'llama3.2', apiKey: '' }));
    const lanPending = requestAIProviderActivation('ollama');
    const lanOverlay = document.getElementById('ai-route-confirmation-overlay')!;
    lanOverlay.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    lanOverlay.querySelector<HTMLButtonElement>('[data-ai-processing-action="approve"]')!.click();
    await expect(lanPending).resolves.toBe(true);

    setSpy.mockRestore();

    expect(getCloudAIConsentRecord()?.version).toBe(CLOUD_AI_CONSENT_VERSION);
    expect(getAIRouteConfirmationRecord()?.version).toBe(AI_ROUTE_CONFIRMATION_VERSION);
    const snap = getPrivacyConsentSnapshot();
    expect(snap.remoteRecipients).toContain('OpenRouter');
    expect(snap.privateRecipients).toContain('http://192.168.1.50:11434');

    withdrawCloudAIConsent();
    withdrawAIRouteConfirmations();
    expect(hasCloudAIConsent('openrouter')).toBe(false);
    expect(hasAIRouteConfirmation('ollama')).toBe(false);
    expect(getPrivacyConsentSnapshot()).toMatchObject({ remoteRecipients: [], privateRecipients: [] });
  });

  it('syncs mounted PrivacySettings panel live when consent changes externally and unsubscribes on dispose', async () => {
    seedTransparency();
    document.body.innerHTML = `<div id="settings-modal"><div id="settings-tab-privacy">${renderPrivacySection()}</div></div>`;
    mountPrivacySettingsPanel();

    const withdrawBtn = document.querySelector<HTMLButtonElement>('[data-settings-action="withdraw-cloud-ai-consent"]')!;
    expect(withdrawBtn.disabled).toBe(true);

    const pending = requestAIProcessingApproval('venice');
    const overlay = document.getElementById('cloud-ai-consent-overlay')!;
    overlay.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    overlay.querySelector<HTMLButtonElement>('[data-ai-processing-action="approve"]')!.click();
    await pending;

    expect(withdrawBtn.disabled).toBe(false);
    expect(document.getElementById('cloud-ai-consent-controls')!.textContent).toContain('Venice');

    disposePrivacySettingsPanel();
    withdrawCloudAIConsent();
    // Disposed view must not throw or re-mount on subsequent events.
    expect(document.getElementById('privacy-settings-content')!.children).toHaveLength(0);
  });

  it('rejects unsafe Sun self-hosted URL schemes and embedded credentials before saving', async () => {
    const saveMock = vi.fn(async () => true);
    const prevDeps = configureSettingsRuntimeDeps({
      getMeteoConfig: () => ({ mode: 'selfhost', selfhostUrl: '', selfhostBearer: '', privacyRounding: 0.1 }),
      saveMeteoConfig: saveMock,
    });
    try {
      installSunDataSourceDelegates();
      document.body.innerHTML = `<div id="sun-data-source-section">${renderSunDataSourceSettings()}</div>`;
      const urlInput = document.getElementById('meteo-selfhost-url') as HTMLInputElement;

      for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'https://user:pass@uv.example.com']) {
        urlInput.value = bad;
        urlInput.dispatchEvent(new Event('change', { bubbles: true }));
        await Promise.resolve();
      }
      expect(saveMock).not.toHaveBeenCalled();

      urlInput.value = 'https://uv.example.com';
      urlInput.dispatchEvent(new Event('change', { bubbles: true }));
      await vi.waitFor(() => expect(saveMock).toHaveBeenCalledOnce());
    } finally {
      configureSettingsRuntimeDeps(prevDeps);
    }
  });
});

describe('Area 2: API Provider Storage & Secret Hygiene audit fixes', () => {
  it('serializes concurrent savePpqKey and savePpqCreditId writes in call order', async () => {
    const firstGate = deferred<void>();
    const stored: Record<string, string> = {};
    let ppqCalls = 0;
    const prev = configureApiProviderStorageRuntimeDeps({
      encryptedSetItem: async (key, value) => {
        if (key === 'labcharts-ppq-key' && ++ppqCalls === 1) await firstGate.promise;
        stored[key] = value;
      },
    });
    try {
      const p1 = savePpqKey('old-ppq-key');
      const p2 = savePpqKey('new-ppq-key');
      firstGate.resolve();
      await Promise.all([p1, p2]);
      expect(stored['labcharts-ppq-key']).toBe('new-ppq-key');
      expect(getPpqKey()).toBe('new-ppq-key');

      const c1 = savePpqCreditId('old-credit');
      const c2 = savePpqCreditId('new-credit');
      await Promise.all([c1, c2]);
      expect(stored['labcharts-ppq-credit-id']).toBe('new-credit');
      expect(getPpqCreditId()).toBe('new-credit');
    } finally {
      configureApiProviderStorageRuntimeDeps(prev);
    }
  });

  it('blocks non-http(s) Local AI URLs and prevents opaque null-origin PII key leaks', async () => {
    const prev = configureApiProviderStorageRuntimeDeps({ encryptedSetItem: async () => {} });
    try {
      await saveOllamaConfig({ url: 'file:///etc/passwd', model: 'llama3.2', mode: 'ollama', apiKey: 'MAIN-SECRET' });
      // cleanLocalAiServerUrl drops unsafe scheme -> getOllamaConfig falls back to localhost default.
      expect(getOllamaConfig().url).toBe('http://localhost:11434');

      // Even if raw cache contains an opaque-origin URL, getOllamaConfig scrubs its key and setOllamaPIIUrl rejects unsafe schemes.
      updateKeyCache('labcharts-ollama', JSON.stringify({ url: 'file:///a', model: 'llama3.2', mode: 'ollama', apiKey: 'MAIN-SECRET' }));
      expect(() => setOllamaPIIUrl('file:///b')).toThrow();
      expect(() => setOllamaPIIUrl('//attacker.example')).toThrow();
      expect(() => setOllamaPIIUrl('/relative/path')).toThrow();
      await saveOllamaConfig({ url: '//attacker.example', model: 'llama3.2', mode: 'ollama', apiKey: 'SECRET-LEAK' });
      expect(getOllamaConfig().url).toBe('http://localhost:11434');
      expect(getOllamaConfig().apiKey).toBe('');
      expect(getOllamaPIIApiKey()).toBe('');

      await saveOllamaConfig({ url: 'https://user:pass@lan.example:11434', model: 'llama3.2', mode: 'ollama', apiKey: '' });
      expect(getOllamaConfig().url).toBe('http://localhost:11434');
    } finally {
      configureApiProviderStorageRuntimeDeps(prev);
    }
  });

  it('validates setCustomApiUrl and serializes saveCustomApiKey behind pending saveCustomApiConnection', async () => {
    expect(() => setCustomApiUrl('javascript:alert(1)')).toThrow();
    expect(() => setCustomApiUrl('http://remote.example/v1')).toThrow();
    expect(() => setCustomApiUrl('https://user:pass@remote.example/v1')).toThrow();

    const firstGate = deferred<void>();
    let calls = 0;
    const prev = configureApiProviderStorageRuntimeDeps({
      encryptedSetItem: async () => {
        if (++calls === 1) await firstGate.promise;
      },
    });
    try {
      setCustomApiUrl('https://old.example/v1');
      localStorage.setItem('labcharts-custom-key-requires-binding', 'true');
      const connWrite = saveCustomApiConnection('https://new.example/v1', 'first-key');
      const keyWrite = saveCustomApiKey('second-key');
      firstGate.resolve();
      await Promise.all([connWrite, keyWrite]);
      expect(getCustomApiUrl()).toBe('https://new.example/v1');
      expect(getCustomApiKey()).toBe('second-key');
      expect(localStorage.getItem('labcharts-custom-key-requires-binding')).toBeNull();
    } finally {
      configureApiProviderStorageRuntimeDeps(prev);
    }
  });

  it('shares a single clipboard clear timer across Agent Access secret copies and normalizes uppercase WSS relay URLs', async () => {
    vi.useFakeTimers();
    const writes: string[] = [];
    vi.stubGlobal('navigator', {
      ...navigator,
      clipboard: { writeText: vi.fn(async (text: string) => { writes.push(text); }) },
    });
    state.importedData.agentAccess = { version: 1, enabled: true, token: 't'.repeat(64), contextKey: 'k'.repeat(48) };
    configureSyncMessenger({ getAppOwner: () => ({ id: 'abcdefghijklmnopqrstuv', writeKey: new Uint8Array(32).fill(1) }) });
    localStorage.setItem('labcharts-sync-relay', 'WSS://RELAY.EXAMPLE.COM');

    const cmd = buildAgentAccessSetupCommand('hermes')!;
    const encoded = cmd.match(/gbsetup_v1_([^']+)/)![1]!;
    const decoded = JSON.parse(atob(encoded.replace(/-/g, '+').replace(/_/g, '/'))) as { gateway: string };
    expect(decoded.gateway).toBe('https://relay.example.com');

    copyMessengerToken();
    await Promise.resolve();
    vi.advanceTimersByTime(50_000);
    copyMessengerContextKey();
    await Promise.resolve();
    // At T=60s (10s after second copy), clipboard must NOT be cleared yet!
    vi.advanceTimersByTime(15_000);
    expect(writes).toEqual(['t'.repeat(64), 'k'.repeat(48)]);
    // At T=110s (60s after second copy), clipboard clears once.
    vi.advanceTimersByTime(45_000);
    expect(writes).toEqual(['t'.repeat(64), 'k'.repeat(48), '']);

    configureSyncMessenger({ getAppOwner: () => null });
  });

  it('formats invalid backup timestamps safely without rendering Invalid Date', () => {
    expect(getFolderBackupSnapshot({ supported: true, folderName: 'Backups', permissionLost: false, lastBackup: 'not-a-date' }).lastBackupLabel).toBe('never');
    expect(getBackupSettingsSnapshot(true, 'bad-date', { supported: true, folderName: null, permissionLost: false, lastBackup: null }).autoStatus).toBe('No auto-backups yet');
    expect(getBackupSnapshotRows([{ id: 's1', createdAt: 'invalid', encrypted: true }], 5)[0]!.dateLabel).toBe('Unknown date');
  });
});

describe('Area 3: Assistant Readiness, CLI Agent, Voice & Hardware audit fixes', () => {
  it('does not report paired host responded when only disallowed agents were skipped', async () => {
    updateKeyCache('labcharts-agent-host-token', 'SYNTHETIC-TOKEN');
    vi.stubGlobal('location', { hostname: 'app.getbased.health', origin: 'https://app.getbased.health', pathname: '/' });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Connection refused'); }));
    const inventory = await readAssistantConnections();
    expect(inventory.companion).toBe('unreachable or unavailable');
  });

  it('guards NaN timeoutMs and blocks non-localhost plaintext HTTP Custom API in checkDirectAssistantConnection', async () => {
    localStorage.setItem('labcharts-custom-url', 'http://remote-insecure.example/v1');
    updateKeyCache('labcharts-custom-key', 'PRIVATE_KEY');
    const fetchMock = vi.fn(async () => Response.json({ data: [{ id: 'exact-model' }] }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      checkDirectAssistantConnection(
        { backend: 'direct', provider: 'custom', target: '', model: 'exact-model', effort: '' },
        { isCurrent: () => true },
      ),
    ).rejects.toThrow('Check the saved native connection URL.');
    expect(fetchMock).not.toHaveBeenCalled();

    // NaN timeoutMs must fall back to 8000ms rather than firing at 0ms.
    localStorage.setItem('labcharts-custom-url', 'https://secure.example/v1');
    const ready = await checkDirectAssistantConnection(
      { backend: 'direct', provider: 'custom', target: '', model: 'exact-model', effort: '' },
      { isCurrent: () => true, timeoutMs: Number.NaN },
    );
    expect(ready.modelListed).toBe(true);
  });

  it('throws AssistantSelectionConflict instead of TypeError if a lease is evicted before commit completes', async () => {
    setCustomApiUrl('https://custom.example/v1');
    setAIProvider('custom');
    setChatBackend('direct');
    setCustomApiModel('m1');
    localStorage.setItem('labcharts-custom-models', JSON.stringify([{ id: 'm1' }, { id: 'm2' }]));
    const { leaseId } = captureAssistantSelection();
    // Evict leaseId by capturing 205 newer leases.
    for (let i = 0; i < 205; i++) captureAssistantSelection();
    await expect(commitAssistantSelection(leaseId, { model: 'm2' })).rejects.toMatchObject({ noChangeApplied: true });
  });

  it('runs CLI companion pairing single-flight and suppresses late feedback after view closure', async () => {
    let current = true;
    const pendingPair = deferred<void>();
    const companion = normalizeDiscoveredAgent({ id: 'codex', status: 'available', compatible: true, endpoint: 'http://127.0.0.1:8324', token: 'TOK' });
    const snapshot = buildCliAgentSettingsSnapshot([companion], { selectedAgent: 'codex', backend: 'codex', collapsed: new Set(), platform: 'linux', origin: 'http://localhost:8000', theme: 'dark' });
    const view: CliAgentSettingsView = { isCurrent: () => current, getSnapshot: () => snapshot, refresh: vi.fn(), setStatus: vi.fn(), setBusy: vi.fn(), getModelHost: () => null, resizeFrame: vi.fn() };
    const pairPort = vi.fn(() => pendingPair.promise);
    const refreshPort = vi.fn(async () => {});
    const notifyPort = vi.fn();
    const controller = createCliAgentSettingsController({
      view: () => view, platform: () => 'linux',
      context: () => ({ agent: 'codex', target: 'local', model: 'm', effort: '', backend: 'codex' }),
      connection: () => ({ endpoint: 'http://127.0.0.1:8324', token: 'TOK' }),
      companion: () => ({ id: 'codex', endpoint: 'http://127.0.0.1:8324', token: 'TOK' }),
      connect: vi.fn(async () => {}), discover: vi.fn(async () => [companion]), models: vi.fn(async () => []),
      target: () => 'local', cacheModels: vi.fn(), save: vi.fn(async () => {}), control: vi.fn(async () => ({})),
      setBackend: vi.fn(), notify: notifyPort, confirm: vi.fn(async () => true), clipboard: vi.fn(async () => {}),
      pair: pairPort, refresh: refreshPort, resetModels: vi.fn(), busyChanged: vi.fn(),
    });

    const firstPair = controller.pair('CODE-1');
    expect(controller.isBusy()).toBe(true);
    await controller.pair('CODE-2');
    expect(pairPort).toHaveBeenCalledTimes(1);

    current = false;
    pendingPair.resolve();
    await firstPair;
    expect(controller.isBusy()).toBe(false);
    expect(refreshPort).not.toHaveBeenCalled();
    expect(notifyPort).not.toHaveBeenCalled();
  });

  it('prevents Escape inside CliAgentModels search input from bubbling out to close Settings, and guards invalid frame.src', () => {
    const outerEscape = vi.fn();
    const wrapper = document.createElement('div');
    wrapper.addEventListener('keydown', outerEscape);
    document.body.appendChild(wrapper);

    const options = Array.from({ length: 15 }, (_, i) => ({ value: `m${i}`, label: `Model ${i}` }));
    const modelsComp = mountCliModels(CliAgentModels, {
      target: wrapper,
      props: {
        initial: {
          context: 'codex:local', providerFilter: '', loading: '', error: '', note: '',
          pickers: [{ id: 'cli-agent-model', label: 'Model', value: 'm0', options, action: 'set-cli-agent-model', searchable: true }],
        },
        action: vi.fn(),
      },
    });
    flushCliModels();

    const details = wrapper.querySelector('details')!;
    details.open = true;
    const search = wrapper.querySelector<HTMLInputElement>('[data-cli-agent-model-search]')!;
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    search.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    expect(outerEscape).not.toHaveBeenCalled();
    void unmountCliModels(modelsComp);
    flushCliModels();

    const host = document.createElement('div');
    document.body.appendChild(host);
    const settingsComp = mountCliSettings(CliAgentSettings, {
      target: host,
      props: {
        initial: buildCliAgentSettingsSnapshot([], { selectedAgent: 'codex', backend: 'direct', collapsed: new Set(), platform: 'linux', origin: 'http://localhost:8000', theme: 'dark' }),
        actions: { scan: vi.fn(), platform: vi.fn(), copy: vi.fn(), login: vi.fn(), test: vi.fn(), toggle: vi.fn(), disclose: vi.fn(), control: vi.fn() },
      },
    });
    flushCliSettings();
    expect(() => settingsComp.resizeFrame({ data: { type: 'getbased-companion-panel-size', height: 200 }, origin: 'http://127.0.0.1:8324', source: null })).not.toThrow();
    void unmountCliSettings(settingsComp);
    flushCliSettings();
  });

  it('handles hardware.ts edge cases: observed VRAM without size, non-numeric size, Infinity override, WebGL context cleanup', async () => {
    const gpu16 = { gpu: { vram: 16, unified: false } };
    const observed = assessModel({ name: 'running-model', size: 0, vramAllocated: 6_000_000_000 }, gpu16);
    expect(observed.tier).toBe('fits');
    expect(observed.vramNeeded).toBeCloseTo(6, 2);

    const malformed = assessModel({ name: 'broken-model', size: 'not-a-number' }, gpu16);
    expect(malformed.tier).toBe('unknown');
    expect(malformed.vramNeeded).toBe(0);

    localStorage.setItem('labcharts-hw-vram-override', 'Infinity');
    expect(getHardwareOverride()).toBeNull();
    saveHardwareOverride(Number.POSITIVE_INFINITY);
    expect(getHardwareOverride()).toBeNull();
    saveHardwareOverride(-8);
    expect(getHardwareOverride()).toBeNull();

    const loseContext = vi.fn();
    const fakeGl = {
      getExtension: (name: string) => name === 'WEBGL_lose_context' ? { loseContext } : null,
    };
    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      if (tag === 'canvas') return { getContext: () => fakeGl } as unknown as HTMLCanvasElement;
      return origCreateElement(tag);
    }) as typeof document.createElement);
    await detectHardware();
    expect(loseContext).toHaveBeenCalledOnce();
  });

  it('bounds hanging WebGPU adapter probes in settings-voice-hardware.ts', async () => {
    vi.useFakeTimers();
    vi.resetModules();
    vi.stubGlobal('navigator', {
      ...navigator,
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
      gpu: { requestAdapter: () => new Promise(() => {}) },
    });
    const { registerVoiceSettingsView } = await import('../js/settings-voice-view-runtime.js');
    const { refreshSttHardwareDescription } = await import('../js/settings-voice-hardware.js');
    const panel = document.createElement('div');
    panel.innerHTML = '<select data-voice-setting="localSttBackend"><option value="auto" selected>Auto</option></select>';
    document.body.appendChild(panel);
    const descriptions: string[] = [];
    const unregister = registerVoiceSettingsView(panel, {
      refresh: vi.fn(), setModel: vi.fn(), setLocalStorage: vi.fn(), setTestStatus: vi.fn(), setCatalogStatus: vi.fn(), setKey: vi.fn(), setActionBusy: vi.fn(), setMicrophones: vi.fn(),
      setHardwareDescription: (_kind, text) => { descriptions.push(text); },
    });
    const pending = refreshSttHardwareDescription(panel, {
      localSttBackend: 'auto', localTtsBackend: 'auto', localSttModel: 'onnx-community/whisper-small', localTtsModel: 'kokoro',
    } as never);
    expect(descriptions[0]).toContain('Checking graphics support');
    await vi.advanceTimersByTimeAsync(5000);
    await pending;
    expect(descriptions.at(-1)).toContain('Graphics processing is not available');
    unregister();
    expect(getLocalVoiceModelStatus('stt', 'nonexistent')).toBeNull();
    expect(isLocalVoiceModelReady('stt', 'nonexistent', 'wasm')).toBe(false);
  });
});

describe('Area 4: Settings Shell, Records, Data, Tweaks & AI Action Dialogs audit fixes', () => {
  it('prevents duplicate PII review disable confirm dialogs and handles blocked localStorage', async () => {
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = false;
    document.body.appendChild(checkbox);

    const first = confirmDisablePIIReview(checkbox);
    // While confirmation dialog is open, toggle is restored to true; clicking again must not spawn a second dialog.
    expect(checkbox.checked).toBe(true);
    checkbox.checked = false;
    const second = confirmDisablePIIReview(checkbox);
    expect(document.querySelectorAll('#confirm-dialog-overlay')).toHaveLength(1);

    document.querySelector<HTMLButtonElement>('#confirm-ok')!.click();
    await Promise.all([first, second]);
    expect(checkbox.checked).toBe(false);
    expect(localStorage.getItem('labcharts-pii-review-disable-ack')).toBe('1');
  });

  it('formats malformed record dates and non-finite token counts safely', () => {
    expect(formatSettingsTokens(Number.NaN)).toBe('0');
    expect(formatSettingsTokens(undefined)).toBe('0');
    expect(formatSettingsTokens(-5)).toBe('0');
    expect(formatSettingsTokens(1500)).toBe('1.5k');

    state.importedData.importSnapshots = [{ id: 's1', date: 'not-a-date', fileName: 'bad.pdf', markerCount: 1 }];
    state.importedData.entries = [{ date: '', markers: { 'biochemistry.glucose': 5 } }];
    const snap = getDataEntriesSnapshot();
    expect(snap.imports[0]!.date).toBe('not-a-date');
    expect(snap.manual[0]!.dateLabel).toBe('Unknown date');
  });

  it('mounts SettingsShell without matchMedia and swallows rejected async tab navigation safely', async () => {
    vi.stubGlobal('matchMedia', undefined);
    const host = document.createElement('div');
    document.body.appendChild(host);
    const prevExt = configureAppExtension(null);
    const empty = renderAppExtensionSettingsSlot('tabs');
    configureAppExtension(prevExt);

    const shell = mountShell(SettingsShell, {
      target: host,
      props: {
        initialTab: 'display',
        panels: {
          displayActive: true, aiActive: false, voiceActive: false, privacyActive: false,
          dataActive: false, wearablesActive: false, agentActive: false, benchmarkEntryEpoch: 1,
          showUsage: false, syncReady: false, messengerReady: false,
          extensionAI: empty, extensionPanels: empty,
        },
        extensionTabs: empty,
        onNavigateTab: () => Promise.reject(new Error('Tab failed')),
      },
    });
    flushShell();

    const first = host.querySelector<HTMLButtonElement>('[data-settings-tab="display"]')!;
    first.focus();
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    await Promise.resolve();
    await Promise.resolve();
    expect(document.activeElement).toBe(first);
    void unmountShell(shell);
    flushShell();
  });

  it('replaces an open AiActionDialog with the same overlayId without bouncing focus and preserves returnFocus after inner focus', () => {
    const opener = document.createElement('button');
    opener.textContent = 'Launch';
    document.body.appendChild(opener);
    opener.focus();
    const focusSpy = vi.spyOn(opener, 'focus');

    const base = {
      overlayId: 'ai-needed-overlay' as const,
      ariaLabel: 'AI needed',
      title: 'First',
      description: 'Desc',
      options: [{ id: 'opt-1', label: 'Opt', description: 'D', icon: '⚡' }],
      cancelId: 'cancel-1',
    };
    showAiActionDialog(base, vi.fn());
    const firstCancel = document.getElementById('cancel-1') as HTMLButtonElement;
    firstCancel.focus();
    expect(document.activeElement).toBe(firstCancel);
    focusSpy.mockClear();

    // Replacing the same overlayId after focus moved inside the first dialog
    // must not bounce focus to opener during swap AND must still return focus
    // to opener (not document.body) when the replacement closes.
    showAiActionDialog({ ...base, title: 'Second' }, vi.fn());
    expect(focusSpy).not.toHaveBeenCalled();

    document.getElementById('cancel-1')!.click();
    expect(focusSpy).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(opener);
  });

  it('recognizes #settings-modal-overlay.show when Tweaks refreshes visual surfaces', async () => {
    const tweaks = await import('../js/settings-tweaks.js');
    const wearablesSpy = vi.fn();
    Object.defineProperty(window, 'refreshSettingsWearables', { configurable: true, writable: true, value: wearablesSpy });
    const overlay = document.createElement('div');
    overlay.id = 'settings-modal-overlay';
    overlay.classList.add('show');
    document.body.appendChild(overlay);
    tweaks.selectTweaksAccent('blue');
    expect(wearablesSpy).toHaveBeenCalledOnce();
    Reflect.deleteProperty(window, 'refreshSettingsWearables');
  });

  it('aborts entry removal and date rename if active profile changes during async import module load', async () => {
    state.currentProfile = 'profile-a';
    const removePromise = removeImportedEntryFromSettings('2026-01-01');
    const renamePromise = renameImportedEntryDateFromSettings('2026-01-01');
    state.currentProfile = 'profile-b';
    await Promise.all([removePromise, renamePromise]);
    // Must not open confirm dialog or prompt for profile-b after profile switch.
    expect(document.getElementById('confirm-dialog-overlay')).toBeNull();
  });

  it('aborts entry date rename without mutating the new profile when active profile switches while prompt is open', async () => {
    const { state: liveState } = await import('../js/state.js');
    const { renameImportedEntryDate } = await import('../js/pdf-import-persistence.js');
    const profileAData = {
      entries: [{ date: '2026-01-01', markers: { 'biochemistry.glucose': 5 } }],
      manualValues: { 'biochemistry.glucose:2026-01-01': 5 },
      tombstones: {},
    };
    const profileBData = {
      entries: [{ date: '2026-02-02', markers: { 'biochemistry.glucose': 6 } }],
      manualValues: { 'biochemistry.glucose:2026-01-01': 99 } as Record<string, number>,
      tombstones: {},
    };
    liveState.currentProfile = 'profile-a';
    liveState.importedData = profileAData as never;

    const pending = renameImportedEntryDate('2026-01-01', 'profile-a');
    const input = await vi.waitFor(() => {
      const el = document.getElementById('prompt-dialog-input') as HTMLInputElement | null;
      expect(el).not.toBeNull();
      return el!;
    });
    input.value = '2026-03-03';

    // Switch active profile while date prompt is open
    liveState.currentProfile = 'profile-b';
    liveState.importedData = profileBData as never;

    document.getElementById('prompt-ok')!.click();
    const ok = await pending;
    expect(ok).toBe(false);
    expect(profileAData.entries[0]!.date).toBe('2026-01-01');
    expect(profileBData.manualValues['biochemistry.glucose:2026-01-01']).toBe(99);
    expect(profileBData.manualValues['biochemistry.glucose:2026-03-03']).toBeUndefined();
    expect(profileBData.tombstones).toEqual({});
  });

  it('serializes local voice model install behind an in-flight verification check so late verification cannot kill the new download worker', async () => {
    vi.resetModules();
    const events: string[] = [];
    let finishVerify!: (ready: boolean) => void;
    vi.doMock('../js/voice-local-engine.js', () => ({
      getLocalVoiceModelStatus: () => ({ version: 1, model: 'm-old', backend: 'wasm' }),
      isLocalVoiceModelReady: (kind: string) => kind === 'stt',
      verifyLocalVoiceModelReady: vi.fn(() => new Promise<boolean>(resolve => {
        events.push('verify-start');
        finishVerify = ready => { events.push('verify-end'); resolve(ready); };
      })),
      installLocalVoiceModel: vi.fn(async () => {
        events.push('install-start');
        return { backend: 'wasm', model: 'm-new' };
      }),
      removeLocalVoiceModel: vi.fn(async () => {}),
    }));
    try {
      const controller = await import('../js/settings-voice-model-controller.js');
      const panel = document.createElement('div');
      document.body.appendChild(panel);
      const button = document.createElement('button');
      button.dataset.voiceAction = 'install-model';
      button.dataset.kind = 'stt';
      panel.appendChild(button);

      const verifying = controller.verifyRenderedLocalModels(panel);
      await Promise.resolve();
      expect(events).toEqual(['verify-start']);

      const installing = controller.handleLocalModelAction(panel, button);
      await Promise.resolve();
      expect(events).toEqual(['verify-start']);

      finishVerify(false);
      await Promise.all([verifying, installing]);
      expect(events).toEqual(['verify-start', 'verify-end', 'install-start']);
    } finally {
      vi.doUnmock('../js/voice-local-engine.js');
    }
  });

  it('handles verifyRenderedLocalModels safely when panel has no cached models', async () => {
    const panel = document.createElement('div');
    document.body.appendChild(panel);
    await expect(verifyRenderedLocalModels(panel)).resolves.toBeUndefined();
  });
});
