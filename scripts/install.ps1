# ============================================================================
# Fang installer (Windows) - the PowerShell counterpart of scripts/install.sh.
#
# Installs a released Fang CLI archive, or a local binary:
#
#   .\scripts\install.ps1                          # latest GitHub release
#   .\scripts\install.ps1 -Version 0.0.49          # a specific release
#   .\scripts\install.ps1 -Binary .\fang.exe       # from a local binary
#   .\scripts\install.ps1 -InstallDir C:\fang\bin  # elsewhere
#
# Release archives are fang-<target>.zip, published with SHA256SUMS on GitHub
# releases. The target mirrors the release pipeline: <os>-<arch>[-baseline].
#
# The default install directory is %USERPROFILE%\.fang\bin
# (FANG_INSTALL_DIR overrides; FANG_RELEASE_REPO points at another repo).
# ============================================================================
param(
    [string]$Version,
    [string]$Binary,
    # Aliases take the bash spellings so the two installers accept the same
    # flags; PowerShell matches a parameter name only after the leading dashes.
    [Alias('install-dir')][string]$InstallDir,
    [Alias('no-modify-path')][switch]$NoModifyPath,
    [Alias('print-target')][switch]$PrintTarget,
    [switch]$Help,
    # Catch `--help` and friends so the error is ours, not PowerShell's.
    [Parameter(ValueFromRemainingArguments = $true)][string[]]$Rest
)
$ErrorActionPreference = 'Stop'
# A 57 MB archive streams far faster without a progress record per chunk.
$ProgressPreference = 'SilentlyContinue'

$App = 'fang'
$Repo = if ($env:FANG_RELEASE_REPO) { $env:FANG_RELEASE_REPO } else { 'BlusceLabs/Fang' }
$GitHub = 'https://github.com'

if (-not $InstallDir) {
    $InstallDir = if ($env:FANG_INSTALL_DIR) { $env:FANG_INSTALL_DIR } else { Join-Path $env:USERPROFILE '.fang\bin' }
}

if ($Help -or $Rest -contains '--help' -or $Rest -contains '-h') {
    @'
Fang Installer

Usage: install.ps1 [options]

Options:
  -Help              Display this help message
  -Version <version> Install a specific version (e.g. 0.0.49)
  -Binary <path>     Install from a local binary instead of downloading
  -InstallDir <dir>  Install here instead of the default user bin directory
  -NoModifyPath      Don't add the install directory to your PATH
  -PrintTarget       Print the detected release target and exit

Examples:
  .\scripts\install.ps1
  .\scripts\install.ps1 -Version 0.0.49
  .\scripts\install.ps1 -Binary .\fang.exe
'@ | Write-Host
    return
}
if ($Rest.Count -gt 0) {
    Write-Host "Unknown install option: $($Rest -join ' ')" -ForegroundColor Red
    Write-Host 'PowerShell spells options with a single dash, e.g. -Version instead of --version.'
    Write-Host 'Run scripts/install.ps1 -Help for usage.'
    exit 2
}

# ============================================================================
# Platform detection
# ============================================================================

# PROCESSOR_ARCHITECTURE lies under an emulated shell (x64 on Windows-on-ARM
# reports AMD64); the registry carries the machine's truth. Same source as
# scripts/setup.ps1.
$machineArch = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment').PROCESSOR_ARCHITECTURE
$arch = if ($machineArch -eq 'ARM64') { 'arm64' } else { 'x64' }

# Bun cannot start without AVX2 on x64, so older CPUs get the baseline build.
# 40 is PF_AVX2_INSTRUCTIONS_AVAILABLE.
$needsBaseline = $false
if ($arch -eq 'x64') {
    if (-not ('Win32.Kernel32' -as [type])) {
        Add-Type -MemberDefinition '[DllImport("kernel32.dll")] public static extern bool IsProcessorFeaturePresent(int ProcessorFeature);' -Name Kernel32 -Namespace Win32
    }
    $needsBaseline = -not [Win32.Kernel32]::IsProcessorFeaturePresent(40)
}

$target = "windows-$arch"
if ($needsBaseline) { $target = "$target-baseline" }

if ($PrintTarget) {
    Write-Output $target
    exit 0
}

$filename = "$App-$target.zip"
$installedBinary = "$App.exe"

# ============================================================================
# Install
# ============================================================================

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

