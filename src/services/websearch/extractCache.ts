/**
 * Disk-backed cache for web page extractions.
 *
 * Each (url, format, provider) key gets its own cache file under
 * `<Fang home>/cache/web`, indexed by a JSON sidecar (`extract-index.json`).
 * The index is atomic-written and bounded, entries expire after a TTL, and a
 * hit is only served when the stored body still matches the digest recorded
 * with it - the body and the index entry are separate writes.
 *
 * Local development URLs (loopback, LAN, private addresses) are never cached:
 * they are the user's own fast-changing servers.
 *
 * Adapted from NousResearch/hermes-agent (tools/web_result_cache.py).
 */

import { createHash } from 'crypto'
import { mkdirSync, readFileSync } from 'fs'
import { isIP } from 'net'
import { join, relative, resolve } from 'path'
import { atomicWriteJson, readJsonOrEmpty } from '../../utils/atomicWrite.js'
import { getFangConfigHomeDir } from '../../utils/envUtils.js'
import { writeTextExclusive } from '../../utils/exclusiveWrite.js'
import { logForDebugging } from '../../utils/debug.js'
import { ipv4Readings, ipv6Bytes } from '../../utils/ssrf.js'
import { clampTtlMinutes, DEFAULT_TTL_MINUTES } from './memo.js'

export const EXTRACT_INDEX_FILENAME = 'extract-index.json'
export const EXTRACT_INDEX_MAX_ENTRIES = 500

export type ExtractCacheEntry = {
  url: string
  file: string
  title: string
  fetched_at: number
  content_sha256: string
  final_url?: string
}

export type ExtractCacheHit = {
  url: string
  title: string
  content: string
  final_url: string
  cached: true
}

export type ExtractCacheOptions = {
  /** Cache directory; defaults to `<Fang home>/cache/web`. */
  cacheDir?: string
  /** Entry lifetime in ms; defaults to 20 minutes. */
  ttlMs?: number
  /** Index bound; the oldest entries are evicted. */
  maxEntries?: number
  /** Hosts that must always fetch live (staging, tunnels, previews). */
  exemptHosts?: readonly string[]
  /** Injectable clock for checks. */
  now?: () => number
}

/** Case-insensitive exact host, `*.wildcard`, or bare-domain suffix match. */
export function hostMatchesPattern(host: string, pattern: string): boolean {
  const normalized = host.toLowerCase().replace(/^\.+|\.+$/g, '')
  const bare = (pattern || '').toLowerCase().trim().replace(/^\.+|\.+$/g, '').replace(/^\*\./, '')
  return (
    bare.length > 0 &&
    (normalized === bare || normalized.endsWith(`.${bare}`))
  )
}

/**
 * True for loopback, LAN and private addresses - never cached. Hostname
 * heuristics only, no DNS: this is a freshness decision, not a security
 * boundary.
 */
export function isLocalDevUrl(url: string): boolean {
  let host: string
  try {
    host = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase()
  } catch {
    return true // unparseable: don't cache
  }
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    return true
  }
  // A single-label name is a LAN name, not public DNS.
  if (!host.includes('.') && !host.includes(':')) return true
  return isPrivateAddress(host)
}

function isPrivateAddress(host: string): boolean {
  if (isIP(host) === 4) {
    const [a, b] = ipv4Readings(host)[0] ?? []
    if (a === undefined || b === undefined) return false
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    )
  }
  if (isIP(host) === 6) {
    const bytes = ipv6Bytes(host)
    if (!bytes) return false
    const loopback = bytes.slice(0, 15).every(byte => byte === 0) && bytes[15] === 1
    // fc00::/7 unique-local and fe80::/10 link-local
    return loopback || (bytes[0]! & 0xfe) === 0xfc || (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0x80)
  }
  return false
}

/** Digest of the text as it reads back from disk (BOM dropped, CRLF/CR as LF). */
export function extractContentDigest(content: string): string {
  const normalized = content
    .replace(/^\ufeff/, '')
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n')
  return createHash('sha256').update(normalized, 'utf8').digest('hex')
}

function keyDigest(url: string, format: string | undefined, provider: string): string {
  // Format and provider are part of the key: html is not markdown, and one
  // backend's rendering is not another's.
  const raw = `${url}\n${format ?? 'markdown'}\n${provider}`
  return createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 16)
}

function hostSlug(url: string): string {
  try {
    return (
      new URL(url).hostname
        .replace(/[^A-Za-z0-9._-]/g, '-')
        .slice(0, 60)
        .replace(/^-+|-+$/g, '') || 'page'
    )
  } catch {
    return 'page'
  }
}

