// Routes non-chat text features through the selected assistant, including CLI subscriptions.

import { callClaudeAPI, getActiveModelDisplay, getActiveModelId, getAIProvider, hasAIProvider, isAIPaused, supportsVision } from './api.js';
import { getAssistantExecutionRoute } from './ai-execution-routing.js';
import { getAgentHostEffort, getAgentHostEndpoint } from './agent-chat-settings.js';
import { state } from './state.js';

import type { AIProviderRequestOptions } from './api.js';
export interface AssistantFeatureRequestOptions extends AIProviderRequestOptions {
  jsonSchema?: Record<string, unknown> | undefined;
}

export function hasAssistantFeatureProvider() {
  if (isAIPaused()) return false;
  const route = getAssistantExecutionRoute();
  return route.adapter === 'codex' ? route.provider !== 'antigravity' && route.available : hasAIProvider();
}

export function assistantFeatureSupports(modality: 'text' | 'image') {
  if (isAIPaused()) return false;
  const route = getAssistantExecutionRoute();
  if (route.adapter !== 'codex') return hasAIProvider() && (modality === 'text' || supportsVision());
  return route.provider !== 'antigravity' && route.available && (modality === 'text' || route.inputModalities?.includes(modality));
}

export function getAssistantFeatureIdentity() {
  const route = getAssistantExecutionRoute();
  if (route.adapter === 'codex') {
    return {
      provider: 'codex-agent', modelId: route.model || 'cli-default',
      modelDisplay: route.modelDisplay || route.model || 'CLI default', providerDisplay: route.providerDisplay,
      agentId: route.provider,
      subscription: true,
    };
  }
  const provider = getAIProvider();
  return {
    provider, modelId: getActiveModelId(provider), modelDisplay: getActiveModelDisplay(provider),
    providerDisplay: provider, subscription: false,
  };
}

export async function callAssistantFeatureAI(options: AssistantFeatureRequestOptions, provider?: string) {
  if (isAIPaused()) throw new Error('AI features are paused.');
  const route = getAssistantExecutionRoute();
  if (route.adapter !== 'codex') return callClaudeAPI(options, provider);
  if (route.provider === 'antigravity') throw new Error('Antigravity supports interactive chat only. Choose another provider for background features.');
  if (!route.available) throw new Error('The selected CLI agent is not connected.');
  const profileId = state.currentProfile;
  const endpoint = getAgentHostEndpoint();
  const requestCurrent = () => {
    const latest = getAssistantExecutionRoute();
    return options.requestCurrent?.() !== false && state.currentProfile === profileId && getAgentHostEndpoint() === endpoint
      && latest.adapter === 'codex' && latest.provider === route.provider && latest.target === route.target && latest.model === route.model;
  };
  const { callCodexFeature, prepareCodexFeatureRequest } = await import('./agent-feature-inference.js');
  const { prompt, files } = prepareCodexFeatureRequest(options.messages, route.inputModalities);
  if (!requestCurrent()) throw new Error('The AI request recipient or owner changed.');
  return callCodexFeature({
    files,
    prompt,
    instructions: String(options.system || '').trim() || undefined,
    model: route.model,
    effort: options.reasoningEffort ?? getAgentHostEffort(),
    outputSchema: options.jsonSchema,
    signal: options.signal,
    onStream: options.onStream,
    consentKind: options.consentKind || 'text',
    requestCurrent,
  });
}
