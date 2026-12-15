/**
 * Cached-microcompact state (feature-gated `CACHED_MICROCOMPACT`).
 *
 * Tracks compactable tool results in conversation order and produces the
 * `cache_edits` block the API layer splices into the last user message. The
 * cached prefix is preserved by deleting tool results via cache editing
 * instead of rewriting the prompt.
 */
import { getCachedMCConfig } from './cachedMCConfig.js'

export {
  clearCachedMCConfigCache,
  getCachedMCConfig,
  isCachedMicrocompactEnabled,
  isModelSupportedForCacheEditing,
} from './cachedMCConfig.js'

/** One cache-editing deletion block, matching the API's cache_edits shape. */
export interface CacheEditsBlock {
  type: 'cache_edits'
  edits: { type: 'delete'; cache_reference: string }[]
}

/** A cache_edits block pinned to a specific user message position. */
export interface PinnedCacheEdits {
  userMessageIndex: number
  block: CacheEditsBlock
}

/** State kept across the session for cached microcompact. */
export interface CachedMCState {
  /** Edits already sent, kept so re-sent prefixes keep their deletions. */
  pinnedEdits: PinnedCacheEdits[]
  /** Tool-use ids registered as compactable. */
  registeredTools: Set<string>
  /** Registered tool-use ids in conversation order. */
  toolOrder: string[]
  /** Tool-use ids whose results were already deleted from the cache. */
  deletedRefs: Set<string>
  /** Tool-use ids grouped by their containing user message. */
  toolMessageGroups: string[][]
}

export function createCachedMCState(): CachedMCState {
  return {
    pinnedEdits: [],
    registeredTools: new Set(),
    toolOrder: [],
    deletedRefs: new Set(),
    toolMessageGroups: [],
  }
}

/** Called once edits have been sent; pinned blocks stay for re-sends. */
export function markToolsSentToAPI(_state: CachedMCState): void {}

/** Reset everything (new conversation / compaction). */
export function resetCachedMCState(state: CachedMCState): void {
  state.pinnedEdits.length = 0
  state.registeredTools.clear()
  state.toolOrder.length = 0
  state.deletedRefs.clear()
  state.toolMessageGroups.length = 0
}

/** Register a compactable tool result. Idempotent. */
export function registerToolResult(
  state: CachedMCState,
  toolUseId: string,
): void {
  if (state.registeredTools.has(toolUseId)) return
  state.registeredTools.add(toolUseId)
  state.toolOrder.push(toolUseId)
}

/** Record the tool results that arrived together in one user message. */
export function registerToolMessage(
  state: CachedMCState,
  groupIds: string[],
): void {
  if (groupIds.length > 0) {
    state.toolMessageGroups.push([...groupIds])
  }
}

/**
 * Pick the oldest tool results to delete. Only fires once the number of live
 * results reaches the configured threshold; keeps the most recent ones.
 * Whole message groups are deleted so tool_use/tool_result pairing stays
 * intact.
 */
export function getToolResultsToDelete(state: CachedMCState): string[] {
  const { triggerThreshold, keepRecent } = getCachedMCConfig()
  const liveCount = state.toolOrder.filter(id => !state.deletedRefs.has(id)).length
  if (liveCount < triggerThreshold) return []

  let excess = liveCount - keepRecent
  const toDelete: string[] = []
  for (const group of state.toolMessageGroups) {
    if (excess <= 0) break
    const live = group.filter(
      id => !state.deletedRefs.has(id) && state.registeredTools.has(id),
    )
    if (live.length === 0) continue
    toDelete.push(...live)
    excess -= live.length
  }

  // Fallback when no groups were recorded (restored state): plain order.
  if (toDelete.length === 0) {
    const live = state.toolOrder.filter(id => !state.deletedRefs.has(id))
    return live.slice(0, Math.max(0, live.length - keepRecent))
  }
  return toDelete
}

/**
 * Build the cache_edits block for a set of tool-use ids and mark them as
 * deleted. Returns null when there is nothing to delete.
 */
export function createCacheEditsBlock(
  state: CachedMCState,
  toolUseIds: string[],
): CacheEditsBlock | null {
  if (toolUseIds.length === 0) return null
  for (const id of toolUseIds) {
    state.deletedRefs.add(id)
  }
  return {
    type: 'cache_edits',
    edits: toolUseIds.map(id => ({ type: 'delete', cache_reference: id })),
  }
}
