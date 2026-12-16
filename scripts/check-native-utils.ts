#!/usr/bin/env bun
/**
 * Parity checks for the native text helpers (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Compares the Rust implementation loaded through Bun FFI against the
 * TypeScript fallback on tricky ANSI/Unicode input. Skips cleanly when the
 * native library has not been built (CI has no Rust toolchain).
 *
 * Run: bun scripts/check-native-utils.ts
 */
import stripAnsi from 'strip-ansi'
import {
  isNativeAvailable,
  NATIVE_STRIP_MIN_CHARS,
  stripAnsiCodes,
} from '../src/services/rust/fangUtils.js'

let failures = 0
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? `\n       ${detail}` : ''}`)
  }
}

if (!isNativeAvailable()) {
  console.log('SKIP native helper not built (run scripts/build-rust.sh)')
  process.exit(0)
}

function firstDiff(expected: string, actual: string): string {
  const limit = Math.min(expected.length, actual.length)
  let index = 0
  while (index < limit && expected[index] === actual[index]) index++
  const window = (value: string) =>
    JSON.stringify(value.slice(Math.max(0, index - 20), index + 20))
  return `at ${index}: expected ${window(expected)} got ${window(actual)}`
}

const units: Array<[string, string]> = [
  ['sgr colors', '\x1b[31mred\x1b[0m \x1b[1;4mbold\x1b[22;24m'],
  ['256/truecolor', '\x1b[38;5;196mx\x1b[0m\x1b[38;2;255;0;0my\x1b[0m'],
  ['osc hyperlink', '\x1b]8;;https://example.com\x07link\x1b]8;;\x07'],
  ['osc title', '\x1b]0;title\x07text'],
  ['dcs', '\x1bP1;2|payload\x1b\\'],
  ['apc kitty', '\x1b_Ga=T,f=100;payload\x1b\\'],
  ['charset', '\x1b(B'],
  ['c1 csi', '\x9b31m'],
  ['cjk + combining', '世界 e\u0301 café'],
  ['crlf and tabs', 'a\r\nb\tc\r\n'],
  ['emoji', '👨‍👩‍👧 🎉 ⚠️'],
]

for (const [name, unit] of units) {
  // Pad past the native threshold so the FFI path is the one under test.
  const text = unit.repeat(
    Math.ceil((NATIVE_STRIP_MIN_CHARS + 1) / unit.length),
  )
  const expected = stripAnsi(text)
  const actual = stripAnsiCodes(text)
  check(`strip parity: ${name}`, actual === expected, firstDiff(expected, actual))
}

const short = 'a\x1b[31mb\x1b[0m'
check('short input matches the js fallback', stripAnsiCodes(short) === stripAnsi(short))

console.log(failures > 0 ? `\n${failures} check(s) failed` : '\nall checks passed')
if (failures > 0) process.exit(1)
