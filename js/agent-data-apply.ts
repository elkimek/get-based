import { appendImportedArrayItem, replaceImportedArrayItem, deleteImportedArrayItem, clearTombstone } from './data-merge.js';
import { recordAgentDraftUndoReceipt, type AgentDraftUndoReceipt } from './agent-draft-undo.js';
import { captureChatControlAuthorization } from './chat-control-settings.js';
import { chatDataPatchAllowed, CHAT_NATIVE_UI_NOTICE } from '../shared/chat-control-policy.js';
import { isEMFResource } from './emf-record-fields.js';
import { normalizeAgentDataProposal } from '../shared/agent-data-contract.js';
import { state } from './state.js';
import { saveImportedDataForProfile, notifyProfileDataContextChanged } from './data.js';
import { profileDataValuesEqual } from './profile-data-writes.js';
import { isAgentDataEnabled } from './agent-data-bindings.js';
import { AGENT_DATA_LABELS, agentDataIdentity, findAgentDataRecord, projectAgentDataChange, applyAgentDataChange, projectChatProfileRecord } from './agent-health-data-model.js';
import type { ProfileSaveOptions } from './data-core-types.js';
import { updateProfileMeta, refreshProfileMetaRuntime } from './profile.js';
import { parseAgentDataPatch } from '../shared/agent-data-contract.js';
import type { StoredProfileRecord } from './profile-list-store.js';
import { commitReviewedNutritionRecord } from './nutrition-record-store.js';
import { commitReviewedManualRecord } from './manual-record-store.js';
import { commitReviewedMarkerNote } from './marker-note-records.js';
import { commitReviewedLabSample } from './lab-sample-records.js';
import { commitReviewedLabResult } from './lab-result-records.js';
import { isLightMeasurementResource } from './light-measurement-fields.js';
import { isLightDeviceResource } from './light-device-fields.js';
import { isLightEnvironmentResource } from './light-env-mutations.js';
import { isGeneticsResource } from './genetics-proposals.js';
import { readAgentProfileRecords } from './agent-profile-record-store.js';

function parseTimestampMs(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && Number.isFinite(Date.parse(value))) return Date.parse(value);
  return 0;
}

/** Restore prior fields with a strictly newer updatedAt so sync merges keep the undone state. */
function freshRestoredRecord(before: unknown, after: unknown): unknown {
  const cloned = structuredClone(before);
  if (!cloned || typeof cloned !== 'object' || Array.isArray(cloned)) return cloned;
  const record = cloned as Record<string, unknown>;
  const afterRecord = after && typeof after === 'object' && !Array.isArray(after) ? after as Record<string, unknown> : null;
  const freshMs = Math.max(Date.now(), parseTimestampMs(afterRecord?.updatedAt) + 1, parseTimestampMs(record.updatedAt) + 1);
  record.updatedAt = freshMs;
  return record;
}

