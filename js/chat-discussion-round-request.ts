import { callDirectChatWithTools } from './direct-chat-tools.js';
// chat-discussion-round-request.js - API request helpers for discussion rounds

import { CHAT_SYSTEM_PROMPT } from './chat-system-prompt.js';
import { trackUsage } from './schema.js';
import {
  getAIProvider, getActiveModelId, getActiveModelDisplay, supportsAutoWebSearch, supportsWebSearch,
  isPpqPrivateModeActive, isRoutstrPrivateModeActive, isVeniceE2EEActive,
} from './api.js';
import { injectLensChunks } from './lab-context-output.js';
import { canQueryLens, queryLensMulti } from './lens.js';
import { getActivePersonality, getCustomPersonality } from './chat-personalities.js';
import {
  attachLensSources, buildChatLabContext, buildChatSystemPrompt, buildMultiPersonaInstruction,
  buildPersonalityPrompt, buildTaggedChatMessages, buildWebSearchHint,
} from './chat-prompt-context.js';
import { getChatWebSearchEnabled } from './chat-panel.js';
import { getDirectChatReasoningEffort } from './chat-model-preferences.js';
import { getAssistantExecutionRoute } from './ai-execution-routing.js';
import { isPersonalAgentTarget } from './agent-chat-context.js';
import { callCodexAgent } from './agent-chat-backend.js';
import {
  CHAT_RESPONSE_MAX_TOKENS,
} from './chat-continuation.js';
import { getAgentModelDisplay, getCachedAgentModelCatalog } from './agent-model-catalog.js';
import { mergeAgentContextReceipts } from './agent-tool-runtime.js';

import type { PromptHistoryMessage, SerializedLensSources } from './chat-prompt-context.js';
import type { DiscussionUsageReader } from './chat-discussion-round-view.js';

export type DiscussionRoundRequest = Awaited<ReturnType<typeof buildDiscussionRoundRequest>>;
export type DiscussionRoundAssistantResult = Awaited<ReturnType<typeof callDiscussionRoundAssistant>>;
interface RoundRequestInput { msgText: unknown; roundHistory: readonly PromptHistoryMessage[]; signal?: AbortSignal | undefined; personalityId?: string }
interface RoundAssistantInput {
  request: DiscussionRoundRequest;
  thread?: {
    agentThreadId?: unknown;
    agentPersonaId?: unknown;
    chatBackend?: unknown;
    agentModel?: unknown;
    agentProvider?: unknown;
    agentTarget?: unknown;
    personality?: unknown;
    discussionPersonas?: unknown;
  } | null | undefined;
  profileId: string;
  signal?: AbortSignal | undefined;
  onToolActivity?: Parameters<typeof callCodexAgent>[0]['onToolActivity'];
  onStream?: Parameters<typeof callCodexAgent>[0]['onStream'];
}
export interface DiscussionAssistantMessage extends Partial<SerializedLensSources> {
  role: 'assistant'; discussion: true; content: unknown; context: DiscussionRoundRequest['context'];
  personalityName: DiscussionRoundRequest['personality']['name']; personalityIcon: DiscussionRoundRequest['personality']['icon'];
  provider: DiscussionRoundRequest['provider']; agentId: string; modelId: unknown; modelDisplay: unknown;
  truncated?: boolean; finishReason?: unknown; webSearch?: boolean; webSources?: unknown; agentDrafts?: unknown;
  e2ee?: boolean; attestation?: unknown; stopped?: boolean;
  usage?: { inputTokens: unknown; outputTokens: unknown };
}
interface AssistantMessageInput {
  fullText: unknown; request: DiscussionRoundRequest; aiResult: unknown; responseTruncated: unknown; attestation: unknown;
}
type RoundAIResultReader = { finishReason?: unknown; drafts?: unknown; webCitations?: unknown };

