/**
 * Background session management: `claude ps|logs|attach|kill` and
 * `claude --bg <prompt>`.
 *
 * Sessions register themselves in ~/.claude/sessions/<pid>.json (see
 * concurrentSessions.ts). Background sessions are ordinary CLI processes
 * spawned detached (inside tmux when available so they can be attached to);
 * their output goes to a log file recorded in the registry entry.
 */
import { closeSync, mkdirSync, openSync, readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'
import { execFileSync, spawn } from 'child_process'
import { randomUUID } from 'crypto'
import { getClaudeConfigHomeDir } from '../utils/envUtils.js'
import { isProcessRunning } from '../utils/genericProcessUtils.js'
import { errorMessage } from '../utils/errors.js'
import { jsonParse } from '../utils/slowOperations.js'

type SessionEntry = {
  pid: number
  sessionId?: string
  cwd?: string
  startedAt?: number
  kind?: 'interactive' | 'bg' | 'daemon' | 'daemon-worker'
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

/** All live sessions, newest first. */
function listLiveSessions(): SessionEntry[] {
  const dir = getSessionsDir()
  let files: string[]
  try {
    files = readdirSync(dir).filter(file => /^\d+\.json$/.test(file))
  } catch {
    return []
  }  const sessions: SessionEntry[] = []
  for (const file of files) {
    const pid = parseInt(file.slice(0, -5), 10)
    if (pid !== process.pid && !isProcessRunning(pid)) continue
    try {
      const data = jsonParse(
        readFileSync(join(dir, file), 'utf8'),
      ) as Omit<SessionEntry, 'pid'>
      sessions.push({ ...data, pid })
    } catch {
      // corrupt registry entry - skip
    }
  }
  return sessions.sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))
}

/** Resolve a session by pid, full/partial session id or name. */
function resolveSession(id: string | undefined): SessionEntry | null {
  const sessions = listLiveSessions()
  if (!id) return sessions[0] ?? null
  if (/^\d+$/.test(id)) {
    return sessions.find(session => session.pid === Number(id)) ?? null
  }
  const lower = id.toLowerCase()
  return (
    sessions.find(session => session.sessionId?.toLowerCase() === lower) ??
    sessions.find(session => session.name?.toLowerCase() === lower) ??
    sessions.find(session => session.sessionId?.toLowerCase().startsWith(lower)) ??
    sessions.find(session => session.name?.toLowerCase().startsWith(lower)) ??
    null
  )
}

