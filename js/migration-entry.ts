import {getHostedTransition} from '../shared/hosted-transition.js';
import MigrationRecovery, {mount, flushSync} from './components/MigrationRecovery.svelte.native.js';
import { initialMigrationView } from './migration-view.js';
import { buildMigrationArchive, inspectMigrationArchive } from './migration-archive.js';
import { getPendingMigration, restoreMigrationArchive } from './migration-restore.js';
import { migrationSnapshotCatalog, readMigrationSnapshot } from './migration-snapshots.js';
import type { MigrationSnapshotLabel } from './migration-snapshots.js';
import { serializeBackupSnapshot } from './backup-serialization.js';
import type { MigrationArchive } from './migration-archive.js';
import type { MigrationActions, MigrationViewState } from './migration-view.js';
import {
  generateEphemeralTransferPassword,
  normalizeDestinationOrigin,
  parseHandoffFragment,
  receiveHandoffPayload,
  startHandoffSession,
} from './migration-handoff.js';

const target = document.getElementById('migration-root');
if (!target) throw new Error('Recovery surface is missing.');
let state = initialMigrationView(), selected: Blob | null = null, inspected: MigrationArchive | null = null;
let handoffPassword: string | null = null;
let snapshots: MigrationSnapshotLabel[] = [];
let preparedDownload: {blob: Blob; name: string} | null = null;
let clipboardClearTimer: ReturnType<typeof setTimeout> | null = null;
let view: {update(value: MigrationViewState): void; clearSecrets(): void};
function update(patch: Partial<MigrationViewState>) {state = {...state, ...patch}; view.update(state); flushSync();}
function summary(archive: MigrationArchive) {
  return {...archive.inventory, sourceOrigin: archive.sourceOrigin,
    files: archive.files.length, encrypted: archive.local['labcharts-encryption-enabled'] === 'true', syncRecovery: !!archive.syncRecovery};
}
function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob), anchor = document.createElement('a');
  try {anchor.href = url; anchor.download = name; document.body.appendChild(anchor); anchor.click();}
  finally {anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);}
}
async function run(operation: () => Promise<void>) {
  if (state.busy) return;
  update({busy: true, error: ''});
  try {await operation();}
  catch (error) {update({error: error instanceof Error ? error.message : 'Recovery could not finish. Keep the source browser and retry.'});}
  finally {update({busy: false});}
}
const actions: MigrationActions = {
  transfer: (destinationUrl, original, options) => {
    if (state.busy) return Promise.resolve();
    let destinationOrigin: string;
    let session: ReturnType<typeof startHandoffSession>;
    try {
      destinationOrigin = normalizeDestinationOrigin(destinationUrl);
      // Open synchronously inside the click gesture so pop-up blockers allow it.
      session = startHandoffSession(destinationOrigin);
    } catch (error) {
      update({error: error instanceof Error ? error.message : 'Could not open your new getbased URL.'});
      return Promise.resolve();
    }
    return run(async () => {
      const recoveryOnly = getHostedTransition(location.origin)?.phase === 'recovery';
      const allowMissingLegacySync = !!(recoveryOnly && options?.allowMissingLegacySync);
      const ephemeralPassword = generateEphemeralTransferPassword();
      update({handoffMode: 'sending', handoffOrigin: destinationOrigin, status: 'Preparing your encrypted transfer package…'});
      try {
        const blob = await buildMigrationArchive(ephemeralPassword, original, status => update({status}), {allowMissingLegacySync});
        await session.deliver(blob, ephemeralPassword, status => update({status}));
        update({
          legacySyncBlocked: false,
          handoffMode: 'sent',
          status: `Sent your encrypted records directly to ${destinationOrigin}. Switch to that tab to confirm and finish.`,
        });
      } catch (error) {
        session.cancel();
        update({handoffMode: 'idle', handoffOrigin: null});
        if (recoveryOnly && error instanceof Error && error.message.includes('finish Sync identity recovery')) {
          update({legacySyncBlocked: true});
          throw new Error('Legacy Sync recovery words were not migrated before the hosted cutoff. Confirm below to transfer all local health records without legacy Sync recovery words.');
        }
        throw error;
      }
    });
  },
  restoreHandoff: (original) => run(async () => {
    if (!selected || !inspected || !handoffPassword) throw new Error('The incoming transfer is no longer active. Return to your original tab and click Move my data automatically again.');
    const password = handoffPassword;
    update({status: 'Checking this destination and restoring your records…'});
    try {
      inspected = await restoreMigrationArchive(selected, password, original, status => update({status}), {handoff: true});
      handoffPassword = null;
      selected = null;
      update({
        summary: summary(inspected),
        complete: true,
        pending: false,
        pendingHandoff: false,
        handoffMode: 'idle',
        status: 'Recovery passed verification. Your original browser records have not been erased.',
      });
    } finally {
      const remaining = await getPendingMigration();
      update({pending: !!remaining || !!localStorage.getItem('labcharts-migration-pending'), pendingHandoff: !!remaining?.handoff});
    }
  }),
  export: (password, original, options) => run(async () => {
    const recoveryOnly = getHostedTransition(location.origin)?.phase === 'recovery';
    const allowMissingLegacySync = !!(recoveryOnly && options?.allowMissingLegacySync);
    try {
      const blob = await buildMigrationArchive(password, original, status => update({status}), {allowMissingLegacySync});
      preparedDownload = {blob, name: 'getbased-migration-' + new Date().toISOString().slice(0, 10) + '.json'};
      update({legacySyncBlocked: false, downloadKind: 'migration', status: allowMissingLegacySync
        ? 'Your encrypted migration file is ready (without legacy Sync recovery words). Choose Download migration file to save it.'
        : 'Your encrypted migration file is ready. Choose Download migration file to save it.'});
    } catch (error) {
      if (recoveryOnly && error instanceof Error && error.message.includes('finish Sync identity recovery')) {
        update({legacySyncBlocked: true});
        throw new Error('Legacy Sync recovery words were not migrated before the hosted cutoff. You can still export all local health records by confirming below.');
      }
      throw error;
    }
  }),
  download: () => {
    if (!preparedDownload || state.busy) return;
    try {
      download(preparedDownload.blob, preparedDownload.name);
      update({error: '', status: state.downloadKind === 'migration'
        ? 'Migration download started. Restore and check the file before clearing the source.'
        : 'Saved snapshot download started. Current records are retained.'});
    } catch {update({error: 'The download could not start. Keep this page open and try the Download button again.'});}
  },
  inspect: (file, password) => run(async () => {
    if (getHostedTransition(location.origin)?.phase === 'recovery') throw new Error('Use your self-hosted address to inspect and restore a migration file.');
    inspected = null; handoffPassword = null; update({summary: null, handoffMode: 'idle'});
    const pending = await getPendingMigration(); selected = file ?? (pending?.handoff ? null : pending?.blob) ?? null;
    if (!selected) throw new Error('Choose a migration file.');
    inspected = await inspectMigrationArchive(selected, password);
    update({summary: summary(inspected), status: 'File checked. No destination records have been changed.', pending: !!pending, pendingHandoff: !!pending?.handoff});
  }),
  restore: (password, original) => run(async () => {
    if (!selected || !inspected) throw new Error('Check the migration file first.');
    update({status: 'Checking the destination and preparing recovery tools…'});
    try {
      inspected = await restoreMigrationArchive(selected, password, original, status => update({status}));
      selected = null;
      update({summary: summary(inspected), complete: true, pending: false, pendingHandoff: false, status: 'Recovery passed verification. Your source records have not been erased.'});
    } finally {
      const remaining = await getPendingMigration();
      update({pending: !!remaining || !!localStorage.getItem('labcharts-migration-pending'), pendingHandoff: !!remaining?.handoff});
    }
  }),
  cancel: () => {
    selected = null; inspected = null; handoffPassword = null;
    update({summary: null, handoffMode: 'idle', handoffOrigin: null, status: 'Choose an automatic transfer above or use manual file restore below. No destination records were changed.', error: ''});
  },
  snapshot: index => run(async () => {
    const selectedSnap = snapshots[index];
    if (!selectedSnap) throw new Error('The saved snapshot is unavailable. Reload this page and retry.');
    const stored = await readMigrationSnapshot(selectedSnap.key);
    if (stored?.snapshot?.format !== 'labcharts-backup' || stored.snapshot.version !== 1) throw new Error('The saved snapshot is missing or unsupported.');
    preparedDownload = {blob: new Blob([serializeBackupSnapshot(stored.snapshot)!], {type: 'application/json'}), name: 'getbased-saved-snapshot.json'};
    update({downloadKind: 'snapshot', status: 'The saved snapshot is ready. Choose Download saved backup to save it.'});
  }),
  recoveryWords: () => run(async () => {
    const words = inspected?.syncRecovery?.mnemonic;
    if (!words) throw new Error('No Sync recovery words are available in this file.');
    await navigator.clipboard.writeText(words);
    update({status: 'Sync recovery words copied (clipboard will clear in 60s). Join the same identity only after checking your recovered records.'});
    if (clipboardClearTimer !== null) clearTimeout(clipboardClearTimer);
    clipboardClearTimer = setTimeout(() => {clipboardClearTimer = null; void navigator.clipboard.writeText('').catch(() => {});}, 60000);
  }),
};

