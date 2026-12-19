#!/usr/bin/env bun
/**
 * Self-checks for the per-tool debug session (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-debug-session.ts
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

// Sandbox the Fang home before the module resolves it.
const sandbox = mkdtempSync(join(tmpdir(), 'fang-debug-session-'))
process.env.FANG_CONFIG_DIR = sandbox

const { DebugSession } = await import('../src/tools/debugSession.js')

let failures = 0
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

try {
  // --- inactive -----------------------------------------------------------
  delete process.env.WEB_TOOLS_DEBUG
  const off = new DebugSession('web', { envVar: 'WEB_TOOLS_DEBUG' })
  check('inactive by default', !off.active && off.sessionId === '')
  off.logCall('search', { query: 'x' })
  check('an inactive session saves nothing', off.save() === undefined)

  // --- enabled by env -----------------------------------------------------
  process.env.WEB_TOOLS_DEBUG = 'true'
  const viaEnv = new DebugSession('web', { envVar: 'WEB_TOOLS_DEBUG' })
  check('the env var enables it', viaEnv.active && viaEnv.sessionId.length > 0)
  delete process.env.WEB_TOOLS_DEBUG

  // --- records and saves --------------------------------------------------
  const on = new DebugSession('web', { envVar: 'WEB_TOOLS_DEBUG', enabled: true })
  on.logCall('search', { query: 'typescript', results: 3 })
  on.logCall('fetch', { url: 'https://example.com' })
  const path = on.save()
  check('save returns the file path', path !== undefined && existsSync(path))
  const payload = JSON.parse(readFileSync(path!, 'utf8')) as {
    session_id: string
    start_time: string
    end_time: string
    debug_enabled: boolean
    total_calls: number
    tool_calls: Array<{ timestamp: string; toolName: string; query?: string }>
  }
  check('the log records the session', payload.session_id === on.sessionId && payload.debug_enabled === true)
  check('the log has start and end times', Boolean(payload.start_time) && Boolean(payload.end_time))
  check('the log counts its calls', payload.total_calls === 2 && payload.tool_calls.length === 2)
  check(
    'each call has a timestamp, a name and its data',
    payload.tool_calls.every(call => Boolean(call.timestamp)) &&
      payload.tool_calls[0]!.toolName === 'search' &&
      payload.tool_calls[0]!.query === 'typescript',
  )
  check('the file lives under the sandboxed home logs', path!.startsWith(join(sandbox, 'logs')))

  // --- sessions are distinct ---------------------------------------------
  const other = new DebugSession('web', { envVar: 'WEB_TOOLS_DEBUG', enabled: true })
  check('each session has its own id', other.sessionId !== on.sessionId)
  check('the file names the session', path!.includes(on.sessionId))
} finally {
  rmSync(sandbox, { recursive: true, force: true })
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
