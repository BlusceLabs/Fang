/**
 * Registry of long-running daemon workers.
 *
 * A worker is a single responsibility owned by the daemon supervisor. Each
 * runs in its own child process (`fang --daemon-worker=<kind>`) so a crash
 * or hang never takes the supervisor down with it.
 */
import { spawn } from 'child_process'
import { randomUUID } from 'crypto'
import { getProjectRoot } from '../bootstrap/state.js'
import { createCronScheduler } from '../utils/cronScheduler.js'
import { logForDebugging } from '../utils/debug.js'
import {
  markStartupReady,
  reportStartupProgress,
} from '../utils/startupProgress.js'

/** A long-running daemon worker. */
export type DaemonWorker = {
  name: string
  description: string
  /** Runs until `signal` aborts (or the process is killed). */
  run(signal: AbortSignal): Promise<void>
}

function waitForAbort(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise(resolve => {
    signal.addEventListener('abort', () => resolve(), { once: true })
  })
}

/**
 * Run one scheduled task in a fresh headless process. Fire-and-forget: a
 * failed run only logs, the scheduler keeps going.
 */
function spawnTaskRun(prompt: string): void {
  const entry = process.argv[1]
  if (!entry) return
  const child = spawn(process.execPath, [entry, '-p', prompt], {
    stdio: 'ignore',
  })
  child.once('error', error => {
    logForDebugging(`[daemon:cron] failed to spawn task run: ${error}`)
  })
}

/** Owns permanent scheduled tasks: fires them into headless runs. */
async function runCronWorker(signal: AbortSignal): Promise<void> {
  const scheduler = createCronScheduler({
    dir: getProjectRoot(),
    lockIdentity: randomUUID(),
    // Only permanent tasks belong to the daemon; session tasks stay with the
    // interactive REPL that owns them.
    filter: task => task.permanent === true,
    isLoading: () => false,
    onFire: prompt => spawnTaskRun(prompt),
    onFireTask: task => spawnTaskRun(task.prompt),
    onMissed: tasks => {
      for (const task of tasks) spawnTaskRun(task.prompt)
    },
  })
  scheduler.start()
  logForDebugging('[daemon:cron] scheduler started')
  try {
    await waitForAbort(signal)
  } finally {
    scheduler.stop()
    logForDebugging('[daemon:cron] scheduler stopped')
  }
}

/** Holds a Remote Control bridge connection for this machine. */
async function runBridgeWorker(_signal: AbortSignal): Promise<void> {
  // The bridge module graph is large; a slow cold import is startup work, not
  // a wedge, so it holds a lease across it.
  reportStartupProgress(120_000, 'bridge import')
  const { bridgeMain } = await import('../bridge/bridgeMain.js')
  const args = (process.env.FANG_DAEMON_BRIDGE_ARGS ?? '')
    .split(/\s+/)
    .filter(Boolean)
  await bridgeMain(args)
}

const workers = new Map<string, DaemonWorker>([
  [
    'cron',
    {
      name: 'cron',
      description: 'Runs permanent scheduled tasks',
      run: runCronWorker,
    },
  ],
  [
    'bridge',
    {
      name: 'bridge',
      description: 'Serves this machine as a Remote Control bridge environment',
      run: runBridgeWorker,
    },
  ],
])

/** Names of all registered worker kinds. */
export function listWorkerKinds(): string[] {
  return [...workers.keys()]
}

/**
 * Entrypoint for `fang --daemon-worker=<kind>`: run the named worker until
 * SIGTERM/SIGINT.
 */
export async function runDaemonWorker(kind: string | undefined): Promise<void> {
  const name = kind ?? 'cron'
  const worker = workers.get(name)
  if (!worker) {
    process.stderr.write(
      `Unknown daemon worker kind: ${name}. Known kinds: ${listWorkerKinds().join(', ')}\n`,
    )
    process.exit(1)
  }

  const controller = new AbortController()
  process.once('SIGTERM', () => controller.abort())
  process.once('SIGINT', () => controller.abort())

  logForDebugging(`[daemon] worker '${name}' starting`)
  // The loop is live once run() yields: a synchronous wedge inside run()
  // delays this immediate and the supervisor's watchdog kills the worker.
  setImmediate(() => markStartupReady())
  await worker.run(controller.signal)
  logForDebugging(`[daemon] worker '${name}' stopped`)
}
