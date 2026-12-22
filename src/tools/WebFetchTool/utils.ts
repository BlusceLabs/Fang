import { lookup } from 'dns/promises'
import { isIP } from 'net'
import { createCombinedAbortSignal } from '../../utils/combinedAbortSignal.js'
import { logForDebugging } from '../../utils/debug.js'
import { isEnvTruthy } from '../../utils/envUtils.js'
import { errorMessage } from '../../utils/errors.js'
import { getWebFetchUserAgent } from '../../utils/http.js'
import { readBoundedResponseBody } from '../../utils/responseBody.js'
import {
  isAlwaysBlockedAddress,
  isMetadataHostname,
  normalizeHostname,
} from '../../utils/ssrf.js'
import { checkWebsiteAccess } from './websitePolicy.js'
import { binaryPayloadKind, prepareWebContent } from './webContent.js'
import { createExtractCache } from '../../services/websearch/extractCache.js'
import { DebugSession } from '../debugSession.js'
import { SECRET_URL_REFUSAL, urlCarriesSecret } from './urlSecrets.js'
import {
  convertDocumentWithMarkItDown,
  isScraplingAvailable,
  scraplingFetch,
} from '../../services/scrapling/index.js'

/**
 * WebFetch fetch layer, ported from upstream's `webfetch` tool.
 *
 * Fetches an HTTP(S) URL with manual redirect handling, converts HTML to
 * markdown (or plain text), and enforces size/time limits. There is no
 * dependency on Anthropic services: domain safety is enforced by the tool's
 * permission rules and the preapproved host list.
 */

const MAX_URL_LENGTH = 2000

// Per PSR: bound CPU, memory and network use for a single fetch.
const MAX_HTTP_CONTENT_LENGTH = 10 * 1024 * 1024 // 10MB

// Cap redirect hops; each hop resets the request timeout otherwise.
const MAX_REDIRECTS = 10

const DEFAULT_TIMEOUT_SECONDS = 30
export const MAX_TIMEOUT_SECONDS = 120

export const MAX_MARKDOWN_LENGTH = 100_000
// HTML-to-markdown conversion is expensive; cap input before conversion since
// the output is capped to MAX_MARKDOWN_LENGTH anyway.
const MAX_HTML_CONVERSION_CHARS = 1_000_000

export type WebFetchFormat = 'text' | 'markdown' | 'html'

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

/** Escape hatch for local dev servers and internal docs. */
const ALLOW_PRIVATE_HOSTS_ENV = 'FANG_WEBFETCH_ALLOW_PRIVATE_HOSTS'

function allowsPrivateHosts(): boolean {
  return isEnvTruthy(process.env[ALLOW_PRIVATE_HOSTS_ENV])
}

function isPrivateIPv4(address: string): boolean {
  const parts = address.split('.').map(Number)
  if (
    parts.length !== 4 ||
    parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return false
  }
  const [a, b] = parts as [number, number, number, number]
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true // link-local
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT
  if (a === 198 && (b === 18 || b === 19)) return true // benchmarking
  if (a >= 224) return true // multicast / reserved
  return false
}

function isPrivateIPv6(address: string): boolean {
  const addr = address.toLowerCase().split('%')[0]!
  if (addr === '::' || addr === '::1') return true
  // IPv4-mapped/compatible forms carry an IPv4 address at the end.
  const embedded = /^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/.exec(addr)
  if (embedded) return isPrivateIPv4(embedded[1]!)
  if (/^f[cd][0-9a-f]{2}:/.test(addr)) return true // unique local fc00::/7
  if (/^fe[89ab][0-9a-f]:/.test(addr)) return true // link-local fe80::/10
  return false
}

/** True for loopback, private, link-local, CGNAT, multicast or unspecified. */
export function isNonPublicAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 4) return isPrivateIPv4(address)
  if (family === 6) return isPrivateIPv6(address)
  return false
}

