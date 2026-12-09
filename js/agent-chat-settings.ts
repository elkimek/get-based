// Browser-side configuration for the optional loopback agent host.

import { encryptedSetCredentialItem } from './crypto.js';
import { getCachedKey } from './crypto-key-cache.js';
import type { AgentDiscoveryOptions, AgentConnectionOptions, DiscoveredAgent } from './agent-host-discovery.js';

export interface AgentChatSettings {
  endpoint?: string | undefined; token?: string | undefined; model?: string | undefined;
  effort?: string | undefined; agent?: string | undefined; target?: string | undefined;
}

const COMPANION_PAIRING_KEY = 'labcharts-companion-pairing';
export const AGENT_HOST_TOKEN_KEY = 'labcharts-agent-host-token';
const BACKEND_KEY = 'labcharts-chat-backend';
const ENDPOINT_KEY = 'labcharts-agent-host-endpoint';
const MODEL_KEY = 'labcharts-agent-host-model';
const EFFORT_KEY = 'labcharts-agent-host-effort';
const AGENT_KEY = 'labcharts-agent-host-agent';
const TARGET_KEY = 'labcharts-agent-host-target';
export const DEFAULT_AGENT_HOST_ENDPOINT = 'http://127.0.0.1:8324';

function isOfficialAgentChatPage() {
  return /(^|\.)getbased\.health\.?$|^get-based(?:-managed-subscription-v2)?\.vercel\.app\.?$/i
    .test(globalThis.location?.hostname || '');
}

function normalizeAgentId(value: unknown) {
  return String(value || '').trim().slice(0, 40) || 'codex';
}

function normalizeTargetId(value: unknown) {
  const target = String(value || '').trim().slice(0, 80);
  return /^[a-z0-9-]{1,80}$/.test(target) ? target : 'local';
}

function scopedAgentSettingKey(baseKey: string, agentId: string) {
  return `${baseKey}:${encodeURIComponent(normalizeAgentId(agentId))}`;
}

function scopedAgentTargetSettingKey(baseKey: string, agentId: string, targetId: string) {
  const scoped = scopedAgentSettingKey(baseKey, agentId);
  const target = normalizeTargetId(targetId);
  return target === 'local' ? scoped : `${scoped}:target:${encodeURIComponent(target)}`;
}

function scopedAgentModelEffortKey(agentId: string, targetId: string, modelId: string) {
  return `${scopedAgentTargetSettingKey(EFFORT_KEY, agentId, targetId)}:model:${encodeURIComponent(String(modelId || '').trim() || 'default')}`;
}

export function getChatBackend() {
  const agent = getAgentHostAgent();
  const blocked = (agent === 'claude' || agent === 'antigravity') && isOfficialAgentChatPage();
  return localStorage.getItem(BACKEND_KEY) === 'codex' && !blocked ? 'codex' : 'direct';
}

export function setChatBackend(value: unknown) {
  const backend = value === 'codex' ? 'codex' : 'direct';
  localStorage.setItem(BACKEND_KEY, backend);
  globalThis.dispatchEvent?.(new CustomEvent('getbased:chat-backend-changed', { detail: { backend } }));
  return backend;
}

export function normalizeAgentHostEndpoint(value: string) {
  let url;
  try { url = new URL(String(value || '').trim()); } catch { throw new Error('Enter a valid Agent Host URL.'); }
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]';
  if (url.protocol !== 'http:' || !loopback || url.username || url.password || url.search || url.hash) {
    throw new Error('Agent Host must be an http:// loopback URL.');
  }
  return url.origin;
}

export function getAgentHostEndpoint() {
  try { return normalizeAgentHostEndpoint(localStorage.getItem(ENDPOINT_KEY) || DEFAULT_AGENT_HOST_ENDPOINT); }
  catch { return DEFAULT_AGENT_HOST_ENDPOINT; }
}

export function getAgentHostToken() {
  return getCachedKey(AGENT_HOST_TOKEN_KEY) || '';
}

export function getAgentHostModel() {
  const agent = getAgentHostAgent();
  const target = getAgentHostTarget(agent);
  const scoped = localStorage.getItem(scopedAgentTargetSettingKey(MODEL_KEY, agent, target));
  return (scoped ?? (target === 'local' ? localStorage.getItem(MODEL_KEY) : '') ?? '').trim();
}

