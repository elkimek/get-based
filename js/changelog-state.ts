import { getAppVersionRuntime } from './utils-runtime.js';

const SEMVER_PATTERN = /^\d+\.\d+(?:\.\d+)?$/;

function parseSemverPart(part: string | undefined): number {
  return part !== undefined && /^\d+$/.test(part) ? Number(part) : 0;
}

export function getMajorMinor(ver: unknown) {
  const parts = String(ver).split('.');
  return parts.slice(0, 2).join('.');
}

export function getSeenVersion() {
  try {
    const raw = (localStorage.getItem('labcharts-changelog-seen') || '').trim();
    return SEMVER_PATTERN.test(raw) ? raw : '';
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
  const sa = String(a || '').trim();
  const sb = String(b || '').trim();
  if (!SEMVER_PATTERN.test(sa) || !SEMVER_PATTERN.test(sb)) return false;
  const pa = sa.split('.').map(parseSemverPart);
  const pb = sb.split('.').map(parseSemverPart);
  for (let i = 0; i < 3; i++) {
    const ai = pa[i] || 0, bi = pb[i] || 0;
    if (ai > bi) return true;
    if (ai < bi) return false;
  }
  return false;
}
