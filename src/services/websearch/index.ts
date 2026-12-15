/**
 * Web search for Fang.
 *
 * Mirrors upstream's WebSearch service:
 *  - providers form a registry; the selection is persisted in the global
 *    config (see utils/webSearchSettings.ts)
 *  - an API provider is available when its key variable is set, while the
 *    HTML engines are keyless (Bing, DuckDuckGo, Brave, Mojeek, Marginalia,
 *    Google); SearXNG needs SEARXNG_URL
 *  - `random` selection fails over between providers, with cooldowns after
 *    rate limits or quota errors and affinity for the provider that worked
 */

import { isEnvTruthy } from '../../utils/envUtils.js'
import {
  getWebSearchSelection,
  type WebSearchSelection,
} from '../../utils/webSearchSettings.js'
import { HTML_SEARCH_PROVIDERS } from './htmlSearch.js'
import { API_WEB_SEARCH_PROVIDERS } from './providers.js'
import type { WebSearchProvider, WebSearchResponse } from './types.js'

export const WEB_SEARCH_PROVIDERS: readonly WebSearchProvider[] = [
  ...API_WEB_SEARCH_PROVIDERS,
  ...HTML_SEARCH_PROVIDERS,
]

export { API_WEB_SEARCH_PROVIDERS, HTML_SEARCH_PROVIDERS }
export type {
  WebSearchProvider,
  WebSearchResponse,
  WebSearchResult,
} from './types.js'
export {
  describeWebSearchSelection,
  getWebSearchSelection,
  setWebSearchSelection,
  type WebSearchSelection,
} from '../../utils/webSearchSettings.js'

/** Rate limits retry soon; quota and captcha errors wait longer. */
const COOLDOWN_RATE_LIMIT_MS = 60_000
const COOLDOWN_QUOTA_MS = 15 * 60_000
/** Bound failover latency when many providers are configured. */
const MAX_RANDOM_ATTEMPTS = 3

const providerCooldowns = new Map<string, { until: number; error: Error }>()
let preferredProviderId: string | undefined

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

function cooldownFor(error: Error): number | undefined {
  const status = Number(/HTTP (\d{3})/.exec(error.message)?.[1])
  if (status === 429) return COOLDOWN_RATE_LIMIT_MS
  if (status === 402 || status === 432) return COOLDOWN_QUOTA_MS
  if (/captcha|rate limit|too many requests/i.test(error.message)) {
    return COOLDOWN_RATE_LIMIT_MS
  }
  if (/quota|exceeded/i.test(error.message)) return COOLDOWN_QUOTA_MS
  return undefined
}

function randomOrder(providers: WebSearchProvider[]): WebSearchProvider[] {
  // Keep the provider that last worked first (upstream's session affinity),
  // then shuffle the rest.
  const preferred = preferredProviderId
    ? providers.find(provider => provider.id === preferredProviderId)
    : undefined
  const rest = providers.filter(provider => provider !== preferred)
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[rest[i], rest[j]] = [rest[j]!, rest[i]!]
  }
  return preferred ? [preferred, ...rest] : rest
}

function orderForSelection(
  selection: WebSearchSelection,
  available: WebSearchProvider[],
): WebSearchProvider[] {
  if (typeof selection === 'string' && selection !== 'random') {
    const chosen = available.find(provider => provider.id === selection)
    if (chosen) {
      return [chosen, ...available.filter(provider => provider.id !== chosen.id)]
    }
  }
  if (preferredProviderId) {
    const preferred = available.find(
      provider => provider.id === preferredProviderId,
    )
    if (preferred) {
      return [
        preferred,
        ...available.filter(provider => provider.id !== preferred.id),
      ]
    }
  }
  return available
}

/** Providers that can run with the current environment. */
export function availableWebSearchProviders(
  env: NodeJS.ProcessEnv = process.env,
): WebSearchProvider[] {
  return WEB_SEARCH_PROVIDERS.filter(
    provider =>
      (provider.env ? Boolean(env[provider.env]?.trim()) : false) ||
      provider.keylessByDefault === true ||
      (provider.keyless === true &&
        isEnvTruthy(env.FANG_WEBSEARCH_ALLOW_KEYLESS)),
  )
}

/** The provider a non-random query will use, if any. */
export function resolveWebSearchProvider(
  env: NodeJS.ProcessEnv = process.env,
  selection: WebSearchSelection = getWebSearchSelection(),
): WebSearchProvider | undefined {
  if (selection === false) return undefined
  const available = availableWebSearchProviders(env)
  if (typeof selection === 'string' && selection !== 'random') {
    return (
      available.find(provider => provider.id === selection) ?? available[0]
    )
  }
  return available[0]
}

export function hasWebSearchProvider(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return availableWebSearchProviders(env).length > 0
}

/** Hint shown when no provider is configured. */
export function webSearchSetupHint(): string {
  return `Set one of ${WEB_SEARCH_PROVIDERS.filter(
    provider => provider.env,
  )
    .map(provider => `${provider.env} (${provider.name})`)
    .join(', ')}.`
}

export async function queryWebSearch(
  query: string,
  options: {
    signal?: AbortSignal
    onProvider?: (provider: WebSearchProvider) => void
  } = {},
): Promise<WebSearchResponse> {
  const selection = getWebSearchSelection()
  if (selection === false) {
    throw new Error('Web search is disabled. Run /websearch to enable it.')
  }
  const available = availableWebSearchProviders()
  if (available.length === 0) {
    throw new Error(
      `No web search provider is configured. ${webSearchSetupHint()}`,
    )
  }

  const isRandom = selection === 'random'
  const ordered = isRandom
    ? randomOrder(available)
    : orderForSelection(selection, available)
  const attempts = isRandom
    ? Math.min(MAX_RANDOM_ATTEMPTS, ordered.length)
    : 1
  let lastError: Error | undefined

  for (let index = 0; index < attempts; index++) {
    const provider = ordered[index]!
    if (isRandom) {
      const cooldown = providerCooldowns.get(provider.id)
      if (cooldown && cooldown.until > Date.now()) {
        lastError ??= cooldown.error
        continue
      }
    }
    options.onProvider?.(provider)
    try {
      const results = await provider.search(query, {
        signal: options.signal,
        apiKey: provider.env
          ? process.env[provider.env]?.trim() || undefined
          : undefined,
      })
      preferredProviderId = provider.id
      return {
        providerId: provider.id,
        providerName: provider.name,
        results,
      }
    } catch (error) {
      const failure = toError(error)
      if (options.signal?.aborted) throw failure
      lastError = failure
      // Only random selection fails over; an explicitly chosen provider's
      // error stays visible.
      if (!isRandom) throw failure
      const cooldownMs = cooldownFor(failure)
      if (cooldownMs !== undefined) {
        providerCooldowns.set(provider.id, {
          until: Date.now() + cooldownMs,
          error: failure,
        })
      }
    }
  }

  throw lastError ?? new Error('Web search failed')
}
