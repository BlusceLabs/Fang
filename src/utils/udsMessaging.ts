/**
 * UDS messaging inbox server: listens on a unix socket (or Windows named
 * pipe), turns incoming peer messages into queued user prompts and notifies
 * the host so it can start a query if idle.
 */
import { unlinkSync } from 'fs'
import { createServer, type Server } from 'net'
import { join } from 'path'
import { tmpdir } from 'os'
import { registerCleanup } from './cleanupRegistry.js'
import { logForDebugging } from './debug.js'
import { enqueue } from './messageQueueManager.js'
import { isProcessRunning } from './genericProcessUtils.js'
import { escapeXml } from './xml.js'

let server: Server | null = null
let onEnqueue: (() => void) | undefined

/** Called after a peer message is enqueued (headless mode uses it to run). */
export function setOnEnqueue(callback: () => void): void {
  onEnqueue = callback
}

/** Default socket path for this process. */
export function getDefaultUdsSocketPath(): string {
  const name = `fang-uds-${process.pid}`
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\${name}`
    : join(tmpdir(), `${name}.sock`)
}

/** Remove a stale unix socket file left by a crashed process. */
function removeStaleSocket(socketPath: string): void {
  if (process.platform === 'win32') return
  try {
    unlinkSync(socketPath)
  } catch {
    // ENOENT is expected when nothing stale exists.
  }
}

function handleIncomingMessage(raw: string): void {
  const payload = raw.trim()
  if (!payload) return

  // Peers send a JSON envelope { version, from, message }; accept plain text
  // from older senders too.
  let from = 'unknown'
  let text = payload
  try {
    const parsed = JSON.parse(payload) as { from?: unknown; message?: unknown }
    if (parsed && typeof parsed === 'object') {
      if (typeof parsed.from === 'string') from = parsed.from
      if (typeof parsed.message === 'string') text = parsed.message
    }
  } catch {
    // plain text
  }

  const wrapped = `<cross-session-message from="${escapeXml(from)}">${text}</cross-session-message>`
  enqueue({ value: wrapped, mode: 'prompt', priority: 'now' })
  onEnqueue?.()
}

/**
 * Start the messaging server. Idempotent. Exports
 * FANG_MESSAGING_SOCKET so child processes can find the socket.
 */
export async function startUdsMessaging(
  socketPath: string,
  options: { isExplicit?: boolean } = {},
): Promise<void> {
  if (server) return
  removeStaleSocket(socketPath)

  const srv = createServer(socket => {
    let buffer = ''
    socket.setEncoding('utf8')
    socket.on('data', chunk => {
      buffer += chunk
    })
    socket.on('end', () => handleIncomingMessage(buffer))
    socket.on('error', error => {
      logForDebugging(`[uds] client socket error: ${error.message}`, {
        level: 'warn',
      })
    })
  })

  await new Promise<void>((resolve, reject) => {
    srv.once('error', reject)
    srv.listen(socketPath, () => {
      srv.removeListener('error', reject)
      resolve()
    })
  })

  server = srv
  process.env.FANG_MESSAGING_SOCKET = socketPath
  logForDebugging(
    `[uds] messaging inbox listening on ${socketPath}${options.isExplicit ? ' (explicit)' : ''}`,
  )

  registerCleanup(async () => {
    server?.close()
    server = null
    if (process.platform !== 'win32') {
      try {
        unlinkSync(socketPath)
      } catch {
        // already gone
      }
    }
  })
}

/** Whether a process is still serving the given socket path. */
export function isUdsSocketAlive(socketPath: string): boolean {
  const match = /fang-uds-(\d+)/.exec(socketPath)
  return match ? isProcessRunning(parseInt(match[1]!, 10)) : true
}
