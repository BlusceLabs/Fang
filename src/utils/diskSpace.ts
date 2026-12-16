/**
 * Whether the disk has room, and the emergency reserve that keeps a full
 * disk recoverable.
 *
 * On a full disk Fang cannot write a session entry, a log line or a lock
 * file, so it cannot start, say why, or run the command that would free
 * space. While there is room we keep one file of real bytes in the Fang root.
 * Deleting a file still works on a full disk, so releasing the reserve gives
 * back enough room to start, record what happened and clean up.
 *
 * Every command runs `releaseReserveIfFull()` before anything else.
 */

import { randomBytes } from 'crypto'
import {
  openSync,
  closeSync,
  existsSync,
  statfsSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'fs'
import { join } from 'path'
import { getFangConfigHomeDir } from './envUtils.js'
import { getErrnoCode } from './errors.js'

export const DISK_RESERVE_NAME = '.disk-reserve'

// A per-user quota is the same condition to the user.
const NO_SPACE_ERRNOS = new Set(['ENOSPC', 'EDQUOT'])

// Arm only while this many times the reserve is free: arming must never be
// what fills the disk, and a reserve released on a full disk stays released
// until space has really been freed.
const ARM_HEADROOM = 16

// 4 KiB probe: ext4 hands out an empty inode on a full disk, so a data block
// is the actual test.
const PROBE_BYTES = 4096

/**
 * True when `directory`'s filesystem refuses a new file for lack of space.
 *
 * Neither the free-space figure nor the error a caller holds can answer this:
 * a full APFS volume reports megabytes free, a user over quota sees the whole
 * disk's free space, and an open that cannot build its sidecar file says
 * "disk I/O error", never "disk full". A missing or read-only directory
 * answers false: a different failure with a different fix. No fsync: the
 * block (and the quota) is reserved by the write, so that is what fails.
 */
export function noSpaceAt(directory: string): boolean {
  const probePath = join(
    directory,
    `.space-probe-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  )
  let fd: number | undefined
  try {
    fd = openSync(probePath, 'w')
    writeSync(fd, Buffer.alloc(PROBE_BYTES))
    return false
  } catch (error) {
    return NO_SPACE_ERRNOS.has(getErrnoCode(error) ?? '')
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        // ignore
      }
    }
    try {
      unlinkSync(probePath)
    } catch {
      // probe was never created (or already removed)
    }
  }
}

/** Free bytes on the filesystem holding `path` (0 when it can't be determined). */
function freeBytes(path: string): number {
  try {
    const stats = statfsSync(path)
    return Number(stats.bavail) * Number(stats.bsize)
  } catch {
    return 0
  }
}

/** Path of the reserve file (one per root: profiles share the filesystem). */
export function getReservePath(): string {
  return join(getFangConfigHomeDir(), DISK_RESERVE_NAME)
}

/** Delete the reserve; true when there was one. */
export function releaseReserve(): boolean {
  try {
    unlinkSync(getReservePath())
    return true
  } catch {
    return false
  }
}

/** Release the reserve when the disk under it, or the user's quota on it, is full. */
export function releaseReserveIfFull(): boolean {
  const path = getReservePath()
  return existsSync(path) && noSpaceAt(getFangConfigHomeDir()) && releaseReserve()
}

/**
 * Bring the reserve to `megabytes` (0 removes it). The bytes are random so a
 * compressing filesystem cannot shrink them to nothing.
 */
export function ensureReserve(megabytes: number): void {
  const path = getReservePath()
  const size = megabytes * 1024 * 1024
  const current = existsSync(path) ? statSync(path).size : 0
  if (current === size) return

  releaseReserve()
  try {
    if (size === 0 || freeBytes(getFangConfigHomeDir()) < size * ARM_HEADROOM) {
      return
    }
    const fd = openSync(path, 'w')
    try {
      for (let i = 0; i < megabytes; i++) {
        writeSync(fd, randomBytes(1024 * 1024))
      }
    } finally {
      closeSync(fd)
    }
  } catch {
    // No root yet, or the disk filled while arming: leave no partial file.
    releaseReserve()
  }
}

/** Reserve size from FANG_DISK_RESERVE_MB (default 16 MB; 0 disables). */
export function getConfiguredReserveMegabytes(): number {
  const raw = process.env.FANG_DISK_RESERVE_MB
  if (raw !== undefined) {
    const value = Number(raw)
    return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0
  }
  return 16
}

const RESERVE_RELEASED = 'Fang deleted its emergency reserve so it can keep working for now.'
const RESERVE_FREED_NOTHING =
  'Fang deleted its emergency reserve, but the disk is still full: a filesystem snapshot (Time Machine, btrfs, ZFS) may still hold its space.'

/**
 * What to say after the reserve was deleted. Asks the disk again: on a
 * snapshotting filesystem the delete frees nothing, and saying Fang can keep
 * working would then be false.
 */
export function reserveReleaseNotice(): string {
  return noSpaceAt(getFangConfigHomeDir())
    ? RESERVE_FREED_NOTHING
    : RESERVE_RELEASED
}

