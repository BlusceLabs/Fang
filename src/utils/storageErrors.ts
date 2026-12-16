/**
 * Error-classification predicates for storage failures.
 *
 * A persistence contract error answers by its type: its `cause` (or its
 * errno, for contention and a full disk) decides. Anything else - a live
 * driver exception or a string that survived RPC wrapping - is classified by
 * its database result code and then its text.
 *
 * Fang stores sessions as JSONL files, but MCP servers (e.g. SQLite-backed
 * ones) can surface database errors through tool results, so the SQLite
 * result-code logic is kept.
 */

import { getErrnoCode } from './errors.js'

/** Coarse cause buckets, in the order the classifier can return them. */
export const PERSISTENCE_ERROR_CAUSES = [
  'locked',
  'disk_full',
  'disk',
  'corrupt',
  'session_row_missing',
  'fts_index',
  'replaced',
  'deleted_wal',
  'compression',
  'compression_closed',
  'turn_lease',
  'unknown',
] as const

export type PersistenceErrorCause = (typeof PERSISTENCE_ERROR_CAUSES)[number]

/** An error that declares its own cause (Fang's storage contract). */
export interface CausedError extends Error {
  cause?: PersistenceErrorCause | string
}

interface SqliteErrorLike {
  sqlite_errorcode?: number
}

// ── SQLite result codes (stable across releases) ────────────────────────

const SQLITE_LOCKED = 6
const SQLITE_BUSY = 5
const SQLITE_CORRUPT_VTAB = 267
const SQLITE_CONSTRAINT_FOREIGNKEY = 787

// Malformed schema: `sqlite_master` itself is inconsistent (typically a
// DUPLICATE CREATE VIRTUAL TABLE row). SQLite parses the whole schema while
// preparing the FIRST statement, so EVERY statement raises.
const MALFORMED_SCHEMA_MARKERS = ['malformed database schema']
const MALFORMED_DB_MARKERS = [
  ...MALFORMED_SCHEMA_MARKERS,
  'database disk image is malformed',
]

function textOf(value: unknown): string {
  // For errors use the message only: String(error) prepends "Error: ",
  // which breaks prefix checks like `fts5:`.
  const text = value instanceof Error ? value.message : String(value ?? '')
  return text.toLowerCase()
}

/** Malformed-schema OR generic corrupt-image error (diagnostics / offline recovery). */
export function isMalformedDbError(error: unknown): boolean {
  const text = textOf(error)
  return MALFORMED_DB_MARKERS.some(marker => text.includes(marker))
}

/**
 * Primary result code (extended codes keep it in the low byte); undefined
 * when unknown.
 */
function sqlitePrimaryCode(value: unknown): number | undefined {
  const code = (value as SqliteErrorLike | null)?.sqlite_errorcode
  return typeof code === 'number' ? code & 0xff : undefined
}

/**
 * SQLITE_BUSY / SQLITE_LOCKED: wait and retry, never treat as damage. A known
 * result code decides; only without one (re-raised messages, RPC-wrapped
 * strings) does the text.
 */
export function isSqliteLockError(value: unknown): boolean {
  const code = sqlitePrimaryCode(value)
  if (code !== undefined) {
    return code === SQLITE_BUSY || code === SQLITE_LOCKED
  }
  const text = textOf(value)
  return text.includes('locked') || text.includes('busy')
}

/** The cause a contract error declares, or undefined when it declares none. */
function typedCause(value: unknown): PersistenceErrorCause | undefined {
  if (value instanceof Error) {
    const cause = (value as CausedError).cause
    if (typeof cause === 'string' && cause !== 'unknown' && cause !== '') {
      return cause as PersistenceErrorCause
    }
  }
  return undefined
}

/** Busy right now: wait and retry. */
export function isLockContention(value: unknown): boolean {
  if (typedCause(value) !== undefined) return false
  return isSqliteLockError(value)
}

// "Filesystem cannot accept another write" substrings (errno, driver text,
// wrapped RPC strings).
const DISK_FULL_MARKERS = [
  'no space left on device',
  'not enough space',
  'database or disk is full', // SQLITE_FULL
  'disk full',
  'full disk',
  'disk is full',
  'enospc',
  'disk quota exceeded', // EDQUOT: the user's share is full
]

// EDQUOT: a quota is a full disk for this user (absent on Windows).
const DISK_FULL_ERRNOS = new Set(['ENOSPC', 'EDQUOT'])

/** Disk-full / ENOSPC / EDQUOT, from the error's code or its text. */
export function isDiskFullError(value: unknown): boolean {
  if (value === undefined || value === null) return false
  if (DISK_FULL_ERRNOS.has(getErrnoCode(value) ?? '')) return true
  const text = textOf(value)
  return DISK_FULL_MARKERS.some(marker => text.includes(marker))
}

