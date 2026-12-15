/**
 * Configuration for cached microcompact / cache editing (feature-gated
 * `CACHED_MICROCOMPACT`). Values come from GrowthBook; defaults keep the
 * feature off until the backend enables it.
 */
import { getFeatureValue_CACHED_MAY_BE_STALE } from '../analytics/growthbook.js'

export type CachedMCConfig = {
  /** Master switch for cache-editing microcompact. */
  enabled: boolean
  /** Number of compactable tool results that triggers deletion. */
  triggerThreshold: number
  /** Most recent tool results to keep. */
  keepRecent: number
  /** Model-id substrings that support cache editing. */
  supportedModels: string[]
  /** Tell the model in the system prompt to summarize tool results. */
  systemPromptSuggestSummaries: boolean
}

const DEFAULT_CACHED_MC_CONFIG: CachedMCConfig = {
  enabled: false,
  triggerThreshold: 50,
  keepRecent: 5,
  supportedModels: ['claude-'],
  systemPromptSuggestSummaries: true,
}

let cachedConfig: CachedMCConfig | null = null

/** Read the cached-microcompact config (memoized for the process). */
export function getCachedMCConfig(): CachedMCConfig {
  if (cachedConfig === null) {
    const remote = getFeatureValue_CACHED_MAY_BE_STALE<Partial<CachedMCConfig>>(
      'tengu_cached_microcompact_config',
      {},
    )
    cachedConfig = { ...DEFAULT_CACHED_MC_CONFIG, ...remote }
  }
  return cachedConfig
}

/** Drop the memoized config (tests / settings reload). */
export function clearCachedMCConfigCache(): void {
  cachedConfig = null
}

/** Whether cached microcompact is enabled by config. */
export function isCachedMicrocompactEnabled(): boolean {
  return getCachedMCConfig().enabled
}

/** Whether the given model supports cache editing. */
export function isModelSupportedForCacheEditing(model: string): boolean {
  return getCachedMCConfig().supportedModels.some(pattern =>
    model.includes(pattern),
  )
}
