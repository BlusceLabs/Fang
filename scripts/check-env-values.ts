#!/usr/bin/env bun
/**
 * Self-checks for boolean token parsing (this checkout has no test framework;
 * scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-env-values.ts
 */
import {
  FALSY_ENV_STRINGS,
  isEnvDefinedFalsy,
  isEnvTruthy,
  parseBoolToken,
  TRUTHY_ENV_STRINGS,
} from '../src/utils/envUtils.js'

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

// ---------------------------------------------------------------------------
// parseBoolToken: tri-state, so a caller can keep its default
// ---------------------------------------------------------------------------
for (const token of ['1', 'true', 'YES', ' on ', 'True']) {
  check(`"${token}" is true`, parseBoolToken(token) === true)
}
for (const token of ['0', 'false', 'No', ' off ', 'FALSE']) {
  check(`"${token}" is false`, parseBoolToken(token) === false)
}
for (const token of ['', 'maybe', '2', 'enabled', 'y']) {
  check(`"${token}" is unrecognized`, parseBoolToken(token) === null)
}

// The default-preserving idiom the tri-state exists for.
const keepDefault = (raw: string, fallback: boolean): boolean =>
  parseBoolToken(raw) ?? fallback
check('an unknown token keeps a true default', keepDefault('maybe', true) === true)
check('an unknown token keeps a false default', keepDefault('maybe', false) === false)
check('a known token overrides the default', keepDefault('off', true) === false)

// ---------------------------------------------------------------------------
// The two boolean helpers stay a partition over recognized tokens
// ---------------------------------------------------------------------------
check(
  'no token is both truthy and falsy',
  [...TRUTHY_ENV_STRINGS].every(token => !FALSY_ENV_STRINGS.has(token)),
)
check('true is truthy, not defined-falsy', isEnvTruthy('true') && !isEnvDefinedFalsy('true'))
check('false is defined-falsy, not truthy', !isEnvTruthy('false') && isEnvDefinedFalsy('false'))
check(
  'an unknown token is neither (callers keep their default)',
  !isEnvTruthy('maybe') && !isEnvDefinedFalsy('maybe'),
)
check('undefined is neither', !isEnvTruthy(undefined) && !isEnvDefinedFalsy(undefined))
check('booleans pass through', isEnvTruthy(true) && isEnvDefinedFalsy(false))

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
