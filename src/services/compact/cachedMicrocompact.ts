/**
 * Cached-microcompact state (feature-gated `CACHED_MICROCOMPACT`). The
 * original implementation is not part of this snapshot; this keeps the state
 * shape that `microCompact.ts` reads and writes.
 */

export interface CacheEditsBlock {
  [key: string]: unknown
}

export interface PinnedCacheEdits {
  userMessageIndex: number
  block: CacheEditsBlock
}

export interface CachedMCState {
  pinnedEdits: PinnedCacheEdits[]
}

export function createCachedMCState(): CachedMCState {
  return { pinnedEdits: [] }
}

export function markToolsSentToAPI(_state: CachedMCState): void {}

export function resetCachedMCState(state: CachedMCState): void {
  state.pinnedEdits.length = 0
}
