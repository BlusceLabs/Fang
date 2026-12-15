/**
 * Local FangSearch server lifecycle.
 *
 * The REST server binds 127.0.0.1 on an ephemeral port and writes a lock file
 * (same pattern as the direct-connect session server) so other callers in the
 * same session can discover it. The engine data lives under
 * `<config home>/fangsearch`.
 */

import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { getClaudeConfigHomeDir } from '../../utils/envUtils.js'
import { isProcessRunning } from '../../utils/genericProcessUtils.js'
import { FangSearchEngine } from './engine.js'
import { handleFangSearchRequest } from './httpApi.js'

export type FangSearchLockInfo = {
  pid: number
  port: number
  host: string
  httpUrl: string
  startedAt: number
}

export function getFangSearchDataDir(): string {
  return join(getClaudeConfigHomeDir(), 'fangsearch')
}

export function getFangSearchLockPath(): string {
  return join(getClaudeConfigHomeDir(), 'fangsearch.lock')
}

/** Return the running local server's lock info, cleaning stale locks. */
export function probeFangSearchServer(): FangSearchLockInfo | null {
  const path = getFangSearchLockPath()
  if (!existsSync(path)) return null
  try {
    const info = JSON.parse(readFileSync(path, 'utf8')) as FangSearchLockInfo
    if (typeof info.port !== 'number' || !isProcessRunning(info.pid)) {
      unlinkSync(path)
      return null
    }
    return info
  } catch {
    try {
      unlinkSync(path)
    } catch {
      // Already gone.
    }
    return null
  }
}

export type RunningFangSearchServer = {
  port: number
  url: string
  engine: FangSearchEngine
  stop(): Promise<void>
}

export type StartFangSearchOptions = {
  dataDir?: string
  host?: string
  port?: number
  numberOfNodes?: number
  /** Skip the lock file (tests, embedded use). */
  writeLock?: boolean
}

/** Start the engine + HTTP server in this process. */
export async function startFangSearchServer(
  options: StartFangSearchOptions = {},
): Promise<RunningFangSearchServer> {
  const dataDir = options.dataDir ?? getFangSearchDataDir()
  const host = options.host ?? '127.0.0.1'
  const engine = await FangSearchEngine.open(dataDir, {
    numberOfNodes: options.numberOfNodes,
  })
  const server = Bun.serve({
    hostname: host,
    port: options.port ?? 0,
    fetch: (req: Request) => handleFangSearchRequest(engine, req),
  })
  const port = server.port ?? 0
  const url = `http://${host}:${port}`

  if (options.writeLock !== false) {
    const lock: FangSearchLockInfo = {
      pid: process.pid,
      port,
      host,
      httpUrl: url,
      startedAt: Date.now(),
    }
    const lockPath = getFangSearchLockPath()
    mkdirSync(dirname(lockPath), { recursive: true })
    writeFileSync(lockPath, JSON.stringify(lock))
  }

  let stopped = false
  return {
    port,
    url,
    engine,
    async stop() {
      if (stopped) return
      stopped = true
      server.stop(true)
      await engine.close()
      if (options.writeLock !== false) {
        const lockPath = getFangSearchLockPath()
        try {
          const info = JSON.parse(readFileSync(lockPath, 'utf8')) as FangSearchLockInfo
          if (info.pid === process.pid) unlinkSync(lockPath)
        } catch {
          // Lock already gone.
        }
      }
    },
  }
}

/**
 * Reuse a running local server, or start one on demand.
 *
 * `owned` is set only when this call started the server; a reused server is
 * addressed over HTTP and must not be opened a second time in-process.
 */
export async function ensureFangSearchServer(
  options: StartFangSearchOptions = {},
): Promise<{ url: string; owned?: RunningFangSearchServer; reused: boolean }> {
  const existing = options.writeLock === false ? null : probeFangSearchServer()
  if (existing) return { url: existing.httpUrl, reused: true }
  const running = await startFangSearchServer(options)
  return { url: running.url, owned: running, reused: false }
}
