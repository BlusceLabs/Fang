/**
 * Built-in web search providers.
 *
 * Each provider talks to its own HTTP API and normalizes the response to
 * `WebSearchResult[]`. Exa, Parallel, Firecrawl and TinyFish use MCP
 * `tools/call`; Tavily is a plain REST endpoint. API keys come from the
 * environment variables declared on each provider.
 */

import { getWebFetchUserAgent } from '../../utils/http.js'
import { fetchJson } from './http.js'
import {
  callMcpTool,
  initializeMcpSession,
  mcpTextContent,
} from './mcp.js'
import type { WebSearchProvider, WebSearchResult } from './types.js'

/** How many results each provider is asked for. */
const RESULT_LIMIT = 8

function userAgent(): string {
  return getWebFetchUserAgent()
}

function publishedAt(value: string | null | undefined): number | undefined {
  if (!value || value === 'N/A') return undefined
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

// ── Exa ─────────────────────────────────────────────────────────────────

export const EXA_ENDPOINT = 'https://mcp.exa.ai/mcp'

export function parseExaResults(text: string): WebSearchResult[] {
  return text.split(/\n\n---\n\n/).flatMap(block => {
    const url = block.match(/^URL:\s*(.+)$/m)?.[1]?.trim()
    if (!url) return []
    const title = block.match(/^Title:\s*(.+)$/m)?.[1]?.trim()
    const published = publishedAt(
      block.match(/^Published:\s*(.+)$/m)?.[1]?.trim(),
    )
    const content = block
      .match(/^(?:Highlights|Text):\s*\n?([\s\S]*)$/m)?.[1]
      ?.trim()
    return [
      {
        url,
        ...(title && title !== 'N/A' ? { title } : {}),
        ...(content ? { content } : {}),
        ...(published !== undefined ? { published } : {}),
      },
    ]
  })
}

export const exaProvider: WebSearchProvider = {
  id: 'exa',
  name: 'Exa',
  env: 'EXA_API_KEY',
  keyless: true,
  async search(query, { signal, apiKey }) {
    const url = new URL(EXA_ENDPOINT)
    if (apiKey) url.searchParams.set('exaApiKey', apiKey)
    const result = await callMcpTool({
      url: url.toString(),
      tool: 'web_search_exa',
      args: { query, numResults: RESULT_LIMIT },
      headers: { 'user-agent': userAgent() },
      signal,
    })
    const text = mcpTextContent(result)
    return text ? parseExaResults(text) : []
  },
}

// ── Tavily ──────────────────────────────────────────────────────────────

export const TAVILY_ENDPOINT = 'https://api.tavily.com/search'

type TavilyResponse = {
  results?: Array<{ title?: string; url?: string; content?: string }>
}

export const tavilyProvider: WebSearchProvider = {
  id: 'tavily',
  name: 'Tavily',
  env: 'TAVILY_API_KEY',
  keyless: true,
  async search(query, { signal, apiKey }) {
    const response = await fetchJson<TavilyResponse>(
      TAVILY_ENDPOINT,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': userAgent(),
          ...(apiKey
            ? { authorization: `Bearer ${apiKey}` }
            : { 'x-tavily-access-mode': 'keyless' }),
        },
        body: JSON.stringify({
          query,
          search_depth: 'basic',
          chunks_per_source: 3,
          max_results: RESULT_LIMIT,
        }),
      },
      { signal, label: 'Tavily web search' },
    )
    return (response.results ?? []).flatMap(item =>
      item.url
        ? [
            {
              url: item.url,
              ...(item.title ? { title: item.title } : {}),
              ...(item.content ? { content: item.content } : {}),
            },
          ]
        : [],
    )
  },
}

// ── Parallel ────────────────────────────────────────────────────────────

export const PARALLEL_ENDPOINT = 'https://search.parallel.ai/mcp'

type ParallelStructured = {
  results?: Array<{
    url?: string
    title?: string | null
    publish_date?: string | null
    excerpts?: string[]
  }>
}

