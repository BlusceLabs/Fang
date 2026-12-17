#!/usr/bin/env bun
/**
 * Self-checks for log redaction (this checkout has no test framework;
 * scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-log-redaction.ts
 */
import { redactLogText, setLogRedactor } from '../src/utils/logRedaction.js'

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

check(
  'passes text through before registration',
  redactLogText('a secret') === 'a secret',
)

setLogRedactor(text => text.replaceAll('sk-secret', '[REDACTED]'))
check(
  'uses the registered redactor',
  redactLogText('key sk-secret here') === 'key [REDACTED] here',
  redactLogText('key sk-secret here'),
)

setLogRedactor(() => {
  throw new Error('boom')
})
check(
  'a failing redactor never costs the log line',
  redactLogText('still here') === 'still here',
)

setLogRedactor(null)
check('clearing restores pass-through', redactLogText('plain') === 'plain')

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
