/**
 * Keyless web search backends that read a search engine's HTML page.
 *
 * These providers need no API key, which makes web search work out of the
 * box: Bing is the default, with DuckDuckGo, Brave, Mojeek, Marginalia and
 * SearXNG (any instance) available through FANG_WEBSEARCH_PROVIDER. Engines
 * frequently show captchas to datacenter IPs; when that happens the provider
 * fails with a clear message instead of returning junk.
 *
 * SearXNG aggregates many engines (including Google) from a single instance.
 */

import { createCombinedAbortSignal } from '../../utils/combinedAbortSignal.js'
import { logForDebugging } from '../../utils/debug.js'
import { errorMessage } from '../../utils/errors.js'
import { readBoundedResponseBody } from '../../utils/responseBody.js'
import {
  isScraplingAvailable,
  scraplingFetch,
} from '../scrapling/index.js'
import { fetchJson } from './http.js'
import type { WebSearchProvider, WebSearchResult } from './types.js'

const RESULT_LIMIT = 8
const MAX_HTML_BYTES = 2 * 1024 * 1024
const HTML_TIMEOUT_MS = 20_000

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36'

const HTML_HEADERS = {
  'user-agent': BROWSER_USER_AGENT,
  accept: 'text/html,application/xhtml+xml',
  'accept-language': 'en-US,en;q=0.9',
}

// ── Shared HTML helpers ────────────────────────────────────────────────

export function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) =>
      String.fromCodePoint(Number.parseInt(dec, 10)),
    )
}

export function stripHtmlTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

function dedupe(results: WebSearchResult[]): WebSearchResult[] {
  const seen = new Set<string>()
  return results.filter(result => {
    if (seen.has(result.url)) return false
    seen.add(result.url)
    return true
  })
}

async function fetchSearchHtml(
  url: string,
  label: string,
  signal?: AbortSignal,
): Promise<string> {
  const { signal: requestSignal, cleanup } = createCombinedAbortSignal(signal, {
    timeoutMs: HTML_TIMEOUT_MS,
  })
  try {
    // Scrapling presents a real browser TLS fingerprint + headers, which is
    // what keeps search engines from serving captchas. Optional: fall back to
    // plain fetch when Python/Scrapling is unavailable.
    if (await isScraplingAvailable()) {
      try {
        const response = await scraplingFetch(url, {
          signal: requestSignal,
          timeoutMs: HTML_TIMEOUT_MS,
          maxBytes: MAX_HTML_BYTES,
          retries: 1,
          // Engine URLs are ours; redirects (e.g. Marginalia's 302) are safe.
          followRedirects: true,
          headers: { accept: 'text/html,application/xhtml+xml' },
          stealthyHeaders: true,
          // Engines often challenge datacenter clients; retry those in a
          // browser before giving up on this provider.
          mode: 'auto',
        })
        if (response.status >= 400) {
          throw new Error(`${label} returned HTTP ${response.status}`)
        }
        return response.html
      } catch (error) {
        if (requestSignal.aborted) throw error
        logForDebugging(
          `[WebSearch] Scrapling fetch failed for ${label}: ${errorMessage(error)}. Falling back to fetch().`,
        )
      }
    }
    const response = await fetch(url, {
      signal: requestSignal,
      redirect: 'follow',
      headers: HTML_HEADERS,
    })
    if (!response.ok) {
      throw new Error(`${label} returned HTTP ${response.status}`)
    }
    const body = await readBoundedResponseBody(
      response,
      MAX_HTML_BYTES,
      `${label} response`,
    )
    return body.toString('utf8')
  } finally {
    cleanup()
  }
}

const CHALLENGE_PATTERN =
  /captcha|anomaly|unusual traffic|challenge-platform|verify(?:ing)? you are (?:a )?human|access denied|request has been flagged/i

// Engines like Google answer scripted requests with a JavaScript-only shell
// (`/httpservice/retry/enablejs`) instead of results.
const JS_REQUIRED_PATTERN = /enablejs|httpservice\/retry/i

