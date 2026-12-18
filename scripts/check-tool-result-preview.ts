#!/usr/bin/env bun
/**
 * Self-checks for the persisted tool-result preview (this checkout has no
 * test framework; scripts/check-*.ts fill that role).
 *
 * The preview must keep both ends of a long output: the head for context and
 * the tail, where errors usually are, with an accurate omission marker.
 *
 * Run: bun scripts/check-tool-result-preview.ts
 */
import {
  buildLargeToolResultMessage,
  generatePreview,
} from '../src/utils/toolResultStorage.js'

let failures = 0
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

// --- short content is passed through ---------------------------------------
const short = 'one\ntwo'
const shortResult = generatePreview(short, 2000)
check('short content is unchanged', shortResult.preview === short)
check('short content reports no omission', shortResult.hasMore === false)

// --- long content keeps head and tail --------------------------------------
const lines = Array.from({ length: 800 }, (_, i) => `line ${i} padding padding`)
const long = lines.join('\n')
const maxBytes = 2000
const { preview, hasMore } = generatePreview(long, maxBytes)

check('long content reports more', hasMore === true)
check('preview keeps the head', preview.startsWith('line 0'))
check('preview keeps the tail', preview.endsWith('line 799 padding padding'))
check('preview has one omission marker', (preview.match(/characters omitted/g) ?? []).length === 1)

const marker = preview.match(/\n\.\.\. \[(\d+) characters omitted\] \.\.\.\n/)
const omitted = marker ? Number(marker[1]) : -1
const head = marker ? preview.slice(0, marker.index) : ''
const tail = marker ? preview.slice(marker.index! + marker[0].length) : ''
check(
  'omitted count is exact',
  omitted === long.length - head.length - tail.length,
  `${omitted} vs ${long.length - head.length - tail.length}`,
)
check(
  'preview stays near the size budget',
  preview.length <= maxBytes + 80,
  String(preview.length),
)

// --- line boundaries --------------------------------------------------------
check('head ends on a line boundary', !head.endsWith('\n') && long.slice(0, head.length + 1).endsWith('\n'))
check('tail starts after a newline', tail.startsWith('line ') && long.lastIndexOf(tail) > 0)

// CRLF content must not leave a stray carriage return at the head cut.
const crlf = lines.join('\r\n')
const crlfPreview = generatePreview(crlf, maxBytes).preview
check('CRLF head does not end with a carriage return', !crlfPreview.split('\n... [')[0]!.endsWith('\r'))

// --- message template -------------------------------------------------------
const message = buildLargeToolResultMessage({
  filepath: '/tmp/tool-result.txt',
  originalSize: long.length,
  preview,
  hasMore: true,
})
check('message carries the preview', message.includes(preview))
check(
  'message does not add a second omission marker',
  (message.match(/characters omitted/g) ?? []).length === 1,
)

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