export type ExtractCache = {
  get: (url: string, format?: string, provider?: string) => ExtractCacheHit | undefined
  put: (
    url: string,
    content: string,
    options?: { title?: string; format?: string; provider?: string },
  ) => boolean
  /** Remember the post-redirect URL so a hit can re-check policy against the page it serves. */
  recordFinalUrl: (
    url: string,
    finalUrl: string,
    content: string,
    format?: string,
    provider?: string,
  ) => void
  clear: () => void
}

export function createExtractCache(options: ExtractCacheOptions = {}): ExtractCache {
  const cacheDir =
    options.cacheDir ?? join(getFangConfigHomeDir(), 'cache', 'web')
  const ttlMs = options.ttlMs ?? clampTtlMinutes(DEFAULT_TTL_MINUTES) * 60_000
  const maxEntries = options.maxEntries ?? EXTRACT_INDEX_MAX_ENTRIES
  const now = options.now ?? Date.now
  const exemptHosts = options.exemptHosts ?? []

  const indexPath = join(cacheDir, EXTRACT_INDEX_FILENAME)

  const loadIndex = (): Record<string, ExtractCacheEntry> => {
    try {
      return readJsonOrEmpty(indexPath) as Record<string, ExtractCacheEntry>
    } catch {
      return {}
    }
  }

  const saveIndex = (index: Record<string, ExtractCacheEntry>): void => {
    try {
      mkdirSync(cacheDir, { recursive: true, mode: 0o700 })
      const bounded =
        Object.keys(index).length > maxEntries
          ? Object.fromEntries(
              Object.entries(index)
                .sort((a, b) => (b[1].fetched_at ?? 0) - (a[1].fetched_at ?? 0))
                .slice(0, maxEntries),
            )
          : index
      // Several processes may write this index; the replace is atomic, so the
      // worst case is a lost insert, never a truncated index.
      atomicWriteJson(indexPath, bounded)
    } catch (error) {
      logForDebugging(
        `Failed to save web extract cache index: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  const cacheable = (url: string): boolean => {
    if (isLocalDevUrl(url)) return false
    let host: string
    try {
      host = new URL(url).hostname.replace(/^\[|\]$/g, '')
    } catch {
      return false
    }
    return !exemptHosts.some(pattern => hostMatchesPattern(host, pattern))
  }

  const entryPath = (url: string, format?: string, provider = ''): string =>
    join(cacheDir, `${hostSlug(url)}-${keyDigest(url, format, provider)}.cache.md`)

  return {
    get(url, format, provider = '') {
      if (!cacheable(url)) return undefined
      const entry = loadIndex()[keyDigest(url, format, provider)]
      if (!entry) return undefined
      if (now() - Number(entry.fetched_at ?? 0) >= ttlMs) return undefined
      try {
        const root = resolve(cacheDir)
        const filePath = resolve(entry.file)
        const rel = relative(root, filePath)
        // The index is plain JSON on disk: never let a tampered entry read
        // outside the cache directory.
        if (rel.startsWith('..') || rel.includes(':')) return undefined
        const content = readFileSync(filePath, 'utf8')
        // The body and the index entry are separate writes: serve only the
        // body the entry was recorded for.
        if (entry.content_sha256 && entry.content_sha256 !== extractContentDigest(content)) {
          return undefined
        }
        return {
          url,
          title: entry.title ?? '',
          content,
          final_url: entry.final_url ?? url,
          cached: true,
        }
      } catch {
        return undefined
      }
    },

    put(url, content, putOptions = {}) {
      const { title = '', format, provider = '' } = putOptions
      if (!content || !cacheable(url)) return false
      try {
        mkdirSync(cacheDir, { recursive: true, mode: 0o700 })
        const filePath = entryPath(url, format, provider)
        writeTextExclusive(filePath, content, { private: false, overwrite: true })
        const index = loadIndex()
        index[keyDigest(url, format, provider)] = {
          url,
          file: filePath,
          title,
          fetched_at: now(),
          content_sha256: extractContentDigest(content),
        }
        saveIndex(index)
        return true
      } catch (error) {
        logForDebugging(
          `Failed to cache web extract for ${url}: ${error instanceof Error ? error.message : String(error)}`,
        )
        return false
      }
    },

    recordFinalUrl(url, finalUrl, content, format, provider = '') {
      const index = loadIndex()
      const entry = index[keyDigest(url, format, provider)]
      if (!entry || entry.content_sha256 !== extractContentDigest(content)) return
      entry.final_url = finalUrl
      saveIndex(index)
    },

    clear() {
      saveIndex({})
    },
  }
}
