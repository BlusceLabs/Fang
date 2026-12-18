#!/usr/bin/env bun
/**
 * Self-checks for Unicode sanitization (this checkout has no test framework;
 * scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-unicode-sanitization.ts
 */
import {
  partiallySanitizeUnicode,
  recursivelySanitizeUnicode,
  stripUnicodeTags,
} from '../src/utils/sanitization.js'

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

// A TR51 emoji tag sequence: black flag + tag letters + CANCEL TAG.
const SCOTLAND_FLAG =
  '\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}'
// Invisible "hi" smuggled as tag chars.
const SMUGGLED = '\u{E0068}\u{E0069}'

check(
  'plain text passes through unchanged',
  partiallySanitizeUnicode('hello world') === 'hello world',
)
check(
  'smuggled tag chars are removed',
  partiallySanitizeUnicode(`a${SMUGGLED}b`) === 'ab',
  JSON.stringify(partiallySanitizeUnicode(`a${SMUGGLED}b`)),
)
check(
  'a valid emoji tag sequence is preserved',
  partiallySanitizeUnicode(SCOTLAND_FLAG) === SCOTLAND_FLAG,
  JSON.stringify(partiallySanitizeUnicode(SCOTLAND_FLAG)),
)
check(
  'a tag sequence without its terminator is removed',
  partiallySanitizeUnicode('\u{1F3F4}\u{E0067}\u{E0062}') === '\u{1F3F4}',
)
check(
  'bidi controls are removed',
  partiallySanitizeUnicode('a\u202Eb\u2066c') === 'abc',
)
check(
  'zero-width characters are removed',
  partiallySanitizeUnicode('a\u200Bb\u200Dc') === 'abc',
)

// stripUnicodeTags: the targeted rule, nothing else.
check('strip keeps ordinary text', stripUnicodeTags('café 世界') === 'café 世界')
check('strip removes smuggled tags', stripUnicodeTags(`x${SMUGGLED}y`) === 'xy')
check('strip keeps emoji tag flags', stripUnicodeTags(SCOTLAND_FLAG) === SCOTLAND_FLAG)
check(
  'strip leaves other invisible chars for the broader sanitizer',
  stripUnicodeTags('a\u200Bb') === 'a\u200Bb',
)

// Nested server payloads.
const nested = recursivelySanitizeUnicode({
  [`key${SMUGGLED}`]: [`value${SMUGGLED}`, { deep: `d${SMUGGLED}` }],
} as Record<string, unknown>)
check(
  'nested strings and keys are sanitized',
  JSON.stringify(nested) === JSON.stringify({ key: ['value', { deep: 'd' }] }),
  JSON.stringify(nested),
)

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