export function getAgentHostEffort() {
  const agent = getAgentHostAgent();
  const target = getAgentHostTarget(agent);
  const modelScoped = localStorage.getItem(scopedAgentModelEffortKey(agent, target, getAgentHostModel()));
  if (modelScoped !== null) return modelScoped.trim();
  const scoped = localStorage.getItem(scopedAgentTargetSettingKey(EFFORT_KEY, agent, target));
  return (scoped ?? (target === 'local' ? localStorage.getItem(EFFORT_KEY) : '') ?? '').trim();
}

export function getAgentHostAgent() {
  return normalizeAgentId(localStorage.getItem(AGENT_KEY));
}

export function getAgentHostTarget(agentId = getAgentHostAgent()) {
  return normalizeTargetId(localStorage.getItem(scopedAgentSettingKey(TARGET_KEY, agentId)) || 'local');
}

function persistAgentSelection(settings: Pick<AgentChatSettings, 'agent' | 'target' | 'model' | 'effort'>) {
  const previousAgent = getAgentHostAgent();
  const previousTarget = getAgentHostTarget(previousAgent);
  const previousModel = getAgentHostModel();
  const previousEffort = getAgentHostEffort();
  const nextAgent = settings.agent === undefined ? previousAgent : normalizeAgentId(settings.agent);
  const nextTarget = settings.target === undefined
    ? (nextAgent === previousAgent ? previousTarget : getAgentHostTarget(nextAgent))
    : normalizeTargetId(settings.target);
  if (nextAgent !== previousAgent) {
    const previousModelKey = scopedAgentSettingKey(MODEL_KEY, previousAgent);
    const previousEffortKey = scopedAgentSettingKey(EFFORT_KEY, previousAgent);
    if (localStorage.getItem(previousModelKey) === null) {
      localStorage.setItem(previousModelKey, (localStorage.getItem(MODEL_KEY) || '').trim().slice(0, 160));
    }
    if (localStorage.getItem(previousEffortKey) === null) {
      localStorage.setItem(previousEffortKey, (localStorage.getItem(EFFORT_KEY) || '').trim().slice(0, 40));
    }
  }
  const previousModelEffortKey = scopedAgentModelEffortKey(previousAgent, previousTarget, previousModel);
  if (localStorage.getItem(previousModelEffortKey) === null && previousEffort) {
    localStorage.setItem(previousModelEffortKey, previousEffort.slice(0, 40));
  }
  if (settings.agent !== undefined) localStorage.setItem(AGENT_KEY, nextAgent);
  if (settings.target !== undefined) localStorage.setItem(scopedAgentSettingKey(TARGET_KEY, nextAgent), nextTarget);
  const model = settings.model === undefined
    ? (nextAgent !== previousAgent || nextTarget !== previousTarget
      ? localStorage.getItem(scopedAgentTargetSettingKey(MODEL_KEY, nextAgent, nextTarget)) || '' : null)
    : settings.model.trim().slice(0, 160);
  const targetModel = model === null ? getAgentHostModel() : model;
  const targetModelEffort = localStorage.getItem(scopedAgentModelEffortKey(nextAgent, nextTarget, targetModel));
  const effort = settings.effort === undefined
    ? (nextAgent !== previousAgent || nextTarget !== previousTarget || model !== null
      ? targetModelEffort ?? ((nextAgent !== previousAgent || nextTarget !== previousTarget)
        ? localStorage.getItem(scopedAgentTargetSettingKey(EFFORT_KEY, nextAgent, nextTarget)) || '' : '')
      : null)
    : settings.effort.trim().slice(0, 40);
  if (model !== null) {
    if (nextTarget === 'local') localStorage.setItem(MODEL_KEY, model);
    localStorage.setItem(scopedAgentTargetSettingKey(MODEL_KEY, nextAgent, nextTarget), model);
  }
  if (effort !== null) {
    if (nextTarget === 'local') localStorage.setItem(EFFORT_KEY, effort);
    localStorage.setItem(scopedAgentTargetSettingKey(EFFORT_KEY, nextAgent, nextTarget), effort);
    localStorage.setItem(scopedAgentModelEffortKey(nextAgent, nextTarget, targetModel), effort);
  }
}
/** Synchronous selection-only publication for a validated native command. */
export function saveAgentSelectionSettings(settings: Pick<AgentChatSettings, 'agent' | 'target' | 'model' | 'effort'>) {
  persistAgentSelection(settings);
  globalThis.dispatchEvent?.(new CustomEvent('getbased:agent-host-settings-changed'));
}
export async function saveAgentChatSettings(settings: AgentChatSettings) {
  let changed = false;
  if (settings.endpoint !== undefined) {
    const normalized = normalizeAgentHostEndpoint(settings.endpoint);
    if (localStorage.getItem(ENDPOINT_KEY) !== normalized) {
      localStorage.setItem(ENDPOINT_KEY, normalized);
      changed = true;
    }
  }
  const hasSelection = settings.agent !== undefined || settings.target !== undefined || settings.model !== undefined || settings.effort !== undefined;
  if (hasSelection) {
    persistAgentSelection(settings);
    changed = true;
  }
  if (settings.token !== undefined) {
    const trimmed = settings.token.trim();
    if (trimmed !== getAgentHostToken() || localStorage.getItem(AGENT_HOST_TOKEN_KEY) === null) {
      await encryptedSetCredentialItem(AGENT_HOST_TOKEN_KEY, trimmed);
      changed = true;
    }
  }
  if (changed) globalThis.dispatchEvent?.(new CustomEvent('getbased:agent-host-settings-changed'));
}