/**
 * SSRF guard: refuse hosts that resolve to a non-public address before any
 * request is made. Runs per redirect hop. A DNS-rebinding race between this
 * lookup and the connection is still possible; pinning the connection to the
 * checked address would be needed to close it fully.
 *
 * Cloud-metadata endpoints are refused even when private hosts are allowed:
 * the opt-out covers the user's own network, never credential services.
 */
async function assertPublicHost(url: string): Promise<void> {
  const hostname = normalizeHostname(new URL(url).hostname)
  if (isMetadataHostname(hostname) || isAlwaysBlockedAddress(hostname)) {
    throw new Error(
      `Refusing to fetch ${hostname}: cloud metadata endpoints are always blocked.`,
    )
  }
  let addresses: string[]
  try {
    addresses = (await lookup(hostname, { all: true })).map(
      entry => entry.address,
    )
  } catch {
    // Let the fetch report resolution failures with its own message.
    return
  }
  if (addresses.some(isAlwaysBlockedAddress)) {
    throw new Error(
      `Refusing to fetch ${hostname}: it resolves to a cloud metadata endpoint, which is always blocked.`,
    )
  }
  if (allowsPrivateHosts()) return
  if (addresses.some(isNonPublicAddress)) {
    throw new Error(
      `Refusing to fetch ${hostname}: it resolves to a non-public address. Set ${ALLOW_PRIVATE_HOSTS_ENV}=1 to allow local or internal hosts.`,
    )
  }
}

export function validateURL(url: string): boolean {
  if (url.length > MAX_URL_LENGTH) {
    return false
  }

  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false
  }

  // No credentials in URLs: they would be sent as-is and can smuggle a
  // different host past a permission rule.
  if (parsed.username || parsed.password) {
    return false
  }

  // Publicly resolvable hosts only (no bare hostnames or localhost).
  const hostname = normalizeHostname(parsed.hostname)
  const parts = hostname.split('.')
  if (parts.length < 2) {
    return false
  }

  // Cloud metadata endpoints are refused whatever the private-host opt-out
  // says - including wrapped forms (IPv4-mapped, NAT64) and IDNA dot variants.
  if (isMetadataHostname(hostname) || isAlwaysBlockedAddress(hostname)) {
    return false
  }

  // Reject IP literals pointing at the local machine or internal networks.
  // Hostnames are checked after resolution in assertPublicHost.
  if (isIP(hostname) !== 0 && isNonPublicAddress(hostname) && !allowsPrivateHosts()) {
    return false
  }

  return true
}

/**
 * Check if a redirect is safe to follow: the same host (modulo a leading
 * "www.") on the same protocol and port, or a plain http → https upgrade of
 * that host. Downgrades and cross-host hops are never followed automatically.
 */
export function isPermittedRedirect(
  originalUrl: string,
  redirectUrl: string,
): boolean {
  try {
    const parsedOriginal = new URL(originalUrl)
    const parsedRedirect = new URL(redirectUrl)

    if (parsedRedirect.username || parsedRedirect.password) return false

    const stripWww = (hostname: string) => hostname.replace(/^www\./, '')
    if (
      stripWww(parsedOriginal.hostname) !== stripWww(parsedRedirect.hostname)
    ) {
      return false
    }

    if (parsedRedirect.protocol === parsedOriginal.protocol) {
      return parsedRedirect.port === parsedOriginal.port
    }

    // Upgrade only: http → https on the same host. Empty ports mean the
    // protocol defaults (80 → 443), which is exactly the standard upgrade;
    // an explicit port must match to stay on the same service.
    if (
      parsedOriginal.protocol === 'http:' &&
      parsedRedirect.protocol === 'https:'
    ) {
      return (
        parsedOriginal.port === parsedRedirect.port ||
        (parsedOriginal.port === '' && parsedRedirect.port === '')
      )
    }

    return false
  } catch {
    return false
  }
}

