import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { companionChatPairingCode, companionManagementCode } from '../../lib/agent-host-boundary.js';
import { createAgentHostService } from '../../lib/agent-host-service.js';

let server: ReturnType<typeof createServer>, endpoint: string;
let actions: string[] = [];
test.beforeAll(async () => {
  let mode = 'temporary';
  const service = (createAgentHostService as unknown as (options: Omit<Parameters<typeof createAgentHostService>[0], 'appServer'> & {appServer: Record<string, unknown>}) => ReturnType<typeof createAgentHostService>)({
    appServer: {}, token: 'private-installation-secret', workspaceRoot: '/tmp/unused-management-test',
    runtimeInfo: () => ({ runtimeMode: mode, companionVersion: 'test' }),
    controlHandler: async action => {
      actions.push(action);
      if (action === 'install') mode = 'installed';
      if (action === 'uninstall') mode = 'temporary';
      return { runtimeMode: mode, restartRequired: action === 'update', updated: action === 'update' };
    },
  });
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const result = await service.handleRequest(new (Request as unknown as new (input: ConstructorParameters<typeof Request>[0], init: Omit<RequestInit, 'method' | 'headers' | 'body'> & {method: typeof req.method; headers: typeof req.headers; body: Buffer | undefined}) => Request)(endpoint + req.url, {
      method: req.method, headers: req.headers,
      body: chunks.length ? Buffer.concat(chunks) : undefined,
    }));
    res.writeHead(result.status, Object.fromEntries(result.headers));
    res.end(Buffer.from(await result.arrayBuffer()));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  endpoint = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
});
test.afterAll(async () => { server.closeAllConnections(); await new Promise<unknown>(resolve => server.close(resolve)); });

test('local management runs controls while hosted discovery stays chat-only', async ({ page }) => {
  await page.goto(endpoint + '/manage');
  await page.getByLabel('Management code').fill(companionManagementCode('private-installation-secret',endpoint));
  await page.getByRole('button',{name:'Unlock controls'}).click();
  await expect(page.locator('#status')).toHaveText('Connected');
  await expect(page.locator('#startup-description')).toContainText('Connected for this terminal session');
  await page.setViewportSize({ width: 360, height: 740 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByText('Advanced', { exact: true }).click();
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(page.locator('#status')).toContainText('Paused');
  await page.getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(page.locator('#status')).toHaveText('Connected');
  await page.getByRole('button', { name: 'Start automatically', exact: true }).click();
  await expect(page.locator('#startup-description')).toContainText('Starts automatically at login');
  await page.getByRole('button', { name: 'Check for update', exact: true }).click();
  await expect(page.locator('#message')).toContainText('Update installed. Restart when you’re ready.');
  await page.getByRole('button', { name: 'Reconnect CLIs', exact: true }).click();
  await page.getByRole('button', { name: 'Restart Companion', exact: true }).click();
  await page.getByRole('button', { name: 'Uninstall…', exact: true }).click();
  await page.getByRole('button', { name: 'Uninstall Companion', exact: true }).click();
  await expect(page.locator('#status')).toHaveText('Connected');
  await expect(page.locator('#startup-description')).toContainText('Connected for this terminal session');
  expect(actions).toEqual(['install', 'update', 'restart', 'restart-companion', 'uninstall']);
  const discovery = await page.request.get(endpoint + '/v1/discovery', { headers: { Origin: 'https://app.getbased.health', Authorization:`Bearer ${companionChatPairingCode('private-installation-secret',endpoint)}` } });
  const data = await discovery.json();
  expect(data.controlAuthorized).toBe(true);
  expect((await page.request.post(endpoint + '/v1/control', { headers: { Origin: 'https://app.getbased.health', Authorization: `Bearer ${data.token}` }, data: { action: 'install' } })).status()).toBe(200);
  expect((await page.request.post(endpoint + '/v1/control', { headers: { Origin: 'http://localhost:8000', Authorization: `Bearer ${data.token}` }, data: { action: 'uninstall' } })).status()).toBe(401);
  expect((await page.request.get(endpoint + '/manage', { headers: { Origin: 'https://app.getbased.health' } })).status()).toBe(403);
});

test('pairs a browser to a locally authenticated Companion and keeps its chat credential encrypted', async ({page, baseURL}) => {
  const app = new URL(baseURL!).origin;
  await page.route('**/*', route => [app, endpoint].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort());
  await page.goto('/app');
  const results = await page.evaluate(async ({endpoint, code}) => {
    const modulePath = '/js/agent-chat-settings.js';
    const settings: typeof import('../../js/agent-chat-settings.js') = await import(modulePath);
    const before = await settings.discoverLocalChatAgents();
    await settings.pairLocalCompanion(code);
    const [host] = await settings.discoverLocalChatAgents();
    const stored = localStorage.getItem('labcharts-companion-pairing') || '';
    return {before:before.length, paired:host?.endpoint === endpoint, newSession:!!host?.token && host.token !== code,
      controls:host?.controlAuthorized, encrypted:/^(d1:|v1:)/.test(stored) && !stored.includes(code)};
  }, {endpoint, code:companionChatPairingCode('private-installation-secret', endpoint)});
  expect(results).toEqual({before:0, paired:true, newSession:true, controls:true, encrypted:true});
});