function conflict(): never { throw Object.assign(new Error('This record changed since the proposal. Ask for a new proposal. No change was applied.'), { noChangeApplied: true }); }
function undoConflict(): never { throw Object.assign(new Error('This record changed after it was applied. Undo it in the native editor.'), { noChangeApplied: true }); }
export async function applyAgentDataProposal(value: unknown, profileId: string, controlsCurrent: () => boolean = () => true, draftId = '') {
  const authorization = captureChatControlAuthorization(); authorization.assert();
  const proposal = normalizeAgentDataProposal(value);
  if (!proposal) throw new Error('Invalid data proposal.');
  if (!chatDataPatchAllowed(proposal.resource, proposal.operation, parseAgentDataPatch(proposal.patch))) throw Object.assign(new Error(CHAT_NATIVE_UI_NOTICE), { noChangeApplied: true });
  const authorized = () => authorization.current() && controlsCurrent() && state.currentProfile === profileId && isAgentDataEnabled(proposal.resource);
  const denied = (): never => { throw Object.assign(new Error('This profile or data source is disabled or no longer authorized. No change was applied.'), { noChangeApplied: true }); };
  if (!authorized()) denied();

  if (isEMFResource(proposal.resource)) { projectAgentDataChange(proposal); return (await import('./emf-records.js')).commitReviewedEMFRecord(profileId, proposal, authorized); }
  if (proposal.resource === 'sunSessions') { projectAgentDataChange(proposal); return (await import('./sun-session-records.js')).commitReviewedSunSession(profileId, proposal, authorized); }
  if (proposal.resource === 'sunSetup') { projectAgentDataChange(proposal); return (await import('./sun-setup-records.js')).commitReviewedSunSetup(profileId, proposal, authorized); }
  if (isLightMeasurementResource(proposal.resource)) { projectAgentDataChange(proposal); return (await import('./light-measurement-records.js')).commitReviewedLightMeasurementRecord(profileId, proposal, authorized); }
  if (isLightDeviceResource(proposal.resource)) { projectAgentDataChange(proposal); return (await import('./light-device-records.js')).commitReviewedLightDeviceRecord(profileId, proposal, authorized); }
  if (isLightEnvironmentResource(proposal.resource)) { projectAgentDataChange(proposal); return (await import('./light-env-records.js')).commitReviewedLightEnvironmentRecord(profileId, proposal, authorized); }
  if (isGeneticsResource(proposal.resource)) { projectAgentDataChange(proposal); return (await import('./genetics-records.js')).commitReviewedGeneticsRecord(profileId, proposal, authorized); }
  if (proposal.resource === 'labSamples') { projectAgentDataChange(proposal); return commitReviewedLabSample(profileId, proposal, authorized); }
  if (proposal.resource === 'labResults') { projectAgentDataChange(proposal); return commitReviewedLabResult(profileId, proposal, authorized); }
  if (proposal.resource === 'markerNotes' || proposal.resource === 'markerValueNotes') { projectAgentDataChange(proposal); return commitReviewedMarkerNote(profileId, proposal, authorized); }
  if (proposal.resource === 'meals') { projectAgentDataChange(proposal); return commitReviewedNutritionRecord(profileId, proposal, authorized); }
  if (proposal.resource === 'manualReadings') { projectAgentDataChange(proposal); return commitReviewedManualRecord(profileId, proposal, authorized); }
  if (proposal.resource === 'profile') {
    projectAgentDataChange(proposal);
    const before: unknown = JSON.parse(proposal.baseline);
    if ((before as { id?: unknown })?.id !== profileId) conflict();
    const { after, updates } = projectChatProfileRecord(before, parseAgentDataPatch(proposal.patch), proposal.effectiveDate);
    if (!await updateProfileMeta(profileId, updates, { expected: before as StoredProfileRecord, canCommit: authorized })) conflict();
    if (draftId) {
      recordAgentDraftUndoReceipt({
        kind: 'data', profileId, draftId, resource: 'profile', recordId: '', nextRecordId: '',
        updatedFields: Object.keys(updates), before, after,
      });
    }
    try { await refreshProfileMetaRuntime(profileId); notifyProfileDataContextChanged(profileId); } catch { /* Metadata is committed. */ }
    return 'Profile details updated.';
  }
  if (['datedNotes', 'supplements'].includes(proposal.resource) && !proposal.recordId) throw new Error('The record identity is missing.');
  const baseData = await readAgentProfileRecords(profileId), { before, after } = projectAgentDataChange(proposal);
  if (!profileDataValuesEqual(before, findAgentDataRecord(baseData, proposal.resource, proposal.recordId))) conflict();
  const next = structuredClone(baseData);
  const options: ProfileSaveOptions = { baseData, forceProfileScope: true };
  let changed = false, revoked = false;
  options.canCommit = () => { if (!authorized()) revoked = true; return !revoked; };
  options.onContextFieldConflict = () => { changed = true; };
  let nextId = '';
  if (proposal.resource === 'nutritionTargets') options.expectedContextField = { key: 'nutritionTargets', value: before };
  else if (proposal.resource === 'profileNotes') { options.expectedContextNotes = String(before); options.onContextNotesConflict = () => { changed = true; }; }
  else {
    const key = proposal.resource === 'datedNotes' ? 'notes' : 'supplements';
    options.expectedProfileRecords = [{ key, id: proposal.recordId, value: before }];
    nextId = after == null ? '' : agentDataIdentity(proposal.resource, after);
    if (after !== null && nextId !== proposal.recordId) {
      if (findAgentDataRecord(baseData, proposal.resource, nextId) !== null) conflict();
      options.expectedProfileRecords.push({ key, id: nextId, value: null });
    }
  }
  applyAgentDataChange(next, proposal);
  if (!await saveImportedDataForProfile(profileId, next, options)) {
    if (revoked) denied();
    if (changed) conflict();
    throw new Error(`Could not save ${AGENT_DATA_LABELS[proposal.resource]}.`);
  }
  if (draftId && (proposal.resource === 'profileNotes' || proposal.resource === 'datedNotes' || proposal.resource === 'nutritionTargets' || proposal.resource === 'supplements')) {
    const committedAfter = proposal.resource === 'profileNotes' ? String(next.contextNotes ?? '')
      : proposal.resource === 'nutritionTargets' ? (next.nutritionTargets ?? null)
      : after === null ? null : findAgentDataRecord(next, proposal.resource, nextId);
    recordAgentDraftUndoReceipt({
      kind: 'data', profileId, draftId, resource: proposal.resource,
      recordId: proposal.recordId, nextRecordId: nextId,
      before, after: committedAfter,
    });
  }
  try { notifyProfileDataContextChanged(profileId); } catch { /* The domain write is committed. */ }
  return `${AGENT_DATA_LABELS[proposal.resource]} updated (${proposal.operation}).`;
}

