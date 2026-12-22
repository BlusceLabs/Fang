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
import { getSecureStorage } from './secureStorage/index.js'
import type { SecureStorageData } from './secureStorage/types.js'

/** Provider id, 'random' (with failover), false (disabled), or automatic. */
export type WebSearchSelection = string | 'random' | false | undefined

type FangWebSearchConfig = {
  provider?: string | false
  /** Response memo TTL in minutes; 0 disables the memo (default 20). */
  cacheMinutes?: number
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

/**
 * Response memo TTL in minutes from the global config (default 20; 0 disables
 * the memo). Clamped to 1-1440 by the consumer, so a typo cannot make it
 * unbounded.
 */
export function getWebSearchCacheMinutes(): number {
  const configured = readConfig()?.cacheMinutes
  return typeof configured === 'number' && Number.isFinite(configured)
    ? configured
    : 20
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

function readWebSearchKeys(data: SecureStorageData | null): Record<string, string> {
  const values = data?.fangWebSearchApiKeys
  if (!values || typeof values !== 'object') return {}
  return { ...values }
}

/** Stored web-search API key for one provider, if any. */
export function getStoredWebSearchApiKey(providerId: string): string | undefined {
  try {
    return readWebSearchKeys(getSecureStorage().read())[providerId.toLowerCase()]
  } catch {
    return undefined
  }
}

/** Save (or replace) a web-search provider API key. */
export function setStoredWebSearchApiKey(
  providerId: string,
  apiKey: string,
): { success: boolean; warning?: string } {
  try {
    const storage = getSecureStorage()
    const data = storage.read() ?? {}
    const keys = {
      ...readWebSearchKeys(data),
      [providerId.toLowerCase()]: apiKey,
    }
    return storage.update({ ...data, fangWebSearchApiKeys: keys })
  } catch {
    return { success: false }
  }
}
