import { expect, coverageOnlyTest as test } from './coverage-fixture.js';

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem('labcharts-ai-paused', 'false');
    localStorage.setItem('labcharts-default-emptyTour', 'completed');
    localStorage.setItem('labcharts-default-tour', 'completed');
    localStorage.setItem('labcharts-legal-acceptance', JSON.stringify({
      accepted: true,
      termsVersion: '2026-08-22',
      privacyVersion: '2026-08-22',
      policyScope: 'self-hosted-notice',
      acceptedAt: '2026-09-04T00:00:00.000Z',
      appVersion: 'chat-model-controls-test',
      location: 'chat-model-controls-test',
    }));
  });
});

test('direct-provider picker searches models and persists a dragged reasoning effort', async ({ page }) => {
  await page.addInitScript(() => {
    const models = [
      {
        id: 'openai/gpt-6.2-sol', name: 'GPT-6.2 Sol',
        reasoning: { supported_efforts: ['low', 'medium', 'high'] },
      },
      {
        id: 'anthropic/claude-sonnet-5.6', name: 'Claude Sonnet 5.6',
        reasoning: { supported_efforts: ['low', 'medium', 'high'] },
      },
      { id: 'anthropic/claude-opus-5.6', name: 'Claude Opus 5.6' },
      { id: 'openai/gpt-6.2-astra', name: 'GPT-6.2 Astra' },
      { id: 'anthropic/claude-opus-5.5', name: 'Claude Opus 5.5' },
      { id: 'anthropic/claude-sonnet-5.5', name: 'Claude Sonnet 5.5' },
      { id: 'openai/gpt-5.6-sol', name: 'GPT-5.6 Sol' },
      ...Array.from({ length: 11 }, (_, index) => ({
        id: `openai/reasoner-${index + 1}`,
        name: `Reasoner ${index + 1}`,
        reasoning: { supported_efforts: ['low', 'medium', 'high'] },
      })),
    ];
    localStorage.setItem('labcharts-ai-provider', 'openrouter');
    localStorage.setItem('labcharts-openrouter-model', 'openai/reasoner-1');
    localStorage.setItem('labcharts-openrouter-models', JSON.stringify(models));
    localStorage.setItem('labcharts-venice-model', 'venice-only');
    localStorage.setItem('labcharts-venice-models', JSON.stringify([
      { id: 'venice-only', name: 'Venice Only' },
      { id: 'venice-offline', name: 'Venice Offline', status: 'offline' },
    ]));
  });
  await page.goto('/app', { waitUntil: 'load' });
  await page.evaluate(async () => (await import('/js/chat-panel.js')).openChatPanel());

  await expect(page.locator('#chat-model-menu-label')).toHaveText('Reasoner 1');
  await page.locator('#chat-model-menu-toggle').click();
  await expect(page.locator('#chat-model-search')).toBeVisible();
  await expect(page.locator('.chat-model-option-group-label')).toHaveText(['Recommended', 'Other models']);
  await expect(page.locator('.chat-model-option').nth(0)).toContainText('GPT-6.2 Sol');
  await expect(page.locator('.chat-model-option').nth(1)).toContainText('Claude Sonnet 5.6');
  await expect(page.locator('.chat-model-option').nth(2)).toContainText('Claude Opus 5.6');
  await expect(page.locator('.chat-model-option').nth(3)).toContainText('GPT-6.2 Astra');
  await expect(page.locator('.chat-model-option').nth(4)).toContainText('Claude Opus 5.5');
  await expect(page.locator('.chat-model-option').nth(5)).toContainText('Claude Sonnet 5.5');
  await expect(page.locator('.chat-model-option').nth(6)).toContainText('GPT-5.6 Sol');
  await expect(page.locator('[data-chat-model-value="venice-only"]')).toHaveCount(0);
  await page.locator('#chat-model-search').fill('Reasoner 10');
  await expect(page.locator('.chat-model-option:not([hidden])')).toHaveCount(1);
  await page.locator('#chat-model-search').fill('');

  const slider = page.locator('#chat-model-effort');
  await slider.fill('3');
  await expect(page.locator('#chat-model-effort-value')).toHaveText('High');
  await expect.poll(() => page.evaluate(async () => {
    const prefs = await import('/js/chat-model-preferences.js');
    return prefs.getDirectChatReasoningEffort('openrouter', 'openai/reasoner-1');
  })).toBe('high');
  await expect(page.locator('#chat-model-menu-label')).toContainText('High');

  await page.locator('[data-chat-model-value="openai/reasoner-2"]').click();
  await expect(page.locator('#chat-model-menu')).not.toHaveAttribute('open', '');
  await expect(page.locator('#chat-model-menu-label')).toHaveText('Reasoner 2');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('labcharts-openrouter-model'))).toBe('openai/reasoner-2');

  await page.evaluate(async () => (await import('/js/api-provider-storage.js')).setAIProvider('venice'));
  await page.locator('#chat-model-menu-toggle').click();
  await expect(page.locator('.chat-model-menu-head')).toContainText('Venice');
  await expect(page.locator('[data-chat-model-value="venice-only"]')).toBeVisible();
  await expect(page.locator('[data-chat-model-value="venice-offline"]')).toHaveCount(0);
  await expect(page.locator('[data-chat-model-value="openai/reasoner-2"]')).toHaveCount(0);
});

