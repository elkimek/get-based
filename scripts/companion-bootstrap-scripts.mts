// Auditable, self-contained platform bootstrap installers for getbased Companion.
// Automatically installs a verified user-local Node.js 24 LTS runtime when
// Node.js 20+ is missing or outdated, without requiring sudo/admin privileges.

export function renderPosixCompanionInstaller(): string {
  return `#!/bin/sh
# getbased Companion bootstrap installer for Linux and macOS.
# Ensures Node.js 20+ is available (installing verified user-local Node.js 24 LTS
# if needed), downloads getbased-companion.mjs, and runs the requested action.
set -eu

ACTION="install"
ORIGIN="\${GETBASED_COMPANION_ORIGIN:-https://app.getbased.health}"
EXTRA_ARGS=""

if [ "$#" -gt 0 ]; then
  case "$1" in
    run|install|start|stop|restart|status|pair|uninstall|help|--help|-h)
      ACTION="$1"
      shift
      ;;
  esac
fi

while [ "$#" -gt 0 ]; do
  case "$1" in
    --origin)
      [ "$#" -ge 2 ] || { printf 'Missing value for --origin\\n' >&2; exit 1; }
      ORIGIN="$2"
      shift 2
      ;;
    --origin=*)
      ORIGIN="\${1#--origin=}"
      shift
      ;;
    --dry-run|--manage)
      EXTRA_ARGS="$EXTRA_ARGS $1"
      shift
      ;;
    *)
      printf 'Unsupported installer option: %s\\n' "$1" >&2
      exit 1
      ;;
  esac
done

ORIGIN="\${ORIGIN%/}"
case "$ORIGIN" in
  *@*|*[[:space:]]*|*[[:cntrl:]]*)
    printf 'Refusing untrusted companion origin: %s\\n' "$ORIGIN" >&2
    exit 1
    ;;
esac
case "$ORIGIN" in
  https://[!/?#]*) ;;
  http://127.0.0.1|http://localhost|http://\\[::1\\]) ;;
  http://127.0.0.1:?*)
    ORIGIN_PORT="\${ORIGIN#http://127.0.0.1:}"
    case "$ORIGIN_PORT" in
      ''|*[!0-9]*)
        printf 'Refusing untrusted companion origin: %s\\n' "$ORIGIN" >&2
        exit 1
        ;;
    esac
    ;;
  http://localhost:?*)
    ORIGIN_PORT="\${ORIGIN#http://localhost:}"
    case "$ORIGIN_PORT" in
      ''|*[!0-9]*)
        printf 'Refusing untrusted companion origin: %s\\n' "$ORIGIN" >&2
        exit 1
        ;;
    esac
    ;;
  http://\\[::1\\]:?*)
    ORIGIN_PORT="\${ORIGIN#http://\\[::1\\]:}"
    case "$ORIGIN_PORT" in
      ''|*[!0-9]*)
        printf 'Refusing untrusted companion origin: %s\\n' "$ORIGIN" >&2
        exit 1
        ;;
    esac
    ;;
  *)
    printf 'Refusing untrusted companion origin: %s\\n' "$ORIGIN" >&2
    exit 1
    ;;
esac

OS_RAW="$(uname -s 2>/dev/null || echo unknown)"
case "$OS_RAW" in
  Linux) OS_NAME="linux" ;;
  Darwin) OS_NAME="darwin" ;;
  *)
    printf 'Unsupported operating system for this script: %s\\n' "$OS_RAW" >&2
    exit 1
    ;;
esac

if [ "$OS_NAME" = "darwin" ]; then
  RUNTIME_DIR="\${HOME}/Library/Application Support/getbased/companion"
else
  RUNTIME_DIR="\${XDG_DATA_HOME:-\$HOME/.local/share}/getbased-companion"
fi
MANAGED_NODE_DIR="$RUNTIME_DIR/node"

prepend_path_if_dir() {
  if [ -d "$1" ]; then
    case ":$PATH:" in
      *":$1:"*) ;;
      *) PATH="$1:$PATH" ;;
    esac
  fi
}

append_path_if_dir() {
  if [ -d "$1" ]; then
    case ":$PATH:" in
      *":$1:"*) ;;
      *) PATH="$PATH:$1" ;;
    esac
  fi
}

# Include common user-owned CLI and runtime directories even in non-login shells.
append_path_if_dir "$HOME/.local/bin"
append_path_if_dir "$HOME/.opencode/bin"
append_path_if_dir "$HOME/.grok/bin"
append_path_if_dir "$HOME/.openclaw/bin"
append_path_if_dir "$HOME/.antigravity/bin"
append_path_if_dir "/Applications/Antigravity.app/Contents/Resources/app/bin"
append_path_if_dir "$HOME/.npm-global/bin"
append_path_if_dir "/opt/homebrew/bin"
append_path_if_dir "/usr/local/bin"
export PATH

fetch_to_file() {
  URL="$1"
  DEST="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$URL" -o "$DEST"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$DEST" "$URL"
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c 'import sys, urllib.request; urllib.request.urlretrieve(sys.argv[1], sys.argv[2])' "$URL" "$DEST"
  else
    printf 'A download tool (curl, wget, or python3) is required. Install curl and retry.\\n' >&2
    exit 1
  fi
}

sha256_file() {
  FILE="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$FILE" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$FILE" | awk '{print $1}'
  elif command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha256 "$FILE" | awk '{print $NF}'
  else
    printf 'Cannot verify SHA-256 checksum (need sha256sum, shasum, or openssl).\\n' >&2
    exit 1
  fi
}

node_major_version() {
  CAND="$1"
  [ -x "$CAND" ] && [ ! -d "$CAND" ] || return 1
  MAJOR="$("$CAND" -p "process.versions.node.split('.')[0]" 2>/dev/null || true)"
  case "$MAJOR" in
    ''|*[!0-9]*) return 1 ;;
  esac
  printf '%s' "$MAJOR"
}

find_compatible_node() {
  BEST_20=""
  CHECK_LIST="$MANAGED_NODE_DIR/bin/node"
  SYS_NODE="$(command -v node 2>/dev/null || true)"
  [ -n "$SYS_NODE" ] && CHECK_LIST="$CHECK_LIST
$SYS_NODE"
  CHECK_LIST="$CHECK_LIST
$HOME/.local/bin/node
/opt/homebrew/bin/node
/usr/local/bin/node
$HOME/.volta/bin/node"

  OLD_IFS="$IFS"
  IFS='
'
  for CAND in $CHECK_LIST; do
    IFS="$OLD_IFS"
    [ -n "$CAND" ] || continue
    MAJOR="$(node_major_version "$CAND" || true)"
    [ -n "$MAJOR" ] || continue
    if [ "$MAJOR" -ge 22 ]; then
      printf '%s' "$CAND"
      return 0
    fi
    if [ "$MAJOR" -ge 20 ] && [ -z "$BEST_20" ]; then
      BEST_20="$CAND"
    fi
  done
  IFS="$OLD_IFS"

  for GLOB_DIR in "$HOME/.nvm/versions/node" "$HOME/.fnm/node-versions" "$HOME/.local/share/fnm/node-versions" "$HOME/.local/share/mise/installs/node"; do
    [ -d "$GLOB_DIR" ] || continue
    for CAND in "$GLOB_DIR"/*/bin/node "$GLOB_DIR"/*/installation/bin/node; do
      [ -x "$CAND" ] || continue
      MAJOR="$(node_major_version "$CAND" || true)"
      [ -n "$MAJOR" ] || continue
      if [ "$MAJOR" -ge 22 ]; then
        printf '%s' "$CAND"
        return 0
      fi
      if [ "$MAJOR" -ge 20 ] && [ -z "$BEST_20" ]; then
        BEST_20="$CAND"
      fi
    done
  done

  if [ -n "$BEST_20" ]; then
    printf '%s' "$BEST_20"
    return 0
  fi
  return 1
}

is_musl_linux() {
  [ "$OS_NAME" = "linux" ] || return 1
  if [ -f /etc/alpine-release ]; then return 0; fi
  if ldd --version 2>&1 | grep -qi musl; then return 0; fi
  return 1
}

install_local_node() {
  command -v tar >/dev/null 2>&1 || {
    printf 'tar is required to install the local Node.js runtime. Install tar and retry.\\n' >&2
    exit 1
  }

  ARCH_RAW="$(uname -m 2>/dev/null || echo unknown)"
  case "$ARCH_RAW" in
    x86_64|amd64) ARCH_NAME="x64" ;;
    aarch64|arm64) ARCH_NAME="arm64" ;;
    armv7l|armv7) ARCH_NAME="armv7l" ;;
    *)
      printf 'Unsupported CPU architecture for automatic Node.js install: %s. Install Node.js 20+ manually and retry.\\n' "$ARCH_RAW" >&2
      exit 1
      ;;
  esac

  BASE_URL="https://nodejs.org/dist/latest-v24.x"
  SUFFIX="\${OS_NAME}-\${ARCH_NAME}.tar.gz"
  if is_musl_linux; then
    BASE_URL="https://unofficial-builds.nodejs.org/download/release/latest-v24.x"
    SUFFIX="linux-\${ARCH_NAME}-musl.tar.gz"
  fi

  TMP_WORK="$(mktemp -d "\${TMPDIR:-/tmp}/getbased-node-XXXXXX")"
  trap 'rm -rf "$TMP_WORK"' EXIT

  printf 'Installing user-local Node.js 24 LTS (%s-%s)...\\n' "$OS_NAME" "$ARCH_NAME" >&2
  fetch_to_file "$BASE_URL/SHASUMS256.txt" "$TMP_WORK/SHASUMS256.txt"
  LINE="$(grep -E "^[0-9a-f]{64}  node-v24\\.[0-9]+\\.[0-9]+-\${SUFFIX}\$" "$TMP_WORK/SHASUMS256.txt" | head -n 1 || true)"
  if [ -z "$LINE" ]; then
    printf 'Could not find a Node.js 24 LTS build for %s-%s. Install Node.js 20+ and retry.\\n' "$OS_NAME" "$ARCH_NAME" >&2
    exit 1
  fi
  EXPECTED_SHA="$(printf '%s' "$LINE" | awk '{print $1}')"
  ARCHIVE="$(printf '%s' "$LINE" | awk '{print $2}')"

  fetch_to_file "$BASE_URL/$ARCHIVE" "$TMP_WORK/$ARCHIVE"
  ACTUAL_SHA="$(sha256_file "$TMP_WORK/$ARCHIVE")"
  if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
    printf 'Node.js checksum verification failed (expected %s, got %s).\\n' "$EXPECTED_SHA" "$ACTUAL_SHA" >&2
    exit 1
  fi

  mkdir -p "$RUNTIME_DIR"
  chmod 700 "$RUNTIME_DIR" 2>/dev/null || true
  STAGING_PARENT="$RUNTIME_DIR/.node-stage.$$"
  rm -rf "$STAGING_PARENT"
  mkdir -p "$STAGING_PARENT"
  trap 'rm -rf "$TMP_WORK" "$STAGING_PARENT"' EXIT
  tar -xzf "$TMP_WORK/$ARCHIVE" -C "$STAGING_PARENT"
  EXTRACTED_DIR="$(find "$STAGING_PARENT" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
  [ -n "$EXTRACTED_DIR" ] && [ -x "$EXTRACTED_DIR/bin/node" ] || {
    printf 'Extracted Node.js archive is incomplete.\\n' >&2
    exit 1
  }

  STAGING_DIR="$RUNTIME_DIR/node.tmp.$$"
  rm -rf "$STAGING_DIR"
  mv "$EXTRACTED_DIR" "$STAGING_DIR"
  rm -rf "$MANAGED_NODE_DIR"
  mv "$STAGING_DIR" "$MANAGED_NODE_DIR"
  rm -rf "$TMP_WORK" "$STAGING_PARENT"
  trap - EXIT
  printf 'Installed local Node.js %s\\n' "$("$MANAGED_NODE_DIR/bin/node" -v)" >&2
  printf '%s' "$MANAGED_NODE_DIR/bin/node"
}

NODE_BIN="$(find_compatible_node || true)"
if [ -z "$NODE_BIN" ]; then
  NODE_BIN="$(install_local_node)"
fi
prepend_path_if_dir "$(dirname "$NODE_BIN")"
export PATH

INSTALLED_BUNDLE="$RUNTIME_DIR/getbased-companion.mjs"
BUNDLE_TMP_DIR=""
BUNDLE_PATH="$INSTALLED_BUNDLE"

cleanup_bundle_tmp() {
  [ -n "$BUNDLE_TMP_DIR" ] && rm -rf "$BUNDLE_TMP_DIR"
}

download_temp_bundle() {
  BUNDLE_TMP_DIR="$(mktemp -d "\${TMPDIR:-/tmp}/getbased-companion.XXXXXX")"
  chmod 700 "$BUNDLE_TMP_DIR"
  trap cleanup_bundle_tmp EXIT
  TEMP_BUNDLE="$BUNDLE_TMP_DIR/getbased-companion.mjs"
  fetch_to_file "$ORIGIN/getbased-companion.mjs" "$TEMP_BUNDLE"
  chmod 700 "$TEMP_BUNDLE"
  BUNDLE_PATH="$TEMP_BUNDLE"
}

case "$ACTION" in
  start|stop|restart|status|pair|uninstall)
    if [ -f "$INSTALLED_BUNDLE" ]; then
      BUNDLE_PATH="$INSTALLED_BUNDLE"
    else
      download_temp_bundle
    fi
    ;;
  *)
    download_temp_bundle
    ;;
esac

if [ -n "$BUNDLE_TMP_DIR" ]; then
  # shellcheck disable=SC2086
  "$NODE_BIN" "$BUNDLE_PATH" "$ACTION" $EXTRA_ARGS
  exit 0
fi

# shellcheck disable=SC2086
exec "$NODE_BIN" "$BUNDLE_PATH" "$ACTION" $EXTRA_ARGS
`;
}

