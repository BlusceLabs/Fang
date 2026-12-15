/**
 * Session backend: spawns a local `claude` subprocess speaking stream-json.
 *
 * Named "dangerous" because the child runs with the host's filesystem and
 * shell access (no sandbox) - it is the default backend for trusted local use.
 */
import { spawn, type ChildProcess } from 'child_process'

/** Options for spawning a session process. */
export type BackendSpawnOptions = {
  /** Server-assigned session id (also the CLI session id for new sessions). */
  sessionId: string
  /** Working directory for the session. */
  cwd: string
  /** Resume this transcript instead of starting a new conversation. */
  resumeSessionId?: string
  permissionMode?: string
  dangerouslySkipPermissions?: boolean
  env?: NodeJS.ProcessEnv
}

/** A spawned session process. */
export type BackendProcess = {
  process: ChildProcess
  /** Directory the session runs in. */
  workDir: string
}

function waitForSpawn(child: ChildProcess): Promise<void> {
  return new Promise((resolve, reject) => {
    const onSpawn = () => {
      child.off('error', onError)
      resolve()
    }
    const onError = (error: Error) => {
      child.off('spawn', onSpawn)
      reject(error)
    }
    if (child.pid !== undefined) {
      resolve()
      return
    }
    child.once('spawn', onSpawn)
    child.once('error', onError)
  })
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true)
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      child.off('exit', onExit)
      resolve(false)
    }, timeoutMs)
    timer.unref?.()
    const onExit = () => {
      clearTimeout(timer)
      resolve(true)
    }
    child.once('exit', onExit)
  })
}

/** Spawns and stops local session processes. */
export class DangerousBackend {
  /** Start a session subprocess. */
  async spawn(options: BackendSpawnOptions): Promise<BackendProcess> {
    const entry = process.argv[1]
    if (!entry) {
      throw new Error('Cannot start session: CLI entrypoint not found in argv')
    }

    const args = [
      '-p',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
    ]
    if (options.resumeSessionId) {
      args.push('--resume', options.resumeSessionId)
    } else {
      args.push('--session-id', options.sessionId)
    }
    if (options.dangerouslySkipPermissions) {
      args.push('--dangerously-skip-permissions')
    } else if (options.permissionMode) {
      args.push('--permission-mode', options.permissionMode)
    }

    const child = spawn(process.execPath, [entry, ...args], {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    await waitForSpawn(child)
    return { process: child, workDir: options.cwd }
  }

  /** Stop a session process, escalating to SIGKILL after a grace period. */
  async stop(child: ChildProcess): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null) return
    child.stdin?.end()
    child.kill('SIGTERM')
    const exited = await waitForExit(child, 3000)
    if (!exited) {
      child.kill('SIGKILL')
      await waitForExit(child, 1000)
    }
  }
}