function challengeError(name: string, html: string): Error | undefined {
  const hint =
    'Set FANG_WEBSEARCH_PROVIDER to another engine, or configure an API provider such as TAVILY_API_KEY.'
  if (JS_REQUIRED_PATTERN.test(html)) {
    return new Error(`${name} blocked the search (JavaScript required). ${hint}`)
  }
  if (!CHALLENGE_PATTERN.test(html)) return undefined
  return new Error(
    `${name} blocked the search with a captcha or rate limit. ${hint}`,
  )
}

function parseGenericResults(
  html: string,
  skipHosts: string[],
  decodeUrl: (href: string) => string = href => href,
): WebSearchResult[] {
  const results: WebSearchResult[] = []
  const anchors = html.matchAll(
    /<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi,
  )
  for (const [, rawHref, inner] of anchors) {
    const title = stripHtmlTags(inner)
    if (!title || title.length < 4) continue
    const href = decodeUrl(decodeHtmlEntities(rawHref!))
    let url: URL
    try {
      url = new URL(href.startsWith('//') ? `https:${href}` : href)
    } catch {
      continue
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') continue
    if (
      skipHosts.some(
        host =>
          url.hostname === host || url.hostname.endsWith(`.${host}`),
      )
    ) {
      continue
    }
    results.push({ url: url.toString(), title })
    if (results.length >= RESULT_LIMIT) break
  }
  return dedupe(results)
}

// ── Bing (verified default) ───────────────────────────────────────────

export function decodeBingRedirect(href: string): string {
  try {
    const url = new URL(href, 'https://www.bing.com')
    if (!url.hostname.endsWith('bing.com') || !url.pathname.startsWith('/ck/a')) {
      return href
    }
    const target = url.searchParams.get('u')
    if (!target?.startsWith('a1')) return href
    const base64 = target.slice(2).replace(/-/g, '+').replace(/_/g, '/')
    const decoded = Buffer.from(base64, 'base64').toString('utf8')
    return decoded.startsWith('http') ? decoded : href
  } catch {
    return href
  }
}

export function parseBingResults(html: string): WebSearchResult[] {
  const results: WebSearchResult[] = []
  for (const block of html.matchAll(/<li class="b_algo"[\s\S]*?<\/li>/g)) {
    const anchor =
      /<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(block[0])
    if (!anchor) continue
    const url = decodeBingRedirect(decodeHtmlEntities(anchor[1]!))
    const title = stripHtmlTags(anchor[2]!)
    if (!title) continue
    const snippet = /<p[^>]*>([\s\S]*?)<\/p>/.exec(block[0])?.[1]
    const content = snippet ? stripHtmlTags(snippet) : undefined
    results.push({ url, title, ...(content ? { content } : {}) })
  }
  return dedupe(results)
}

// ── DuckDuckGo ────────────────────────────────────────────────────────

export function decodeDuckDuckGoRedirect(href: string): string {
  try {
    const url = new URL(href.startsWith('//') ? `https:${href}` : href)
    if (!url.hostname.endsWith('duckduckgo.com')) return href
    return url.searchParams.get('uddg') ?? href
  } catch {
    return href
  }
}

export function parseDuckDuckGoResults(html: string): WebSearchResult[] {
  const results: WebSearchResult[] = []
  for (const match of html.matchAll(
    /<a\b[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi,
  )) {
    const url = decodeDuckDuckGoRedirect(decodeHtmlEntities(match[1]!))
    const title = stripHtmlTags(match[2]!)
    if (title) results.push({ url, title })
  }
  const snippets = [
    ...html.matchAll(
      /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/gi,
    ),
  ].map(match => stripHtmlTags(match[1]!))
  results.forEach((result, index) => {
    if (snippets[index]) result.content = snippets[index]
  })
  return dedupe(results)
}

// ── Provider factory ──────────────────────────────────────────────────

type HtmlEngine = {
  id: string
  name: string
  searchUrl: (query: string) => string
  parse: (html: string) => WebSearchResult[]
}

function createHtmlProvider(engine: HtmlEngine): WebSearchProvider {
  return {
    id: engine.id,
    name: engine.name,
    keylessByDefault: true,
    async search(query, { signal }) {
      const html = await fetchSearchHtml(
        engine.searchUrl(query),
        engine.name,
        signal,
      )
      const results = engine.parse(html)
      if (results.length === 0) {
        const challenge = challengeError(engine.name, html)
        if (challenge) throw challenge
      }
      return results.slice(0, RESULT_LIMIT)
    },
  }
}

const bingProvider = createHtmlProvider({
  id: 'bing',
  name: 'Bing',
  searchUrl: query =>
    `https://www.bing.com/search?q=${encodeURIComponent(query)}&setlang=en&cc=US`,
  parse: parseBingResults,
})

const duckDuckGoProvider = createHtmlProvider({
  id: 'duckduckgo',
  name: 'DuckDuckGo',
  searchUrl: query =>
    `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
  parse: parseDuckDuckGoResults,
})

const braveProvider = createHtmlProvider({
  id: 'brave',
  name: 'Brave Search',
  searchUrl: query =>
    `https://search.brave.com/search?q=${encodeURIComponent(query)}`,
  parse: html =>
    parseGenericResults(html, ['brave.com', 'search.brave.com']),
})

const mojeekProvider = createHtmlProvider({
  id: 'mojeek',
  name: 'Mojeek',
  searchUrl: query =>
    `https://www.mojeek.com/search?q=${encodeURIComponent(query)}`,
  parse: html => parseGenericResults(html, ['mojeek.com']),
})

const marginaliaProvider = createHtmlProvider({
  id: 'marginalia',
  name: 'Marginalia',
  searchUrl: query =>
    `https://search.marginalia.nu/search?query=${encodeURIComponent(query)}`,
  parse: html => parseGenericResults(html, ['marginalia.nu']),
})

export const searxngProvider: WebSearchProvider = {
  id: 'searxng',
  name: 'SearXNG',
  env: 'SEARXNG_URL',
  async search(query, { signal }) {
    const base = process.env.SEARXNG_URL?.trim().replace(/\/+$/, '')
    if (!base) {
      throw new Error('Set SEARXNG_URL to your SearXNG instance')
    }
    // Self-hosted instances usually expose JSON; fall back to HTML.
    try {
      const response = await fetchJson<{
        results?: Array<{
          url?: string
          title?: string
          content?: string
          publishedDate?: string | null
        }>
      }>(
        `${base}/search?q=${encodeURIComponent(query)}&format=json`,
        { headers: HTML_HEADERS },
        { signal, label: 'SearXNG' },
      )
      if (Array.isArray(response.results)) {
        return response.results.flatMap(item => {
          if (!item.url) return []
          const published = item.publishedDate
            ? Date.parse(item.publishedDate)
            : NaN
          return [
            {
              url: item.url,
              ...(item.title ? { title: item.title } : {}),
              ...(item.content ? { content: item.content } : {}),
              ...(Number.isFinite(published) ? { published } : {}),
            },
          ]
        })
      }
    } catch {
      // JSON disabled or blocked - parse the HTML page below.
    }
    const html = await fetchSearchHtml(
      `${base}/search?q=${encodeURIComponent(query)}`,
      'SearXNG',
      signal,
    )
    const results: WebSearchResult[] = []
    for (const article of html.matchAll(
      /<article[^>]*class="[^"]*result[^"]*"[\s\S]*?<\/article>/gi,
    )) {
      const anchor = /<h3[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(
        article[0],
      )
      if (!anchor) continue
      const title = stripHtmlTags(anchor[2]!)
      const content = /<p[^>]*class="[^"]*content[^"]*"[^>]*>([\s\S]*?)<\/p>/.exec(
        article[0],
      )?.[1]
      if (title) {
        results.push({
          url: decodeHtmlEntities(anchor[1]!),
          title,
          ...(content ? { content: stripHtmlTags(content) } : {}),
        })
      }
    }
    const challenge = challengeError('SearXNG', html)
    if (results.length === 0 && challenge) throw challenge
    return dedupe(results).slice(0, RESULT_LIMIT)
  },
}

export const HTML_SEARCH_PROVIDERS: readonly WebSearchProvider[] = [
  bingProvider,
  duckDuckGoProvider,
  braveProvider,
  mojeekProvider,
  marginaliaProvider,
  searxngProvider,
]