test('CLI picker groups a large OpenCode catalog and shares its effort with Settings', async ({ page }) => {
  await page.addInitScript(() => {
    const models = [
      {
        id: 'openrouter/openai/gpt-6.2-sol', model: 'openrouter/openai/gpt-6.2-sol', displayName: 'GPT-6.2 Sol', isDefault: true,
        defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }, { reasoningEffort: 'high' }], inputModalities: ['text'],
      },
      ...Array.from({ length: 10 }, (_, index) => ({
        id: `anthropic/claude-model-${index + 1}`, model: `anthropic/claude-model-${index + 1}`, displayName: `Claude Model ${index + 1}`, isDefault: false,
        defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }], inputModalities: ['text'],
      })),
    ];
    localStorage.setItem('labcharts-ai-provider', 'ollama');
    localStorage.setItem('labcharts-agent-host-agent', 'opencode');
    localStorage.setItem('labcharts-agent-model-catalog-v1', JSON.stringify(models));
    localStorage.setItem('labcharts-agent-model-catalog-agent-v1', 'opencode');
  });
  await page.goto('/app', { waitUntil: 'load' });
  await page.evaluate(async () => {
    localStorage.setItem('labcharts-chat-backend', 'codex');
    const panelModule = await import('/js/chat-panel.js');
    await panelModule.loadChatPresentationStylesheets();
    const panel = document.getElementById('chat-panel');
    panel?.classList.add('open');
    panel?.removeAttribute('inert');
    const controls = await import('/js/chat-model-controls.js');
    controls.initChatModelControls();
  });

  await page.locator('#chat-model-menu-toggle').click();
  await expect(page.locator('.chat-model-option-group-label')).toHaveText(['Recommended', 'Anthropic']);
  await expect(page.locator('#chat-model-search')).toBeVisible();
  await page.locator('#chat-model-effort').fill('3');
  await expect.poll(() => page.evaluate(async () => (await import('/js/agent-chat-settings.js')).getAgentHostEffort())).toBe('high');
  await expect(page.locator('#chat-model-menu-label')).toContainText('High');
});