export const parallelProvider: WebSearchProvider = {
  id: 'parallel',
  name: 'Parallel',
  env: 'PARALLEL_API_KEY',
  async search(query, { signal, apiKey }) {
    const result = await callMcpTool({
      url: PARALLEL_ENDPOINT,
      tool: 'web_search',
      args: { objective: query, search_queries: [query] },
      headers: {
        'user-agent': userAgent(),
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      },
      signal,
    })
    const structured = result.structuredContent as
      | ParallelStructured
      | undefined
    return (structured?.results ?? []).flatMap(item => {
      if (!item.url) return []
      const published = publishedAt(item.publish_date)
      return [
        {
          url: item.url,
          ...(item.title ? { title: item.title } : {}),
          ...(item.excerpts?.length
            ? { content: item.excerpts.join('\n\n') }
            : {}),
          ...(published !== undefined ? { published } : {}),
        },
      ]
    })
  },
}

// ── Firecrawl ───────────────────────────────────────────────────────────

export const FIRECRAWL_ENDPOINT = 'https://mcp.firecrawl.dev/v2/mcp'

export function parseFirecrawlResults(text: string): WebSearchResult[] {
  try {
    const response = JSON.parse(text) as {
      data?: {
        web?: Array<{
          url?: string
          title?: string | null
          description?: string | null
        }>
      }
    }
    return (response.data?.web ?? []).flatMap(item =>
      item.url
        ? [
            {
              url: item.url,
              ...(item.title ? { title: item.title } : {}),
              ...(item.description ? { content: item.description } : {}),
            },
          ]
        : [],
    )
  } catch {
    return []
  }
}

export const firecrawlProvider: WebSearchProvider = {
  id: 'firecrawl',
  name: 'Firecrawl',
  env: 'FIRECRAWL_API_KEY',
  async search(query, { signal, apiKey }) {
    const result = await callMcpTool({
      url: FIRECRAWL_ENDPOINT,
      tool: 'firecrawl_search',
      args: { query, limit: RESULT_LIMIT },
      headers: {
        'user-agent': userAgent(),
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      },
      signal,
    })
    const text = mcpTextContent(result)
    return text ? parseFirecrawlResults(text) : []
  },
}

// ── TinyFish ────────────────────────────────────────────────────────────

export const TINYFISH_ENDPOINT = 'https://agent.tinyfish.ai/mcp'

export function parseTinyFishResults(text: string): WebSearchResult[] {
  try {
    const response = JSON.parse(text) as {
      results?: Array<{ url?: string; title?: string; snippet?: string }>
    }
    return (response.results ?? []).flatMap(item =>
      item.url
        ? [
            {
              url: item.url,
              ...(item.title ? { title: item.title } : {}),
              ...(item.snippet ? { content: item.snippet } : {}),
            },
          ]
        : [],
    )
  } catch {
    return []
  }
}

export const tinyfishProvider: WebSearchProvider = {
  id: 'tinyfish',
  name: 'TinyFish',
  env: 'TINYFISH_API_KEY',
  keyless: true,
  async search(query, { signal, apiKey }) {
    const headers: Record<string, string> = {
      'user-agent': userAgent(),
      ...(apiKey
        ? { 'x-api-key': apiKey }
        : { 'x-tinyfish-access-mode': 'keyless' }),
    }
    // Keyed requests are rejected without the session id from initialize.
    const session = apiKey
      ? await initializeMcpSession({ url: TINYFISH_ENDPOINT, headers, signal })
      : undefined
    const result = await callMcpTool({
      url: TINYFISH_ENDPOINT,
      tool: 'search',
      args: { query },
      headers: {
        ...headers,
        ...(session ? { 'mcp-session-id': session } : {}),
      },
      signal,
    })
    const text = mcpTextContent(result)
    return text ? parseTinyFishResults(text) : []
  },
}

export const API_WEB_SEARCH_PROVIDERS: readonly WebSearchProvider[] = [
  exaProvider,
  tavilyProvider,
  parallelProvider,
  firecrawlProvider,
  tinyfishProvider,
]
