// @vitest-environment node

import { describe, expect, it } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildLocalAgentEnvironment, detectLocalAgents, findBundledOpenClawExecutable, normalizeAgentVersion, readCommandJson,
  resolveAgentLaunch, resolveWindowsNodeShim, localAgentArguments, usesOpenCodeV2Configuration,
} from '../lib/local-agent-registry.js';

describe('local CLI process resolution', () => {
  it('reads valid status JSON returned with a non-zero command exit', () => {
    const error = Object.assign(new Error('Command failed'), {
      stdout: JSON.stringify({ loggedIn: false, authMethod: 'none' }),
    });
    expect(readCommandJson(() => { throw error; })).toEqual({ loggedIn: false, authMethod: 'none' });
    expect(normalizeAgentVersion('claude', '2.1.259 (Claude Code)')).toBe('2.1.259');
  });

  it('unwraps a standard Windows npm shim without enabling a command shell', () => {
    const source = '@ECHO off\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n';
    expect(resolveWindowsNodeShim('C:\\Users\\Alex\\bin\\claude.cmd', source, 'C:\\Node\\node.exe')).toEqual({
      command: 'C:\\Node\\node.exe',
      args: ['C:\\Users\\Alex\\bin\\node_modules\\@anthropic-ai\\claude-code\\cli.js'],
    });
    expect(resolveAgentLaunch('C:\\Tools\\grok.exe', { platform: 'win32' }))
      .toEqual({ command: 'C:\\Tools\\grok.exe', args: [] });
  });

  it('rejects unknown or escaping Windows command shims', () => {
    expect(() => resolveWindowsNodeShim('C:\\bin\\agent.cmd', '@echo off\r\nagent.exe %*'))
      .toThrow('not a supported Node command shim');
    expect(() => resolveWindowsNodeShim('C:\\bin\\agent.cmd', '"%dp0%\\..\\outside.js" %*'))
      .toThrow('outside its installation directory');
  });

  it('keeps network configuration but excludes provider keys and companion credentials', () => {
    const environment = buildLocalAgentEnvironment({
      HOME: '/home/test', PATH: '/usr/bin', HTTPS_PROXY: 'http://proxy.test', NO_PROXY: 'localhost',
      XDG_RUNTIME_DIR: '/run/user/1000', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
      OPENCLAW_PROFILE: 'work', OPENCLAW_STATE_DIR: '/home/test/.openclaw-work',
      OPENCLAW_PREFIX: '/opt/openclaw', OPENCLAW_INCLUDE_ROOTS: '/home/test/config',
      OPENAI_API_KEY: 'secret', ANTHROPIC_API_KEY: 'secret', GETBASED_AGENT_HOST_TOKEN: 'secret',
    });
    expect(environment).toMatchObject({
      HOME: '/home/test', PATH: '/usr/bin', HTTPS_PROXY: 'http://proxy.test', NO_PROXY: 'localhost',
      XDG_RUNTIME_DIR: '/run/user/1000', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
      OPENCLAW_PROFILE: 'work', OPENCLAW_STATE_DIR: '/home/test/.openclaw-work',
      OPENCLAW_PREFIX: '/opt/openclaw', OPENCLAW_INCLUDE_ROOTS: '/home/test/config',
      CI: '1', NO_COLOR: '1', TERM: 'dumb',
    });
    expect(environment).not.toHaveProperty('OPENAI_API_KEY');
    expect(environment).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(environment).not.toHaveProperty('GETBASED_AGENT_HOST_TOKEN');
  });

  it('finds the official self-contained OpenClaw install outside PATH on every supported platform', () => {
    const directory = (name: string) => ({ name, isDirectory: () => true });
    expect(findBundledOpenClawExecutable({
      env: { HOME: '/home/alex', PATH: '' }, platform: 'linux',
      readdirSyncImpl: () => [directory('node-v24.19.0')],
      existsSyncImpl: path => path === '/home/alex/.openclaw/bin/openclaw',
    })).toBe('/home/alex/.openclaw/bin/openclaw');
    expect(findBundledOpenClawExecutable({
      env: { HOME: '/Users/alex', PATH: '' }, platform: 'darwin',
      readdirSyncImpl: () => [directory('node-v24.19.0')],
      existsSyncImpl: path => path === '/Users/alex/.openclaw/tools/node-v24.19.0/bin/openclaw',
    })).toBe('/Users/alex/.openclaw/tools/node-v24.19.0/bin/openclaw');
    expect(findBundledOpenClawExecutable({
      env: { USERPROFILE: 'C:\\Users\\Alex', PATH: '' }, platform: 'win32',
      readdirSyncImpl: () => [],
      existsSyncImpl: path => path === 'C:\\Users\\Alex\\.local\\bin\\openclaw.cmd',
    })).toBe('C:\\Users\\Alex\\.local\\bin\\openclaw.cmd');
    expect(findBundledOpenClawExecutable({
      env: { OPENCLAW_PREFIX: 'D:\\Apps\\OpenClaw', PATH: '' }, platform: 'win32',
      readdirSyncImpl: () => [],
      existsSyncImpl: path => path === 'D:\\Apps\\OpenClaw\\bin\\openclaw.cmd',
    })).toBe('D:\\Apps\\OpenClaw\\bin\\openclaw.cmd');
  });
});


