#!/usr/bin/env bun
/**
 * Self-checks for interrupted-update repair (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Sandboxes the XDG directories in a temp folder, plants the leftovers a
 * killed update would produce, and verifies repairInstallState() cleans them
 * without touching a valid installed version.
 *
 * Run: bun scripts/check-installer-repair.ts
 */

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

let failures = 0
function check(name: string, condition: boolean): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}`)
  }
}

// Sandbox all XDG roots + HOME before the installer reads them.
const sandbox = mkdtempSync(join(tmpdir(), 'fang-repair-'))
process.env.HOME = sandbox
process.env.XDG_DATA_HOME = join(sandbox, 'data')
process.env.XDG_CACHE_HOME = join(sandbox, 'cache')
process.env.XDG_STATE_HOME = join(sandbox, 'state')

const versions = join(sandbox, 'data', 'claude', 'versions')
const staging = join(sandbox, 'cache', 'claude', 'staging')
const locks = join(sandbox, 'state', 'claude', 'locks')
const binDir = join(sandbox, '.local', 'bin')
// The installer's executable name differs by platform (claude.exe on Windows).
const binaryName = process.platform === 'win32' ? 'claude.exe' : 'claude'
const backupName = `${binaryName}.old.123`
for (const dir of [versions, staging, locks, binDir]) mkdirSync(dir, { recursive: true })

// A killed update leaves:
writeFileSync(join(versions, '1.0.0.tmp.123.456'), 'half written') // partial binary
writeFileSync(join(versions, '1.0.0'), '') // zero-byte placeholder
writeFileSync(join(versions, '1.0.1'), 'valid binary') // fully installed
writeFileSync(join(staging, '1.0.1'), 'leftover download') // staging leftover
writeFileSync(join(binDir, backupName), 'old exe') // exe backup
writeFileSync(
  join(locks, '1.0.0.lock'),
  JSON.stringify({ pid: 999999, version: '1.0.0', execPath: 'x', acquiredAt: new Date().toISOString() }),
)

const { repairInstallState } = await import('../src/utils/nativeInstaller/installer.js')
const repaired = await repairInstallState()

check('removed partial binary', !existsSync(join(versions, '1.0.0.tmp.123.456')))
check('removed zero-byte version', !existsSync(join(versions, '1.0.0')))
check('kept valid version', existsSync(join(versions, '1.0.1')))
check('removed staging leftover', !existsSync(join(staging, '1.0.1')))
check('removed executable backup', !existsSync(join(binDir, backupName)))
check('removed stale lock', !existsSync(join(locks, '1.0.0.lock')))
check('reported each repair', repaired.length >= 5)
console.log(`  repaired: ${repaired.join('; ')}`)

// A second run finds nothing to fix.
check('idempotent', (await repairInstallState()).length === 0)

// Shim generator: the emitted source forwards all exports.
const { shimSource } = await import('../src/compat/shims.js')
const shim = shimSource(
  'old/path.ts',
  { sources: [{ from: 'new/path.ts' }], hasDefault: true },
  ['../new/path.js'],
)
check('shim re-exports everything', shim.includes("export * from '../new/path.js'"))
check('shim forwards default when requested', shim.includes("export { default } from '../new/path.js'"))
check('shim is marked generated', shim.includes('do not edit'))

rmSync(sandbox, { recursive: true, force: true })

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
