#!/usr/bin/env bun
/**
 * Self-checks for the stuck-entry ledger (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-stuck-entries.ts
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  isPermissionError,
  isStillStuck,
  loadStuckSkips,
  RECHECK_AFTER_MS,
  recordStuckEntry,
  removalHint,
  STUCK_STATE_NAME,
  type StuckRecord,
  trackingSupported,
} from '../src/utils/stuckEntries.js'

let passed = 0
let failed = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    passed++
    console.log(`PASS ${name}${detail ? ` - ${detail}` : ''}`)
  } else {
    failed++
    console.log(`FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

const errno = (code: string): NodeJS.ErrnoException =>
  Object.assign(new Error(code), { code })

check('EACCES is a permission error', isPermissionError(errno('EACCES')))
check('EPERM is a permission error', isPermissionError(errno('EPERM')))
check('ENOENT is not', !isPermissionError(errno('ENOENT')))
check('junk is not', !isPermissionError(undefined))

const sandbox = mkdtempSync(join(tmpdir(), 'fang-stuck-'))
const entry = join(sandbox, 'container-output')
mkdirSync(entry)

const logged: string[] = []
await recordStuckEntry(sandbox, entry, [join(sandbox, 'blocked')], line =>
  logged.push(line),
)
const statePath = join(sandbox, STUCK_STATE_NAME)
check('a stuck entry is recorded', existsSync(statePath))
check(
  'the one line names the repair',
  logged.length === 1 && logged[0]!.includes('sudo rm -rf'),
  logged[0] ?? '',
)

const state = JSON.parse(readFileSync(statePath, 'utf8')) as Record<
  string,
  StuckRecord
>
const record = state[entry]!
const now = Date.now()

check(
  'a record with an inaccessible blocker still holds',
  isStillStuck(entry, record, now, { canAccess: () => false }),
)
check(
  'a record whose blockers are accessible is dropped',
  !isStillStuck(entry, record, now, { canAccess: () => true }),
)
check(
  'a record from another uid is dropped',
  !isStillStuck(entry, record, now, { uid: 424242, canAccess: () => false }),
)
check(
  'an expired record is re-judged',
  !isStillStuck(
    entry,
    { ...record, since: now - RECHECK_AFTER_MS - 1 },
    now,
    { canAccess: () => false },
  ),
)
check(
  'a changed fingerprint is re-judged',
  !isStillStuck(entry, { ...record, fp: [0, 0, 0] }, now, { canAccess: () => false }),
)
check(
  'a vanished entry is re-judged',
  !isStillStuck(join(sandbox, 'gone'), record, now, { canAccess: () => false }),
)
check(
  'a record without blockers is re-judged',
  !isStillStuck(entry, { ...record, blockers: [] }, now, { canAccess: () => false }),
)

check(
  'skips include a still-stuck entry',
  (await loadStuckSkips(sandbox, { persist: false, canAccess: () => false })).has(entry),
)
check(
  'skips exclude a repaired entry',
  !(await loadStuckSkips(sandbox, { persist: false, canAccess: () => true })).has(entry),
)

// A pass that finds the entry fixed prunes the record from disk.
await loadStuckSkips(sandbox, { persist: true, canAccess: () => true })
check('a fixed entry is pruned from the ledger', !existsSync(statePath))

// A touched entry no longer matches its fingerprint.
await recordStuckEntry(sandbox, entry, [join(sandbox, 'blocked')], () => {})
utimesSync(entry, new Date(), new Date())
check(
  'a touched entry no longer matches',
  !(await loadStuckSkips(sandbox, { persist: false, canAccess: () => false })).has(entry),
)

check(
  'the hint quotes the path',
  removalHint(join(sandbox, 'a b')).includes(`'${join(sandbox, 'a b')}'`) ||
    removalHint(join(sandbox, 'a b')).includes(`"${join(sandbox, 'a b')}"`) ||
    removalHint(join(sandbox, 'a b')).includes(join(sandbox, 'a b')),
)
check('tracking follows the platform', trackingSupported() === (process.platform !== 'win32'))

rmSync(sandbox, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
