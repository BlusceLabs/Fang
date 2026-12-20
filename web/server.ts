/**
 * Local web dashboard for Fang.
 *
 * A Bun.serve app with no build step: the page is inlined (ui.ts) so the
 * compiled binary needs no asset files. It reads session metadata, transcripts
 * and secret names - never values, never writing.
 *
 * Loopback by default. Binding elsewhere exposes session metadata to the
 * network, so the CLI requires an explicit flag for that.
 */
import type { Server } from 'bun'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join } from 'path'
import { getFangConfigHomeDir } from '../src/utils/envUtils.js'
import { isLoopbackHostname } from '../src/utils/baseUrl.js'
import { getFangEnvOverrides, setTokenEnvOverrides } from '../src/utils/fangEnv.js'
import { addRecentModel, getFavoriteModels, getRecentModels, toggleFavoriteModel } from '../src/utils/modelPreferences.js'
import {
  listSecretSummaries,
  redactSecretsText,
} from '../src/services/secrets/index.js'
import { logForDebugging } from '../src/utils/debug.js'
import { errorMessage } from '../src/utils/errors.js'
import { listSessionsImpl, type SessionInfo } from '../src/utils/listSessionsImpl.js'
import { getProjectsDir, loadTranscriptFile } from '../src/utils/sessionStorage.js'
import { searchSessions } from '../src/services/sessionSearch/index.js'
import page from './index.html'

export type DashboardOptions = {
  /** Interface to bind (default 127.0.0.1). */
  host?: string
  /** Port to bind; 0 picks a free one (the default). */
  port?: number
  /** How long a session listing stays cached, in ms (default 5000). */
  cacheTtlMs?: number
  /** CLI entrypoint a chat turn runs through (default: this checkout's). */
  cliEntry?: string
}

export type DashboardHandle = {
  host: string
  port: number
  url: string
  stop(): void
}

/** True for an address only this machine can reach. */
export function isLoopbackHost(host: string): boolean {
  return isLoopbackHostname(host)
}

/**
 * Whether the request's Host header may reach a server bound to `boundHost`.
 *
 * A malicious page can point its own hostname at 127.0.0.1 (DNS rebinding) and
 * talk to a local server, but it cannot change the Host header the browser
 * sends. Requiring a loopback Host while bound to loopback therefore keeps
 * cross-origin pages from reading responses. An explicitly exposed bind is the
 * operator's choice, so any Host is accepted there.
 */
export function isAllowedHost(
  hostHeader: string | null,
  boundHost: string,
): boolean {
  if (!isLoopbackHost(boundHost)) return true
  const name = (hostHeader ?? '')
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, '')
    .replace(/^\[|\]$/g, '')
  return name === '' || isLoopbackHost(name)
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

function sessionView(session: SessionInfo): Record<string, unknown> {
  return {
    id: session.sessionId,
    title:
      session.customTitle ||
      session.summary ||
      session.firstPrompt ||
      '(untitled)',
    summary: session.summary,
    firstPrompt: session.firstPrompt,
    cwd: session.cwd,
    branch: session.gitBranch,
    tag: session.tag,
    size: session.fileSize ?? 0,
    createdAt: session.createdAt,
    lastModified: session.lastModified,
  }
}

function matchesQuery(session: SessionInfo, query: string): boolean {
  const fields = [
    session.customTitle,
    session.summary,
    session.firstPrompt,
    session.cwd,
    session.gitBranch,
    session.sessionId,
    session.tag,
  ]
  return fields.some(value => value?.toLowerCase().includes(query))
}

const MAX_DETAIL_MESSAGES = 40
const MAX_MESSAGE_CHARS = 4_000
/** Cap on one exported transcript file. */
const MAX_EXPORT_CHARS = 2_000_000
const SESSION_ID = /^[0-9a-zA-Z-]{1,64}$/

const LOG_NAME = /^[A-Za-z0-9._-]{1,128}\.txt$/
/** Tail cap: a log is read for its recent lines, not to load gigabytes. */
const MAX_LOG_BYTES = 64_000
const MAX_LOG_LINES = 300

function debugLogsDir(): string {
  return join(getFangConfigHomeDir(), 'debug')
}

