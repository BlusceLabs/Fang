#!/usr/bin/env bun
/**
 * Keeps scripts/install.sh and scripts/install.ps1 in step.
 *
 * The two scripts are the same release installer on POSIX and Windows, and
 * each header says so. This check fails when an option or an agreement
 * (default install directory, repo, checksum verification, archive naming)
 * exists in one but not the other, which is exactly what drifts when only
 * one side is edited.
 *
 * Run: bun scripts/check-installer-parity.ts
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const ROOT = join(import.meta.dir, '..')
const sh = readFileSync(join(ROOT, 'scripts', 'install.sh'), 'utf8')
const ps1 = readFileSync(join(ROOT, 'scripts', 'install.ps1'), 'utf8')

let failures = 0
function check(name: string, condition: boolean): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}`)
  }
}

// Options are documented with the bash spelling first and the PowerShell
// spelling in parentheses, so the pairs are explicit.
const OPTIONS: Array<[string, string]> = [
  ['--version', '-Version'],
  ['--binary', '-Binary'],
  ['--install-dir', '-InstallDir'],
  ['--no-modify-path', '-NoModifyPath'],
  ['--print-target', '-PrintTarget'],
  ['--help', '-Help'],
]
for (const [shOption, psOption] of OPTIONS) {
  check(
    `${shOption} / ${psOption} exists in both scripts`,
    sh.includes(shOption) && ps1.includes(psOption),
  )
}

// Both install into the same default directory so a user who switches shells
// keeps the same binary.
check(
  'both default to the user .fang/bin directory',
  sh.includes('.fang/bin') && ps1.includes('.fang\\bin'),
)

// FANG_INSTALL_DIR and FANG_RELEASE_REPO are the documented overrides.
check(
  'both honour FANG_INSTALL_DIR',
  sh.includes('FANG_INSTALL_DIR') && ps1.includes('FANG_INSTALL_DIR'),
)
check(
  'both honour FANG_RELEASE_REPO',
  sh.includes('FANG_RELEASE_REPO') && ps1.includes('FANG_RELEASE_REPO'),
)

// Archives are named fang-<target> with a per-OS extension, and both fetch
// SHA256SUMS beside them.
check(
  'both build the archive name from the target',
  sh.includes('$APP-$target') && ps1.includes('$App-$target'),
)
check(
  'both verify against SHA256SUMS',
  sh.includes('SHA256SUMS') && ps1.includes('SHA256SUMS'),
)

// The default install goes through the redirect, not the rate-limited API.
check(
  'both use the /releases/latest redirect',
  sh.includes('releases/latest/download') &&
    ps1.includes('releases/latest/download'),
)

// Both detect the CPU baseline fallback; installers must not 404 on the
// targets the release workflow publishes.
check(
  'both handle the baseline target suffix',
  sh.includes('baseline') && ps1.includes('baseline'),
)
check(
  'install.sh handles musl targets',
  sh.includes('musl') && sh.includes('-musl'),
)
check(
  'install.ps1 handles Windows ARM64 targets',
  ps1.includes('arm64') && ps1.includes('windows-arm64'),
)

if (failures > 0) {
  console.error(`\n${failures} installer parity failure(s)`)
  process.exit(1)
}
console.log('\ninstaller parity: all checks passed')