test('personal Hermes gateway highlights only its current profile model', async ({ page }) => {
  await page.addInitScript(() => {
    const models = [
      {
        id: 'openai-codex:gpt-5.6-sol', model: 'openai-codex:gpt-5.6-sol', displayName: 'GPT-5.6 Sol', isDefault: true,
        defaultReasoningEffort: 'medium', supportedReasoningEfforts: [], inputModalities: ['text'],
      },
      {
        id: 'openai-codex:gpt-5.6-terra', model: 'openai-codex:gpt-5.6-terra', displayName: 'GPT-5.6 Terra', isDefault: false,
        defaultReasoningEffort: 'medium', supportedReasoningEfforts: [], inputModalities: ['text'],
      },
      {
        id: 'ollama-cloud:qwen3', model: 'ollama-cloud:qwen3', displayName: 'Qwen 3', isDefault: false,
        defaultReasoningEffort: '', supportedReasoningEfforts: [], inputModalities: ['text'],
      },
    ];
    localStorage.setItem('labcharts-agent-host-agent', 'hermes');
    localStorage.setItem('labcharts-agent-host-target:hermes', 'gateway-home');
    localStorage.setItem('labcharts-agent-model-catalog-v1', JSON.stringify(models));
    localStorage.setItem('labcharts-agent-model-catalog-agent-v1', 'hermes');
    localStorage.setItem('labcharts-agent-model-catalog-target-v1', 'gateway-home');
  });
  await page.goto('/app', { waitUntil: 'load' });
  await page.evaluate(async () => {
    localStorage.setItem('labcharts-chat-backend', 'codex');
    await (await import('/js/chat-panel.js')).openChatPanel();
  });

  await page.locator('#chat-model-menu-toggle').click();
  await expect(page.locator('.chat-model-option-group-label')).toHaveText([
    'Current personal profile', 'OpenAI Codex', 'Ollama Cloud',
  ]);
  await expect(page.locator('.chat-model-option-group-label', { hasText: 'Recommended' })).toHaveCount(0);
  await expect(page.locator('[data-chat-model-value="openai-codex:gpt-5.6-sol"]')).toBeVisible();
  await expect(page.locator('[data-chat-model-value="openai-codex:gpt-5.6-terra"]')).toBeVisible();

  await page.evaluate(() => {
    localStorage.setItem('labcharts-agent-host-target:hermes', 'local');
    globalThis.dispatchEvent(new CustomEvent('getbased:agent-host-settings-changed'));
  });
  await expect(page.locator('[data-chat-model-value="openai-codex:gpt-5.6-sol"]')).toHaveCount(0);
  await expect(page.locator('.chat-model-option')).toHaveCount(1);
  await expect(page.locator('.chat-model-option')).toContainText('CLI default');
});

test('OpenClaw chat groups only models from its own advertised sub-providers', async ({ page }) => {
  await page.addInitScript(() => {
    const models = [
      { id: 'openrouter/model-a', model: 'openrouter/model-a', displayName: 'Model A', isDefault: true, inputModalities: ['text'] },
      { id: 'ollama/model-b', model: 'ollama/model-b', displayName: 'Model B', isDefault: false, inputModalities: ['text'] },
    ];
    localStorage.setItem('labcharts-agent-host-agent', 'openclaw');
    localStorage.setItem('labcharts-agent-model-catalog-v1', JSON.stringify(models));
    localStorage.setItem('labcharts-agent-model-catalog-agent-v1', 'openclaw');
    localStorage.setItem('labcharts-agent-model-catalog-target-v1', 'local');
  });
  await page.goto('/app', { waitUntil: 'load' });
  await page.evaluate(async () => {
    localStorage.setItem('labcharts-chat-backend', 'codex');
    await (await import('/js/chat-panel.js')).openChatPanel();
  });
  await page.locator('#chat-model-menu-toggle').click();
  await expect(page.locator('.chat-model-menu-head')).toContainText('OpenClaw');
  await expect(page.locator('.chat-model-option-group-label')).toHaveText(['OpenRouter', 'Ollama']);
  await expect(page.locator('[data-chat-model-value="openrouter/model-a"]')).toBeVisible();
  await expect(page.locator('[data-chat-model-value="ollama/model-b"]')).toBeVisible();
  await expect(page.locator('[data-chat-model-value="openai-codex:gpt-5.6-sol"]')).toHaveCount(0);
});

test('CLI chat keeps dictation enabled through the independent voice service', async ({ page }) => {
  await page.goto('/app', { waitUntil: 'load' });
  await expect(page.locator('html[data-app-ready]')).toBeAttached();
  await page.evaluate(async () => {
    const crypto = await import('/js/crypto.js');
    crypto.updateKeyCache('labcharts-agent-host-token', 'test-token');
    const catalog = await import('/js/agent-model-catalog.js');
    catalog.cacheAgentModelCatalog([{
      id: 'gpt-5.6-sol', model: 'gpt-5.6-sol', displayName: 'GPT-5.6 Sol', isDefault: true,
      defaultReasoningEffort: 'medium', supportedReasoningEfforts: [], inputModalities: ['text', 'image'],
    }], 'codex');
    const settings = await import('/js/agent-chat-settings.js');
    await settings.saveAgentChatSettings({ agent: 'codex', model: '' });
    settings.setChatBackend('codex');
    await (await import('/js/chat-panel.js')).openChatPanel();
  });

  await expect(page.locator('#chat-voice-btn')).toBeEnabled();
  // The sliding composer can move the Send button under the pointer during
  // dispatch. Wait for the real panel transition before clicking dictation.
  await expect.poll(() => page.locator('#chat-panel').evaluate(panel =>
    panel.getAnimations().some(animation =>
      animation instanceof CSSTransition
      && ['transform', 'width'].includes(animation.transitionProperty)
      && (animation.pending || animation.playState === 'running'),
    ),
  ), { message: 'Chat panel movement should settle before clicking dictation' }).toBe(false);
  await page.locator('#chat-voice-btn').click();
  await expect(page.locator('[data-tab-panel="voice"]')).toHaveClass(/\bactive\b/);
  await expect(page.locator('[data-voice-model-kind="stt"]')).toContainText('Not downloaded yet');
});

