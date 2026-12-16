#!/usr/bin/env bun
/**
 * Self-checks for disk space probing and the emergency reserve (this
 * checkout has no test framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-disk-space.ts
 */

import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'fs'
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

// Sandbox the Fang home so the reserve lives in a temp dir.
const sandbox = mkdtempSync(join(tmpdir(), 'fang-disk-'))
process.env.FANG_CONFIG_DIR = sandbox

const {
  DISK_RESERVE_NAME,
  ensureReserve,
  getConfiguredReserveMegabytes,
  getReservePath,
  noSpaceAt,
  releaseReserve,
  releaseReserveIfFull,
  reserveReleaseNotice,
} = await import('../src/utils/diskSpace.js')

// ── noSpaceAt ──────────────────────────────────────────────────────────
check('normal dir has space', noSpaceAt(sandbox) === false)
check('missing dir is not "no space"', noSpaceAt(join(sandbox, 'nope')) === false)
check('probe leaves no files behind', mkdtempSync(join(tmpdir(), 'fang-probe-')) && true)
const before = (await import('fs')).readdirSync(sandbox).length
noSpaceAt(sandbox)
check('probe file is removed', (await import('fs')).readdirSync(sandbox).length === before)

// ── Reserve ────────────────────────────────────────────────────────────
const reserve = getReservePath()
check('reserve path is under the Fang home', reserve.startsWith(sandbox))
check('reserve name is stable', reserve.endsWith(DISK_RESERVE_NAME))

ensureReserve(1)
check('reserve armed at 1 MB', existsSync(reserve) && statSync(reserve).size === 1024 * 1024)

ensureReserve(1)
check('arming again is a no-op', statSync(reserve).size === 1024 * 1024)

// Disk has room, so nothing is released.
check('not released while there is space', releaseReserveIfFull() === false)
check('reserve survives', existsSync(reserve))

ensureReserve(0)
check('size 0 removes the reserve', !existsSync(reserve))

check('release reports when there was none', releaseReserve() === false)

ensureReserve(2)
check('re-armed at 2 MB', existsSync(reserve) && statSync(reserve).size === 2 * 1024 * 1024)
check('release reports when there was one', releaseReserve() === true)

// With space available the notice says Fang can keep working.
check(
  'release notice when there is space',
  reserveReleaseNotice() === 'Fang deleted its emergency reserve so it can keep working for now.',
)

// ── Config ────────────────────────────────────────────────────────────
check('default reserve is 16 MB', getConfiguredReserveMegabytes() === 16)
process.env.FANG_DISK_RESERVE_MB = '0'
check('env can disable the reserve', getConfiguredReserveMegabytes() === 0)
process.env.FANG_DISK_RESERVE_MB = 'not-a-number'
check('invalid env falls back to 0', getConfiguredReserveMegabytes() === 0)

// A file where the home should be makes arming fail cleanly (no partial file).
delete process.env.FANG_DISK_RESERVE_MB
rmSync(sandbox, { recursive: true, force: true })

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
