/**
 * Checks for the RepoMap tool:
 * - language detection and heuristic symbol extraction
 * - deterministic directory walking (build output, dependencies, symlinks)
 * - breadth-first file selection, query filter and character budget
 * - caching/refresh, abort handling, permission-denied skips
 * - tool metadata and real invocation
 *
 *   bun scripts/check-repo-map.ts
 */
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'

Object.assign(globalThis, { MACRO: { VERSION: 'test' } })
process.env.NODE_ENV = 'test'

import { getDefaultAppState } from '../src/state/AppStateStore.js'
import type { ToolUseContext } from '../src/Tool.js'
import {
  buildRepoMap,
  clearRepoMapCache,
  DEFAULT_MAX_FILES,
  MAX_MAX_FILES,
  MIN_MAX_CHARS,
} from '../src/services/repoMap/index.js'
import {
  countLines,
  detectLanguage,
  extractSymbols,
} from '../src/services/repoMap/extract.js'
import { RepoMapTool } from '../src/tools/RepoMapTool/RepoMapTool.js'
import { REPO_MAP_TOOL_NAME } from '../src/tools/RepoMapTool/constants.js'
import { REPO_MAP_PROMPT } from '../src/tools/RepoMapTool/prompt.js'
import { expandPath } from '../src/utils/path.js'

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
// Language detection
// ---------------------------------------------------------------------------
const languageCases: Array<[string, string]> = [
  ['a.ts', 'typescript'],
  ['a.tsx', 'typescript'],
  ['a.js', 'typescript'],
  ['a.py', 'python'],
  ['a.go', 'go'],
  ['a.rs', 'rust'],
  ['a.rb', 'ruby'],
  ['A.java', 'java'],
  ['A.cs', 'csharp'],
  ['A.kt', 'kotlin'],
  ['a.php', 'php'],
  ['A.swift', 'swift'],
  ['a.c', 'c'],
  ['a.cpp', 'cpp'],
  ['a.sh', 'shell'],
  ['a.lua', 'lua'],
  ['notes.md', 'other'],
  ['Makefile', 'other'],
]
for (const [file, expected] of languageCases) {
  check(`detectLanguage ${file}`, detectLanguage(file) === expected)
}

// ---------------------------------------------------------------------------
// Symbol extraction
// ---------------------------------------------------------------------------
const tsSymbols = extractSymbols(
  'a.ts',
  [
    'export function alpha() {}',
    'export class Beta {}',
    'interface Gamma {}',
    'type Delta = string',
    'export const epsilon = 1',
    'const ignored = () => {}',
    'function* stream() {}',
  ].join('\n'),
)
check(
  'extracts TypeScript declarations',
  JSON.stringify(tsSymbols) ===
    JSON.stringify(['alpha', 'Beta', 'Gamma', 'Delta', 'epsilon', 'stream']),
  JSON.stringify(tsSymbols),
)

check(
  'extracts Python declarations',
  JSON.stringify(
    extractSymbols('a.py', 'def handle():\n    pass\nclass Service:\n    pass\n'),
  ) === JSON.stringify(['handle', 'Service']),
)

check(
  'extracts Go declarations',
  JSON.stringify(
    extractSymbols('a.go', 'func Run() {}\ntype Config struct{}\n'),
  ) === JSON.stringify(['Run', 'Config']),
)

check(
  'extracts Rust declarations',
  JSON.stringify(
    extractSymbols(
      'a.rs',
      'pub fn boot() {}\npub struct App;\nmod hidden;\n',
    ),
  ) === JSON.stringify(['boot', 'App', 'hidden']),
)

check(
  'extracts shell functions',
  JSON.stringify(extractSymbols('a.sh', 'build() {\n  true\n}\n')) ===
    JSON.stringify(['build']),
)

check(
  'extracts Lua functions',
  JSON.stringify(extractSymbols('a.lua', 'local function thing() end\n')) ===
    JSON.stringify(['thing']),
)

check(
  'deduplicates repeated names',
  JSON.stringify(
    extractSymbols('a.ts', 'export function a() {}\nexport function a() {}\n'),
  ) === JSON.stringify(['a']),
)

const manyDeclarations = Array.from(
  { length: 20 },
  (_, index) => `export function fn${index}() {}`,
).join('\n')
check(
  'caps symbols per file',
  extractSymbols('a.ts', manyDeclarations).length === 10,
)