test('an existing chat immediately shows the newly selected CLI default model', async ({ page }) => {
  await page.goto('/app', { waitUntil: 'load' });
  await expect(page.locator('html[data-app-ready]')).toBeAttached();
  await page.evaluate(async () => {
    const stateModule = await import('/js/state.js');
    stateModule.state.currentThreadId = 'existing-thread';
    (stateModule.state as {chatThreads:unknown}).chatThreads = [{ id: 'existing-thread', agentModel: 'openrouter/muse-1.3' }];
    const crypto = await import('/js/crypto.js');
    crypto.updateKeyCache('labcharts-agent-host-token', 'test-token');
    const settings = await import('/js/agent-chat-settings.js');
    const catalog = await import('/js/agent-model-catalog.js');
    catalog.cacheAgentModelCatalog([{
      id: 'openrouter/muse-1.3', model: 'openrouter/muse-1.3', displayName: 'Muse 1.3', isDefault: true,
      defaultReasoningEffort: 'medium', supportedReasoningEfforts: [], inputModalities: ['text'],
    }], 'opencode');
    await settings.saveAgentChatSettings({ agent: 'opencode', model: '' });
    settings.setChatBackend('codex');
    await (await import('/js/chat-panel.js')).openChatPanel();
  });
  await expect(page.locator('.chat-header-model')).toHaveText('Muse 1.3');

  await page.evaluate(async () => {
    const catalog = await import('/js/agent-model-catalog.js');
    catalog.cacheAgentModelCatalog([{
      id: 'gpt-5.6-sol', model: 'gpt-5.6-sol', displayName: 'GPT-5.6 Sol', isDefault: true,
      defaultReasoningEffort: 'medium', supportedReasoningEfforts: [], inputModalities: ['text'],
    }], 'codex');
    const settings = await import('/js/agent-chat-settings.js');
    await settings.saveAgentChatSettings({ agent: 'codex', model: '' });
  });
  await expect(page.locator('.chat-header-model')).toHaveText('GPT-5.6 Sol');
  await expect(page.locator('#chat-model-menu-label')).toHaveText('GPT-5.6 Sol');
});

test('direct provider and Local AI catalogs expose their reported reasoning controls', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('labcharts-ai-provider', 'venice');
    localStorage.setItem('labcharts-venice-model', 'qwen-thinking');
    localStorage.setItem('labcharts-venice-models', JSON.stringify([{
      id: 'qwen-thinking', name: 'Qwen Thinking',
      model_spec: { capabilities: { supportsReasoning: true, supportsReasoningEffort: true } },
    }]));
  });
  await page.goto('/app', { waitUntil: 'load' });
  await page.evaluate(async () => (await import('/js/chat-panel.js')).openChatPanel());
  await page.locator('#chat-model-menu-toggle').click();
  await expect(page.locator('#chat-model-effort')).toBeVisible();
  await expect(page.locator('#chat-model-effort')).toHaveAttribute('max', '3');
  await expect(page.locator('#chat-model-effort-value')).toHaveText('Default');
});


