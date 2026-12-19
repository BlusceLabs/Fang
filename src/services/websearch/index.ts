/**
 * Web search for Fang.
 *
 * Mirrors upstream's WebSearch service:
 *  - providers form a registry; the selection is persisted in the global
 *    config (see utils/webSearchSettings.ts)
 *  - an API provider is available when its key variable is set, while the
 *    HTML engines are keyless (Bing, DuckDuckGo, Brave, Mojeek, Marginalia);
 *    SearXNG needs SEARXNG_URL and DDGS runs through the Python bridge
 *  - `random` selection fails over between providers, with cooldowns after
 *    rate limits or quota errors and affinity for the provider that worked
 */

import { isEnvTruthy } from '../../utils/envUtils.js'
import {
  getWebSearchCacheMinutes,
  getWebSearchSelection,
  type WebSearchSelection,
} from '../../utils/webSearchSettings.js'
import { isWebSearchProviderDenied } from '../policies/index.js'
import { ddgsProvider } from './ddgs.js'
import { HTML_SEARCH_PROVIDERS } from './htmlSearch.js'
import { clampTtlMinutes, SearchMemo } from './memo.js'
import { API_WEB_SEARCH_PROVIDERS } from './providers.js'
import type {
  WebSearchProvider,
  WebSearchResponse,
  WebSearchResult,
} from './types.js'