function formatAge(startedAt: number | undefined): string {
  if (!startedAt) return '-'
  const seconds = Math.max(0, Math.round((Date.now() - startedAt) / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  return `${hours}h${minutes % 60}m`
}

function sessionLabel(session: SessionEntry): string {
  return session.name ?? session.sessionId?.slice(0, 8) ?? String(session.pid)
}

/** `claude ps [--json]` - list live sessions. */
export async function psHandler(args: string[]): Promise<void> {
  const sessions = listLiveSessions()
  if (args.includes('--json')) {
    process.stdout.write(JSON.stringify(sessions, null, 2) + '\n')
    return
  }
  if (sessions.length === 0) {
    process.stdout.write('No active sessions\n')
    return
  }

  const rows = sessions.map(session => ({
    name: sessionLabel(session),
    kind: session.kind ?? 'interactive',
    pid: String(session.pid),
    status: session.status ?? 'idle',
    age: formatAge(session.startedAt),
    cwd: session.cwd ?? '',
  }))
  const header = { name: 'NAME', kind: 'KIND', pid: 'PID', status: 'STATUS', age: 'UPTIME', cwd: 'CWD' }
  const all = [header, ...rows]
  const widths = {
    name: Math.max(...all.map(row => row.name.length)),
    kind: Math.max(...all.map(row => row.kind.length)),
    pid: Math.max(...all.map(row => row.pid.length)),
    status: Math.max(...all.map(row => row.status.length)),
    age: Math.max(...all.map(row => row.age.length)),
  }
  for (const row of all) {
    process.stdout.write(
      `${row.name.padEnd(widths.name)}  ${row.kind.padEnd(widths.kind)}  ${row.pid.padEnd(widths.pid)}  ${row.status.padEnd(widths.status)}  ${row.age.padEnd(widths.age)}  ${row.cwd}\n`,
    )
  }
}

/** `claude logs <id>` - print the tail of a session's log. */
export async function logsHandler(id: string | undefined): Promise<void> {
  const session = resolveSession(id)
  if (!session) {
    process.stderr.write(`No live session matching '${id ?? ''}'\n`)
    process.exitCode = 1
    return
  }
  if (!session.logPath) {
    process.stderr.write(
      `Session ${sessionLabel(session)} has no log file (not a background session)\n`,
    )
    process.exitCode = 1
    return
  }
  try {
    const content = readFileSync(session.logPath, 'utf8')
    const lines = content.split(/\r?\n/)
    process.stdout.write(lines.slice(-200).join('\n'))
  } catch (error) {
    process.stderr.write(
      `Failed to read ${session.logPath}: ${errorMessage(error)}\n`,
    )
    process.exitCode = 1
  }
}

function hasTmux(): boolean {
  try {
    execFileSync('tmux', ['-V'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

/** `claude attach <id>` - attach to a background session's tmux window. */
export async function attachHandler(id: string | undefined): Promise<void> {
  const session = resolveSession(id)
  if (!session) {
    process.stderr.write(`No live session matching '${id ?? ''}'\n`)
    process.exitCode = 1
    return
  }
  if (session.kind !== 'bg') {
    process.stderr.write(
      `Session ${sessionLabel(session)} is a ${session.kind ?? 'interactive'} session and cannot be attached to\n`,
    )
    process.exitCode = 1
    return
  }
  if (!hasTmux()) {
    process.stderr.write('tmux is required to attach to background sessions\n')
    process.exitCode = 1
    return
  }
  const tmux = spawn('tmux', ['attach-session', '-t', session.name ?? sessionLabel(session)], {
    stdio: 'inherit',
  })
  await new Promise<void>(resolve => tmux.once('exit', () => resolve()))
}

/** `claude kill <id>` - stop a background session. */
export async function killHandler(id: string | undefined): Promise<void> {
  const session = resolveSession(id)
  if (!session) {
    process.stderr.write(`No live session matching '${id ?? ''}'\n`)
    process.exitCode = 1
    return
  }
  if (session.pid === process.pid) {
    process.stderr.write('Refusing to kill the current session\n')
    process.exitCode = 1
    return
  }
  if (hasTmux() && session.name) {
    spawn('tmux', ['kill-session', '-t', session.name], { stdio: 'ignore' })
  }
  try {
    process.kill(session.pid, 'SIGTERM')
  } catch (error) {
    process.stderr.write(`Failed to kill ${session.pid}: ${errorMessage(error)}\n`)
    process.exitCode = 1
    return
  }
  process.stdout.write(`Stopped ${sessionLabel(session)} (pid ${session.pid})\n`)
}

/**
 * `claude --bg <prompt> [--name <name>]` - start a background session.
 *
 * The child registers itself in the sessions registry. When tmux is
 * available it runs inside a detached tmux session so `claude attach` works;
 * otherwise it is a plain detached process.
 */
export async function handleBgFlag(args: string[]): Promise<void> {
  const flagIndex = Math.max(args.indexOf('--bg'), args.indexOf('--background'))
  if (flagIndex === -1) return

  const rest = args.filter((_, i) => i !== flagIndex)
  const nameIndex = rest.indexOf('--name')
  const name =
    nameIndex !== -1 ? rest[nameIndex + 1] : undefined
  if (nameIndex !== -1) rest.splice(nameIndex, 2)
  const prompt = rest.join(' ').trim()
  if (!prompt) {
    process.stderr.write('Usage: claude --bg "<prompt>" [--name <name>]\n')
    process.exitCode = 1
    return
  }

  const entry = process.argv[1]
  if (!entry) {
    process.stderr.write('Cannot start background session: entrypoint not found\n')
    process.exitCode = 1
    return
  }

  const sessionId = randomUUID()
  const sessionName = name ?? `bg-${sessionId.slice(0, 8)}`
  const logDir = join(getClaudeConfigHomeDir(), 'sessions', 'logs')
  const logPath = join(logDir, `${sessionName}.log`)
  try {
    mkdirSync(logDir, { recursive: true })
  } catch {
    // best effort
  }

  const childArgs = ['-p', prompt, '--session-id', sessionId]
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    FANG_SESSION_KIND: 'bg',
    FANG_SESSION_NAME: sessionName,
    FANG_SESSION_LOG: logPath,
  }

  if (hasTmux()) {
    const quoted = [process.execPath, entry, ...childArgs]
      .map(part => `'${part.replace(/'/g, `'\\''`)}'`)
      .join(' ')
    const tmux = spawn(
      'tmux',
      ['new-session', '-d', '-s', sessionName, `${quoted} 2>&1 | tee -a '${logPath}'`],
      { detached: true, stdio: 'ignore', env },
    )
    tmux.unref()
    process.stdout.write(
      `Started background session ${sessionName}\nAttach with: claude attach ${sessionName}\n`,
    )
    return
  }

  const logFd = openSync(logPath, 'a')
  const child = spawn(process.execPath, [entry, ...childArgs], {
    detached: true,
    stdio: ['ignore', logFd, logFd],
    env,
  })
  child.unref()
  closeSync(logFd)
  process.stdout.write(
    `Started background session ${sessionName} (pid ${child.pid})\nView output with: claude logs ${sessionName}\n`,
  )
}

/** Exported for tests: stat a session log. */
export function sessionLogSize(logPath: string): number {
  try {
    return statSync(logPath).size
  } catch {
    return 0
  }
}

