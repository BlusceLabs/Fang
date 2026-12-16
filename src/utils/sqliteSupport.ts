/**
 * SQLite helpers shared by any SQLite-backed store (MCP servers, plugins,
 * future local stores).
 *
 * Fang's own session storage is JSONL files, so this module holds only the
 * database-agnostic pieces of the original Python helper: mount-type
 * detection for WAL safety, the WAL-reset-bug version gate, durability
 * configuration parsing, SQLite URI construction and file-permission
 * helpers. The connection-level journal-mode policy lives in the store that
 * owns the connection.
 */

import { accessSync, chmodSync, constants, existsSync, lstatSync } from 'fs'
import { readFileSync } from 'fs'
import { basename, dirname, resolve } from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import { getFangConfigHomeDir } from './envUtils.js'

// ── Mount-type detection (Linux /proc/self/mountinfo) ───────────────────

// Docker Desktop / OrbStack / Podman expose host bind mounts to the guest as
// virtiofs or 9p. WAL's -shm file must be coherent shared memory for every
// opener; across the VM boundary it is not, and the failure is silent.
const CROSS_VM_FSTYPES = new Set(['virtiofs', 'fuse.virtiofs', '9p', '9p2000', '9p2000.l', '9p2000.u'])

// Network filesystems: every WAL -shm lock is a server round trip there.
const NETWORK_FS_FSTYPES = new Set(['nfs', 'nfs4', 'cifs', 'smb', 'smb2', 'smb3', 'sshfs', 'fuse.sshfs'])

const mountTypeCache = new Map<string, string>()

/**
 * fstype of the longest mount point that is a prefix of `directory`
 * ('' if unreadable / no match).
 */
export function mountinfoFstype(
  directory: string,
  mountinfoPath = '/proc/self/mountinfo',
): string {
  const cached = mountTypeCache.get(directory)
  if (cached !== undefined) return cached

  let fstype = ''
  try {
    const lines = readFileSync(mountinfoPath, 'utf8').split('\n')
    let bestLength = -1
    for (const line of lines) {
      // proc(5): <id> <parent> <maj:min> <root> <mount point> <opts> [...] - <fstype> <source> <super opts>
      const sep = line.indexOf(' - ')
      if (sep === -1) continue
      const fields = line.slice(0, sep).trim().split(/\s+/)
      const tail = line.slice(sep + 3).trim().split(/\s+/)
      if (fields.length < 5 || tail.length === 0) continue
      let mountPoint = fields[4]!
      if (mountPoint.includes('\\')) {
        // octal escapes (\040 = space)
        mountPoint = mountPoint.replace(/\\([0-7]{3})/g, (_m, oct) =>
          String.fromCharCode(parseInt(oct, 8)),
        )
      }
      if (directory === mountPoint || directory.startsWith(mountPoint.replace(/\/+$/, '') + '/')) {
        if (mountPoint.length > bestLength) {
          bestLength = mountPoint.length
          fstype = (tail[0] ?? '').toLowerCase()
        }
      }
    }
  } catch {
    fstype = ''
  }
  mountTypeCache.set(directory, fstype)
  return fstype
}

/** True only when `path` sits on a virtiofs/9p (cross-VM) mount. */
export function pathOnCrossVmFs(path: string): boolean {
  if (process.platform !== 'linux') return false
  let directory: string
  try {
    directory = dirname(resolve(path)) || '/'
  } catch {
    return false
  }
  return CROSS_VM_FSTYPES.has(mountinfoFstype(directory))
}

/** True only when `path` sits on an nfs/cifs/smb/sshfs mount. */
export function pathOnNetworkFs(path: string): boolean {
  if (process.platform !== 'linux') return false
  let directory: string
  try {
    directory = dirname(resolve(path)) || '/'
  } catch {
    return false
  }
  return NETWORK_FS_FSTYPES.has(mountinfoFstype(directory))
}

// ── SQLite version gate ─────────────────────────────────────────────────

function versionTriple(parts: readonly number[]): [number, number, number] {
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0]
}

/**
 * True when SQLite `version` has the WAL-reset corruption bug
 * (3.7.0–3.51.2; fixed 3.51.3+, backports 3.50.7 / 3.44.6).
 * https://sqlite.org/wal.html#walresetbug
 */
