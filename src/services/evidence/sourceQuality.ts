/**
 * Source quality heuristics: classify a URL's domain into the primary ->
 * tertiary hierarchy and derive a coarse credibility score.
 *
 * These are deliberately conservative, context-free signals. A company blog is
 * authoritative about its own product and not about its competitors, so the
 * score is a prior for ranking, never proof.
 */
import type { SourceType } from './types.js'

type DomainClass = {
  sourceType: SourceType
  credibility: number
}

const PRIMARY: DomainClass = { sourceType: 'primary', credibility: 0.9 }
const SECONDARY: DomainClass = { sourceType: 'secondary', credibility: 0.7 }
const TERTIARY: DomainClass = { sourceType: 'tertiary', credibility: 0.55 }
const USER_GENERATED: DomainClass = {
  sourceType: 'user-generated',
  credibility: 0.4,
}
const UNKNOWN: DomainClass = { sourceType: 'unknown', credibility: 0.5 }

const PRIMARY_SUFFIXES = ['.gov', '.mil', '.edu', '.int']
const PRIMARY_HOSTS = [
  'docs.',
  'developer.',
  'platform.',
  'learn.',
  'readthedocs.io',
  'developer.mozilla.org',
]

const TERTIARY_HOSTS = [
  'wikipedia.org',
  'wikidata.org',
  'britannica.com',
  'fandom.com',
  'imdb.com',
]

const USER_GENERATED_HOSTS = [
  'reddit.com',
  'stackoverflow.com',
  'medium.com',
  'substack.com',
  'quora.com',
  'x.com',
  'twitter.com',
  'youtube.com',
  'facebook.com',
  'tiktok.com',
  'blogspot.com',
  'wordpress.com',
]

// Outlets with editorial standards. Still secondary: they report on primary
// sources, they don't replace them.
const NEWS_HOSTS = [
  'reuters.com',
  'apnews.com',
  'bbc.com',
  'bbc.co.uk',
  'nytimes.com',
  'wsj.com',
  'bloomberg.com',
  'theguardian.com',
  'washingtonpost.com',
  'techcrunch.com',
  'theverge.com',
  'arstechnica.com',
  'wired.com',
  'nature.com',
  'science.org',
  'ieee.org',
  'acm.org',
]

function hostMatches(hostname: string, entry: string): boolean {
  // Prefix entries like "docs." match the start of the hostname.
  if (entry.endsWith('.')) return hostname.startsWith(entry)
  return hostname === entry || hostname.endsWith(`.${entry}`)
}

/** Classify a URL's host into a source type + credibility prior. */
export function classifySource(rawUrl: string): DomainClass {
  let hostname: string
  try {
    hostname = new URL(rawUrl).hostname.toLowerCase()
  } catch {
    return UNKNOWN
  }
  if (PRIMARY_SUFFIXES.some(suffix => hostname.endsWith(suffix))) return PRIMARY
  if (PRIMARY_HOSTS.some(entry => hostMatches(hostname, entry))) return PRIMARY
  if (NEWS_HOSTS.some(entry => hostMatches(hostname, entry))) return SECONDARY
  if (TERTIARY_HOSTS.some(entry => hostMatches(hostname, entry))) return TERTIARY
  if (USER_GENERATED_HOSTS.some(entry => hostMatches(hostname, entry))) {
    return USER_GENERATED
  }
  return UNKNOWN
}

/**
 * Canonical form used for dedupe: lowercase host, no fragment, no default
 * port, no trailing slash on non-root paths. The query string is kept because
 * it often changes the content.
 */
export function canonicalizeUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl)
    url.hash = ''
    url.hostname = url.hostname.toLowerCase()
    if (
      (url.protocol === 'https:' && url.port === '443') ||
      (url.protocol === 'http:' && url.port === '80')
    ) {
      url.port = ''
    }
    if (url.pathname !== '/' && url.pathname.endsWith('/')) {
      url.pathname = url.pathname.slice(0, -1)
    }
    return url.toString()
  } catch {
    return rawUrl
  }
}
