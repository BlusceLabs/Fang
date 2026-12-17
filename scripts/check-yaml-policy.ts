#!/usr/bin/env bun
/**
 * Self-checks for the shared YAML policy (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-yaml-policy.ts
 */
import { parseFrontmatter } from '../src/utils/frontmatterParser.js'
import { parseYaml, readYamlScalarText } from '../src/utils/yaml.js'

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
// Schema: YAML 1.2 core, so 1.1 boolean words keep their spelling
// ---------------------------------------------------------------------------
const words = parseYaml('on: on\noff: off\nyes: yes\nno: no') as Record<
  string,
  unknown
>
check(
  'on/off/yes/no parse as strings',
  words.on === 'on' && words.off === 'off' && words.yes === 'yes' && words.no === 'no',
  JSON.stringify(words),
)

// ---------------------------------------------------------------------------
// readYamlScalarText
// ---------------------------------------------------------------------------
check(
  'an unquoted number keeps its spelling',
  readYamlScalarText('version: 1.10', 'version') === '1.10',
)
check(
  'a double-quoted value is unquoted',
  readYamlScalarText('version: "1.10"', 'version') === '1.10',
)
check(
  'a single-quoted value is unquoted',
  readYamlScalarText("version: '1.10'", 'version') === '1.10',
)
check(
  'an inline comment is dropped',
  readYamlScalarText('version: 1.10 # pin', 'version') === '1.10',
)
check(
  'a comment after a quoted value is dropped',
  readYamlScalarText('version: "1.10" # pin', 'version') === '1.10',
)
check(
  'a nested key is ignored',
  readYamlScalarText('meta:\n  version: 1.10', 'version') === undefined,
)
check('an absent key is undefined', readYamlScalarText('other: 1', 'version') === undefined)
check('an empty value is undefined', readYamlScalarText('version:', 'version') === undefined)
check('a null value is undefined', readYamlScalarText('version: ~', 'version') === undefined)
check(
  'a flow collection is not a scalar',
  readYamlScalarText('version: [1, 2]', 'version') === undefined,
)
check(
  'the last duplicate wins',
  readYamlScalarText('version: 1\nversion: 2', 'version') === '2',
)
check(
  'escaped quotes are unescaped',
  readYamlScalarText('version: "a\\"b"', 'version') === 'a"b',
)

// ---------------------------------------------------------------------------
// Frontmatter integration
// ---------------------------------------------------------------------------
const parsed = parseFrontmatter(
  '---\nversion: 1.10\ndescription: demo\n---\nbody',
)
check(
  'frontmatter keeps the version spelling',
  parsed.frontmatter.version === '1.10',
  String(parsed.frontmatter.version),
)
check('frontmatter keeps the description', parsed.frontmatter.description === 'demo')
check('frontmatter content is preserved', parsed.content === 'body')

const plain = parseFrontmatter('no frontmatter here')
check('a document without frontmatter parses to empty', Object.keys(plain.frontmatter).length === 0)

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
