import { captureChatControlAuthorization } from './chat-control-settings.js';
import { chatDataPatchAllowed, CHAT_NATIVE_UI_NOTICE } from '../shared/chat-control-policy.js';
import { applyAgentDataProposal, undoAgentDataProposal } from './agent-data-apply.js';
import { clearAgentDraftUndoReceipt, getAgentDraftUndoReceipt, recordAgentDraftUndoReceipt, type AgentDraftUndoReceipt } from './agent-draft-undo.js';
import { isLegacyAgentDraft } from './agent-draft-upgrade.js';
import { readAgentProfileRecords } from './agent-profile-record-store.js';
// Review-and-approve boundary for changes proposed by a connected CLI agent.

import { state } from './state.js';
import { captureChatTurnScope } from './chat-turn-scope.js';
import { saveImportedDataForProfile, notifyProfileDataContextChanged, refreshDataViewRuntime } from './data.js';
import { normalizeAgentContextProposal } from '../shared/agent-tool-contract.js';
import { normalizeAgentDataProposal, parseAgentDataPatch } from '../shared/agent-data-contract.js';
import { agentContextCardModel, applyAgentContextChanges, contextFieldValue, environmentEMFMode, usesEnvironmentEMFQuickFields } from './agent-context-fields.js';
import { clearTombstone, getAt, getConfiguredArrayItemId, recordArrayItemTombstone } from './data-merge.js';
import { profileDataValuesEqual } from './profile-data-writes.js';
import { recordContextCardChange } from './context-cards-runtime.js';
import { CONTEXT_SOURCE_IDS, isContextSourceEnabled } from './context-source-registry.js';
import { isLightSunContextEnabled } from './lab-context-settings.js';
import { getActiveProfileId } from './profile.js';

import type { DraftReader } from './agent-draft-presentation.js';
export { renderAgentDraftCards } from './agent-draft-component.js';

export class AgentDraftConflictError extends Error { readonly noChangeApplied = true; }
export async function confirmAgentDraftSaved(draft: DraftReader | null | undefined) {
  const profile = getActiveProfileId();
  if (!draft || draft.kind !== 'data' || !['failed', 'applying'].includes(String(draft.status)) || draft.profileId !== profile || state.currentProfile !== profile) throw new Error('Switch back to the originating profile and select an unconfirmed library proposal.');
  const proposal = normalizeAgentDataProposal(draft.payload);
  if (proposal && !chatDataPatchAllowed(proposal.resource, proposal.operation, parseAgentDataPatch(proposal.patch))) throw new Error(CHAT_NATIVE_UI_NOTICE);
  throw new Error('This proposal has no Knowledge Base receipt to check.');
}

