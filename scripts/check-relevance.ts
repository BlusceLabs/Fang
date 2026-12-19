#!/usr/bin/env bun
/**
 * Self-checks for web search relevance ranking (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-relevance.ts
 */
import { queryTerms, rankByRelevance } from '../src/services/websearch/relevance.js'

let failures = 0
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

const urls = (results: { url: string }[]) => results.map(result => result.url).join(' ')

check(
  'queryTerms drops stopwords and duplicates',
  queryTerms('how to use the Bun runtime').join(',') === 'use,bun,runtime',
  queryTerms('how to use the Bun runtime').join(','),
)
check('a stopword-only query has no terms', queryTerms('the and of').length === 0)

const pool = [
  { url: 'https://a.example/rust', title: 'Rust compiler' },
  { url: 'https://b.example/ts', title: 'TypeScript compiler internals' },
  { url: 'https://c.example/ts', title: 'TypeScript handbook' },
  { url: 'https://d.example/cooking', title: 'Sourdough recipes' },
]
const ranked = rankByRelevance('typescript compiler', pool)
check('an unrelated result is dropped', ranked.length === 3)
check('the result covering both terms ranks first', ranked[0]?.url === 'https://b.example/ts', urls(ranked))
check(
  'the remaining order is stable between runs',
  urls(rankByRelevance('typescript compiler', pool)) === urls(ranked),
)

const titleVsContent = rankByRelevance('compiler', [
  { url: 'https://x.example/1', content: 'a compiler in the text' },
  { url: 'https://x.example/2', title: 'compiler' },
])
check('a title hit outranks a content hit', titleVsContent[0]?.url === 'https://x.example/2')

const urlOnly = rankByRelevance('zzz-unique', [
  { url: 'https://docs.example/zzz-unique', title: 'Docs' },
  { url: 'https://other.example/page', title: 'Other' },
])
check('a URL-only match is kept', urlOnly.length === 1 && urlOnly[0]?.url === 'https://docs.example/zzz-unique')

const coverage = rankByRelevance('typescript compiler', [
  // Matches one term very strongly...
  { url: 'https://one.example', title: 'compiler compiler compiler' },
  // ...while this matches both, more weakly.
  { url: 'https://two.example', content: 'typescript and compiler' },
])
check('coverage beats a strong single term', coverage[0]?.url === 'https://two.example', urls(coverage))

const unchanged = pool
check('an empty query returns everything unchanged', rankByRelevance('the', unchanged) === unchanged)

const ties = rankByRelevance('kernel', [
  { url: 'https://b.example/docs', title: 'kernel' },
  { url: 'https://a.example/k', title: 'kernel' },
])
check('equal matches break on URL length, then name', ties[0]?.url === 'https://a.example/k', urls(ties))

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