export async function undoAgentDataProposal(receipt: Extract<AgentDraftUndoReceipt, { kind: 'data' }>, profileId: string, controlsCurrent: () => boolean = () => true) {
  const authorization = captureChatControlAuthorization(receipt.draftId); authorization.assert();
  const authorized = () => authorization.current() && controlsCurrent() && state.currentProfile === profileId && isAgentDataEnabled(receipt.resource);
  const denied = (): never => { throw Object.assign(new Error('This profile or data source is disabled or no longer authorized. No change was undone.'), { noChangeApplied: true }); };
  if (!authorized()) denied();
  if (receipt.resource === 'profile') {
    const before = receipt.before as Record<string, unknown>;
    const after = receipt.after as StoredProfileRecord;
    const fields = receipt.updatedFields || [];
    const revertUpdates: Record<string, unknown> = {};
    for (const field of fields) revertUpdates[field] = Object.hasOwn(before, field) ? before[field] : null;
    if (!await updateProfileMeta(profileId, revertUpdates, { expected: after, canCommit: authorized })) undoConflict();
    try { await refreshProfileMetaRuntime(profileId); notifyProfileDataContextChanged(profileId); } catch { /* Metadata is committed. */ }
    return 'Profile details change undone.';
  }
  const baseData = await readAgentProfileRecords(profileId);
  const next = structuredClone(baseData);
  const options: ProfileSaveOptions = { baseData, forceProfileScope: true };
  let changed = false, revoked = false;
  options.canCommit = () => { if (!authorized()) revoked = true; return !revoked; };
  options.onContextFieldConflict = () => { changed = true; };
  if (receipt.resource === 'profileNotes') {
    if (!profileDataValuesEqual(String(baseData.contextNotes ?? ''), String(receipt.after ?? ''))) undoConflict();
    options.expectedContextNotes = String(receipt.after ?? '');
    options.onContextNotesConflict = () => { changed = true; };
    next.contextNotes = String(receipt.before ?? '');
  } else if (receipt.resource === 'nutritionTargets') {
    if (!profileDataValuesEqual(baseData.nutritionTargets ?? null, receipt.after ?? null)) undoConflict();
    options.expectedContextField = { key: 'nutritionTargets', value: receipt.after ?? null };
    if (receipt.before == null) delete next.nutritionTargets;
    else next.nutritionTargets = structuredClone(receipt.before) as NonNullable<typeof next.nutritionTargets>;
  } else {
    const key = receipt.resource === 'datedNotes' ? 'notes' : 'supplements';
    const expected: NonNullable<ProfileSaveOptions['expectedProfileRecords']> = [];
    if (receipt.after !== null) {
      if (!profileDataValuesEqual(findAgentDataRecord(baseData, receipt.resource, receipt.nextRecordId), receipt.after)) undoConflict();
      expected.push({ key, id: receipt.nextRecordId, value: receipt.after });
    }
    if (receipt.before !== null && (receipt.after === null || receipt.recordId !== receipt.nextRecordId)) {
      if (findAgentDataRecord(baseData, receipt.resource, receipt.recordId) !== null) undoConflict();
      expected.push({ key, id: receipt.recordId, value: null });
    }
    options.expectedProfileRecords = expected;
    const rows = (next[key] || []) as unknown[];
    const afterIndex = receipt.after === null ? -1 : rows.findIndex(row => agentDataIdentity(receipt.resource, row) === receipt.nextRecordId);
    if (receipt.before !== null && receipt.after !== null && receipt.recordId === receipt.nextRecordId) {
      if (afterIndex < 0) undoConflict();
      replaceImportedArrayItem(next, key, afterIndex, freshRestoredRecord(receipt.before, receipt.after) as never);
    } else {
      if (afterIndex >= 0) deleteImportedArrayItem(next, key, afterIndex);
      if (receipt.before !== null) {
        appendImportedArrayItem(next, key, freshRestoredRecord(receipt.before, receipt.after) as never);
        clearTombstone(next, key, receipt.recordId);
      }
    }
  }
  if (!await saveImportedDataForProfile(profileId, next, options)) {
    if (revoked) denied();
    if (changed) undoConflict();
    throw new Error(`Could not undo ${AGENT_DATA_LABELS[receipt.resource]}.`);
  }
  try { notifyProfileDataContextChanged(profileId); } catch { /* The domain write is committed. */ }
  return `${AGENT_DATA_LABELS[receipt.resource]} change undone.`;
}
