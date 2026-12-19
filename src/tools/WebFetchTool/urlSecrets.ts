/**
 * Refuse URLs that carry a credential.
 *
 * A URL with an API key in it (a pasted gateway URL, a signed link with a
 * token) would be fetched, written to the transcript, and logged - the secret
 * leaves the machine in the request line and stays in the session. This gate
 * runs before the SSRF check and before any fetch, and matches:
 *
 * - any value in the local secret store (the URL is checked raw and
 *   percent-decoded, since `key%3Dvalue` hides it from a plain match)
 * - well-known token prefixes (`sk-`, `ghp_`, `xoxb-`, `AKIA`, `glpat-`,
 *   `AIza`, ...)
 * - a credential-named query parameter with a long value
 *   (`?api_key=...`, `?access_token=...`); short values such as a
 *   pagination `?token=2` are left alone
 */
import { redactSecretsText } from '../../services/secrets/index.js'

/** Credential-looking query/header parameter names. */
const CREDENTIAL_PARAMS = new Set([
  'api_key',
  'apikey',
  'api-key',
  'access_token',
  'auth',
  'auth_token',
  'authorization',
  'bearer',
  'client_secret',
  'key',
  'password',
  'secret',
  'session_key',
  'token',
])

/** A parameter value this long is treated as a credential, not a page id. */
const CREDENTIAL_VALUE_MIN_LENGTH = 16

/** Prefixes of tokens issued by common providers and CI systems. */
const TOKEN_PREFIXES = [
  /^sk-[A-Za-z0-9_-]{16,}/, // OpenAI / Anthropic style
  /^gh[pousr]_[A-Za-z0-9]{20,}/, // GitHub
  /^github_pat_/,
  /^xox[abposr]-/, // Slack
  /^AKIA[0-9A-Z]{16}$/, // AWS access key id
  /^glpat-/, // GitLab
  /^AIza[0-9A-Za-z_-]{30,}/, // Google API key
  /^npm_[A-Za-z0-9]{30,}/,
]

/** Decode up to two levels of percent-encoding; a malformed escape stops it. */
function decodedVariants(url: string): string[] {
  const variants = [url]
  let current = url
  for (let depth = 0; depth < 2; depth++) {
    try {
      const next = decodeURIComponent(current)
      if (next === current) break
      variants.push(next)
      current = next
    } catch {
      break
    }
  }
  return variants
}

function hasCredentialParam(url: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  for (const [name, value] of parsed.searchParams) {
    if (
      CREDENTIAL_PARAMS.has(name.toLowerCase()) &&
      value.length >= CREDENTIAL_VALUE_MIN_LENGTH
    ) {
      return true
    }
  }
  return false
}

function hasTokenPrefix(url: string): boolean {
  const candidates = [url]
  try {
    const parsed = new URL(url)
    candidates.push(
      parsed.username,
      parsed.password,
      ...[...parsed.searchParams.values()],
    )
  } catch {
    // Not a full URL; the raw text is still checked.
  }
  return candidates.some(value =>
    TOKEN_PREFIXES.some(prefix => prefix.test(value)),
  )
}

/**
 * True when `url` carries what appears to be a credential. Never throws: a
 * failure to consult the secret store only narrows the check to the patterns.
 */
export function urlCarriesSecret(url: string): boolean {
  if (!url) return false
  for (const variant of decodedVariants(url)) {
    try {
      // The store's redactor knows every stored value; a change means a hit.
      if (redactSecretsText(variant) !== variant) return true
    } catch {
      // Store unavailable: fall through to the patterns.
    }
    if (hasTokenPrefix(variant) || hasCredentialParam(variant)) return true
  }
  return false
}

/** The user-facing refusal for a secret-carrying URL. */
export const SECRET_URL_REFUSAL =
  'Blocked: URL contains what appears to be an API key or token. Secrets must not be sent in URLs.'
