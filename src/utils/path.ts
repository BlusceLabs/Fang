import { realpathSync } from 'fs'
import { homedir } from 'os'
import { basename, dirname, isAbsolute, join, normalize, relative, resolve } from 'path'
import { getCwd } from './cwd.js'
import { getFsImplementation } from './fsOperations.js'
import { getPlatform } from './platform.js'
import { posixPathToWindowsPath } from './windowsPaths.js'

/**
 * Expands a path that may contain tilde notation (~) to an absolute path.
 *
 * On Windows, POSIX-style paths (e.g., `/c/Users/...`) are automatically converted
 * to Windows format (e.g., `C:\Users\...`). The function always returns paths in
 * the native format for the current platform.
 *
 * @param path - The path to expand, may contain:
 *   - `~` - expands to user's home directory
 *   - `~/path` - expands to path within user's home directory
 *   - absolute paths - returned normalized
 *   - relative paths - resolved relative to baseDir
 *   - POSIX paths on Windows - converted to Windows format
 * @param baseDir - The base directory for resolving relative paths (defaults to current working directory)
 * @returns The expanded absolute path in the native format for the current platform
 *
 * @throws {Error} If path is invalid
 *
 * @example
 * expandPath('~') // '/home/user'
 * expandPath('~/Documents') // '/home/user/Documents'
 * expandPath('./src', '/project') // '/project/src'
 * expandPath('/absolute/path') // '/absolute/path'
 */
