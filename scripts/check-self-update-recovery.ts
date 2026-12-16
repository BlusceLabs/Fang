#!/usr/bin/env bun
/**
 * Self-checks for interrupted self-update recovery (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Sandboxes the Fang home in a temp dir, plants the journal a killed update
 * would leave, and verifies recovery restores an edited file, removes a
 * created one, and leaves a live process's journal alone.
 *
 * Run: bun scripts/check-self-update-recovery.ts
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { hostname, tmpdir } from 'os'
import { join } from 'path'

const sandbox = mkdtempSync(join(tmpdir(), 'fang-self-update-'))
process.env.FANG_CONFIG_DIR = sandbox
Object.assign(globalThis, { MACRO: { VERSION: 'test' } })

const { recoverInterruptedSelfUpdate } = await import(
  '../src/services/selfUpdate/index.js'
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

const stateDir = join(sandbox, 'self-update')
const journalPath = join(stateDir, 'inflight.json')
const target = join(sandbox, 'probe.ts')

function plantJournal(update: Record<string, unknown>): void {
  mkdirSync(stateDir, { recursive: true })
  writeFileSync(
    journalPath,
    JSON.stringify({
      timestamp: new Date().toISOString(),
      hostname: hostname(),
      path: 'probe.ts',
      absolute: target,
      ...update,
    }),
  )
}

try {
  // A killed update that had already rewritten an existing file.
  writeFileSync(target, 'half-written')
  plantJournal({ pid: -1, existed: true, previousContent: 'original' })
  const restored = await recoverInterruptedSelfUpdate()
  check(
    'restores an interrupted update',
    restored.recovered && readFileSync(target, 'utf8') === 'original',
    restored.recovered ? (restored.path ?? '') : (restored.detail ?? ''),
  )
  check('clears the journal', !existsSync(journalPath))

  // A killed update that had created a new file.
  writeFileSync(target, 'created by update')
  plantJournal({ pid: -1, existed: false })
  const removed = await recoverInterruptedSelfUpdate()
  check(
    'removes a file the update created',
    removed.recovered && !existsSync(target),
  )

  // A journal owned by a live process must be left alone.
  writeFileSync(target, 'still being written')
  plantJournal({ pid: process.pid, existed: true, previousContent: 'original' })
  const skipped = await recoverInterruptedSelfUpdate()
  check(
    'leaves a live update alone',
    !skipped.recovered &&
      existsSync(journalPath) &&
      readFileSync(target, 'utf8') === 'still being written',
    skipped.detail ?? '',
  )

  // No journal at all.
  rmSync(journalPath, { force: true })
  const none = await recoverInterruptedSelfUpdate()
  check('no journal is a no-op', !none.recovered)
} finally {
  rmSync(sandbox, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
