// Automatic local-agent companion lifecycle for the development server.

import type { ChildProcessByStdio, SpawnOptionsWithStdioTuple } from 'node:child_process';
import type { Readable } from 'node:stream';
import { execFileSync, spawn as spawnChild } from 'node:child_process';
import { join } from 'node:path';
import { prepareAgentHostStorage } from './agent-host-storage.js';
import { AGENT_TOOL_CONTRACT_VERSION } from '../shared/agent-tool-contract.js';
import {
  buildLocalAgentEnvironment, detectLocalAgents, findBundledOpenClawExecutable,
  isGrokUnauthenticatedOutput, isLocalAgentSpecEnabled, publicAgentDescriptors, normalizeAgentVersion,
  readCommandJson, LOCAL_AGENT_SPECS,
} from './local-agent-registry.js';
import {
  AGENT_HOST_CAPABILITY_LIST, AGENT_HOST_PROTOCOL_VERSION, GETBASED_COMPANION_VERSION,
} from '../shared/agent-host-protocol.js';

export type DevAgentSpawner = (command: string, args: readonly string[], options: SpawnOptionsWithStdioTuple<'ignore', 'pipe', 'pipe'>) => ChildProcessByStdio<null, Readable, Readable>;
export interface DevAgentHostOptions {
  root: string;
  env?: NodeJS.ProcessEnv;
  execFileSyncImpl?: typeof execFileSync;
  spawnImpl?: DevAgentSpawner;
  prepareStorage?: typeof prepareAgentHostStorage;
  platform?: NodeJS.Platform;
}
interface DevHostInfo {
  toolContractVersion?: number;
  protocolVersion?: number;
  capabilities?: readonly string[];
  companionVersion?: string;
  runtimeMode?: string;
  platform?: NodeJS.Platform;
}

export interface DevAgentDescriptor extends DevHostInfo, Omit<ReturnType<typeof publicAgentDescriptors>[number], 'protocol'> {
  protocol?: ReturnType<typeof publicAgentDescriptors>[number]['protocol'];
  endpoint?: string;
  token?: string;
}
export interface DevAgentHostController {
  describe(): { agents: DevAgentDescriptor[] };
  refresh(): { agents: DevAgentDescriptor[] };
  close(): void;
}

// POSIX development probes commands directly; Windows resolves npm launchers first.
const LOCAL_CLI_SPECS = LOCAL_AGENT_SPECS.map(({ id, command, env, name, description }) => ({
  id, command, env, name, description, compatible: true,
}));

function detectLocalClis(execImpl: typeof execFileSync, env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform) {
  if (platform === 'win32') {
    return publicAgentDescriptors(detectLocalAgents({ env, platform, execFileSyncImpl: execImpl }));
  }
  const childEnv = buildLocalAgentEnvironment(env);
  return LOCAL_CLI_SPECS.flatMap(spec => {
    if (!isLocalAgentSpecEnabled(spec, env)) return [];
    const configured = String(env[spec.env] || '').trim();
    const command = configured || (spec.id === 'openclaw'
      ? findBundledOpenClawExecutable({ env, platform }) || spec.command
      : spec.command);
    try {
      const version = normalizeAgentVersion(spec.id, execImpl(command, ['--version'], {
        encoding: 'utf8', env: childEnv, timeout: 5_000, stdio: ['ignore', 'pipe', 'ignore'],
      }));
      let status = 'detected';
      let message = '';
      if (spec.id === 'claude') {
        try {
          const auth = readCommandJson<{ loggedIn?: unknown } | null>(() => execImpl(command, ['auth', 'status', '--json'], {
            encoding: 'utf8', env: childEnv, timeout: 5_000, stdio: ['ignore', 'pipe', 'ignore'],
          }));
          if (auth?.loggedIn !== true) {
            status = 'login_required';
            message = 'Run `claude auth login --console` for API billing, then check the connection again.';
          }
        } catch {
          status = 'login_required';
          message = 'Claude Agent is installed, but its API/Console sign-in could not be verified.';
        }
      } else if (spec.id === 'grok') {
        try {
          const modelsOutput = execImpl(command, ['models'], {
            encoding: 'utf8', env: childEnv, timeout: 5_000, stdio: ['ignore', 'pipe', 'pipe'],
          });
          if (isGrokUnauthenticatedOutput(modelsOutput)) {
            status = 'login_required';
            message = 'Run `grok login` once, then check the connection again.';
          }
        } catch (error) {
          const output = error && typeof error === 'object'
            ? `${'stdout' in error ? String(error.stdout || '') : ''}\n${'stderr' in error ? String(error.stderr || '') : ''}`
            : '';
          if (isGrokUnauthenticatedOutput(output)) {
            status = 'login_required';
            message = 'Run `grok login` once, then check the connection again.';
          }
        }
      }
      return [{ ...spec, version, status, ...(message ? { message } : {}) }];
    } catch { return []; }
  });
}

