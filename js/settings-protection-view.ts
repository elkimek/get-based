import type { BackupSettingsSnapshot, BackupSnapshotRow, FolderBackupSnapshot } from './settings-protection-contract.js';
interface FolderState { supported: boolean; folderName: string | null; permissionLost: boolean; lastBackup: string | null }
interface SnapshotSummary { id?: unknown; createdAt: string; encrypted: boolean; snapshot?: { profiles?: readonly unknown[] } | null }
function formatTimestamp(raw: string | null | undefined, fallback: string): string {
  if (!raw) return fallback;
  const parsed = new Date(raw);
  return Number.isFinite(parsed.getTime()) ? parsed.toLocaleString() : fallback;
}
export function getFolderBackupSnapshot(state: FolderState): FolderBackupSnapshot {
  return { supported: state.supported, folderName: state.folderName, permissionLost: state.permissionLost,
    lastBackupLabel: formatTimestamp(state.lastBackup, 'never') };
}
export function getBackupSettingsSnapshot(encrypted: boolean, lastAuto: string | null, folder: FolderState): BackupSettingsSnapshot {
  const autoDate = formatTimestamp(lastAuto, '');
  return { encrypted, autoStatus: autoDate ? `Last auto-backup: ${autoDate}` : 'No auto-backups yet',
    folder: getFolderBackupSnapshot(folder) };
}
export function getBackupSnapshotRows(snapshots: readonly SnapshotSummary[], limit: number): readonly BackupSnapshotRow[] {
  return snapshots.slice(0, limit).map(snapshot => ({
    id: typeof snapshot.id === 'string' || typeof snapshot.id === 'number' ? snapshot.id : null,
    dateLabel: formatTimestamp(snapshot.createdAt, 'Unknown date'),
    profileCount: snapshot.snapshot?.profiles ? String(snapshot.snapshot.profiles.length) : '?',
    encrypted: !!snapshot.encrypted,
  }));
}
