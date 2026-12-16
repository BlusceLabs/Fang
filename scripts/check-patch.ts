/**
 * Checks for the Patch tool: parser, hunk derivation and a real multi-file
 * apply/rollback against a temporary directory.
 *
 *   bun scripts/check-patch.ts
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { getDefaultAppState } from '../src/state/AppStateStore.js'
import type { ToolUseContext } from '../src/Tool.js'
import { PatchTool } from '../src/tools/PatchTool/PatchTool.js'
import { deriveUpdate, parsePatch } from '../src/tools/PatchTool/patch.js'
import { FileStateCache } from '../src/utils/fileStateCache.js'

Object.assign(globalThis, { MACRO: { VERSION: 'test' } })
process.env.NODE_ENV = 'test'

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

// ── Parsing ────────────────────────────────────────────────────────────────
const parsed = parsePatch(
  [
    '*** Begin Patch',
    '*** Add File: hello.txt',
    '+Hello world',
    '*** Update File: src/app.py',
    '*** Move to: src/main.py',
    '@@ def greet():',
    '-print("Hi")',
    '+print("Hello, world!")',
    '*** Delete File: obsolete.txt',
    '*** End Patch',
  ].join('\n'),
)
check(
  'parses add, update+move and delete hunks in one patch',
  parsed.ok &&
    parsed.hunks.length === 3 &&
    parsed.hunks[0]?.type === 'add' &&
    parsed.hunks[1]?.type === 'update' &&
    parsed.hunks[1].movePath === 'src/main.py' &&
    parsed.hunks[2]?.type === 'delete',
  parsed.ok ? `${parsed.hunks.length} hunks` : parsed.message,
)

const missingBegin = parsePatch('*** Add File: a\n+x\n*** End Patch')
check(
  'rejects a patch without Begin marker',
  !missingBegin.ok && missingBegin.message.includes('Begin Patch'),
  missingBegin.ok ? 'accepted' : missingBegin.message,
)

const badAddLine = parsePatch(
  '*** Begin Patch\n*** Add File: a\nnot prefixed\n*** End Patch',
)
check(
  'rejects an Add File body line without +',
  !badAddLine.ok && badAddLine.message.includes('expected a line starting'),
  badAddLine.ok ? 'accepted' : badAddLine.message,
)

const emptyUpdate = parsePatch(
  '*** Begin Patch\n*** Update File: a\n@@\n*** End Patch',
)
check(
  'rejects an empty update hunk',
  !emptyUpdate.ok,
  emptyUpdate.ok ? 'accepted' : emptyUpdate.message,
)

const moveDest = parsePatch(
  '*** Begin Patch\n*** Update File: a\n*** Move to: \n@@\n x\n*** End Patch',
)
check('rejects an empty move destination', !moveDest.ok)

const crlf = parsePatch(
  '*** Begin Patch\r\n*** Add File: a\r\n+one\r\n+two\r\n*** End Patch\r\n',
)
check(
  'normalizes CRLF patch text',
  crlf.ok &&
    crlf.hunks.length === 1 &&
    crlf.hunks[0]?.type === 'add' &&
    crlf.hunks[0].contents === 'one\ntwo\n',
)

const heredoc = parsePatch(
  "cat <<'EOF'\n*** Begin Patch\n*** Add File: a\n+x\n*** End Patch\nEOF",
)
check(
  'strips shell heredoc wrapper',
  heredoc.ok && heredoc.hunks.length === 1,
  heredoc.ok ? 'ok' : heredoc.message,
)

// ── Hunk application ───────────────────────────────────────────────────────
const basic = deriveUpdate(
  'a.ts',
  [{ oldLines: ['const a = 1'], newLines: ['const a = 2'] }],
  'const a = 1\nconst b = 3\n',
)
check(
  'applies a basic update chunk',
  basic === 'const a = 2\nconst b = 3\n',
  JSON.stringify(basic),
)

const multi = deriveUpdate(
  'a.ts',
  [
    { oldLines: ['const a = 1'], newLines: ['let a = 1'] },
    {
      changeContext: 'function two() {',
      oldLines: ['  return 2'],
      newLines: ['  return 20'],
    },
  ],
  'const a = 1\nfunction one() {\n  return 1\n}\nfunction two() {\n  return 2\n}\n',
)
check(
  'applies multiple chunks with @@ context in forward order',
  multi ===
    'let a = 1\nfunction one() {\n  return 1\n}\nfunction two() {\n  return 20\n}\n',
  JSON.stringify(multi),
)

const tolerant = deriveUpdate(
  'a.txt',
  [{ oldLines: ["it's fine   "], newLines: ['it is fine'] }],
  'it\u2019s fine\nnext\n',
)
check(
  'tolerates curly quotes and trailing whitespace in context',
  tolerant === 'it is fine\nnext\n',
  JSON.stringify(tolerant),
)

const eof = deriveUpdate(
  'a.txt',
  [
    {
      oldLines: ['last'],
      newLines: ['last', 'appended'],
      endOfFile: true,
    },
  ],
  'first\nlast\n',
)
check(
  'anchors a chunk to end of file',
  eof === 'first\nlast\nappended\n',
  JSON.stringify(eof),
)

const insertEnd = deriveUpdate(
  'a.txt',
  [{ oldLines: [], newLines: ['added'] }],
  'one\ntwo\n',
)
check(
  'inserts +only chunk at end of file',
  insertEnd === 'one\ntwo\nadded\n',
  JSON.stringify(insertEnd),
)

let failedAsExpected = false
try {
  deriveUpdate(
    'a.ts',
    [{ oldLines: ['does not exist'], newLines: ['x'] }],
    'const a = 1\n',
  )
} catch (error) {
  failedAsExpected =
    error instanceof Error &&
    error.message.includes('Failed to find expected lines in a.ts')
}
check('reports missing expected lines', failedAsExpected)

const bom = deriveUpdate(
  'a.ts',
  [{ oldLines: ['const a = 1'], newLines: ['const a = 2'] }],
  '\uFEFFconst a = 1\n',
)
check('preserves BOM', bom === '\uFEFFconst a = 2\n', JSON.stringify(bom))

// ── Real tool apply ────────────────────────────────────────────────────────
const root = join(tmpdir(), `fang-patch-check-${Date.now()}`)
mkdirSync(join(root, 'src'), { recursive: true })
const appPath = join(root, 'src', 'app.py')
const deletePath = join(root, 'obsolete.txt')
writeFileSync(appPath, 'def greet():\n    print("Hi")\n', 'utf8')
writeFileSync(deletePath, 'old\n', 'utf8')

const readState = new FileStateCache(100, 10_000_000)
readState.set(appPath, {
  content: 'def greet():\n    print("Hi")\n',
  timestamp: Number.MAX_SAFE_INTEGER,
  offset: 1,
  limit: undefined,
})
readState.set(deletePath, {
  content: 'old\n',
  timestamp: Number.MAX_SAFE_INTEGER,
  offset: 1,
  limit: undefined,
})

const appState = getDefaultAppState()
// Allow all edits by using bypass permissions mode for the apply test.
appState.toolPermissionContext = {
  ...appState.toolPermissionContext,
  mode: 'bypassPermissions',
}
const context = {
  readFileState: readState,
  getAppState: () => appState,
  setAppState: () => {},
  updateFileHistoryState: () => {},
  abortController: new AbortController(),
} as unknown as ToolUseContext

const patchText = [
  '*** Begin Patch',
  `*** Add File: ${join(root, 'nested', 'hello.txt')}`,
  '+Hello world',
  `*** Update File: ${appPath}`,
  '*** Move to: ' + join(root, 'src', 'main.py'),
  '@@ def greet():',
  '-    print("Hi")',
  '+    print("Hello, world!")',
  `*** Delete File: ${deletePath}`,
  '*** End Patch',
].join('\n')

const validated = await PatchTool.validateInput({ patchText }, context)
check(
  'validateInput accepts a fresh, readable patch',
  validated.result === true,
  JSON.stringify(validated),
)

const permission = await PatchTool.checkPermissions(
  { patchText },
  context,
)
check(
  'checkPermissions asks when no rule allows the writes',
  permission.behavior === 'ask' &&
    Array.isArray(permission.suggestions) &&
    permission.suggestions.length > 0,
  permission.behavior,
)

const result = await PatchTool.call(
  { patchText },
  context,
  undefined,
  { uuid: 'check-message' } as never,
)
const movedPath = join(root, 'src', 'main.py')
check(
  'applies add, update+move and delete across files',
  result.data.files.length === 3 &&
    result.data.files.some(f => f.type === 'add') &&
    result.data.files.some(f => f.type === 'move') &&
    result.data.files.some(f => f.type === 'delete') &&
    readFileSync(join(root, 'nested', 'hello.txt'), 'utf8') === 'Hello world\n' &&
    readFileSync(movedPath, 'utf8') ===
      'def greet():\n    print("Hello, world!")\n' &&
    !existsSync(appPath) &&
    !existsSync(deletePath),
  result.data.summary.replace(/\n/g, '; '),
)

const summary = PatchTool.mapToolResultToToolResultBlockParam(
  result.data,
  'tool-1',
)
check(
  'maps results to readable tool_result lines',
  typeof summary.content === 'string' &&
    summary.content.includes('Added') &&
    summary.content.includes('Moved') &&
    summary.content.includes('Deleted'),
  String(summary.content).replace(/\n/g, '; '),
)

// Stale file (read content changed on disk) must be rejected before writing.
const stalePath = join(root, 'stale.txt')
writeFileSync(stalePath, 'old\n', 'utf8')
readState.set(stalePath, {
  content: 'old\n',
  timestamp: 0,
  offset: 1,
  limit: undefined,
})
const stalePatch = [
  '*** Begin Patch',
  `*** Update File: ${stalePath}`,
  '-old',
  '+new',
  '*** End Patch',
].join('\n')
const stale = await PatchTool.validateInput({ patchText: stalePatch }, context)
check(
  'rejects an update of a file not read since modification',
  stale.result === false &&
    stale.message.includes('unexpectedly modified'),
  stale.result === false ? stale.message : 'accepted',
)

// Patch with a failing second hunk must not leave the first hunk applied.
const atomicPath = join(root, 'atomic.txt')
writeFileSync(atomicPath, 'alpha\n', 'utf8')
readState.set(atomicPath, {
  content: 'alpha\n',
  timestamp: Number.MAX_SAFE_INTEGER,
  offset: 1,
  limit: undefined,
})
const failingPatch = [
  '*** Begin Patch',
  `*** Update File: ${atomicPath}`,
  '-alpha',
  '+beta',
  `*** Update File: ${join(root, 'missing.txt')}`,
  '-x',
  '+y',
  '*** End Patch',
].join('\n')
let rejected = false
try {
  await PatchTool.call(
    { patchText: failingPatch },
    context,
    undefined,
    { uuid: 'check-message' } as never,
  )
} catch {
  rejected = true
}
check(
  'rejects the whole patch before writing when a later hunk is invalid',
  rejected && readFileSync(atomicPath, 'utf8') === 'alpha\n',
)

// Missing read state must be rejected for updates.
const unreadPath = join(root, 'unread.txt')
writeFileSync(unreadPath, 'x\n', 'utf8')
const unreadPatch = [
  '*** Begin Patch',
  `*** Update File: ${unreadPath}`,
  '-x',
  '+y',
  '*** End Patch',
].join('\n')
const unread = await PatchTool.validateInput({ patchText: unreadPatch }, context)
check(
  'rejects updating a file that was never read',
  unread.result === false && unread.message.includes('has not been read'),
  unread.result === false ? unread.message : 'accepted',
)

rmSync(root, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
