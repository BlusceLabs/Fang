#!/usr/bin/env bun
/**
 * Self-checks for storage-failure notices (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-storage-failure-notice.ts
 */

import { join } from 'path'
import {
  classifyPersistenceError,
  describeStorageFailure,
  formatSessionStorageUnavailable,
  getLastInitError,
  saysDiskFull,
  setLastInitError,
  storageFailureDetails,
  unsavedExitNotice,
  unsavedReplyNotice,
} from '../src/utils/storageFailureNotice.js'

let failures = 0
function check(name: string, condition: boolean): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}`)
  }
}

const errno = (code: string, message = code): NodeJS.ErrnoException =>
  Object.assign(new Error(message), { code })

// Classification
check('ENOSPC is disk', classifyPersistenceError(errno('ENOSPC', 'no space left on device')) === 'disk')
check('EACCES is disk', classifyPersistenceError(errno('EACCES')) === 'disk')
check('EROFS is readonly/disk', classifyPersistenceError(errno('EROFS')) === 'disk')
check('EBUSY is locked', classifyPersistenceError(errno('EBUSY')) === 'locked')
check('EIO is corrupt', classifyPersistenceError(errno('EIO')) === 'corrupt')
check('unknown error', classifyPersistenceError(new Error('something odd')) === 'unknown')
check('never throws on junk', classifyPersistenceError(undefined) === 'unknown')

// Corruption comes before the disk bucket ("disk image is malformed").
check(
  'malformed image is corrupt, not disk',
  classifyPersistenceError(new Error('database disk image is malformed')) === 'corrupt',
)

// SQLite result codes decide before prose.
const sqliteErr = (code: number, message: string) =>
  Object.assign(new Error(message), { sqlite_errorcode: code })
check('SQLITE_BUSY is locked', classifyPersistenceError(sqliteErr(5, 'whatever')) === 'locked')
check(
  'SQLITE_FULL text is disk',
  classifyPersistenceError(sqliteErr(13, 'database or disk is full')) === 'disk',
)
check(
  'FK rejection is session_row_missing',
  classifyPersistenceError(sqliteErr(787, 'FOREIGN KEY constraint failed')) === 'session_row_missing',
)
check(
  'CORRUPT_VTAB is fts_index',
  classifyPersistenceError(sqliteErr(267, 'database disk image is malformed')) === 'fts_index',
)
check(
  'fts5 corruption naming the table is fts_index',
  classifyPersistenceError(new Error('fts5: corruption found in messages_fts_data')) === 'fts_index',
)
check(
  'generic corruption is not fts_index',
  classifyPersistenceError(new Error('database disk image is malformed')) === 'corrupt',
)
check('declared cause wins', classifyPersistenceError(Object.assign(new Error('x'), { cause: 'turn_lease' })) === 'turn_lease')
check('phrase: replaced', classifyPersistenceError(new Error('file was replaced underneath us')) === 'replaced')
check('phrase: deleted wal', classifyPersistenceError(new Error('deleted state.db-wal')) === 'deleted_wal')
check('phrase: compression', classifyPersistenceError(new Error('session is being compressed')) === 'compression')

// Description table
const full = describeStorageFailure(errno('ENOSPC'))
check('full disk resolves to disk_full', full.code === 'disk_full')
check('disk full gloss', full.gloss === 'the disk is full')
check('disk full action', full.action.includes('Free some disk space'))

const readonly = describeStorageFailure(errno('EACCES'))
check('readonly code', readonly.code === 'storage_readonly')
check('readonly action names doctor', readonly.action.includes('fang doctor --fix'))
check(
  'no remedy without a path',
  !readonly.action.includes('icacls') && !readonly.action.includes('chown'),
)

const failedPath = join('some', 'fang-home')
const readonlyWithPath = describeStorageFailure(
  Object.assign(errno('EACCES'), { path: failedPath }),
)
check('readonly remedy names the path', readonlyWithPath.action.includes(failedPath))
check(
  'readonly remedy uses the platform command',
  readonlyWithPath.action.includes(process.platform === 'win32' ? 'icacls' : 'chown'),
)

const corrupt = describeStorageFailure(errno('EIO'))
check('corrupt code', corrupt.code === 'storage_corrupt')

// Full-disk detection by message text (no code)
check('detects full disk by text', saysDiskFull(new Error('SQLITE_FULL: disk is full')))

// Unavailable notice
setLastInitError(undefined)
const noCause = formatSessionStorageUnavailable()
check('no cause mentions doctor', noCause.includes('fang doctor'))

setLastInitError('ENOSPC: no space left on device, write')
const withCause = formatSessionStorageUnavailable('Fang cannot save', { details: true })
check('prefix is used', withCause.startsWith('Fang cannot save:'))
check('cause gloss shown', withCause.includes('the disk is full'))
check('consequence shown', withCause.includes('Sessions will not be saved'))
check('details line appended', withCause.includes('\nDetails: '))
check('init error is retrievable', getLastInitError()?.startsWith('ENOSPC'))

// Unsaved-reply notices
check('disk reply notice names the home dir', unsavedReplyNotice('disk').includes('.fang'))
check('unknown reply notice names the cause', unsavedReplyNotice('corrupt').includes('(corrupt)'))
check('exit notice for disk', unsavedExitNotice('disk').includes('the disk was full'))
check('exit notice adds doctor otherwise', unsavedExitNotice('locked').includes('fang doctor'))

// Details truncation
const long = 'x'.repeat(500)
check('details truncated', storageFailureDetails(long, 50).length === 50 && storageFailureDetails(long, 50).endsWith('...'))
check('details whitespace collapsed', storageFailureDetails('a\n\n  b') === 'a b')

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