async function applyContext(payload: unknown, profileId: string, controlsCurrent: () => boolean, draftId = '') {
  const proposal = normalizeAgentContextProposal(payload);
  if (!proposal) throw new Error('This context proposal is invalid.');
  const cardEnabled = () => proposal.card === 'lightCircadian'
    ? isLightSunContextEnabled()
    : isContextSourceEnabled(CONTEXT_SOURCE_IDS.INSIGHT_CARDS);
  if (!cardEnabled()) {
    throw new AgentDraftConflictError(proposal.card === 'lightCircadian'
      ? 'Light & Sun context is disabled. No change was applied.'
      : 'Insight Context Cards are disabled. No change was applied.');
  }
  const baseline: unknown = JSON.parse(proposal.baseline);
  const origin = state.importedData, quickEMF = usesEnvironmentEMFQuickFields(proposal);
  const editor = typeof document !== 'undefined' && document.querySelector('[data-context-form-view]')?.getAttribute('data-context-form-view') === proposal.card ? await import('./context-lifestyle-form-view.js') : null;
  const baseData = await readAgentProfileRecords(profileId);
  const currentCardValue = baseData[proposal.card] ?? null;
  let effectiveBaseline: unknown = baseline;
  let effectiveProposal = proposal;
  if (!profileDataValuesEqual(currentCardValue, baseline)) {
    const isPlainRecord = (v: unknown) => v !== null && typeof v === 'object' && !Array.isArray(v);
    const canRebaseDisjointScalars = !quickEMF
      && proposal.card !== 'interpretiveLens'
      && proposal.changes.every(change => !change.operation)
      && (baseline === null || isPlainRecord(baseline))
      && isPlainRecord(currentCardValue)
      && proposal.changes.every(change => profileDataValuesEqual(
        contextFieldValue(proposal.card, currentCardValue, change.field),
        contextFieldValue(proposal.card, baseline, change.field),
      ));
    const canRebaseRecordAdds = !quickEMF
      && proposal.card !== 'menstrualCycle'
      && proposal.changes.every(change => change.operation === 'add')
      && (typeof currentCardValue !== 'string')
      && (typeof baseline !== 'string');
    if (!canRebaseDisjointScalars && !canRebaseRecordAdds) {
      throw new AgentDraftConflictError('This context card changed since the proposal. Ask for a new proposal. No change was applied.');
    }
    const serializedCurrent = JSON.stringify(currentCardValue);
    if (serializedCurrent.length > 20000) {
      throw new AgentDraftConflictError('This context card changed since the proposal. Ask for a new proposal. No change was applied.');
    }
    effectiveBaseline = currentCardValue;
    effectiveProposal = { ...proposal, baseline: serializedCurrent };
  }
  let conflict = false, revoked = false;
  const canCommit = () => {
    if (!controlsCurrent() || state.currentProfile !== profileId || state.importedData !== origin || !cardEnabled()) revoked = true;
    if (quickEMF && (environmentEMFMode(baseData) !== 'selfReport' || !profileDataValuesEqual(origin.environment ?? null, baseline) || !profileDataValuesEqual(origin.emfAssessment ?? null, baseData.emfAssessment ?? null))) conflict = true;
    if (editor?.hasLifestyleFormDraft(proposal.card)) conflict = true;
    return !revoked && !conflict;
  };
  if (!canCommit()) throw new AgentDraftConflictError('Context editing authorization or source changed. Ask for a fresh proposal. No change was applied.');
  const next = structuredClone(baseData);
  // The allowlisted card and fields are validated again at the commit boundary.
  try {
    applyAgentContextChanges(next, effectiveProposal);
  } catch (error) {
    if (effectiveProposal !== proposal) {
      throw new AgentDraftConflictError(error instanceof Error ? `${error.message} No change was applied.` : 'This context card changed since the proposal. Ask for a new proposal. No change was applied.');
    }
    throw error;
  }
  recordContextCardChange(proposal.card, next);
  const saved = await saveImportedDataForProfile(profileId, next, {
    forceProfileScope: true, baseData,
    expectedContextField: { key: proposal.card, value: effectiveBaseline },
    expectedContextFields: quickEMF ? [{ key: 'emfAssessment', value: baseData.emfAssessment ?? null }] : [],
    canCommit,
    onContextFieldConflict: () => { conflict = true; },
  });
  if (!saved) {
    if (revoked) throw new AgentDraftConflictError('Context editing authorization changed. No change was applied.');
    if (conflict) throw new AgentDraftConflictError('This context card changed. No change was applied. Ask for a new proposal.');
    throw new Error('Could not save the context change.');
  }
  if (draftId) {
    recordAgentDraftUndoReceipt({
      kind: 'context', profileId, draftId, card: proposal.card,
      before: effectiveBaseline, after: next[proposal.card] ?? null,
    });
  }
  try { if (state.currentProfile === profileId) notifyProfileDataContextChanged(profileId); } catch { /* Storage is already committed. */ }
  try { if (state.currentProfile === profileId && state.importedData === origin) editor?.refreshLifestyleFormAfterContextChange(proposal.card); } catch { /* Storage is already committed; keep any newer draft. */ }
  return `${agentContextCardModel(proposal.card).title} updated.`;
}

function parseRecordTimestampMs(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && Number.isFinite(Date.parse(value))) return Date.parse(value);
  return 0;
}

const CONTEXT_COLLECTION_PATHS: Readonly<Partial<Record<import('../shared/agent-tool-contract.js').AgentContextCard, readonly string[]>>> = {
  healthGoals: ['healthGoals'],
  diagnoses: ['diagnoses.conditions', 'diagnoses.familyHistory'],
  menstrualCycle: ['menstrualCycle.periods'],
};

