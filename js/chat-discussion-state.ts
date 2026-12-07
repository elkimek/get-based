// chat-discussion-state.js — multi-persona discussion state helpers

import { state } from './state.js';
import { CHAT_PERSONALITIES } from './constants.js';
import { getCustomPersonalities } from './chat-personalities.js';
import { saveChatThreadIndex } from './chat-threads.js';
import type { ChatThread } from '../types/chat-data.js';

interface DiscussionMessageReader { role?: unknown; personalityName?: unknown; personalityIcon?: unknown; discussion?: unknown; joined?: unknown }
interface CollectedDiscussionPersona { id: string; name: unknown; icon: unknown }
interface TransientDiscussionReader { _discussionPersonas?: unknown; _discussionOriginalPersonality?: unknown }
export type DiscussionThreadReader = { [Field in keyof ChatThread]: Field extends 'discussionPersonas' | 'discussionPendingPersonas' | 'discussionOriginalPersonality' | 'discussionEnded' ? unknown : ChatThread[Field] };
export interface CurrentDiscussionState { personas: unknown; originalPersonality: unknown }

export function getThreadPersonaCount() {
  const names = new Set<unknown>();
  for (const m of state.chatHistory as DiscussionMessageReader[]) {
    if (m.role === 'assistant' && m.personalityName) names.add(m.personalityName);
  }
  return names.size;
}

export function collectDiscussionPersonas() {
  // Only fall back to history when this thread actually ran a discussion;
  // switching personas mid-thread in ordinary chat must not hijack future turns.
  const history = state.chatHistory as DiscussionMessageReader[];
  if (!history.some(m => m.discussion || m.joined)) return [];
  // Walk history backwards to find the 2 most recently active personas.
  const seenIds = new Set<string>();
  const personas: CollectedDiscussionPersona[] = [];
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i]!;
    if (m.role !== 'assistant' || !m.personalityName) continue;

    let pid: string | null = null;
    const builtIn = CHAT_PERSONALITIES.find(p => p.name === m.personalityName);
    if (builtIn) {
      pid = builtIn.id;
    } else {
      const cp = getCustomPersonalities().find(p => p.name === m.personalityName);
      if (cp) pid = cp.id;
    }

    if (pid && !seenIds.has(pid)) {
      seenIds.add(pid);
      personas.unshift({ id: pid, name: m.personalityName, icon: m.personalityIcon });
      if (personas.length === 2) break;
    }
  }
  return personas;
}

export function getCurrentThread(): DiscussionThreadReader | null {
  return state.chatThreads.find(t => t.id === state.currentThreadId) || null;
}

export function clearCurrentDiscussionThreadState({ clearThread = false, markEnded = false, persist = true }: { clearThread?: unknown; markEnded?: unknown; persist?: boolean } = {}) {
  const thread = getCurrentThread();
  if (!thread || (!clearThread && !markEnded)) return;

  delete thread.discussionPersonas;
  delete thread.discussionOriginalPersonality;
  delete thread.discussionPendingPersonas;
  if (markEnded) thread.discussionEnded = true;
  else delete thread.discussionEnded;
  if (persist) saveChatThreadIndex();
}

export function reopenCurrentDiscussionThread() {
  const thread = getCurrentThread();
  if (!thread?.discussionEnded) return thread;
  delete thread.discussionEnded;
  saveChatThreadIndex();
  return thread;
}

export function getCurrentDiscussionState({ allowHistoryFallback = true }: { allowHistoryFallback?: unknown } = {}): CurrentDiscussionState | null {
  const thread = getCurrentThread();
  if (thread?.discussionEnded) return null;

  if (Array.isArray((state as TransientDiscussionReader)._discussionPersonas) && ((state as TransientDiscussionReader)._discussionPersonas as { length: number }).length >= 2) {
    return {
      personas: (state as TransientDiscussionReader)._discussionPersonas,
      originalPersonality: (state as TransientDiscussionReader)._discussionOriginalPersonality || thread?.discussionOriginalPersonality || state.currentChatPersonality,
    };
  }

  if (Array.isArray(thread?.discussionPersonas) && thread.discussionPersonas.length >= 2) {
    return {
      personas: thread.discussionPersonas,
      originalPersonality: thread.discussionOriginalPersonality || state.currentChatPersonality,
    };
  }

  if (allowHistoryFallback) {
    const personas = collectDiscussionPersonas();
    if (personas.length >= 2) {
      return {
        personas,
        originalPersonality: thread?.discussionOriginalPersonality || state.currentChatPersonality,
      };
    }
  }

  return null;
}