check(
  'skips generated files',
  extractSymbols('schema.generated.ts', 'export function x() {}').length === 0,
)

check(
  'skips binary-looking content',
  extractSymbols('a.ts', 'export function x() {}\u0000').length === 0,
)

check(
  'skips absurdly long names',
  JSON.stringify(
    extractSymbols('a.ts', `export function ${'x'.repeat(80)}() {}\nexport function ok() {}`),
  ) === JSON.stringify(['ok']),
)

check(
  'returns nothing for languages without patterns',
  extractSymbols('notes.md', '# export function nope() {}').length === 0,
)

// ---------------------------------------------------------------------------
// Line counting
// ---------------------------------------------------------------------------
check('countLines empty', countLines('') === 0)
check('countLines one line', countLines('a') === 1)
check('countLines trailing newline', countLines('a\n') === 1)
check('countLines two lines', countLines('a\nb') === 2)
check('countLines CRLF', countLines('a\r\nb') === 2)

// ---------------------------------------------------------------------------
// Fixture tree
// ---------------------------------------------------------------------------
const root = mkdtempSync(join(tmpdir(), 'fang-repo-map-check-'))
function put(relativePath: string, content: string): void {
  const absolute = join(root, relativePath)
  mkdirSync(dirname(absolute), { recursive: true })
  writeFileSync(absolute, content, 'utf8')
}

put('package.json', '{\n  "name": "fixture"\n}\n')
put('README.md', '# Fixture\n')
put('src/a.ts', 'export function alpha() {}\nexport class Beta {}\n')
put('src/b.ts', 'function inner() {}\n')
for (let index = 1; index <= 15; index++) {
  put(
    `src/many/m${String(index).padStart(2, '0')}.ts`,
    `export function many${index}() {}\n`,
  )
}
put('pkg/one/x.ts', 'export function one() {}\n')
put('pkg/two/y.ts', 'export function two() {}\n')
put('docs/guide.md', '# Guide with export function nope() {}\n')
put('docs/README.md', '# Nested readme\n')
put('node_modules/dep/index.js', 'export function dependency() {}\n')
put('dist/bundle.js', 'export function bundled() {}\n')
put('.git/config', '[core]\n')
put('generated/schema.generated.ts', 'export function generated() {}\n')
put('py/app.py', 'def handler():\n    pass\n')
put('big.ts', `// ${'x'.repeat(600 * 1024)}\nexport function tooBig() {}\n`)
for (const dir of ['rr/a', 'rr/b', 'rr/c']) {
  for (const name of ['1', '2']) {
    put(`${dir}/f${name}.ts`, `export function ${dir.replace('/', '')}${name}() {}\n`)
  }
}
put('prio/other.ts', 'export function other() {}\n')
put('prio/index.ts', 'export function entry() {}\n')
put('prio/z.ts', 'export function zed() {}\n')
for (let directory = 1; directory <= 8; directory++) {
  for (let file = 1; file <= 6; file++) {
    put(
      `bulk/d${directory}/file${file}.ts`,
      `export function bulkSymbol${directory}_${file}_with_a_longer_name() {}\n`,
    )
  }
}

let symlinked = false
try {
  symlinkSync(join(root, 'src'), join(root, 'linked'), 'dir')
  symlinked = true
} catch {
  // Creating symlinks needs extra privileges on Windows; skip when refused.
}

clearRepoMapCache()

// ---------------------------------------------------------------------------
// Walking and selection
// ---------------------------------------------------------------------------
const full = await buildRepoMap({ root, maxFiles: 200 })
const fullPaths = full.entries.map(entry => entry.path)
check('finds source files', fullPaths.includes('src/a.ts'))
check('finds nested source files', fullPaths.includes('pkg/one/x.ts'))
check('includes manifests', fullPaths.includes('package.json'))
check('includes the root README', fullPaths.includes('README.md'))
check('excludes dependency directories', !fullPaths.some(p => p.startsWith('node_modules/')))
check('excludes build output', !fullPaths.some(p => p.startsWith('dist/')))
check('excludes .git', !fullPaths.some(p => p.startsWith('.git/')))
check(
  'excludes non-root markdown docs',
  !fullPaths.includes('docs/guide.md') && !fullPaths.includes('docs/README.md'),
)
check(
  'uses POSIX separators in paths',
  fullPaths.every(path => !path.includes('\\')),
)
check(
  'shallow files render before deep ones',
  full.entries[0]?.path === 'README.md' &&
    full.entries.findIndex(entry => entry.path === 'package.json') <
      full.entries.findIndex(entry => entry.path.startsWith('src/many/')),
)
check(
  'reports scanned/matched/omitted consistently',
  full.omittedFiles === full.matchedFiles - full.entries.length &&
    full.scannedFiles >= full.matchedFiles,
)
check(
  'extracts symbols from walked files',
  full.entries.find(entry => entry.path === 'src/a.ts')?.symbols.join(',') ===
    'alpha,Beta',
)
check(
  'generated files are listed without symbols',
  full.entries.find(entry => entry.path === 'generated/schema.generated.ts')
    ?.symbols.length === 0,
)
check(
  'Python files are mapped',
  full.entries.some(
    entry => entry.path === 'py/app.py' && entry.symbols.includes('handler'),
  ),
)
if (symlinked) {
  check(
    'does not follow symlinked directories',
    !fullPaths.some(path => path.startsWith('linked/')),
  )
} else {
  console.log('SKIP symlink test (symlink creation unavailable)')
}

