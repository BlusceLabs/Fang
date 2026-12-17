/**
 * `fang daemon` - long-running supervisor for background workers.
 *
 * The supervisor owns a pid file (~/.fang/daemon.pid) and one child
 * process per worker kind (`fang --daemon-worker=<kind>`), restarting
 * crashed workers with exponential backoff. Worker kinds are registered in
 * workerRegistry.ts.
 */
import { spawn, type ChildProcess } from 'child_process'
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'fs'
import { dirname, join } from 'path'
import { getFangConfigHomeDir } from '../utils/envUtils.js'
import { isProcessRunning } from '../utils/genericProcessUtils.js'
import { jsonParse, jsonStringify } from '../utils/slowOperations.js'
import { STARTUP_LEASE_FILE_ENV } from '../utils/startupProgress.js'
import {
  resolveStartupWatchdogConfig,
  watchWorkerStartup,
} from './startupWatchdog.js'
import { listWorkerKinds } from './workerRegistry.js'

/** Shape of daemon.json (all fields optional). */
export type DaemonConfig = {
  /** Worker kinds to run. Defaults to ['cron']. */
  workers?: string[]
  /** Working directory for workers. Defaults to the current directory. */
  cwd?: string
}

type DaemonPidInfo = {
  pid: number
  startedAt: number
  workers: string[]
  entry?: string
}

type WorkerState = {
  child: ChildProcess | null
  restarts: number
  timer: NodeJS.Timeout | null
}

const MAX_RESTART_DELAY_MS = 30_000
const STOP_TIMEOUT_MS = 5_000

function configDir(): string {
  return getFangConfigHomeDir()
}
function pidFilePath(): string {
  return join(configDir(), 'daemon.pid')
}
function configFilePath(): string {
  return join(configDir(), 'daemon.json')
}
function logFilePath(): string {
  return join(configDir(), 'daemon.log')
}

function appendLog(line: string): void {
  try {
    mkdirSync(dirname(logFilePath()), { recursive: true })
    appendFileSync(
      logFilePath(),
      `${new Date().toISOString()} ${line}\n`,
      'utf8',
    )
  } catch {
    // Logging must never take the daemon down.
  }
}

function readPidFile(): DaemonPidInfo | null {
  try {
    return jsonParse(readFileSync(pidFilePath(), 'utf8')) as DaemonPidInfo
  } catch {
    return null
  }
}

function writePidFile(info: DaemonPidInfo): void {
  mkdirSync(dirname(pidFilePath()), { recursive: true })
  writeFileSync(pidFilePath(), jsonStringify(info), 'utf8')
}

function removePidFile(): void {
  try {
    unlinkSync(pidFilePath())
  } catch {
    // already gone
  }
}

function readConfig(): DaemonConfig {
  try {
    return jsonParse(readFileSync(configFilePath(), 'utf8')) as DaemonConfig
  } catch {
    return {}
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, ms)
  })
}

