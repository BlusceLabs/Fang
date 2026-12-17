#!/usr/bin/env bun
/**
 * Self-checks for the local dashboard (this checkout has no test framework;
 * scripts/check-*.ts fill that role).
 *
 * Starts the real server on a free port against a sandboxed Fang home, seeds
 * one transcript, and exercises the HTTP API and the argument contract.
 *
 * Run: bun scripts/check-dashboard.ts
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const sandbox = mkdtempSync(join(tmpdir(), 'fang-dashboard-'))
process.env.FANG_CONFIG_DIR = sandbox
process.env.NODE_ENV = 'test'
Object.assign(globalThis, { MACRO: { VERSION: 'test' } })

const { isLoopbackHost, startDashboard } = await import(
  '../web/server.js'
)
const { parseDashboardArgs } = await import('../src/cli/dashboard.js')
const { getProjectDir } = await import('../src/utils/sessionStorage.js')

let passed = 0
let failed = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    passed++
    console.log(`PASS ${name}${detail ? ` - ${detail}` : ''}`)
  } else {
    failed++
    console.log(`FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

function throws(fn: () => unknown): boolean {
  try {
    fn()
    return false
  } catch {
    return true
  }
}

try {
  // -- arguments ----------------------------------------------------------
  const defaults = parseDashboardArgs([])
  check(
    'defaults bind loopback on a free port and open the browser',
    defaults.host === '127.0.0.1' && defaults.port === 0 && defaults.open,
  )
  const explicit = parseDashboardArgs([
    '--host', '0.0.0.0', '--port', '9119', '--no-open', '--insecure',
  ])
  check(
    'flags are parsed',
    explicit.host === '0.0.0.0' && explicit.port === 9119 && !explicit.open && explicit.insecure,
  )
  check('an invalid port is rejected', throws(() => parseDashboardArgs(['--port', 'x'])))
  check('an unknown flag is rejected', throws(() => parseDashboardArgs(['--bogus'])))
  check(
    'loopback detection',
    isLoopbackHost('127.0.0.1') && isLoopbackHost('localhost') && isLoopbackHost('::1') && !isLoopbackHost('0.0.0.0'),
  )

  // -- empty home ---------------------------------------------------------
  const empty = startDashboard({ port: 0 })
  try {
    const health = (await fetch(`${empty.url}/api/health`).then(r => r.json())) as {
      ok: boolean
      version: string
    }
    check('health reports the version', health.ok && health.version === 'test')

    const page = await fetch(empty.url).then(r => r.text())
    check('the page is served', page.includes('<title>Fang Dashboard</title>'))

    const emptySessions = (await fetch(`${empty.url}/api/sessions`).then(r => r.json())) as {
      total: number
    }
    check('an empty home lists no sessions', emptySessions.total === 0)

    const emptyStats = (await fetch(`${empty.url}/api/stats`).then(r => r.json())) as {
      sessions: number
    }
    check('an empty home has no stats', emptyStats.sessions === 0)

    check('unknown routes are 404', (await fetch(`${empty.url}/nope`)).status === 404)
    check(
      'non-GET methods are refused',
      (await fetch(`${empty.url}/api/sessions`, { method: 'POST' })).status === 405,
    )
  } finally {
    empty.stop()
  }

  // -- seeded home --------------------------------------------------------
  const sessionId = '11111111-1111-4111-8111-111111111111'
  const projectDir = getProjectDir(join(sandbox, 'work', 'demo'))
  mkdirSync(projectDir, { recursive: true })
  const entry = (fields: Record<string, unknown>): string =>
    JSON.stringify({
      sessionId,
      cwd: join(sandbox, 'work', 'demo'),
      timestamp: new Date().toISOString(),
      ...fields,
    }) + '\n'
  writeFileSync(
    join(projectDir, `${sessionId}.jsonl`),
    entry({
      type: 'user',
      uuid: 'u1',
      parentUuid: null,
      message: { role: 'user', content: 'Fix the login button' },
    }) +
      entry({
        type: 'assistant',
        uuid: 'a1',
        parentUuid: 'u1',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Looking at it.' }] },
      }),
  )

  const seeded = startDashboard({ port: 0 })
  try {
    const payload = (await fetch(`${seeded.url}/api/sessions`).then(r => r.json())) as {
      total: number
      sessions: Array<{ id: string; title: string }>
    }
    check(
      'the seeded session is listed',
      payload.total === 1 && payload.sessions[0]?.id === sessionId,
      JSON.stringify(payload.sessions[0]),
    )
    const filtered = (await fetch(
      `${seeded.url}/api/sessions?q=login`,
    ).then(r => r.json())) as { total: number }
    check('the query filter matches', filtered.total === 1)
    const missed = (await fetch(
      `${seeded.url}/api/sessions?q=nothing-matches`,
    ).then(r => r.json())) as { total: number }
    check('the query filter excludes', missed.total === 0)

    const stats = (await fetch(`${seeded.url}/api/stats`).then(r => r.json())) as {
      sessions: number
      projects: number
      totalBytes: number
    }
    check(
      'stats aggregate the listing',
      stats.sessions === 1 && stats.projects === 1 && stats.totalBytes > 0,
      JSON.stringify(stats),
    )
  } finally {
    seeded.stop()
  }
} finally {
  rmSync(sandbox, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
