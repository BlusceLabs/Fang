/**
 * Idle detection for a directory tree that retention is about to delete.
 *
 * A directory's own mtime does not tell whether anything inside was written
 * recently: a long-lived tree can get a new file without its top directory
 * being touched. Deleting on the top mtime alone destroys that work, so the
 * whole subtree is scanned first - stopping at the first recent entry, so a
 * live tree costs one hit and only an idle tree pays for the full walk.
 *
 * Symlinks are never followed: a link into the repo would let the target's
 * activity keep the entry alive forever. A hard-linked file does not count as
 * activity either: its mtime is the inode's, and `git clone --local` hardlinks
 * packs that git freshens from the source repo.
 */
import { lstatSync, readdirSync } from 'fs'
import { join } from 'path'

export type SubtreeTouchState = 'touched' | 'scan-failed' | 'idle'

/**
 * A write cannot happen later than now, so an mtime further ahead than this
 * is not activity (a fixture dated 2038, a timestamp an archive restored) and
 * must not keep its entry forever. A day, not minutes: work written while the
 * clock ran in the wrong timezone (up to 14 hours ahead before time sync)
 * must stay activity, or it would be deleted minutes after it was made.
 */
export const CLOCK_SKEW_ALLOWANCE_MS = 24 * 3600 * 1000

/** Whether `mtimeMs` is a write at or after `cutoffMs` that can have happened by `nowMs`. */
export function writtenSince(
  mtimeMs: number,
  cutoffMs: number,
  nowMs: number,
): boolean {
  return cutoffMs <= mtimeMs && mtimeMs <= nowMs + CLOCK_SKEW_ALLOWANCE_MS
}

/**
 * `'touched'` when `path` or anything beneath it has a recent write,
 * `'scan-failed'` when it cannot be read (idle cannot be established, so
 * callers keep the entry - a failed scan is not activity), else `'idle'`.
 */
export function subtreeTouchState(
  path: string,
  cutoffMs: number,
): SubtreeTouchState {
  const now = Date.now()
  let top
  try {
    top = lstatSync(path)
  } catch {
    return 'scan-failed'
  }
  if (writtenSince(top.mtimeMs, cutoffMs, now)) {
    return 'touched'
  }
  if (!top.isDirectory()) {
    return 'idle'
  }
  const stack = [path]
  while (stack.length > 0) {
    const current = stack.pop()!
    let names: string[]
    try {
      names = readdirSync(current)
    } catch {
      return 'scan-failed'
    }
    for (const name of names) {
      const childPath = join(current, name)
      let child
      try {
        child = lstatSync(childPath)
      } catch {
        return 'scan-failed'
      }
      if (
        writtenSince(child.mtimeMs, cutoffMs, now) &&
        !(child.nlink > 1 && child.isFile())
      ) {
        return 'touched'
      }
      if (child.isDirectory()) {
        stack.push(childPath)
      }
    }
  }
  return 'idle'
}

/**
 * True when `path` may not be idle: touched, or uninspectable.
 *
 * Callers that must tell activity from an unreadable tree apart use
 * {@link subtreeTouchState} instead.
 */
export function subtreeTouchedSince(path: string, cutoffMs: number): boolean {
  return subtreeTouchState(path, cutoffMs) !== 'idle'
}