export const WEB_SEARCH_PROVIDERS: readonly WebSearchProvider[] = [
  ...API_WEB_SEARCH_PROVIDERS,
  ...HTML_SEARCH_PROVIDERS,
  ddgsProvider,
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
const MAX_FAILOVER_ATTEMPTS = 3

/**
 * Response memo for paid search calls (see ./memo.ts).
 *
 * The provider is not told the result count (callers slice after ranking), so
 * the memo key uses the widest bucket. A hit skips only the vendor call: it
 * sits after selection, policy and cooldown checks. Rescued responses are
 * never stored.
 */
const MEMO_LIMIT = 100
const searchMemo = new SearchMemo<WebSearchResult[]>({
  ttlMs: () => clampTtlMinutes(getWebSearchCacheMinutes()) * 60_000,
})

/** Drop the memo (tests, or after a provider configuration change). */
export function clearWebSearchMemo(): void {
  searchMemo.clear()
}

/**
 * Default preference for keyless engines: open-source engines first. Used
 * only to order the automatic selection - an explicitly chosen provider still
 * wins (see orderForSelection).
 */
const KEYLESS_PREFERENCE = [
  'searxng',
  'ddgs',
  'marginalia',
  'mojeek',
  'duckduckgo',
  'bing',
  'brave',
] as const
const KEYLESS_RANK = new Map<string, number>(
  KEYLESS_PREFERENCE.map((id, index) => [id, index]),
)

/** Words that carry no signal when checking whether a result matches a query. */
const STOPWORDS = new Set([
  'a', 'about', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'could',
  'did', 'do', 'does', 'for', 'from', 'had', 'has', 'have', 'how', 'in', 'is',
  'it', 'its', 'may', 'might', 'must', 'my', 'no', 'not', 'of', 'on', 'or',
  'our', 'should', 'so', 'that', 'the', 'their', 'them', 'then', 'there',
  'these', 'they', 'this', 'to', 'was', 'we', 'were', 'what', 'when', 'where',
  'which', 'who', 'why', 'will', 'with', 'would', 'yes', 'you', 'your',
])

/** Meaningful query terms, lowercased and deduplicated. */
export function queryTerms(query: string): string[] {
  const terms = query
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(term => term.length >= 2 && !STOPWORDS.has(term))
  return [...new Set(terms)]
}

function scoreResult(result: WebSearchResult, terms: string[]): number {
  const title = (result.title ?? '').toLowerCase()
  const content = (result.content ?? '').toLowerCase()
  const url = result.url.toLowerCase()
  let score = 0
  for (const term of terms) {
    if (title.includes(term)) score += 3
    else if (content.includes(term)) score += 2
    else if (url.includes(term)) score += 1
  }
  return score
}

/**
 * Keep only results that share at least one meaningful term with the query,
 * best match first. HTML engines occasionally serve an unrelated page (a
 * cached query, a consent wall, navigation chrome), and an empty list here is
 * the signal that lets the caller fail over instead of returning junk.
 */
export function rankByRelevance(
  query: string,
  results: WebSearchResult[],
): WebSearchResult[] {
  const terms = queryTerms(query)
  if (terms.length === 0) return results
  return results
    .map(result => ({ result, score: scoreResult(result, terms) }))
    .filter(entry => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .map(entry => entry.result)
}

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
  const available = WEB_SEARCH_PROVIDERS.filter(
    provider =>
      !isWebSearchProviderDenied(provider.id) &&
      ((provider.env ? Boolean(env[provider.env]?.trim()) : false) ||
        provider.keylessByDefault === true ||
        (provider.keyless === true &&
          isEnvTruthy(env.FANG_WEBSEARCH_ALLOW_KEYLESS))),
  )

  // Open-source wins by default: the self-hosted SearXNG aggregate first,
  // then any API provider the user explicitly configured with a key, then the
  // keyless engines ordered open-source first.
  const searxng = available.filter(provider => provider.id === 'searxng')
  const api = available.filter(
    provider => provider.env !== undefined && provider.id !== 'searxng',
  )
  const keyless = available
    .filter(provider => provider.env === undefined)
    .sort(
      (a, b) =>
        (KEYLESS_RANK.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
        (KEYLESS_RANK.get(b.id) ?? Number.MAX_SAFE_INTEGER),
    )
  return [...searxng, ...api, ...keyless]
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

/**
 * True for an intentional website-policy refusal. Such a failure is never
 * rescued: the rescue would fetch content the operator blocked.
 */
export function isPolicyBlock(error: unknown): boolean {
  const message = String(
    error instanceof Error ? error.message : (error ?? ''),
  ).toLowerCase()
  return message.includes('blocked by website policy')
}

/**
 * Providers that may serve a one-shot rescue of a failed explicitly-selected
 * call: keyless ones only (the free tier), never the failed provider, never
 * one in cooldown, and none for a policy block.
 */
export function rescueCandidates(
  available: readonly WebSearchProvider[],
  failedProviderId: string,
  error: unknown,
  isCoolingDown: (id: string) => boolean = () => false,
): WebSearchProvider[] {
  if (isPolicyBlock(error)) return []
  return available.filter(
    provider =>
      provider.id !== failedProviderId &&
      (provider.keyless === true || provider.keylessByDefault === true) &&
      !isCoolingDown(provider.id),
  )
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
  // An explicitly chosen provider is used alone; automatic and random
  // selection fail over so one junk or rate-limited engine cannot sink the
  // query.
  const failover = isRandom || selection === undefined
  const ordered = isRandom
    ? randomOrder(available)
    : orderForSelection(selection, available)
  const attempts = failover
    ? Math.min(MAX_FAILOVER_ATTEMPTS, ordered.length)
    : 1
  let lastError: Error | undefined

  for (let index = 0; index < attempts; index++) {
    const provider = ordered[index]!
    if (failover) {
      const cooldown = providerCooldowns.get(provider.id)
      if (cooldown && cooldown.until > Date.now()) {
        lastError ??= cooldown.error
        continue
      }
    }
    options.onProvider?.(provider)
    try {
      const apiKey = provider.env
        ? process.env[provider.env]?.trim() || undefined
        : undefined
      const cached = searchMemo.lookup(provider.id, query, MEMO_LIMIT)
      if (cached !== null) {
        const rankedCached = rankByRelevance(query, cached)
        if (rankedCached.length > 0) {
          preferredProviderId = provider.id
          return {
            providerId: provider.id,
            providerName: provider.name,
            results: rankedCached,
          }
        }
      }
      // Single-flight: concurrent identical queries share one paid request.
      const rawResults = await searchMemo.flight(
        provider.id,
        query,
        MEMO_LIMIT,
        () => provider.search(query, { signal: options.signal, apiKey }),
      )
      if (rawResults.length > 0) {
        searchMemo.store(provider.id, query, MEMO_LIMIT, rawResults)
      }
      const ranked = rankByRelevance(query, rawResults)
      if (ranked.length === 0 && failover) {
        lastError = new Error(`${provider.name} returned no relevant results`)
        continue
      }
      preferredProviderId = provider.id
      return {
        providerId: provider.id,
        providerName: provider.name,
        results: ranked,
      }
    } catch (error) {
      const failure = toError(error)
      if (options.signal?.aborted) throw failure
      lastError = failure
      if (!failover) {
        // One-shot rescue: an explicitly chosen backend failed, so this call
        // (only) may ride the keyless free tier. The response says so, and
        // nothing caches it - the next call attempts the chosen backend again.
        const rescuers = rescueCandidates(
          available,
          provider.id,
          failure,
          id => (providerCooldowns.get(id)?.until ?? 0) > Date.now(),
        )
        for (const rescuer of rescuers) {
          options.onProvider?.(rescuer)
          try {
            const results = await rescuer.search(query, {
              signal: options.signal,
              apiKey: rescuer.env
                ? process.env[rescuer.env]?.trim() || undefined
                : undefined,
            })
            const ranked = rankByRelevance(query, results)
            if (ranked.length === 0) continue
            return {
              providerId: rescuer.id,
              providerName: rescuer.name,
              results: ranked,
              rescuedFrom: provider.id,
              backendError:
                `Configured backend '${provider.name}' failed this call ` +
                `(${failure.message.slice(0, 300)}); result served by the keyless free tier. ` +
                `The next call will use '${provider.name}' again.`,
            }
          } catch {
            // The rescue failed too: keep trying the next keyless provider.
          }
        }
        // Every rescue failed: the ORIGINAL error names the user's setup.
        throw failure
      }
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