export function getAgentModelEffort(model: string, agent = getAgentHostAgent(), target = getAgentHostTarget(agent)) {
  return (localStorage.getItem(scopedAgentModelEffortKey(agent, target, model)) || '').trim().slice(0, 40);
}
/** Read saved choices without temporarily selecting another agent or target. */
export function getSavedAgentSelection(agent: string, target: string) {
  const active = agent === getAgentHostAgent() && target === getAgentHostTarget(agent);
  const model = active ? getAgentHostModel() : (localStorage.getItem(scopedAgentTargetSettingKey(MODEL_KEY, agent, target)) || '').trim();
  const effort = active ? getAgentHostEffort() : (localStorage.getItem(scopedAgentModelEffortKey(agent, target, model))
    ?? localStorage.getItem(scopedAgentTargetSettingKey(EFFORT_KEY, agent, target)) ?? '').trim();
  return { model, effort };
}
/** Non-secret keys written by saveAgentChatSettings when changing recipients. */
export function getAgentConnectionStorageKeys(agent: string, target: string, model: string) {
  const previous = getAgentHostAgent(), previousTarget = getAgentHostTarget(previous);
  return [...new Set([AGENT_KEY, scopedAgentSettingKey(TARGET_KEY, agent), MODEL_KEY, EFFORT_KEY,
    scopedAgentSettingKey(MODEL_KEY, previous), scopedAgentSettingKey(EFFORT_KEY, previous),
    scopedAgentModelEffortKey(previous, previousTarget, getAgentHostModel()),
    scopedAgentTargetSettingKey(MODEL_KEY, agent, target), scopedAgentTargetSettingKey(EFFORT_KEY, agent, target),
    scopedAgentModelEffortKey(agent, target, model)])];
}
/** Exact non-secret selection keys touched by a model/effort command. */
export function getAgentSelectionStorageKeys(model: string) {
  const agent = getAgentHostAgent(), target = getAgentHostTarget(agent);
  return [...new Set([
    ...(target === 'local' ? [MODEL_KEY, EFFORT_KEY] : []),
    scopedAgentTargetSettingKey(MODEL_KEY, agent, target), scopedAgentTargetSettingKey(EFFORT_KEY, agent, target),
    scopedAgentModelEffortKey(agent, target, getAgentHostModel()), scopedAgentModelEffortKey(agent, target, model),
  ])];
}

export function hasAgentChatConnection() {
  return Boolean(getAgentHostToken());
}

/**
 * Discover the loopback endpoint named by the saved CLI-issued chat credential.
 */
export async function discoverLoopbackAgentHosts(options: AgentDiscoveryOptions = {}) {
  const runtime = await import('./agent-host-discovery.js');
  return runtime.discoverLoopbackAgentHostsRuntime({
    ...options, pairingCode: getCachedKey(COMPANION_PAIRING_KEY) || '', savedEndpoint: getAgentHostEndpoint(), normalizeEndpoint: normalizeAgentHostEndpoint,
  });
}