export function renderWindowsCompanionInstaller(): string {
  return `# getbased Companion bootstrap installer for Windows (PowerShell 5.1+ & 7+).
# Ensures Node.js 20+ is available (installing verified user-local Node.js 24 LTS
# if needed), downloads getbased-companion.mjs, and runs the requested action.
param(
  [ValidateSet('run','install','start','stop','restart','status','pair','uninstall','help')]
  [string]$Action = 'install',
  [string]$Origin = $(if ($env:GETBASED_COMPANION_ORIGIN) { $env:GETBASED_COMPANION_ORIGIN } else { 'https://app.getbased.health' }),
  [switch]$DryRun,
  [switch]$Manage
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {
  # Modern .NET runtimes negotiate TLS 1.2/1.3 automatically.
}

$Origin = $Origin.TrimEnd('/')
if ($Origin -notmatch '^(https://[^\\s]+$|http://(127\\.0\\.0\\.1|localhost|\\[::1\\])(:\\d+)?$)') {
  throw "Refusing untrusted companion origin: $Origin"
}

$localAppData = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $env:USERPROFILE 'AppData\\Local' }
$runtimeDir = Join-Path $localAppData 'getbased\\companion'
$managedNodeDir = Join-Path $runtimeDir 'node'

function Add-SessionPath([string]$dir) {
  if ($dir -and (Test-Path -LiteralPath $dir -PathType Container)) {
    $parts = $env:PATH -split ';'
    if (-not ($parts | Where-Object { $_.TrimEnd('\\') -ieq $dir.TrimEnd('\\') })) {
      $env:PATH = "$env:PATH;$dir"
    }
  }
}

foreach ($candidateDir in @(
  (Join-Path $env:APPDATA 'npm'),
  (Join-Path $env:USERPROFILE '.local\\bin'),
  (Join-Path $env:USERPROFILE '.opencode\\bin'),
  (Join-Path $env:USERPROFILE '.grok\\bin'),
  (Join-Path $env:USERPROFILE '.openclaw\\bin'),
  (Join-Path $env:USERPROFILE '.antigravity\\bin'),
  (Join-Path $localAppData 'Programs\\antigravity\\bin'),
  $runtimeDir
)) {
  Add-SessionPath $candidateDir
}

function Invoke-SafeDownload([string]$Url, [string]$OutFile) {
  if ($PSVersionTable.PSVersion.Major -lt 6) {
    Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $OutFile
  } else {
    Invoke-WebRequest -Uri $Url -OutFile $OutFile
  }
}

function Get-NodeMajor([string]$NodeExe) {
  if (-not $NodeExe -or -not (Test-Path -LiteralPath $NodeExe -PathType Leaf)) { return 0 }
  try {
    $raw = & $NodeExe -p "process.versions.node.split('.')[0]" 2>$null
    $major = 0
    if ([int]::TryParse(($raw | Select-Object -First 1).ToString().Trim(), [ref]$major)) { return $major }
  } catch {}
  return 0
}

function Find-CompatibleNode {
  $best20 = ''
  $candidates = New-Object System.Collections.Generic.List[string]
  $managedNodeExe = Join-Path $managedNodeDir 'node.exe'
  if ($Action -ne 'uninstall') { $candidates.Add($managedNodeExe) }
  $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source) { $candidates.Add($cmd.Source) }
  foreach ($known in @(
    'C:\\Program Files\\nodejs\\node.exe',
    (Join-Path $localAppData 'Programs\\nodejs\\node.exe'),
    'C:\\Program Files (x86)\\nodejs\\node.exe',
    (Join-Path $env:USERPROFILE '.volta\\bin\\node.exe')
  )) {
    if ($known) { $candidates.Add($known) }
  }
  if ($Action -eq 'uninstall') { $candidates.Add($managedNodeExe) }

  foreach ($cand in $candidates) {
    $major = Get-NodeMajor $cand
    if ($major -ge 22) { return $cand }
    if ($major -ge 20 -and -not $best20) { $best20 = $cand }
  }
  return $best20
}

function Get-WindowsArch {
  try {
    $osArch = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString().ToLowerInvariant()
    if ($osArch -eq 'arm64') { return 'arm64' }
    if ($osArch -eq 'x64') { return 'x64' }
  } catch {}
  $arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
  if ($arch -match 'ARM64') { return 'arm64' }
  return 'x64'
}

function Install-LocalNode {
  $arch = Get-WindowsArch
  $baseUrl = 'https://nodejs.org/dist/latest-v24.x'
  $tempWork = Join-Path $env:TEMP ("getbased-node-" + [guid]::NewGuid().ToString('N'))
  $extractDir = $null
  $stagingDir = $null
  New-Item -ItemType Directory -Path $tempWork -Force | Out-Null
  try {
    Write-Host "Installing user-local Node.js 24 LTS (win-$arch)..."
    $shasumsPath = Join-Path $tempWork 'SHASUMS256.txt'
    Invoke-SafeDownload "$baseUrl/SHASUMS256.txt" $shasumsPath
    $pattern = "^([0-9a-fA-F]{64})\\s+(node-v24\\.\\d+\\.\\d+-win-$arch\\.zip)$"
    $matchLine = Get-Content -LiteralPath $shasumsPath | Where-Object { $_ -match $pattern } | Select-Object -First 1
    if (-not $matchLine -or $matchLine -notmatch $pattern) {
      throw "Could not find a Node.js 24 LTS build for win-$arch. Install Node.js 20+ manually and retry."
    }
    $expectedSha = $Matches[1].ToLowerInvariant()
    $archive = $Matches[2]
    $zipPath = Join-Path $tempWork $archive
    Invoke-SafeDownload "$baseUrl/$archive" $zipPath

    $actualSha = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualSha -ne $expectedSha) {
      throw "Node.js checksum verification failed (expected $expectedSha, got $actualSha)."
    }

    New-Item -ItemType Directory -Path $runtimeDir -Force | Out-Null
    $extractDir = Join-Path $runtimeDir (".node-stage-" + [guid]::NewGuid().ToString('N'))
    Expand-Archive -LiteralPath $zipPath -DestinationPath $extractDir -Force
    $extracted = Get-ChildItem -LiteralPath $extractDir -Directory | Select-Object -First 1
    if (-not $extracted -or -not (Test-Path -LiteralPath (Join-Path $extracted.FullName 'node.exe') -PathType Leaf)) {
      throw 'Extracted Node.js archive is incomplete.'
    }

    $stagingDir = Join-Path $runtimeDir ("node.tmp-" + [guid]::NewGuid().ToString('N'))
    Move-Item -LiteralPath $extracted.FullName -Destination $stagingDir
    if (Test-Path -LiteralPath $managedNodeDir) {
      Remove-Item -LiteralPath $managedNodeDir -Recurse -Force
    }
    Move-Item -LiteralPath $stagingDir -Destination $managedNodeDir
    $stagingDir = $null
    $nodeExe = Join-Path $managedNodeDir 'node.exe'
    $ver = & $nodeExe -v
    Write-Host "Installed local Node.js $ver"
    return $nodeExe
  } finally {
    Remove-Item -LiteralPath $tempWork -Recurse -Force -ErrorAction SilentlyContinue
    if ($extractDir) {
      Remove-Item -LiteralPath $extractDir -Recurse -Force -ErrorAction SilentlyContinue
    }
    if ($stagingDir) {
      Remove-Item -LiteralPath $stagingDir -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
}

$nodeExe = Find-CompatibleNode
if (-not $nodeExe) {
  $nodeExe = Install-LocalNode
}
$nodeDir = Split-Path -Parent $nodeExe
$env:PATH = "$nodeDir;$env:PATH"

$installedBundle = Join-Path $runtimeDir 'getbased-companion.mjs'
$tempBundleDir = $null
$bundlePath = $installedBundle
$runNodeExe = $nodeExe

try {
  if ($Action -eq 'uninstall' -and $nodeExe.StartsWith($runtimeDir + '\\', [System.StringComparison]::OrdinalIgnoreCase)) {
    $tempBundleDir = Join-Path $env:TEMP ('getbased-companion-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $tempBundleDir -Force | Out-Null
    $runNodeExe = Join-Path $tempBundleDir 'node.exe'
    Copy-Item -LiteralPath $nodeExe -Destination $runNodeExe -Force
  }
  if ($Action -in @('start','stop','restart','status','pair','uninstall') -and (Test-Path -LiteralPath $installedBundle -PathType Leaf)) {
    if ($Action -eq 'uninstall' -and $tempBundleDir) {
      $bundlePath = Join-Path $tempBundleDir 'getbased-companion.mjs'
      Copy-Item -LiteralPath $installedBundle -Destination $bundlePath -Force
    } else {
      $bundlePath = $installedBundle
    }
  } else {
    if (-not $tempBundleDir) {
      $tempBundleDir = Join-Path $env:TEMP ('getbased-companion-' + [guid]::NewGuid().ToString('N'))
      New-Item -ItemType Directory -Path $tempBundleDir -Force | Out-Null
    }
    $bundlePath = Join-Path $tempBundleDir 'getbased-companion.mjs'
    Invoke-SafeDownload "$Origin/getbased-companion.mjs" $bundlePath
  }

  $nodeArgs = @($bundlePath, $Action)
  if ($DryRun) { $nodeArgs += '--dry-run' }
  if ($Manage) { $nodeArgs += '--manage' }

  & $runNodeExe @nodeArgs
  $exitCode = $LASTEXITCODE
} finally {
  if ($tempBundleDir) {
    Remove-Item -LiteralPath $tempBundleDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}

if ($exitCode -eq 0 -and $Action -eq 'uninstall' -and -not $DryRun) {
  if (Test-Path -LiteralPath $runtimeDir) {
    Remove-Item -LiteralPath $runtimeDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}

if ($exitCode -eq 0 -and $Action -eq 'install' -and -not $DryRun) {
  try {
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $entries = if ($userPath) { $userPath -split ';' | Where-Object { $_ } } else { @() }
    if (-not ($entries | Where-Object { $_.TrimEnd('\\') -ieq $runtimeDir.TrimEnd('\\') })) {
      $nextPath = (@($entries) + @($runtimeDir)) -join ';'
      [Environment]::SetEnvironmentVariable('Path', $nextPath, 'User')
    }
  } catch {
    # Non-fatal if user environment registry is restricted.
  }
}

exit $exitCode
`;
}
