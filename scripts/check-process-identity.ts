#!/usr/bin/env bun
/**
 * Self-checks for PID-namespace-aware holder identity (this checkout has no
 * test framework; scripts/check-*.ts fill that role).
 *
 * The namespace matrix is exercised with injected local identities, since a
 * process cannot move itself between namespaces.
 *
 * Run: bun scripts/check-process-identity.ts
 */
import {
  holderNamespaceToken,
  holderPidCheckable,
  holderProcessIsDead,
  localPidNamespace,
  persistentRecordPidnsCheckable,
  pidNamespaceId,
  recordedPidNamespace,
} from '../src/utils/processIdentity.js'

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
// Token parsing
// ---------------------------------------------------------------------------
check('no stamp parses as null', recordedPidNamespace('pid=12:turn=3') === null)
check('middle stamp parses', recordedPidNamespace('pid=12:pidns=7:turn=3') === '7')
check('leading stamp parses', recordedPidNamespace('pidns=7:pid=12') === '7')
check('trailing stamp parses', recordedPidNamespace('pid=12:pidns=7') === '7')
check('embedded word does not match', recordedPidNamespace('xpidns=7') === null)
check('empty holder parses as null', recordedPidNamespace(undefined) === null)

// ---------------------------------------------------------------------------
// The policy matrix
// ---------------------------------------------------------------------------
const unsupported = { id: null, supported: false }
const failedLookup = { id: null, supported: true }
const local = { id: '7', supported: true }

check(
  'unsupported platform probes an unstamped pid',
  holderPidCheckable('pid=12', unsupported),
)
check(
  'unsupported platform keeps legacy cleanup for unstamped records',
  persistentRecordPidnsCheckable(null, unsupported),
)
check(
  'unsupported platform cannot verify a stamped holder',
  !holderPidCheckable('pid=12:pidns=7', unsupported),
)

check(
  'strict policy defers for an unstamped TTL row',
  !holderPidCheckable('pid=12', failedLookup),
)
check(
  'legacy policy still probes an unstamped persistent record',
  persistentRecordPidnsCheckable(null, failedLookup),
)
check(
  'a failed local lookup makes stamps unverifiable',
  !holderPidCheckable('pid=12:pidns=7', failedLookup),
)

check(
  'matching stamp is checkable',
  holderPidCheckable('pid=12:pidns=7', local),
)
check(
  'foreign stamp is never checkable',
  !holderPidCheckable('pid=12:pidns=8', local),
)
check(
  'strict policy defers for unstamped rows even with a local stamp',
  !holderPidCheckable('pid=12', local),
)
check(
  'legacy policy probes unstamped records even with a local stamp',
  persistentRecordPidnsCheckable(undefined, local),
)

// ---------------------------------------------------------------------------
// Holder probe
// ---------------------------------------------------------------------------
check('a holder without a pid is not dead', !holderProcessIsDead('turn=3'))
check('pid 0 is not dead', !holderProcessIsDead('pid=0'))
check(
  'our own pid is never dead',
  !holderProcessIsDead(`pid=${process.pid}`),
)
check(
  'a foreign stamp is never probed',
  !holderProcessIsDead('pid=999999:pidns=8', local),
)

const child = Bun.spawn([process.execPath, '-e', ''], {
  stdio: ['ignore', 'ignore', 'ignore'],
})
const deadPid = child.pid
await child.exited
check(
  'an exited process is provably dead',
  deadPid > 0 && holderProcessIsDead(`pid=${deadPid}`, unsupported),
  `pid ${deadPid}`,
)
check(
  'the same pid defers under the strict policy',
  !holderProcessIsDead(`pid=${deadPid}`, local),
)

// ---------------------------------------------------------------------------
// Local identity
// ---------------------------------------------------------------------------
const self = localPidNamespace()
check(
  'the local namespace is consistent',
  process.platform === 'linux'
    ? self.supported
    : !self.supported && self.id === null,
  JSON.stringify(self),
)
check(
  'the namespace token is well formed',
  /^(|:pidns=\d+)$/.test(holderNamespaceToken()),
  holderNamespaceToken(),
)
check(
  'the recorded id matches the local namespace',
  pidNamespaceId() === self.id,
)

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