export async function pairLocalCompanion(raw: string) {
  const code = raw.trim();
  const runtime = await import('./agent-host-discovery.js');
  const endpoint = runtime.companionPairingEndpoint(code);
  if (!endpoint) throw new Error('Enter the chat pairing code printed by this computer’s Companion.');
  const agents = await runtime.discoverLoopbackAgentHostsRuntime({pairingCode:code, savedEndpoint:endpoint, normalizeEndpoint:normalizeAgentHostEndpoint});
  if (!agents.length) throw new Error('The running Companion could not verify this pairing code.');
  await encryptedSetCredentialItem(COMPANION_PAIRING_KEY, code);
  await saveAgentChatSettings({endpoint,token:''});
}

export async function discoverLocalChatAgents(options: AgentDiscoveryOptions & {refresh?: boolean | undefined} = {}) {
  return discoverLoopbackAgentHosts(options);
}

export async function connectDetectedAgent(agentId = getAgentHostAgent(), options: AgentConnectionOptions = {}) {
  const current = () => options.isCurrent?.() !== false;
  const assertCurrent = () => { if (!current()) throw new Error('CLI connection request was superseded.'); };
  assertCurrent();
  const runtime = await import('./agent-host-discovery.js');
  assertCurrent();
  const requiredEndpoint = options.requiredEndpoint ? normalizeAgentHostEndpoint(options.requiredEndpoint) : '';
  const permittedEndpoint = (endpoint: string) => !requiredEndpoint || normalizeAgentHostEndpoint(endpoint) === requiredEndpoint;
  const onConnected = options.persistConnection === false ? async () => {} : saveAgentChatSettings;
  const requiredCapabilities = runtime.normalizeRequiredCapabilities(options.requiredCapabilities);
  let agents: DiscoveredAgent[] = [];
  try {
    agents = await discoverLocalChatAgents({ ...options, requiredAgentId: agentId });
  } catch { /* use a saved local host or direct companion scan below */ }
  const candidates = agents.filter(agent => agent.id === agentId && agent.compatible && agent.status !== 'login_required' && permittedEndpoint(agent.endpoint));
  let lastError: unknown = null;
  for (const candidate of candidates) {
    assertCurrent();
    try {
      return await runtime.connectAgentHostCandidate({
        candidate, requiredCapabilities, requiredTextFeatureTarget: options.requiredTextFeatureTarget, signal: options.signal,
        requiredToolContractVersion: options.requiredToolContractVersion,
        attempts: candidate.status === 'starting' ? 12 : 1,
        normalizeEndpoint: normalizeAgentHostEndpoint,
        onConnected,isCurrent:options.isCurrent,
      });
    } catch (error) { assertCurrent(); lastError = error; }
  }
  // A dev server can keep advertising an older child process while a newer
  // standalone companion is already available on the next bounded port.
  assertCurrent();
  const recovered = await discoverLoopbackAgentHosts({ signal: options.signal, requiredTextFeatureTarget: options.requiredTextFeatureTarget, requiredAgentId: agentId,
    requiredToolContractVersion: options.requiredToolContractVersion });
  assertCurrent();
  for (const candidate of recovered.filter(agent => agent.id === agentId && agent.compatible && agent.status !== 'login_required' && permittedEndpoint(agent.endpoint))) {
    assertCurrent();
    if (candidates.some(existing => existing.endpoint === candidate.endpoint && existing.token === candidate.token)) continue;
    try {
      return await runtime.connectAgentHostCandidate({
        candidate, requiredCapabilities, requiredTextFeatureTarget: options.requiredTextFeatureTarget, signal: options.signal, attempts: 1,
        requiredToolContractVersion: options.requiredToolContractVersion,
        normalizeEndpoint: normalizeAgentHostEndpoint,
        onConnected,isCurrent:options.isCurrent,
      });
    } catch (error) { assertCurrent(); lastError = error; }
  }
  const installed = [...agents, ...recovered].find(agent => agent.id === agentId);
  if (installed?.status === 'login_required') throw new Error(installed.message || `${installed.name || agentId} requires sign-in.`);
  if (!candidates.length && !recovered.length) throw new Error(`${installed?.name || agentId} was not detected on this computer.`);
  throw lastError instanceof Error ? lastError : new Error(`${installed?.name || agentId} connection is unavailable.`);
}

/**
 * Backwards-compatible name while the surrounding chat modules are renamed.
 */
export function connectDetectedCodex(options: AgentConnectionOptions = {}) {
  return connectDetectedAgent(getAgentHostAgent(), options);
}
