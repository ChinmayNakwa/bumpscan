<#
.SYNOPSIS
  Install bumpscan from a release tarball (Windows PowerShell 5.1+).
.PARAMETER Package
  Path to bumpscan-<version>.tgz. Optional.
#>
param([string]$Package)

$ErrorActionPreference = 'Stop'
$Repo = 'ChinmayNakwa/bumpscan'
$ReleasesUrl = "https://github.com/$Repo/releases"

function Fail($msg) { Write-Host "error: $msg" -ForegroundColor Red; exit 1 }

# 1. Node 20 or newer
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Fail 'Node.js is not installed. Install Node 20 or newer from https://nodejs.org and run this script again.'
}
$nodeVersion = (& node -v).Trim()
$nodeMajor = [int](($nodeVersion.TrimStart('v')).Split('.')[0])
if ($nodeMajor -lt 20) {
  Fail "Node $nodeVersion is too old. Install Node 20 or newer from https://nodejs.org and run this script again."
}
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { Fail 'npm was not found. Reinstall Node from https://nodejs.org.' }
Write-Host "Node $nodeVersion found."

# 2. Find the package
function Get-Newest([string]$Dir) {
  if (-not $Dir -or -not (Test-Path -LiteralPath $Dir -PathType Container)) { return $null }
  $f = Get-ChildItem -LiteralPath $Dir -Filter 'bumpscan-*.tgz' -File -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($f) { return $f.FullName }
  return $null
}

$pkg = $null
if ($Package) {
  if (-not (Test-Path -LiteralPath $Package -PathType Leaf)) { Fail "package not found: $Package" }
  $pkg = (Resolve-Path -LiteralPath $Package).Path
} else {
  $pkg = Get-Newest (Get-Location).Path
  if (-not $pkg) { $pkg = Get-Newest (Join-Path $HOME 'Downloads') }
  if (-not $pkg -and (Get-Command gh -ErrorAction SilentlyContinue)) {
    $ghOk = $false
    try { & gh auth status *> $null; $ghOk = ($LASTEXITCODE -eq 0) } catch { $ghOk = $false }
    if ($ghOk) {
      $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("bumpscan-" + [guid]::NewGuid().ToString('N'))
      New-Item -ItemType Directory -Path $tmp | Out-Null
      Write-Host 'Downloading the latest release with gh...'
      try {
        & gh release download --repo $Repo --pattern 'bumpscan-*.tgz' --dir $tmp
        if ($LASTEXITCODE -eq 0) { $pkg = Get-Newest $tmp }
      } catch { $pkg = $null }
    }
  }
  if (-not $pkg) {
    Write-Host 'error: no bumpscan-*.tgz found in the current folder or in Downloads.' -ForegroundColor Red
    Write-Host "Download bumpscan-<version>.tgz from $ReleasesUrl"
    Write-Host 'then run: powershell -ExecutionPolicy Bypass -File install.ps1 -Package <path-to-tgz>'
    exit 1
  }
}
Write-Host "Installing $pkg"

# 3. Install
& npm install -g "$pkg"
if ($LASTEXITCODE -ne 0) { Fail 'npm install failed.' }
if (Get-Command bumpscan -ErrorAction SilentlyContinue) {
  & bumpscan --version
} else {
  Write-Host "Installed, but 'bumpscan' is not on PATH yet. Open a new terminal, or add the folder from 'npm prefix -g' to PATH." -ForegroundColor Yellow
}

# 4. Optional: uv, for PyPI scans
if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
  Write-Host ''
  Write-Host 'uv was not found. It is only needed for PyPI scans. To install it:'
  Write-Host '  powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"'
}

# 5. Next steps
Write-Host @'

Next steps:
  1. Set your SubQ API key for this shell:
       $env:SUBQ_API_KEY = "..."
  2. See which dependencies have newer releases:
       bumpscan outdated
  3. Try a dry run (no API call):
       bumpscan scan <pkg> --dry-run
'@