async function startDaemon(): Promise<void> {
  const existing = readPidFile()
  if (existing && isProcessRunning(existing.pid)) {
    process.stderr.write(
      `Daemon already running (pid ${existing.pid}, workers: ${existing.workers.join(', ')})\n`,
    )
    process.exitCode = 1
    return
  }
  if (existing) removePidFile()

  const config = readConfig()
  const known = listWorkerKinds()
  const workers = (config.workers?.length ? config.workers : ['cron']).filter(
    kind => {
      if (known.includes(kind)) return true
      process.stderr.write(`Unknown daemon worker kind '${kind}', ignoring\n`)
      return false
    },
  )
  if (workers.length === 0) {
    process.stderr.write('No daemon workers to run\n')
    process.exitCode = 1
    return
  }

  const entry = process.argv[1]
  if (!entry) {
    process.stderr.write('Cannot start daemon: CLI entrypoint not found\n')
    process.exitCode = 1
    return
  }

  let shuttingDown = false
  const children = new Map<string, WorkerState>()

  const spawnWorker = (kind: string): ChildProcess => {
    // The startup watchdog leases through a file the worker can write before
    // it loads the app; the supervisor watches for readiness or expiry.
    const leaseDir = join(configDir(), 'daemon')
    mkdirSync(leaseDir, { recursive: true })
    const leaseFile = join(
      leaseDir,
      `startup-${kind}-${process.pid}-${Date.now()}.lease`,
    )
    const child = spawn(process.execPath, [entry, '--daemon-worker', kind], {
      cwd: config.cwd ?? process.cwd(),
      env: {
        ...process.env,
        FANG_SESSION_KIND: 'daemon-worker',
        [STARTUP_LEASE_FILE_ENV]: leaseFile,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const watchdog = resolveStartupWatchdogConfig()
    if (watchdog.enabled) {
      watchWorkerStartup(child, leaseFile, {
        timeoutMs: watchdog.timeoutMs,
        onExpire: detail =>
          appendLog(
            `[${kind}] startup watchdog fired: ${detail}; killing worker for restart`,
          ),
      })
    }
    child.stdout?.on('data', (chunk: Buffer) => {
      appendLog(`[${kind}] ${chunk.toString('utf8').trimEnd()}`)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      appendLog(`[${kind}] ${chunk.toString('utf8').trimEnd()}`)
    })
    child.once('exit', (code, signal) => {
      appendLog(`[${kind}] exited (code ${code ?? 'null'}, signal ${signal ?? 'none'})`)
      const state = children.get(kind)
      if (!state || shuttingDown) return
      const delay = Math.min(
        MAX_RESTART_DELAY_MS,
        1000 * 2 ** Math.min(state.restarts, 5),
      )
      state.restarts++
      state.timer = setTimeout(() => {
        state.timer = null
        state.child = spawnWorker(kind)
      }, delay)
      state.timer.unref?.()
    })
    return child
  }

  for (const kind of workers) {
    children.set(kind, { child: spawnWorker(kind), restarts: 0, timer: null })
  }
  writePidFile({
    pid: process.pid,
    startedAt: Date.now(),
    workers,
    entry,
  })
  appendLog(`daemon started pid=${process.pid} workers=${workers.join(',')}`)
  process.stderr.write(
    `Daemon started (pid ${process.pid}, workers: ${workers.join(', ')})\n`,
  )

  await new Promise<void>(resolve => {
    const shutdown = (): void => {
      if (shuttingDown) return
      shuttingDown = true
      appendLog('daemon shutting down')
      for (const state of children.values()) {
        if (state.timer) clearTimeout(state.timer)
        state.child?.kill('SIGTERM')
      }
      removePidFile()
      resolve()
    }
    process.once('SIGTERM', shutdown)
    process.once('SIGINT', shutdown)
  })
}

async function stopDaemon(): Promise<void> {
  const info = readPidFile()
  if (!info || !isProcessRunning(info.pid)) {
    removePidFile()
    process.stderr.write('No daemon is running\n')
    return
  }

  process.stderr.write(`Stopping daemon (pid ${info.pid})…\n`)
  try {
    process.kill(info.pid, 'SIGTERM')
  } catch {
    removePidFile()
    return
  }
  const deadline = Date.now() + STOP_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (!isProcessRunning(info.pid)) {
      removePidFile()
      process.stderr.write('Daemon stopped\n')
      return
    }
    await sleep(100)
  }
  try {
    process.kill(info.pid, 'SIGKILL')
  } catch {
    // already gone
  }
  removePidFile()
  process.stderr.write('Daemon did not stop in time and was killed\n')
}

function statusDaemon(): void {
  const info = readPidFile()
  if (!info || !isProcessRunning(info.pid)) {
    process.stderr.write('Daemon is not running\n')
    if (info) removePidFile()
    process.exitCode = 1
    return
  }
  process.stdout.write(
    [
      `Daemon running`,
      `  pid       ${info.pid}`,
      `  workers   ${info.workers.join(', ')}`,
      `  started   ${new Date(info.startedAt).toISOString()}`,
      `  log       ${logFilePath()}`,
      '',
    ].join('\n'),
  )
}

function logsDaemon(): void {
  let content: string
  try {
    content = readFileSync(logFilePath(), 'utf8')
  } catch {
    process.stderr.write(`No daemon log at ${logFilePath()}\n`)
    process.exitCode = 1
    return
  }
  const lines = content.split(/\r?\n/).filter(Boolean)
  process.stdout.write(lines.slice(-100).join('\n') + '\n')
}

function printHelp(): void {
  process.stderr.write(
    [
      'Usage: fang daemon [command]',
      '',
      'Commands:',
      '  start     Start the supervisor (default)',
      '  stop      Stop a running supervisor',
      '  status    Show supervisor status',
      '  logs      Print the last 100 log lines',
      '  restart   Stop then start',
      '',
      `Worker kinds: ${listWorkerKinds().join(', ')}`,
      '',
    ].join('\n'),
  )
}

/** Entrypoint for the `fang daemon` subcommand. */
export async function daemonMain(args: string[]): Promise<void> {
  const subcommand = args[0] ?? 'start'
  switch (subcommand) {
    case 'start':
      await startDaemon()
      return
    case 'stop':
      await stopDaemon()
      return
    case 'status':
      statusDaemon()
      return
    case 'logs':
      logsDaemon()
      return
    case 'restart':
      await stopDaemon()
      await startDaemon()
      return
    case 'help':
    case '--help':
    case '-h':
      printHelp()
      return
    default:
      process.stderr.write(`Unknown daemon command: ${subcommand}\n\n`)
      printHelp()
      process.exitCode = 1
  }
}