export function startDevAgentHost(options: DevAgentHostOptions): DevAgentHostController {
  const env = options.env || process.env;
  if (String(env.GETBASED_AUTO_AGENT_HOST || '').trim() === '0') {
    return { describe: () => ({ agents: [] }), refresh: () => ({ agents: [] }), close() {} };
  }

  const execImpl = options.execFileSyncImpl || execFileSync;
  let agents = detectLocalClis(execImpl, env, options.platform);
  if (!agents.length) return {
    describe: () => ({ agents }),
    refresh: () => {
      agents = detectLocalClis(execImpl, env, options.platform);
      return { agents };
    },
    close() {},
  };

  let storage;
  try {
    storage = (options.prepareStorage || prepareAgentHostStorage)({ env, requireCodexAuth: false });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Local agent storage is unavailable.';
    for (const agent of agents) Object.assign(agent, { compatible: false, status: 'unavailable', message });
    const refreshUnavailable = () => {
      agents = detectLocalClis(execImpl, env, options.platform);
      for (const agent of agents) Object.assign(agent, { compatible: false, status: 'unavailable', message });
      return { agents };
    };
    return {
      describe: () => ({ agents }),
      refresh: refreshUnavailable,
      close() {},
    };
  }

  const configuredPort = String(env.GETBASED_AGENT_HOST_PORT || '').trim();
  const port = Number(configuredPort || 8324);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    const invalidPortMessage = 'GETBASED_AGENT_HOST_PORT must be an integer from 1 to 65535.';
    for (const agent of agents) Object.assign(agent, { compatible: false, status: 'unavailable', message: invalidPortMessage });
    return {
      describe: () => ({ agents }),
      refresh: () => {
        agents = detectLocalClis(execImpl, env, options.platform);
        for (const agent of agents) Object.assign(agent, { compatible: false, status: 'unavailable', message: invalidPortMessage });
        return { agents };
      },
      close() {},
    };
  }
  let endpoint = `http://127.0.0.1:${port}`;
  let status = 'starting';
  let message = '';
  let portConflict = false;
  let hostInfo: DevHostInfo = {};
  let ended = false;
  let closed = false;
  let stdoutBuffer = '';
  const entrypoint = join(options.root, 'server', 'agent-host-server.js');
  const childArgs = String(env.GETBASED_AGENT_HOST_WATCH || '').trim() === '0'
    ? [entrypoint]
    : ['--watch-preserve-output', '--watch', entrypoint];
  const child = (options.spawnImpl || spawnChild)(process.execPath, childArgs, {
    cwd: options.root,
    env: {
      ...env,
      GETBASED_AGENT_HOST_TOKEN: storage.token,
      GETBASED_AGENT_HOST_PORT: configuredPort,
      GETBASED_AGENT_HOST_STRICT_PORT: configuredPort ? '1' : '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', chunk => {
    if (ended || closed) return;
    stdoutBuffer = (stdoutBuffer + String(chunk)).slice(-8192);
    const lines = stdoutBuffer.split('\n');
    stdoutBuffer = lines.pop() || '';
    for (const line of lines) {
      const listening = line.trim().match(/^(?:getbased Companion|getbased Agent Host) listening at (http:\/\/127\.0\.0\.1:(\d+))$/);
      if (!listening || Number(listening[2]) < 1 || Number(listening[2]) > 65535) continue;
      endpoint = listening[1]!;
      hostInfo = {
        toolContractVersion: AGENT_TOOL_CONTRACT_VERSION,
        protocolVersion: AGENT_HOST_PROTOCOL_VERSION,
        capabilities: AGENT_HOST_CAPABILITY_LIST,
        companionVersion: GETBASED_COMPANION_VERSION,
        runtimeMode: 'temporary',
        platform: options.platform || process.platform,
      };
      status = 'available';
      message = '';
    }
  });
  child.stderr?.on('data', chunk => {
    if (ended || closed) return;
    if (portConflict) return;
    const text = String(chunk).trim().slice(0, 240);
    if (!text) return;
    message = text;
    if (!message.includes('EADDRINUSE')) return;
    if (!configuredPort) {
      status = 'starting';
      return;
    }
    // Port occupancy is not proof of companion identity. Never send the
    // installation bearer token to the process that happens to own this port.
    portConflict = true;
    status = 'unavailable';
    message = `The configured companion port is already in use at ${endpoint}. Stop the other process or choose another port.`;
  });
  child.once('error', error => { ended = true; status = 'unavailable'; message = error.message; });
  child.once('exit', code => {
    ended = true;
    if (message.includes('EADDRINUSE') || status === 'unavailable') return;
    status = 'unavailable';
    if (!message && code !== null) message = `Local agent companion stopped (${code}).`;
  });

  const describe = () => ({ agents: agents.map(agent => ({
    ...agent,
    ...hostInfo,
    status: agent.status === 'login_required' ? agent.status : status,
    endpoint, token: '', controlAuthorized: false,
    ...(agent.message ? { message: agent.message } : message ? { message } : {}),
  })) });
  return {
    describe,
    refresh() {
      agents = detectLocalClis(execImpl, env, options.platform);
      return describe();
    },
    close() {
      if (closed) return;
      closed = true;
      status = 'unavailable';
      stdoutBuffer = '';
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    },
  };
}
