#!/usr/bin/env bun
/**
 * Keeps scripts/setup.sh and scripts/setup.ps1 in step.
 *
 * The two scripts are the same dev-environment entry point on POSIX and
 * Windows, and each header says so. This check fails when an option or an
 * authority (bun pin, lockfile, native library name) exists in one but not the
 * other, which is exactly what drifts when only one side is edited.
 *
 * Run: bun scripts/check-setup-parity.ts
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const ROOT = join(import.meta.dir, '..')
const sh = readFileSync(join(ROOT, 'scripts', 'setup.sh'), 'utf8')
const ps1 = readFileSync(join(ROOT, 'scripts', 'setup.ps1'), 'utf8')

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
  ['--install-only', '-InstallOnly'],
  ['--skip-native', '-SkipNative'],
  ['--help', '-Help'],
]
for (const [shOption, psOption] of OPTIONS) {
  check(
    `${shOption} / ${psOption} exists in both scripts`,
    sh.includes(shOption) && ps1.includes(psOption),
  )
}

// Both read the Bun pin from package.json and install from bun.lock.
check('both read the packageManager pin', sh.includes('packageManager') && ps1.includes('packageManager'))
check('both install from bun.lock', sh.includes('bun.lock') && ps1.includes('bun.lock'))
check('both use a frozen lockfile', sh.includes('--frozen-lockfile') && ps1.includes('--frozen-lockfile'))

// The FFI bridge loads this exact Windows library name.
check('both name the Windows native library', sh.includes('fang_utils.dll') && ps1.includes('fang_utils.dll'))

// A missing Bun is the first-run failure users hit; both must point at bun.sh.
check('both point at bun.sh when bun is missing', sh.includes('bun.sh') && ps1.includes('bun.sh'))

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
