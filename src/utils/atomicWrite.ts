/**
 * Files on disk: atomic writes and directory sync.
 *
 * A writer that truncates in place leaves a half-written file if it crashes
 * mid-write, and readers (another Fang process, a watcher) can see it. Every
 * destructive rewrite goes through a temp file beside the target, fsync,
 * rename, then the target's mode and owner are re-applied.
 */
import {
  chmodSync,
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from 'fs'
import { basename, dirname, join } from 'path'

/** Permission bits of `path`, or null when it does not exist. */
export function existingMode(path: string): number | null {
  try {
    return statSync(path).mode & 0o7777
  } catch {
    return null
  }
}

/** Best-effort fsync of a directory entry so a just-renamed file survives power loss (POSIX). */
export function fsyncDirectory(path: string): void {
  if (process.platform === 'win32') {
    return // directories cannot be opened for fsync there; the file fsync still applies
  }
  let fd: number | undefined
  try {
    fd = openSync(path, 'r')
    fsyncSync(fd)
  } catch {
    // Durability of the entry is never worth failing a write already in place.
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        // Ignore.
      }
    }
  }
}

export type AtomicWriteOptions = {
  /** Force the final permission bits (e.g. 0o600 for secrets). */
  mode?: number
  /** Also fsync the target's directory after the rename. */
  fsyncDir?: boolean
  /** How long a contended Windows rename may retry, in ms (default ~240ms). */
  retryBudgetMs?: number
}

/**
 * Retry budget for a Windows rename onto a file another process holds open
 * (`EPERM`): CPython and Node open files without FILE_SHARE_DELETE, so a
 * concurrent reader makes the rename fail. The budget covers a typical
 * short read; a permanently held target still fails with the original error.
 */
const REPLACE_RETRY_BASE_MS = 20
const REPLACE_RETRY_MAX_MS = 100

function isContendedReplaceError(error: unknown): boolean {
  if (process.platform !== 'win32') return false
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES'
}

/** Synchronous sleep (syncing API): blocks the thread without a busy loop. */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** `renameSync` with a bounded retry while a Windows handle contends the target. */
export function renameWithRetry(from: string, to: string, budgetMs: number): void {
  const deadline = Date.now() + budgetMs
  let delay = REPLACE_RETRY_BASE_MS
  for (;;) {
    try {
      renameSync(from, to)
      return
    } catch (error) {
      if (!isContendedReplaceError(error) || Date.now() + delay > deadline) {
        throw error
      }
      sleepSync(delay)
      delay = Math.min(delay * 2, REPLACE_RETRY_MAX_MS)
    }
  }
}

/**
 * Write `content` to `path` atomically: temp file beside the target (same
 * filesystem, so the rename cannot cross devices), fsync, rename, then mode.
 *
 * An existing target keeps its permission bits unless `mode` is given; a new
 * one gets `mode` or the platform default. On failure the temp file is
 * removed and the target is untouched.
 */
export function atomicWriteText(
  path: string,
  content: string,
  options: AtomicWriteOptions = {},
): void {
  const directory = dirname(path)
  const temporary = join(
    directory,
    `.${basename(path)}.${process.pid}.${Date.now()}.tmp`,
  )
  const fd = openSync(temporary, 'wx', 0o600)
  try {
    try {
      writeSync(fd, content)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    const mode = options.mode ?? existingMode(path)
    if (mode !== null) {
      chmodSync(temporary, mode)
    }
    renameWithRetry(temporary, path, options.retryBudgetMs ?? 240)
  } catch (error) {
    try {
      rmSync(temporary, { force: true })
    } catch {
      // Best effort.
    }
    throw error
  }
  if (options.fsyncDir) {
    fsyncDirectory(directory)
  }
}

/** JSON form of {@link atomicWriteText} (`indent` of 0 writes compact JSON). */
export function atomicWriteJson(
  path: string,
  data: unknown,
  options: AtomicWriteOptions & { indent?: number } = {},
): void {
  atomicWriteText(
    path,
    JSON.stringify(data, null, options.indent ?? 2) + '\n',
    options,
  )
}

/**
 * The JSON object at `path`, or `{}` when the file is missing, unreadable,
 * malformed or not an object: the read half of every read -> merge -> atomic
 * write store, so a corrupt file degrades to defaults instead of throwing.
 * The BOM a Windows editor leaves is ignored.
 */
export function readJsonOrEmpty(path: string): Record<string, unknown> {
  try {
    const data = JSON.parse(
      readFileSync(path, 'utf8').replace(/^\uFEFF/, ''),
    ) as unknown
    return data && typeof data === 'object' && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}
