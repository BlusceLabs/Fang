/**
 * DDGS metasearch provider.
 *
 * DDGS aggregates several search engines and needs no API key. It runs in the
 * shared Python bridge (see services/scrapling), so it is only available when
 * that bridge is; otherwise the query fails over to another provider.
 */
import { searchWithDDGS } from '../scrapling/index.js'
import type { WebSearchProvider, WebSearchResult } from './types.js'

const RESULT_LIMIT = 8
const SEARCH_TIMEOUT_MS = 25_000

export const ddgsProvider: WebSearchProvider = {
  id: 'ddgs',
  name: 'DDGS',
  keylessByDefault: true,
  async search(query, { signal }) {
    const results = await searchWithDDGS(query, {
      maxResults: RESULT_LIMIT,
      signal,
      timeoutMs: SEARCH_TIMEOUT_MS,
    })
    return results.map<WebSearchResult>(result => ({
      url: result.url,
      ...(result.title ? { title: result.title } : {}),
      ...(result.snippet ? { content: result.snippet } : {}),
    }))
  },
}
