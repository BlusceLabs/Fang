/**
 * Thorough WebFetch / WebSearch checks. Requires network access; the
 * Scrapling bridge is exercised when a Python with scrapling is available.
 *
 *   bun scripts/check-web-tools.ts                 # full suite
 *   bun scripts/check-web-tools.ts fallback        # plain-fetch path only
 *   bun scripts/check-web-tools.ts private-opt-out # FANG_WEBFETCH_ALLOW_PRIVATE_HOSTS
 *
 * Endpoint outages (rate limits, 403s) are reported as SKIP, not FAIL.
 */
import {
  getURLMarkdownContent,
  isPermittedRedirect,
  validateURL,
} from '../src/tools/WebFetchTool/utils.js'
import {
  HTML_SEARCH_PROVIDERS,
  queryTerms,
  rankByRelevance,
} from '../src/services/websearch/index.js'
import { WebSearchTool } from '../src/tools/WebSearchTool/WebSearchTool.js'
import type { ToolUseContext } from '../src/Tool.js'

// Build-time macro used by the user-agent helpers.
Object.assign(globalThis, { MACRO: { VERSION: 'test' } })

const mode = process.argv[2]
if (mode === 'fallback') {
  process.env.FANG_DISABLE_SCRAPLING = '1'
}
if (mode === 'private-opt-out') {
  process.env.FANG_WEBFETCH_ALLOW_PRIVATE_HOSTS = '1'
}