it('keeps legacy OpenCode pure mode and uses supported arguments for 2.1 and later', () => {
 const spec={id:'opencode',args:['acp','--pure']};
 expect(localAgentArguments(spec,'1.18.23')).toEqual(['acp','--pure']);
 expect(localAgentArguments(spec,'opencode v2.0.27')).toEqual(['acp','--pure']);
 expect(localAgentArguments(spec,'opencode v2.1.4')).toEqual(['acp']);
 expect(localAgentArguments(spec,'opencode v3.0.0')).toEqual(['acp']);
 expect(usesOpenCodeV2Configuration({id:'hermes',version:'2.1.4'})).toBe(false);
 expect(localAgentArguments(spec,'unknown')).toEqual(['acp','--pure']);
});
it('isolates modern OpenCode plugins and native tools without forwarding config overrides or credentials', () => {
 const source={HOME:'/synthetic/home',OPENCODE_CONFIG_CONTENT:'private-config',OPENAI_API_KEY:'private-key'},agent={id:'opencode',version:'opencode v2.1.4'};
 const env=buildLocalAgentEnvironment(source,agent),config=JSON.parse(env.OPENCODE_CONFIG_CONTENT!);
 expect(env.HOME).toBe('/synthetic/home');expect(env.OPENCODE_DISABLE_PROJECT_CONFIG).toBe('1');
 expect(config.plugins).toEqual(['-*','opencode.*']);expect(config.permissions).toEqual([{action:'*',resource:'*',effect:'deny'},{action:'getbased_*',resource:'*',effect:'allow'}]);
 expect(JSON.stringify(env)).not.toContain('private-');expect(source.OPENCODE_CONFIG_CONTENT).toBe('private-config');
 expect(buildLocalAgentEnvironment(source,{id:'opencode',version:'1.18.23'})).not.toHaveProperty('OPENCODE_CONFIG_CONTENT');
});

it('preserves mixed-case Windows Path/PathExt/SystemRoot keys in sanitized child environments', () => {
  const env = buildLocalAgentEnvironment({
    Path: 'C:\\Windows\\System32;C:\\Node',
    PathExt: '.EXE;.CMD;.BAT',
    SYSTEMROOT: 'C:\\Windows',
    COMSPEC: 'C:\\Windows\\System32\\cmd.exe',
    OPENAI_API_KEY: 'should-stay-private',
  });
  expect(env.PATH).toBe('C:\\Windows\\System32;C:\\Node');
  expect(env.PATHEXT).toBe('.EXE;.CMD;.BAT');
  expect(env.SystemRoot).toBe('C:\\Windows');
  expect(env.ComSpec).toBe('C:\\Windows\\System32\\cmd.exe');
  expect(env).not.toHaveProperty('OPENAI_API_KEY');
});

it('detects unauthenticated Grok CLI as login_required instead of ready', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gb-grok-auth-'));
  try {
    const binDir = join(dir, 'bin');
    mkdirSync(binDir, { recursive: true });
    const grokBin = join(binDir, 'grok');
    writeFileSync(grokBin, '#!/bin/sh\nexit 0\n');
    chmodSync(grokBin, 0o755);
    const detected = detectLocalAgents({
      platform: 'linux',
      env: { PATH: binDir, HOME: dir },
      execFileSyncImpl: ((_cmd: string, args: readonly string[]) => {
        if (args.includes('--version')) return 'grok 1.0.106 [stable]\n';
        if (args.includes('models')) return 'You are not authenticated.\n\nDefault model: grok-4.6\n';
        return '';
      }) as typeof import('node:child_process').execFileSync,
    });
    expect(detected).toHaveLength(1);
    expect(detected[0]).toMatchObject({
      id: 'grok',
      status: 'login_required',
      compatible: true,
      message: 'Run `grok login` once, then check the connection again.',
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('detects Antigravity CLI (agy) with isolated ACP flags without running agy models', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gb-agy-auth-'));
  try {
    const binDir = join(dir, 'bin');
    mkdirSync(binDir, { recursive: true });
    const agyBin = join(binDir, 'agy');
    writeFileSync(agyBin, '#!/bin/sh\nexit 0\n');
    chmodSync(agyBin, 0o755);
    const seenArgs: string[][] = [];
    const detected = detectLocalAgents({
      platform: 'linux',
      env: { PATH: binDir, HOME: dir },
      execFileSyncImpl: ((_cmd: string, args: readonly string[]) => {
        seenArgs.push([...args]);
        if (args.includes('--version')) return '1.5.27\n';
        return '';
      }) as typeof import('node:child_process').execFileSync,
    });
    expect(detected).toHaveLength(1);
    expect(seenArgs).toEqual([['--version']]);
    expect(detected[0]).toMatchObject({
      id: 'antigravity',
      name: 'Antigravity',
      protocol: 'acp',
      args: ['acp', '--stdio', '--disable-telemetry', '--include-default-customizations=false', '--sandbox', '--process-per-session'],
      status: 'available',
      compatible: true,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
