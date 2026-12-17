#!/usr/bin/env bun
/**
 * Self-checks for the session write lease (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-session-lease.ts
 */
import { spawn } from 'child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'fs'
import { hostname, tmpdir } from 'os'
import { join } from 'path'

const sandbox = mkdtempSync(join(tmpdir(), 'fang-session-lease-'))
process.env.FANG_CONFIG_DIR = sandbox

const { claimSessionLease, leaseFilePath, sessionLeaseRefusal } = await import(
  '../src/utils/sessionLease.js'
)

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

try {
  const transcript = join(sandbox, 'projects', 'p', 'session-1.jsonl')
  const leaseFile = leaseFilePath(transcript)
  check('the lease path is stable', leaseFile === leaseFilePath(transcript))
  check(
    'different transcripts get different leases',
    leaseFile !== leaseFilePath(`${transcript}x`),
  )

  // -- same process -------------------------------------------------------
  const first = claimSessionLease(transcript)
  check('a free transcript is claimed', first.ok)
  const again = claimSessionLease(transcript)
  check('claiming again in the same process succeeds', again.ok)
  if (first.ok) first.lease.release()
  check('the lease file is removed on release', !existsSync(leaseFile))
  if (again.ok) again.lease.release()

  // -- foreign holders are never probed ----------------------------------
  function plant(record: Record<string, unknown>): void {
    mkdirSync(join(sandbox, 'session-leases'), { recursive: true })
    writeFileSync(
      leaseFile,
      JSON.stringify({ path: transcript, acquiredAt: 1, ...record }),
    )
  }

  plant({ pid: 2147483647, hostname: 'another-host', acquiredAt: 2 })
  const foreignHost = claimSessionLease(transcript)
  check(
    'a holder on another host is never probed',
    !foreignHost.ok && foreignHost.holder?.hostname === 'another-host',
  )
  rmSync(leaseFile, { force: true })

  plant({ pid: 2147483647, hostname: hostname(), pidns: '424242', acquiredAt: 3 })
  const foreignNamespace = claimSessionLease(transcript)
  check('a holder in a foreign pid namespace is never probed', !foreignNamespace.ok)
  rmSync(leaseFile, { force: true })

  // -- a dead holder is taken over ---------------------------------------
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
  await new Promise<void>(resolve => child.once('exit', () => resolve()))
  plant({ pid: child.pid, hostname: hostname(), acquiredAt: 4 })
  const stale = claimSessionLease(transcript)
  check('a dead holder is taken over', stale.ok)
  if (stale.ok) stale.lease.release()

  // -- an unreadable record is stale -------------------------------------
  mkdirSync(join(sandbox, 'session-leases'), { recursive: true })
  writeFileSync(leaseFile, 'not json')
  const unreadable = claimSessionLease(transcript)
  check('an unreadable record is taken over', unreadable.ok)
  if (unreadable.ok) unreadable.lease.release()

  // -- the refusal message ------------------------------------------------
  const message = sessionLeaseRefusal(
    { pid: 123, hostname: hostname(), path: transcript, acquiredAt: 1 },
    transcript,
  )
  check(
    'the refusal names the process and the path',
    message.includes('pid 123') && message.includes(transcript),
    message,
  )
} finally {
  rmSync(sandbox, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
