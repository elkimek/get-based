import { registerAppErasureHook } from './app-erasure-hooks.js';

const failedReads = new Set<string>();
const pendingReads = new Map<string, object>();
let profileDataTransitionActive = false;

export function isProfileReadBlocked(profileId: string): boolean {
  return failedReads.has(profileId);
}

export function clearProfileReadBlock(profileId: string): void {
  failedReads.delete(profileId);
  pendingReads.delete(profileId);
}

export function resetProfileReadBlocks(): void {
  failedReads.clear();
  pendingReads.clear();
  profileDataTransitionActive = false;
}

export function setProfileDataTransitionActive(active: boolean): void {
  profileDataTransitionActive = active;
}

export function isProfileDataTransitionActive(): boolean {
  return profileDataTransitionActive;
}

registerAppErasureHook(resetProfileReadBlocks);

export async function readProfileForLoad<T>(profileId: string, read: () => T | Promise<T>,
  notify: (message: string, severity: string, duration: number) => unknown): Promise<T> {
  const attempt = {};
  pendingReads.set(profileId, attempt);
  try {
    const value = await read();
    if (pendingReads.get(profileId) === attempt) failedReads.delete(profileId);
    return value;
  } catch (error) {
    if (pendingReads.get(profileId) === attempt) {
      failedReads.add(profileId);
      notify('Could not read this profile. Your saved data has not been replaced. Reload to retry.', 'error', 12000);
    }
    throw error;
  } finally {
    if (pendingReads.get(profileId) === attempt) pendingReads.delete(profileId);
  }
}