export function isSqliteWalResetVulnerable(
  version: [number, number, number] = [3, 50, 4],
): boolean {
  const info = versionTriple(version)
  const atLeast = (v: [number, number, number]): boolean =>
    info[0] !== v[0]
      ? info[0] > v[0]
      : info[1] !== v[1]
        ? info[1] > v[1]
        : info[2] >= v[2]
  const below = (v: [number, number, number]): boolean => !atLeast(v)
  return !(
    below([3, 7, 0]) ||
    atLeast([3, 51, 3]) ||
    (atLeast([3, 50, 7]) && below([3, 51, 0])) ||
    (atLeast([3, 44, 6]) && below([3, 45, 0]))
  )
}

// ── Durability configuration ───────────────────────────────────────────

const SYNCHRONOUS_LEVELS: Record<string, number> = {
  OFF: 0,
  NORMAL: 1,
  FULL: 2,
  EXTRA: 3,
}

/**
 * Map a configured `synchronous` value (`OFF`/`NORMAL`/`FULL`/`EXTRA` any
 * case, or `0`-`3`) to its PRAGMA integer; undefined for anything else so the
 * caller can warn and leave the level untouched (guessing at durability is
 * worse).
 */
export function resolveSynchronousLevel(rawValue: unknown): number | undefined {
  if (typeof rawValue === 'boolean') {
    // YAML turns bare on/off into a boolean; "off" is a real choice.
    return rawValue === false ? 0 : undefined
  }
  if (typeof rawValue === 'number') {
    return Number.isInteger(rawValue) && rawValue in [0, 1, 2, 3]
      ? rawValue
      : undefined
  }
  const text = String(rawValue).trim()
  const named = SYNCHRONOUS_LEVELS[text.toUpperCase()]
  if (named !== undefined) return named
  const numeric = Number(text)
  return Number.isInteger(numeric) && numeric >= 0 && numeric <= 3
    ? numeric
    : undefined
}

// ── File helpers ───────────────────────────────────────────────────────

/**
 * `file:` URI for a `mode=ro` open. `pathToFileURL` percent-encodes `?`/`#`
 * in the path; a raw `file:{path}?mode=ro` truncates there and opens the
 * wrong (empty) database.
 */
export function readOnlyDbUri(dbPath: string): string {
  return pathToFileURL(resolve(dbPath)).href + '?mode=ro'
}

/** Filesystem path from a `file:` URL (e.g. `import.meta.url`). */
export function pathFromFileUrl(url: string): string {
  return url.startsWith('file:') ? fileURLToPath(url) : url
}

/**
 * Tighten existing state-database files (and sidecars) to 0600.
 *
 * Uses `chmod` on the path rather than open+close: closing a descriptor
 * would drop every POSIX lock the process holds on that inode, including
 * those of an already-open connection to the same database. Best-effort:
 * failures are ignored so a read-only store stays observational.
 */
export function secureDbFiles(
  dbPath: string,
  { createMain = false }: { createMain?: boolean } = {},
): void {
  if (process.platform === 'win32') return

  if (createMain && !existsSync(dbPath)) {
    try {
      // O_EXCL: only a brand-new inode gets a descriptor.
      const fd = require('fs').openSync(
        dbPath,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
        0o600,
      )
      require('fs').closeSync(fd)
    } catch {
      // already exists or not creatable
    }
  }

  for (const path of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    try {
      if (lstatSync(path).isFile()) chmodSync(path, 0o600)
    } catch {
      // missing or not ours
    }
  }
}

/**
 * True when `path` is read-write for this user OR no longer exists (a live
 * sibling connection can unlink -wal/-shm between listing and checking).
 */
export function isReadWriteOrVanished(path: string): boolean {
  const mode = constants.R_OK | constants.W_OK
  const check = (): boolean => {
    try {
      accessSync(path, mode)
      return true
    } catch {
      return false
    }
  }
  return check() || !existsSync(path) || check()
}

/** Display name of the Fang home, e.g. `~/.fang` when under the user's home. */
export function displayFangHome(): string {
  const home = getFangConfigHomeDir()
  const userHome = process.env.HOME ?? process.env.USERPROFILE
  return userHome && home.startsWith(userHome)
    ? `~${home.slice(userHome.length)}`
    : home
}

export { basename }