const bigOnly = await buildRepoMap({ root, query: 'big.ts' })
check('oversized files are not read', bigOnly.entries.length === 0)
check(
  'oversized files are still reported as omitted',
  bigOnly.matchedFiles === 1 && bigOnly.omittedFiles === 1,
  JSON.stringify({
    matched: bigOnly.matchedFiles,
    omitted: bigOnly.omittedFiles,
  }),
)

// Breadth: maxFiles=3 over rr/ must take one file from each directory.
const rr = await buildRepoMap({ root, query: 'rr/', maxFiles: 3 })
const rrDirectories = new Set(
  rr.entries.map(entry => entry.path.slice(0, entry.path.lastIndexOf('/'))),
)
check('query filters to matching paths', rr.matchedFiles === 6)
check('maxFiles is respected', rr.entries.length === 3)
check('selection spreads across directories', rrDirectories.size === 3)
check(
  'per-directory files are ranked (index before other)',
  (await buildRepoMap({ root, query: 'prio/', maxFiles: 1 })).entries[0]
    ?.path === 'prio/index.ts',
)

const many = await buildRepoMap({ root, query: 'src/many/', maxFiles: 100 })
check('caps files per directory', many.entries.length === 10, `${many.entries.length}`)

const noMatch = await buildRepoMap({ root, query: 'definitely-not-here' })
check(
  'no matches renders an explanatory map',
  noMatch.entries.length === 0 &&
    noMatch.text.includes('no matching source files'),
)

const emptyRoot = mkdtempSync(join(tmpdir(), 'fang-repo-map-empty-'))
const empty = await buildRepoMap({ root: emptyRoot })
check(
  'empty directory yields an empty map',
  empty.entries.length === 0 && empty.text.includes('no matching source files'),
)
rmSync(emptyRoot, { recursive: true, force: true })

// Budget and deterministic output.
const budget = await buildRepoMap({ root, maxChars: MIN_MAX_CHARS })
check(
  'character budget is enforced',
  budget.text.length <= MIN_MAX_CHARS,
  `${budget.text.length}`,
)
check(
  'budget trimming is reflected in omittedFiles',
  budget.omittedFiles === budget.matchedFiles - budget.entries.length,
)
check(
  'budget trims entries',
  budget.entries.length < budget.matchedFiles,
  `${budget.entries.length}/${budget.matchedFiles}`,
)
check(
  'budget keeps the shallow files',
  budget.entries.some(entry => entry.path === 'package.json'),
)
check(
  'text reports the root and file counts',
  budget.text.includes(root) && budget.text.includes('files scanned'),
)
check(
  'text explains the omission',
  budget.text.includes('more file(s) not shown'),
)

const first = await buildRepoMap({ root, query: 'src/', refresh: true })
const second = await buildRepoMap({ root, query: 'src/', refresh: true })
check('map output is deterministic', first.text === second.text)

// shouldSkip drops a candidate before reading.
const skipped = await buildRepoMap({
  root,
  query: 'src/a.ts',
  shouldSkip: path => path.endsWith('a.ts'),
})
check(
  'shouldSkip omits denied files',
  skipped.entries.length === 0 && skipped.matchedFiles === 1,
)