export function expandPath(path: string, baseDir?: string): string {
  // Set default baseDir to getCwd() if not provided
  const actualBaseDir = baseDir ?? getCwd() ?? getFsImplementation().cwd()

  // Input validation
  if (typeof path !== 'string') {
    throw new TypeError(`Path must be a string, received ${typeof path}`)
  }

  if (typeof actualBaseDir !== 'string') {
    throw new TypeError(
      `Base directory must be a string, received ${typeof actualBaseDir}`,
    )
  }

  // Security: Check for null bytes
  if (path.includes('\0') || actualBaseDir.includes('\0')) {
    throw new Error('Path contains null bytes')
  }

  // Handle empty or whitespace-only paths
  const trimmedPath = path.trim()
  if (!trimmedPath) {
    return normalize(actualBaseDir).normalize('NFC')
  }

  // Handle home directory notation
  if (trimmedPath === '~') {
    return homedir().normalize('NFC')
  }

  if (trimmedPath.startsWith('~/')) {
    return join(homedir(), trimmedPath.slice(2)).normalize('NFC')
  }

  // On Windows, convert POSIX-style paths (e.g., /c/Users/...) to Windows format
  let processedPath = trimmedPath
  if (getPlatform() === 'windows' && trimmedPath.match(/^\/[a-z]\//i)) {
    try {
      processedPath = posixPathToWindowsPath(trimmedPath)
    } catch {
      // If conversion fails, use original path
      processedPath = trimmedPath
    }
  }

  // Handle absolute paths
  if (isAbsolute(processedPath)) {
    return normalize(processedPath).normalize('NFC')
  }

  // Handle relative paths
  return resolve(actualBaseDir, processedPath).normalize('NFC')
}

/**
 * Converts an absolute path to a relative path from cwd, to save tokens in
 * tool output. If the path is outside cwd (relative path would start with ..),
 * returns the absolute path unchanged so it stays unambiguous.
 *
 * @param absolutePath - The absolute path to relativize
 * @returns Relative path if under cwd, otherwise the original absolute path
 */
export function toRelativePath(absolutePath: string): string {
  const relativePath = relative(getCwd(), absolutePath)
  // If the relative path would go outside cwd (starts with ..), keep absolute
  return relativePath.startsWith('..') ? absolutePath : relativePath
}

/**
 * Gets the directory path for a given file or directory path.
 * If the path is a directory, returns the path itself.
 * If the path is a file or doesn't exist, returns the parent directory.
 *
 * @param path - The file or directory path
 * @returns The directory path
 */
export function getDirectoryForPath(path: string): string {
  const absolutePath = expandPath(path)
  // SECURITY: Skip filesystem operations for UNC paths to prevent NTLM credential leaks.
  if (absolutePath.startsWith('\\\\') || absolutePath.startsWith('//')) {
    return dirname(absolutePath)
  }
  try {
    const stats = getFsImplementation().statSync(absolutePath)
    if (stats.isDirectory()) {
      return absolutePath
    }
  } catch {
    // Path doesn't exist or can't be accessed
  }
  // If it's not a directory or doesn't exist, return the parent directory
  return dirname(absolutePath)
}

/**
 * Checks if a path contains directory traversal patterns that navigate to parent directories.
 *
 * @param path - The path to check for traversal patterns
 * @returns true if the path contains traversal (e.g., '../', '..\', or ends with '..')
 */
export function containsPathTraversal(path: string): boolean {
  return /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(path)
}

/**
 * Cheap pre-check for a literal `..` component before full resolution: the
 * component form of {@link containsPathTraversal}, read with either
 * separator so a mixed Windows path is judged too.
 */
export function hasTraversalComponent(path: string): boolean {
  return path.split(/[\\/]+/).includes('..')
}

// Control chars plus Unicode line separators (NEL, LS, PS): newline-bearing
// paths are legal POSIX names, but they corrupt line-delimited output (log
// lines, protocol frames) and can forge entries in it.
const UNSAFE_PATH_CHARS = /[\x00-\x1f\x7f\x85\u2028\u2029]/

/** True when `path` contains control characters or line separators. */
export function hasUnsafePathChars(path: string): boolean {
  return UNSAFE_PATH_CHARS.test(path)
}

export type WithinOptions = {
  /**
   * Follow symlinks before deciding (default). False compares normalized
   * lexical components only - no filesystem access - so it is cheap on hot
   * paths and rejects `..` escapes even for a relative root like '.'.
   */
  resolve?: boolean
}

/** True when `path` equals `root` or lies below it (see {@link relativeWithin}). */
export function isWithin(
  path: string,
  root: string,
  options: WithinOptions = {},
): boolean {
  return relativeWithin(path, root, options) !== null
}

/**
 * `target` relative to `root` (POSIX separators, `'.'` for the root itself),
 * or null when it is outside or either path is empty.
 *
 * With `resolve` (the default), symlinks are followed as far as the path
 * exists (`realpath`) and `..` is applied, and on Windows the comparison is
 * case-insensitive. Without it, only lexical components are normalized.
 * Prefer this to `target.startsWith(root)`, which also matches a sibling like
 * `root-extra`.
 */
export function relativeWithin(
  target: string,
  root: string,
  { resolve: shouldResolve = true }: WithinOptions = {},
): string | null {
  if (!target || !root) {
    return null
  }
  try {
    const canonical = shouldResolve
      ? canonicalForContainment
      : (path: string): string => resolve(path)
    const rel = relative(canonical(root), canonical(target))
    // Both separators: a mixed-separator Windows path must not slip through.
    if (isAbsolute(rel) || rel === '..' || /^\.\.[\\/]/.test(rel)) {
      return null
    }
    return rel === '' ? '.' : rel.split(/[\\/]/).join('/')
  } catch {
    return null
  }
}

/**
 * The absolute path with symlinks resolved as far as it exists: the full
 * `realpath` when possible, else the real parent plus the (not yet existing)
 * leaf name, else the lexical absolute path.
 */
function canonicalForContainment(path: string): string {
  const absolute = resolve(path)
  try {
    return realpathSync(absolute)
  } catch {
    // Not on disk (or unreadable): fall through.
  }
  try {
    return join(realpathSync(dirname(absolute)), basename(absolute))
  } catch {
    return absolute
  }
}

/**
 * Error message when `target` does not resolve inside `root`, else null.
 * Symlinks and `..` are followed before the decision.
 */
export function validateWithinDir(target: string, root: string): string | null {
  if (relativeWithin(target, root) !== null) {
    return null
  }
  return `Path escapes allowed directory: ${target} is not inside ${root}`
}

// Re-export from the shared zero-dep source.
export { sanitizePath } from './sessionStoragePortable.js'

/**
 * Normalizes a path for use as a JSON config key.
 * On Windows, paths can have inconsistent separators (C:\path vs C:/path)
 * depending on whether they come from git, Node.js APIs, or user input.
 * This normalizes to forward slashes for consistent JSON serialization.
 *
 * @param path - The path to normalize
 * @returns The normalized path with consistent forward slashes
 */
export function normalizePathForConfigKey(path: string): string {
  // First use Node's normalize to resolve . and .. segments
  const normalized = normalize(path)
  // Then convert all backslashes to forward slashes for consistent JSON keys
  // This is safe because forward slashes work in Windows paths for most operations
  return normalized.replace(/\\/g, '/')
}
