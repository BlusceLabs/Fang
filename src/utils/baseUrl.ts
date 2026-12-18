/**
 * Base URLs: hostname, path and origin of a provider base URL, and domain
 * matching.
 *
 * Compare exact hostnames against provider hosts instead of
 * substring-matching the raw URL: `https://api.openai.com.example/v1` or
 * `https://proxy.test/api.openai.com/v1` would otherwise pass as native
 * endpoints and mis-route protocol or auth decisions.
 */

/**
 * Parse a base URL tolerating a bare `host[:port][/path]` (no scheme), the way
 * a Python `urlparse` does once `//` is prefixed.
 */
export function parseBaseUrl(baseUrl: string | null | undefined): URL | null {
  const raw = (baseUrl ?? '').trim()
  if (!raw) return null
  try {
    return new URL(raw.includes('://') ? raw : `http://${raw.replace(/^\/\//, '')}`)
  } catch {
    return null
  }
}

function hostnameOf(parsed: URL | null): string {
  return parsed ? parsed.hostname.toLowerCase().replace(/\.$/, '') : ''
}

/** Lowercased hostname for a base URL, or `''` if absent. */
export function baseUrlHostname(baseUrl: string | null | undefined): string {
  return hostnameOf(parseBaseUrl(baseUrl))
}

/**
 * Lowercased URL path without the trailing slash (`''` for a bare host); same
 * scheme tolerance as baseUrlHostname so host and path checks agree.
 */
export function baseUrlPath(baseUrl: string | null | undefined): string {
  const parsed = parseBaseUrl(baseUrl)
  return (parsed?.pathname ?? '').toLowerCase().replace(/\/+$/, '')
}

/**
 * `(scheme, hostname, effectivePort)`; `('', '', 0)` on no host or a bad port.
 *
 * Origin, not just host: `https://h` vs `http://h` and two ports on one host
 * are different trust boundaries, so handing a bearer secret to a new URL must
 * compare all three - hostname alone would authorise an HTTPS to HTTP
 * downgrade. Port defaults to 443/80 so `https://h` equals `https://h:443`.
 */
export function baseUrlOrigin(
  baseUrl: string | null | undefined,
): [scheme: string, hostname: string, port: number] {
  const parsed = parseBaseUrl(baseUrl)
  const hostname = hostnameOf(parsed)
  if (!parsed || !hostname) return ['', '', 0]
  const scheme = parsed.protocol.replace(/:$/, '').toLowerCase()
  const port =
    parsed.port === ''
      ? ({ https: 443, http: 80 } as Record<string, number>)[scheme] ?? 0
      : Number(parsed.port)
  if (!Number.isInteger(port) || port < 0) return ['', '', 0]
  return [scheme, hostname, port]
}

/**
 * True when both URLs parse to one origin, so a credential stored for `a`
 * may go to `b`. Hostnames compare literally: `localhost` and `127.0.0.1`
 * are different origins.
 */
export function sameBaseUrlOrigin(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const [scheme, hostname, port] = baseUrlOrigin(a)
  return (
    hostname !== '' &&
    scheme === baseUrlOrigin(b)[0] &&
    hostname === baseUrlOrigin(b)[1] &&
    port === baseUrlOrigin(b)[2]
  )
}

/**
 * True when the base URL's hostname is `domain` or a subdomain.
 *
 * Safer than `domain in baseUrl` (`evil.com/moonshot.ai` and
 * `moonshot.ai.evil` must not match). Accepts bare hosts, full URLs, and URLs
 * with paths.
 */
export function baseUrlHostMatches(
  baseUrl: string | null | undefined,
  domain: string,
): boolean {
  const hostname = baseUrlHostname(baseUrl)
  const normalized = (domain ?? '').trim().toLowerCase().replace(/\.$/, '')
  return (
    hostname !== '' &&
    normalized !== '' &&
    (hostname === normalized || hostname.endsWith(`.${normalized}`))
  )
}

/**
 * True for a hostname that only this machine can reach (`localhost`,
 * `127.0.0.0/8`, `::1`, `0:0:0:0:0:0:0:1`).
 *
 * The IPv4 form must be a whole literal: a `127.` prefix alone would accept
 * the DNS name `127.evil.example`.
 */
export function isLoopbackHostname(hostname: string | null | undefined): boolean {
  const normalized = (hostname ?? '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
  if (
    normalized === 'localhost' ||
    normalized === '::1' ||
    normalized === '0:0:0:0:0:0:0:1'
  ) {
    return true
  }
  const ipv4 = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(normalized)
  return ipv4 !== null && ipv4.slice(1).every(octet => Number(octet) <= 255)
}

/**
 * True when the base URL points at this machine. Use instead of
 * `url.includes('localhost')`, which also matches
 * `https://evil.example/localhost` and `https://localhost.evil.example`.
 */
export function baseUrlIsLoopback(baseUrl: string | null | undefined): boolean {
  return isLoopbackHostname(baseUrlHostname(baseUrl))
}
