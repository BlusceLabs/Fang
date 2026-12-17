#!/usr/bin/env bun
/**
 * Self-checks for self-update backup retention (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-self-update-backups.ts
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const sandbox = mkdtempSync(join(tmpdir(), 'fang-self-update-backups-'))
process.env.FANG_CONFIG_DIR = sandbox
process.env.NODE_ENV = 'test'
Object.assign(globalThis, { MACRO: { VERSION: 'test' } })

const { cleanupOldSelfUpdateBackups } = await import('../src/utils/cleanup.js')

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

const backups = join(sandbox, 'self-update', 'backups')

function seed(count: number): void {
  rmSync(backups, { recursive: true, force: true })
  for (let index = 0; index < count; index++) {
    const dir = join(backups, String(1_700_000_000_000 + index))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'kept.ts'), 'export const kept = 1\n')
  }
}

const count = (): number => readdirSync(backups).length

const original = process.env.FANG_SELF_UPDATE_BACKUP_KEEP
try {
  seed(8)
  delete process.env.FANG_SELF_UPDATE_BACKUP_KEEP
  const first = await cleanupOldSelfUpdateBackups()
  const left = readdirSync(backups).sort()
  check('the default keeps five', left.length === 5 && first.messages === 3, `${left.length}`)
  check(
    'the newest are kept',
    left[0] === '1700000000003' && left[4] === '1700000000007',
    left.join(','),
  )
  check('contents survive', existsSync(join(backups, left[4]!, 'kept.ts')))

  seed(8)
  process.env.FANG_SELF_UPDATE_BACKUP_KEEP = '2'
  await cleanupOldSelfUpdateBackups()
  check('the env override is honored', count() === 2, `${count()}`)

  seed(8)
  process.env.FANG_SELF_UPDATE_BACKUP_KEEP = '0'
  await cleanupOldSelfUpdateBackups()
  check('zero keeps everything', count() === 8, `${count()}`)

  seed(8)
  process.env.FANG_SELF_UPDATE_BACKUP_KEEP = 'nonsense'
  await cleanupOldSelfUpdateBackups()
  check('garbage falls back to the default', count() === 5, `${count()}`)

  rmSync(backups, { recursive: true, force: true })
  const empty = await cleanupOldSelfUpdateBackups()
  check('a missing backup dir is fine', empty.messages === 0 && empty.errors === 0)
} finally {
  if (original === undefined) delete process.env.FANG_SELF_UPDATE_BACKUP_KEEP
  else process.env.FANG_SELF_UPDATE_BACKUP_KEEP = original
  rmSync(sandbox, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
