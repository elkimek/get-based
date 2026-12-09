#!/usr/bin/env node

import type { AgentHostServiceOptions, HostRoute } from '../lib/agent-host-turn-state.js';
import type { DetectedLocalAgent } from '../lib/local-agent-registry.js';

import { createServer } from 'node:http';
import { createCompanionRequestHandler } from '../lib/companion-http.js';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexAppServerClient } from '../lib/codex-app-server-client.js';
import { ACPAgentClient } from '../lib/acp-agent-client.js';
import { createOpenCodeTurnClientFactory } from '../lib/opencode-agent-client.js';
import { ClaudeAgentClient } from '../lib/claude-agent-client.js';
import { createHermesGatewayRouteProvider } from '../lib/hermes-gateway-client.js';
import { prepareHermesAgentEnvironment } from '../lib/hermes-agent-isolation.js';
import { OpenClawAgentClient } from '../lib/openclaw-agent-client.js';
import { createAgentHostService } from '../lib/agent-host-service.js';
import {
  buildIsolatedCodexArgs, buildIsolatedCodexEnvironment,
} from '../lib/codex-agent-isolation.js';
import { prepareAgentHostStorage } from '../lib/agent-host-storage.js';
import { createCompanionRuntimeController } from '../lib/companion-runtime-control.js';
import { recoverCompanionListener } from '../lib/companion-listener.js';
import { buildLocalAgentEnvironment, createAgentVersionRefresher, detectLocalAgents, usesOpenCodeV2Configuration } from '../lib/local-agent-registry.js';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

type CompanionAdapter = NonNullable<AgentHostServiceOptions['agents']>[number] & DetectedLocalAgent;

const host = '127.0.0.1';
const configuredPort = String(process.env.GETBASED_AGENT_HOST_PORT || '').trim();
let port = Number(configuredPort || 8324);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  process.stderr.write('GETBASED_AGENT_HOST_PORT must be an integer from 1 to 65535.\n');
  process.exit(1);
}
const strictPort = configuredPort !== '' || String(process.env.GETBASED_AGENT_HOST_STRICT_PORT || '').trim() === '1';
const lastPort = strictPort ? port : Math.min(65535, port + 7);
let recoveringListener = false;
const maxRequestBytes = 1_200_000;
const maxImageRequestBytes = 20 * 1024 * 1024;
const allowedOrigins = String(process.env.GETBASED_AGENT_HOST_ALLOWED_ORIGINS || '')
  .split(',').map(value => value.trim()).filter(Boolean);
