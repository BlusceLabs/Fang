/**
 * /fork <directive> - fork the current conversation into a background
 * worker process that executes the directive with full context.
 *
 * The child is a normal CLI process resumed from this session with
 * `--fork-session` (new session id) and a known `--session-id`, so it can be
 * attached to or resumed later.
 */
import { spawn } from 'child_process'
import { randomUUID } from 'crypto'
import { closeSync, mkdirSync, openSync } from 'fs'
import { join } from 'path'
import { getSessionId } from '../../bootstrap/state.js'
import type { LocalJSXCommandContext } from '../../commands.js'
import type { LocalCommandResult } from '../../types/command.js'
import { getCwd } from '../../utils/cwd.js'
import { getClaudeConfigHomeDir } from '../../utils/envUtils.js'

/** Entrypoint for `/fork <directive>`. */
export async function call(
  args: string,
  _context: LocalJSXCommandContext,
): Promise<LocalCommandResult> {
  const directive = args.trim()
  if (!directive) {
    return {
      type: 'text',
      value: 'Usage: /fork <directive> - forked worker needs a directive.',
    }
  }

  const entry = process.argv[1]
  if (!entry) {
    return {
      type: 'text',
      value: 'Cannot fork: CLI entrypoint not found.',
    }
  }

  const forkSessionId = randomUUID()
  const name = `fork-${forkSessionId.slice(0, 8)}`
  const logDir = join(getClaudeConfigHomeDir(), 'sessions', 'logs')
  const logPath = join(logDir, `${name}.log`)
  try {
    mkdirSync(logDir, { recursive: true })
  } catch {
    // best effort
  }

  const logFd = openSync(logPath, 'a')
  const child = spawn(
    process.execPath,
    [
      entry,
      '--resume',
      getSessionId(),
      '--fork-session',
      '--session-id',
      forkSessionId,
      '-p',
      directive,
    ],
    {
      cwd: getCwd(),
      detached: true,
      stdio: ['ignore', logFd, logFd],
      env: {
        ...process.env,
        CLAUDE_CODE_SESSION_KIND: 'bg',
        CLAUDE_CODE_SESSION_NAME: name,
        CLAUDE_CODE_SESSION_LOG: logPath,
      },
    },
  )
  child.unref()
  closeSync(logFd)

  return {
    type: 'text',
    value: [
      `Forked worker started: ${name} (pid ${child.pid ?? '?'})`,
      `  session  ${forkSessionId}`,
      `  log      ${logPath}`,
      '',
      `Watch it with: /resume ${forkSessionId} (or claude logs ${name})`,
    ].join('\n'),
  }
}
