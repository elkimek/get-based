import { readServiceWorkerSource } from '../scripts/service-worker-source.js';
// @vitest-environment node

import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  detectCompanionPlatform, getCLIAgentModelProvider, getCompanionCommand, getLinuxCompanionInstallCommand, getLinuxCompanionRunCommand,
} from '../js/settings-cli-agent-panel.js';
import { buildAiSettingsSnapshot } from '../js/ai-settings-presentation.js';
import { getCLIAgentBrandAsset, renderCLIAgentBrandIcon } from '../js/cli-agent-brand-assets.js';
import { renderHTML as renderProviderQuizHTML } from '../js/components/ChatProviderQuiz.svelte.html.js';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

describe('local agent selection UI', () => {
  it('places CLI inference in AI providers and keeps connection internals hidden', () => {
    const source = read('js/settings-cli-agent-panel.ts') + read('js/components/CliAgentSettings.svelte') + read('js/cli-companion-commands.ts');
    const settings = read('js/settings.js');
    const agentAccess = read('js/settings-agent-access-panel.js');
    expect(source).toContain('Installed CLIs');
    expect(source).toContain('data-settings-action="rescan-cli-agents"');
    expect(source).toContain('action="toggle-cli-codex"');
    expect(read('js/components/SettingsToggle.svelte')).toContain('data-settings-action={action}');
    expect(read('js/components/AiSettings.svelte')).toContain("choice.id === 'cli' ? 'show-cli-agent-provider' : 'switch-ai-provider'");
    expect(buildAiSettingsSnapshot({ enabled: true, hideProviders: false, provider: 'openrouter', backend: 'direct' }).choices.find(choice => choice.id === 'cli')?.label).toBe('CLI agents');
    expect(source).not.toContain('settings-beta-badge">Experimental');
    expect(agentAccess).not.toContain('Installed CLIs');
    expect(source).not.toContain('id="agent-chat-endpoint"');
    expect(source).not.toContain('id="agent-chat-token"');
    expect(source).not.toContain('Paste the Agent Host pairing token');
    expect(source).toContain('Local CLI sessions receive health data only through getbased’s approved tools');
    expect(source).toContain('A personal gateway may use tools already configured there under that gateway’s own approval policy');
    expect(source).toContain('it does not receive getbased’s local tools');
    expect(source).toContain('control-cli-companion');
    expect(source).toContain('copy-cli-companion-run');
    expect(source).toContain('copy-cli-companion-start');
    expect(source).toContain('Connect your installed CLI agents');
    expect(source).toContain('install-companion.sh');
    expect(source).toContain('install-companion.ps1');
    expect(source).toContain('Review the source on GitHub');
    expect(source).toContain('bin/getbased-companion.ts');
    expect(settings).not.toContain('controlCLICompanion');
    expect(settings).not.toContain('copyCLICompanionRunCommand');
    expect(source).toContain('cliController.control(action)');
    expect(source).toContain("cliController.copy('run')");
  });

  it('keeps provider selection out of the chat header', () => {
    const source = read('index.html');
    expect(source).not.toContain('id="chat-backend-select"');
    expect(source).not.toContain('id="chat-agent-status-dot"');
  });

  it('maps every supported CLI to a local vendor mark', () => {
    const serviceWorker = readServiceWorkerSource(relative => read(relative));
    for (const agent of ['codex', 'claude', 'opencode', 'hermes', 'grok', 'openclaw', 'antigravity']) {
      expect(getCLIAgentBrandAsset(agent)).toBe(`/brands/cli-agent-${agent}.svg`);
      expect(renderCLIAgentBrandIcon(agent)).toContain(`src="/brands/cli-agent-${agent}.svg"`);
      expect(read(`brands/cli-agent-${agent}.svg`)).toContain('<svg');
      expect(serviceWorker).toContain(`/brands/cli-agent-${agent}.svg`);
    }
    expect(serviceWorker).toContain('/js/cli-agent-brand-assets.js');
    expect(renderCLIAgentBrandIcon('unknown')).toContain('local-agent-icon-fallback');
    expect(read('brands/cli-agent-grok.svg')).not.toContain('data:image');
    expect(read('brands/cli-agent-claude.svg')).not.toContain('data:image');
    expect(read('brands/cli-agent-antigravity.svg')).not.toContain('data:image');
    expect(read('brands/CLI_AGENTS.md')).toContain('do not represent a partnership, sponsorship, or');
  });

  it('uses current provider identification assets and publishes their provenance', () => {
    const choices = buildAiSettingsSnapshot({ enabled: true, hideProviders: false, provider: 'openrouter', backend: 'direct' }).choices;
    const serviceWorker = readServiceWorkerSource(relative => read(relative));
    const expectedHashes = {
      openrouter: '5b49593d44e6aa41011be377e182cd89e57473f1948e0dfb128f99a92adfc68d',
      routstr: '56fb66f3083ac0de62d933121df1506708292739465e3119421400284f544f4f',
      venice: '0218ef39e62887d49ae81dab563cec35ef61f3a1a0342d526fa8ff5ae5003eef',
    };
    for (const [provider, expectedHash] of Object.entries(expectedHashes)) {
      const path = `brands/ai-provider-${provider}.svg`;
      expect(choices.find(choice => choice.id === provider)?.asset).toBe(`/${path}`);
      expect(serviceWorker).toContain(`/${path}`);
      expect(createHash('sha256').update(read(path)).digest('hex')).toBe(expectedHash);
    }
    const ppqSvg = read('brands/ai-provider-ppq.svg');
    const ppqBytes = Buffer.from(ppqSvg.match(/base64,([^\"]+)/)?.[1] || '', 'base64');
    expect(createHash('sha256').update(ppqBytes).digest('hex'))
      .toBe('d1c6cab3f71ed07d4ebf086efbaa2e517dadfd5009a564b15780c4be5cda9de5');
    expect(choices.find(choice => choice.id === 'ppq')?.asset).toBe('/brands/ai-provider-ppq.svg');
    expect(serviceWorker).toContain('/brands/ai-provider-ppq.svg');
    expect(read('brands/AI_PROVIDERS.md')).toContain('do not imply');
  });

  it('offers existing AI accounts in chat onboarding', () => {
    const source = read('js/chat-onboarding.js');
    const choices = renderProviderQuizHTML({ branch: '', name: 'Test' });
    const cli = renderProviderQuizHTML({ branch: 'cli', name: 'Test' });
    expect(choices).toContain('Use an AI subscription I already have');
    expect(choices).toContain('data-chat-provider-branch="cli"');
    expect(cli).toContain('data-chat-provider="cli"');
    expect(cli).toContain('data-chat-onboarding-action="open-provider-settings"');
    expect(source).toContain("provider === 'cli'");
  });

  it('offers self-contained prerequisite-installing bootstrap commands for Linux, macOS, and Windows', () => {
    expect(getLinuxCompanionRunCommand({ hostname: 'localhost', origin: 'http://localhost:8000' }))
      .toContain("curl -fsSL 'http://localhost:8000/install-companion.sh'");
    expect(getLinuxCompanionInstallCommand({ hostname: 'localhost', origin: 'http://localhost:8000' }))
      .toContain('sh "$f" install --origin \'http://localhost:8000\'');
    expect(getLinuxCompanionRunCommand({
      hostname: 'app.getbased.health', origin: 'https://app.getbased.health',
    })).toContain("curl -fsSL 'https://app.getbased.health/install-companion.sh'");
    expect(getLinuxCompanionInstallCommand({
      hostname: 'app.getbased.health', origin: 'https://app.getbased.health',
    })).toContain('sh "$f" install --origin \'https://app.getbased.health\'');
    expect(getCompanionCommand('macos', 'run', { origin: 'https://app.getbased.health' }))
      .toContain('sh "$f" run --origin \'https://app.getbased.health\'');
    expect(getCompanionCommand('windows', 'install', { origin: 'https://app.getbased.health' }))
      .toContain("Invoke-WebRequest -UseBasicParsing 'https://app.getbased.health/install-companion.ps1' -OutFile $p; powershell -NoProfile -ExecutionPolicy Bypass -File $p -Action install -Origin 'https://app.getbased.health'");
    expect(detectCompanionPlatform({ platform: 'Win32' })).toBe('windows');
    expect(detectCompanionPlatform({ platform: 'MacIntel' })).toBe('macos');
    expect(detectCompanionPlatform({ platform: 'Linux x86_64' })).toBe('linux');
  });

  it('renders Codex model and reasoning controls from the CLI catalog', () => {
    const source = read('js/settings-cli-agent-panel.ts') + read('js/cli-agent-models-presentation.ts') + read('js/components/CliAgentModels.svelte');
    expect(source).toContain("action: 'set-cli-agent-model'");
    expect(source).toContain("action: 'set-cli-agent-effort'");
    expect(source).toContain('listAgentModels');
    expect(source).toContain('class="cli-agent-picker ');
    expect(source).not.toContain('<select id="cli-agent-model"');
    expect(source).not.toContain('<select id="cli-agent-effort"');
    expect(source).toContain("action: 'set-cli-agent-provider-filter'");
    expect(source).toContain("action: 'set-cli-agent-target'");
    expect(source).toContain('Personal gateway uses that profile');
    expect(source).toContain('data-cli-agent-model-search');
    expect(source).toContain('choices apply only to getbased sessions');
    expect(source).toContain('model: selectedModel || undefined');
    expect(getCLIAgentModelProvider('opencode', { id: 'openrouter/openai/gpt-5.6-sol' })).toBe('openrouter');
    expect(getCLIAgentModelProvider('hermes', { id: 'openai-codex:gpt-5.6-sol' })).toBe('openai-codex');
    expect(getCLIAgentModelProvider('openclaw', { id: 'openai/gpt-5.6-sol' })).toBe('openai');
  });

  it('returns chat to direct inference when an API or local-model provider is chosen', () => {
    const source = read('js/settings-provider-bridge.js').replace(/if \(changed\)\s+setChatBackend/g, 'if (changed) setChatBackend');
    expect(source).toContain("if (changed) setChatBackend('direct')");
  });
});
