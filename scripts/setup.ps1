# ============================================================================
# Fang Setup Script (Windows) - THE dev-environment entry point from PowerShell.
# ============================================================================
# Sets up a fresh clone:
#   1. Reads the Bun pin from package.json (packageManager) - the pin and the
#      lockfiles are the only authority; no curl|sh, no `bun update`.
#   2. Installs dependencies with `bun install --frozen-lockfile`
#      (hash-verified through bun.lock).
#   3. Builds the optional native helper when cargo is available (locked
#      against crates/fang-utils/Cargo.lock); otherwise the TypeScript
#      fallback is used.
#   4. Points you at `bun run dev`.
#
# Counterpart of scripts/setup.sh; keep the two in step.
# ============================================================================
param(
    [switch]$InstallOnly,
    [switch]$SkipNative,
    [switch]$Help,
    # Catch `--help` and friends so the error is ours, not PowerShell's.
    [Parameter(ValueFromRemainingArguments = $true)][string[]]$Rest
)
$ErrorActionPreference = 'Stop'

if ($Help -or $Rest -contains '--help' -or $Rest -contains '-h') {
    @'
Fang setup - prepare a fresh checkout.

Usage: scripts/setup.ps1 [-InstallOnly] [-SkipNative] [-Help]

Options:
  -InstallOnly   Install dependencies and exit (skips the native helper)
  -SkipNative    Install dependencies but skip the optional Rust helper
  -Help          Show this help

Requires bun on PATH (https://bun.sh). Dependencies come from bun.lock with
`bun install --frozen-lockfile`; the optional native helper needs cargo.
'@ | Write-Host
    return
}
if ($Rest.Count -gt 0) {
    Write-Host "Unknown setup option: $($Rest -join ' ')" -ForegroundColor Red
    Write-Host 'Run scripts/setup.ps1 -Help for usage.'
    exit 2
}

Write-Host ''
Write-Host 'Fang Setup' -ForegroundColor Cyan
Write-Host ''

$repo = Split-Path $PSScriptRoot -Parent
Push-Location $repo
try {
    # -- Platform ------------------------------------------------------------
    # PROCESSOR_ARCHITECTURE lies under an emulated shell (x64 on WoA reports
    # AMD64); the registry carries the machine's truth.
    $machineArch = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment').PROCESSOR_ARCHITECTURE
    $arch = if ($machineArch -eq 'ARM64') { 'arm64' } else { 'x64' }
    $target = "win32-$arch"

    # -- Bun pin - package.json is the only authority ------------------------
    $packageJsonPath = Join-Path $repo 'package.json'
    if (-not (Test-Path $packageJsonPath)) { throw 'package.json not found' }
    if (-not (Test-Path (Join-Path $repo 'bun.lock'))) { throw 'bun.lock not found' }

    $packageJson = Get-Content -Raw $packageJsonPath | ConvertFrom-Json
    $pinnedBun = ($packageJson.packageManager -split '@')[-1]
    if (-not $pinnedBun) { throw 'no bun pin in package.json' }

    if (-not (Get-Command bun -ErrorAction SilentlyContinue)) {
        Write-Host 'bun not found on PATH' -ForegroundColor Red
        Write-Host '  Install Bun from https://bun.sh, then re-run setup.'
        exit 1
    }

    $runningBun = (& bun --version | Out-String).Trim()
    Write-Host "Platform $target, bun $runningBun (pinned $pinnedBun)" -ForegroundColor Cyan
    if ($runningBun -ne $pinnedBun) {
        # Bun cannot replace itself while this script runs, so the pin is a
        # warning here rather than a staged download.
        Write-Host "! package.json pins bun $pinnedBun (packageManager); running $runningBun. CI uses the pin." -ForegroundColor Yellow
    }

    # -- Dependencies - frozen to bun.lock -----------------------------------
    Write-Host 'Installing dependencies from bun.lock...' -ForegroundColor Cyan
    Write-Host '(first run on a fresh checkout can take a minute)'
    & bun install --frozen-lockfile
    if ($LASTEXITCODE -ne 0) {
        Write-Host 'install failed - the lockfile is the authority.' -ForegroundColor Red
        throw "If you just changed dependencies, run 'bun install' once to update bun.lock, then re-run setup."
    }
    Write-Host 'Dependencies installed (frozen lockfile)' -ForegroundColor Green

    if ($InstallOnly) { return }

    # -- Optional native helper ---------------------------------------------
    if ($SkipNative) {
        Write-Host 'Skipping the native helper (-SkipNative).' -ForegroundColor Cyan
    } elseif (Get-Command cargo -ErrorAction SilentlyContinue) {
        Write-Host 'Building the optional native helper...' -ForegroundColor Cyan
        Push-Location (Join-Path $repo 'crates/fang-utils')
        try {
            & cargo build --locked --release
            if ($LASTEXITCODE -ne 0) {
                Write-Host '! Native build failed - the TypeScript fallback will be used.' -ForegroundColor Yellow
            }
        } finally {
            Pop-Location
        }
    } else {
        Write-Host 'cargo not found - skipping native build (the TypeScript fallback will be used).' -ForegroundColor Cyan
    }

    # The FFI bridge loads target/release first, then target/debug; report what
    # the CLI will actually find so a skipped or failed build is visible here.
    $nativeLib = Join-Path $repo 'crates/fang-utils/target/release/fang_utils.dll'
    if (Test-Path $nativeLib) {
        Write-Host "Native helper available ($nativeLib)" -ForegroundColor Green
    } else {
        Write-Host 'Native helper not built - Fang will use the TypeScript fallback.' -ForegroundColor Cyan
    }

    # -- Done ----------------------------------------------------------------
    Write-Host ''
    Write-Host 'Setup complete!' -ForegroundColor Green
    Write-Host ''
    Write-Host 'Next steps:'
    Write-Host ''
    Write-Host '  bun run dev        # run the CLI from source'
    Write-Host '  bun run typecheck  # type gate before a pull request'
    Write-Host '  bun run check      # offline check suite'
    Write-Host ''
} finally {
    Pop-Location
}
