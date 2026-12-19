/**
 * One writer per session transcript.
 *
 * Two Fang processes appending to one JSONL interleave entries and corrupt
 * the conversation, so the writer holds a lease file for its transcript:
 *
 *   <config>/session-leases/<hash of the transcript path>.lease
 *
 * The lease records its holder (pid, PID namespace, hostname, path). A holder
 * is only probed when it is on this host and its PID namespace is verifiable;
 * a foreign or unstamped-in-another-namespace holder is treated as held,
 * never stolen (see processIdentity.ts). A stale lease - dead pid, recycled
 * pid, or unreadable record - is taken over.
 *
 * Leases are released at process exit and when the session file changes.
 * If a process cannot take the lease it must not write that transcript; the
 * caller decides how to tell the user.
 */
import { createHash } from 'crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { hostname } from 'os'
import { join, resolve } from 'path'
import { registerCleanup } from './cleanupRegistry.js'
import { logForDebugging } from './debug.js'
import { getFangConfigHomeDir } from './envUtils.js'
import { publishFileExclusive } from './exclusiveWrite.js'
import { isProcessRunning } from './genericProcessUtils.js'
import {
  persistentRecordPidnsCheckable,
  pidNamespaceId,
} from './processIdentity.js'

export type SessionLeaseHolder = {
  pid: number
  /** PID-namespace inode of the writer, when the platform has one. */
  pidns?: string
  hostname: string
  /** Absolute transcript path this lease protects. */
  path: string
  acquiredAt: number
}

export type SessionLease = {
  /** The transcript path this lease protects. */
  path: string
  release(): void
}
export type SessionLeaseClaim =
  | { ok: true; lease: SessionLease }
  | { ok: false; holder: SessionLeaseHolder | null }

// Leases this process holds, by lease file path.
const held = new Map<string, SessionLeaseHolder>()
let cleanupRegistered = false

function releaseHeld(path: string, record: SessionLeaseHolder): void {
  held.delete(path)
  try {
    const current = readHolder(path)
    if (current?.pid === record.pid && current.acquiredAt === record.acquiredAt) {
      rmSync(path, { force: true })
    }
  } catch (error) {
    logForDebugging(`[session-lease] release failed: ${String(error)}`)
  }
}

function releaseAllHeld(): void {
  for (const [path, record] of [...held]) {
    releaseHeld(path, record)
  }
}

/** Where the lease for `transcriptPath` lives (stable for a resolved path). */
export function leaseFilePath(transcriptPath: string): string {
  const key = createHash('sha256')
    .update(resolve(transcriptPath))
    .digest('hex')
    .slice(0, 32)
  return join(getFangConfigHomeDir(), 'session-leases', `${key}.lease`)
}

function readHolder(path: string): SessionLeaseHolder | null {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as SessionLeaseHolder
    return parsed && typeof parsed === 'object' && typeof parsed.pid === 'number'
      ? parsed
      : null
  } catch {
    return null
  }
}

/**
 * True when the holder may still be writing: same host and a verifiable PID
 * namespace that the pid probe can judge. Foreign hosts and namespaces are
 * never probed, so they count as held.
 */
function holderBlocks(holder: SessionLeaseHolder | null): boolean {
  if (holder === null) return false // unreadable record: stale
  if (holder.pid === process.pid) return false // us, or a recycled pid from a dead run
  if (holder.hostname !== hostname()) return true
  if (!persistentRecordPidnsCheckable(holder.pidns)) return true
  return isProcessRunning(holder.pid)
}

/**
 * Take the write lease for `transcriptPath`, or report who holds it.
 *
 * Idempotent within a process: taking a lease this process already holds
 * returns the same claim.
 */
export function claimSessionLease(transcriptPath: string): SessionLeaseClaim {
  const leasePath = leaseFilePath(transcriptPath)
  const target = resolve(transcriptPath)
  const mine = held.get(leasePath)
  if (mine !== undefined) {
    return {
      ok: true,
      lease: { path: target, release: () => releaseHeld(leasePath, mine) },
    }
  }

  const record: SessionLeaseHolder = {
    pid: process.pid,
    pidns: pidNamespaceId() ?? undefined,
    hostname: hostname(),
    path: target,
    acquiredAt: Date.now(),
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    mkdirSync(join(getFangConfigHomeDir(), 'session-leases'), {
      recursive: true,
      mode: 0o700,
    })
    // Stage the complete record, then publish it without replacing: a
    // reader never sees a half-written lease, and racing writers agree on
    // one winner.
    const temporary = `${leasePath}.${process.pid}.${Date.now()}.tmp`
    let published = false
    try {
      writeFileSync(temporary, JSON.stringify(record), {
        flag: 'wx',
        mode: 0o600,
      })
      published = publishFileExclusive(temporary, leasePath)
    } catch (error) {
      logForDebugging(`[session-lease] claim failed: ${String(error)}`)
      return { ok: false, holder: null }
    } finally {
      rmSync(temporary, { force: true })
    }
    if (published) {
      held.set(leasePath, record)
      if (!cleanupRegistered) {
        cleanupRegistered = true
        registerCleanup(async () => releaseAllHeld())
      }
      return {
        ok: true,
        lease: { path: target, release: () => releaseHeld(leasePath, record) },
      }
    }
    const holder = readHolder(leasePath)
    if (holderBlocks(holder)) {
      return { ok: false, holder }
    }
    // Stale: remove and retry. If another process wins the retry, the next
    // read sees its fresh record and refuses.
    try {
      rmSync(leasePath, { force: true })
    } catch {
      // Someone else removed it; the retry decides.
    }
  }
  return { ok: false, holder: readHolder(leasePath) }
}

/** The user-facing refusal for a held lease. */
export function sessionLeaseRefusal(
  holder: SessionLeaseHolder | null,
  transcriptPath: string,
): string {
  const who =
    holder === null
      ? 'another process'
      : `another Fang process (pid ${holder.pid}${holder.hostname !== hostname() ? ` on ${holder.hostname}` : ''})`
  return (
    `This session is already open in ${who}: ${transcriptPath}. ` +
    'Close it there, or start a copy with --fork-session. ' +
    'If that process is gone, delete the lease under ' +
    `${join(getFangConfigHomeDir(), 'session-leases')}.`
  )
}