/** Debug logs in this home, newest first (the `latest` symlink has no .txt suffix). */
function listLogs(): Response {
  let names: string[]
  try {
    names = readdirSync(debugLogsDir())
  } catch {
    return json({ logs: [] })
  }
  const logs: Array<{ name: string; size: number; modified: number }> = []
  for (const name of names) {
    if (!name.endsWith('.txt')) continue
    try {
      const stats = statSync(join(debugLogsDir(), name))
      if (!stats.isFile()) continue
      logs.push({ name, size: stats.size, modified: stats.mtimeMs })
    } catch {
      // Vanished between readdir and stat.
    }
  }
  logs.sort((a, b) => b.modified - a.modified)
  return json({ logs: logs.slice(0, 50) })
}

/** Cap on one exported log file. */
const MAX_LOG_EXPORT_BYTES = 5 * 1024 * 1024

/**
 * A whole debug log as a redacted text attachment
 * (`GET /api/logs/:name/export`), capped at 5 MB.
 */
function exportLog(name: string): Response {
  if (!LOG_NAME.test(name)) {
    return json({ error: 'invalid log name' }, 400)
  }
  let raw: string
  try {
    raw = readFileSync(join(debugLogsDir(), name), 'utf8')
  } catch {
    return json({ error: 'log not found' }, 404)
  }
  const capped =
    raw.length > MAX_LOG_EXPORT_BYTES ? raw.slice(0, MAX_LOG_EXPORT_BYTES) : raw
  const text =
    redactSecretsText(capped) +
    (raw.length > capped.length ? '\n[... log truncated at the export cap ...]\n' : '')
  return new Response(text, {
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'content-disposition': `attachment; filename="${name}"`,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  })
}

/** The tail of one log, secret-redacted. The name is validated before it joins a path. */
function readLog(name: string): Response {
  if (!LOG_NAME.test(name)) {
    return json({ error: 'invalid log name' }, 400)
  }
  let raw: string
  try {
    raw = readFileSync(join(debugLogsDir(), name), 'utf8')
  } catch {
    return json({ error: 'log not found' }, 404)
  }
  const clipped = raw.length > MAX_LOG_BYTES ? raw.slice(-MAX_LOG_BYTES) : raw
  return json({
    name,
    totalBytes: raw.length,
    text: redactSecretsText(
      clipped.split('\n').slice(-MAX_LOG_LINES).join('\n'),
    ),
  })
}

/** The transcript file for a session id, newest when it exists in several projects. */
function findTranscript(sessionId: string): string | null {
  const projectsDir = getProjectsDir()
  let projects: string[]
  try {
    projects = readdirSync(projectsDir)
  } catch {
    return null
  }
  let best: { path: string; mtime: number } | null = null
  for (const project of projects) {
    const candidate = join(projectsDir, project, `${sessionId}.jsonl`)
    try {
      const stats = statSync(candidate)
      if (!best || stats.mtimeMs > best.mtime) {
        best = { path: candidate, mtime: stats.mtimeMs }
      }
    } catch {
      // Not in this project.
    }
  }
  return best?.path ?? null
}

/** Readable text of one API message's content; tool calls are named, not expanded. */
function messageText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    const item = block as { type?: string; text?: string; name?: string }
    if (item.type === 'text' && typeof item.text === 'string') {
      parts.push(item.text)
    } else if (item.type === 'tool_use' && item.name) {
      parts.push(`→ ${item.name}`)
    } else if (item.type === 'tool_result') {
      parts.push('← tool result')
    }
  }
  return parts.join('\n')
}

/**
 * One session's transcript, in file order: role, redacted text and timestamp.
 * Read-only; a huge transcript is windowed, never streamed whole.
 *
 * Without `offset` the window is the LAST page (the most recent messages).
 * `offset` is a 0-based start index into the transcript and `limit` is
 * clamped, so `offset=0` reads the beginning and the UI can page backwards.
 */
