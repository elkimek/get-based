import { getAppVersionRuntime } from './utils-runtime.js';

const SEMVER_PATTERN = /^(\d+)\.(\d+)(?:\.(\d+))?(?:[-.+][0-9A-Za-z.-]+)?$/;

function parseSemverTuple(ver: unknown): [number, number, number] | null {
  const match = SEMVER_PATTERN.exec(String(ver || '').trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), match[3] ? Number(match[3]) : 0];
}

export function getMajorMinor(ver: unknown) {
  const parts = String(ver).split('.');
  return parts.slice(0, 2).join('.');
}

export function getSeenVersion() {
  try {
    const raw = (localStorage.getItem('labcharts-changelog-seen') || '').trim();
    return parseSemverTuple(raw) ? raw : '';
  } catch {
    return '';
  }
}

export function markChangelogSeen() {
  const version = String(getAppVersionRuntime() || '').trim();
  if (!version) return;
  try {
    localStorage.setItem('labcharts-changelog-seen', version);
  } catch {
    // Blocked or full storage must not break modal dismissal or startup.
  }
}

export function _semverGt(a: unknown, b: unknown) {
  const pa = parseSemverTuple(a);
  const pb = parseSemverTuple(b);
  if (!pa || !pb) return false;
  for (let i = 0; i < 3; i++) {
    const ai = pa[i]!, bi = pb[i]!;
    if (ai > bi) return true;
    if (ai < bi) return false;
  }
  return false;
}
