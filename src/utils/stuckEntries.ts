/**
 * Entries a cleanup pass cannot delete as this user: remembered once, skipped
 * until fixed.
 *
 * A container that ran as root and wrote into a bind mount under the Fang home
 * (a Docker terminal backend, a test lane's `docker run -v`) leaves files this
 * user cannot unlink, or directories it cannot even read. Removing what it can
 * leaves the entry in place, and every later pass re-walks the whole subtree
 * and logs the same failure. Such an entry is recorded with the directories
 * that refused access, the user gets ONE line naming the command that clears
 * it, and later passes skip it before walking it.
 *
 * A record is dropped (and the entry judged normally again) when the entry is
 * gone or its top directory changed, when every recorded blocking directory is
 * accessible now, when it was made by another uid, or after
 * RECHECK_AFTER_MS in any case. Nothing is escalated or shelled out to: the
 * hint is for the user to run.
 *
 * POSIX only at the call sites: on Windows a permission error is usually a
 * transient open handle, so the cleanup keeps retrying there. The ledger
 * itself is platform-neutral so it can be checked anywhere.
 */
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  readFileSync,
} from 'fs'
import { basename, dirname, join } from 'path'
import { randomUUID } from 'crypto'
import { rename, rm, writeFile } from 'fs/promises'
import * as lockfile from './lockfile.js'
import { quote } from './bash/shellQuote.js'

export const STUCK_STATE_NAME = '.cleanup_stuck.json'

/**
 * Bounded retry: even a record whose blockers still look inaccessible is
 * re-judged weekly, so a fix the ledger cannot see (ACLs, a cleared sticky
 * bit, a changed group) is never skipped forever.
 */
export const RECHECK_AFTER_MS = 7 * 24 * 3600 * 1000

/** A record keeps this many blocking dirs; a subset can only re-judge early. */
export const MAX_BLOCKERS = 16

/** POSIX only: elsewhere a permission error is usually a transient handle. */
export function trackingSupported(): boolean {
  return process.platform !== 'win32'
}

export function isPermissionError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'EACCES' || code === 'EPERM'
}

export type StuckRecord = {
  /** inode, mtime and ctime of the entry (ctime: a chown/chmod fix keeps mtime). */
  fp: [number, number, number] | null
  since: number
  uid: number
  blockers: string[]
}

function currentUid(): number {
  return typeof process.geteuid === 'function' ? process.geteuid() : -1
}

function fingerprint(path: string): [number, number, number] | null {
  try {
    const stats = lstatSync(path)
    return [stats.ino, stats.mtimeMs, stats.ctimeMs]
  } catch {
    return null
  }
}

function sameFingerprint(
  left: [number, number, number] | null,
  right: [number, number, number] | null,
): boolean {
  if (left === null || right === null) return left === right
  return left[0] === right[0] && left[1] === right[1] && left[2] === right[2]
}

function accessible(path: string): boolean {
  try {
    accessSync(path, constants.R_OK | constants.W_OK | constants.X_OK)
    return true
  } catch (error) {
    // A vanished path no longer blocks anything.
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
  }
}

export type StuckCheckContext = {
  /** Defaults to the effective uid (POSIX). */
  uid?: number
  /** Injectable for checks: can this user read, write and traverse `path`? */
  canAccess?: (path: string) => boolean
}

/** True when `record` for `path` still holds (see the module doc). */
export function isStillStuck(
  path: string,
  record: StuckRecord,
  now: number,
  context: StuckCheckContext = {},
): boolean {
  const blockers = Array.isArray(record.blockers)
    ? record.blockers.filter((item): item is string => typeof item === 'string')
    : []
  const canAccess = context.canAccess ?? accessible
  return (
    record.uid === (context.uid ?? currentUid()) &&
    now - Number(record.since || 0) < RECHECK_AFTER_MS &&
    sameFingerprint(record.fp, fingerprint(path)) &&
    Array.isArray(record.blockers) &&
    record.blockers.length > 0 &&
    !blockers.every(canAccess)
  )
}

