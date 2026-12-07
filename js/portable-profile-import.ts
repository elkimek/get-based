import type { ImportBodyOperations, ImportProfileOperations, ImportedDataOperations, RawCreateProfile, RawSaveProfile } from '../types/export-import.js';
import { createProfile, discardEmptyImportedProfile, loadProfile } from './profile.js';
import { saveImportedDataForProfile } from './data.js';
import { reconcileCustomMarkerLifecycle } from './custom-marker-lifecycle.js';
import { hasPortableProfileContent, projectPortableProfileData } from './portable-profile-data.js';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function sanitizePortableHeight(value: unknown): number | string | null {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    const parsed = Number(trimmed);
    return trimmed && Number.isFinite(parsed) && parsed > 0 ? trimmed : null;
  }
  return null;
}

function sanitizePortableLocation(value: unknown): { country: string; zip: string } {
  if (!isPlainObject(value)) return { country: '', zip: '' };
  return {
    country: typeof value.country === 'string' ? value.country : '',
    zip: typeof value.zip === 'string' ? value.zip : '',
  };
}

export async function saveNewPortableProfile(bp: ImportProfileOperations, importData: ImportedDataOperations, restoredId?: string) {
  reconcileCustomMarkerLifecycle(importData);
  const name = typeof bp?.name === 'string' && bp.name.trim() ? bp.name.trim() : 'Imported';
  const id = await (createProfile as RawCreateProfile)(name, {
    sex: typeof bp?.sex === 'string' && bp.sex ? bp.sex : null,
    dob: typeof bp?.dob === 'string' && bp.dob ? bp.dob : null,
    location: sanitizePortableLocation(bp?.location),
    tags: Array.isArray(bp?.tags) ? bp.tags.filter((tag): tag is string => typeof tag === 'string') : [],
    notes: typeof bp?.notes === 'string' ? bp.notes : '',
    status: typeof bp?.status === 'string' && bp.status ? bp.status : 'active',
    avatar: typeof bp?.avatar === 'string' && bp.avatar ? bp.avatar : null,
    height: sanitizePortableHeight(bp?.height),
    heightUnit: typeof bp?.heightUnit === 'string' && bp.heightUnit ? bp.heightUnit : 'cm',
    pinned: bp?.pinned === true,
    skipInitialSync: true,
    restoredId,
  });
  if (!id) throw new Error('Could not create the profile.');
  try {
    if (!await (saveImportedDataForProfile as RawSaveProfile)(id, importData, { forceProfileScope: true, expectedData: null })) {
      throw new Error('Could not save the imported profile.');
    }
  } catch (error) {
    await discardEmptyImportedProfile(id);
    throw error;
  }
  return id;
}

/** Sharing authorizes exactly one newly allocated profile and no other restore formats. */
export async function importNewSharedProfile(value: unknown): Promise<{ profileId: string }> {
  const document = isPlainObject(value) ? value as unknown as ImportBodyOperations : null;
  if (!document || document.version !== 2 || !isPlainObject(document.profile) || typeof document.profile.name !== 'string'
      || !document.profile.name.trim() || !Array.isArray(document.entries)
      || document.entries.some(entry => !isPlainObject(entry))
      || ['format', 'type', 'profiles', 'settings', 'wallet'].some(key => Object.hasOwn(document, key))) {
    throw new Error('This link does not contain a single portable profile.');
  }
  const data = projectPortableProfileData(document) as ImportedDataOperations;
  if (!hasPortableProfileContent(data)) throw new Error('Shared profile contains no portable records.');
  const profileId = await saveNewPortableProfile(document.profile, data);
  await loadProfile(profileId);
  return { profileId };
}
