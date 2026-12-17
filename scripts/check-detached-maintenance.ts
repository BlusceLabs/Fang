#!/usr/bin/env bun
/**
 * Self-checks for the detached maintenance spawn (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Runs the real CLI entrypoint as a detached child against a sandboxed Fang
 * home and waits for the maintenance pass to stamp its marker.
 *
 * Run: bun scripts/check-detached-maintenance.ts
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { startDetachedMaintenancePass } from '../src/utils/maintenanceSpawn.js'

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

const sandbox = mkdtempSync(join(tmpdir(), 'fang-detached-'))
process.env.FANG_CONFIG_DIR = sandbox
// Long retention: the pass must not touch anything real through the shared
// repo or home while this check runs.
writeFileSync(
  join(sandbox, 'settings.json'),
  JSON.stringify({ cleanupPeriodDays: 3650 }),
)

try {
  const entry = join(
    import.meta.dir,
    '..',
    'src',
    'entrypoints',
    'cli.tsx',
  )
  check('the pass is spawned', startDetachedMaintenancePass(entry))
  check('no entrypoint means no spawn', !startDetachedMaintenancePass(''))

  const marker = join(sandbox, '.maintenance')
  const deadline = Date.now() + 90_000
  while (!existsSync(marker) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  check('the detached pass ran to completion', existsSync(marker))
} finally {
  rmSync(sandbox, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
