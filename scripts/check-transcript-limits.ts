#!/usr/bin/env bun
/**
 * Self-checks for transcript size limits (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Settings are cached per process, so each configured case runs in its own
 * child process with its own sandboxed project directory.
 *
 * Run: bun scripts/check-transcript-limits.ts
 */

import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

let failures = 0
function check(name: string, condition: boolean): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}`)
  }
}

const limitsModule = join(
  import.meta.dir,
  '..',
  'src',
  'utils',
  'transcriptLimits.ts',
)

/**
 * Resolve the limits in a child process whose project has `sessions` = the
 * given settings. Returns "resume,export".
 */
function resolveInChild(sessions: Record<string, unknown>): string {
  const sandbox = mkdtempSync(join(tmpdir(), 'fang-limits-'))
  const projectDir = join(sandbox, 'project')
  mkdirSync(join(projectDir, '.fang'), { recursive: true })
  writeFileSync(
    join(projectDir, '.fang', 'settings.json'),
    JSON.stringify({ sessions }),
  )

  const script = `
    process.env.FANG_CONFIG_DIR = ${JSON.stringify(join(sandbox, 'home'))}
    process.env.HOME = ${JSON.stringify(sandbox)}
    process.chdir(${JSON.stringify(projectDir)})
    const m = await import(${JSON.stringify(limitsModule)})
    console.log(m.resolvedMaxResumeMessages() + ',' + m.resolvedMaxExportMessages())
  `
  const out = execFileSync('bun', ['-e', script], { encoding: 'utf8' })
  return out.trim().split('\n').at(-1)!
}

const { MAX_SAFE_MESSAGES, applyMessageLimit } = await import(
  '../src/utils/transcriptLimits.js'
)

// Defaults when nothing is configured.
check(
  `unconfigured defaults to ${MAX_SAFE_MESSAGES}`,
  resolveInChild({}) === `${MAX_SAFE_MESSAGES},${MAX_SAFE_MESSAGES}`,
)

// Configured values flow through project settings.
check(
  'configured values are used',
  resolveInChild({ maxResumeMessages: 50, maxExportMessages: 120 }) ===
    '50,120',
)

// 0 disables a limit.
check(
  '0 disables the limit',
  resolveInChild({ maxExportMessages: 0 }) === `${MAX_SAFE_MESSAGES},0`,
)

// Invalid values fall back to the default.
check(
  'negative falls back to default',
  resolveInChild({ maxResumeMessages: -5 }) ===
    `${MAX_SAFE_MESSAGES},${MAX_SAFE_MESSAGES}`,
)

// applyMessageLimit keeps the most recent messages.
const list = [1, 2, 3, 4, 5]
const limited = applyMessageLimit(list, 2)
check('keeps the newest', limited.messages.join(',') === '4,5')
check('reports truncated count', limited.truncated === 3)
check('0 means unlimited', applyMessageLimit(list, 0).messages.length === 5)
check('under the limit is untouched', applyMessageLimit(list, 10).truncated === 0)

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