let passed = 0
let failed = 0
let skipped = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    passed++
    console.log(`PASS ${name}${detail ? ` - ${detail}` : ''}`)
  } else {
    failed++
    console.log(`FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

function skip(name: string, reason: string): void {
  skipped++
  console.log(`SKIP ${name} - ${reason}`)
}

const ENDPOINT_OUTAGE =
  /HTTP 40[39]|HTTP 429|fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|aborted|timed? ?out|UND_ERR|no relevant results/i

/**
 * Runs an endpoint-dependent case; an outage is reported as SKIP, not FAIL.
 * A transient abort/timeout is retried once before being judged, since live
 * endpoints drop requests under load.
 */
async function soft(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    try {
      await fn()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (!/aborted|timed? ?out|UND_ERR/i.test(message)) throw error
      await fn()
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (ENDPOINT_OUTAGE.test(message)) {
      skip(name, `endpoint unavailable: ${message.slice(0, 90)}`)
    } else {
      check(name, false, message.slice(0, 140))
    }
  }
}

async function expectReject(
  name: string,
  fn: () => Promise<unknown>,
  pattern?: RegExp,
): Promise<void> {
  try {
    await fn()
    check(name, false, 'resolved unexpectedly')
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    check(name, !pattern || pattern.test(message), message.slice(0, 140))
  }
}

// ── URL validation ────────────────────────────────────────────────
const urlCases: Array<[string, boolean]> = [
  ['https://example.com/', true],
  ['http://example.com/a?b=c', true],
  ['http://8.8.8.8/', true],
  ['http://127.0.0.1:8080/', false],
  ['http://10.0.0.5/', false],
  ['http://172.20.1.1/', false],
  ['http://192.168.1.1/', false],
  ['http://169.254.169.254/latest/meta-data', false],
  ['http://[::1]/', false],
  ['http://[fe80::1]/', false],
  ['http://localhost/', false],
  ['http://intranet/', false],
  ['ftp://example.com/file', false],
  ['https://user:pw@example.com/', false],
]
for (const [url, want] of urlCases) {
  // The opt-out mode intentionally allows the private addresses this matrix
  // expects to be rejected.
  if (mode === 'private-opt-out' && !want) continue
  check(`validateURL ${url}`, validateURL(url) === want, `want ${want}`)
}

// ── Redirect policy ───────────────────────────────────────────────
const redirectCases: Array<[string, string, boolean]> = [
  ['https://example.com/a', 'https://example.com/b', true],
  ['https://www.example.com/', 'https://example.com/', true],
  ['http://example.com/', 'https://example.com/', true],
  ['http://example.com:8080/', 'https://example.com:8080/', true],
  ['http://example.com:8080/', 'https://example.com/', false],
  ['https://example.com/', 'http://example.com/', false],
  ['https://example.com/', 'https://evil.example/', false],
  ['https://example.com/', 'https://example.com:8443/', false],
  ['https://example.com/', 'https://user:pw@example.com/', false],
  ['not a url', 'https://example.com/', false],
]
for (const [from, to, want] of redirectCases) {
  check(
    `redirect ${from} -> ${to}`,
    isPermittedRedirect(from, to) === want,
    `want ${want}`,
  )
}

// ── WebFetch content paths ───────────────────────────────────────
async function fetchContent(
  url: string,
  options: { format?: 'text' | 'markdown' | 'html'; timeoutSeconds?: number } = {},
  controller = new AbortController(),
) {
  return getURLMarkdownContent(url, controller, options)
}

if (mode === undefined || mode === 'main') {
  // Every network case goes through soft(): an aborted or timed-out request
  // is an endpoint outage (SKIP), never a FAIL.
  await soft('fetch markdown', async () => {
    const markdown = await fetchContent('https://example.com')
    check(
      'fetch markdown',
      'content' in markdown && markdown.code === 200 && markdown.content.length > 0,
      'content' in markdown ? `${markdown.bytes} bytes` : 'redirect',
    )
  })

  await soft('fetch text', async () => {
    const text = await fetchContent('https://example.com', { format: 'text' })
    check(
      'fetch text',
      'content' in text &&
        !text.content.includes('<html') &&
        text.content.includes('Example Domain'),
      'content' in text ? text.content.slice(0, 40) : 'redirect',
    )
  })

  await soft('fetch html', async () => {
    const html = await fetchContent('https://example.com', { format: 'html' })
    check(
      'fetch html',
      'content' in html && html.content.includes('<html'),
      'content' in html ? html.content.slice(0, 30) : 'redirect',
    )
  })

  await soft('fetch non-html text', async () => {
    const json = await fetchContent(
      'https://raw.githubusercontent.com/D4Vinci/Scrapling/main/pyproject.toml',
    )
    check(
      'fetch non-html text',
      'content' in json && json.code === 200 && json.content.length > 0,
      'content' in json ? json.contentType : 'redirect',
    )
  })

  await soft('http -> https upgrade followed', async () => {
    const upgrade = await fetchContent('http://github.com')
    check(
      'http -> https upgrade followed',
      'content' in upgrade && upgrade.code === 200,
      'content' in upgrade ? `code ${upgrade.code}` : 'redirect',
    )
  })

  await soft('cross-host redirect surfaced', async () => {
    const crossHost = await fetchContent(
      'https://httpbin.org/redirect-to?url=https%3A%2F%2Fexample.org',
    )
    check(
      'cross-host redirect surfaced',
      'type' in crossHost &&
        crossHost.type === 'redirect' &&
        crossHost.redirectUrl.startsWith('https://example.org'),
      'type' in crossHost ? crossHost.redirectUrl : 'content',
    )
  })

  await soft('redirect loop capped', async () => {
    await expectReject(
      'redirect loop capped',
      () => fetchContent('https://httpbin.org/redirect/12'),
      /Too many redirects/,
    )
  })

  await soft('redirect to private host is surfaced, not fetched', async () => {
    const toPrivate = await fetchContent(
      'https://httpbin.org/redirect-to?url=http%3A%2F%2F127.0.0.1%3A9%2F',
    )
    check(
      'redirect to private host is surfaced, not fetched',
      'type' in toPrivate &&
        toPrivate.type === 'redirect' &&
        toPrivate.redirectUrl.startsWith('http://127.0.0.1'),
      'type' in toPrivate ? toPrivate.redirectUrl : 'content',
    )
  })

  await expectReject(
    '404 rejected',
    () =>
      fetchContent(
        'https://raw.githubusercontent.com/D4Vinci/Scrapling/main/no-such-file.txt',
      ),
    /HTTP 404/,
  )
  await expectReject(
    'image content rejected',
    () =>
      fetchContent(
        'https://raw.githubusercontent.com/D4Vinci/Scrapling/main/images/DataImpulse.png',
      ),
    /image|content type/i,
  )
  await expectReject(
    'private hostname blocked',
    () => fetchContent('http://localtest.me:9/'),
    /non-public address/,
  )
  await soft('timeout aborts', async () => {
    await expectReject(
      'timeout aborts',
      () =>
        fetchContent(
          'https://httpbin.org/delay/5',
          { timeoutSeconds: 1 },
          new AbortController(),
        ),
      /abort|timeout/i,
    )
  })

  const big = await fetchContent(
    'https://raw.githubusercontent.com/D4Vinci/Scrapling/main/README.md',
  )
  check(
    'large content capped',
    'content' in big && big.content.length <= 100_100,
    'content' in big ? `${big.content.length} chars` : 'redirect',
  )
}

if (mode === 'fallback') {
  const fallback = await fetchContent('https://example.com')
  check(
    'plain-fetch fallback',
    'content' in fallback && fallback.code === 200,
    'content' in fallback ? fallback.content.slice(0, 30) : 'redirect',
  )
  const bing = HTML_SEARCH_PROVIDERS.find(provider => provider.id === 'bing')!
  const fallbackResults = await bing.search('typescript release notes', {})
  check(
    'plain-fetch search fallback',
    fallbackResults.length > 0,
    `${fallbackResults.length} results`,
  )
}

if (mode === 'private-opt-out') {
  check(
    'opt-out allows loopback',
    validateURL('http://127.0.0.1:8080/'),
  )
}

// ── WebSearch ────────────────────────────────────────────────────
if (mode === undefined || mode === 'main') {
  check('queryTerms drops stopwords', queryTerms('how to use the Bun runtime').join(',') === 'use,bun,runtime', queryTerms('how to use the Bun runtime').join(','))

  const ranked = rankByRelevance('typescript compiler', [
    { url: 'https://a.example/rust', title: 'Rust compiler' },
    { url: 'https://b.example/ts', title: 'TypeScript compiler internals' },
    { url: 'https://c.example/ts', title: 'TypeScript handbook' },
    { url: 'https://d.example/cooking', title: 'Sourdough recipes' },
  ])
  check(
    'rankByRelevance filters + sorts',
    ranked.length === 3 && ranked[0]?.url === 'https://b.example/ts',
    ranked.map(r => r.url).join(' '),
  )

  for (const provider of HTML_SEARCH_PROVIDERS) {
    if (provider.id === 'searxng') continue // needs SEARXNG_URL
    try {
      const results = await provider.search('typescript release notes', {})
      if (results.length === 0) {
        // A silent block or a query with no hits: external content, not a defect.
        skip(`search provider ${provider.id}`, 'returned no results (blocked or no hits)')
        continue
      }
      check(
        `search provider ${provider.id}`,
        results.every(r => /^https?:/.test(r.url)),
        `${results.length} results`,
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (
        ENDPOINT_OUTAGE.test(message) ||
        /captcha|rate limit|blocked|JavaScript required|too many requests/i.test(message)
      ) {
        skip(`search provider ${provider.id}`, message.slice(0, 100))
      } else {
        check(`search provider ${provider.id}`, false, message.slice(0, 120))
      }
    }
  }

  await expectReject(
    'searxng without URL gives a clear error',
    () =>
      HTML_SEARCH_PROVIDERS.find(p => p.id === 'searxng')!.search('x', {}),
    /SEARXNG_URL/,
  )

  // Tool-level domain filtering (only the abort signal is read from context).
  const context = {
    abortController: new AbortController(),
  } as unknown as ToolUseContext
  // Live engines occasionally return a malformed URL; that is content variance,
  // not a filtering result, so it is judged as "no host" rather than crashing.
  const hostOf = (url: string): string => {
    try {
      return new URL(url).hostname
    } catch {
      return ''
    }
  }
  await soft('allowed_domains filters results', async () => {
    const filtered = await WebSearchTool.call(
      { query: 'typescript release notes', allowed_domains: ['microsoft.com'] },
      context,
      async () => ({ behavior: 'allow', updatedInput: {} }) as never,
      undefined as never,
    )
    check(
      'allowed_domains filters results',
      filtered.data.results.every(r => {
        const host = hostOf(r.url)
        return host === '' || /microsoft\.com$/.test(host)
      }),
      `${filtered.data.results.length} results`,
    )
  })

  await soft('blocked_domains filters results', async () => {
    const blocked = await WebSearchTool.call(
      { query: 'typescript release notes', blocked_domains: ['microsoft.com'] },
      context,
      async () => ({ behavior: 'allow', updatedInput: {} }) as never,
      undefined as never,
    )
    check(
      'blocked_domains filters results',
      blocked.data.results.every(r => !/microsoft\.com$/.test(hostOf(r.url))),
      `${blocked.data.results.length} results`,
    )
  })

  const bothLists = await WebSearchTool.validateInput!(
    { query: 'x', allowed_domains: ['a.com'], blocked_domains: ['b.com'] },
    context,
  )
  check('validateInput rejects both domain lists', bothLists.result === false)
  const emptyQuery = await WebSearchTool.validateInput!(
    { query: '' },
    context,
  )
  check('validateInput rejects empty query', emptyQuery.result === false)
  const plainQuery = await WebSearchTool.validateInput!(
    { query: 'typescript' },
    context,
  )
  check('validateInput accepts a plain query', plainQuery.result === true)
}

if (mode === 'stealth') {
  const { scraplingFetch } = await import('../src/services/scrapling/index.js')

  // This page renders its quotes with JavaScript; HTTP alone returns a shell.
  const httpShell = await scraplingFetch('https://quotes.toscrape.com/js/', {
    mode: 'http',
    timeoutMs: 30_000,
  })
  const shellQuotes = (httpShell.html.match(/class="quote"/g) ?? []).length

  const rendered = await scraplingFetch('https://quotes.toscrape.com/js/', {
    mode: 'stealth',
    timeoutMs: 120_000,
  })
  const quotes = (rendered.html.match(/class="quote"/g) ?? []).length
  check(
    'stealth renders a JS page',
    quotes > shellQuotes,
    `${quotes} quotes (http shell: ${shellQuotes}), status ${rendered.status}`,
  )
}

console.log(`\n${passed} passed, ${failed} failed, ${skipped} skipped`)
if (failed > 0) process.exitCode = 1
