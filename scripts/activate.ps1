# Dot-source this file to activate this checkout in the current PowerShell session:
#
#   . .\scripts\activate.ps1
#
# `fang` then runs THIS checkout - a function beats PATH, an alias and the MSIX
# execution alias - and refuses to run outside the worktree. The prompt shows the
# worktree name while active. `deactivate` restores the previous session state.
# There is no environment to sync here (Bun resolves node_modules itself): run
# `bun run setup` first if dependencies are missing.
param(
    [switch]$SkipEncoding
)
$ErrorActionPreference = 'Stop'

if (Test-Path function:deactivate) { deactivate }

# Native commands and cmdlets default to the OEM code page on Windows
# PowerShell 5.1; UTF-8 keeps non-ASCII output and file writes intact.
if (-not $SkipEncoding) {
    $global:_fangSavedConsole = @{
        OutputEncoding = $OutputEncoding
        ConsoleOutput = [System.Console]::OutputEncoding
        ConsoleInput = [System.Console]::InputEncoding
        DefaultEncoding = $PSDefaultParameterValues['*:Encoding']
    }
    $OutputEncoding = [System.Console]::OutputEncoding = [System.Console]::InputEncoding = [System.Text.Encoding]::UTF8
    $PSDefaultParameterValues['*:Encoding'] = 'utf8'
}

$repo = Split-Path $PSScriptRoot -Parent
if (-not (Get-Command bun -ErrorAction SilentlyContinue)) {
    throw 'activate: bun is not on PATH; install Bun first (https://bun.sh)'
}

$global:_fangRepo = $repo

# This checkout, not whichever `fang` PATH finds. It runs only while the shell
# is inside this worktree.
$branch = $null
try { $branch = & git -C $repo rev-parse --abbrev-ref HEAD 2>$null } catch { $branch = $null }
$global:_fangWorktreeName = if ($branch -and $branch -ne 'HEAD') { $branch } else { Split-Path -Leaf $repo }

if (Test-Path function:prompt) {
    $global:_fangSavedPrompt = (Get-Item function:prompt).ScriptBlock
} else {
    $global:_fangSavedPrompt = $null
}

function global:_fangWorktreeHere {
    # Prompt calls this after every command. Keep the user's exit code.
    $saved = $global:LASTEXITCODE
    $top = $null
    try { $top = & git rev-parse --show-toplevel 2>$null } catch { $top = $null }
    $global:LASTEXITCODE = $saved
    if (-not $top) { return $false }
    $here = [System.IO.Path]::GetFullPath($top).TrimEnd('\')
    $root = [System.IO.Path]::GetFullPath($global:_fangRepo).TrimEnd('\')
    return $here.Equals($root, [System.StringComparison]::OrdinalIgnoreCase)
}

function global:fang {
    if (-not (_fangWorktreeHere)) {
        Write-Error "fang: $((Get-Location).Path) is outside $($global:_fangRepo); refusing (the installed command is hidden while this checkout is active)" -ErrorAction Continue
        $global:LASTEXITCODE = 1
        return
    }
    Push-Location -LiteralPath $global:_fangRepo
    try {
        bun run src/entrypoints/cli.tsx @args
    } finally {
        Pop-Location
    }
}

function global:prompt {
    $prefix = ''
    if (_fangWorktreeHere) { $prefix = "($($global:_fangWorktreeName)) " }
    if ($global:_fangSavedPrompt) {
        return $prefix + (& $global:_fangSavedPrompt)
    }
    return "$prefix$($(Get-Location).Path)> "
}

function global:deactivate {
    if ($global:_fangSavedPrompt) {
        Set-Item -Path function:prompt -Value $global:_fangSavedPrompt
    } else {
        Remove-Item function:prompt -ErrorAction SilentlyContinue
    }
    if ($null -ne $global:_fangSavedConsole) {
        $global:OutputEncoding = $global:_fangSavedConsole.OutputEncoding
        [System.Console]::OutputEncoding = $global:_fangSavedConsole.ConsoleOutput
        [System.Console]::InputEncoding = $global:_fangSavedConsole.ConsoleInput
        if ($null -eq $global:_fangSavedConsole.DefaultEncoding) {
            $PSDefaultParameterValues.Remove('*:Encoding')
        } else {
            $PSDefaultParameterValues['*:Encoding'] = $global:_fangSavedConsole.DefaultEncoding
        }
    }
    $global:_fangRepo = $null
    $global:_fangWorktreeName = $null
    $global:_fangSavedPrompt = $null
    $global:_fangSavedConsole = $null
    Remove-Item function:deactivate, function:fang, function:_fangWorktreeHere -ErrorAction SilentlyContinue
}
