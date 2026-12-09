export type CompanionPlatform = 'linux' | 'macos' | 'windows';
export interface CompanionLocation { origin?: string; hostname?: string }
export interface CompanionNavigator { userAgentData?: { platform?: string }; platform?: string; userAgent?: string }
export function detectCompanionPlatform(navigatorLike: CompanionNavigator = globalThis.navigator || {}) {
  const value = String(navigatorLike.userAgentData?.platform || navigatorLike.platform || navigatorLike.userAgent || '').toLowerCase();
  if (value.includes('win')) return ('windows' as const);
  if (value.includes('mac')) return ('macos' as const);
  return ('linux' as const);
}

function getCompanionDownloadOrigin(location: CompanionLocation = {}) {
  return String(location.origin ?? globalThis.location?.origin ?? 'https://app.getbased.health').replace(/\/$/, '');
}

export function getCompanionCommand(platform: CompanionPlatform, action: 'run' | 'install' | 'start' | 'pair', location: CompanionLocation = {}) {
  const origin = getCompanionDownloadOrigin(location);
  if (platform === 'windows') {
    const url = `${origin}/install-companion.ps1`;
    return `$ErrorActionPreference='Stop'; [Net.ServicePointManager]::SecurityProtocol=[Net.ServicePointManager]::SecurityProtocol -bor 3072; $p=Join-Path $env:TEMP ('getbased-install-' + [guid]::NewGuid().ToString('N') + '.ps1'); try { Invoke-WebRequest -UseBasicParsing '${url}' -OutFile $p; powershell -NoProfile -ExecutionPolicy Bypass -File $p -Action ${action} -Origin '${origin}' } finally { Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue }`;
  }
  const url = `${origin}/install-companion.sh`;
  return `(f=$(mktemp "\${TMPDIR:-/tmp}/getbased-install.XXXXXX") && trap 'rm -f "$f"' EXIT && (if command -v curl >/dev/null; then curl -fsSL '${url}' -o "$f"; else wget -qO "$f" '${url}'; fi) && sh "$f" ${action} --origin '${origin}')`;
}

export function getLinuxCompanionInstallCommand(location: CompanionLocation = {}) {
  return getCompanionCommand('linux', 'install', location);
}

export function getLinuxCompanionRunCommand(location: CompanionLocation = {}) {
  return getCompanionCommand('linux', 'run', location);
}
