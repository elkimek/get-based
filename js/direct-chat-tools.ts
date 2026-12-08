import { captureChatTurnScope } from './chat-turn-scope.js';
import { captureChatTurnFailure, projectChatTurnReviews } from './chat-turn-recovery.js';
import type { ChatToolActivity } from '../shared/chat-tool-activity.js';
import { captureChatControlAuthorization, CHAT_CONTROLS_OFF_INSTRUCTIONS, CHAT_CONTROLS_NOTICE } from './chat-control-settings.js';
// Direct providers share the browser's semantic tool runtime and approval cards.
import { callClaudeAPI, getAIProvider, getActiveModelId, getVeniceE2EE, isE2EEModel,
  getVeniceKey, getOpenRouterKey, getPpqKey, getRoutstrKey, getRoutstrNodeUrl,
  getCustomApiUrl, getCustomApiKey, getOllamaConfig } from './api.js';
import { createAgentToolRuntime } from './agent-tool-runtime.js';
import { createBrowserAgentToolDependencies, canDiscloseAgentDraftReview } from './agent-tool-bindings.js';
import type { BrowserKnowledgeSearchOptions } from './agent-tool-bindings.js';
import { buildAgentDraftReviewContext } from './agent-chat-context.js';
import { CHAT_TOOL_INSTRUCTIONS, requestsChatProposal } from '../shared/chat-tool-instructions.js';
import { runChatToolLoop } from './chat-tool-loop.js';
import type { ToolCompletion } from './chat-tool-loop.js';
import type { ProviderRequestOptions } from './api-openai-compatible.js';

export interface DirectChatToolOptions extends ProviderRequestOptions, Pick<BrowserKnowledgeSearchOptions, 'onKnowledgeResult'> {
  onToolActivity?: ((activity: ChatToolActivity) => void) | undefined;
  provider: string; prompt: string; labContext: string; profileId: string;
  isCurrent?: () => boolean;
}
/** Compared only in memory; credentials never enter a tool, prompt or persisted receipt. */
function recipientIdentity(provider: string) {
  if (provider === 'ollama') return JSON.stringify(getOllamaConfig());
  if (provider === 'venice') return JSON.stringify([getVeniceKey(), getVeniceE2EE()]);
  if (provider === 'openrouter') return getOpenRouterKey();
  if (provider === 'ppq') return getPpqKey();
  if (provider === 'routstr') return JSON.stringify([getRoutstrNodeUrl(), getRoutstrKey()]);
  if (provider === 'custom') return JSON.stringify([getCustomApiUrl(), getCustomApiKey()]);
  return '';
}

const HEALTH_CONTEXT_MARKER = '\n\n## Current User Health and Lab Context\n';

/** Place static tool instructions before dynamic health context so provider prefix caches hit across turns. */
export function assembleDirectChatSystemPrompt(baseSystem: string, toolInstructions: string, reviewContext: string): string {
  const markerIndex = baseSystem.indexOf(HEALTH_CONTEXT_MARKER);
  if (markerIndex >= 0) {
    return `${baseSystem.slice(0, markerIndex)}\n\n${toolInstructions}${baseSystem.slice(markerIndex)}${reviewContext}`;
  }
  return `${baseSystem}\n\n${toolInstructions}${reviewContext}`;
}

export async function callDirectChatWithTools(options: DirectChatToolOptions) {
  const { provider, prompt, labContext, profileId, isCurrent: ownerCurrent, onKnowledgeResult, onToolActivity: _activity, ...request } = options;
  const model = String(options.modelOverride || getActiveModelId(provider));
  const selectedModel = getActiveModelId(provider), recipient = recipientIdentity(provider);
  const { history, current } = captureChatTurnScope(profileId, () => getAIProvider() === provider && getActiveModelId(provider) === selectedModel && recipientIdentity(provider) === recipient && (!ownerCurrent || ownerCurrent()));
  const authorization = captureChatControlAuthorization();
  const reviewRequested = requestsChatProposal(prompt);
  if (reviewRequested && !authorization.current()) return { text: CHAT_CONTROLS_NOTICE, drafts: [], toolCalls: [], usage: { inputTokens: 0, outputTokens: 0 }, truncated: false, finishReason: 'stop' };
  const isHumanUser = (item: typeof history[number]) =>
    item.role === 'user' && !item.auto && !item.hidden && !item.discussionPersonaId && typeof item.content === 'string' && item.content.trim().length > 0;
  const humanUserMessages = history.filter(isHumanUser).map(item => String(item.content));
  const recentUserMessages = humanUserMessages.slice(-2);
  let interviewStartHistoryIdx = -1;
  for (let idx = history.length - 1; idx >= 0; idx -= 1) {
    const item = history[idx]!;
    if (isHumanUser(item) && /\binterview me\b/i.test(String(item.content)) && /\b(?:health )?context\b/i.test(String(item.content))) {
      interviewStartHistoryIdx = idx;
      break;
    }
  }
  const interviewTail = interviewStartHistoryIdx >= 0 ? history.slice(interviewStartHistoryIdx) : [];
  const interviewAlreadyDrafted = interviewTail.some(item => Array.isArray(item.agentDrafts) && item.agentDrafts.length > 0);
  const interviewHumanTurns = interviewAlreadyDrafted ? [] : interviewTail.filter(isHumanUser).map(item => String(item.content));
  const interviewUserMessages = interviewHumanTurns.length > 0 && interviewHumanTurns.length <= 8
    ? interviewHumanTurns
    : undefined;
  const runtime = createAgentToolRuntime({ userMessage: prompt, recentUserMessages, interviewUserMessages,
    readContext: () => ({ context: labContext, profileId }),
    ...createBrowserAgentToolDependencies(profileId, { signal: options.signal, isCurrent: current, onKnowledgeResult }),
    canUseTools: authorization.current, createId: authorization.createId, onToolActivity: options.onToolActivity,
  });
  try {
    const result = await runChatToolLoop({ ...request, tools: runtime.tools.map(tool => ({ type: 'function', function: {
      name: tool.name, description: tool.description, parameters: tool.inputSchema,
    } })),
      system: assembleDirectChatSystemPrompt(
        String(options.system || ''),
        authorization.current() ? CHAT_TOOL_INSTRUCTIONS : CHAT_CONTROLS_OFF_INSTRUCTIONS,
        authorization.current() ? buildAgentDraftReviewContext(history, canDiscloseAgentDraftReview) : '',
      ),
      // Venice's encrypted route carries actions inside encrypted message content.
      protocol: provider === 'venice' && (getVeniceE2EE() || isE2EEModel(model)) ? 'structured' : 'native',
      modelCacheKey: provider && model ? `${provider}\u0000${model}` : '',
      canRepair: authorization.current,
      reviewRequested,
      getPreparedReviews: () => authorization.current() ? projectChatTurnReviews(runtime, profileId).outcome.reviews : [],
      isCurrent: current, execute: call => runtime.execute(call),
      complete: async round => {
        const response: unknown = await callClaudeAPI({ ...round, requestCurrent: current, modelOverride: model }, provider);
        if (!response || typeof response !== 'object' || !('text' in response) || typeof response.text !== 'string') throw new Error('The provider returned an invalid chat response.');
        return response as ToolCompletion;
      },
    });
    const reviews = projectChatTurnReviews(runtime, profileId);
    return { ...result, drafts: reviews.agentDrafts, turnOutcome: reviews.outcome };
  } catch (error) { throw captureChatTurnFailure(error, runtime, profileId, current, options.signal); }
}
