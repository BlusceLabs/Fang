#!/usr/bin/env bun
/**
 * Self-checks for Markdown/HTML content negotiation (this checkout has no
 * test framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-content-negotiation.ts
 */
import { prefersMarkdown } from '../src/utils/contentNegotiation.js'

let failures = 0
function check(name: string, condition: boolean): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}`)
  }
}

check('no header prefers HTML', !prefersMarkdown(null) && !prefersMarkdown(undefined) && !prefersMarkdown(''))
check('explicit HTML', !prefersMarkdown('text/html'))
check('explicit Markdown', prefersMarkdown('text/markdown'))
check('Markdown ranked first', prefersMarkdown('text/markdown, text/html;q=0.9'))
check('HTML ranked first', !prefersMarkdown('text/html, text/markdown;q=0.9'))
check('a tie goes to HTML', !prefersMarkdown('text/markdown, text/html'))
check('a family range ties', !prefersMarkdown('text/*'))
check('a catch-all ties', !prefersMarkdown('*/*'))
check('q=0 disables Markdown', !prefersMarkdown('text/markdown;q=0, text/html'))
check('lower quality loses', !prefersMarkdown('text/markdown;q=0.5, text/html;q=0.6'))
check('matching is case-insensitive', prefersMarkdown('TEXT/MARKDOWN'))
check('other types do not interfere', prefersMarkdown('application/json, text/markdown;q=0.8, text/html;q=0.7'))
check('whitespace is tolerated', prefersMarkdown(' text/markdown;q=0.9 , text/html;q=0.5 '))
check(
  'the most specific range wins',
  !prefersMarkdown('text/markdown;q=0.9, text/*;q=0.95'),
)
check('a malformed q falls back to 1', prefersMarkdown('text/markdown;q=abc, text/html;q=0.5'))
check('q is clamped to 1', prefersMarkdown('text/markdown;q=5, text/html;q=0.5'))

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