async function sessionDetail(
  sessionId: string,
  offsetParam: string | null,
  limitParam: string | null,
  aroundParam: string | null = null,
): Promise<Response> {
  if (!SESSION_ID.test(sessionId)) {
    return json({ error: 'invalid session id' }, 400)
  }
  const path = findTranscript(sessionId)
  if (!path) {
    return json({ error: 'session not found' }, 404)
  }
  const requestedLimit = Number(limitParam ?? MAX_DETAIL_MESSAGES)
  const limit = Math.min(
    Math.max(
      Number.isFinite(requestedLimit) ? Math.trunc(requestedLimit) : MAX_DETAIL_MESSAGES,
      1,
    ),
    MAX_DETAIL_MESSAGES,
  )
  const loaded = await loadTranscriptFile(path)
  // The Map preserves file order: entries are inserted as lines are read.
  const all = [...loaded.messages.values()]
  let offset: number
  const requestedOffset = Number(offsetParam)
  if (offsetParam !== null) {
    offset = Number.isFinite(requestedOffset)
      ? Math.min(Math.max(Math.trunc(requestedOffset), 0), all.length)
      : Math.max(all.length - limit, 0)
  } else if (aroundParam !== null) {
    // Open the window centered on a specific message (a search hit).
    const index = all.findIndex(
      raw => (raw as unknown as { uuid?: string }).uuid === aroundParam,
    )
    offset = index >= 0 ? Math.max(0, index - Math.floor(limit / 2)) : Math.max(all.length - limit, 0)
  } else {
    offset = Math.max(all.length - limit, 0)
  }
  const messages = all.slice(offset, offset + limit).map(raw => {
    const entry = raw as unknown as {
      type?: string
      message?: { content?: unknown }
      timestamp?: string
      isSidechain?: boolean
    }
    const text = redactSecretsText(messageText(entry.message?.content ?? ''))
    return {
      role: entry.type ?? 'unknown',
      text:
        text.length > MAX_MESSAGE_CHARS
          ? `${text.slice(0, MAX_MESSAGE_CHARS)}…`
          : text,
      timestamp: entry.timestamp,
      sidechain: entry.isSidechain === true,
    }
  })
  return json({ id: sessionId, path, total: all.length, offset, limit, messages })
}

/**
 * The whole transcript as one redacted Markdown file
 * (`GET /api/sessions/:id/export`), capped so a huge session cannot stream
 * unbounded bytes. Read-only.
 */
async function exportSession(sessionId: string): Promise<Response> {
  if (!SESSION_ID.test(sessionId)) {
    return json({ error: 'invalid session id' }, 400)
  }
  const path = findTranscript(sessionId)
  if (!path) {
    return json({ error: 'session not found' }, 404)
  }
  const loaded = await loadTranscriptFile(path)
  const all = [...loaded.messages.values()]
  const lines: string[] = [`# Session ${sessionId}`, '', `Source: ${path}`, '']
  let size = lines.join('\n').length
  for (const raw of all) {
    const entry = raw as unknown as {
      type?: string
      message?: { content?: unknown }
      timestamp?: string
    }
    const text = redactSecretsText(messageText(entry.message?.content ?? ''))
    const block = `## ${entry.type ?? 'unknown'}${entry.timestamp ? ` \u00b7 ${entry.timestamp}` : ''}\n\n${text}\n`
    if (size + block.length > MAX_EXPORT_CHARS) {
      lines.push('', '[... export truncated; open the session in Fang for the rest ...]')
      break
    }
    size += block.length
    lines.push(block)
  }
  return new Response(lines.join('\n'), {
    headers: {
      'content-type': 'text/markdown; charset=utf-8',
      'content-disposition': `attachment; filename="fang-session-${sessionId}.md"`,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  })
}

/**
 * True when the request is not cross-site: no Origin header, or one naming
 * this server. A cross-origin page can still POST (CORS hides the reply, not
 * the side effect), so state-changing routes check this.
 */
function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin')
  if (origin === null) return true
  try {
    return new URL(origin).host === request.headers.get('host')
  } catch {
    return false
  }
}

/**
 * One chat turn: run the real CLI headless (`fang -p ... --output-format
 * stream-json`, resuming `sessionId` when given) and relay its NDJSON events.
 *
 * The dashboard never runs the agent itself - the child is the same CLI a
 * terminal would run, with the same tools and permissions, and it owns every
 * write to the session. The page only displays the stream.
 */
