import { AGENT_DATA_LABELS } from './agent-data-contract.js';
import { AGENT_CONTEXT_CARD_LABELS, AGENT_TOOL_ACTIVITY_LABELS as LABELS } from './agent-tool-contract.js';
export interface ChatToolActivity { id: string; tool: string; card?: string; resource?: string; status: 'running' | 'completed' | 'failed' | 'interrupted' }
export const MAX_CHAT_TOOL_ACTIVITY = 48;
export function normalizeChatToolActivity(value: unknown, live = false): ChatToolActivity[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.slice(0, MAX_CHAT_TOOL_ACTIVITY).flatMap(raw => {
    if (!raw || typeof raw !== 'object') return [];
    const r = raw as Record<string, unknown>;
    if (typeof r.id !== 'string' || !/^(?:[1-9]|[1-3][0-9]|4[0-8])$/.test(r.id) || seen.has(r.id)
      || typeof r.tool !== 'string' || !Object.hasOwn(LABELS, r.tool) || !['running','completed','failed','interrupted'].includes(String(r.status))) return [];
    seen.add(r.id);
    return [{ id: r.id, tool: r.tool, status: r.status === 'running' && !live ? 'interrupted' : r.status as ChatToolActivity['status'],
      ...(typeof r.card === 'string' && Object.hasOwn(AGENT_CONTEXT_CARD_LABELS, r.card) ? { card: r.card } : {}),
      ...(typeof r.resource === 'string' && Object.hasOwn(AGENT_DATA_LABELS, r.resource) ? { resource: r.resource } : {}) }];
  });
}
export function chatToolActivityLabel(activity: ChatToolActivity): string {
  const card = activity.card && AGENT_CONTEXT_CARD_LABELS[activity.card as keyof typeof AGENT_CONTEXT_CARD_LABELS];
  if (card && activity.tool === 'getbased_read_context_card') return `Read ${card}`;
  if (card && activity.tool === 'getbased_draft_context') return `Prepare ${card} review`;
  const resource = activity.resource && AGENT_DATA_LABELS[activity.resource as keyof typeof AGENT_DATA_LABELS];
  if (resource && activity.tool === 'getbased_read_data') return `Read ${resource}`;
  if (resource && activity.tool === 'getbased_draft_data') return `Prepare ${resource} review`;
  return LABELS[activity.tool] || 'App tool';
}