// Cache: a file added to a cached directory is invisible until refresh.
clearRepoMapCache()
const beforeAdd = await buildRepoMap({ root, query: 'rr/c/', refresh: true })
const addedPath = join(root, 'rr/c/added.ts')
writeFileSync(addedPath, 'export function added() {}\n', 'utf8')
const cached = await buildRepoMap({ root, query: 'rr/c/' })
const refreshed = await buildRepoMap({ root, query: 'rr/c/', refresh: true })
check(
  'walk cache hides new files briefly',
  !cached.entries.some(entry => entry.path === 'rr/c/added.ts'),
  `before=${beforeAdd.matchedFiles}`,
)
check(
  'refresh sees new files',
  refreshed.entries.some(entry => entry.path === 'rr/c/added.ts'),
)
rmSync(addedPath)

// Abort support.
const controller = new AbortController()
controller.abort()
let aborted = false
try {
  await buildRepoMap({ root, signal: controller.signal, refresh: true })
} catch (error) {
  aborted = error instanceof Error && error.name === 'AbortError'
}
check('honors an aborted signal', aborted)

// ---------------------------------------------------------------------------
// Tool wiring
// ---------------------------------------------------------------------------
check('tool name is RepoMap', REPO_MAP_TOOL_NAME === 'RepoMap')
check('tool is registered with that name', RepoMapTool.name === REPO_MAP_TOOL_NAME)
check('tool is read-only', RepoMapTool.isReadOnly({}) === true)
check('tool is concurrency safe', RepoMapTool.isConcurrencySafe?.() === true)
check('tool is deferred', RepoMapTool.shouldDefer === true)
check(
  'tool is classified as search/read',
  RepoMapTool.isSearchOrReadCommand?.({})?.isSearch === true &&
    RepoMapTool.isSearchOrReadCommand?.({})?.isRead === true,
)
check(
  'tool result size matches the character cap',
  RepoMapTool.maxResultSizeChars === 40_000,
)
check(
  'description mentions symbols',
  (await RepoMapTool.description()).toLowerCase().includes('symbol'),
)
check(
  'prompt documents query, refresh and max_files',
  REPO_MAP_PROMPT.includes('query') &&
    REPO_MAP_PROMPT.includes('refresh') &&
    REPO_MAP_PROMPT.includes('max_files'),
)
check('prompt documents the default file cap', REPO_MAP_PROMPT.includes(String(DEFAULT_MAX_FILES)))

const schema = RepoMapTool.inputSchema
check('schema accepts defaults', schema.safeParse({}).success)
check('schema accepts explicit budgets', schema.safeParse({ max_files: 50, max_chars: 4_000 }).success)
check('schema rejects max_files 0', !schema.safeParse({ max_files: 0 }).success)
check('schema rejects oversized max_files', !schema.safeParse({ max_files: MAX_MAX_FILES + 1 }).success)
check('schema rejects unknown keys', !schema.safeParse({ pattern: 'x' }).success)

check(
  'getPath defaults to the working directory',
  typeof RepoMapTool.getPath?.({}) === 'string',
)
check(
  'getPath resolves the requested directory',
  RepoMapTool.getPath?.({ path: root }) === expandPath(root),
)

const validateMissing = await RepoMapTool.validateInput?.({ path: join(root, 'nope') })
check(
  'validateInput rejects a missing directory',
  validateMissing?.result === false && validateMissing.errorCode === 1,
)
const validateFile = await RepoMapTool.validateInput?.({ path: join(root, 'src/a.ts') })
check(
  'validateInput rejects a file path',
  validateFile?.result === false && validateFile.errorCode === 2,
)
const validateDir = await RepoMapTool.validateInput?.({ path: root })
check('validateInput accepts a directory', validateDir?.result === true)

// Real invocation through the tool contract.
const appState = getDefaultAppState()
const context = {
  readFileState: new Map(),
  getAppState: () => appState,
  setAppState: () => {},
  abortController: new AbortController(),
} as unknown as ToolUseContext
const toolResult = await RepoMapTool.call({ path: root, query: 'src/a.ts' }, context)
check('tool call maps the requested directory', toolResult.data.root === root)
check(
  'tool call returns the located file',
  toolResult.data.entries.length === 1 &&
    toolResult.data.entries[0]?.path === 'src/a.ts',
)
check(
  'tool result block carries the rendered text',
  RepoMapTool.mapToolResultToToolResultBlockParam(toolResult.data, 'tool-1')
    .content === toolResult.data.text,
)

rmSync(root, { recursive: true, force: true })
clearRepoMapCache()

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
