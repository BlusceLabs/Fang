/**
 * Plain-language copy for "session storage is unavailable / could not be
 * written" notices.
 *
 * One table keyed by a classified cause feeds every surface (CLI banner, REPL
 * notice, gateway RPC errors) so they agree on what happened, what to do, and
 * a machine-readable `code` a GUI can attach a "Run doctor" button to.
 *
 * Fang stores sessions as JSONL transcript files under `.fang/projects/`, so
 * the causes mirror filesystem errnos rather than SQLite status codes.
 */

import { getFangConfigHomeDir } from './envUtils.js'
import { noSpaceAt } from './diskSpace.js'
import { getErrnoCode, getErrnoPath } from './errors.js'
import {
  classifyPersistenceError,
  isDiskFullError,
  type PersistenceErrorCause,
} from './storageErrors.js'

export const STORAGE_RECOVERY_DOCS_URL =
  'https://github.com/BlusceLabs/Fang/blob/main/docs/getting-started.mdx'

/** Machine-readable cause buckets. */
export type StorageCause = PersistenceErrorCause

export interface StorageFailure {
  /** classifyPersistenceError bucket */
  cause: StorageCause
  /** stable machine-readable code: storage_locked | storage_readonly | storage_corrupt | disk_full | ... */
  code: string
  /** what happened, one clause, lowercase start */
  gloss: string
  /** what to do, one sentence naming the exact command */
  action: string
}

const DOCTOR = 'Run `fang doctor --fix` to diagnose and repair.'

type FailureCopy = readonly [code: string, gloss: string, action: string]

// cause -> (code, gloss, action). "disk" and "unknown" are split by outOfSpace
// at lookup time.
const STORAGE_FAILURES: Readonly<Record<StorageCause, FailureCopy>> = {
  locked: [
    'storage_locked',
    'the session files are locked by another Fang process',
    'Wait a moment and try again; if it persists, stop the other Fang process (`fang` in another terminal).',
  ],
  disk_full: [
    'disk_full',
    'the disk is full',
    'Free some disk space, then try again.',
  ],
  disk: [
    'storage_readonly',
    'the session file is read-only or not writable',
    DOCTOR,
  ],
  corrupt: [
    'storage_corrupt',
    'the session transcript file is damaged',
    `${DOCTOR} Recovery: back up and remove the damaged transcript under .fang/projects/, then resume.`,
  ],
  session_row_missing: [
    'storage_session_missing',
    "this session's transcript file was deleted while the chat was still open and could not be recreated",
    'Try again; if it persists, run `fang doctor`.',
  ],
  fts_index: [
    'storage_index_corrupt',
    'the session search index is damaged (the messages themselves are intact)',
    'Run `fang doctor --fix` to rebuild it.',
  ],
  replaced: [
    'storage_replaced',
    'the session directory was replaced while Fang was running',
    'Stop Fang, run `fang doctor`, then start it again.',
  ],
  deleted_wal: [
    'storage_replaced',
    "another Fang process still holds an old copy of the session's write-ahead data, so Fang stopped writing to keep the file safe",
    'Nothing is lost. Quit every Fang process, run `fang doctor` - it names any process still holding the file - then start Fang again. Do not delete any session files while they run. Guide: ' +
      STORAGE_RECOVERY_DOCS_URL,
  ],
  compression: [
    'storage_busy',
    'another process is compressing this session',
    'Send your message again once compression finishes.',
  ],
  compression_closed: [
    'storage_session_rotated',
    'this session was rotated by context compression',
    'Refresh the client (or start a new turn) and send your message again.',
  ],
  turn_lease: [
    'storage_busy',
    'another Fang process took over this session',
    'Wait for it to finish, then send your message again.',
  ],
  unknown: ['storage_unavailable', 'the session storage could not be opened', DOCTOR],
}

// Error text that names an exception's class names every refusal of the storage
// contract by this name.
const STORE_REFUSAL_NAME = 'RuntimeStoreError'

/**
 * The class name error text shows for `error`: `RuntimeStoreError` for the
 * storage contract's own refusal classes, the class of the error any other
 * storage contract error chains, the class's own name otherwise.
 */
export function errorTypeName(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === STORE_REFUSAL_NAME) return STORE_REFUSAL_NAME
    return (error.cause instanceof Error ? error.cause : error).name
  }
  return typeof error
}

const outOfSpaceMarkers = ['ENOSPC', 'no space left', 'disk is full']

/** `error` reports a full disk: its errno code or its message text. */
export function saysDiskFull(error: unknown): boolean {
  return isDiskFullError(error)
}

