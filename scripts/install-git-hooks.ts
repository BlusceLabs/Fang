#!/usr/bin/env bun
/**
 * Point git at the checked-in hooks (.githooks), run from `bun install` via
 * the `prepare` script.
 *
 * Never fails an install: no-ops outside a checkout, when git is missing, or
 * when another hooks path is already configured (husky and friends own it
 * then). Set FANG_SKIP_HOOKS=1 at commit/push time to bypass the hooks
 * themselves.
 */
import { execFileSync } from 'child_process'
import { join } from 'path'

const root = join(import.meta.dir, '..')

function git(args: string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return null
  }
}

if (git(['rev-parse', '--is-inside-work-tree']) !== 'true') {
  process.exit(0)
}
const current = git(['config', '--get', 'core.hooksPath'])
if (current === '.githooks') {
  process.exit(0)
}
if (current) {
  console.log(`git hooks: core.hooksPath is ${current}; leaving it alone`)
  process.exit(0)
}
if (git(['config', 'core.hooksPath', '.githooks']) === null) {
  console.log('git hooks: could not configure core.hooksPath')
}
