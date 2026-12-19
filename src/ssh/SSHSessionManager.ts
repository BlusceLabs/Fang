/**
 * Manages the bidirectional stream-json protocol with a remote `fang`
 * process running over SSH.
 */
import type { ChildProcess } from 'child_process'
import type { PermissionUpdate } from '../types/permissions.js'
import type { RemoteMessageContent } from '../utils/teleport/api.js'

/** Permission request forwarded from the remote session. */
export type SSHPermissionRequest = {
  subtype: 'can_use_tool'
  tool_name: string
  tool_use_id: string
  input: Record<string, unknown>
  description?: string
  blocked_path?: string
  permission_suggestions?: PermissionUpdate[]
}

/** User's answer to a remote permission request. */
export type SSHPermissionResponse =
  | { behavior: 'allow'; updatedInput?: Record<string, unknown> }
  | { behavior: 'deny'; message?: string }

/** Callbacks the REPL provides to the manager. */
export type SSHSessionManagerCallbacks = {
  /** A message arrived from the remote session. */
  onMessage: (message: unknown) => void
  /** The remote asked for permission to run a tool. */
  onPermissionRequest: (
    request: SSHPermissionRequest,
    requestId: string,
  ) => void
  /** The connection is established. */
  onConnected: () => void
  /** The connection dropped and a reconnect is scheduled. */
  onReconnecting: (attempt: number, maxAttempts: number) => void
  /** The connection is gone for good. */
  onDisconnected: () => void
  /** A transport-level error occurred. */
  onError: (error: Error) => void
}

/**
 * Public surface used by the REPL hook. Implemented by
 * {@link SSHStreamManager}.
 */
export type SSHSessionManager = {
  connect(): void
  disconnect(): void
  sendMessage(content: RemoteMessageContent): Promise<boolean>
  sendInterrupt(): void
  respondToPermissionRequest(
    requestId: string,
    response: SSHPermissionResponse,
  ): void
}

type OutboundControlRequest = {
  type: 'control_request'
  request_id: string
  request: { subtype: string; [key: string]: unknown }
}

type OutboundControlResponse = {
  type: 'control_response'
  response: {
    subtype: 'success' | 'error'
    request_id: string
    response?: unknown
    error?: string
  }
}

type OutboundUserMessage = {
  type: 'user'
  message: {
    role: 'user'
    content: RemoteMessageContent
  }
}

const MAX_RECONNECT_ATTEMPTS = 5
const RECONNECT_BASE_DELAY_MS = 500

/**
 * Default implementation: speaks newline-delimited JSON with the remote
 * process over the ssh child's stdin/stdout, reconnecting on unexpected exit.
 */
export class SSHStreamManager implements SSHSessionManager {
  private proc: ChildProcess | null = null
  private stdoutBuffer = ''
  private reconnectAttempt = 0
  private reconnectTimer: NodeJS.Timeout | null = null
  private closedByUser = false
  private connected = false

  private readonly callbacks: SSHSessionManagerCallbacks
  private readonly spawnSsh: () => ChildProcess
  private readonly maxReconnectAttempts: number

  constructor(
    callbacks: SSHSessionManagerCallbacks,
    spawnSsh: () => ChildProcess,
    maxReconnectAttempts: number = MAX_RECONNECT_ATTEMPTS,
  ) {
    this.callbacks = callbacks
    this.spawnSsh = spawnSsh
    this.maxReconnectAttempts = maxReconnectAttempts
  }

  connect(): void {
    if (this.proc) return
    this.closedByUser = false
    this.startProcess()
  }

  private startProcess(): void {
    const proc = this.spawnSsh()
    this.proc = proc
    this.stdoutBuffer = ''

    proc.stdout?.setEncoding('utf8')
    proc.stdout?.on('data', (chunk: string) => this.handleData(chunk))
    proc.on('error', error => this.callbacks.onError(error))
    proc.on('exit', () => {
      this.proc = null
      this.connected = false
      if (this.closedByUser) {
        this.callbacks.onDisconnected()
        return
      }
      if (this.reconnectAttempt >= this.maxReconnectAttempts) {
        this.callbacks.onDisconnected()
        return
      }
      this.reconnectAttempt++
      this.callbacks.onReconnecting(
        this.reconnectAttempt,
        this.maxReconnectAttempts,
      )
      const delay = RECONNECT_BASE_DELAY_MS * 2 ** (this.reconnectAttempt - 1)
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null
        this.startProcess()
      }, delay)
    })

    this.connected = true
    this.reconnectAttempt = 0
    this.callbacks.onConnected()
  }

  private handleData(chunk: string): void {
    this.stdoutBuffer += chunk
    let newline = this.stdoutBuffer.indexOf('\n')
    while (newline !== -1) {
      const line = this.stdoutBuffer.slice(0, newline).trim()
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1)
      if (line) this.handleLine(line)
      newline = this.stdoutBuffer.indexOf('\n')
    }
  }

  private handleLine(line: string): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      return
    }
    if (!parsed || typeof parsed !== 'object') return
    const msg = parsed as Record<string, unknown>
    if (msg['type'] === 'control_request' && msg['request']) {
      const request = msg['request'] as Record<string, unknown>
      if (request['subtype'] === 'can_use_tool') {
        const requestId = String(msg['request_id'] ?? '')
        this.callbacks.onPermissionRequest(
          request as unknown as SSHPermissionRequest,
          requestId,
        )
      }
      return
    }
    this.callbacks.onMessage(parsed)
  }

  private writeLine(message: object): void {
    const stdin = this.proc?.stdin
    if (!stdin || stdin.destroyed) return
    stdin.write(JSON.stringify(message) + '\n')
  }

  disconnect(): void {
    this.closedByUser = true
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.proc?.stdin?.end()
    this.proc?.kill()
    this.proc = null
    this.connected = false
  }

  async sendMessage(content: RemoteMessageContent): Promise<boolean> {
    if (!this.proc || !this.connected) return false
    const message: OutboundUserMessage = {
      type: 'user',
      message: { role: 'user', content },
    }
    this.writeLine(message)
    return true
  }

  sendInterrupt(): void {
    const request: OutboundControlRequest = {
      type: 'control_request',
      request_id: crypto.randomUUID(),
      request: { subtype: 'interrupt' },
    }
    this.writeLine(request)
  }

  respondToPermissionRequest(
    requestId: string,
    response: SSHPermissionResponse,
  ): void {
    const message: OutboundControlResponse = {
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: requestId,
        response,
      },
    }
    this.writeLine(message)
  }
}