/** Reconcile sync tombstones and freshness timestamps when Undo restores a context card. */
function reconcileContextCardUndo(next: Awaited<ReturnType<typeof readAgentProfileRecords>>, card: import('../shared/agent-tool-contract.js').AgentContextCard, before: unknown, after: unknown) {
  const paths = CONTEXT_COLLECTION_PATHS[card];
  if (!paths) return;
  const beforeWrap = { [card]: before };
  const afterWrap = { [card]: after };
  for (const path of paths) {
    const restoredList = getAt(next, path);
    const restoredRows = Array.isArray(restoredList) ? restoredList.filter((row): row is Record<string, unknown> => !!row && typeof row === 'object') : [];
    const beforeList = getAt(beforeWrap, path);
    const beforeRows = Array.isArray(beforeList) ? beforeList as Record<string, unknown>[] : [];
    const afterList = getAt(afterWrap, path);
    const afterRows = Array.isArray(afterList) ? afterList as Record<string, unknown>[] : [];
    const afterById = new Map<string, Record<string, unknown>>();
    for (const row of afterRows) {
      const id = getConfiguredArrayItemId(path, row);
      if (id) afterById.set(id, row);
    }
    const beforeIds = new Set<string>();
    for (const row of beforeRows) {
      const id = getConfiguredArrayItemId(path, row);
      if (id) beforeIds.add(id);
    }
    // Record deletions for rows added or renamed by Apply that Undo is removing.
    for (const row of afterRows) {
      const id = getConfiguredArrayItemId(path, row);
      if (id && !beforeIds.has(id)) recordArrayItemTombstone(next, path, row);
    }
    // Clear tombstones and advance updatedAt for rows restored or reverted by Undo.
    for (const row of restoredRows) {
      const id = getConfiguredArrayItemId(path, row);
      if (id) clearTombstone(next, path, id);
      const afterRow = id ? afterById.get(id) : undefined;
      if (!afterRow || !profileDataValuesEqual(row, afterRow)) {
        const freshMs = Math.max(
          Date.now(),
          parseRecordTimestampMs(afterRow?.updatedAt) + 1,
          parseRecordTimestampMs(row.updatedAt) + 1,
        );
        row.updatedAt = card === 'menstrualCycle' ? new Date(freshMs).toISOString() : freshMs;
      }
    }
  }
}

async function undoContext(receipt: Extract<AgentDraftUndoReceipt, { kind: 'context' }>, profileId: string, controlsCurrent: () => boolean) {
  const cardEnabled = () => receipt.card === 'lightCircadian'
    ? isLightSunContextEnabled()
    : isContextSourceEnabled(CONTEXT_SOURCE_IDS.INSIGHT_CARDS);
  if (!cardEnabled()) {
    throw new AgentDraftConflictError(receipt.card === 'lightCircadian'
      ? 'Light & Sun context is disabled. No change was undone.'
      : 'Insight Context Cards are disabled. No change was undone.');
  }
  const origin = state.importedData;
  const editor = typeof document !== 'undefined' && document.querySelector('[data-context-form-view]')?.getAttribute('data-context-form-view') === receipt.card ? await import('./context-lifestyle-form-view.js') : null;
  const baseData = await readAgentProfileRecords(profileId);
  if (!profileDataValuesEqual(baseData[receipt.card] ?? null, receipt.after ?? null)) {
    throw new AgentDraftConflictError('This context card changed after it was applied. Undo it in the native editor.');
  }
  let conflict = false, revoked = false;
  const canCommit = () => {
    if (!controlsCurrent() || state.currentProfile !== profileId || state.importedData !== origin || !cardEnabled()) revoked = true;
    if (editor?.hasLifestyleFormDraft(receipt.card)) conflict = true;
    return !revoked && !conflict;
  };
  if (!canCommit()) throw new AgentDraftConflictError('Context editing authorization or source changed. No change was undone.');
  const next = structuredClone(baseData);
  if (receipt.before === null || receipt.before === undefined) delete next[receipt.card];
  else Object.assign(next, { [receipt.card]: structuredClone(receipt.before) });
  reconcileContextCardUndo(next, receipt.card, receipt.before, receipt.after);
  recordContextCardChange(receipt.card, next);
  const saved = await saveImportedDataForProfile(profileId, next, {
    forceProfileScope: true, baseData,
    expectedContextField: { key: receipt.card, value: receipt.after ?? null },
    canCommit,
    onContextFieldConflict: () => { conflict = true; },
  });
  if (!saved) {
    if (revoked) throw new AgentDraftConflictError('Context editing authorization changed. No change was undone.');
    if (conflict) throw new AgentDraftConflictError('This context card changed after it was applied. Undo it in the native editor.');
    throw new Error('Could not undo the context change.');
  }
  try { if (state.currentProfile === profileId) notifyProfileDataContextChanged(profileId); } catch { /* Storage is already committed. */ }
  try { if (state.currentProfile === profileId && state.importedData === origin) editor?.refreshLifestyleFormAfterContextChange(receipt.card); } catch { /* Storage is already committed; keep any newer draft. */ }
  return `${agentContextCardModel(receipt.card).title} change undone.`;
}

