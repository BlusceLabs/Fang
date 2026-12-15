/**
 * Parses the connect URLs accepted by `claude` for direct-connect mode.
 *
 * Supported forms:
 * - `cc://[token@]host[:port][?token=<token>]`
 * - `cc+unix://[token@]<socket-path>[?token=<token>]`
 */
export type ParsedConnectUrl = {
  /** HTTP base URL of the server. */
  serverUrl: string
  /** Bearer token used for HTTP and WebSocket auth ('' when absent). */
  authToken: string
  /** Unix socket path for cc+unix:// URLs. */
  unix?: string
}

const TCP_SCHEME = 'cc://'
const UNIX_SCHEME = 'cc+unix://'

function splitOnce(value: string, separator: string): [string, string] {
  const index = value.indexOf(separator)
  return index === -1
    ? [value, '']
    : [value.slice(0, index), value.slice(index + separator.length)]
}

function tokenFrom(beforeQuery: string, params: URLSearchParams, separator: string): { token: string; rest: string } {
  const [head, tail] = splitOnce(beforeQuery, separator)
  if (tail && head) {
    return { token: decodeURIComponent(head), rest: tail }
  }
  return {
    token: params.get('token') ?? params.get('auth') ?? '',
    rest: beforeQuery,
  }
}

/** Parse a connect URL. Throws on malformed input. */
export function parseConnectUrl(connectUrl: string): ParsedConnectUrl {
  const trimmed = connectUrl.trim()

  if (trimmed.startsWith(UNIX_SCHEME)) {
    const [beforeQuery, query] = splitOnce(trimmed.slice(UNIX_SCHEME.length), '?')
    const params = new URLSearchParams(query)
    // cc+unix://<token>@<path> - the path itself can contain '@', so split on
    // the first '@' only when what follows looks like an absolute path.
    const at = beforeQuery.indexOf('@')
    const looksLikePathAfterAt =
      at > 0 && beforeQuery.slice(at + 1).startsWith('/')
    const token = params.get('token') ?? (looksLikePathAfterAt ? decodeURIComponent(beforeQuery.slice(0, at)) : '')
    const socketPath = decodeURIComponent(looksLikePathAfterAt ? beforeQuery.slice(at + 1) : beforeQuery)
    if (!socketPath) {
      throw new Error(`Invalid connect URL (missing socket path): ${connectUrl}`)
    }
    return { serverUrl: 'http://localhost', authToken: token, unix: socketPath }
  }

  if (trimmed.startsWith(TCP_SCHEME)) {
    const [beforeQuery, query] = splitOnce(trimmed.slice(TCP_SCHEME.length), '?')
    const params = new URLSearchParams(query)
    const { token, rest } = tokenFrom(beforeQuery, params, '@')
    if (!rest) {
      throw new Error(`Invalid connect URL (missing host): ${connectUrl}`)
    }
    const url = new URL(`http://${rest}`)
    const host = url.hostname || 'localhost'
    const port = url.port ? `:${url.port}` : ''
    return { serverUrl: `http://${host}${port}`, authToken: token }
  }

  throw new Error(
    `Invalid connect URL (expected cc:// or cc+unix://): ${connectUrl}`,
  )
}
