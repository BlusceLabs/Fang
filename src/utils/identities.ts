/**
 * Named identities: one sign-in shared by providers and MCP servers.
 *
 * An identity is a named way to get a company token, either through OIDC
 * (browser sign-in) or by running a command that prints one. Providers and
 * MCP servers refer to it by name, and the token is sent as a bearer header
 * or interpolated into a header as {identity:<id>}.
 *
 * This module holds the client-side rules that are independent of the
 * sign-in flow itself: config shapes, token parsing and expiry, credential
 * binding and header templates. The OIDC browser flow reuses the MCP OAuth
 * code; Fang has no identity sign-in UI wired up yet.
 */

export type IdentityTokenKind = 'access' | 'id'

export type OidcIdentity = {
  type: 'oidc'
  name?: string
  issuer: string
  client_id: string
  client_secret?: string
  scope?: string
  token?: IdentityTokenKind
  callback_port?: number
  redirect_uri?: string
}

export type CommandIdentity = {
  type: 'command'
  name?: string
  command: string[]
}

export type IdentityConfig = OidcIdentity | CommandIdentity
export type IdentityMap = Record<string, IdentityConfig>

export type IdentityCredential = {
  token: string
  idToken?: string
  refreshToken?: string
  /** ms since the epoch, when the token says it expires. */
  expiresAt?: number
  /** ms since the epoch, when an opaque token was obtained. */
  issuedAt?: number
  issuer: string
  clientId: string
}

/** Renew this long before a token's expiry. */
export const RENEWAL_WINDOW_MS = 30_000
/** How long an opaque token with a refresh token is used before renewing. */
export const OPAQUE_TOKEN_LIFETIME_MS = 60 * 60_000
/** How long a command identity's token is cached when it reports no expiry. */
export const COMMAND_CACHE_MS = 5 * 60_000

export function defaultScope(identity: OidcIdentity): string {
  return identity.scope ?? 'openid'
}

/**
 * The `exp` claim of a JWT, in ms since the epoch. Undefined for opaque
 * tokens and malformed JWTs.
 */
export function jwtExpiry(token: string): number | undefined {
  const parts = token.split('.')
  if (parts.length !== 3) return undefined
  try {
    const payload = JSON.parse(
      Buffer.from(parts[1]!, 'base64url').toString('utf8'),
    ) as { exp?: unknown }
    return typeof payload.exp === 'number' ? payload.exp * 1000 : undefined
  } catch {
    return undefined
  }
}

/**
 * A command identity prints either a bare token or JSON with `token` and an
 * optional `expires_at` (ISO 8601 or Unix seconds).
 */
export function parseCommandToken(
  stdout: string,
): { token: string; expiresAt?: number } | undefined {
  const text = stdout.trim()
  if (!text) return undefined
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as { token?: unknown; expires_at?: unknown }
      if (typeof parsed.token !== 'string' || !parsed.token) return undefined
      const expiresAt = parseExpiresAt(parsed.expires_at)
      return { token: parsed.token, ...(expiresAt !== undefined && { expiresAt }) }
    } catch {
      return undefined
    }
  }
  return { token: text }
}

function parseExpiresAt(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Unix seconds are ~1e9; anything past that is already milliseconds.
    return value < 1e12 ? value * 1000 : value
  }
  if (typeof value === 'string') {
    const ms = Date.parse(value)
    return Number.isNaN(ms) ? undefined : ms
  }
  return undefined
}

/**
 * A stored credential is bound to the issuer and client it was issued for.
 * One that doesn't match the identity's current definition is never sent and
 * counts as signed out.
 */
export function credentialMatchesIdentity(
  credential: Pick<IdentityCredential, 'issuer' | 'clientId'>,
  identity: OidcIdentity,
): boolean {
  return credential.issuer === identity.issuer && credential.clientId === identity.client_id
}

/**
 * Whether a token should be renewed now:
 * - a known expiry renews inside the renewal window;
 * - an opaque token renews after an hour, but only when a refresh token
 *   exists;
 * - otherwise it is sent until the gateway refuses it.
 */
export function isTokenRenewalDue(params: {
  expiresAt?: number
  issuedAt?: number
  hasRefreshToken: boolean
  now: number
}): boolean {
  const { expiresAt, issuedAt, hasRefreshToken, now } = params
  if (expiresAt !== undefined) return now >= expiresAt - RENEWAL_WINDOW_MS
  if (hasRefreshToken && issuedAt !== undefined) {
    return now >= issuedAt + OPAQUE_TOKEN_LIFETIME_MS
  }
  return false
}

/**
 * After a refresh that returns no ID token, the previous one is reused only
 * while it hasn't expired.
 */
export function nextIdToken(
  previous: string | undefined,
  refreshed: string | undefined,
  now: number,
): string | undefined {
  if (refreshed) return refreshed
  if (previous !== undefined && (jwtExpiry(previous) ?? 0) > now) return previous
  return undefined
}

const IDENTITY_TEMPLATE = /\{identity:([^}]+)\}/g

/**
 * Resolve {identity:<id>} in header values. Unlike {env:...} and {file:...},
 * this is meant to run on every request so renewed tokens are used; the other
 * template forms are left for their own resolvers.
 */
export function resolveIdentityHeaders(
  headers: Record<string, string> | undefined,
  getToken: (id: string) => string | undefined,
): Record<string, string> | undefined {
  if (!headers) return undefined
  const resolved: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers)) {
    resolved[name] = value.replace(
      IDENTITY_TEMPLATE,
      (match, id: string) => getToken(id.trim()) ?? match,
    )
  }
  return resolved
}

/**
 * A provider or MCP server that names an identity no config defines fails;
 * it never falls back to another credential.
 */
export function requireIdentity(
  identities: IdentityMap,
  id: string,
): IdentityConfig {
  const identity = identities[id]
  if (!identity) throw new Error(`identity ${id} isn't defined`)
  return identity
}