const workspaceRoot = mkdtempSync(join(tmpdir(), 'getbased-agent-'));
const privateRoot = join(workspaceRoot, 'private');
mkdirSync(privateRoot, { recursive: true, mode: 0o700 });
const agentCwdFor = (id: string) => {
  const dir = join(workspaceRoot, 'workspaces', id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
};
let agentStorage;
try {
  agentStorage = prepareAgentHostStorage({ requireCodexAuth: false });
} catch (error) {
  rmSync(workspaceRoot, { recursive: true, force: true });
  const message = error instanceof Error ? error.message : 'unknown error';
  process.stderr.write(`getbased Agent Host refused to start: ${message}\n`);
  process.exit(1);
}
const { codexHome, token } = agentStorage;
const detectedAgents = detectLocalAgents();
const localAgentEnvironment = buildLocalAgentEnvironment(process.env);
const hermesRouteProvider = detectedAgents.some(agent => agent.id === 'hermes')
  ? createHermesGatewayRouteProvider({ env: process.env }) : null;
if (!detectedAgents.length) {
  rmSync(workspaceRoot, { recursive: true, force: true });
  process.stderr.write('getbased Companion did not find Codex, OpenCode, Hermes, Grok, OpenClaw, or Antigravity on this computer.\n');
  process.exit(1);
}
let appServer: CodexAppServerClient | null = null;
const agentAdapters = detectedAgents.map<CompanionAdapter>(agent => {
  let client: CodexAppServerClient | ACPAgentClient | ClaudeAgentClient | OpenClawAgentClient | null = null;
  let status = agent.status;
  let message = agent.message;
  const adapterCwd = agentCwdFor(agent.id);
  if (agent.compatible === false) {
    status = 'unavailable';
  } else if (agent.protocol === 'codex') {
    if (agentStorage.codexAuthenticated) {
      appServer = new CodexAppServerClient({
        command: agent.command, cwd: adapterCwd, args: [...agent.args, ...buildIsolatedCodexArgs()],
        env: buildIsolatedCodexEnvironment(process.env, codexHome),
      });
      client = appServer;
    } else {
      status = 'login_required';
      message = 'Run `codex login` once, then check the connection again.';
    }
  } else if (agent.protocol === 'acp') {
    try {
      const baseEnvironment = buildLocalAgentEnvironment(process.env, agent);
      const env = agent.id === 'hermes' ? prepareHermesAgentEnvironment({
        command: agent.command, launchArgs: agent.versionArgs, cwd: adapterCwd, policyRoot: privateRoot, env: baseEnvironment,
        existingManagedDirectory: process.env.HERMES_MANAGED_DIR,
      }) : baseEnvironment;
      client = new ACPAgentClient({ id: agent.id, command: agent.command, args: agent.args, cwd: adapterCwd, env });
    } catch (error) {
      status = 'unavailable';
      message = error instanceof Error ? error.message : 'The agent tool scope could not be verified.';
    }
  } else if (agent.protocol === 'claude' && status === 'available') {
    client = new ClaudeAgentClient({ command: agent.command, args: agent.args, cwd: adapterCwd, privateDir: privateRoot, env: localAgentEnvironment });
  } else if (agent.protocol === 'openclaw' && status === 'available') {
    client = new OpenClawAgentClient({ command: agent.command, args: agent.args, cwd: adapterCwd, privateDir: privateRoot, env: localAgentEnvironment });
  }
  const routes: HostRoute[] = agent.id === 'openclaw' && client ? [{
    id: 'gateway-default',
    label: 'Personal gateway · default agent',
    description: 'Use the default agent, memory, sessions, and tools configured in your OpenClaw gateway.',
    kind: 'gateway', status: 'available', supportsLocalTools: false, supportsFeatureJobs: false,
    protocol: ('openclaw' as const),
    client: new OpenClawAgentClient({
      command: agent.command, args: agent.args, cwd: agentCwdFor('openclaw-gateway'), privateDir: privateRoot, env: localAgentEnvironment, mode: 'gateway',
    }),
  }] : [];
  return {
    ...agent, status, message, client, routes,
    ...(agent.id === 'antigravity' ? { supportsFeatureJobs: false } : {}),
    ...(agent.protocol === 'acp' && usesOpenCodeV2Configuration(agent) ? {
      createTurnClient: createOpenCodeTurnClientFactory({
        id: agent.id, command: agent.command, args: agent.args, cwd: adapterCwd,
        env: buildLocalAgentEnvironment(process.env, agent),
      }),
    } : {}),
    ...(agent.id === 'hermes' && hermesRouteProvider ? { routeProvider: hermesRouteProvider } : {}),
  } as CompanionAdapter;
});
const invokedPath = resolve(process.argv[1] || '');
const bundlePath = invokedPath.endsWith('getbased-companion.mjs')
  ? invokedPath
  : fileURLToPath(new URL('../getbased-companion.mjs', import.meta.url));
const bridgePath = invokedPath.endsWith('getbased-companion.mjs')
  ? invokedPath
  : fileURLToPath(new URL('../bin/getbased-companion.js', import.meta.url));
const runtimeClients = [
  ...agentAdapters.map(agent => agent.client),
  ...agentAdapters.flatMap(agent => (agent.routes || []).map(route => route.client)),
  hermesRouteProvider,
].filter(Boolean) as { restart?: () => unknown; close?: () => unknown }[];
const runtimeController = createCompanionRuntimeController({
  appServer: {
    async restart() { await Promise.all(runtimeClients.map(client => client.restart?.())); },
    async initialize() {},
  },
  bundlePath,
  // Keep agent clients and their workspace intact until the service starts.
  stopRuntime: () => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  }),
  recoverRuntime: async () => {
    recoveringListener = true;
    try {
      await recoverCompanionListener(server, { host, port, lastPort, onPort: value => { port = value; } });
    } finally { recoveringListener = false; }
  },
  exitRuntime: () => { void shutdown().finally(() => process.exit(0)); },
});
const service = createAgentHostService({
  appServer,
  agents: agentAdapters,
  refreshAgentVersions: createAgentVersionRefresher(detectedAgents, { env: localAgentEnvironment }),
  bundlePath: bridgePath,
  token,
  workspaceRoot: privateRoot,
  allowedOrigins,
  runtimeInfo: runtimeController.getInfo,
  controlHandler: runtimeController.handle,
});

