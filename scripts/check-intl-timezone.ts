#!/usr/bin/env bun
/**
 * Self-checks for timezone resolution (this checkout has no test framework;
 * scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-intl-timezone.ts
 */
import { getLocalMonthYear } from '../src/constants/common.js'
import {
  getTimeZone,
  isValidTimeZone,
  resetTimeZoneCache,
} from '../src/utils/intl.js'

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

const original = process.env.FANG_TIMEZONE
const originalDate = process.env.FANG_OVERRIDE_DATE
const osZone = Intl.DateTimeFormat().resolvedOptions().timeZone

try {
  delete process.env.FANG_TIMEZONE
  resetTimeZoneCache()
  check('unset falls back to the OS zone', getTimeZone() === osZone, osZone)

  process.env.FANG_TIMEZONE = 'UTC'
  check('a configured zone is used', getTimeZone() === 'UTC', getTimeZone())

  process.env.FANG_TIMEZONE = '  Asia/Tokyo  '
  check('the value is trimmed', getTimeZone() === 'Asia/Tokyo', getTimeZone())

  process.env.FANG_TIMEZONE = 'Not/AZone'
  check(
    'an invalid zone falls back to the OS zone',
    getTimeZone() === osZone,
    getTimeZone(),
  )

  process.env.FANG_TIMEZONE = 'UTC'
  check('the cache follows the source value', getTimeZone() === 'UTC')
  resetTimeZoneCache()
  check('reset re-resolves', getTimeZone() === 'UTC')

  check(
    'valid zone names are accepted',
    isValidTimeZone('UTC') && isValidTimeZone('Asia/Tokyo'),
  )
  check(
    'invalid zone names are rejected',
    !isValidTimeZone('Not/AZone') && !isValidTimeZone(''),
  )

  // The configured zone reaches formatting: 00:30Z is still December in LA.
  process.env.FANG_OVERRIDE_DATE = '2026-01-01T00:30:00Z'
  process.env.FANG_TIMEZONE = 'UTC'
  check('formatting uses the configured zone', getLocalMonthYear() === 'January 2026', getLocalMonthYear())
  process.env.FANG_TIMEZONE = 'America/Los_Angeles'
  check(
    'formatting follows the zone across a date boundary',
    getLocalMonthYear() === 'December 2025',
    getLocalMonthYear(),
  )
} finally {
  if (original === undefined) delete process.env.FANG_TIMEZONE
  else process.env.FANG_TIMEZONE = original
  if (originalDate === undefined) delete process.env.FANG_OVERRIDE_DATE
  else process.env.FANG_OVERRIDE_DATE = originalDate
  resetTimeZoneCache()
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
