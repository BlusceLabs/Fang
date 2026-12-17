#!/usr/bin/env bun
/**
 * Self-checks for process hardening (this checkout has no test framework;
 * scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-process-hardening.ts
 */
import { disableCwdExecutableSearch } from '../src/utils/processHardening.js'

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

const original = process.env.NoDefaultCurrentDirectoryInExePath
try {
  delete process.env.NoDefaultCurrentDirectoryInExePath
  const applied = disableCwdExecutableSearch()
  if (process.platform === 'win32') {
    check('applied on Windows', applied)
    check(
      'the cwd executable search is disabled',
      process.env.NoDefaultCurrentDirectoryInExePath === '1',
      process.env.NoDefaultCurrentDirectoryInExePath,
    )
  } else {
    check('not applied off Windows', !applied)
    check(
      'the environment is untouched off Windows',
      process.env.NoDefaultCurrentDirectoryInExePath === undefined,
    )
  }

  // Idempotent, and an explicit operator value is never overwritten.
  process.env.NoDefaultCurrentDirectoryInExePath = 'keep-me'
  disableCwdExecutableSearch()
  check(
    'an explicit value is preserved',
    process.env.NoDefaultCurrentDirectoryInExePath === 'keep-me',
    process.env.NoDefaultCurrentDirectoryInExePath,
  )
} finally {
  if (original === undefined) {
    delete process.env.NoDefaultCurrentDirectoryInExePath
  } else {
    process.env.NoDefaultCurrentDirectoryInExePath = original
  }
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
