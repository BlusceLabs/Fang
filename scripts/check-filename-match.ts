#!/usr/bin/env bun
/**
 * Self-checks for invisible filename matching (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-filename-match.ts
 */
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { filenameMatchKey, findInvisibleNameMatch } from '../src/utils/file.js'

let failures = 0
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

// --- keys ---------------------------------------------------------------------
check(
  'a thin space equals a plain space',
  filenameMatchKey('shot 1.00\u202FPM.png') === filenameMatchKey('shot 1.00 PM.png'),
)
check(
  'NFD equals NFC',
  filenameMatchKey('cafe\u0301.txt') === filenameMatchKey('caf\u00e9.txt'),
)
check(
  'a curly apostrophe equals a straight one',
  filenameMatchKey("it\u2019s.txt") === filenameMatchKey("it's.txt"),
)
check('different names differ', filenameMatchKey('a.txt') !== filenameMatchKey('b.txt'))
check('a case difference is kept', filenameMatchKey('A.txt') !== filenameMatchKey('a.txt'))

// --- matching on disk ---------------------------------------------------------------
const sandbox = mkdtempSync(join(tmpdir(), 'fang-name-match-'))
try {
  const thin = join(sandbox, 'shot 1.00\u202FPM.png')
  writeFileSync(thin, 'x')
  check(
    'the thin-space file is found from the plain spelling',
    findInvisibleNameMatch(join(sandbox, 'shot 1.00 PM.png')) === thin,
  )
  check('an existing exact name needs no match', findInvisibleNameMatch(thin) === undefined)

  const nfd = join(sandbox, 'cafe\u0301.txt')
  writeFileSync(nfd, 'x')
  check('the NFD file is found from the NFC spelling', findInvisibleNameMatch(join(sandbox, 'caf\u00e9.txt')) === nfd)

  writeFileSync(join(sandbox, 'twin\u202Fa.txt'), 'x')
  writeFileSync(join(sandbox, 'twin\u00A0a.txt'), 'x')
  check(
    'several invisible twins are ambiguous and not guessed',
    findInvisibleNameMatch(join(sandbox, 'twin a.txt')) === undefined,
  )

  check(
    'a missing directory is not an error',
    findInvisibleNameMatch(join(sandbox, 'no-such-dir', 'x.txt')) === undefined,
  )
  check('an unrelated name has no match', findInvisibleNameMatch(join(sandbox, 'other.png')) === undefined)
} finally {
  rmSync(sandbox, { recursive: true, force: true })
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
