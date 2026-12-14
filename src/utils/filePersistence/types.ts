/**
 * Shared types and limits for BYOC file persistence.
 *
 * The original module is not part of this snapshot; these shapes match how
 * `filePersistence.ts` and `outputsScanner.ts` use them.
 */

/** Subdirectory (under the session dir) where persisted outputs live. */
export const OUTPUTS_SUBDIR = 'outputs'

/** Maximum number of modified files persisted per turn. */
export const FILE_COUNT_LIMIT = 100

/** Parallel uploads when persisting files. */
export const DEFAULT_UPLOAD_CONCURRENCY = 4

/** Timestamp (ms since epoch) at which the current turn started. */
export type TurnStartTime = number

/** A file successfully persisted to the files API. */
export interface PersistedFile {
  filename: string
  file_id: string
}

/** A file that failed to persist. */
export interface FailedPersistence {
  filename: string
  error: string
}

/** Result of persisting a turn's modified files. */
export interface FilesPersistedEventData {
  files: PersistedFile[]
  failed: FailedPersistence[]
}
