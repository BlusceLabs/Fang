#!/usr/bin/env bun
/**
 * Self-checks for subtree idle detection (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-subtree-idle.ts
 */
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  CLOCK_SKEW_ALLOWANCE_MS,
  subtreeTouchState,
  subtreeTouchedSince,
  writtenSince,
} from '../src/utils/subtreeIdle.js'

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

const sandbox = mkdtempSync(join(tmpdir(), 'fang-subtree-idle-'))
const OLD = new Date('2020-01-01')
const cutoff = Date.now() - 60_000
const old = (path: string): void => utimesSync(path, OLD, OLD)

try {
  // -- writtenSince --------------------------------------------------------
  const now = Date.now()
  check('an old write is not recent', !writtenSince(now - 120_000, cutoff, now))
  check('a recent write is', writtenSince(now - 1_000, cutoff, now))
  check(
    'a slightly future write is tolerated',
    writtenSince(now + 60_000, cutoff, now),
  )
  check(
    'a far future write is not activity',
    !writtenSince(now + CLOCK_SKEW_ALLOWANCE_MS + 60_000, cutoff, now),
  )

  // -- idle ----------------------------------------------------------------
  const idle = join(sandbox, 'idle')
  mkdirSync(join(idle, 'nested'), { recursive: true })
  writeFileSync(join(idle, 'nested', 'old.txt'), 'x')
  old(join(idle, 'nested', 'old.txt'))
  old(join(idle, 'nested'))
  old(idle)
  check('an old tree is idle', subtreeTouchState(idle, cutoff) === 'idle')
  check('idle is not touched', !subtreeTouchedSince(idle, cutoff))

  // -- a recent write deep inside keeps the tree ---------------------------
  const live = join(sandbox, 'live')
  mkdirSync(join(live, 'nested'), { recursive: true })
  writeFileSync(join(live, 'nested', 'old.txt'), 'x')
  old(join(live, 'nested', 'old.txt'))
  old(join(live, 'nested'))
  old(live)
  writeFileSync(join(live, 'nested', 'fresh.txt'), 'y')
  check('a recent write inside is touched', subtreeTouchState(live, cutoff) === 'touched')
  check('touched propagates', subtreeTouchedSince(live, cutoff))

  // -- a recent top dir is touched ----------------------------------------
  const freshTop = join(sandbox, 'fresh-top')
  mkdirSync(freshTop)
  check('a recent top directory is touched', subtreeTouchState(freshTop, cutoff) === 'touched')

  // -- hard links do not count as activity --------------------------------
  const source = join(sandbox, 'source.txt')
  writeFileSync(source, 'shared')
  const hardTree = join(sandbox, 'hard')
  mkdirSync(hardTree)
  linkSync(source, join(hardTree, 'linked.txt'))
  // Age the directory AFTER adding the child (adding it bumps the dir mtime);
  // the linked inode itself stays recent, which is the case under test.
  old(hardTree)
  check(
    'a recent hard-linked file is not activity',
    subtreeTouchState(hardTree, cutoff) === 'idle',
  )

  // -- a plain file --------------------------------------------------------
  const plain = join(sandbox, 'plain.txt')
  writeFileSync(plain, 'x')
  old(plain)
  check('an old file is idle', subtreeTouchState(plain, cutoff) === 'idle')

  // -- unreadable / missing is scan-failed and counts as not idle ----------
  check(
    'a missing path fails closed',
    subtreeTouchState(join(sandbox, 'nope'), cutoff) === 'scan-failed' &&
      subtreeTouchedSince(join(sandbox, 'nope'), cutoff),
  )
} finally {
  rmSync(sandbox, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