async function chatTurn(request: Request, cliEntry: string): Promise<Response> {
  const contentType = (request.headers.get('content-type') ?? '')
    .split(';')[0]!
    .trim()
  if (contentType !== 'application/json') {
    return json({ error: 'expected application/json' }, 415)
  }
  if (!isSameOrigin(request)) {
    return json({ error: 'cross-origin request refused' }, 403)
  }
  let body: { prompt?: unknown; sessionId?: unknown }
  try {
    body = (await request.json()) as typeof body
  } catch {
    return json({ error: 'invalid json' }, 400)
  }
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
  if (!prompt) {
    return json({ error: 'prompt is required' }, 400)
  }
  const sessionId = body.sessionId
  if (
    sessionId !== undefined &&
    (typeof sessionId !== 'string' || !/^[0-9a-zA-Z-]{1,64}$/.test(sessionId))
  ) {
    return json({ error: 'invalid session id' }, 400)
  }

  const args = [
    cliEntry,
    '-p',
    prompt,
    '--output-format',
    'stream-json',
    // Token-level text deltas (`stream_event` records), so the page streams
    // as the model writes rather than per completed message.
    '--include-partial-messages',
  ]
  if (typeof sessionId === 'string') {
    args.push('--resume', sessionId)
  }
  const child = Bun.spawn([process.execPath, ...args], {
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  })

  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        const reader = child.stdout.getReader()
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          controller.enqueue(value)
        }
        const code = await child.exited
        if (code !== 0) {
          const stderr = await new Response(child.stderr).text()
          controller.enqueue(
            encoder.encode(
              `${JSON.stringify({
                type: 'dashboard-error',
                error: `fang exited ${code}: ${stderr.trim().slice(-500)}`,
              })}\n`,
            ),
          )
        }
      } catch (error) {
        try {
          controller.enqueue(
            encoder.encode(
              `${JSON.stringify({ type: 'dashboard-error', error: errorMessage(error) })}\n`,
            ),
          )
        } catch {
          // The consumer is gone.
        }
      } finally {
        try {
          controller.close()
        } catch {
          // Cancelled by the client.
        }
      }
    },
    cancel() {
      // The browser went away (abort): stop paying for the turn.
      try {
        child.kill()
      } catch {
        // Already exited.
      }
    },
  })
  return new Response(stream, {
    headers: {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  })
}

/** Full-text search over every project's sessions, using the CLI's engine. */
async function searchTranscripts(
  query: string,
  limitParam: string | null,
  offsetParam: string | null,
): Promise<Response> {
  const text = query.trim()
  if (!text) {
    return json({ query: text, results: [] })
  }
  const requestedLimit = Number(limitParam ?? 10)
  const limit = Math.min(
    Math.max(Number.isFinite(requestedLimit) ? requestedLimit : 10, 1),
    20,
  )
  const requestedOffset = Number(offsetParam ?? 0)
  const offset = Math.max(
    Number.isFinite(requestedOffset) ? requestedOffset : 0,
    0,
  )
  const output = await searchSessions({ query: text, scope: 'all', limit, offset })
  return json({ query: text, results: output.results ?? [], next: output.next })
}

/**
 * The active model route: persisted overrides first, then the process env
 * (which applyFangEnvOverrides seeds from the same overrides at startup).
 */
function modelState(): Record<string, unknown> {
  const overrides = getFangEnvOverrides()
  return {
    provider: overrides.FANG_PROVIDER ?? process.env.FANG_PROVIDER ?? '',
    model: overrides.FANG_MODEL ?? process.env.FANG_MODEL ?? '',
    baseUrl: overrides.FANG_BASE_URL ?? process.env.FANG_BASE_URL ?? '',
    recent: getRecentModels(),
    favorites: getFavoriteModels(),
  }
}

/** At most this many bytes of JSON are accepted for a model update. */
const MODEL_UPDATE_MAX_BYTES = 4096
/** Field cap: a provider slug, model id or base URL is far shorter. */
const MODEL_FIELD_MAX_CHARS = 200
const MODEL_FIELDS = ['provider', 'model', 'baseUrl'] as const

/**
 * Update the model route (`POST /api/model`).
 *
 * The write goes through the SAME layer the CLI's `/model` uses
 * (setTokenEnvOverrides, backed by the global config), never a second config
 * path. Provider credentials are not accepted here: keys never cross into the
 * dashboard (see web/AGENTS.md).
 */
