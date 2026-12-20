#!/usr/bin/env bun
/**
 * Self-checks for the SQLite support helpers (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-sqlite-support.ts
 */

import { mkdtempSync, writeFileSync } from 'fs'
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

const {
  isReadWriteOrVanished,
  isSqliteWalResetVulnerable,
  mountinfoFstype,
  pathOnCrossVmFs,
  pathOnNetworkFs,
  readOnlyDbUri,
  resolveSynchronousLevel,
  secureDbFiles,
} = await import('../src/utils/sqliteSupport.js')

// ── WAL-reset bug version gate ─────────────────────────────────────────
check('3.6.0 is safe (pre-WAL)', !isSqliteWalResetVulnerable([3, 6, 0]))
check('3.7.0 is vulnerable', isSqliteWalResetVulnerable([3, 7, 0]))
check('3.50.4 is vulnerable', isSqliteWalResetVulnerable([3, 50, 4]))
check('3.50.7 is fixed (backport)', !isSqliteWalResetVulnerable([3, 50, 7]))
check('3.44.6 is fixed (backport)', !isSqliteWalResetVulnerable([3, 44, 6]))
check('3.51.0 is vulnerable again', isSqliteWalResetVulnerable([3, 51, 0]))
check('3.51.2 is vulnerable', isSqliteWalResetVulnerable([3, 51, 2]))
check('3.51.3 is fixed', !isSqliteWalResetVulnerable([3, 51, 3]))
check('4.0.0 is fixed', !isSqliteWalResetVulnerable([4, 0, 0]))

// ── synchronous parsing ───────────────────────────────────────────────
check('FULL is 2', resolveSynchronousLevel('FULL') === 2)
check('lowercase extra is 3', resolveSynchronousLevel('extra') === 3)
check('numeric string is accepted', resolveSynchronousLevel('1') === 1)
check('number is accepted', resolveSynchronousLevel(2) === 2)
check('false means OFF', resolveSynchronousLevel(false) === 0)
check('true is meaningless', resolveSynchronousLevel(true) === undefined)
check('garbage is rejected', resolveSynchronousLevel('nope') === undefined)
check('out-of-range number is rejected', resolveSynchronousLevel(7) === undefined)

// ── URI ───────────────────────────────────────────────────────────────
const uri = readOnlyDbUri(join(tmpdir(), 'a?#b.db'))
check('read-only URI has mode=ro', uri.endsWith('?mode=ro'))
check('URI encodes ? and #', uri.includes('%3F') && uri.includes('%23'))

// ── mountinfo parsing ────────────────────────────────────────────────
const mountinfo = [
  '22 1 8:1 / / rw,relatime shared:1 - ext4 /dev/sda1 rw',
  '30 22 0:50 / /mnt/host rw - virtiofs virtiofs rw',
  '40 22 0:60 / /mnt/share rw - fuse.sshfs sshfs rw',
].join('\n')
const mountinfoPath = join(mkdtempSync(join(tmpdir(), 'fang-mount-')), 'mountinfo')
writeFileSync(mountinfoPath, mountinfo)
check('longest prefix wins (virtiofs)', mountinfoFstype('/mnt/host/project', mountinfoPath) === 'virtiofs')
check('sshfs is detected', mountinfoFstype('/mnt/share/x', mountinfoPath) === 'fuse.sshfs')
check('root fallback is ext4', mountinfoFstype('/srv/app', mountinfoPath) === 'ext4')
check('unreadable mountinfo is empty', mountinfoFstype('/x', join(mountinfoPath, 'nope')) === '')
const onLinux = process.platform === 'linux'
// On Linux the answer depends on the machine's real mounts, so only the
// contract is asserted there; elsewhere it is always false.
check('non-linux is never cross-VM', onLinux ? typeof pathOnCrossVmFs('/mnt/host/project/x') === 'boolean' : pathOnCrossVmFs('/mnt/host/project/x') === false)
check('non-linux is never network', onLinux ? typeof pathOnNetworkFs('/mnt/share/x') === 'boolean' : pathOnNetworkFs('/mnt/share/x') === false)

// ── file helpers ────────────────────────────────────────────────────
const dir = mkdtempSync(join(tmpdir(), 'fang-sqlite-'))
const db = join(dir, 'state.db')
writeFileSync(db, 'x')
check('existing file is rw', isReadWriteOrVanished(db))
check('vanished file counts as fine', isReadWriteOrVanished(join(dir, 'gone.db')))

if (process.platform !== 'win32') {
  writeFileSync(db + '-wal', 'wal')
  secureDbFiles(db)
  const mode = (await import('fs')).statSync(db).mode & 0o777
  check('permissions tightened to 0600', mode === 0o600)
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
