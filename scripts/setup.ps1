# setup.ps1 - Windows PowerShell setup
# Usage: .\scripts\setup.ps1

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Split-Path -Parent $ScriptDir
$SrcDir = Join-Path $RepoRoot "src"

Write-Host "==== tldv-knowledge-sync setup ====" -ForegroundColor Cyan

# Node check
try {
    $nodeVer = (node --version) -replace '^v', ''
    $major = [int]($nodeVer -split '\.')[0]
    if ($major -lt 20) {
        Write-Warning "Node.js $nodeVer detected. v20+ recommended."
    }
    Write-Host "v Node.js v$nodeVer" -ForegroundColor Green
} catch {
    Write-Host "x Node.js not found. Install from https://nodejs.org/ (v20 LTS or later)" -ForegroundColor Red
    exit 1
}

# clasp check
try {
    $claspVer = (clasp --version)
    Write-Host "v clasp $claspVer" -ForegroundColor Green
} catch {
    Write-Host "Installing @google/clasp..."
    npm install -g @google/clasp
}

# Working directory
if (-not (Test-Path "$SrcDir\appsscript.json")) {
    Write-Host "x $SrcDir\appsscript.json not found." -ForegroundColor Red
    exit 1
}

Set-Location $SrcDir
Write-Host "Working directory: $(Get-Location)"

# Config.gs check
if ((Get-Content "Config.gs" -Raw) -match "NOTION_PARENT_PAGE_ID: 'xxxxxxxx") {
    Write-Host ""
    Write-Host "[!] Config.gs still has placeholder IDs." -ForegroundColor Yellow
    Write-Host "    Edit src\Config.gs and replace the 4 NOTION_*_ID values with your own."
    Write-Host "    See docs\IMPLEMENTATION_MANUAL.md Phase 3 for ID retrieval."
    exit 1
}

# Webhook secret suggestion
Write-Host ""
Write-Host "[*] Your Webhook secret (save this somewhere safe, use in Phase 5):" -ForegroundColor Cyan
$bytes = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$secret = [BitConverter]::ToString($bytes) -replace '-', '' | ForEach-Object { $_.ToLower() }
Write-Host $secret

Write-Host ""
Write-Host "v Pre-flight check passed." -ForegroundColor Green
Write-Host ""
Write-Host "Next steps (see docs\IMPLEMENTATION_MANUAL.md):"
Write-Host "  1. Phase 1: Get tl:dv API key"
Write-Host "  2. Phase 2: Create Notion Integration"
Write-Host "  3. Phase 3: Create Notion DB schema"
Write-Host "  4. Phase 4: Connect Integration to DBs"
Write-Host "  5. Back here: clasp create + clasp push --force"
Write-Host "  6. Phase 8-13: Continue in GAS editor"
