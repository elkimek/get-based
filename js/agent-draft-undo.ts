// Private, process-local Undo proofs for applied chat health/context proposals.
// Never serialized into chat storage so imported or reloaded transcripts cannot forge Undo authority.
import type { AgentContextCard } from '../shared/agent-tool-contract.js';
import { isChatControlEnabled } from './chat-control-settings.js';
import { state } from './state.js';

export type UndoableDataResource = 'profileNotes' | 'datedNotes' | 'nutritionTargets' | 'supplements' | 'profile';

export type AgentDraftUndoReceipt =
  | {
      kind: 'context';
      profileId: string;
      draftId: string;
      card: AgentContextCard;
      before: unknown;
      after: unknown;
    }
  | {
      kind: 'data';
      profileId: string;
      draftId: string;
      resource: UndoableDataResource;
      recordId: string;
      nextRecordId: string;
      updatedFields?: string[];
      before: unknown;
      after: unknown;
    };

const MAX_UNDO_RECEIPTS = 64;
const receipts = new Map<string, AgentDraftUndoReceipt>();

function receiptKey(profileId: string, draftId: string): string {
  return `${profileId}\u0000${draftId}`;
}

export function recordAgentDraftUndoReceipt(receipt: AgentDraftUndoReceipt): void {
  if (!receipt.profileId || !receipt.draftId) return;
  const key = receiptKey(receipt.profileId, receipt.draftId);
  receipts.delete(key);
  if (receipts.size >= MAX_UNDO_RECEIPTS) {
    const oldest = receipts.keys().next().value;
    if (oldest !== undefined) receipts.delete(oldest);
  }
  receipts.set(key, structuredClone(receipt));
}

export function getAgentDraftUndoReceipt(profileId: unknown, draftId: unknown): AgentDraftUndoReceipt | null {
  if (typeof profileId !== 'string' || !profileId || typeof draftId !== 'string' || !draftId) return null;
  if (!isChatControlEnabled() || state.currentProfile !== profileId) return null;
  const found = receipts.get(receiptKey(profileId, draftId));
  return found ? structuredClone(found) : null;
}

export function canUndoAgentDraft(profileId: unknown, draftId: unknown): boolean {
  return getAgentDraftUndoReceipt(profileId, draftId) !== null;
}

export function clearAgentDraftUndoReceipt(profileId: string, draftId: string): void {
  receipts.delete(receiptKey(profileId, draftId));
}

export function clearAllAgentDraftUndoReceipts(): void {
  receipts.clear();
}