const server = createServer(createCompanionRequestHandler({
  handleRequest: request => service.handleRequest(request),
  host, getPort: () => port, maxRequestBytes, maxImageRequestBytes,
  canAcceptUpload: headers => service.canAcceptUpload(headers),
}));
server.headersTimeout = 10_000;
server.keepAliveTimeout = 5_000;
server.requestTimeout = 300_000;
server.on('clientError', (_error, socket) => {
  if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
});

function listen() {
  server.listen(port, host);
}

const pidFile = String(process.env.GETBASED_COMPANION_PID_FILE || '').trim();
const writePidFile = () => {
  if (!pidFile) return;
  try { writeFileSync(pidFile, `${process.pid}\n`, { mode: 0o600 }); } catch { /* best-effort */ }
};
const removePidFile = () => {
  if (!pidFile) return;
  try { rmSync(pidFile, { force: true }); } catch { /* best-effort */ }
};

server.on('listening', () => {
  writePidFile();
  process.stdout.write(`getbased Companion listening at http://${host}:${port}\n`);
  process.stdout.write('Run the Companion pair command to connect a browser. Use pair --manage for local management.\n');
  process.stdout.write(`Private agent state: ${agentStorage.dataDirectory}\n`);
  process.stdout.write(`Local management: http://${host}:${port}/manage\n`);
  process.stdout.write(process.env.GETBASED_COMPANION_SERVICE === '1'
    ? 'Installed Companion service is running in the background.\n'
    : 'Temporary Companion: keep this terminal open. Closing it stops this instance, not other installed or development Companions.\n');
});
server.on('error', error => {
  // Recovery owns its retries and error settlement; do not destroy the retained
  // clients/workspace through the normal startup failure path.
  if (recoveringListener) return;
  if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE' && port < lastPort) {
    port += 1;
    process.stderr.write(`getbased Companion port busy; trying http://${host}:${port}\n`);
    listen();
    return;
  }
  process.stderr.write(`getbased Companion could not start: ${error.message}\n`);
  void shutdown().finally(() => { process.exitCode = 1; });
});

let shutdownPromise: Promise<void> | undefined;
async function shutdown() {
  if (!shutdownPromise) shutdownPromise = (async () => {
    // Stop accepting connections immediately, drop idle keep-alive sockets,
    // and bound active connection draining so temp workspaces always clean up.
    const listenerClosed = server.listening
      ? new Promise<void>(resolve => {
        const forceClose = setTimeout(() => { server.closeAllConnections?.(); resolve(); }, 5_000);
        forceClose.unref();
        server.close(() => { clearTimeout(forceClose); resolve(); });
        server.closeIdleConnections?.();
      }) : Promise.resolve();
    try {
      await Promise.allSettled(runtimeClients.map(async client => { await client.close?.(); }));
      await listenerClosed;
    } finally {
      removePidFile();
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  })();
  return shutdownPromise;
}

process.once('SIGINT', () => void shutdown().finally(() => process.exit(0)));
process.once('SIGTERM', () => void shutdown().finally(() => process.exit(0)));

listen();
