/**
 * Logger for the session server. Everything goes to
 * ~/.claude/server.log so a detached server leaves a trail.
 */
import { appendFileSync, mkdirSync } from 'fs'
import { dirname, join } from 'path'
import { getClaudeConfigHomeDir } from '../utils/envUtils.js'

export type ServerLogger = {
  info(message: string, meta?: unknown): void
  warn(message: string, meta?: unknown): void
  error(message: string, meta?: unknown): void
  debug(message: string, meta?: unknown): void
  /** Absolute path of the log file. */
  logPath: string
}

function formatMeta(meta: unknown): string {
  if (meta === undefined) return ''
  if (meta instanceof Error) return ` ${meta.stack ?? meta.message}`
  try {
    return ` ${JSON.stringify(meta)}`
  } catch {
    return ` ${String(meta)}`
  }
}

/** Create a logger writing to the server log file. */
export function createServerLogger(): ServerLogger {
  const logPath = join(getClaudeConfigHomeDir(), 'server.log')

  const write = (level: string, message: string, meta?: unknown): void => {
    const line = `${new Date().toISOString()} [${level}] ${message}${formatMeta(meta)}\n`
    try {
      mkdirSync(dirname(logPath), { recursive: true })
      appendFileSync(logPath, line, 'utf8')
    } catch {
      // Logging must never take the server down.
    }
  }

  return {
    logPath,
    info: (message, meta) => write('info', message, meta),
    warn: (message, meta) => write('warn', message, meta),
    error: (message, meta) => write('error', message, meta),
    debug: (message, meta) => write('debug', message, meta),
  }
}