export type RedirectInfo = {
  type: 'redirect'
  originalUrl: string
  redirectUrl: string
  statusCode: number
}

export type FetchedContent = {
  content: string
  contentType: string
  bytes: number
  code: number
  codeText: string
  finalUrl: string
  title?: string
}

// Cross-process cache of extracted pages (services/websearch/extractCache.ts):
// a repeated fetch of the same URL and format skips the network.
const extractCache = createExtractCache()

function acceptHeader(format: WebFetchFormat): string {
  switch (format) {
    case 'markdown':
      return 'text/markdown;q=1.0, text/x-markdown;q=0.9, text/plain;q=0.8, text/html;q=0.7, */*;q=0.1'
    case 'text':
      return 'text/plain;q=1.0, text/markdown;q=0.9, text/html;q=0.8, */*;q=0.1'
    case 'html':
      return 'text/html;q=1.0, application/xhtml+xml;q=0.9, text/plain;q=0.8, text/markdown;q=0.7, */*;q=0.1'
  }
}

/** Text formats we are willing to decode (subset of upstream's Mime.isTextual). */
export function isTextualContentType(mime: string): boolean {
  if (!mime) return true
  if (mime.startsWith('text/')) return true
  if (mime.endsWith('+json') || mime.endsWith('+xml')) return true
  return new Set([
    'application/json',
    'application/xml',
    'application/xhtml+xml',
    'application/javascript',
    'application/x-javascript',
    'application/yaml',
    'application/x-yaml',
    'application/toml',
    'application/x-ndjson',
    'application/sql',
    'image/svg+xml',
  ]).has(mime)
}

/**
 * MIME types whose bodies are documents to convert rather than text to decode.
 */
const DOCUMENT_MIME_TYPES = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.ms-excel',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.oasis.opendocument.text',
  'application/vnd.oasis.opendocument.spreadsheet',
  'application/vnd.oasis.opendocument.presentation',
  'application/rtf',
  'text/rtf',
  'application/epub+zip',
  'application/x-ipynb+json',
])

const DOCUMENT_EXTENSIONS = [
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.odt',
  '.ods',
  '.odp',
  '.rtf',
  '.epub',
  '.ipynb',
] as const

/** Last path segment of a URL, used as the document filename hint. */
function fileNameFromUrl(url: string): string {
  try {
    return new URL(url).pathname.split('/').filter(Boolean).pop() ?? ''
  } catch {
    return ''
  }
}

/** Whether the response should be routed through document conversion. */
function isDocumentMimeType(mime: string, url: string): boolean {
  if (DOCUMENT_MIME_TYPES.has(mime)) return true
  // Servers often send a generic type for downloads; trust the extension then.
  if (
    mime &&
    mime !== 'application/octet-stream' &&
    mime !== 'binary/octet-stream'
  ) {
    return false
  }
  const name = fileNameFromUrl(url).toLowerCase()
  return DOCUMENT_EXTENSIONS.some(extension => name.endsWith(extension))
}

function capMarkdown(text: string, url: string): string {
  // A backend that fetched a raw file (SQLite, archive, executable) hands
  // back its bytes as text; hundreds of KB of that would enter context.
  const binaryKind = binaryPayloadKind(text)
  if (binaryKind) {
    return (
      `URL returned binary content (${binaryKind}), not a page. Download it with the terminal ` +
      '(curl -L -o) and read it with the Read tool (SQLite/Office/PDF auto-extract) or terminal utilities on the file.'
    )
  }
  return prepareWebContent(text, url, MAX_MARKDOWN_LENGTH).text
}

const NOISY_HTML_TAGS =
  /<(script|style|noscript|iframe|object|embed|template)\b[^>]*>[\s\S]*?<\/\1>/gi

const CHROME_HTML_TAGS =
  /<(nav|header|footer|aside|form)\b[^>]*>[\s\S]*?<\/\1>/gi

