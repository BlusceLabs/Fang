/**
 * Persistence of the context-collapse commit log and staged snapshot.
 *
 * Commits are append-only and replayed in order on resume; snapshots are
 * last-wins. Entries are written to the transcript by the collapse machinery
 * and replayed here when a session is restored.
 */
import type {
  ContextCollapseCommitEntry,
  ContextCollapseSnapshotEntry,
} from '../../types/logs.js'
import { logForDebugging } from '../../utils/debug.js'

const commits: ContextCollapseCommitEntry[] = []
let snapshot: ContextCollapseSnapshotEntry | undefined

/**
 * Replay a restored session's collapse state.
 * Called when resuming with a transcript that contains collapse entries.
 */
export function restoreFromEntries(
  entries: ContextCollapseCommitEntry[],
  restoredSnapshot: ContextCollapseSnapshotEntry | undefined,
): void {
  resetContextCollapsePersistState()
  for (const entry of entries) {
    commits.push(entry)
  }
  snapshot = restoredSnapshot
  logForDebugging(
    `[context-collapse] restored ${commits.length} commit(s)` +
      (snapshot
        ? `, snapshot with ${snapshot.staged.length} staged span(s)`
        : ''),
  )
}

/** Record a new commit (also called while replaying). */
export function registerCommit(entry: ContextCollapseCommitEntry): void {
  commits.push(entry)
}

/** Replace the staged snapshot (last-wins). */
export function registerSnapshot(
  entry: ContextCollapseSnapshotEntry | undefined,
): void {
  snapshot = entry
}

/** All commits, in order. */
export function getCommits(): readonly ContextCollapseCommitEntry[] {
  return commits
}

/** The last applied snapshot, if any. */
export function getSnapshot(): ContextCollapseSnapshotEntry | undefined {
  return snapshot
}

/** Clear in-memory collapse state (session reset). */
export function resetContextCollapsePersistState(): void {
  commits.length = 0
  snapshot = undefined
}