async function updateModel(request: Request): Promise<Response> {
  const contentType = (request.headers.get('content-type') ?? '')
    .split(';')[0]!
    .trim()
  if (contentType !== 'application/json') {
    return json({ error: 'expected application/json' }, 415)
  }
  if (!isSameOrigin(request)) {
    return json({ error: 'cross-origin request refused' }, 403)
  }
  const declared = Number(request.headers.get('content-length') ?? 0)
  if (declared > MODEL_UPDATE_MAX_BYTES) {
    return json({ error: 'body too large' }, 413)
  }
  const text = await request.text()
  if (text.length > MODEL_UPDATE_MAX_BYTES) {
    return json({ error: 'body too large' }, 413)
  }
  let body: Record<string, unknown>
  try {
    body = JSON.parse(text) as Record<string, unknown>
  } catch {
    return json({ error: 'invalid json' }, 400)
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return json({ error: 'expected a JSON object' }, 400)
  }

  const update: { FANG_PROVIDER?: string; FANG_MODEL?: string; FANG_BASE_URL?: string } = {}
  for (const field of MODEL_FIELDS) {
    const value = body[field]
    if (value === undefined) continue
    if (typeof value !== 'string') {
      return json({ error: `${field} must be a string` }, 400)
    }
    const trimmed = value.trim()
    if (!trimmed || trimmed.length > MODEL_FIELD_MAX_CHARS) {
      return json(
        { error: `${field} must be 1-${MODEL_FIELD_MAX_CHARS} characters` },
        400,
      )
    }
    if (field === 'baseUrl') {
      try {
        const parsed = new URL(trimmed)
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          throw new Error('scheme')
        }
      } catch {
        return json({ error: 'baseUrl must be an http(s) URL' }, 400)
      }
    }
    update[
      field === 'provider' ? 'FANG_PROVIDER' : field === 'model' ? 'FANG_MODEL' : 'FANG_BASE_URL'
    ] = trimmed
  }
  if (Object.keys(update).length === 0) {
    return json({ error: 'nothing to update' }, 400)
  }

  try {
    setTokenEnvOverrides(update)
    if (update.FANG_PROVIDER && update.FANG_MODEL) {
      addRecentModel({
        providerId: update.FANG_PROVIDER,
        modelId: update.FANG_MODEL,
      })
    }
  } catch (error) {
    logForDebugging(`[dashboard] model update failed: ${errorMessage(error)}`, {
      level: 'error',
    })
    return json({ error: errorMessage(error) }, 500)
  }
  return json(modelState())
}

/**
 * Toggle a model favorite (`POST /api/model/favorite`):
 * `{ provider, model }` -> the new model state.
 *
 * Goes through `toggleFavoriteModel`, the same preferences layer the CLI's
 * model picker uses.
 */
async function toggleFavorite(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) {
    return json({ error: 'cross-origin request refused' }, 403)
  }
  let body: { provider?: unknown; model?: unknown }
  try {
    body = (await request.json()) as typeof body
  } catch {
    return json({ error: 'invalid json' }, 400)
  }
  const provider = typeof body.provider === 'string' ? body.provider.trim() : ''
  const model = typeof body.model === 'string' ? body.model.trim() : ''
  if (
    !provider ||
    !model ||
    provider.length > MODEL_FIELD_MAX_CHARS ||
    model.length > MODEL_FIELD_MAX_CHARS
  ) {
    return json({ error: 'provider and model are required' }, 400)
  }
  try {
    toggleFavoriteModel({ providerId: provider, modelId: model })
  } catch (error) {
    return json({ error: errorMessage(error) }, 500)
  }
  return json(modelState())
}

/**
 * Start the dashboard server. Returns synchronously with the bound port.
 */
