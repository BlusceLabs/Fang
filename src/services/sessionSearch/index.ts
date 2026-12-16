/**
 * Read-only search and paging over Fang's local session transcripts.
 *
 * Sessions are JSONL files under `<config>/projects/<sanitized-cwd>/<id>.jsonl`.
 * Search is deterministic lexical matching (no model, no index server) and
 * reads the active conversation chain from each file, including history from
 * before compaction.
 */
import { readdir, stat } from 'fs/promises'
import { basename, join } from 'path'
import { getOriginalCwd, getSessionProjectDir } from '../../bootstrap/state.js'
import { getProjectDir, getProjectsDir } from '../../utils/sessionStorage.js'
import { validateUuid } from '../../utils/uuid.js'
import {
  parseSessionFile,
  type ParsedSession,
  type ParsedToolCall,
} from './parse.js'
import {
  evaluateQuery,
  foldText,
  literalMatches,
  parseQuery,
  positiveLiterals,
  tokenizeWords,
  type PositiveLiteral,
  type QueryNode,
} from './query.js'
import type {
  SessionReadMessage,
  SessionReadOutput,
  SessionSearchMatch,
  SessionSearchOutput,
  SessionSearchResult,
  SessionSummary,
  ToolCallDetail,
} from './types.js'

export type { SessionReadMessage, SessionReadOutput, SessionSearchOutput, SessionSummary, ToolCallDetail } from './types.js'

const MAX_SESSION_FILES = 500
const MAX_SESSION_FILE_BYTES = 25 * 1024 * 1024
const MAX_MATCHES_PER_SESSION = 3
const MAX_STORED_MATCHES_PER_SESSION = 25
const MAX_SNIPPET_CHARS = 260
const MAX_TOOL_SUMMARY_CHARS = 120
const MAX_MESSAGE_TEXT_CHARS = 20_000
const MAX_FULL_MESSAGE_TEXT_CHARS = 50_000

type SessionFile = {
  sessionId: string
  filePath: string
  mtimeMs: number
}

type CandidateOptions = {
  projectsDir?: string
  projectDir?: string
  scope?: 'project' | 'all'
  sessionId?: string
  signal?: AbortSignal
}

export type SearchSessionsOptions = CandidateOptions & {
  query?: string
  directory?: string
  limit?: number
  offset?: number
}

export type ReadSessionOptions = CandidateOptions & {
  sessionId: string
  messageId?: string
  direction?: 'around' | 'before' | 'after'
  limit?: number
  full?: boolean
}

function checkAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new Error('Session search aborted')
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.floor(value)))
}

async function listProjectDirs(root: string): Promise<string[]> {
  try {
    const dirents = await readdir(root, { withFileTypes: true })
    return dirents
      .filter(dirent => dirent.isDirectory())
      .map(dirent => join(root, dirent.name))
  } catch {
    return []
  }
}

async function resolveProjectDirs(
  options: CandidateOptions,
): Promise<string[]> {
  const projectsRoot = options.projectsDir ?? getProjectsDir()
  if (options.sessionId) {
    const dirs = await listProjectDirs(projectsRoot)
    if (options.projectDir && !dirs.includes(options.projectDir)) {
      dirs.unshift(options.projectDir)
    }
    return dirs
  }
  if (options.scope === 'all') {
    return listProjectDirs(projectsRoot)
  }
  const projectDir =
    options.projectDir ??
    getSessionProjectDir() ??
    getProjectDir(getOriginalCwd())
  return [projectDir]
}

