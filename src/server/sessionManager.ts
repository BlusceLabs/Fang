/**
 * Tracks live server sessions and persists a resume index so conversations
 * survive server restarts and idle expiry.
 */
import { randomUUID } from 'crypto'
import { mkdir, readFile, writeFile } from 'fs/promises'
import { dirname, join } from 'path'
import { logForDebugging } from '../utils/debug.js'
import { getClaudeConfigHomeDir } from '../utils/envUtils.js'
import { jsonParse, jsonStringify } from '../utils/slowOperations.js'
import type {
  BackendProcess,
  DangerousBackend,
} from './backends/dangerousBackend.js'
import type {
  SessionIndex,
  SessionIndexEntry,
  SessionInfo,
} from './types.js'

export type SessionManagerOptions = {
  /** Idle timeout for detached sessions (ms). 0 = never expire. */
  idleTimeoutMs?: number
  /** Maximum number of concurrent sessions (0 = unlimited). */
  maxSessions?: number
  /** Default workspace for sessions without an explicit cwd. */
  workspace?: string
}

export type CreateSessionParams = {
  cwd?: string
  permissionMode?: string
  dangerouslySkipPermissions?: boolean
  /** Stable key so a client can resume the same conversation. */
  sessionKey?: string
}

export type CreateSessionResult = {
  session: SessionInfo
  /** True when an earlier conversation was resumed. */
  resumed: boolean
}

/**
 * Owns session lifecycle: creation, attach/detach tracking, idle expiry and
 * the on-disk resume index.
 */
export class SessionManager {
  private readonly backend: DangerousBackend
  private readonly options: SessionManagerOptions
  private readonly sessions = new Map<string, SessionInfo>()
  private readonly backends = new Map<string, BackendProcess>()
  private readonly clientCounts = new Map<string, number>()
  private readonly idleTimers = new Map<string, NodeJS.Timeout>()
  private index: SessionIndex = {}
  private indexLoaded = false

  constructor(backend: DangerousBackend, options: SessionManagerOptions = {}) {
    this.backend = backend
    this.options = options
  }

  private getIndexPath(): string {
    return join(getClaudeConfigHomeDir(), 'server-sessions.json')
  }

  private async loadIndex(): Promise<SessionIndex> {
    if (this.indexLoaded) return this.index
    this.indexLoaded = true
    try {
      this.index = jsonParse(
        await readFile(this.getIndexPath(), 'utf8'),
      ) as SessionIndex
    } catch {
      this.index = {}
    }
    return this.index
  }

