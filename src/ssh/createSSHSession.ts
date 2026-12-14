/**
 * Creates an SSH-backed `claude` session: a child ssh process whose stdio
 * speaks the stream-json protocol, plus a local auth proxy that the remote
 * process reaches through an ssh remote forward.
 */
import { spawn, type ChildProcess } from 'child_process'
import { randomUUID } from 'crypto'
import { createServer as createHttpServer, request as httpRequest } from 'http'
import { request as httpsRequest } from 'https'
import { tmpdir } from 'os'
import { join } from 'path'
import type { PermissionMode } from '../types/permissions.js'
import {
  type SSHSessionManager,
  type SSHSessionManagerCallbacks,
  SSHStreamManager,
} from './SSHSessionManager.js'

/** Error raised for expected SSH setup failures (shown without a stack). */
export class SSHSessionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SSHSessionError'
  }
}

/** A local auth proxy reachable by the remote process. */
type AuthProxy = {
  /** Unix socket the proxy listens on (forwarded to the remote host). */
  socketPath: string
  /** Base URL the remote process should use. */
  baseUrl: string
  stop(): void
}

/** Options shared by remote and local SSH sessions. */
export type SSHSessionOptions = {
  cwd?: string
  permissionMode?: PermissionMode
  dangerouslySkipPermissions?: boolean
}

/** Options for creating a remote SSH session. */
export type CreateSSHSessionOptions = SSHSessionOptions & {
  host: string
  localVersion: string
  extraCliArgs?: string[]
}

/** Progress callbacks for connection setup. */
export type SSHSessionProgressCallbacks = {
  onProgress?: (message: string) => void
}

/** A live SSH session handed to the REPL. */
export type SSHSession = {
  /** Working directory on the remote side. */
  remoteCwd: string
  /** The ssh child process (most recently spawned). */
  readonly proc: ChildProcess
  /** Local auth proxy; must be stopped when the session ends. */
  proxy: AuthProxy
  /** Creates the message/control manager for this session. */
  createManager(callbacks: SSHSessionManagerCallbacks): SSHSessionManager
  /** Recent stderr output from the ssh process. */
  getStderrTail(): string
}

const STDERR_TAIL_LIMIT = 8 * 1024

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

function getApiBaseUrl(): string {
  return process.env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com'
}

function getAccessToken(): string {
  return process.env.ANTHROPIC_API_KEY ?? ''
}

/**
 * Minimal HTTP forward proxy that adds an Authorization header before
 * forwarding requests to the Anthropic API. The remote process talks plain
 * HTTP to the forwarded socket; TLS terminates here.
 */
function createAuthProxy(): AuthProxy {
  const socketPath = join(tmpdir(), `fang-ssh-${randomUUID()}.sock`)
  const apiBaseUrl = getApiBaseUrl()
  const apiUrl = new URL(apiBaseUrl)

  const server = createHttpServer((req, res) => {
    const upstreamUrl = new URL(req.url ?? '/', apiBaseUrl)
    const headers: Record<string, string | string[] | undefined> = {
      ...req.headers,
      host: upstreamUrl.host,
      authorization: `Bearer ${getAccessToken()}`,
    }
    delete headers.connection
    const makeRequest = apiUrl.protocol === 'http:' ? httpRequest : httpsRequest
    const upstream = makeRequest(
      upstreamUrl,
      { method: req.method, headers },
      upstreamRes => {
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers)
        upstreamRes.pipe(res)
      },
    )
    upstream.on('error', error => {
      res.writeHead(502, { 'content-type': 'text/plain' })
      res.end(`upstream error: ${error.message}`)
    })
    req.pipe(upstream)
  })

  server.listen(socketPath)

  return {
    socketPath,
    baseUrl: `http://${apiUrl.host}`,
    stop() {
      server.close()
    },
  }
}

function buildRemoteCommand(
  options: CreateSSHSessionOptions,
  proxy: AuthProxy,
): string {
  const parts = [
    `ANTHROPIC_BASE_URL=${shellQuote(proxy.baseUrl)}`,
    'claude',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
  ]
  if (options.dangerouslySkipPermissions) {
    parts.push('--dangerously-skip-permissions')
  } else if (options.permissionMode) {
    parts.push('--permission-mode', options.permissionMode)
  }
  if (options.extraCliArgs?.length) {
    parts.push(...options.extraCliArgs.map(shellQuote))
  }
  const command = parts.join(' ')
  return options.cwd
    ? `cd ${shellQuote(options.cwd)} && ${command}`
    : command
}