function refreshMainViewIfClean(scopeCurrent: () => boolean) {
  try {
    if (scopeCurrent() && typeof document !== 'undefined' && document.getElementById('main-content')
      && !document.querySelector('#main-content form, #main-content [contenteditable="true"]')
      && !document.querySelector('dialog[open], .modal-overlay.show')
      && ![...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].some(dialog => !dialog.closest('#chat-panel') && dialog.getClientRects().length)) refreshDataViewRuntime();
  } catch { /* The domain commit is authoritative. */ }
}

export async function applyAgentDraft(draft: DraftReader | null | undefined, originCurrent: () => boolean = () => true) {
  const authorization = captureChatControlAuthorization(draft?.id); authorization.assert();
  if (!draft || draft.status !== 'pending') throw new Error('This proposal is no longer pending.');
  const activeProfileId = getActiveProfileId();
  if (!draft.profileId || draft.profileId !== activeProfileId) {
    throw new Error('Switch back to the profile where this proposal was created before applying it.');
  }
  if (isLegacyAgentDraft(draft)) throw Object.assign(new Error('This older proposal requires a refreshed exact review before Apply. Nothing was changed.'), { noChangeApplied: true, requiresReview: true });
  const scope = captureChatTurnScope(activeProfileId, originCurrent);
  const canCommit = () => authorization.current() && scope.current();
  if (!canCommit()) throw new AgentDraftConflictError('The originating conversation or review changed. Ask for a fresh proposal. No change was applied.');
  const draftId = typeof draft.id === 'string' ? draft.id : '';
  let result: string;
  if (draft.kind === 'data') result = await applyAgentDataProposal(draft.payload, activeProfileId, canCommit, draftId);
  else if (draft.kind === 'context') result = await applyContext(draft.payload, activeProfileId, canCommit, draftId);
  else throw new Error('This proposal type is not supported.');
  // Publishing saved data must neither destroy an open editor's draft nor turn
  // an already committed operation into a failed Apply.
  refreshMainViewIfClean(scope.current);
  return result;
}

export async function undoAgentDraft(draft: DraftReader | null | undefined, originCurrent: () => boolean = () => true) {
  const authorization = captureChatControlAuthorization(draft?.id); authorization.assert();
  if (!draft || draft.status !== 'applied') throw Object.assign(new Error('Only a recently applied proposal can be undone.'), { noChangeApplied: true });
  const activeProfileId = getActiveProfileId();
  if (!draft.profileId || draft.profileId !== activeProfileId) {
    throw Object.assign(new Error('Switch back to the profile where this proposal was applied before undoing it.'), { noChangeApplied: true });
  }
  const receipt = getAgentDraftUndoReceipt(activeProfileId, draft.id);
  if (!receipt) throw Object.assign(new Error('Undo is only available in the same session before reloading. Edit this record in the native UI.'), { noChangeApplied: true });
  const scope = captureChatTurnScope(activeProfileId, originCurrent);
  const canCommit = () => authorization.current() && scope.current();
  if (!canCommit()) throw new AgentDraftConflictError('The originating conversation or review changed. No change was undone.');
  const result = receipt.kind === 'context'
    ? await undoContext(receipt, activeProfileId, canCommit)
    : await undoAgentDataProposal(receipt, activeProfileId, canCommit);
  clearAgentDraftUndoReceipt(activeProfileId, receipt.draftId);
  refreshMainViewIfClean(scope.current);
  return result;
}