  private async saveIndex(): Promise<void> {
    const path = this.getIndexPath()
    try {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, jsonStringify(this.index), 'utf8')
    } catch (error) {
      logForDebugging(`[server] failed to save session index: ${error}`)
    }
  }

  private startIdleTimer(sessionId: string): void {
    const timeout = this.options.idleTimeoutMs ?? 0
    if (timeout <= 0) return
    this.clearIdleTimer(sessionId)
    const timer = setTimeout(() => {
      this.idleTimers.delete(sessionId)
      if ((this.clientCounts.get(sessionId) ?? 0) > 0) return
      void this.destroy(sessionId, { keepIndex: true })
    }, timeout)
    timer.unref?.()
    this.idleTimers.set(sessionId, timer)
  }

  private clearIdleTimer(sessionId: string): void {
    const timer = this.idleTimers.get(sessionId)
    if (timer) {
      clearTimeout(timer)
      this.idleTimers.delete(sessionId)
    }
  }

  /** Create (or resume) a session. */
  async createSession(
    params: CreateSessionParams = {},
  ): Promise<CreateSessionResult> {
    const index = await this.loadIndex()
    const workDir =
      params.cwd ?? this.options.workspace ?? process.cwd()
    const key = params.sessionKey ?? workDir

    // Reuse an already-running session for the same key.
    for (const session of this.sessions.values()) {
      if (session.sessionKey === key) {
        return { session, resumed: true }
      }
    }

    const maxSessions = this.options.maxSessions ?? 0
    if (maxSessions > 0 && this.sessions.size >= maxSessions) {
      const evictable = [...this.sessions.values()].find(
        s => (this.clientCounts.get(s.id) ?? 0) === 0,
      )
      if (!evictable) {
        throw new Error(
          `Maximum number of sessions reached (${maxSessions})`,
        )
      }
      await this.destroy(evictable.id, { keepIndex: true })
    }

    const existing = index[key]
    const sessionId = randomUUID()
    const backend = await this.backend.spawn({
      sessionId,
      cwd: workDir,
      resumeSessionId: existing?.transcriptSessionId,
      permissionMode: params.permissionMode,
      dangerouslySkipPermissions: params.dangerouslySkipPermissions,
    })

    const now = Date.now()
    const session: SessionInfo = {
      id: sessionId,
      status: 'running',
      createdAt: now,
      workDir: backend.workDir,
      process: backend.process,
      sessionKey: key,
    }
    this.sessions.set(sessionId, session)
    this.backends.set(sessionId, backend)
    this.clientCounts.set(sessionId, 0)

    index[key] = {
      sessionId,
      transcriptSessionId: existing?.transcriptSessionId ?? sessionId,
      cwd: workDir,
      permissionMode: params.permissionMode,
      createdAt: existing?.createdAt ?? now,
      lastActiveAt: now,
    }
    await this.saveIndex()

    const child = backend.process
    child.once('exit', () => {
      this.clearIdleTimer(sessionId)
      const current = this.sessions.get(sessionId)
      if (current) {
        current.status = 'stopped'
        current.process = null
      }
      this.sessions.delete(sessionId)
      this.backends.delete(sessionId)
      const entry = index[key]
      if (entry) entry.lastActiveAt = Date.now()
      void this.saveIndex()
    })

    this.startIdleTimer(sessionId)
    return { session, resumed: Boolean(existing) }
  }

  /** Look up a live session. */
  getSession(sessionId: string): SessionInfo | undefined {
    return this.sessions.get(sessionId)
  }

  /** All live sessions. */
  listSessions(): SessionInfo[] {
    return [...this.sessions.values()]
  }

  /** Mark a client (websocket) as attached. */
  attach(sessionId: string): SessionInfo | undefined {
    const session = this.sessions.get(sessionId)
    if (!session) return undefined
    this.clearIdleTimer(sessionId)
    this.clientCounts.set(sessionId, (this.clientCounts.get(sessionId) ?? 0) + 1)
    session.status = 'running'
    return session
  }

  /** Mark a client as detached; starts the idle timer for the last one. */
  detach(sessionId: string): void {
    const count = Math.max(0, (this.clientCounts.get(sessionId) ?? 1) - 1)
    this.clientCounts.set(sessionId, count)
    const session = this.sessions.get(sessionId)
    if (session && count === 0) {
      session.status = 'detached'
      this.startIdleTimer(sessionId)
    }
  }

  /** Stop and forget a session. */
  async destroy(
    sessionId: string,
    options: { keepIndex?: boolean } = {},
  ): Promise<void> {
    this.clearIdleTimer(sessionId)
    const session = this.sessions.get(sessionId)
    const backend = this.backends.get(sessionId)
    this.sessions.delete(sessionId)
    this.backends.delete(sessionId)
    this.clientCounts.delete(sessionId)

    if (session?.sessionKey && !options.keepIndex) {
      const index = await this.loadIndex()
      delete index[session.sessionKey]
      await this.saveIndex()
    }

    if (backend) {
      await this.backend.stop(backend.process)
    }
  }

  /** Stop every session (server shutdown). */
  async destroyAll(): Promise<void> {
    const ids = [...this.sessions.keys()]
    await Promise.all(ids.map(id => this.destroy(id, { keepIndex: true })))
  }
}
