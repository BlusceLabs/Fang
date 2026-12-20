/**
 * Checks for SessionSearch: query engine, JSONL parsing, search/list/read
 * paging and the tool wrapper. Uses temporary transcript files only.
 *
 *   bun scripts/check-session-search.ts
 */
import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { evaluateQuery, parseQuery } from '../src/services/sessionSearch/query.js'
import { readSession, searchSessions } from '../src/services/sessionSearch/index.js'
import type { ToolUseContext } from '../src/Tool.js'
import { SessionSearchTool } from '../src/tools/SessionSearchTool/SessionSearchTool.js'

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

// ── Query engine ───────────────────────────────────────────────────────────
const matches = (query: string, text: string): boolean => {
  const node = parseQuery(query)
  if (!node) return false
  return evaluateQuery(node, text.toLowerCase())
}
check('defaults to OR across words', matches('alpha beta', 'only beta here'))
check('AND requires both words', !matches('alpha AND beta', 'only beta here'))
check('AND matches when both present', matches('alpha AND beta', 'alpha and beta'))
check('NOT excludes a word', matches('alpha -beta', 'alpha gamma'))
check('NOT excludes matching text', !matches('alpha -beta', 'alpha beta'))
check('quoted phrase matches only exact sequence', matches('"alpha beta"', 'x alpha beta y'))
check('quoted phrase rejects split words', !matches('"alpha beta"', 'alpha x beta'))
check('prefix* matches word prefixes', matches('quan*', 'quantum mechanics'))
check('parentheses group clauses', matches('(alpha OR gamma) AND beta', 'gamma beta'))
check('parseQuery returns null for empty-ish input', parseQuery('   ') === null)

// ── Fixture transcripts ────────────────────────────────────────────────────
const root = join(tmpdir(), `fang-session-search-check-${Date.now()}`)
const configDir = join(root, 'config')
const projectsRoot = join(configDir, 'projects')
const projectA = join(projectsRoot, 'project-a')
const projectB = join(projectsRoot, 'project-b')
mkdirSync(projectA, { recursive: true })
mkdirSync(projectB, { recursive: true })
process.env.FANG_CONFIG_DIR = configDir

const sessionA = '11111111-1111-4111-8111-111111111111'
const sessionB = '22222222-2222-4222-8222-222222222222'
const sessionC = '33333333-3333-4333-8333-333333333333'
const cwdA = 'C:\\Work\\ProjectA'
const cwdB = 'C:\\Work\\ProjectB'

type Row = Record<string, unknown>
const writeSession = (dir: string, id: string, rows: Row[]): string => {
  const path = join(dir, `${id}.jsonl`)
  writeFileSync(path, rows.map(row => JSON.stringify(row)).join('\n') + '\n', 'utf8')
  return path
}
const stamp = (minute: number): string =>
  `2026-12-16T10:${String(minute).padStart(2, '0')}:00.000Z`
const user = (
  uuid: string,
  parentUuid: string | null,
  sessionId: string,
  cwd: string,
  minute: number,
  content: unknown,
  extra: Row = {},
): Row => ({
  parentUuid,
  isSidechain: false,
  type: 'user',
  message: { role: 'user', content },
  uuid,
  timestamp: stamp(minute),
  cwd,
  sessionId,
  ...extra,
})
const assistant = (
  uuid: string,
  parentUuid: string | null,
  sessionId: string,
  cwd: string,
  minute: number,
  content: unknown,
): Row => ({
  parentUuid,
  isSidechain: false,
  type: 'assistant',
  message: { role: 'assistant', content },
  uuid,
  timestamp: stamp(minute),
  cwd,
  sessionId,
})

// Session A: active chain with a tool call, a meta message and a dead branch.
const pathA = writeSession(projectA, sessionA, [
  user('u1', null, sessionA, cwdA, 1, 'How do we configure the flux capacitor?'),
  assistant('a1', 'u1', sessionA, cwdA, 2, [
    { type: 'text', text: 'Use the quantum flux capacitor.' },
    { type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: 'a.ts' } },
  ]),
  // Dead branch entry: child of u1, not on the path to the final leaf.
  assistant('dead1', 'u1', sessionA, cwdA, 3, [
    { type: 'text', text: 'obsolete branch says kumquat' },
  ]),
  user('tr1', 'a1', sessionA, cwdA, 4, [
    { type: 'tool_result', tool_use_id: 'toolu_1', content: 'alpha beta contents' },
  ]),
  user('u2', 'tr1', sessionA, cwdA, 5, 'Now deploy the banana release'),
  user('meta1', 'u2', sessionA, cwdA, 6, 'hidden meta note marzipan', {
    isMeta: true,
  }),
  assistant('a2', 'meta1', sessionA, cwdA, 7, [
    { type: 'text', text: 'Deploying banana with flux drive now.' },
  ]),
  { type: 'custom-title', sessionId: sessionA, customTitle: 'Flux Capacitor Setup' },
])
const oldTime = new Date('2026-12-15T09:00:00.000Z')
utimesSync(pathA, new Date(), new Date())

