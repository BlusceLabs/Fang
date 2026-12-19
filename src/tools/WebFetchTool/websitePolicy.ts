/**
 * Website access policy for URL-capable tools.
 *
 * An operator-managed blocklist (`websiteBlocklist` in settings, plus optional
 * shared list files) checked before every fetch and every redirect hop. Kept
 * out of `src/utils/` on purpose: it reads settings and the Fang home, so it
 * belongs to this area.
 *
 * The parsed policy is cached for a short TTL, so a config edit takes effect
 * quickly without re-parsing settings on every URL check.
 */
import { readFileSync } from 'fs'
import { isAbsolute, join } from 'path'
import { getFangConfigHomeDir } from '../../utils/envUtils.js'
import { logForDebugging } from '../../utils/debug.js'
import { getInitialSettings } from '../../utils/settings/settings.js'

export type WebsiteBlocklistSettings = {
  enabled?: boolean
  domains?: string[]
  sharedFiles?: string[]
}

export type WebsiteRule = { pattern: string; source: string }

export type WebsitePolicy = { enabled: boolean; rules: WebsiteRule[] }

export type WebsiteBlock = {
  url: string
  host: string
  rule: string
  source: string
  message: string
}

export class WebsitePolicyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WebsitePolicyError'
  }
}

/**
 * Reduce a rule (bare host, URL, or `host/path`) to a lowercase host; null for
 * blanks and comments.
 */
export function normalizeRule(rule: unknown): string | null {
  if (typeof rule !== 'string') return null
  const value = rule.trim().toLowerCase()
  if (!value || value.startsWith('#')) return null
  let host = value
  if (value.includes('://')) {
    try {
      const parsed = new URL(value)
      host = parsed.hostname || parsed.pathname
    } catch {
      host = value.slice(value.indexOf('://') + 3)
    }
  }
  return (
    host.split('/', 1)[0]!.trim().replace(/\.$/, '').replace(/^www\./, '') ||
    null
  )
}

/**
 * Does `host` match `pattern`? A `*.example.com` pattern glob-matches (the
 * `*` is any run of characters, so it can match `a.b.example.com`); a bare
 * host matches exactly or as a parent domain.
 */
export function matchHostAgainstRule(host: string, pattern: string): boolean {
  if (!host || !pattern) return false
  if (pattern.startsWith('*.')) {
    const suffix = pattern.slice(1) // ".example.com"
    return host.endsWith(suffix) || matchGlob(host, pattern)
  }
  return host === pattern || host.endsWith(`.${pattern}`)
}

/** Minimal `*`/`?` glob over hostnames (fnmatch's behavior for our patterns). */
function matchGlob(value: string, pattern: string): boolean {
  const source = pattern
    .split('')
    .map(char =>
      char === '*'
        ? '.*'
        : char === '?'
          ? '.'
          : char.replace(/[.+^${}()|[\]\\]/g, '\\$&'),
    )
    .join('')
  return new RegExp(`^${source}$`).test(value)
}

/** Host of `url`; schemeless inputs (`example.com/x`) are retried as `http://url`. */
export function extractHostFromUriLike(url: string): string {
  const normalize = (host: string | null | undefined): string =>
    (host ?? '').trim().toLowerCase().replace(/\.$/, '')
  try {
    const host = normalize(new URL(url).hostname)
    if (host) return host
  } catch {
    // Not absolute; retried below.
  }
  try {
    return normalize(new URL(`http://${url.replace(/^\/+/, '')}`).hostname)
  } catch {
    return ''
  }
}

/** Rules from one shared blocklist file; a bad file warns and yields nothing. */
function readSharedFile(path: string): string[] {
  let raw: string
  try {
    raw = readFileSync(path, 'utf8').replace(/^\uFEFF/, '')
  } catch (error) {
    logForDebugging(
      `Shared blocklist file ${path} skipped: ${error instanceof Error ? error.message : String(error)}`,
      { level: 'warn' },
    )
    return []
  }
  return raw
    .split('\n')
    .map(normalizeRule)
    .filter((rule): rule is string => rule !== null)
}

function stringList(value: unknown, label: string): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) {
    throw new WebsitePolicyError(`${label} must be a list`)
  }
  return value.filter((item): item is string => typeof item === 'string')
}

/**
 * Resolve the policy from a settings block. Shared file paths are relative to
 * the Fang home unless absolute.
 */
export function resolveWebsitePolicy(
  blocklist: WebsiteBlocklistSettings | undefined,
): WebsitePolicy {
  const config = blocklist ?? {}
  const pairs: Array<[string, string]> = []
  for (const domain of stringList(config.domains, 'websiteBlocklist.domains')) {
    const normalized = normalizeRule(domain)
    if (normalized) pairs.push([normalized, 'settings'])
  }
  for (const shared of stringList(
    config.sharedFiles,
    'websiteBlocklist.sharedFiles',
  )) {
    if (!shared.trim()) continue
    const path = isAbsolute(shared)
      ? shared
      : join(getFangConfigHomeDir(), shared)
    for (const normalized of readSharedFile(path)) {
      pairs.push([normalized, path])
    }
  }
  const seen = new Set<string>()
  const rules: WebsiteRule[] = []
  for (const [pattern, source] of pairs) {
    const key = `${pattern}\0${source}`
    if (seen.has(key)) continue
    seen.add(key)
    rules.push({ pattern, source })
  }
  return { enabled: config.enabled === true, rules }
}

const CACHE_TTL_MS = 30_000
let cached: { at: number; policy: WebsitePolicy } | null = null

function policyFromSettings(): WebsitePolicy {
  const settings = getInitialSettings() as {
    websiteBlocklist?: WebsiteBlocklistSettings
  }
  return resolveWebsitePolicy(settings.websiteBlocklist)
}

/**
 * The policy for this home, cached for 30 seconds. `explicit` (tests) is used
 * as given and never cached.
 */
export function loadWebsitePolicy(explicit?: WebsiteBlocklistSettings): WebsitePolicy {
  if (explicit !== undefined) {
    return resolveWebsitePolicy(explicit)
  }
  if (cached !== null && Date.now() - cached.at < CACHE_TTL_MS) {
    return cached.policy
  }
  const policy = policyFromSettings()
  cached = { at: Date.now(), policy }
  return policy
}

/** Forget the cached policy (tests, or after a settings change). */
export function resetWebsitePolicyCache(): void {
  cached = null
}

/**
 * Block metadata when `url` is denied by the policy, else null.
 *
 * Fails open on a policy error (a config typo must not break every web tool)
 * unless `explicit` (tests) is given, where errors propagate.
 */
export function checkWebsiteAccess(
  url: string,
  explicit?: WebsiteBlocklistSettings,
): WebsiteBlock | null {
  const host = extractHostFromUriLike(url)
  if (!host) return null
  let policy: WebsitePolicy
  try {
    policy = loadWebsitePolicy(explicit)
  } catch (error) {
    if (explicit !== undefined) throw error
    logForDebugging(
      `Website policy error (failing open): ${error instanceof Error ? error.message : String(error)}`,
      { level: 'warn' },
    )
    return null
  }
  if (!policy.enabled) return null
  for (const rule of policy.rules) {
    if (matchHostAgainstRule(host, rule.pattern)) {
      return {
        url,
        host,
        rule: rule.pattern,
        source: rule.source,
        message: `Blocked by website policy: '${host}' matched rule '${rule.pattern}' from ${rule.source}`,
      }
    }
  }
  return null
}
