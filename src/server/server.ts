/**
 * HTTP + WebSocket server for direct-connect sessions.
 *
 * HTTP API (all requests require `Authorization: Bearer <authToken>`):
 * - POST /sessions   { cwd?, session_key?, permission_mode?, dangerously_skip_permissions? }
 *                    -> { session_id, ws_url, work_dir }
 * - GET  /sessions   list live sessions
 * - GET  /sessions/:id
 * - DELETE /sessions/:id
 * - GET  /health
 *
 * WebSocket /sessions/:id/ws relays newline-delimited stream-json between the
 * client and the session's `claude` subprocess.
 */
import type { ChildProcess } from 'child_process'
import { unlinkSync } from 'fs'
import type { ServerWebSocket } from 'bun'
import { errorMessage } from '../utils/errors.js'
import type { ServerConfig, SessionInfo } from './types.js'
import type { SessionManager } from './sessionManager.js'
import type { ServerLogger } from './serverLog.js'

/** Data attached to each websocket connection. */
type WsData = {
  sessionId: string
  attachedAt: number
}

type Connection = {
  sessionId: string
  child: ChildProcess
  onData: (chunk: Buffer) => void
  keepAlive: NodeJS.Timeout
}

/** Handle returned by startServer. */
export type RunningServer = {
  readonly port?: number
  stop(force?: boolean): void
}

const KEEP_ALIVE_INTERVAL_MS = 30_000

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function getBearerToken(req: Request): string | null {
  const header = req.headers.get('authorization')
  if (!header) return null
  return /^Bearer\s+(.+)$/i.exec(header)?.[1] ?? null
}

function serializeSession(session: SessionInfo): Record<string, unknown> {
  return {
    id: session.id,
    status: session.status,
    createdAt: session.createdAt,
    workDir: session.workDir,
    sessionKey: session.sessionKey,
  }
}

/**
 * Start the session server. Returns synchronously with the actual bound port.
 */
export function startServer(
  config: ServerConfig,
  sessionManager: SessionManager,
  logger: ServerLogger,
): RunningServer {
  if (config.unix) {
    // A crashed server can leave its socket behind.
    try {
      unlinkSync(config.unix)
    } catch {
      // ENOENT is expected.
    }
  }

  const connections = new Map<ServerWebSocket<WsData>, Connection>()

  const wsBase = config.unix
    ? 'ws://localhost'
    : `ws://${config.host === '0.0.0.0' ? '127.0.0.1' : config.host}`

  const bunServer = Bun.serve<WsData>({
    ...(config.unix
      ? { unix: config.unix }
      : { port: config.port, hostname: config.host }),
    async fetch(req, server) {
      const url = new URL(req.url)

      if (getBearerToken(req) !== config.authToken) {
        return jsonResponse(401, { error: 'unauthorized' })
      }

      if (url.pathname === '/health' && req.method === 'GET') {
        return jsonResponse(200, { ok: true })
      }

      if (url.pathname === '/sessions' && req.method === 'POST') {
        let body: {
          cwd?: string
          session_key?: string
          permission_mode?: string
          dangerously_skip_permissions?: boolean
        } = {}
        try {
          body = (await req.json()) as typeof body
        } catch {
          // Empty body is fine - defaults apply.
        }
        try {
          const { session, resumed } = await sessionManager.createSession({
            cwd: body.cwd ?? config.workspace,
            sessionKey: body.session_key,
            permissionMode: body.permission_mode,
            dangerouslySkipPermissions: body.dangerously_skip_permissions,
          })
          logger.info(
            `created session ${session.id}${resumed ? ' (resumed)' : ''} in ${session.workDir}`,
          )
          return jsonResponse(200, {
            session_id: session.id,
            ws_url: `${wsBase}/sessions/${session.id}/ws`,
            work_dir: session.workDir,
          })
        } catch (error) {
          logger.error('failed to create session', error)
          return jsonResponse(429, { error: errorMessage(error) })
        }
      }

      if (url.pathname === '/sessions' && req.method === 'GET') {
        return jsonResponse(200, {
          sessions: sessionManager.listSessions().map(serializeSession),
        })
      }

      const match = /^\/sessions\/([^/]+)(\/ws)?$/.exec(url.pathname)
      if (match) {
        const sessionId = decodeURIComponent(match[1]!)
        if (match[2]) {
          const session = sessionManager.getSession(sessionId)
          if (!session?.process) {
            return jsonResponse(404, { error: 'session not found' })
          }
          const upgraded = server.upgrade(req, {
            data: { sessionId, attachedAt: Date.now() },
          })
          return upgraded
            ? undefined
            : jsonResponse(400, { error: 'websocket upgrade failed' })
        }
        if (req.method === 'DELETE') {
          await sessionManager.destroy(sessionId)
          return jsonResponse(200, { ok: true })
        }
        if (req.method === 'GET') {
          const session = sessionManager.getSession(sessionId)
          return session
            ? jsonResponse(200, serializeSession(session))
            : jsonResponse(404, { error: 'session not found' })
        }
      }

      return jsonResponse(404, { error: 'not found' })
    },
    websocket: {
      open(ws) {
        const { sessionId } = ws.data
        const session = sessionManager.attach(sessionId)
        const child = session?.process
        if (!child) {
          ws.close(1011, 'session has no live process')
          return
        }

        let buffer = ''
        const onData = (chunk: Buffer): void => {
          buffer += chunk.toString('utf8')
          let index: number
          while ((index = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, index).trim()
            buffer = buffer.slice(index + 1)
            if (!line) continue
            try {
              ws.send(line)
            } catch {
              // Client went away; close handler cleans up.
              break
            }
          }
        }
        child.stdout?.on('data', onData)

        const keepAlive = setInterval(() => {
          try {
            ws.send(JSON.stringify({ type: 'keep_alive' }))
          } catch {
            // ignore
          }
        }, KEEP_ALIVE_INTERVAL_MS)
        keepAlive.unref?.()

        connections.set(ws, { sessionId, child, onData, keepAlive })
        logger.info(`client attached to session ${sessionId}`)
      },

      message(ws, message) {
        const connection = connections.get(ws)
        if (!connection) return
        const stdin = connection.child.stdin
        if (!stdin || stdin.destroyed) return
        const text =
          typeof message === 'string' ? message : message.toString('utf8')
        for (const rawLine of text.split('\n')) {
          const line = rawLine.trim()
          if (!line) continue
          let type: string | undefined
          try {
            type = (JSON.parse(line) as { type?: string }).type
          } catch {
            continue
          }
          // Only client->server protocol messages are accepted.
          if (
            type === 'user' ||
            type === 'control_request' ||
            type === 'control_response'
          ) {
            stdin.write(line + '\n')
          }
        }
      },

      close(ws) {
        const connection = connections.get(ws)
        if (!connection) return
        connections.delete(ws)
        connection.child.stdout?.off('data', connection.onData)
        clearInterval(connection.keepAlive)
        sessionManager.detach(connection.sessionId)
        logger.info(`client detached from session ${connection.sessionId}`)
      },
    },
  })

  return {
    get port(): number | undefined {
      return bunServer.port
    },
    stop(force = false): void {
      for (const [ws, connection] of connections) {
        connections.delete(ws)
        connection.child.stdout?.off('data', connection.onData)
        clearInterval(connection.keepAlive)
        try {
          ws.close(1001, 'server shutting down')
        } catch {
          // already closed
        }
      }
      bunServer.stop(force)
    },
  }
}