// Session B: older session in the same project.
const pathB = writeSession(projectA, sessionB, [
  user('b-u1', null, sessionB, cwdA, 10, 'Release checklist for v2'),
  assistant('b-a1', 'b-u1', sessionB, cwdA, 11, [
    { type: 'text', text: 'Run banana tests before ship.' },
  ]),
  { type: 'summary', leafUuid: 'b-a1', summary: 'Release checklist' },
])
utimesSync(pathB, oldTime, oldTime)

// Session C: another project (cwd differs from the project directory name).
const pathC = writeSession(projectB, sessionC, [
  user('c-u1', null, sessionC, cwdB, 20, 'Other project also uses flux capacitor'),
  assistant('c-a1', 'c-u1', sessionC, cwdB, 21, [
    { type: 'text', text: 'Confirmed in the other project.' },
  ]),
])

// ── Search / list ──────────────────────────────────────────────────────────
const base = { projectsDir: projectsRoot, projectDir: projectA }

const flux = await searchSessions({ ...base, query: 'flux' })
const fluxA = flux.results?.[0]
check(
  'search finds session A by message text and title (capped at 3 matches)',
  fluxA?.sessionId === sessionA &&
    fluxA.matches.length === 3 &&
    fluxA.matches.some(match => match.type === 'title') &&
    fluxA.matches.some(
      match =>
        match.messageId === 'u1' ||
        match.messageId === 'a1' ||
        match.messageId === 'a2',
    ),
  `${flux.results?.length ?? 0} result(s), matches=${fluxA?.matches.length ?? 0}`,
)

const dead = await searchSessions({ ...base, query: 'kumquat' })
check(
  'search follows the active branch and skips dead branches',
  dead.results !== undefined && dead.results.length === 0,
  `${dead.results?.length ?? 0} result(s)`,
)

const phrase = await searchSessions({ ...base, query: '"quantum flux"' })
check(
  'phrase search returns the matching message',
  phrase.results?.length === 1 &&
    phrase.results[0]?.matches.some(match => match.messageId === 'a1'),
  phrase.results?.[0]?.matches.map(match => match.messageId ?? 'title').join(','),
)

const boolean = await searchSessions({ ...base, query: 'banana NOT deploy' })
const booleanMatchesA = boolean.results?.find(result => result.sessionId === sessionA)
const booleanMatchesB = boolean.results?.find(result => result.sessionId === sessionB)
check(
  'boolean search honors NOT per message and finds both sessions',
  boolean.results?.length === 2 &&
    booleanMatchesA?.matches.length === 1 &&
    booleanMatchesA.matches[0]?.messageId === 'a2' &&
    booleanMatchesB?.matches.some(match => match.messageId === 'b-a1') === true,
  boolean.results
    ?.flatMap(result => result.matches.map(match => match.messageId ?? 'title'))
    .join(','),
)

const excluded = await searchSessions({ ...base, query: 'flux -banana' })
const excludedKeys = excluded.results
  ?.flatMap(result => result.matches.map(match => match.messageId ?? 'title'))
  .join(',')
check(
  'exclusion keeps only messages without the excluded word',
  excluded.results?.length === 1 &&
    excludedKeys?.includes('u1') === true &&
    excludedKeys?.includes('a2') === false,
  excludedKeys,
)

const scopeProject = await searchSessions({ ...base, query: 'capacitor' })
check(
  'project scope excludes other projects',
  scopeProject.results?.length === 1 &&
    scopeProject.results[0]?.sessionId === sessionA,
  scopeProject.results?.map(result => result.sessionId).join(','),
)

const scopeAll = await searchSessions({
  ...base,
  query: 'capacitor',
  scope: 'all',
})
check(
  'scope all includes other projects',
  scopeAll.results?.length === 2 &&
    scopeAll.results.some(result => result.sessionId === sessionC),
  scopeAll.results?.map(result => result.sessionId).join(','),
)

