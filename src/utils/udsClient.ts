/**
 * Client side of the UDS messaging inbox: send messages to a peer session's
 * socket and enumerate live sessions from the PID registry.
 */
import { readdir, readFile } from 'fs/promises'
import { connect } from 'net'
import { join } from 'path'
import { getSessionId } from '../bootstrap/state.js'
import type { SessionKind } from './concurrentSessions.js'
import { getClaudeConfigHomeDir } from './envUtils.js'
import { isProcessRunning } from './genericProcessUtils.js'
import { jsonParse } from './slowOperations.js'

/** A live session as recorded in ~/.claude/sessions/<pid>.json. */
export type LiveSession = {
  pid: number
  sessionId?: string
  kind?: SessionKind
  cwd?: string
  startedAt?: number
  entrypoint?: string
  messagingSocketPath?: string
  name?: string
  logPath?: string
  agent?: string
  bridgeSessionId?: string
  status?: string
  waitingFor?: string
  updatedAt?: number
}

function getSessionsDir(): string {
  return join(getClaudeConfigHomeDir(), 'sessions')
}

/**
 * List sessions whose process is still alive. Stale registry files are
 * ignored (concurrentSessions sweeps them).
 */
export async function listAllLiveSessions(): Promise<LiveSession[]> {
  const dir = getSessionsDir()
  let files: string[]
  try {
    files = await readdir(dir)
  } catch {
    return []
  }

  const sessions = await Promise.all(
    files
      .filter(file => /^\d+\.json$/.test(file))
      .map(async file => {
        const pid = parseInt(file.slice(0, -5), 10)
        if (pid !== process.pid && !isProcessRunning(pid)) return null
        try {
          const data = jsonParse(await readFile(join(dir, file), 'utf8')) as Omit<
            LiveSession,
            'pid'
          >
          return { ...data, pid }
        } catch {
          return null
        }
      }),
  )
  return sessions.filter((s): s is LiveSession => s !== null)
}

/**
 * Send one message to the session listening on the given socket.
 * Rejects if the socket can't be reached.
 */
export function sendToUdsSocket(
  socketPath: string,
  message: string,
): Promise<void> {
  const envelope = JSON.stringify({
    version: 1,
    from: process.env.FANG_SESSION_NAME ?? getSessionId(),
    message,
  })
  return new Promise((resolve, reject) => {
    const socket = connect(socketPath)
    socket.once('error', reject)
    socket.once('connect', () => {
      socket.end(envelope, 'utf8', () => resolve())
    })
  })
}