test('current recommendations replace older releases while preserving the selected model', async ({ page }) => {
  await page.route('https://openrouter.ai/**', route => route.abort());
  await page.addInitScript(() => {
    localStorage.setItem('labcharts-ai-provider', 'openrouter');
    localStorage.setItem('labcharts-openrouter-model', 'google/gemini-4-argon');
    localStorage.setItem('labcharts-openrouter-models', JSON.stringify([
      { id: 'deepseek/deepseek-v4-flash-0731', name: 'DeepSeek V4 Flash 0731' },
      { id: 'deepseek/deepseek-v4.1-flash-1017', name: 'DeepSeek V4.1 Flash 1017' },
      { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash 1214' },
      { id: '~deepseek/deepseek-flash-latest', name: 'DeepSeek Flash Latest' },
      { id: 'deepseek/deepseek-v4-pro-0813', name: 'DeepSeek V4 Pro 0813' },
      { id: '~deepseek/deepseek-pro-latest', name: 'DeepSeek Pro Latest' },
      { id: 'google/gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
      { id: 'google/gemini-4-argon', name: 'Gemini 4 Argon' },
      { id: 'google/gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' },
      { id: 'google/gemini-4-carbon', name: 'Gemini 4 Carbon' },
      { id: 'google/gemini-4-neon', name: 'Gemini 4 Neon' },
      { id: 'anthropic/claude-fable-5.1', name: 'Claude Fable 5.1' },
      { id: 'anthropic/claude-fable-5.2', name: 'Claude Fable 5.2' },
      { id: 'anthropic/claude-opus-5.5', name: 'Claude Opus 5.5' },
      { id: 'anthropic/claude-opus-5.6', name: 'Claude Opus 5.6' },
      { id: 'anthropic/claude-sonnet-5.5', name: 'Claude Sonnet 5.5' },
      { id: 'anthropic/claude-sonnet-5.6', name: 'Claude Sonnet 5.6' },
      { id: 'qwen/qwen4-max', name: 'Qwen4 Max' },
      { id: 'openai/gpt-6-sol', name: 'GPT-6 Sol' },
      { id: 'openai/gpt-6.1-sol', name: 'GPT-6.1 Sol' },
      { id: 'openai/gpt-6-astra', name: 'GPT-6 Astra' },
      { id: 'openai/gpt-6.2-sol-pro', name: 'GPT-6.2 Sol Pro' },
      { id: 'openai/gpt-6.2-sol', name: 'GPT-6.2 Sol' },
      { id: 'openai/gpt-6.2-astra', name: 'GPT-6.2 Astra' },
      { id: 'openai/gpt-6.3-astra-pro', name: 'GPT-6.3 Astra Pro' },
      { id: 'openai/gpt-6.3-astra', name: 'GPT-6.3 Astra' },
      { id: 'z-ai/glm-5.3-flash', name: 'GLM 5.3 Flash' },
      { id: 'z-ai/glm-5.4', name: 'GLM 5.4' },
    ]));
  });
  await page.goto('/app');
  await page.evaluate(async () => (await import('/js/chat-panel.js')).openChatPanel());
  await expect(page.locator('#chat-model-menu-label')).toHaveText('Gemini 4 Argon');
  await page.locator('#chat-model-menu-toggle').click();
  await expect(page.locator('.chat-model-option-group-label')).toHaveText(['Recommended', 'Other models']);
  const recommended = await page.locator('.chat-model-option').evaluateAll(options => options.slice(0, 9).map(option => option.getAttribute('data-chat-model-value')));
  expect(recommended).toEqual(['~deepseek/deepseek-flash-latest',
    'google/gemini-4-neon',
    'anthropic/claude-fable-5.2', 'anthropic/claude-opus-5.6', 'anthropic/claude-sonnet-5.6',
    'qwen/qwen4-max', 'openai/gpt-6.2-sol', 'openai/gpt-6.3-astra', 'z-ai/glm-5.4']);
  await expect(page.locator('[data-chat-model-value="google/gemini-4-argon"]')).toBeVisible();
  await expect(page.locator('[data-chat-model-value="anthropic/claude-opus-5.5"]')).toBeVisible();
  await expect(page.locator('[data-chat-model-value="anthropic/claude-sonnet-5.5"]')).toBeVisible();
  await expect(page.locator('[data-chat-model-value="openai/gpt-6.2-astra"]')).toBeVisible();
  await expect(page.locator('[data-chat-model-value="z-ai/glm-5.3-flash"]')).toBeVisible();
  await expect(page.locator('[data-chat-model-value="deepseek/deepseek-v4-pro-0813"]')).toBeVisible();
  await page.locator('[data-chat-model-value="~deepseek/deepseek-flash-latest"]').click();
  await expect(page.locator('#chat-model-menu-label')).toHaveText('DeepSeek Flash Latest');
  expect(await page.evaluate(() => localStorage.getItem('labcharts-openrouter-model'))).toBe('~deepseek/deepseek-flash-latest');
});
