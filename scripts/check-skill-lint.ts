#!/usr/bin/env bun
/**
 * Self-checks for the skill linter (this checkout has no test framework;
 * scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-skill-lint.ts
 */
import {
  formatFinding,
  hasErrors,
  lintSkill,
} from '../src/skills/skillLint.js'

let failures = 0
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

const rules = (markdown: string, extra: Parameters<typeof lintSkill>[0] = { markdown }) =>
  lintSkill({ markdown, ...extra }).map(finding => finding.rule)

const good = `---
name: review
description: Reviews a diff for bugs.
---
## When to Use
When a change needs review.
`

check('a clean skill has no findings', lintSkill({ markdown: good }).length === 0)

check(
  'a bad name is an error',
  rules('---\nname: Bad Name\n---\n## When to Use\nx').includes('name-format'),
)
check(
  'a name that differs from its directory is an error',
  rules('---\nname: review\n---\n## When to Use\nx', {
    markdown: '---\nname: review\n---\n## When to Use\nx',
    directoryName: 'other',
  }).includes('name-dir-mismatch'),
)
check(
  'a matching directory is fine',
  !rules('---\nname: review\n---\n## When to Use\nx', {
    markdown: '---\nname: review\n---\n## When to Use\nx',
    directoryName: 'review',
  }).includes('name-dir-mismatch'),
)

const longDescription = 'd'.repeat(80)
check(
  'a long description is a warning',
  rules(`---\nname: a\ndescription: ${longDescription}\n---\n## When to Use\nx`).includes(
    'description-length',
  ),
)
check(
  'the description limit is configurable',
  lintSkill({
    markdown: `---\nname: a\ndescription: ${longDescription}\n---\n## When to Use\nx`,
    descriptionLimit: 100,
  }).every(finding => finding.rule !== 'description-length'),
)
check(
  'marketing words are flagged',
  rules('---\nname: a\ndescription: A powerful, seamless tool.\n---\n## When to Use\nx').includes(
    'description-marketing',
  ),
)
check(
  'quoted descriptions are measured without quotes',
  !rules(`---\nname: a\ndescription: "${'d'.repeat(58)}"\n---\n## When to Use\nx`).includes(
    'description-length',
  ),
)

check(
  'a missing When to Use section is flagged',
  rules('---\nname: a\ndescription: x\n---\n# Title\nbody').includes('missing-section'),
)
check(
  'the section heading is case-insensitive',
  !rules('---\nname: a\ndescription: x\n---\n### when to use\nbody').includes('missing-section'),
)

const hugeBody = 'x'.repeat(25_000)
check(
  'an oversized body is flagged',
  rules(`---\nname: a\ndescription: x\n---\n## When to Use\n${hugeBody}`).includes(
    'oversized-body',
  ),
)

check(
  'naming a shell utility in prose is flagged',
  rules('---\nname: a\ndescription: x\n---\n## When to Use\nUse `grep` to find it.').includes(
    'shell-utility-reference',
  ),
)
check(
  'shell utilities inside code fences are fine',
  rules('---\nname: a\ndescription: x\n---\n## When to Use\n```sh\ngrep foo\n```').every(
    rule => rule !== 'shell-utility-reference',
  ),
)

const withFiles = (files: string[]) =>
  lintSkill({
    markdown: '---\nname: a\ndescription: x\n---\n## When to Use\nSee references/guide.md and references/missing.md.',
    files,
  }).map(finding => finding.rule)

check(
  'a dangling reference is flagged',
  withFiles(['references/guide.md']).includes('dangling-reference'),
)
check(
  'an existing reference is not flagged',
  !withFiles(['references/guide.md', 'references/missing.md']).includes('dangling-reference'),
)
check(
  'scaffolding files are flagged',
  lintSkill({
    markdown: '---\nname: a\ndescription: x\n---\n## When to Use\nx',
    files: ['README.md'],
  }).some(finding => finding.rule === 'forbidden-file'),
)

check('errors are detected', hasErrors(lintSkill({ markdown: '---\nname: Bad Name\n---\n## When to Use\nx' })))
check('warnings alone are not errors', !hasErrors(lintSkill({ markdown: '---\nname: a\ndescription: x\n---\nbody' })))
check(
  'findings format as one line',
  formatFinding({ severity: 'warning', rule: 'r', message: 'm' }) === 'warning: r: m',
)

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
