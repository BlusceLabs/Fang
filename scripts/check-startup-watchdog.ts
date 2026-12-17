#!/usr/bin/env bun
/**
 * Self-checks for the daemon startup watchdog (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-startup-watchdog.ts
 */
import { spawn } from 'child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  DEFAULT_STARTUP_WATCHDOG_TIMEOUT_MS,
  MAX_LEASE_MS,
  MIN_STARTUP_WATCHDOG_TIMEOUT_MS,
  readStartupLease,
  resolveStartupWatchdogConfig,
  startupDeadline,
  watchWorkerStartup,
} from '../src/daemon/startupWatchdog.js'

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
// Env config
// ---------------------------------------------------------------------------
check(
  'the default is enabled at 300s',
  (() => {
    const config = resolveStartupWatchdogConfig({})
    return config.enabled && config.timeoutMs === DEFAULT_STARTUP_WATCHDOG_TIMEOUT_MS
  })(),
)
check(
  '0 disables it',
  !resolveStartupWatchdogConfig({ FANG_STARTUP_WATCHDOG: '0' }).enabled,
)
check(
  'an explicit timeout is used',
  resolveStartupWatchdogConfig({ FANG_STARTUP_WATCHDOG_TIMEOUT_S: '120' })
    .timeoutMs === 120_000,
)
check(
  'a short timeout is floored',
  resolveStartupWatchdogConfig({ FANG_STARTUP_WATCHDOG_TIMEOUT_S: '5' })
    .timeoutMs === MIN_STARTUP_WATCHDOG_TIMEOUT_MS,
)
check(
  'garbage falls back to the default',
  resolveStartupWatchdogConfig({ FANG_STARTUP_WATCHDOG_TIMEOUT_S: 'soon' })
    .timeoutMs === DEFAULT_STARTUP_WATCHDOG_TIMEOUT_MS,
)

// ---------------------------------------------------------------------------
// Deadline
// ---------------------------------------------------------------------------
check('the base deadline is armedAt + timeout', startupDeadline(0, 1000, 5000, null) === 6000)
check('a lease stretches it', startupDeadline(0, 1000, 5000, 10_000) === 10_000)
check('a past lease does not shorten it', startupDeadline(0, 1000, 5000, 2000) === 6000)
check(
  'a lease is capped relative to now',
  startupDeadline(0, 1000, 5000, 10_000_000) === MAX_LEASE_MS,
)

// ---------------------------------------------------------------------------
// Lease file
// ---------------------------------------------------------------------------
const sandbox = mkdtempSync(join(tmpdir(), 'fang-startup-watchdog-'))
const leaseFile = join(sandbox, 'worker.lease')
check('a missing lease reads null', readStartupLease(leaseFile) === null)
writeFileSync(
  leaseFile,
  JSON.stringify({ pid: process.pid, until: 0, phase: 'ready', ready: true, at: 0 }),
)
check('a written lease reads back', readStartupLease(leaseFile)?.ready === true)
writeFileSync(leaseFile, 'not json')
check('a corrupt lease reads null', readStartupLease(leaseFile) === null)

// ---------------------------------------------------------------------------
// Real children
// ---------------------------------------------------------------------------
const sleep = (ms: number): Promise<void> =>
  new Promise(resolve => setTimeout(resolve, ms))
const WATCH_TIMEOUT_MS = 800

async function runChild(script: string, file: string): Promise<{
  expired: string
  exited: boolean
}> {
  const child = spawn(process.execPath, ['-e', script], { stdio: 'ignore' })
  const exited = new Promise<void>(resolve => child.once('exit', () => resolve()))
  let expired = ''
  watchWorkerStartup(child, file, {
    timeoutMs: WATCH_TIMEOUT_MS,
    pollMs: 100,
    onExpire: detail => {
      expired = detail
    },
  })
  await Promise.race([exited, sleep(WATCH_TIMEOUT_MS * 2 + 500)])
  const result = { expired, exited: child.exitCode !== null || child.signalCode !== null }
  child.kill('SIGKILL')
  return result
}

const wedged = await runChild(
  'setInterval(() => {}, 1000)',
  join(sandbox, 'wedged.lease'),
)
check(
  'a worker with no startup progress is killed',
  wedged.expired !== '' && wedged.exited,
  wedged.expired,
)

const readyFile = join(sandbox, 'ready.lease')
const ready = await runChild(
  `require('fs').writeFileSync(${JSON.stringify(readyFile)}, JSON.stringify({ pid: process.pid, until: 0, phase: 'ready', ready: true, at: Date.now() })); setInterval(() => {}, 1000)`,
  readyFile,
)
check(
  'a worker that reports ready survives the deadline',
  ready.expired === '' && !ready.exited,
  ready.expired,
)

rmSync(sandbox, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
