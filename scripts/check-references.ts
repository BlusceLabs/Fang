/**
 * Checks for references:
 * - alias validation and path resolution (relative, absolute, ~)
 * - resolution of string shorthand and object entries, hidden flags, missing
 *   directories and invalid entries
 * - the model-facing system prompt section
 * - the settings schema
 *
 *   bun scripts/check-references.ts
 */
import { mkdirSync, mkdtempSync, rmSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join } from 'path'

Object.assign(globalThis, { MACRO: { VERSION: 'test' } })
process.env.NODE_ENV = 'test'

import {
  getReferencesSection,
  isValidReferenceAlias,
  resolveReferences,
} from '../src/services/references/index.js'
import { SettingsSchema } from '../src/utils/settings/types.js'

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

// ---------------------------------------------------------------------------
// Aliases
// ---------------------------------------------------------------------------
check('plain alias is valid', isValidReferenceAlias('docs'))
check('empty alias is invalid', !isValidReferenceAlias(''))
check('space is invalid', !isValidReferenceAlias('a b'))
check('slash is invalid', !isValidReferenceAlias('a/b'))
check('backslash is invalid', !isValidReferenceAlias('a\\b'))
check('backtick is invalid', !isValidReferenceAlias('a`b'))
check('comma is invalid', !isValidReferenceAlias('a,b'))

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------
const root = mkdtempSync(join(tmpdir(), 'fang-references-check-'))
const outside = join(root, 'outside')
mkdirSync(outside, { recursive: true })

check('unset settings resolve to nothing', resolveReferences(undefined, root).length === 0)

const resolved = resolveReferences(
  {
    docs: './outside',
    absolute: outside,
    home: '~',
    missing: join(root, 'nope'),
    hidden: { path: outside, hidden: true },
    described: { path: outside, description: 'Use for API details' },
    'bad/alias': outside,
    noPath: { description: 'nothing to point at' },
  },
  root,
)
const byAlias = new Map(resolved.map(reference => [reference.alias, reference]))

check(
  'relative paths resolve against the working directory',
  byAlias.get('docs')?.path === join(root, 'outside'),
)
check('absolute paths are kept', byAlias.get('absolute')?.path === outside)
check('~ resolves to the home directory', byAlias.get('home')?.path === homedir())
check('existing directories are marked', byAlias.get('absolute')?.exists === true)
check('missing directories are kept but marked', byAlias.get('missing')?.exists === false)
check('hidden is preserved', byAlias.get('hidden')?.hidden === true)
check('descriptions are preserved', byAlias.get('described')?.description === 'Use for API details')
check('invalid aliases are dropped', !byAlias.has('bad/alias'))
check('entries without a path are dropped', !byAlias.has('noPath'))
check(
  'entries are sorted by alias',
  resolved.every(
    (reference, index) => index === 0 || resolved[index - 1]!.alias < reference.alias,
  ),
)
check(
  'string shorthand is accepted',
  resolveReferences({ docs: outside }, root)[0]?.path === outside,
)

// ---------------------------------------------------------------------------
// Prompt section
// ---------------------------------------------------------------------------
check('empty references produce no section', getReferencesSection([]) === null)
check(
  'missing directories are not advertised',
  getReferencesSection(resolveReferences({ missing: join(root, 'nope') }, root)) === null,
)
check(
  'hidden references are not advertised',
  getReferencesSection(resolveReferences({ hidden: { path: outside, hidden: true } }, root)) === null,
)

const section = getReferencesSection(resolved) ?? ''
check('section has a heading', section.startsWith('# References'))
check('section lists an existing reference', section.includes(`absolute: ${outside}`))
check('section includes the description', section.includes('- described: ') && section.includes('Use for API details'))
check('section omits hidden and missing references', !section.includes('- hidden: ') && !section.includes('- missing: '))
check('section explains that permissions still apply', section.includes('permission rules'))

// ---------------------------------------------------------------------------
// Settings schema
// ---------------------------------------------------------------------------
check(
  'schema accepts shorthand',
  SettingsSchema().safeParse({ references: { docs: '../docs' } }).success,
)
check(
  'schema accepts object entries',
  SettingsSchema().safeParse({
    references: { docs: { path: '~/docs', description: 'd', hidden: true } },
  }).success,
)
check(
  'schema rejects non-string values',
  !SettingsSchema().safeParse({ references: { docs: 42 } }).success,
)
check(
  'schema rejects unknown entry fields',
  !SettingsSchema().safeParse({ references: { docs: { repository: 'a/b' } } }).success,
)

rmSync(root, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
