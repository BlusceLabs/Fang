#!/usr/bin/env bun
/**
 * Self-checks for the web-search response memo (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-websearch-memo.ts
 */
import {
  bucketLimit,
  clampTtlMinutes,
  DEFAULT_TTL_MINUTES,
  normalizeQuery,
  SearchMemo,
} from '../src/services/websearch/memo.js'

let passed = 0
let failed = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    passed++
    console.log(`PASS ${name}${detail ? ` - ${detail}` : ''}`)
  } else {
    failed++
    console.log(`FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

// -- keys -------------------------------------------------------------------
check('limits round up to a bucket', bucketLimit(3) === 10 && bucketLimit(10) === 10)
check('a limit between buckets takes the next one', bucketLimit(11) === 20 && bucketLimit(51) === 100)
check('a huge limit caps at the last bucket', bucketLimit(10_000) === 100)
check(
  'queries are case-folded and whitespace-collapsed',
  normalizeQuery('  Fix   THE  bug ') === 'fix the bug',
)

// -- ttl -------------------------------------------------------------------
check('a valid ttl passes', clampTtlMinutes(5) === 5)
check('a tiny ttl is floored', clampTtlMinutes(0.1) === 1)
check('a huge ttl is capped', clampTtlMinutes(1e9) === 1440)
check('garbage ttl uses the default', clampTtlMinutes('nope') === DEFAULT_TTL_MINUTES)

// -- memo: store / lookup -----------------------------------------------------
let now = 1_000
const memo = new SearchMemo<{ hits: string[] }>({
  now: () => now,
  ttlMs: () => 60_000,
})
check('a miss is null', memo.lookup('p', 'q', 5) === null)
memo.store('p', 'q', 5, { hits: ['a'] })
check('a stored value is found', memo.lookup('p', 'q', 5)?.hits[0] === 'a')
check(
  'near-identical queries share the entry',
  memo.lookup('p', '  Q ', 7)?.hits[0] === 'a',
)
check('another provider misses', memo.lookup('other', 'q', 5) === null)

// Deep copy: a caller mutating a hit never corrupts the entry.
const hit = memo.lookup('p', 'q', 5)!
hit.hits.push('mutated')
check('a hit is a copy', memo.lookup('p', 'q', 5)?.hits.length === 1)

// -- expiry -------------------------------------------------------------------
now += 59_999
check('an entry lives until its ttl', memo.lookup('p', 'q', 5) !== null)
now += 1
check('an entry expires at its ttl', memo.lookup('p', 'q', 5) === null)

// -- disabled / zero ttl -----------------------------------------------------
const disabled = new SearchMemo<string>({ enabled: () => false })
disabled.store('p', 'q', 5, 'x')
check('a disabled memo stores nothing', disabled.lookup('p', 'q', 5) === null)

const zeroTtl = new SearchMemo<string>({ ttlMs: () => 0 })
zeroTtl.store('p', 'q', 5, 'x')
check('a zero ttl stores nothing', zeroTtl.lookup('p', 'q', 5) === null)

// -- single flight ------------------------------------------------------------
let calls = 0
let release!: () => void
const gate = new Promise<void>(resolve => {
  release = resolve
})
const fly = new SearchMemo<number>({ ttlMs: () => 60_000 })
const produce = async (): Promise<number> => {
  calls++
  await gate
  return calls
}
const first = fly.flight('p', 'q', 5, produce)
const second = fly.flight('p', 'q', 5, produce)
const other = fly.flight('p', 'q', 7, produce) // same bucket (10)
release()
const results = await Promise.all([first, second, other])
check('concurrent identical flights call produce once', calls === 1, `${calls}`)
check('every flight shares the result', results.every(value => value === 1))

// A rejected flight is cleared, so the next call retries.
let attempts = 0
const flaky = new SearchMemo<number>({ ttlMs: () => 60_000 })
const boom = flaky.flight('p', 'q', 5, async () => {
  attempts++
  throw new Error('boom')
})
await boom.catch(() => {})
const retry = flaky.flight('p', 'q', 5, async () => {
  attempts++
  return 2
})
check('a failed flight is retried', attempts === 2 && (await retry) === 2)

// -- clear --------------------------------------------------------------------
fly.clear()
check('clear empties the memo', fly.size === 0)

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
