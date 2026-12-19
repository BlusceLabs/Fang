#!/usr/bin/env bun
/**
 * Self-checks for the web-content truncate-and-store pipeline (this checkout
 * has no test framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-web-content.ts
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const sandbox = mkdtempSync(join(tmpdir(), 'fang-web-content-'))
process.env.FANG_CONFIG_DIR = sandbox

const {
  binaryPayloadKind,
  clampCharLimit,
  clampOrDefault,
  convertBase64ImagesToPlaceholders,
  DEFAULT_EXTRACT_CHAR_LIMIT,
  MAX_STORED_TEXT_CHARS,
  prepareWebContent,
  storeFullText,
} = await import('../src/tools/WebFetchTool/webContent.js')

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

try {
  // -- budget clamping -----------------------------------------------------
  check('the floor is 2k', clampCharLimit(1) === 2_000)
  check('the ceiling is 500k', clampCharLimit(10_000_000) === 500_000)
  check('a valid value passes', clampCharLimit(30_000) === 30_000)
  check('missing uses the default', clampOrDefault(undefined) === DEFAULT_EXTRACT_CHAR_LIMIT)
  check('garbage uses the default', clampOrDefault('lots') === DEFAULT_EXTRACT_CHAR_LIMIT)

  // -- base64 placeholders -------------------------------------------------
  const blob = 'data:image/png;base64,iVBORw0KGgo='
  check(
    'a markdown image keeps its alt',
    convertBase64ImagesToPlaceholders(`before ![diagram](${blob}) after`) ===
      'before [IMAGE: diagram] after',
  )
  check(
    'a markdown image without alt',
    convertBase64ImagesToPlaceholders(`![ ](${blob})`) === '[IMAGE]',
  )
  check(
    'a parenthesised blob',
    convertBase64ImagesToPlaceholders(`see (${blob})`) === 'see [IMAGE]',
  )
  check(
    'a bare blob',
    convertBase64ImagesToPlaceholders(`x ${blob} y`) === 'x [IMAGE] y',
  )
  check(
    'a real http image link is kept',
    convertBase64ImagesToPlaceholders('![cat](https://example.com/cat.png)') ===
      '![cat](https://example.com/cat.png)',
  )

  // -- whole pages ---------------------------------------------------------
  const small = prepareWebContent('short page', 'https://example.com/', 10_000, () => null)
  check('a small page is whole', !small.truncated && small.text === 'short page')

  // -- truncation -----------------------------------------------------------
  const lines = Array.from({ length: 500 }, (_, index) => `line ${index} ${'x'.repeat(20)}`)
  const big = lines.join('\n')
  const stored: Array<{ url: string; content: string }> = []
  const result = prepareWebContent(big, 'https://example.com/big', 4_000, (url, content) => {
    stored.push({ url, content })
    return '/cache/web/example.com-abc123.md'
  })
  check('a big page is truncated', result.truncated)
  check('the full page was offered to the store', stored[0]?.content === big)
  check('the head is kept', result.text.startsWith('line 0'))
  check('the tail is kept', result.text.includes('line 499'))
  check('the middle is omitted', !result.text.includes('line 250 '))
  check(
    'the footer says how much is shown',
    /Showing [\d,]+ chars \(head\) \+ [\d,]+ chars \(tail\) of [\d,]+ total/.test(result.text),
  )
  check(
    'the footer names the stored path and the Read call',
    result.text.includes('Full text saved to: /cache/web/example.com-abc123.md') &&
      /Read file_path="\/cache\/web\/example\.com-abc123\.md" offset=\d+ limit=200/.test(result.text),
  )
  check(
    'the model text stays near the budget',
    result.text.length <= 4_000 + 1_000,
    String(result.text.length),
  )

  // Cuts land on line boundaries: every kept head line is complete.
  const head = result.text.split('\n\n[... middle omitted')[0]!
  check(
    'the head ends on a complete line',
    head.split('\n').every(line => line === '' || /^line \d+ x+$/.test(line)),
  )

  // -- determinism ----------------------------------------------------------
  const again = prepareWebContent(big, 'https://example.com/big', 4_000, () => '/x.md')
  const firstRun = prepareWebContent(big, 'https://example.com/big', 4_000, () => '/x.md')
  check('the output is deterministic', again.text === firstRun.text)

  // -- a failed store still returns the window -----------------------------
  const unstored = prepareWebContent(big, 'https://example.com/big', 4_000, () => null)
  check('a failed store is explained', unstored.text.includes('could not be stored'))
  check('a failed store still truncates', unstored.truncated && !unstored.text.includes('line 250 '))

  // -- the real store --------------------------------------------------------
  const storedPath = storeFullText('https://example.com/real', 'the complete page')
  check('the real store writes a file', storedPath !== null && existsSync(storedPath))
  check(
    'the stored file has the full text',
    storedPath !== null && readFileSync(storedPath, 'utf8') === 'the complete page',
  )
  check(
    'the same URL stores to the same path',
    storeFullText('https://example.com/real', 'replaced') === storedPath &&
      readFileSync(storedPath!, 'utf8') === 'replaced',
  )
  const oversized = storeFullText('https://example.com/huge', 'y'.repeat(MAX_STORED_TEXT_CHARS + 10))
  check(
    'an oversized page is capped',
    oversized !== null &&
      readFileSync(oversized, 'utf8').length < MAX_STORED_TEXT_CHARS + 500,
  )

  // -- binary payloads -------------------------------------------------------
  check('plain text is not binary', binaryPayloadKind('line 1\nline 2') === null)
  check('HTML is not binary', binaryPayloadKind('<!doctype html><p>hi') === null)
  check('PDF is not treated as binary', binaryPayloadKind('%PDF-1.7\n...') === null)
  check('a SQLite file is detected', binaryPayloadKind('SQLite format 3\u0000rest') === 'SQLite')
  check('a zip is detected', binaryPayloadKind('PK\u0003\u0004rest') === 'ZIP')
  check('a gzip file is detected', binaryPayloadKind('\u001f\u008brest') === 'gzip')
  check('an ELF file is detected', binaryPayloadKind('\u007fELFrest') === 'ELF')
  check('a PNG is detected', binaryPayloadKind('\u0089PNG\r\n') === 'PNG')
  check('NULs are ignored when matching', binaryPayloadKind('P\u0000K\u0000\u0003\u0004') === 'ZIP')
} finally {
  rmSync(sandbox, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
