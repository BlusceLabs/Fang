/**
 * Symlink-safe creation helpers for spill/cache files under the Fang home
 * (and for our own dirs in a shared temp root), where a plain
 * `writeFile(path, ...)` would follow a pre-planted symlink onto `~/.bashrc`.
 *
 * New files use exclusive create (`'wx'`: `O_CREAT | O_EXCL`, which fails on
 * ANY existing path, even a dangling link); overwrites `lstat` + `unlink`
 * first (removing the link, never its target) and then create exclusively, so
 * the pair cannot be raced. `private` (default) means `0o700` dirs / `0o600`
 * files for spills that may hold pre-redaction secrets.
 *
 * On Windows the string flag `'wx'` is used: numeric `O_EXCL` can produce
 * EINVAL through libuv. `O_NOFOLLOW` is POSIX-only; Windows refuses every
 * pre-existing path with `O_EXCL` alone.
 */
import {
  closeSync,
  constants,
  copyFileSync,
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  unlinkSync,
  writeSync,
} from 'fs'

export const O_NOFOLLOW = constants.O_NOFOLLOW ?? 0

/** The exclusive-create flags for this platform. */
export const EXCLUSIVE_FLAGS: number | string =
  process.platform === 'win32'
    ? 'wx'
    : constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | O_NOFOLLOW

export type ExclusiveOptions = {
  /** `0o600` file / `0o700` dir (default); false honors the umask. */
  private?: boolean
  /** Remove an existing path first (never through it). */
  overwrite?: boolean
}

/**
 * Open `path` for writing exclusively and return its fd; never follows a
 * link at `path`. With `overwrite`, an existing path is `lstat`-checked and
 * unlinked first - only the link itself is removed, and a directory is
 * refused - then the file is created exclusively, so an overwrite cannot be
 * redirected through a symlink either. The caller closes the fd.
 */
export function openExclusive(
  path: string,
  options: ExclusiveOptions = {},
): number {
  const { private: isPrivate = true, overwrite = false } = options
  if (overwrite) {
    try {
      const stats = lstatSync(path)
      if (stats.isDirectory()) {
        throw new Error(`refusing to overwrite a directory: ${path}`)
      }
      unlinkSync(path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error
      }
    }
  }
  const mode = isPrivate ? 0o600 : 0o666
  return openSync(path, EXCLUSIVE_FLAGS, mode)
}

/** Write `text` to `path` through {@link openExclusive}. */
export function writeTextExclusive(
  path: string,
  text: string,
  options: ExclusiveOptions & { encoding?: BufferEncoding } = {},
): void {
  const { encoding = 'utf-8', ...exclusive } = options
  const fd = openExclusive(path, exclusive)
  try {
    writeSync(fd, text, undefined, encoding)
  } finally {
    closeSync(fd)
  }
}

/**
 * Publish the complete, staged `temporary` to `destination` only if
 * `destination` does not exist; return whether it was created.
 *
 * A hard link is the atomic no-replace move on POSIX and NTFS: readers see no
 * file or the whole content, and racing first writers agree on one winner
 * (the loser leaves `temporary` in place for its caller to remove). Where
 * links are unsupported (FAT/exFAT, some SMB shares), an exclusive copy does
 * the no-replace check instead - not atomic, but correct about who wins.
 */
export function publishFileExclusive(
  temporary: string,
  destination: string,
): boolean {
  try {
    linkSync(temporary, destination)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? ''
    if (code === 'EEXIST') return false
    if (!UNSUPPORTED_LINK_ERRORS.has(code)) throw error
    try {
      copyFileSync(temporary, destination, constants.COPYFILE_EXCL)
    } catch (copyError) {
      if ((copyError as NodeJS.ErrnoException).code === 'EEXIST') return false
      throw copyError
    }
  }
  unlinkSync(temporary)
  return true
}

const UNSUPPORTED_LINK_ERRORS = new Set([
  'EPERM',
  'EOPNOTSUPP',
  'ENOTSUP',
  'ENOSYS',
  'EXDEV',
])

/**
 * Create `path` as an owner-only directory in a SHARED temp root and prove it
 * is ours before use.
 *
 * Such names are predictable, so "exists is fine" would adopt a directory
 * another local user pre-created (or a symlink they planted) and put our files
 * inside it. Refuses a non-directory or another user's directory; tightens our
 * own directory's mode. Owner checks are POSIX-only (Windows has no uid).
 */
export function ensureOwnedPrivateDir(path: string): string {
  mkdirSync(path, { recursive: true, mode: 0o700 })
  const stats = lstatSync(path)
  if (!stats.isDirectory()) {
    throw new Error(
      `refusing to use ${path}: not a real directory (symlink?)`,
    )
  }
  if (typeof process.getuid === 'function') {
    if (stats.uid !== process.getuid()) {
      throw new Error(
        `refusing to use ${path}: owned by another user (uid ${stats.uid})`,
      )
    }
    if ((stats.mode & 0o077) !== 0) {
      chmodSync(path, 0o700)
    }
  }
  return path
}
