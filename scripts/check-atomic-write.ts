#!/usr/bin/env bun
/**
 * Self-checks for atomic writes (this checkout has no test framework;
 * scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-atomic-write.ts
 */
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  atomicWriteJson,
  atomicWriteText,
  existingMode,
  readJsonOrEmpty,
} from '../src/utils/atomicWrite.js'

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
function throws(fn: () => unknown): boolean {
  try {
    fn()
    return false
  } catch {
    return true
  }
}

const sandbox = mkdtempSync(join(tmpdir(), 'fang-atomic-'))
try {
  // -- write ------------------------------------------------------------------
  const file = join(sandbox, 'state.json')
  atomicWriteText(file, 'one')
  check('creates the file', readFileSync(file, 'utf8') === 'one')
  atomicWriteText(file, 'two')
  check('replaces the file', readFileSync(file, 'utf8') === 'two')
  check(
    'leaves no temp files behind',
    readdirSync(sandbox).filter(name => name !== 'state.json').length === 0,
    readdirSync(sandbox).join(','),
  )

  // -- mode preservation ----------------------------------------------------
  if (process.platform !== 'win32') {
    const { chmodSync } = await import('fs')
    chmodSync(file, 0o640)
    atomicWriteText(file, 'three')
    check(
      'an existing mode is preserved',
      (statSync(file).mode & 0o777) === 0o640,
      (statSync(file).mode & 0o777).toString(8),
    )
    atomicWriteText(file, 'four', { mode: 0o600 })
    check(
      'an explicit mode wins',
      (statSync(file).mode & 0o777) === 0o600,
      (statSync(file).mode & 0o777).toString(8),
    )
  }
  check('existingMode reports a mode', existingMode(file) !== null)
  check('existingMode is null when missing', existingMode(join(sandbox, 'nope')) === null)

  // -- a failed write leaves the target untouched --------------------------
  const missingDir = join(sandbox, 'missing', 'file.txt')
  check('a missing directory throws', throws(() => atomicWriteText(missingDir, 'x')))
  check(
    'the failed target was not created',
    !readdirSync(sandbox).includes('missing'),
  )

  // -- json ---------------------------------------------------------------------
  const jsonFile = join(sandbox, 'data.json')
  atomicWriteJson(jsonFile, { a: 1 })
  check(
    'json round-trips',
    JSON.stringify(readJsonOrEmpty(jsonFile)) === JSON.stringify({ a: 1 }),
  )
  check('a missing json file reads as {}', Object.keys(readJsonOrEmpty(join(sandbox, 'none.json'))).length === 0)
  writeFileSync(jsonFile, '\uFEFF{"bom": true}')
  check('a BOM is tolerated', readJsonOrEmpty(jsonFile).bom === true)
  writeFileSync(jsonFile, '[1, 2]')
  check('a non-object reads as {}', Object.keys(readJsonOrEmpty(jsonFile)).length === 0)
  writeFileSync(jsonFile, 'not json')
  check('malformed json reads as {}', Object.keys(readJsonOrEmpty(jsonFile)).length === 0)

  // -- directory sync never fails -------------------------------------------
  const { fsyncDirectory } = await import('../src/utils/atomicWrite.js')
  fsyncDirectory(sandbox)
  fsyncDirectory(join(sandbox, 'does-not-exist'))
  check('fsyncDirectory tolerates a missing dir', true)

  // -- a contended rename is retried (Windows: a reader holds the target open) --
  // The child signals on stdout once the handle is open, so the test never
  // races its own setup.
  async function holdOpen(path: string, holdMs: number): Promise<ReturnType<typeof Bun.spawn>> {
    const child = Bun.spawn(
      [
        process.execPath,
        '-e',
        `const fs = require('fs'); const fd = fs.openSync(${JSON.stringify(path)}, 'r');` +
          `process.stdout.write('held\\n');` +
          `setTimeout(() => { fs.closeSync(fd) }, ${holdMs})`,
      ],
      { stdout: 'pipe', stderr: 'ignore' },
    )
    const reader = child.stdout.getReader()
    let seen = ''
    while (!seen.includes('held')) {
      const { value, done } = await reader.read()
      if (done) break
      seen += new TextDecoder().decode(value)
    }
    return child
  }

  const contended = join(sandbox, 'contended.json')
  writeFileSync(contended, 'old')
  const holder = await holdOpen(contended, 150)
  let contendedError: unknown
  try {
    atomicWriteText(contended, 'new')
  } catch (error) {
    contendedError = error
  }
  await holder.exited
  if (process.platform === 'win32') {
    check('a briefly held target is still written', contendedError === undefined, String(contendedError))
    check('the new content won', readFileSync(contended, 'utf8') === 'new')
  } else {
    check('POSIX renames over an open file directly', contendedError === undefined && readFileSync(contended, 'utf8') === 'new')
  }

  // -- a permanently held target still fails with the original error --------
  const held = join(sandbox, 'held.json')
  writeFileSync(held, 'old')
  const keeper = await holdOpen(held, 5_000)
  const heldError = throws(() => atomicWriteText(held, 'new', { retryBudgetMs: 100 }))
  keeper.kill()
  await keeper.exited
  if (process.platform === 'win32') {
    check('a permanently held target fails with the original error', heldError)
    check('the old content survives', readFileSync(held, 'utf8') === 'old')
  } else {
    check('POSIX does not need the retry', !heldError)
  }
} finally {
  rmSync(sandbox, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
