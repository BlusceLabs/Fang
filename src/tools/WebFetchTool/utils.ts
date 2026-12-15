import { createCombinedAbortSignal } from '../../utils/combinedAbortSignal.js'
import { getWebFetchUserAgent } from '../../utils/http.js'
import { readBoundedResponseBody } from '../../utils/responseBody.js'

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

export type WebFetchFormat = 'text' | 'markdown' | 'html'

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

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
  const parts = parsed.hostname.split('.')
  if (parts.length < 2) {
    return false
  }

  return true
}

/**
 * Check if a redirect is safe to follow: same protocol/port and the same host
 * modulo a leading "www.".
 */
export function isPermittedRedirect(
  originalUrl: string,
  redirectUrl: string,
): boolean {
  try {
    const parsedOriginal = new URL(originalUrl)
    const parsedRedirect = new URL(redirectUrl)

    if (parsedRedirect.protocol !== parsedOriginal.protocol) return false
    if (parsedRedirect.port !== parsedOriginal.port) return false
    if (parsedRedirect.username || parsedRedirect.password) return false

    const stripWww = (hostname: string) => hostname.replace(/^www\./, '')
    return (
      stripWww(parsedOriginal.hostname) === stripWww(parsedRedirect.hostname)
    )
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
}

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

/** Strip tags and scripts for the `text` output format. */
export function extractTextFromHTML(html: string): string {
  return html
    .replace(
      /<(script|style|noscript|iframe|object|embed|template)\b[^>]*>[\s\S]*?<\/\1>/gi,
      ' ',
    )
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

async function convertContent(
  content: string,
  mime: string,
  format: WebFetchFormat,
): Promise<string> {
  if (!mime.includes('html')) return content
  if (format === 'html') return content
  if (format === 'text') return extractTextFromHTML(content)
  return (await getTurndownService()).turndown(content)
}

async function getWithPermittedRedirects(
  url: string,
  signal: AbortSignal,
  format: WebFetchFormat,
  depth = 0,
): Promise<{ response: Response } | RedirectInfo> {
  if (depth > MAX_REDIRECTS) {
    throw new Error(`Too many redirects (exceeded ${MAX_REDIRECTS})`)
  }

  const response = await fetch(url, {
    signal,
    redirect: 'manual',
    headers: {
      accept: acceptHeader(format),
      'user-agent': getWebFetchUserAgent(),
    },
  })

  if (REDIRECT_STATUSES.has(response.status)) {
    const location = response.headers.get('location')
    if (!location) {
      throw new Error('Redirect missing Location header')
    }
    const redirectUrl = new URL(location, url).toString()
    if (isPermittedRedirect(url, redirectUrl)) {
      return getWithPermittedRedirects(redirectUrl, signal, format, depth + 1)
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

  return { response }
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
  if (!validateURL(url)) {
    throw new Error('Invalid URL')
  }

  const format = options.format ?? 'markdown'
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
    const result = await getWithPermittedRedirects(url, signal, format)
    if ('type' in result) {
      return result
    }

    const { response } = result
    const contentType = response.headers.get('content-type') ?? ''
    const mime = contentType.split(';')[0]?.trim().toLowerCase() ?? ''

    if (mime.startsWith('image/') && mime !== 'image/svg+xml') {
      throw new Error(`Unsupported fetched image content type: ${mime}`)
    }
    if (mime && !isTextualContentType(mime)) {
      throw new Error(`Unsupported fetched file content type: ${mime}`)
    }

    const buffer = await readBoundedResponseBody(
      response,
      MAX_HTTP_CONTENT_LENGTH,
      'Web fetch',
    )
    const raw = buffer.toString('utf8')
    const converted = await convertContent(raw, mime, format)
    const content =
      converted.length > MAX_MARKDOWN_LENGTH
        ? converted.slice(0, MAX_MARKDOWN_LENGTH) +
          '\n\n[Content truncated due to length...]'
        : converted

    return {
      content,
      contentType,
      bytes: buffer.length,
      code: response.status,
      codeText: response.statusText,
    }
  } finally {
    cleanup()
  }
}
