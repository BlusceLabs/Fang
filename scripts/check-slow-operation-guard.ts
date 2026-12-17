#!/usr/bin/env bun
/**
 * Self-checks for the slow-operation guard (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-slow-operation-guard.ts
 */
import {
  clearSlowOperationRecords,
  installSlowOperationGuard,
  noteSlowOperation,
  RECORD_MAX,
  recordedSlowOperations,
  SlowOperationError,
  uninstallSlowOperationGuard,
} from '../src/utils/slowOperationGuard.js'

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

const stack = [
  'Error',
  String.raw`    at inner (C:\Fang\src\utils\slowOperations.ts:10:5)`,
  String.raw`    at doWork (C:\Fang\src\widgets\Widget.ts:42:7)`,
  String.raw`    at outer (C:\Fang\src\main.ts:1:1)`,
].join('\n')

// -- off by default ---------------------------------------------------------
noteSlowOperation('JSON.parse', 10, stack)
check('off by default records nothing', recordedSlowOperations().length === 0)

// -- record -----------------------------------------------------------------
installSlowOperationGuard('record')
noteSlowOperation('JSON.parse', 12.5, stack)
const [record] = recordedSlowOperations()
check(
  'record mode collects the entry',
  record?.kind === 'JSON.parse' && record.durationMs === 12.5,
)
check(
  'the site skips guard and wrapper frames',
  record?.site.endsWith('Widget.ts:42') && record.functionName === 'doWork',
  record?.site,
)
check(
  'install is idempotent and returns the mode',
  installSlowOperationGuard('record') === 'record',
)

// -- raise ------------------------------------------------------------------
installSlowOperationGuard('raise')
let raised: unknown
try {
  noteSlowOperation('fs.writeFileSync', 50, stack)
} catch (error) {
  raised = error
}
check(
  'raise mode throws at the call',
  raised instanceof SlowOperationError,
  raised instanceof Error ? raised.message : '',
)
check(
  'an invalid mode changes nothing',
  installSlowOperationGuard('bogus') === 'raise',
)

// -- cap --------------------------------------------------------------------
installSlowOperationGuard('record')
clearSlowOperationRecords()
for (let index = 0; index < RECORD_MAX + 10; index++) {
  noteSlowOperation('op', 1, stack)
}
check('records are capped', recordedSlowOperations().length === RECORD_MAX)

// -- uninstall --------------------------------------------------------------
uninstallSlowOperationGuard()
noteSlowOperation('op', 1, stack)
check('uninstall turns the guard off', recordedSlowOperations().length === 0)

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
