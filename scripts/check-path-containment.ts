#!/usr/bin/env bun
/**
 * Self-checks for path containment helpers (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-path-containment.ts
 */
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  containsPathTraversal,
  hasTraversalComponent,
  hasUnsafePathChars,
  isWithin,
  relativeWithin,
  validateWithinDir,
} from '../src/utils/path.js'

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

const sandbox = mkdtempSync(join(tmpdir(), 'fang-path-'))
const root = join(sandbox, 'root')
mkdirSync(join(root, 'nested', 'deep'), { recursive: true })
writeFileSync(join(sandbox, 'outside.txt'), 'x')

try {
  // -- relativeWithin -----------------------------------------------------
  check(
    'a child is relative',
    relativeWithin(join(root, 'nested', 'deep'), root) === 'nested/deep',
  )
  check('the root itself is "."', relativeWithin(root, root) === '.')
  check(
    'a sibling with the same prefix is outside',
    relativeWithin(`${root}-extra`, root) === null,
    `${root}-extra`,
  )
  check('a parent is outside', relativeWithin(sandbox, root) === null)
  check(
    'a traversal back inside is inside',
    relativeWithin(join(root, 'nested', '..', 'nested'), root) === 'nested',
  )
  check(
    'a traversal out is outside',
    relativeWithin(join(root, '..', 'outside.txt'), root) === null,
  )
  check(
    'separators are normalized to posix',
    !relativeWithin(join(root, 'nested'), root)?.includes('\\'),
  )

  // A relative input resolves against the cwd, like resolve().
  check(
    'relative inputs resolve against the cwd',
    relativeWithin('src/utils', '.') === 'src/utils',
    String(relativeWithin('src/utils', '.')),
  )

  // -- validateWithinDir --------------------------------------------------
  check('inside validates', validateWithinDir(join(root, 'nested'), root) === null)
  const message = validateWithinDir(join(sandbox, 'outside.txt'), root)
  check(
    'outside returns an error message',
    typeof message === 'string' && message.includes('escapes'),
    message ?? '',
  )

  // -- symlinks are followed before the decision --------------------------
  let linkMade = false
  try {
    symlinkSync(sandbox, join(root, 'escape-link'), 'junction')
    linkMade = true
  } catch {
    // Windows without the privilege; junctions usually work.
  }
  if (linkMade) {
    check(
      'a symlink out is outside',
      validateWithinDir(join(root, 'escape-link', 'outside.txt'), root) !== null,
    )
    // Lexical mode is documented as not following links: that is its point
    // (no filesystem access), so the same path reads as inside.
    check(
      'lexically the same path is inside',
      isWithin(join(root, 'escape-link', 'outside.txt'), root, { resolve: false }),
    )
  } else {
    console.log('skip: symlink unavailable')
  }

  // -- lexical mode -------------------------------------------------------
  check('a child is within', isWithin(join(root, 'nested', 'deep'), root, { resolve: false }))
  check('a sibling is not', !isWithin(`${root}-extra`, root, { resolve: false }))
  check('the root is within itself', isWithin(root, root, { resolve: false }))
  check(
    'a parent escape is rejected with a relative root',
    !isWithin(join('..', 'x'), '.', { resolve: false }),
  )
  check('an empty path is false', !isWithin('', root) && !isWithin(root, ''))
  if (process.platform === 'win32') {
    check(
      'a cross-drive path is outside',
      !isWithin('D:\\x', 'C:\\', { resolve: false }),
    )
  }

  // -- containsPathTraversal (existing helper, kept) ----------------------
  check('a .. component is traversal', containsPathTraversal('a/../b'))
  check('a dotted name is not', !containsPathTraversal('a.b/c'))

  // -- hasTraversalComponent / hasUnsafePathChars -------------------------
  check('a .. component is found', hasTraversalComponent('a/../b') && hasTraversalComponent('../x'))
  check('a mixed-separator .. is found', hasTraversalComponent('a\\..\\b'))
  check('a trailing .. is found', hasTraversalComponent('a/..'))
  check('a dotted name is not a component', !hasTraversalComponent('a.b/c'))
  check('a dotted-dot name is not a component', !hasTraversalComponent('a..b'))
  check(
    'the two traversal forms agree',
    ['a/../b', '..', 'x\\..\\y', 'a.b', 'a..b', '', 'src/utils'].every(
      value => hasTraversalComponent(value) === containsPathTraversal(value),
    ),
  )

  check('a plain path is safe', !hasUnsafePathChars('C:/Users/me/file.txt'))
  check('a newline is unsafe', hasUnsafePathChars('a\nb'))
  check('a NUL is unsafe', hasUnsafePathChars('a\u0000b'))
  check('DEL is unsafe', hasUnsafePathChars('a\u007fb'))
  check('NEL is unsafe', hasUnsafePathChars('a\u0085b'))
  check('a line separator is unsafe', hasUnsafePathChars('a\u2028b'))
  check('a paragraph separator is unsafe', hasUnsafePathChars('a\u2029b'))
  check('unicode text is safe', !hasUnsafePathChars('café/日本語.md'))
} finally {
  rmSync(sandbox, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
