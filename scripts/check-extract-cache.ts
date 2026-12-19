#!/usr/bin/env bun
/**
 * Self-checks for the web extract cache (this checkout has no test framework;
 * scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-extract-cache.ts
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  createExtractCache,
  EXTRACT_INDEX_FILENAME,
  extractContentDigest,
  hostMatchesPattern,
  isLocalDevUrl,
} from '../src/services/websearch/extractCache.js'

let failures = 0
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

// --- host matching -----------------------------------------------------------------
check('an exact host matches', hostMatchesPattern('example.com', 'example.com'))
check('a subdomain matches its bare domain', hostMatchesPattern('preview.example.com', 'example.com'))
check('a wildcard matches', hostMatchesPattern('a.example.com', '*.example.com'))
check('a lookalike does not match', !hostMatchesPattern('notexample.com', 'example.com'))
check('matching is case-insensitive', hostMatchesPattern('Example.com', 'example.COM'))
check('an empty pattern matches nothing', !hostMatchesPattern('example.com', ''))

// --- local dev URLs are never cached -------------------------------------------------
check('localhost is local', isLocalDevUrl('http://localhost:3000/'))
check('a .localhost name is local', isLocalDevUrl('http://app.localhost/'))
check('a .local name is local', isLocalDevUrl('http://printer.local/'))
check('a single-label host is local', isLocalDevUrl('http://intranet/'))
check('loopback is local', isLocalDevUrl('http://127.0.0.1:8080/'))
check('private IPv4 is local', isLocalDevUrl('http://192.168.1.10/') && isLocalDevUrl('http://10.0.0.5/') && isLocalDevUrl('http://172.20.0.1/'))
check('IPv6 loopback is local', isLocalDevUrl('http://[::1]/'))
check('link-local IPv6 is local', isLocalDevUrl('http://[fe80::1]/'))
check('a public host is not local', !isLocalDevUrl('https://example.com/'))
check('a public IP is not local', !isLocalDevUrl('https://93.184.216.34/'))
check('an unparseable URL is not cached', isLocalDevUrl('not a url'))

// --- digest -------------------------------------------------------------------------
check('the digest ignores a BOM and line endings', extractContentDigest('\ufeffa\r\nb') === extractContentDigest('a\nb'))
check('different content differs', extractContentDigest('a') !== extractContentDigest('b'))

// --- get/put ----------------------------------------------------------------------
const sandbox = mkdtempSync(join(tmpdir(), 'fang-extract-cache-'))
try {
  const cache = createExtractCache({ cacheDir: sandbox, ttlMs: 60_000 })
  const url = 'https://example.com/page'
  check('a miss returns undefined', cache.get(url) === undefined)
  check('a put succeeds', cache.put(url, '# Page\ncontent', { title: 'Page' }) === true)
  const hit = cache.get(url)
  check('a hit returns the content', hit?.content === '# Page\ncontent' && hit?.title === 'Page')
  check('a hit is marked cached', hit?.cached === true)
  check('a hit defaults the final URL to the URL', hit?.final_url === url)
  check('the index exists', existsSync(join(sandbox, EXTRACT_INDEX_FILENAME)))

  check('another format is another key', cache.get(url, 'html') === undefined)
  check('another provider is another key', cache.get(url, undefined, 'other') === undefined)

  check('an empty body is not cached', cache.put(url, '') === false)
  check('a local URL is not cached', cache.put('http://localhost:3000/x', 'content') === false)

  // Corrupted body: the index entry no longer matches the file.
  const file = (JSON.parse(readFileSync(join(sandbox, EXTRACT_INDEX_FILENAME), 'utf8')) as Record<string, { file: string }>)
  const firstFile = Object.values(file)[0]!.file
  writeFileSync(firstFile, 'tampered', 'utf8')
  check('a body that does not match its digest is not served', cache.get(url) === undefined)

  // Restore and test final URL recording.
  cache.put(url, 'restored', { title: 'Page' })
  cache.recordFinalUrl(url, 'https://example.com/final', 'restored')
  check('the final URL is remembered', cache.get(url)?.final_url === 'https://example.com/final')
  cache.recordFinalUrl(url, 'https://evil.example/', 'different content')
  check('a final URL is not paired with another body', cache.get(url)?.final_url === 'https://example.com/final')

  // A tampered index entry pointing outside the cache directory is refused.
  const index = JSON.parse(readFileSync(join(sandbox, EXTRACT_INDEX_FILENAME), 'utf8')) as Record<string, Record<string, unknown>>
  const key = Object.keys(index)[0]!
  const outside = join(sandbox, '..', 'outside.txt')
  writeFileSync(outside, 'secret', 'utf8')
  index[key] = { ...index[key], file: outside }
  writeFileSync(join(sandbox, EXTRACT_INDEX_FILENAME), JSON.stringify(index), 'utf8')
  check('an entry outside the cache directory is refused', cache.get(url) === undefined)
  rmSync(outside, { force: true })

  // Expiry.
  let now = 0
  const expiring = createExtractCache({ cacheDir: join(sandbox, 'ttl'), ttlMs: 1000, now: () => now })
  expiring.put(url, 'ttl content')
  now = 999
  check('an entry is served before its TTL', expiring.get(url)?.content === 'ttl content')
  now = 1000
  check('an entry expires at its TTL', expiring.get(url) === undefined)

  // Bounded index.
  const bounded = createExtractCache({ cacheDir: join(sandbox, 'bounded'), maxEntries: 2, now: () => 1 })
  bounded.put('https://a.example/1', '1')
  bounded.put('https://b.example/2', '2')
  bounded.put('https://c.example/3', '3')
  const boundedIndex = JSON.parse(readFileSync(join(sandbox, 'bounded', EXTRACT_INDEX_FILENAME), 'utf8')) as Record<string, unknown>
  check('the index is bounded', Object.keys(boundedIndex).length === 2)

  check('an exempt host is not cached', createExtractCache({ cacheDir: join(sandbox, 'exempt'), exemptHosts: ['example.com'] }).put(url, 'x') === false)
} finally {
  rmSync(sandbox, { recursive: true, force: true })
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
