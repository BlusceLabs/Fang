/**
 * Lock file for the session server: prevents two servers from running at
 * once and lets clients discover a running one.
 */
import { mkdir, readFile, unlink, writeFile } from 'fs/promises'
import { dirname, join } from 'path'
import { getClaudeConfigHomeDir } from '../utils/envUtils.js'
import { isProcessRunning } from '../utils/genericProcessUtils.js'
import { logForDebugging } from '../utils/debug.js'
import { jsonParse, jsonStringify } from '../utils/slowOperations.js'

export type ServerLockInfo = {
  pid: number
  port: number
  host: string
  /** URL clients can use, e.g. http://127.0.0.1:1234 or unix:/tmp/x.sock */
  httpUrl: string
  /** Unix ms when the server started. */
  startedAt: number
}

/** Path of the server lock file. */
export function getServerLockPath(): string {
  return join(getClaudeConfigHomeDir(), 'server.lock')
}

/** Write the lock file for this process. */
export async function writeServerLock(info: ServerLockInfo): Promise<void> {
  const path = getServerLockPath()
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, jsonStringify(info), 'utf8')
}

/** Remove the lock file (idempotent). */
export async function removeServerLock(): Promise<void> {
  try {
    await unlink(getServerLockPath())
  } catch {
    // ENOENT: already removed.
  }
}

/**
 * Return the running server's lock info, or null when no server is running.
 * Stale locks (dead pid) are deleted.
 */
export async function probeRunningServer(): Promise<ServerLockInfo | null> {
  let raw: string
  try {
    raw = await readFile(getServerLockPath(), 'utf8')
  } catch {
    return null
  }

  let info: ServerLockInfo
  try {
    info = jsonParse(raw) as ServerLockInfo
  } catch {
    logForDebugging('server lock file is corrupt, removing')
    await removeServerLock()
    return null
  }

  if (!info || typeof info.pid !== 'number' || !isProcessRunning(info.pid)) {
    await removeServerLock()
    return null
  }
  return info
}
