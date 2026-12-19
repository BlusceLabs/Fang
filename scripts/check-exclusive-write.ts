#!/usr/bin/env bun
/**
 * Self-checks for symlink-safe exclusive writes (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-exclusive-write.ts
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  ensureOwnedPrivateDir,
  openExclusive,
  publishFileExclusive,
  writeTextExclusive,
} from '../src/utils/exclusiveWrite.js'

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
function throws(fn: () => unknown): Error | null {
  try {
    fn()
    return null
  } catch (error) {
    return error as Error
  }
}

const sandbox = mkdtempSync(join(tmpdir(), 'fang-exclusive-'))
/** Try to create one link; false when the platform refuses (Windows without Developer Mode). */
function tryLink(target: string, link: string, kind: 'file' | 'dir'): boolean {
  try {
    symlinkSync(target, link, kind === 'dir' ? 'junction' : undefined)
    rmSync(link, { recursive: true, force: true })
    return true
  } catch {
    return false
  }
}
const linksAvailable = tryLink(join(sandbox, 'probe'), join(sandbox, 'probe-link'), 'file')
const dirLinksAvailable = tryLink(sandbox, join(sandbox, 'probe-dir-link'), 'dir')
console.log(
  `links: file ${linksAvailable ? 'available' : 'unavailable'}, directory ${dirLinksAvailable ? 'available' : 'unavailable'}`,
)

try {
  // -- create -----------------------------------------------------------------
  const file = join(sandbox, 'new.txt')
  writeTextExclusive(file, 'hello')
  check('creates a new file', readFileSync(file, 'utf8') === 'hello')

  check(
    'refuses an existing file',
    throws(() => writeTextExclusive(file, 'again')) !== null,
  )
  check('the existing content is untouched', readFileSync(file, 'utf8') === 'hello')

  if (linksAvailable) {
    const target = join(sandbox, 'target.txt')
    writeFileSync(target, 'precious')
    const link = join(sandbox, 'link.txt')
    symlinkSync(target, link)
    check(
      'refuses to write through a symlink',
      throws(() => writeTextExclusive(link, 'clobbered')) !== null,
    )
    check('the link target is untouched', readFileSync(target, 'utf8') === 'precious')

    // -- overwrite never follows the link ------------------------------------
    writeTextExclusive(link, 'fresh', { overwrite: true })
    check('overwrite replaces the link with a real file', !lstatSync(link).isSymbolicLink())
    check('overwrite leaves the target alone', readFileSync(target, 'utf8') === 'precious')
    check('overwrite writes the new content', readFileSync(link, 'utf8') === 'fresh')

    const dangling = join(sandbox, 'dangling.txt')
    symlinkSync(join(sandbox, 'missing'), dangling)
    check(
      'refuses a dangling link without overwrite',
      throws(() => writeTextExclusive(dangling, 'x')) !== null,
    )
    writeTextExclusive(dangling, 'ok', { overwrite: true })
    check('overwrite replaces a dangling link', readFileSync(dangling, 'utf8') === 'ok')
  }

  // -- a directory is never overwritten --------------------------------------
  const directory = join(sandbox, 'dir')
  mkdirSync(directory)
  check(
    'refuses to overwrite a directory',
    throws(() => writeTextExclusive(directory, 'x', { overwrite: true })) !== null,
  )

  // -- openExclusive hands back a usable fd ---------------------------------
  const viaFd = join(sandbox, 'fd.txt')
  const fd = openExclusive(viaFd)
  const { writeSync, closeSync } = await import('fs')
  writeSync(fd, 'via fd')
  closeSync(fd)
  check('the fd writes the file', readFileSync(viaFd, 'utf8') === 'via fd')

  // -- private modes (POSIX only) -------------------------------------------
  if (process.platform !== 'win32') {
    check(
      'a private file is 0600',
      (statSync(file).mode & 0o777) === 0o600,
      (statSync(file).mode & 0o777).toString(8),
    )
  }

  // -- publishFileExclusive ------------------------------------------------
  const staged = join(sandbox, 'staged.txt')
  const published = join(sandbox, 'published.txt')
  writeFileSync(staged, 'complete content')
  check('publishes a new file', publishFileExclusive(staged, published))
  check('the content is complete', readFileSync(published, 'utf8') === 'complete content')
  check('the staged file is consumed', !existsSync(staged))

  writeFileSync(staged, 'loser')
  check(
    'refuses an existing destination',
    !publishFileExclusive(staged, published),
  )
  check('the existing content is untouched', readFileSync(published, 'utf8') === 'complete content')
  check('the loser keeps its staged file', existsSync(staged))
  rmSync(staged, { force: true })

  // -- ensureOwnedPrivateDir -------------------------------------------------
  const owned = join(sandbox, 'owned')
  mkdirSync(owned, { mode: 0o755 })
  const returned = ensureOwnedPrivateDir(owned)
  check('returns the path', returned === owned)
  check('creates/exists as a directory', statSync(owned).isDirectory())
  if (process.platform !== 'win32') {
    check('tightens the mode to 0700', (statSync(owned).mode & 0o777) === 0o700)
  }
  if (dirLinksAvailable) {
    const linkDir = join(sandbox, 'linked-dir')
    symlinkSync(owned, linkDir, 'junction')
    check(
      'refuses a symlinked directory',
      throws(() => ensureOwnedPrivateDir(linkDir)) !== null,
    )
  }
  const notADir = join(sandbox, 'plain.txt')
  writeFileSync(notADir, 'x')
  check(
    'refuses a non-directory',
    throws(() => ensureOwnedPrivateDir(notADir)) !== null,
  )
} finally {
  rmSync(sandbox, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