export function startDashboard(
  options: DashboardOptions = {},
): DashboardHandle {
  const host = options.host ?? '127.0.0.1'
  const cacheTtlMs = options.cacheTtlMs ?? 5_000
  const cliEntry =
    options.cliEntry ??
    join(import.meta.dir, '..', 'src', 'entrypoints', 'cli.tsx')
  const startedAt = Date.now()
  let cache: { at: number; sessions: SessionInfo[] } | null = null

  const allSessions = async (): Promise<SessionInfo[]> => {
    if (cache !== null && Date.now() - cache.at < cacheTtlMs) {
      return cache.sessions
    }
    const sessions = await listSessionsImpl()
    cache = { at: Date.now(), sessions }
    return sessions
  }

  const server: Server<undefined> = Bun.serve({
    hostname: host,
    port: options.port ?? 0,
    // The page shell carries no data, so it needs no Host check; every API
    // route below is checked in fetch.
    routes: { '/': page },
    async fetch(request) {
      const url = new URL(request.url)
      if (!isAllowedHost(request.headers.get('host'), host)) {
        // DNS rebinding: a page on another origin cannot set Host.
        return json({ error: 'invalid host' }, 421)
      }
      if (url.pathname === '/api/chat') {
        if (request.method !== 'POST') {
          return json({ error: 'method not allowed' }, 405)
        }
        return await chatTurn(request, cliEntry)
      }
      if (url.pathname === '/api/model/favorite') {
        if (request.method !== 'POST') {
          return json({ error: 'method not allowed' }, 405)
        }
        return await toggleFavorite(request)
      }
      if (url.pathname === '/api/model') {
        if (request.method === 'POST') {
          return await updateModel(request)
        }
        if (request.method === 'GET' || request.method === 'HEAD') {
          return json(modelState())
        }
        return json({ error: 'method not allowed' }, 405)
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return json({ error: 'method not allowed' }, 405)
      }
      try {
        const exported = /^\/api\/sessions\/([^/]+)\/export$/.exec(url.pathname)
        if (exported) {
          let id: string
          try {
            id = decodeURIComponent(exported[1]!)
          } catch {
            return json({ error: 'invalid session id' }, 400)
          }
          return await exportSession(id)
        }
        const detail = /^\/api\/sessions\/([^/]+)$/.exec(url.pathname)
        if (detail) {
          let id: string
          try {
            id = decodeURIComponent(detail[1]!)
          } catch {
            return json({ error: 'invalid session id' }, 400)
          }
          return await sessionDetail(
            id,
            url.searchParams.get('offset'),
            url.searchParams.get('limit'),
            url.searchParams.get('around'),
          )
        }
        const exportedLog = /^\/api\/logs\/([^/]+)\/export$/.exec(url.pathname)
        if (exportedLog) {
          let name: string
          try {
            name = decodeURIComponent(exportedLog[1]!)
          } catch {
            return json({ error: 'invalid log name' }, 400)
          }
          return exportLog(name)
        }
        const log = /^\/api\/logs\/([^/]+)$/.exec(url.pathname)
        if (log) {
          let name: string
          try {
            name = decodeURIComponent(log[1]!)
          } catch {
            return json({ error: 'invalid log name' }, 400)
          }
          return readLog(name)
        }
        switch (url.pathname) {
          case '/api/logs':
            return listLogs()
          case '/api/search':
            return await searchTranscripts(
              url.searchParams.get('q') ?? '',
              url.searchParams.get('limit'),
              url.searchParams.get('offset'),
            )
          case '/api/health':
            return json({
              ok: true,
              version: MACRO.VERSION,
              // Which Fang home this dashboard serves (profiles make it ambiguous).
              home: getFangConfigHomeDir(),
              uptimeMs: Date.now() - startedAt,
            })
          case '/api/sessions': {
            const sessions = await allSessions()
            const query = (url.searchParams.get('q') ?? '').trim().toLowerCase()
            const filtered = query
              ? sessions.filter(session => matchesQuery(session, query))
              : sessions
            const requestedLimit = Number(url.searchParams.get('limit') ?? 100)
            const limit = Math.min(
              Math.max(Number.isFinite(requestedLimit) ? requestedLimit : 100, 1),
              1000,
            )
            const requestedOffset = Number(url.searchParams.get('offset') ?? 0)
            const offset = Math.max(
              Number.isFinite(requestedOffset) ? requestedOffset : 0,
              0,
            )
            return json({
              total: filtered.length,
              limit,
              offset,
              sessions: filtered
                .slice(offset, offset + limit)
                .map(sessionView),
            })
          }
          case '/api/secrets':
            // Names and scopes only: the summary type carries no values.
            return json({
              secrets: listSecretSummaries().map(secret => ({
                name: secret.name,
                scope: secret.scope,
                updatedAt: secret.updatedAt,
              })),
            })
          case '/api/stats': {
            const sessions = await allSessions()
            return json({
              sessions: sessions.length,
              projects: new Set(
                sessions.map(session => session.cwd).filter(Boolean),
              ).size,
              totalBytes: sessions.reduce(
                (sum, session) => sum + (session.fileSize ?? 0),
                0,
              ),
              lastActivity: sessions.reduce(
                (latest, session) => Math.max(latest, session.lastModified),
                0,
              ),
            })
          }
          default:
            return json({ error: 'not found' }, 404)
        }
      } catch (error) {
        logForDebugging(`[dashboard] request failed: ${errorMessage(error)}`, {
          level: 'error',
        })
        return json({ error: errorMessage(error) }, 500)
      }
    },
  })

  const port = server.port ?? 0
  const displayHost = host.includes(':') ? `[${host}]` : host
  return {
    host,
    port,
    url: `http://${displayHost}:${port}`,
    stop: () => {
      server.stop(true)
    },
  }
}