const incomingHandoff = parseHandoffFragment();
if (incomingHandoff) {
  try { history.replaceState(null, '', location.pathname); } catch { /* ignore */ }
}

target.replaceChildren();
view = mount(MigrationRecovery, {target, props: {initial: state, actions}});
void run(async () => {
  const pending = await getPendingMigration();
  const pendingHandoff = Boolean(pending?.handoff);
  const recoveryOnly = getHostedTransition(location.origin)?.phase === 'recovery';
  const canAcceptIncomingHandoff = Boolean(incomingHandoff && !recoveryOnly && (!pending || pendingHandoff));
  if (pending && recoveryOnly) preparedDownload = {blob: pending.blob, name: 'getbased-pending-migration.json'};
  const databases = typeof indexedDB.databases === 'function' ? await indexedDB.databases() : [];
  if (databases.some(database => database.name === 'labcharts-backups')) {
    snapshots = await migrationSnapshotCatalog();
  }
  update({
    recoveryOnly,
    downloadKind: pending && recoveryOnly ? 'migration' : null,
    pending: !!pending || !!localStorage.getItem('labcharts-migration-pending'),
    pendingHandoff,
    sourceEncrypted: localStorage.getItem('labcharts-encryption-enabled') === 'true',
    snapshots: snapshots.map((record, index) => ({index, date: typeof record.createdAt === 'string' && Number.isFinite(Date.parse(record.createdAt)) ? new Date(record.createdAt).toLocaleString() : 'Undated snapshot', encrypted: !!record.encrypted})),
    status: canAcceptIncomingHandoff
      ? `Connecting to ${incomingHandoff!.sourceOrigin} to receive your encrypted records…`
      : pending && recoveryOnly
        ? 'Download the retained original migration file and restore it at your self-hosted address. Partial records here are retained.'
        : pending && pendingHandoff
          ? 'An automatic transfer was interrupted before finishing. Return to your original getbased tab and click Move my data automatically again, or choose a manual migration file below.'
          : pending
            ? 'A destination recovery is pending. Enter the migration password to resume.'
            : 'Your source records stay in this browser throughout migration.',
    handoffMode: canAcceptIncomingHandoff ? 'receiving' : 'idle',
    handoffOrigin: canAcceptIncomingHandoff ? incomingHandoff!.sourceOrigin : null,
  });
  document.documentElement.dataset.migrationReady = '';

  if (canAcceptIncomingHandoff && incomingHandoff) {
    try {
      const received = await receiveHandoffPayload(incomingHandoff);
      const verified = await inspectMigrationArchive(received.blob, received.password);
      selected = received.blob;
      handoffPassword = received.password;
      inspected = verified;
      update({
        handoffMode: 'ready',
        summary: summary(inspected),
        status: `Received and verified encrypted data from ${received.sourceOrigin}. Review the summary below and restore.`,
      });
    } catch (error) {
      selected = null;
      handoffPassword = null;
      inspected = null;
      update({
        handoffMode: 'idle',
        handoffOrigin: null,
        error: error instanceof Error ? error.message : 'Could not receive the automatic transfer. Use Manual file transfer below.',
      });
    }
  }
});