/** Remove tags that carry code/noise rather than page content. */
function stripNoisyHtmlTags(html: string): string {
  return html.replace(NOISY_HTML_TAGS, ' ')
}

/** Remove page chrome to improve main-content extraction. */
function stripChromeHtml(html: string): string {
  return stripNoisyHtmlTags(html)
    .replace(CHROME_HTML_TAGS, ' ')
    .replace(/<([a-z0-9]+)\b[^>]*\brole=["'](?:navigation|banner|contentinfo|complementary|search)["'][^>]*>[\s\S]*?<\/\1>/gi, ' ')
}

function scoreHtmlBlock(html: string): number {
  const text = html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return 0
  const links = (html.match(/<a\b/gi) ?? []).length
  const linkChars = [...html.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)]
    .reduce((n, m) => n + m[1]!.replace(/<[^>]+>/g, '').length, 0)
  return text.length - linkChars * 2 - links * 20
}

function extractMainHtml(html: string): string {
  const cleaned = stripChromeHtml(html)
  const candidates: string[] = []
  for (const tag of ['main', 'article'] as const) {
    const re = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, 'gi')
    for (const m of cleaned.matchAll(re)) candidates.push(m[0])
  }
  const roleMain = cleaned.match(/<([a-z0-9]+)\b[^>]*\brole=["']main["'][^>]*>[\s\S]*?<\/\1>/i)
  if (roleMain) candidates.push(roleMain[0])
  let best = ''
  let bestScore = 0
  for (const c of candidates) {
    const s = scoreHtmlBlock(c)
    if (s > bestScore) {
      best = c
      bestScore = s
    }
  }
  // Use the best main/article block when it has meaningful content.
  if (best && bestScore > 200) return best
  return cleaned
}

/** Strip tags and scripts for the `text` output format. */
export function extractTextFromHTML(html: string): string {
  return stripNoisyHtmlTags(html)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|li|tr|h[1-6]|blockquote|pre)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// Lazy singleton: turndown pulls in domino (~1.4MB retained heap).
type TurndownCtor = (typeof import('turndown'))['default']
let turndownServicePromise: Promise<InstanceType<TurndownCtor>> | undefined
function getTurndownService(): Promise<InstanceType<TurndownCtor>> {
  return (turndownServicePromise ??= import('turndown').then(m => {
    const Turndown = (m as unknown as { default: TurndownCtor }).default
    return new Turndown()
  }))
}

function extractHtmlTitle(html: string): string | undefined {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  const title = m?.[1]?.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  return title ? title.slice(0, 300) : undefined
}

async function convertContent(
  content: string,
  mime: string,
  format: WebFetchFormat,
): Promise<string> {
  if (!mime.includes('html')) return content
  if (format === 'html') return content
  const html = content.length > MAX_HTML_CONVERSION_CHARS
    ? content.slice(0, MAX_HTML_CONVERSION_CHARS)
    : content
  const prepared = extractMainHtml(html)
  if (format === 'text') return extractTextFromHTML(prepared)
  // Drop chrome/script/style/etc before conversion so markdown focuses on content.
  return (await getTurndownService()).turndown(prepared)
}

/** HTTP statuses for which the Response constructor forbids a body. */
function isNullBodyStatus(status: number): boolean {
  return status === 101 || status === 204 || status === 205 || status === 304
}

/**
 * Fetch one hop through Scrapling (browser TLS fingerprint + generated
 * headers). Redirects are not followed: the caller validates each hop, so the
 * raw 3xx status and Location header are preserved.
 */
async function fetchWithScrapling(
  url: string,
  signal: AbortSignal,
  format: WebFetchFormat,
  timeoutMs: number,
): Promise<Response> {
  const fetched = await scraplingFetch(url, {
    signal,
    timeoutMs,
    maxBytes: MAX_HTTP_CONTENT_LENGTH,
    retries: 1,
    headers: { accept: acceptHeader(format) },
    stealthyHeaders: true,
    // Plain HTTP first; retry in a headless browser when the site blocks or
    // challenges the request.
    mode: 'auto',
  })

  // The browser fetcher follows redirects internally. If it ended up on a
  // host the permission model wouldn't have allowed, discard the content and
  // surface the redirect so the caller re-checks permissions on the next hop.
  if (fetched.url !== url && !isPermittedRedirect(url, fetched.url)) {
    return new Response(null, {
      status: 302,
      headers: { location: fetched.url },
    })
  }

  const headers = new Headers()
  for (const [key, value] of Object.entries(fetched.headers)) {
    // The body is already decoded by the fetcher; stale framing headers
    // would make the reader double-decode or truncate it.
    if (
      key === 'content-encoding' ||
      key === 'content-length' ||
      key === 'transfer-encoding'
    ) {
      continue
    }
    headers.set(key, value)
  }

  const body =
    fetched.body !== undefined
      ? new Uint8Array(fetched.body)
      : fetched.html
  return new Response(isNullBodyStatus(fetched.status) ? null : body, {
    status: fetched.status,
    statusText: fetched.statusText,
    headers,
  })
}

/**
 * Fetch a page with Scrapling when available, falling back to the built-in
 * fetch. Scrapling is optional: any failure (missing Python install, network
 * error) falls back so WebFetch keeps working.
 */
async function fetchPage(
  url: string,
  signal: AbortSignal,
  format: WebFetchFormat,
  timeoutMs: number,
): Promise<Response> {
  if (await isScraplingAvailable()) {
    try {
      return await fetchWithScrapling(url, signal, format, timeoutMs)
    } catch (error) {
      if (signal.aborted) throw error
      logForDebugging(
        `[WebFetch] Scrapling fetch failed for ${url}: ${errorMessage(error)}. Falling back to fetch().`,
      )
    }
  }
  return fetch(url, {
    signal,
    redirect: 'manual',
    headers: {
      accept: acceptHeader(format),
      'user-agent': getWebFetchUserAgent(),
    },
  })
}

async function getWithPermittedRedirects(
  url: string,
  signal: AbortSignal,
  format: WebFetchFormat,
  timeoutMs: number,
  depth = 0,
): Promise<{ response: Response; finalUrl: string } | RedirectInfo> {
  if (depth > MAX_REDIRECTS) {
    throw new Error(`Too many redirects (exceeded ${MAX_REDIRECTS})`)
  }

  // Checked on every hop, like the SSRF guard below: a permitted redirect
  // must not lead into a blocked site.
  const blocked = checkWebsiteAccess(url)
  if (blocked) {
    throw new Error(blocked.message)
  }

  await assertPublicHost(url)

  const response = await fetchPage(url, signal, format, timeoutMs)

  if (REDIRECT_STATUSES.has(response.status)) {
    const location = response.headers.get('location')
    if (!location) {
      throw new Error('Redirect missing Location header')
    }
    const redirectUrl = new URL(location, url).toString()
    if (isPermittedRedirect(url, redirectUrl)) {
      return getWithPermittedRedirects(
        redirectUrl,
        signal,
        format,
        timeoutMs,
        depth + 1,
      )
    }
    return {
      type: 'redirect',
      originalUrl: url,
      redirectUrl,
      statusCode: response.status,
    }
  }

  if (!response.ok) {
    throw new Error(
      `Request failed with HTTP ${response.status}${
        response.statusText ? ` ${response.statusText}` : ''
      }`,
    )
  }

  return { response, finalUrl: url }
}

export type FetchOptions = {
  format?: WebFetchFormat
  /** Timeout in seconds (default 30, max 120). */
  timeoutSeconds?: number
}

/**
 * Fetch a URL and return decoded content, or redirect information when the
 * target leaves the permitted host.
 */
export async function getURLMarkdownContent(
  url: string,
  abortController: AbortController,
  options: FetchOptions = {},
): Promise<FetchedContent | RedirectInfo> {
  // Before every other control: a credential in the URL must never be
  // fetched, logged or written to the transcript.
  if (urlCarriesSecret(url)) {
    throw new Error(SECRET_URL_REFUSAL)
  }
  if (!validateURL(url)) {
    throw new Error('Invalid URL')
  }

  const format = options.format ?? 'markdown'
  // Structured per-call debug log, written to <Fang home>/logs only when
  // WEB_FETCH_DEBUG is set; inactive otherwise.
  const debug = new DebugSession('webfetch', { envVar: 'WEB_FETCH_DEBUG' })
  // A previously extracted page is served from disk: no network, same
  // content. A hit whose final URL (after a redirect) no longer passes the
  // URL checks is ignored, so a policy added after caching still applies.
  const cached = extractCache.get(url, format)
  if (cached && (cached.final_url === url || validateURL(cached.final_url))) {
    debug.logCall('cache-hit', { url, format, bytes: Buffer.byteLength(cached.content, 'utf8') })
    debug.save()
    return {
      content: cached.content,
      contentType: 'text/markdown; charset=utf-8',
      bytes: Buffer.byteLength(cached.content, 'utf8'),
      code: 200,
      codeText: 'OK (cached)',
      finalUrl: cached.final_url,
      ...(cached.title ? { title: cached.title } : {}),
    }
  }

  const timeoutMs =
    Math.min(
      Math.max(1, options.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS),
      MAX_TIMEOUT_SECONDS,
    ) * 1000
  const { signal, cleanup } = createCombinedAbortSignal(
    abortController.signal,
    { timeoutMs },
  )

  try {
    const result = await getWithPermittedRedirects(url, signal, format, timeoutMs)
    if ('type' in result) {
      return result
    }

    const { response, finalUrl } = result
    const contentType = response.headers.get('content-type') ?? ''
    const mime = contentType.split(';')[0]?.trim().toLowerCase() ?? ''
    debug.logCall('fetch', { url, format, status: response.status, mime })

    if (mime.startsWith('image/') && mime !== 'image/svg+xml') {
      throw new Error(`Unsupported fetched image content type: ${mime}`)
    }

    const buffer = await readBoundedResponseBody(
      response,
      MAX_HTTP_CONTENT_LENGTH,
      'Web fetch',
    )

    // Documents (PDF, Office, EPUB) are converted to Markdown instead of
    // being rejected as non-text.
    if (isDocumentMimeType(mime, url)) {
      const { markdown, title } = await convertDocumentWithMarkItDown(buffer, {
        filename: fileNameFromUrl(url),
        timeoutMs,
        signal,
      })
      const content = capMarkdown(markdown, url)
      if (response.status === 200) {
        extractCache.put(finalUrl, content, { format, title })
        if (finalUrl !== url) extractCache.recordFinalUrl(url, finalUrl, content, format)
      }
      return {
        content,
        contentType,
        bytes: buffer.length,
        code: response.status,
        codeText: response.statusText,
        finalUrl,
        ...(title ? { title } : {}),
      }
    }

    if (mime && !isTextualContentType(mime)) {
      throw new Error(`Unsupported fetched file content type: ${mime}`)
    }

    const raw = buffer.toString('utf8')
    const title = mime.includes('html') ? extractHtmlTitle(raw) : undefined
    const converted = await convertContent(raw, mime, format)
    const content = capMarkdown(converted, url)
    // Cache only complete textual extractions; documents and binary payloads
    // depend on external converters or are already refused above.
    if (response.status === 200) {
      extractCache.put(url, content, { format, title })
      if (finalUrl !== url) {
        extractCache.recordFinalUrl(url, finalUrl, content, format)
      }
    }

    return {
      content,
      contentType,
      bytes: buffer.length,
      code: response.status,
      codeText: response.statusText,
      finalUrl,
      ...(title ? { title } : {}),
    }
  } finally {
    debug.save()
    cleanup()
  }
}