const directoryFilter = await searchSessions({
  projectsDir: projectsRoot,
  scope: 'all',
  query: 'flux',
  directory: 'c:\\work\\projectb',
})
// Windows paths are case-insensitive; POSIX paths are not, so the same
// filter is expected to match only on Windows.
if (process.platform === 'win32') {
  check(
    'directory filter matches session cwd prefix case-insensitively on Windows',
    directoryFilter.results?.length === 1 &&
      directoryFilter.results[0]?.sessionId === sessionC,
    directoryFilter.results?.map(result => result.sessionId).join(','),
  )
} else {
  check(
    'directory filter is case-sensitive on POSIX',
    directoryFilter.results?.length === 0,
    directoryFilter.results?.map(result => result.sessionId).join(','),
  )
  const exactCase = await searchSessions({
    projectsDir: projectsRoot,
    scope: 'all',
    query: 'flux',
    directory: 'C:\\Work\\ProjectB',
  })
  check(
    'directory filter matches the exact cwd prefix',
    exactCase.results?.length === 1 && exactCase.results[0]?.sessionId === sessionC,
    exactCase.results?.map(result => result.sessionId).join(','),
  )
}

const singleSession = await searchSessions({
  ...base,
  query: 'banana',
  sessionId: sessionB,
})
check(
  'sessionId restricts search to one session',
  singleSession.results?.length === 1 &&
    singleSession.results[0]?.sessionId === sessionB,
  singleSession.results?.map(result => result.sessionId).join(','),
)

const listed = await searchSessions({ ...base })
check(
  'listing returns recent sessions newest first with custom title',
  listed.sessions?.length === 2 &&
    listed.sessions[0]?.sessionId === sessionA &&
    listed.sessions[0]?.title === 'Flux Capacitor Setup' &&
    listed.sessions[1]?.title === 'Release checklist',
  listed.sessions?.map(session => `${session.sessionId.slice(0, 4)}:${session.title}`).join(' | '),
)

const page = await searchSessions({ ...base, limit: 1, offset: 0 })
const page2 = await searchSessions({ ...base, limit: 1, offset: 1 })
check(
  'listing honors limit/offset and next cursor',
  page.sessions?.length === 1 &&
    page.sessions[0]?.sessionId === sessionA &&
    page.next === 1 &&
    page2.sessions?.length === 1 &&
    page2.sessions[0]?.sessionId === sessionB &&
    page2.next === undefined,
  `next=${page.next}, page2=${page2.sessions?.[0]?.sessionId}`,
)

// ── Read / paging ──────────────────────────────────────────────────────────
const newest = await readSession({
  projectsDir: projectsRoot,
  sessionId: sessionA,
  limit: 10,
})
check(
  'read default hides meta messages and merges tool results into calls',
  newest.messages.length === 4 &&
    newest.messages[0]?.messageId === 'u1' &&
    newest.messages[1]?.messageId === 'a1' &&
    Array.isArray(newest.messages[1]?.calls) &&
    typeof newest.messages[1]?.calls?.[0] === 'string' &&
    newest.messages[1]?.calls?.[0].includes('Read(') === true &&
    newest.messages[1]?.calls?.[0].includes('truncated') === false &&
    newest.messages.some(message => message.text?.includes('hidden meta')) === false,
  newest.messages.map(message => message.messageId).join(','),
)

const fullRead = await readSession({
  projectsDir: projectsRoot,
  sessionId: sessionA,
  limit: 10,
  full: true,
})
const fullAssistant = fullRead.messages.find(message => message.messageId === 'a1')
const fullCall = fullAssistant?.calls?.[0]
check(
  'full read includes meta messages and tool input/output detail',
  fullRead.messages.length === 5 &&
    fullRead.messages.some(message => message.text?.includes('hidden meta')) &&
    typeof fullCall === 'object' &&
    fullCall.name === 'Read' &&
    fullCall.input.includes('a.ts') &&
    fullCall.output === 'alpha beta contents',
  typeof fullCall === 'object' ? `${fullCall.name} -> ${fullCall.output}` : String(fullCall),
)

const beforePage = await readSession({
  projectsDir: projectsRoot,
  sessionId: sessionA,
  messageId: 'a2',
  direction: 'before',
  limit: 2,
})
const beforePage2 = await readSession({
  projectsDir: projectsRoot,
  sessionId: sessionA,
  messageId: beforePage.older ?? '',
  direction: 'before',
  limit: 2,
})
check(
  'before paging excludes anchor and returns an older cursor',
  beforePage.messages.map(message => message.messageId).join(',') === 'a1,u2' &&
    beforePage.older === 'a1' &&
    beforePage.newer === 'u2' &&
    beforePage2.messages.map(message => message.messageId).join(',') === 'u1' &&
    beforePage2.older === undefined,
  `${beforePage.messages.map(message => message.messageId).join(',')} older=${beforePage.older} -> ${beforePage2.messages.map(message => message.messageId).join(',')}`,
)

