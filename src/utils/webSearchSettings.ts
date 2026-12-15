/**
 * Persisted web search selection.
 *
 * Mirrors upstream's `websearch` config: the user can pick a provider, ask for
 * a random provider with failover, or disable web search entirely. The choice
 * lives in the global config under `fangWebSearch`; environment variables
 * override it for one process.
 */

import { getGlobalConfig, saveGlobalConfig } from './config.js'
import { isEnvTruthy } from './envUtils.js'

/** Provider id, 'random' (with failover), false (disabled), or automatic. */
export type WebSearchSelection = string | 'random' | false | undefined

type FangWebSearchConfig = {
  provider?: string | false
}

function readConfig(): FangWebSearchConfig | undefined {
  try {
    return (getGlobalConfig() as { fangWebSearch?: FangWebSearchConfig })
      .fangWebSearch
  } catch {
    // Config is not readable yet (early startup, tests) - behave automatic.
    return undefined
  }
}

function normalizeProvider(value: string | undefined): WebSearchSelection {
  const normalized = value?.trim().toLowerCase()
  if (!normalized) return undefined
  if (['off', 'false', 'none', 'disabled'].includes(normalized)) return false
  if (normalized === 'random') return 'random'
  return normalized
}

/** Current selection: disabled, a provider id, 'random', or automatic. */
export function getWebSearchSelection(): WebSearchSelection {
  if (isEnvTruthy(process.env.FANG_WEBSEARCH_DISABLED)) return false
  const fromEnv = normalizeProvider(process.env.FANG_WEBSEARCH_PROVIDER)
  if (fromEnv !== undefined) return fromEnv
  return readConfig()?.provider
}

/** Persist a selection (undefined restores automatic provider choice). */
export function setWebSearchSelection(selection: WebSearchSelection): void {
  saveGlobalConfig(config => {
    const next = { ...config } as typeof config & {
      fangWebSearch?: FangWebSearchConfig
    }
    if (selection === undefined) {
      delete next.fangWebSearch
    } else {
      next.fangWebSearch = { ...next.fangWebSearch, provider: selection }
    }
    return next
  })
}

/** Human-readable label for a selection. */
export function describeWebSearchSelection(
  selection: WebSearchSelection,
): string {
  if (selection === false) return 'disabled'
  if (selection === 'random') return 'random provider'
  if (selection) return selection
  return 'automatic'
}