async function collectSessionFiles(
  options: CandidateOptions,
): Promise<SessionFile[]> {
  const dirs = await resolveProjectDirs(options)
  const files: SessionFile[] = []
  const seen = new Set<string>()
  for (const dir of dirs) {
    checkAborted(options.signal)
    let dirents
    try {
      dirents = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    const names: Array<{ sessionId: string; filePath: string }> = []
    for (const dirent of dirents) {
      if (!dirent.isFile() || !dirent.name.endsWith('.jsonl')) continue
      const sessionId = validateUuid(basename(dirent.name, '.jsonl'))
      if (!sessionId) continue
      if (options.sessionId && sessionId !== options.sessionId) continue
      names.push({ sessionId, filePath: join(dir, dirent.name) })
    }
    for (const { sessionId, filePath } of names) {
      if (seen.has(filePath)) continue
      seen.add(filePath)
      try {
        const info = await stat(filePath)
        if (!info.isFile() || info.size > MAX_SESSION_FILE_BYTES) continue
        files.push({ sessionId, filePath, mtimeMs: info.mtimeMs })
      } catch {
        // Skip unreadable files.
      }
    }
  }
  files.sort((left, right) => right.mtimeMs - left.mtimeMs)
  return files.slice(0, MAX_SESSION_FILES)
}

function toSummary(session: ParsedSession): SessionSummary {
  return {
    sessionId: session.sessionId,
    title: session.title,
    directory: session.directory,
    created: session.created,
    updated: session.updated,
  }
}

function normalizeDirectory(value: string): string {
  const normalized = value
    .trim()
    .replaceAll('\\', '/')
    .replace(/\/+$/, '')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

function matchesDirectory(sessionDirectory: string, filter?: string): boolean {
  if (!filter) return true
  if (!sessionDirectory) return false
  const candidate = normalizeDirectory(sessionDirectory)
  const wanted = normalizeDirectory(filter)
  return candidate === wanted || candidate.startsWith(`${wanted}/`)
}

function makeSnippet(text: string, literals: readonly PositiveLiteral[]): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (clean.length <= MAX_SNIPPET_CHARS) return clean
  const lower = clean.toLowerCase()
  let position = -1
  for (const literal of literals) {
    const index = lower.indexOf(literal.value)
    if (index !== -1 && (position === -1 || index < position)) position = index
  }
  if (position === -1) position = 0
  const context = 100
  let start = Math.max(0, position - context)
  let end = Math.min(clean.length, start + MAX_SNIPPET_CHARS)
  if (end - start < MAX_SNIPPET_CHARS) {
    start = Math.max(0, end - MAX_SNIPPET_CHARS)
  }
  return `${start > 0 ? '…' : ''}${clean.slice(start, end)}${end < clean.length ? '…' : ''}`
}

function capText(value: string, max: number): string {
  if (value.length <= max) return value
  return `${value.slice(0, max)}…[truncated ${value.length - max} chars]`
}

function formatCalls(
  calls: readonly ParsedToolCall[],
  full: boolean,
): Array<string | ToolCallDetail> {
  if (full) {
    return calls.map(call => ({
      name: call.name,
      input: call.input,
      ...(call.output !== undefined ? { output: call.output } : {}),
      ...(call.error !== undefined ? { error: call.error } : {}),
    }))
  }
  return calls.map(call => {
    const args = call.input.replace(/\s+/g, ' ').trim()
    return `${call.name}(${capText(args, MAX_TOOL_SUMMARY_CHARS)})${call.error ? ' - error' : ''}`
  })
}

function formatReadMessage(
  message: ParsedSession['messages'][number],
  full: boolean,
): SessionReadMessage {
  const typed: SessionReadMessage = {
    messageId: message.messageId,
    type: message.type,
    timestamp: message.timestamp,
  }
  if (message.text.trim()) {
    typed.text = capText(
      message.text,
      full ? MAX_FULL_MESSAGE_TEXT_CHARS : MAX_MESSAGE_TEXT_CHARS,
    )
  }
  if (message.calls.length > 0) {
    typed.calls = formatCalls(message.calls, full)
  }
  return typed
}

type MatchCandidate = {
  match: SessionSearchMatch
  matchedKeys: string[]
}

type SessionAccumulator = {
  session: ParsedSession
  matches: MatchCandidate[]
  totalMatched: number
}

async function listSessions(
  options: SearchSessionsOptions,
): Promise<SessionSearchOutput> {
  const files = await collectSessionFiles(options)
  const offset = Math.max(0, Math.floor(options.offset ?? 0))
  const limit = clamp(options.limit ?? 20, 1, 100)
  const matching: ParsedSession[] = []
  for (const file of files) {
    checkAborted(options.signal)
    try {
      const session = await parseSessionFile(file.filePath, file.sessionId, {
        withMessages: false,
      })
      if (!matchesDirectory(session.directory, options.directory)) continue
      matching.push(session)
    } catch {
      // Skip corrupt or unreadable session files.
    }
  }
  matching.sort((left, right) => right.updatedMs - left.updatedMs)
  const page = matching.slice(offset, offset + limit)
  const next = offset + limit < matching.length ? offset + limit : undefined
  return {
    sessions: page.map(toSummary),
    ...(next !== undefined ? { next } : {}),
  }
}

function evaluateText(
  node: QueryNode,
  literals: readonly PositiveLiteral[],
  text: string,
): string[] | null {
  const folded = foldText(text)
  const tokens = tokenizeWords(folded)
  const matchedKeys = literals
    .filter(literal => literalMatches(literal, folded, tokens))
    .map(literal => literal.key)
  if (matchedKeys.length === 0) return null
  if (!evaluateQuery(node, folded, tokens)) return null
  return matchedKeys
}

/**
 * Search past sessions, or list them most-recently-updated first when no
 * query is given.
 */
export async function searchSessions(
  options: SearchSessionsOptions,
): Promise<SessionSearchOutput> {
  const query = options.query?.trim()
  if (!query) return listSessions(options)
  const node = parseQuery(query)
  if (!node) return { results: [] }
  const literals = positiveLiterals(node)
  if (literals.length === 0) return { results: [] }

  const files = await collectSessionFiles(options)
  const limit = clamp(options.limit ?? 5, 1, 20)
  const accumulators: SessionAccumulator[] = []
  const documentFrequency = new Map<string, number>()
  let totalDocuments = 0

  for (const file of files) {
    checkAborted(options.signal)
    let session: ParsedSession
    try {
      session = await parseSessionFile(file.filePath, file.sessionId, {
        withMessages: true,
      })
    } catch {
      continue
    }
    if (!matchesDirectory(session.directory, options.directory)) continue

    const candidates: MatchCandidate[] = []
    let totalMatched = 0

    const titleKeys = evaluateText(node, literals, session.title)
    if (titleKeys) {
      candidates.push({
        match: {
          type: 'title',
          timestamp: session.created,
          snippet: makeSnippet(session.title, literals),
        },
        matchedKeys: titleKeys,
      })
      totalMatched++
    }

    for (const message of session.messages) {
      if (message.isMeta || !message.text.trim()) continue
      const matched = evaluateText(node, literals, message.text)
      if (!matched) continue
      totalDocuments++
      for (const key of matched) {
        documentFrequency.set(key, (documentFrequency.get(key) ?? 0) + 1)
      }
      totalMatched++
      if (candidates.length < MAX_STORED_MATCHES_PER_SESSION) {
        candidates.push({
          match: {
            messageId: message.messageId,
            type: message.type,
            timestamp: message.timestamp,
            snippet: makeSnippet(message.text, literals),
          },
          matchedKeys: matched,
        })
      }
    }
    if (totalMatched > 0) {
      accumulators.push({ session, matches: candidates, totalMatched })
    }
  }

  const idf = (key: string): number => {
    const df = documentFrequency.get(key) ?? 0
    return Math.log(1 + totalDocuments / (1 + df)) + 1
  }

  const results: Array<SessionSearchResult & { updatedMs: number }> = []
  for (const accumulator of accumulators) {
    const scored = accumulator.matches
      .map(candidate => {
        const score = candidate.matchedKeys.reduce(
          (sum, key) => sum + idf(key) * (candidate.match.type === 'title' ? 2 : 1),
          0,
        )
        return { candidate, score }
      })
      .sort((left, right) => right.score - left.score)
    const top = scored.slice(0, MAX_MATCHES_PER_SESSION)
    const sessionScore = scored
      .slice(0, MAX_MATCHES_PER_SESSION)
      .reduce((sum, entry) => sum + entry.score, 0)
    results.push({
      ...toSummary(accumulator.session),
      matches: top.map(entry => entry.candidate.match),
      score: Math.round(sessionScore * 100) / 100,
      updatedMs: accumulator.session.updatedMs,
    })
  }

  results.sort(
    (left, right) =>
      right.score - left.score || right.updatedMs - left.updatedMs,
  )
  return {
    results: results.slice(0, limit).map(result => ({
      sessionId: result.sessionId,
      title: result.title,
      directory: result.directory,
      created: result.created,
      updated: result.updated,
      matches: result.matches,
      score: result.score,
    })),
  }
}

/**
 * Read messages from one session around/before/after a message UUID, or from
 * the newest/oldest end. Returned `older`/`newer` cursors page without repeats.
 */
export async function readSession(
  options: ReadSessionOptions,
): Promise<SessionReadOutput> {
  if (!validateUuid(options.sessionId)) {
    throw new Error(`Session not found: ${options.sessionId}`)
  }
  const files = await collectSessionFiles(options)
  const file = files.find(candidate => candidate.sessionId === options.sessionId)
  if (!file) throw new Error(`Session not found: ${options.sessionId}`)
  const session = await parseSessionFile(file.filePath, file.sessionId, {
    withMessages: true,
  })

  const full = options.full === true
  const messages = session.messages.filter(
    message => full || !message.isMeta,
  )
  const limit = clamp(options.limit ?? 7, 1, 50)
  const direction = options.direction ?? 'around'

  let anchorIndex = -1
  if (options.messageId) {
    anchorIndex = messages.findIndex(
      message => message.messageId === options.messageId,
    )
    if (anchorIndex === -1) {
      throw new Error(
        `Message ${options.messageId} not found in session ${options.sessionId}`,
      )
    }
  }

  let page: ParsedSession['messages'] = []
  let older: string | undefined
  let newer: string | undefined

  if (direction === 'after') {
    const start = anchorIndex === -1 ? 0 : anchorIndex + 1
    const rows = messages.slice(start, start + limit + 1)
    page = rows.slice(0, limit)
    const anchor = anchorIndex === -1 ? undefined : messages[anchorIndex]
    older = anchor ? (page[0]?.messageId ?? anchor.messageId) : undefined
    newer = rows.length > limit ? page.at(-1)?.messageId : undefined
  } else if (anchorIndex !== -1 && direction === 'around') {
    const beforeCount = Math.floor((limit - 1) / 2)
    const afterCount = limit - 1 - beforeCount
    const start = Math.max(0, anchorIndex - beforeCount)
    const end = Math.min(messages.length, anchorIndex + 1 + afterCount)
    page = messages.slice(start, end)
    older = start > 0 ? page[0]?.messageId : undefined
    newer = end < messages.length ? page.at(-1)?.messageId : undefined
  } else if (anchorIndex !== -1) {
    // direction === 'before' with an anchor
    const start = Math.max(0, anchorIndex - limit)
    const rows = messages.slice(Math.max(0, anchorIndex - limit - 1), anchorIndex)
    page = rows.slice(rows.length - (anchorIndex - start))
    const anchor = messages[anchorIndex]!
    older = rows.length > limit ? page[0]?.messageId : undefined
    newer = page.at(-1)?.messageId ?? anchor.messageId
  } else {
    // Newest page for around/before without an anchor.
    const start = Math.max(0, messages.length - (limit + 1))
    const rows = messages.slice(start)
    page = rows.slice(rows.length > limit ? 1 : 0)
    older = rows.length > limit ? page[0]?.messageId : undefined
    newer = undefined
  }

  return {
    session: toSummary(session),
    ...(older !== undefined ? { older } : {}),
    ...(newer !== undefined ? { newer } : {}),
    messages: page.map(message => formatReadMessage(message, full)),
  }
}