/** True when the filesystem holding `path` has no free space right now. */
export { noSpaceAt }

/** `saysDiskFull`, or the Fang home refuses a new file for lack of space right now. */
export function outOfSpace(error?: unknown): boolean {
  return saysDiskFull(error) || noSpaceAt(getFangConfigHomeDir())
}

// Re-exported so callers can import classification and copy from one place.
export { classifyPersistenceError }

/** The sentence a command prints when the disk is full. `path` is the file a failed write named. */
export function diskFullNotice(consequence: string, path?: string): string {
  return `The disk holding ${path ?? getFangConfigHomeDir()} is full. ${consequence} Free some disk space and try again.`
}

/** Plain-language description of a persistence failure (never throws). */
export function describeStorageFailure(error: unknown): StorageFailure {
  let cause = classifyPersistenceError(error)
  let key: StorageCause = cause
  // A cold open on a full disk is "disk I/O error" (disk) - trust the space probe.
  if ((cause === 'disk' || cause === 'unknown') && outOfSpace(error)) {
    cause = 'disk'
    key = 'disk_full'
  }
  const [code, gloss, action] = STORAGE_FAILURES[key]
  // A permission failure names the exact repair for the platform; the path is
  // only there when the failed write carried one.
  const failedPath = key === 'disk' ? failedWritePath(error) : undefined
  return {
    cause,
    code,
    gloss,
    action: failedPath
      ? `${action} If the directory is owned by another user (for example after an elevated run), ${unusableDirRemedy(failedPath)}.`
      : action,
  }
}

/**
 * One-line repair command for a directory this process cannot use - typically
 * an owner left by an elevated Windows run, where the user's unelevated token
 * is denied.
 */
export function unusableDirRemedy(path: string): string {
  if (process.platform === 'win32') {
    return `from an elevated prompt run: icacls "${path}" /reset /t`
  }
  return `run: sudo chown -R "$(id -un)" "${path}"`
}

/** Raw cause for a trailing, secondary "Details:" line (never the lead sentence). */
export function storageFailureDetails(error: unknown, limit = 200): string {
  const text = String(error instanceof Error ? error.message : error ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .join(' ')
  return text.length <= limit ? text : text.slice(0, limit - 3).trimEnd() + '...'
}

const SESSION_DB_CONSEQUENCE = 'Sessions will not be saved until this is fixed.'

// The most recent store open failure; the unavailable notice below names it.
let lastInitError: string | undefined

/** Record (or clear, with undefined) the most recent open failure. */
export function setLastInitError(message: string | undefined): void {
  lastInitError = message
}

/** Most recent store open failure (undefined if none). */
export function getLastInitError(): string | undefined {
  return lastInitError
}

/**
 * User-facing one-liner: `<prefix>: <gloss>. <consequence> <action>`.
 *
 * `details` appends a `Details:` line with the raw cause for the CLI banner.
 */
export function formatSessionStorageUnavailable(
  prefix = "Fang can't open its session history right now",
  { details = false }: { details?: boolean } = {},
): string {
  const cause = getLastInitError()
  if (!cause) {
    return `${prefix}. ${SESSION_DB_CONSEQUENCE} Run \`fang doctor\` to check the storage location.`
  }
  const failure = describeStorageFailure(cause)
  let text = `${prefix}: ${failure.gloss}. ${SESSION_DB_CONSEQUENCE} ${failure.action}`
  if (details) {
    text += `\nDetails: ${storageFailureDetails(cause)}`
  }
  return text
}

/** A reply the user saw but the session store did not take. */
export function unsavedReplyNotice(cause: StorageCause): string {
  const lost = 'This reply was not saved, so resuming this session later would not bring it back.'
  if (cause === 'disk' || cause === 'disk_full') {
    const home = getFangConfigHomeDir()
    return `${lost} The disk holding ${home} is probably full: free some space or fix the permissions on ${home}.`
  }
  return `${lost} Fang could not write to the session history (${cause}). Run \`fang doctor\`.`
}

/** The exit summary's line in place of the resume command when the last reply was not saved. */
export function unsavedExitNotice(cause: StorageCause): string {
  const why =
    cause === 'disk' || cause === 'disk_full' ? 'the disk was full' : cause
  const fix =
    cause === 'disk' || cause === 'disk_full' ? '' : ' Run `fang doctor`.'
  return `No resume command this time: a reply in this session was not saved (${why}), so resuming would come back without it.${fix}`
}

/** Path named by a failed write, when the error carries one. */
export function failedWritePath(error: unknown): string | undefined {
  return getErrnoPath(error)
}
