import { existsSync, readFileSync, rmSync } from 'fs'
import { join } from 'path'
import {
  applySelfUpdate,
  resetSelfUpdateState,
} from '../src/services/selfUpdate/index.js'

Object.assign(globalThis, { MACRO: { VERSION: 'test' } })

// Unique per process: two checks running in the same checkout (parallel
// sessions, a push hook next to an editor) must not see each other's probe.
const probe = `src/utils/self-update-probe-${process.pid}.ts`
const probePath = join(process.cwd(), probe)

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
  const created = await applySelfUpdate({
    path: probe,
    reason: 'check: create a missing module',
    content: 'export const probe = 1\n',
  })
  check(
    'creates a missing module after typechecking',
    created.ok && created.status === 'created' && existsSync(probePath),
    created.ok ? `${created.typecheckMs}ms` : created.detail.slice(0, 120),
  )

  const updated = await applySelfUpdate({
    path: probe,
    reason: 'check: learn a new constant',
    oldString: 'export const probe = 1',
    newString: 'export const probe: number = 1',
  })
  check(
    'applies an edit and keeps a backup',
    updated.ok &&
      updated.status === 'updated' &&
      updated.backupPath !== undefined &&
      existsSync(updated.backupPath),
    updated.ok ? updated.backupPath : updated.detail.slice(0, 120),
  )

  const before = readFileSync(probePath, 'utf8')
  const broken = await applySelfUpdate({
    path: probe,
    reason: 'check: introduce a type error',
    content: 'export const probe: number = "nope"\n',
  })
  check(
    'rolls back a change that breaks typecheck',
    !broken.ok &&
      broken.status === 'rolled-back' &&
      readFileSync(probePath, 'utf8') === before,
    broken.ok ? 'unexpectedly applied' : broken.detail.slice(0, 100),
  )

  const protectedPath = await applySelfUpdate({
    path: 'tsconfig.json',
    reason: 'check: protected file',
    content: '{}\n',
  })
  check(
    'rejects protected files',
    !protectedPath.ok && protectedPath.status === 'rejected',
    protectedPath.ok ? 'applied' : protectedPath.detail,
  )

  const escape = await applySelfUpdate({
    path: '../outside.ts',
    reason: 'check: path escape',
    content: 'export const x = 1\n',
  })
  check(
    'rejects paths outside the repo',
    !escape.ok && escape.status === 'rejected',
    escape.ok ? 'applied' : escape.detail,
  )

  const suppression = await applySelfUpdate({
    path: probe,
    reason: 'check: suppression',
    content: '// @ts-ignore\nexport const probe = 2\n',
  })
  check(
    'rejects type-checking suppressions',
    !suppression.ok && suppression.status === 'rejected',
    suppression.ok ? 'applied' : suppression.detail,
  )

  const ambiguous = await applySelfUpdate({
    path: probe,
    reason: 'check: ambiguous edit',
    oldString: 'e',
    newString: 'E',
  })
  check(
    'rejects an ambiguous oldString',
    !ambiguous.ok && ambiguous.status === 'rejected',
    ambiguous.ok ? 'applied' : ambiguous.detail,
  )
} finally {
  rmSync(probePath, { force: true })
  resetSelfUpdateState()
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