function statePath(root: string): string {
  return join(root, STUCK_STATE_NAME)
}

function readState(root: string): Record<string, StuckRecord> {
  // A torn or hand-edited file reads as empty: the worst case is one re-walk.
  try {
    const data = JSON.parse(
      readFileSync(statePath(root), 'utf8').replace(/^\uFEFF/, ''),
    ) as unknown
    if (!data || typeof data !== 'object' || Array.isArray(data)) return {}
    const out: Record<string, StuckRecord> = {}
    for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        out[key] = value as StuckRecord
      }
    }
    return out
  } catch {
    return {}
  }
}

/** Publish via a unique temp file + rename: a reader sees old or new, never torn. */
async function writeState(
  root: string,
  state: Record<string, StuckRecord>,
): Promise<void> {
  const path = statePath(root)
  if (Object.keys(state).length === 0) {
    await rm(path, { force: true }).catch(() => {})
    return
  }
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, JSON.stringify(state, null, 1), 'utf8')
    await rename(temporary, path)
  } catch {
    await rm(temporary, { force: true }).catch(() => {})
  }
}

/**
 * Paths to skip this pass. Records that no longer hold are dropped, so the
 * entry is judged normally again.
 */
export async function loadStuckSkips(
  root: string,
  options: { persist?: boolean } & StuckCheckContext = {},
): Promise<Set<string>> {
  if (!existsSync(statePath(root))) return new Set()
  const now = Date.now()
  const judge = (state: Record<string, StuckRecord>): Record<string, StuckRecord> => {
    const live: Record<string, StuckRecord> = {}
    for (const [path, record] of Object.entries(state)) {
      if (isStillStuck(path, record, now, options)) live[path] = record
    }
    return live
  }
  if (options.persist === false) {
    return new Set(Object.keys(judge(readState(root))))
  }
  const path = statePath(root)
  try {
    await lockfile.lock(path, { retries: 0, realpath: false })
  } catch {
    return new Set()
  }
  try {
    const state = readState(root)
    const live = judge(state)
    if (Object.keys(live).length !== Object.keys(state).length) {
      await writeState(root, live)
    }
    return new Set(Object.keys(live))
  } finally {
    await lockfile.unlock(path, { realpath: false }).catch(() => {})
  }
}

/** The command that clears a stuck entry. */
export function removalHint(entry: string): string {
  let hint = `sudo rm -rf ${quote([entry])}`
  if (Bun.which('docker')) {
    hint += `  (or without sudo: docker run --rm -v ${quote([`${dirname(entry)}:/s`])} alpine rm -rf ${quote([`/s/${basename(entry)}`])})`
  }
  return hint
}

/**
 * Remember `entry` as not removable by this user and log the one actionable
 * line. Best-effort: a failed state write means one re-walk next pass.
 */
export async function recordStuckEntry(
  root: string,
  entry: string,
  blockers: string[],
  log: (line: string) => void,
): Promise<void> {
  const fp = fingerprint(entry)
  if (fp === null || blockers.length === 0) return
  const record: StuckRecord = {
    fp,
    since: Date.now(),
    uid: currentUid(),
    blockers: blockers.slice(0, MAX_BLOCKERS),
  }
  const path = statePath(root)
  let locked = false
  try {
    await lockfile.lock(path, { retries: 0, realpath: false })
    locked = true
    // Re-read under the lock: merge, never publish a stale snapshot.
    const state = readState(root)
    state[entry] = record
    await writeState(root, state)
  } catch {
    // Best-effort.
  } finally {
    if (locked) await lockfile.unlock(path, { realpath: false }).catch(() => {})
  }
  log(
    `cleanup: cannot remove ${entry}: it holds files this user (uid ${record.uid}) may not read or delete, ` +
      `usually root-owned output of a container; skipping it until that is fixed (re-checked weekly). ` +
      `Remove it with: ${removalHint(entry)}`,
  )
}

/** Entries currently skipped as not removable (for a doctor view). */
export async function stuckEntries(root: string): Promise<string[]> {
  return [...(await loadStuckSkips(root, { persist: false }))].sort()
}