$installTmpDir = $null
try {
    if ($Binary) {
        if (-not (Test-Path -Path $Binary)) {
            Write-Host "Error: binary not found at $Binary" -ForegroundColor Red
            exit 1
        }
        $specificVersion = 'local'
        Copy-Item -Force -Path $Binary -Destination (Join-Path $InstallDir $installedBinary)
    } else {
        if ($Version) {
            # Strip a leading v so both "0.0.49" and "v0.0.49" work.
            $specificVersion = $Version -replace '^v', ''
            $baseUrl = "$GitHub/$Repo/releases/download/v$specificVersion"
        } else {
            $specificVersion = 'latest'
            # /releases/latest/download avoids the rate-limited GitHub API.
            $baseUrl = "$GitHub/$Repo/releases/latest/download"
        }

        Write-Host ''
        Write-Host "Installing $App version: $specificVersion ($target)" -ForegroundColor Cyan

        $installTmpDir = Join-Path ([System.IO.Path]::GetTempPath()) "fang_install_$PID"
        New-Item -ItemType Directory -Force -Path $installTmpDir | Out-Null
        $archivePath = Join-Path $installTmpDir $filename

        try {
            Invoke-WebRequest -Uri "$baseUrl/$filename" -OutFile $archivePath -UseBasicParsing -TimeoutSec 300
        } catch {
            Write-Host "Error: download failed for $baseUrl/$filename" -ForegroundColor Red
            Write-Host "  $($_.Exception.Message)"
            if ($_.Exception.Response -and $_.Exception.Response.StatusCode.value__ -eq 404) {
                if ($Version) {
                    Write-Host "  No release v$specificVersion exists in $Repo." -ForegroundColor Yellow
                } else {
                    Write-Host "  The latest release has no asset for target '$target'." -ForegroundColor Yellow
                    Write-Host '  Published Windows targets: windows-x64, windows-x64-baseline, windows-arm64.'
                    Write-Host '  On other hardware build from source instead:'
                    Write-Host '    bun run setup:windows   then   bun run dev'
                }
            }
            exit 1
        }

        # Verify against the release's SHA256SUMS when both are available.
        $expected = $null
        $sumsPath = Join-Path $installTmpDir 'SHA256SUMS'
        try {
            Invoke-WebRequest -Uri "$baseUrl/SHA256SUMS" -OutFile $sumsPath -UseBasicParsing -TimeoutSec 60
            foreach ($line in (Get-Content $sumsPath)) {
                if ($line -match '^([0-9a-fA-F]{64})\s+\*?(.+)$' -and $Matches[2].Trim() -eq $filename) {
                    $expected = $Matches[1].ToLowerInvariant()
                    break
                }
            }
        } catch {
            Write-Host "Warning: could not read SHA256SUMS - $($_.Exception.Message)" -ForegroundColor Yellow
        }

        if (-not $expected) {
            Write-Host "Warning: no checksum published for $filename; skipping verification." -ForegroundColor Yellow
        } else {
            $actual = (Get-FileHash -Path $archivePath -Algorithm SHA256).Hash.ToLowerInvariant()
            if ($actual -ne $expected) {
                Write-Host "Error: checksum mismatch for $filename" -ForegroundColor Red
                exit 1
            }
        }

        Expand-Archive -LiteralPath $archivePath -DestinationPath $installTmpDir -Force

        # The archive layout is release-defined: prefer known locations, then
        # fall back to the first matching executable anywhere in the tree.
        $sourceBinary = $null
        foreach ($candidate in @(
            (Join-Path $installTmpDir $installedBinary),
            (Join-Path $installTmpDir "bin\$installedBinary"),
            (Join-Path $installTmpDir "package\bin\$installedBinary")
        )) {
            if (Test-Path -Path $candidate -PathType Leaf) {
                $sourceBinary = $candidate
                break
            }
        }
        if (-not $sourceBinary) {
            $found = Get-ChildItem -Path $installTmpDir -Recurse -File -Filter $installedBinary | Select-Object -First 1
            if ($found) { $sourceBinary = $found.FullName }
        }
        if (-not $sourceBinary) {
            Write-Host "Error: $installedBinary not found in $filename" -ForegroundColor Red
            exit 1
        }

        Copy-Item -Force -Path $sourceBinary -Destination (Join-Path $InstallDir $installedBinary)
    }

    # ==========================================================================
    # PATH
    # ==========================================================================

    # Windows has no shell rc files to append to; the user PATH registry value
    # is the equivalent of the config files install.sh edits.
    $pathAdded = $false
    $normalizedDir = $InstallDir.TrimEnd('\')
    if (-not $NoModifyPath) {
        $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
        $userEntries = @()
        if ($userPath) { $userEntries = $userPath -split ';' | Where-Object { $_ } }

        if ($userEntries | Where-Object { $_.TrimEnd('\') -eq $normalizedDir }) {
            Write-Host 'Install directory is already on your user PATH.' -ForegroundColor DarkGray
        } else {
            [Environment]::SetEnvironmentVariable('Path', (($userEntries + $InstallDir) -join ';'), 'User')
            $pathAdded = $true
            Write-Host "Added $InstallDir to your user PATH" -ForegroundColor DarkGray
        }

        # Make the summary below true for this session too.
        $sessionEntries = @($env:Path -split ';' | Where-Object { $_ })
        if (-not ($sessionEntries | Where-Object { $_.TrimEnd('\') -eq $normalizedDir })) {
            $env:Path = ($sessionEntries + $InstallDir) -join ';'
        }
    }

    if ($env:GITHUB_ACTIONS -eq 'true' -and $env:GITHUB_PATH) {
        Add-Content -Path $env:GITHUB_PATH -Value $InstallDir
        Write-Host "Added $InstallDir to `$GITHUB_PATH" -ForegroundColor DarkGray
    }

    Write-Host ''
    Write-Host "Fang $specificVersion installed to $(Join-Path $InstallDir $installedBinary)" -ForegroundColor Green
    Write-Host ''
    if ($pathAdded) {
        Write-Host 'Open a new terminal    # Reload PATH'
    }
    Write-Host 'cd <project>           # Open a directory'
    Write-Host 'fang                   # Run the CLI'
    Write-Host ''
} finally {
    if ($installTmpDir -and (Test-Path $installTmpDir)) {
        Remove-Item -Recurse -Force $installTmpDir -ErrorAction SilentlyContinue
    }
}