// "Database FILE structurally damaged" substrings. "database disk image is
// malformed" contains "disk", so corruption must be checked before the disk
// bucket or B-tree corruption reads as "free some disk space".
const DB_CORRUPTION_MARKERS = [
  'malformed',
  'file is not a database',
  'not a database',
  'database corruption',
]

// Every FTS object hangs off this prefix (virtual tables + shadow b-trees).
const FTS_OBJECT_RE = /\bmessages_fts\w*/

/**
 * Corruption the database itself attributes to the FTS index layer.
 *
 * A known result code outranks prose: SQLITE_CORRUPT_VTAB is FTS-scoped even
 * with generic malformed-image text, while bare SQLITE_CORRUPT / SQLITE_NOTADB
 * carry no object scope and any other known code contradicts FTS-looking
 * prose, so both fail closed. Only without a code does the text decide, and
 * then only an `fts5:` corruption report or a corruption marker that names a
 * `messages_fts*` object counts.
 */
export function isFtsScopedCorruptionError(value: unknown): boolean {
  if (value === undefined || value === null) return false

  const rawCode = (value as SqliteErrorLike).sqlite_errorcode
  if (typeof rawCode === 'number') {
    return rawCode === SQLITE_CORRUPT_VTAB
  }

  const text = textOf(value)
  if (!FTS_OBJECT_RE.test(text)) return false
  if (text.startsWith('fts5:') && text.includes('corrupt')) return true
  return DB_CORRUPTION_MARKERS.some(marker => text.includes(marker))
}

const PERSISTENCE_CAUSE_BY_PHRASE: ReadonlyArray<[readonly string[], PersistenceErrorCause]> = [
  [['turn lease'], 'turn_lease'],
  [['closed by compression'], 'compression_closed'],
  [['being compressed', 'compression lease'], 'compression'],
  // RPC-wrapped errors lose their exception type; keep the sidecar/main split.
  [['deleted state.db-wal', 'deleted state.db-shm'], 'deleted_wal'],
  [['was replaced underneath'], 'replaced'],
  [DB_CORRUPTION_MARKERS, 'corrupt'],
  [['locked', 'busy'], 'locked'],
  // A flush rejected by the session-row FK: the row was removed under a live agent.
  [['foreign key constraint failed'], 'session_row_missing'],
]

/**
 * Coarse cause bucket so the user's guidance matches: "locked" = busy, retry;
 * "disk" = full/read-only/permissions; "compression" = a live lease refused
 * the write; "compression_closed" = adopt the rotated session id;
 * "turn_lease" = fencing, not storage; "corrupt" = file damage (repair path,
 * not disk space); "fts_index" = the corruption is scoped to the FTS index;
 * "replaced" = main-file replacement; "deleted_wal" = a retired sidecar
 * generation; "session_row_missing" = the session row was deleted under a
 * live agent.
 *
 * A contract error that declares its cause answers with it; any other error
 * or string is classified by result code, then by phrase. Corruption comes
 * BEFORE the lock/disk buckets ("disk image is malformed" contains "disk").
 */
export function classifyPersistenceError(
  value: unknown,
): PersistenceErrorCause {
  if (value === undefined || value === null) return 'unknown'

  const cause = typedCause(value)
  if (cause !== undefined) return cause

  // Filesystem errnos: a full or read-only disk, contention, I/O damage.
  switch (getErrnoCode(value)) {
    case 'ENOSPC':
    case 'EDQUOT':
    case 'EACCES':
    case 'EPERM':
    case 'EROFS':
      return 'disk'
    case 'EBUSY':
      return 'locked'
    case 'EIO':
      return 'corrupt'
    default:
      break
  }

  // Provenance before prose: an FTS-scoped result code (or, without one, an
  // fts5 report naming messages_fts*) is index damage, never whole-file
  // corruption.
  if (isFtsScopedCorruptionError(value)) return 'fts_index'
  if (sqlitePrimaryCode(value) === SQLITE_BUSY || sqlitePrimaryCode(value) === SQLITE_LOCKED) {
    return 'locked'
  }
  if ((value as SqliteErrorLike).sqlite_errorcode === SQLITE_CONSTRAINT_FOREIGNKEY) {
    return 'session_row_missing'
  }

  const text = textOf(value)
  for (const [markers, phraseCause] of PERSISTENCE_CAUSE_BY_PHRASE) {
    if (markers.some(marker => text.includes(marker))) return phraseCause
  }
  if (
    isDiskFullError(value) ||
    ['disk', 'readonly', 'read-only'].some(marker => text.includes(marker))
  ) {
    return 'disk'
  }
  return 'unknown'
}
