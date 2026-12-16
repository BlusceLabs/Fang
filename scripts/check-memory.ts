/**
 * Checks for the memory subsystem's graph primitives (Obsidian-style
 * wikilinks and tags). Pure functions plus one temp-directory scan, so it runs
 * offline:
 *
 *   bun scripts/check-memory.ts
 */
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { MemoryHeader } from '../src/memdir/memoryScan.js'
import {
  formatMemoryManifest,
  normalizeLinkTarget,
  parseMemoryLinks,
  parseMemoryTags,
  scanMemoryFiles,
} from '../src/memdir/memoryScan.js'
import { expandLinkedMemories } from '../src/memdir/findRelevantMemories.js'

Object.assign(globalThis, { MACRO: { VERSION: 'test' } })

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

// ── Wikilinks ────────────────────────────────────────────────────────
const links = parseMemoryLinks(`
See [[alpha]] and [[Beta|the beta note]] for context.
Embedded: ![[gamma]]
Heading link: [[delta#findings]]
Duplicate: [[alpha]]
Not a link: [markdown](https://example.com)
`)
check(
  'parseMemoryLinks extracts targets',
  JSON.stringify(links) === JSON.stringify(['alpha', 'beta', 'gamma', 'delta']),
  links.join(','),
)
check(
  'normalizeLinkTarget strips dirs and extension',
  normalizeLinkTarget('.\\Notes\\Foo.MD') === 'notes/foo',
  normalizeLinkTarget('.\\Notes\\Foo.MD'),
)

// ── Tags ────────────────────────────────────────────────────────────
const tags = parseMemoryTags(
  { tags: ['API', 'testing'] },
  'Body with #project and #api/v2 and a # heading.\nURL: https://x.dev/#fragment',
)
check(
  'parseMemoryTags merges frontmatter and inline tags',
  JSON.stringify(tags) === JSON.stringify(['api', 'testing', 'project', 'api/v2']),
  tags.join(','),
)
const stringTags = parseMemoryTags({ tags: 'one, two three' }, '')
check(
  'parseMemoryTags accepts a comma/space string',
  JSON.stringify(stringTags) === JSON.stringify(['one', 'two', 'three']),
  stringTags.join(','),
)

// ── Directory scan ──────────────────────────────────────────────────
const dir = mkdtempSync(join(tmpdir(), 'fang-memory-'))
try {
  mkdirSync(join(dir, 'sub'), { recursive: true })
  writeFileSync(
    join(dir, 'alpha.md'),
    '---\nname: alpha\ndescription: Alpha note\ntype: project\ntags: [api]\n---\n\nSee [[sub/beta]] for details. #testing\n',
  )
  writeFileSync(
    join(dir, 'sub', 'beta.md'),
    '---\nname: beta\ndescription: Beta note\ntype: reference\n---\n\nBack to [[alpha]].\n',
  )
  writeFileSync(join(dir, 'MEMORY.md'), '- [Alpha](alpha.md)\n')
  const old = new Date(Date.now() - 86_400_000)
  utimesSync(join(dir, 'sub', 'beta.md'), old, old)

  const headers = await scanMemoryFiles(dir, new AbortController().signal)
  check(
    'scanMemoryFiles skips MEMORY.md and finds nested notes',
    headers.length === 2 &&
      headers.every(h => h.filename !== 'MEMORY.md') &&
      headers.some(h => h.filename === join('sub', 'beta.md')),
    headers.map(h => h.filename).join(','),
  )
  check(
    'scanMemoryFiles sorts newest first',
    headers[0]?.filename === 'alpha.md',
    headers.map(h => h.filename).join(','),
  )
  const alpha = headers.find(h => h.filename === 'alpha.md')!
  check(
    'scanMemoryFiles parses links, tags and type',
    alpha.links[0] === 'sub/beta' &&
      alpha.tags.includes('api') &&
      alpha.tags.includes('testing') &&
      alpha.type === 'project',
    `links=${alpha.links} tags=${alpha.tags} type=${alpha.type}`,
  )
  check(
    'formatMemoryManifest includes tags',
    formatMemoryManifest([alpha]).includes('#api'),
    formatMemoryManifest([alpha]),
  )

  // ── Graph expansion ──────────────────────────────────────────────
  const header = (
    filename: string,
    links: string[],
  ): MemoryHeader => ({
    filename,
    filePath: join(dir, filename),
    mtimeMs: Date.now(),
    description: null,
    type: undefined,
    links,
    tags: [],
  })
  const all = [
    header('a.md', ['b', 'c']),
    header('b.md', ['d']),
    header('c.md', []),
    header('d.md', []),
    header('e.md', []),
  ]
  const expanded = expandLinkedMemories([all[0]!], all, new Set())
  check(
    'expandLinkedMemories follows one hop, bounded',
    expanded.length === 3 && expanded[0]?.filename === 'a.md',
    expanded.map(m => m.filename).join(','),
  )
  const excluded = expandLinkedMemories([all[0]!], all, new Set([all[1]!.filePath]))
  check(
    'expandLinkedMemories respects alreadySurfaced',
    !excluded.some(m => m.filename === 'b.md'),
    excluded.map(m => m.filename).join(','),
  )
  const none = expandLinkedMemories([], all, new Set())
  check('expandLinkedMemories keeps an empty selection empty', none.length === 0)
} finally {
  rmSync(dir, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