export async function buildDiscussionRoundRequest({ msgText, roundHistory, signal, personalityId }: RoundRequestInput) {
  signal?.throwIfAborted();
  // Capture the accepted prompt and selection before asynchronous knowledge
  // lookup. Changing the current persona/model must not rewrite this turn.
  const personality = { ...(personalityId === undefined ? getActivePersonality() : getActivePersonality(personalityId)) };
  const custom = personalityId === undefined ? getCustomPersonality() : getCustomPersonality(personalityId);
  const personalityPrompt = buildPersonalityPrompt(personality, custom);
  const multiPersonaInstruction = buildMultiPersonaInstruction(roundHistory, personality.name);
  const route = getAssistantExecutionRoute();
  const useCodexAgent = route.adapter === 'codex';
  const agentId = useCodexAgent ? route.provider : '';
  const target = useCodexAgent ? route.target : 'local';
  const directProvider = getAIProvider();
  const provider = useCodexAgent
    ? (isPersonalAgentTarget(target) ? 'personal-agent-gateway' : 'codex-agent')
    : directProvider;
  const modelId = useCodexAgent ? (route.model || agentId || 'cli-default') : (getActiveModelId as (provider: Parameters<typeof getActiveModelId>[0]) => unknown)(provider);
  const modelDisplay = useCodexAgent
    ? (route.modelDisplay || route.providerDisplay || 'CLI agent')
    : (getActiveModelDisplay as (provider: Parameters<typeof getActiveModelDisplay>[0]) => unknown)(provider);
  const reasoningEffort = useCodexAgent ? '' : getDirectChatReasoningEffort(provider, modelId);
  const e2ee = !useCodexAgent && ((provider === 'venice' && isVeniceE2EEActive())
    || (provider === 'ppq' && isPpqPrivateModeActive())
    || (provider === 'routstr' && isRoutstrPrivateModeActive()));
  const webSearchSupported = !useCodexAgent && supportsWebSearch(provider, String(modelId || ''));
  const webSearch = getChatWebSearchEnabled() && webSearchSupported;

  const apiMessages = buildTaggedChatMessages(roundHistory, personality.name);
  let labContext = buildChatLabContext(msgText);
  let lensResult: Awaited<ReturnType<typeof queryLensMulti>> = null;
  if (canQueryLens()) {
    lensResult = await queryLensMulti(msgText, { signal });
    signal?.throwIfAborted();
    if (lensResult) labContext = injectLensChunks(labContext, lensResult);
  }

  const webHint = buildWebSearchHint({
    isE2EE: e2ee,
    webSearchEnabled: webSearch,
    webSearchSupported,
  });
  const systemPrompt = buildChatSystemPrompt({
    basePrompt: CHAT_SYSTEM_PROMPT,
    labContext,
    personalityPrompt,
    multiPersonaInstruction,
    webHint,
  });
  const { getContextSummary } = await import('./chat-context-summary.js');
  signal?.throwIfAborted();
  return {
    apiMessages,
    agentId,
    agentInstructions: `${CHAT_SYSTEM_PROMPT}${personalityPrompt}${multiPersonaInstruction}`,
    context: getContextSummary(labContext),
    e2ee,
    labContext,
    lensResult,
    modelDisplay,
    modelId,
    personality,
    personalityId: personalityId ?? '',
    provider,
    reasoningEffort,
    systemPrompt,
    target,
    useCodexAgent,
    webSearch,
    msgText,
  };
}

