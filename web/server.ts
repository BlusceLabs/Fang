/**
 * Local web dashboard for Fang.
 *
 * A Bun.serve app with no build step: the page is inlined (ui.ts) so the
 * compiled binary needs no asset files. It reads only session metadata
 * through listSessionsImpl and never opens a transcript for writing.
 *
 * Loopback by default. Binding elsewhere exposes session metadata to the
 * network, so the CLI requires an explicit flag for that.
 */
import type { Server } from 'bun'
import { logForDebugging } from '../src/utils/debug.js'
import { errorMessage } from '../src/utils/errors.js'
import { listSessionsImpl, type SessionInfo } from '../src/utils/listSessionsImpl.js'
import { DASHBOARD_HTML } from './ui.js'

export type DashboardOptions = {
  /** Interface to bind (default 127.0.0.1). */
  host?: string
  /** Port to bind; 0 picks a free one (the default). */
  port?: number
  /** How long a session listing stays cached, in ms (default 5000). */
  cacheTtlMs?: number
}

export type DashboardHandle = {
  host: string
  port: number
  url: string
  stop(): void
}

/** True for an address only this machine can reach. */
export function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, '')
  return (
    normalized === 'localhost' ||
    normalized === '::1' ||
    normalized === '0:0:0:0:0:0:0:1' ||
    /^127\./.test(normalized)
  )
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

/**
 * Start the dashboard server. Returns synchronously with the bound port.
 */
export function startDashboard(
  options: DashboardOptions = {},
): DashboardHandle {
  const host = options.host ?? '127.0.0.1'
  const cacheTtlMs = options.cacheTtlMs ?? 5_000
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
    async fetch(request) {
      const url = new URL(request.url)
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return json({ error: 'method not allowed' }, 405)
      }
      try {
        switch (url.pathname) {
          case '/':
          case '/index.html':
            return new Response(DASHBOARD_HTML, {
              headers: { 'content-type': 'text/html; charset=utf-8' },
            })
          case '/api/health':
            return json({
              ok: true,
              version: MACRO.VERSION,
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