function attachStderrTail(proc: ChildProcess, onChunk: (chunk: string) => void) {
  proc.stderr?.setEncoding('utf8')
  proc.stderr?.on('data', onChunk)
}

/**
 * Create a remote SSH session. Probes the connection, spawns ssh with a
 * remote-forwarded auth proxy and returns the session handle.
 */
export async function createSSHSession(
  options: CreateSSHSessionOptions,
  callbacks: SSHSessionProgressCallbacks = {},
): Promise<SSHSession> {
  const proxy = createAuthProxy()
  let stderrTail = ''
  let lastProc: ChildProcess | null = null

  const spawnSsh = (): ChildProcess => {
    callbacks.onProgress?.(`Connecting to ${options.host}…`)
    const remoteCommand = buildRemoteCommand(options, proxy)
    const proc = spawn(
      'ssh',
      [
        '-T',
        '-o',
        'ServerAliveInterval=30',
        '-o',
        'ServerAliveCountMax=3',
        '-R',
        `${proxy.socketPath}:${proxy.socketPath}`,
        options.host,
        remoteCommand,
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    )
    attachStderrTail(proc, chunk => {
      stderrTail = (stderrTail + chunk).slice(-STDERR_TAIL_LIMIT)
    })
    proc.on('error', error => {
      stderrTail = (stderrTail + `\n${error.message}`).slice(-STDERR_TAIL_LIMIT)
    })
    lastProc = proc
    return proc
  }

  // Establish the first connection eagerly so failures surface here.
  const firstProc = spawnSsh()
  await new Promise<void>((resolve, reject) => {
    const onSpawn = () => {
      cleanup()
      callbacks.onProgress?.(`Connected to ${options.host}`)
      resolve()
    }
    const onError = (error: Error) => {
      cleanup()
      proxy.stop()
      reject(new SSHSessionError(`Failed to connect to ${options.host}: ${error.message}`))
    }
    const cleanup = () => {
      firstProc.off('spawn', onSpawn)
      firstProc.off('error', onError)
    }
    firstProc.once('spawn', onSpawn)
    firstProc.once('error', onError)
  })

  let pendingProc: ChildProcess | null = firstProc

  return {
    remoteCwd: options.cwd ?? '~',
    get proc(): ChildProcess {
      return lastProc ?? firstProc
    },
    proxy,
    getStderrTail(): string {
      return stderrTail
    },
    createManager(callbacks_0: SSHSessionManagerCallbacks): SSHSessionManager {
      const spawn = (): ChildProcess => {
        if (pendingProc) {
          const proc = pendingProc
          pendingProc = null
          return proc
        }
        return spawnSsh()
      }
      return new SSHStreamManager(callbacks_0, spawn)
    },
  }
}

/**
 * Create a "local SSH" session for testing the ssh plumbing: spawns the
 * current binary directly instead of ssh.
 */
export function createLocalSSHSession(options: SSHSessionOptions): SSHSession {
  const proxy = createAuthProxy()
  let stderrTail = ''
  let lastProc: ChildProcess | null = null

  const spawnLocal = (): ChildProcess => {
    const entrypoint = process.argv[1] ?? ''
    const args = [
      entrypoint,
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
    ]
    if (options.dangerouslySkipPermissions) {
      args.push('--dangerously-skip-permissions')
    } else if (options.permissionMode) {
      args.push('--permission-mode', options.permissionMode)
    }
    const proc = spawn(process.execPath, args, {
      cwd: options.cwd,
      env: { ...process.env, ANTHROPIC_BASE_URL: proxy.baseUrl },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    attachStderrTail(proc, chunk => {
      stderrTail = (stderrTail + chunk).slice(-STDERR_TAIL_LIMIT)
    })
    lastProc = proc
    return proc
  }

  const firstProc = spawnLocal()

  return {
    remoteCwd: options.cwd ?? process.cwd(),
    get proc(): ChildProcess {
      return lastProc ?? firstProc
    },
    proxy,
    getStderrTail(): string {
      return stderrTail
    },
    createManager(callbacks: SSHSessionManagerCallbacks): SSHSessionManager {
      return new SSHStreamManager(callbacks, spawnLocal)
    },
  }
}