export async function callDiscussionRoundAssistant({ request, thread, profileId, signal, onStream, onToolActivity }: RoundAssistantInput) {
  signal?.throwIfAborted();
  if (!request.useCodexAgent) {
    const result = await (callDirectChatWithTools as (options: Omit<Parameters<typeof callDirectChatWithTools>[0], 'messages'> & { messages: DiscussionRoundRequest['apiMessages'] }) => ReturnType<typeof callDirectChatWithTools>)({
      prompt: typeof request.msgText === 'string' ? request.msgText : '', labContext: request.labContext, profileId,
      system: request.systemPrompt,
      messages: request.apiMessages,
      maxTokens: CHAT_RESPONSE_MAX_TOKENS,
      signal,
      onStream, onToolActivity,
      webSearch: request.webSearch,
      provider: request.provider,
      modelOverride: request.modelId,
      reasoningEffort: request.reasoningEffort,
    });
    signal?.throwIfAborted();
    if (thread) {
      thread.chatBackend = 'direct';
      delete thread.agentPersonaId;
    }
    request.context = mergeAgentContextReceipts(result.toolCalls, request.context);
    const webCitations = 'webCitations' in result && Array.isArray(result.webCitations) ? result.webCitations : [];
    const webSearchExecuted = 'webSearchExecuted' in result && result.webSearchExecuted === true;
    request.webSearch = webCitations.length > 0 || (webSearchExecuted && !supportsAutoWebSearch(request.provider, String(request.modelId || '')));
    return result;
  }

  const currentRoute = getAssistantExecutionRoute();
  if (currentRoute.adapter !== 'codex'
    || currentRoute.provider !== request.agentId
    || currentRoute.target !== request.target
    || (currentRoute.model || currentRoute.provider || 'cli-default') !== request.modelId) {
    throw new Error('The CLI agent selection changed. Retry the discussion with the selected agent.');
  }

  const requestedPersona = String(request.personalityId || request.personality.name || '');
  const ownerPersona = typeof thread?.agentPersonaId === 'string' && thread.agentPersonaId
    ? thread.agentPersonaId
    : '';
  const isDiscussion = Boolean(
    (Array.isArray(thread?.discussionPersonas) && thread.discussionPersonas.length >= 2)
    || request.personalityId,
  );
  const samePersona = ownerPersona
    ? ownerPersona === requestedPersona
    : !isDiscussion;
  const resumeAgentThread = thread?.chatBackend === 'codex'
    && Boolean(currentRoute.model)
    && thread.agentModel === currentRoute.model
    && thread.agentProvider === currentRoute.provider
    && thread.agentTarget === currentRoute.target
    && samePersona
    ? thread.agentThreadId : undefined;

  const result = await (callCodexAgent as (options: Omit<Parameters<typeof callCodexAgent>[0], 'prompt' | 'threadId' | 'history'> & { prompt: unknown; threadId: unknown; history: Array<{ role: unknown; content: unknown }> }) => ReturnType<typeof callCodexAgent>)({
    prompt: request.msgText || 'Continue the discussion.',
    instructions: request.agentInstructions,
    labContext: request.labContext,
    profileId,
    target: request.target,
    threadId: resumeAgentThread,
    history: request.apiMessages.slice(0, -1)
      .filter(message => typeof message.content === 'string')
      .map(message => ({ role: message.role, content: message.content })),
    signal,
    onStream, onToolActivity,
  });
  signal?.throwIfAborted();
  if (thread) {
    thread.agentThreadId = result.threadId;
    thread.chatBackend = 'codex';
    thread.agentModel = result.model;
    thread.agentProvider = request.agentId;
    thread.agentTarget = request.target;
    if (requestedPersona) thread.agentPersonaId = requestedPersona;
    else delete thread.agentPersonaId;
  }
  if (result.model) {
    request.modelId = result.model;
    request.modelDisplay = getAgentModelDisplay(
      result.model,
      getCachedAgentModelCatalog(request.agentId, request.target),
    );
  }
  request.context = mergeAgentContextReceipts(result.toolCalls, request.context);
  request.webSearch = Array.isArray(result.webSearches) && result.webSearches.length > 0;
  return result;
}

export function buildDiscussionAssistantMessage({
  fullText, request, aiResult, responseTruncated, attestation,
}: AssistantMessageInput) {
  const assistantMsg: DiscussionAssistantMessage = {
    role: 'assistant',
    discussion: true,
    content: fullText,
    context: request.context,
    personalityName: request.personality.name,
    personalityIcon: request.personality.icon,
    provider: request.provider,
    agentId: request.agentId || '',
    modelId: request.modelId,
    modelDisplay: request.modelDisplay,
  };
  if (responseTruncated) {
    assistantMsg.truncated = true;
    assistantMsg.finishReason = (aiResult as RoundAIResultReader).finishReason || 'length';
  }
  const webCitations = Array.isArray((aiResult as RoundAIResultReader).webCitations)
    ? (aiResult as RoundAIResultReader).webCitations as unknown[]
    : [];
  if (webCitations.length) assistantMsg.webSources = webCitations;
  if (request.webSearch || webCitations.length) assistantMsg.webSearch = true;
  if (Array.isArray((aiResult as RoundAIResultReader).drafts) && ((aiResult as RoundAIResultReader).drafts as { length: unknown }).length) {
    assistantMsg.agentDrafts = (aiResult as RoundAIResultReader).drafts;
  }
  if (request.e2ee) {
    assistantMsg.e2ee = true;
    assistantMsg.attestation = attestation || null;
  }
  attachLensSources(assistantMsg, request.lensResult);
  return assistantMsg;
}

export function trackDiscussionUsage(request: Pick<DiscussionRoundRequest, 'useCodexAgent' | 'provider' | 'modelId'>, usage: DiscussionUsageReader | null | undefined) {
  if (request.useCodexAgent || !usage || !(usage.inputTokens || usage.outputTokens)) return;
  (trackUsage as (provider: Parameters<typeof trackUsage>[0], modelId: unknown, inputTokens: unknown, outputTokens: unknown) => ReturnType<typeof trackUsage>)(request.provider, request.modelId, usage.inputTokens, usage.outputTokens);
}
