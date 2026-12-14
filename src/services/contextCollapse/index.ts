/**
 * Context-collapse store (original not part of this snapshot). Exposes the
 * stats shape read by `TokenWarning.tsx` plus a subscription hook; with no
 * collapse engine, stats stay at zero.
 */

export interface ContextCollapseStats {
  collapsedSpans: number
  stagedSpans: number
  health: {
    totalErrors: number
    totalEmptySpawns: number
    emptySpawnWarningEmitted: boolean
  }
}

const stats: ContextCollapseStats = {
  collapsedSpans: 0,
  stagedSpans: 0,
  health: {
    totalErrors: 0,
    totalEmptySpawns: 0,
    emptySpawnWarningEmitted: false,
  },
}

export function getStats(): ContextCollapseStats {
  return stats
}

/** Subscribe to stats changes. Returns an unsubscribe function. */
export function subscribe(_listener: () => void): () => void {
  return () => {}
}
