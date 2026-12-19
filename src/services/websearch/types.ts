/** A single web search hit, normalized across providers. */
export type WebSearchResult = {
  url: string
  title?: string
  content?: string
  /** Publication time in epoch milliseconds, when known. */
  published?: number
}

/**
 * One web search backend.
 *
 * Providers are HTTP APIs discovered through environment variables
 * (Exa, Tavily, Parallel, Firecrawl, TinyFish).
 */
export type WebSearchProvider = {
  id: string
  name: string
  /** Environment variable that supplies this provider's API key, if any. */
  env?: string
  /** Whether an API provider can run anonymously (opt in via env var). */
  keyless?: boolean
  /** Whether the provider needs no credential at all (HTML engines). */
  keylessByDefault?: boolean
  search(
    query: string,
    options: { signal?: AbortSignal; apiKey?: string },
  ): Promise<WebSearchResult[]>
}

export type WebSearchResponse = {
  providerId: string
  providerName: string
  results: WebSearchResult[]
  /**
   * Set when this call was served by a one-shot rescue after the explicitly
   * selected provider failed: the id of the provider that failed. The next
   * call attempts the selected provider again (nothing caches this response).
   */
  rescuedFrom?: string
  /** The original failure, shown beside a rescued result. */
  backendError?: string
}
