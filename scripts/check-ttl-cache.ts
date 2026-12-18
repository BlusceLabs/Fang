#!/usr/bin/env bun
/**
 * Self-checks for the TTL + LRU cache (this checkout has no test framework;
 * scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-ttl-cache.ts
 */
import { createTtlCache } from '../src/utils/ttlCache.js'

let failures = 0
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

function clock(start = 0) {
  let now = start
  return { now: () => now, advance: (ms: number) => (now += ms) }
}

// --- reuse for the TTL ------------------------------------------------------
{
  const time = clock()
  const cache = createTtlCache<string, string>({ ttlMs: 1000, now: time.now })
  let loads = 0
  const load = async (key: string) => {
    loads++
    return `${key}-${loads}`
  }
  check('first read loads', (await cache.get('a', load)) === 'a-1')
  check('second read is cached', (await cache.get('a', load)) === 'a-1')
  check('one load so far', loads === 1)
  time.advance(999)
  check('still fresh just before the TTL', (await cache.get('a', load)) === 'a-1')
  time.advance(2)
  check('expired after the TTL', (await cache.get('a', load)) === 'a-2')
  check('the re-read loaded again', loads === 2)
}

// --- concurrent misses are not coalesced ------------------------------------
{
  const cache = createTtlCache<string, string>({ ttlMs: 1000 })
  let loads = 0
  const load = async (key: string) => {
    loads++
    await Promise.resolve()
    return `${key}-${loads}`
  }
  const [x, y] = await Promise.all([cache.get('k', load), cache.get('k', load)])
  check('each concurrent caller loads', loads === 2, `loads=${loads}`)
  check('both callers get a value', x !== undefined && y !== undefined)
  check('the last result is cached', cache.peek('k') === 'k-2')
}

// --- a failed load caches nothing -------------------------------------------
{
  const cache = createTtlCache<string, string>({ ttlMs: 1000 })
  let calls = 0
  const flaky = async (key: string) => {
    calls++
    if (calls === 1) throw new Error('overloaded')
    return `${key}-ok`
  }
  let failed = false
  try {
    await cache.get('r', flaky)
  } catch {
    failed = true
  }
  check('the failure propagates', failed)
  check('the failure is not cached', cache.peek('r') === undefined)
  check('the next read retries', (await cache.get('r', flaky)) === 'r-ok' && calls === 2)
}

// --- LRU keeps hot entries ---------------------------------------------------
{
  const cache = createTtlCache<string, string>({ ttlMs: 60_000, maxEntries: 2 })
  const load = async (key: string) => key
  await cache.get('hot', load)
  await cache.get('cold-1', load)
  // Touch hot so cold-1 becomes the least recently used.
  await cache.get('hot', load)
  await cache.get('cold-2', load)
  check('the hot entry survives', cache.peek('hot') === 'hot')
  check('the least recently used entry is evicted', cache.peek('cold-1') === undefined)
  check('the new entry is cached', cache.peek('cold-2') === 'cold-2')
  check('size stays at the bound', cache.size === 2)
}

// --- expired entries do not count against the bound -------------------------
{
  const time = clock()
  const cache = createTtlCache<string, string>({ ttlMs: 100, maxEntries: 2, now: time.now })
  const load = async (key: string) => key
  await cache.get('a', load)
  await cache.get('b', load)
  time.advance(101)
  await cache.get('c', load)
  check('expired entries are pruned on write', cache.size === 1 && cache.peek('c') === 'c')
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