const afterPage = await readSession({
  projectsDir: projectsRoot,
  sessionId: sessionA,
  messageId: 'u1',
  direction: 'after',
  limit: 2,
})
const afterPage2 = await readSession({
  projectsDir: projectsRoot,
  sessionId: sessionA,
  messageId: afterPage.newer ?? '',
  direction: 'after',
  limit: 2,
})
check(
  'after paging continues from the newer cursor without repeats',
  afterPage.messages.map(message => message.messageId).join(',') === 'a1,u2' &&
    afterPage.newer === 'u2' &&
    afterPage2.messages.map(message => message.messageId).join(',') === 'a2' &&
    afterPage2.newer === undefined,
  `${afterPage.messages.map(message => message.messageId).join(',')} -> ${afterPage2.messages.map(message => message.messageId).join(',')}`,
)

const aroundPage = await readSession({
  projectsDir: projectsRoot,
  sessionId: sessionA,
  messageId: 'u2',
  direction: 'around',
  limit: 3,
})
check(
  'around paging centers on the anchor and only sets cursors when more exist',
  aroundPage.messages.map(message => message.messageId).join(',') === 'a1,u2,a2' &&
    aroundPage.older === 'a1' &&
    aroundPage.newer === undefined,
  `${aroundPage.messages.map(message => message.messageId).join(',')} older=${aroundPage.older} newer=${aroundPage.newer}`,
)

const oldestAfter = await readSession({
  projectsDir: projectsRoot,
  sessionId: sessionA,
  direction: 'after',
  limit: 2,
})
check(
  'after without anchor starts from the oldest message',
  oldestAfter.messages.map(message => message.messageId).join(',') === 'u1,a1' &&
    oldestAfter.newer === 'a1' &&
    oldestAfter.older === undefined,
  oldestAfter.messages.map(message => message.messageId).join(','),
)

let sessionNotFound = false
try {
  await readSession({ projectsDir: projectsRoot, sessionId: sessionB.replace('2', '9') })
} catch (error) {
  sessionNotFound =
    error instanceof Error && error.message.startsWith('Session not found')
}
check('read reports unknown sessions', sessionNotFound)

let messageNotFound = false
try {
  await readSession({
    projectsDir: projectsRoot,
    sessionId: sessionA,
    messageId: 'nope',
  })
} catch (error) {
  messageNotFound =
    error instanceof Error && error.message.includes('Message nope not found')
}
check('read reports unknown message anchors', messageNotFound)

// ── Tool wrapper ───────────────────────────────────────────────────────────
const mockContext = {
  abortController: new AbortController(),
} as unknown as ToolUseContext
const toolSearch = await SessionSearchTool.call(
  { action: 'search', query: 'flux', scope: 'all' },
  mockContext,
  undefined,
  undefined as never,
)
check(
  'tool call runs a search over the configured projects directory',
  toolSearch.data.action === 'search' &&
    toolSearch.data.results !== undefined &&
    toolSearch.data.results.length >= 1,
  `${toolSearch.data.results?.length ?? 0} result(s)`,
)
const renderedSearch = SessionSearchTool.mapToolResultToToolResultBlockParam(
  toolSearch.data,
  'tool-1',
)
check(
  'tool search result text includes session and message ids',
  typeof renderedSearch.content === 'string' &&
    renderedSearch.content.includes(sessionA) &&
    renderedSearch.content.includes('messageId'),
  typeof renderedSearch.content === 'string'
    ? renderedSearch.content.split('\n')[0]
    : '',
)

const toolRead = await SessionSearchTool.call(
  { action: 'read', session_id: sessionA, limit: 2, full: false },
  mockContext,
  undefined,
  undefined as never,
)
const renderedRead = SessionSearchTool.mapToolResultToToolResultBlockParam(
  toolRead.data,
  'tool-2',
)
check(
  'tool read returns summaries and readable text with cursors',
  toolRead.data.action === 'read' &&
    toolRead.data.session?.sessionId === sessionA &&
    toolRead.data.messages?.length === 2 &&
    typeof renderedRead.content === 'string' &&
    renderedRead.content.includes('older cursor:') &&
    renderedRead.content.includes('messageId'),
  typeof renderedRead.content === 'string'
    ? renderedRead.content.split('\n').slice(0, 3).join(' | ')
    : '',
)

const invalid = await SessionSearchTool.validateInput(
  { action: 'read' },
  mockContext,
)
check(
  'validateInput requires session_id for read',
  invalid.result === false && invalid.message.includes('session_id'),
  invalid.result === false ? invalid.message : 'accepted',
)

void pathC
rmSync(root, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
