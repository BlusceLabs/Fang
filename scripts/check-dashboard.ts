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
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { request } from 'http'
import { tmpdir } from 'os'
import { join } from 'path'

const sandbox = mkdtempSync(join(tmpdir(), 'fang-dashboard-'))
process.env.FANG_CONFIG_DIR = sandbox
process.env.NODE_ENV = 'test'
Object.assign(globalThis, { MACRO: { VERSION: 'test' } })

const { isLoopbackHost, isAllowedHost, startDashboard } = await import(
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
  check(
    'a loopback bind only accepts loopback Host headers',
    isAllowedHost('127.0.0.1:1234', '127.0.0.1') &&
      isAllowedHost('localhost:80', '127.0.0.1') &&
      isAllowedHost('[::1]:80', '127.0.0.1') &&
      !isAllowedHost('evil.example:80', '127.0.0.1'),
  )
  check(
    'an exposed bind accepts any Host',
    isAllowedHost('evil.example', '0.0.0.0'),
  )

  // -- theme palettes: css and catalog agree, and every theme is legible ----
  const { THEME_TOKENS, contrastRatio } = await import('../web/theme.js')
  const css = readFileSync(join(import.meta.dir, '..', 'web', 'style.css'), 'utf8')
  const cssBlock = (pattern: RegExp): Record<string, string> => {
    const body = pattern.exec(css)?.[1] ?? ''
    const tokens: Record<string, string> = {}
    for (const match of body.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) {
      tokens[match[1]!] = match[2]!.trim()
    }
    return tokens
  }
  const cssThemes = {
    dark: cssBlock(/:root \{([\s\S]*?)\}/),
    light: cssBlock(/:root\[data-theme='light'\] \{([\s\S]*?)\}/),
  }
  const TOKEN_VARS: Record<keyof typeof THEME_TOKENS.dark, string> = {
    bg: 'bg',
    panel: 'panel',
    panel2: 'panel-2',
    border: 'border',
    text: 'text',
    dim: 'dim',
    accent: 'accent',
    ok: 'ok',
    bad: 'bad',
    codeBg: 'code-bg',
  }
  for (const name of ['dark', 'light'] as const) {
    const tokens = THEME_TOKENS[name]
    const fromCss = cssThemes[name]
    const mismatched = (
      Object.entries(TOKEN_VARS) as Array<[keyof typeof tokens, string]>
    ).filter(([key, cssVar]) => fromCss[cssVar] !== tokens[key])
    check(
      `${name}: the css palette matches the catalog`,
      mismatched.length === 0,
      mismatched
        .map(
          ([key, cssVar]) =>
            `${key}: css ${fromCss[cssVar] ?? '?'} vs ts ${tokens[key]}`,
        )
        .join('; '),
    )
    check(
      `${name}: body text is legible`,
      contrastRatio(tokens.text, tokens.bg) >= 4.5,
      contrastRatio(tokens.text, tokens.bg).toFixed(2),
    )
    check(
      `${name}: secondary text is legible`,
      contrastRatio(tokens.dim, tokens.bg) >= 3,
      contrastRatio(tokens.dim, tokens.bg).toFixed(2),
    )
    check(
      `${name}: the accent is legible`,
      contrastRatio(tokens.accent, tokens.bg) >= 3,
      contrastRatio(tokens.accent, tokens.bg).toFixed(2),
    )
    check(
      `${name}: text on panels is legible`,
      contrastRatio(tokens.text, tokens.panel) >= 4.5,
      contrastRatio(tokens.text, tokens.panel).toFixed(2),
    )
    check(
      `${name}: status colors are legible`,
      Math.min(
        contrastRatio(tokens.ok, tokens.bg),
        contrastRatio(tokens.bad, tokens.bg),
      ) >= 3,
      Math.min(
        contrastRatio(tokens.ok, tokens.bg),
        contrastRatio(tokens.bad, tokens.bg),
      ).toFixed(2),
    )
  }

  // -- empty home ---------------------------------------------------------
  const empty = startDashboard({ port: 0 })
  try {
    const health = (await fetch(`${empty.url}/api/health`).then(r => r.json())) as {
      ok: boolean
      version: string
      home?: string
    }
    check('health reports the version', health.ok && health.version === 'test')
    check(
      'health names the served home',
      health.home === sandbox,
      health.home,
    )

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
    check(
      'responses carry no permissive CORS header',
      (await fetch(`${empty.url}/api/health`)).headers.get(
        'access-control-allow-origin',
      ) === null,
    )

    // A forged Host header (DNS rebinding) is refused before any route runs.
    const statusWithHost = (hostHeader: string): Promise<number> => {
      const target = new URL(empty.url)
      return new Promise((resolve, reject) => {
        const req = request(
          {
            host: target.hostname,
            port: target.port,
            path: '/api/health',
            headers: { host: hostHeader },
          },
          res => {
            res.resume()
            resolve(res.statusCode ?? 0)
          },
        )
        req.on('error', reject)
        req.end()
      })
    }
    check('a forged Host is refused', (await statusWithHost('evil.example')) === 421)
    check('a loopback Host is served', (await statusWithHost('127.0.0.1')) === 200)
  } finally {
    empty.stop()
  }

  // -- seeded home --------------------------------------------------------
  const sessionId = '11111111-1111-4111-8111-111111111111'
  const projectDir = getProjectDir(join(sandbox, 'work', 'demo'))
  mkdirSync(projectDir, { recursive: true })
  const { setSecret } = await import('../src/services/secrets/index.js')
  const secretValue = 'dash-secret-value-42'
  await setSecret({ name: 'DASH_SECRET', value: secretValue, scope: 'global' })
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
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: `Looking at it. Key: ${secretValue}` }],
        },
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

    // -- session detail ---------------------------------------------------
    const detail = (await fetch(
      `${seeded.url}/api/sessions/${sessionId}`,
    ).then(r => r.json())) as {
      id: string
      total: number
      messages: Array<{ role: string; text: string }>
    }
    check(
      'the transcript is served',
      detail.id === sessionId &&
        detail.total === 2 &&
        detail.messages[0]?.role === 'user' &&
        detail.messages[0]?.text.includes('Fix the login button') &&
        detail.messages[1]?.role === 'assistant',
      JSON.stringify({ total: detail.total, roles: detail.messages.map(m => m.role) }),
    )
    check(
      'secret values are redacted from the transcript',
      !JSON.stringify(detail).includes(secretValue) &&
        (detail.messages[1]?.text ?? '').includes('[REDACTED'),
      detail.messages[1]?.text,
    )
    check(
      'an unknown session is 404',
      (await fetch(`${seeded.url}/api/sessions/does-not-exist`)).status === 404,
    )
    check(
      'an invalid session id is 400',
      (await fetch(`${seeded.url}/api/sessions/bad!id`)).status === 400,
    )

    // -- transcript paging ---------------------------------------------------
    type Page = { total: number; offset: number; limit: number; messages: Array<{ role: string }> }
    const latest = (await fetch(`${seeded.url}/api/sessions/${sessionId}`).then(r => r.json())) as Page
    check(
      'the default window is the last page',
      latest.total === 2 && latest.offset === 0 && latest.limit === 40 && latest.messages.length === 2,
      JSON.stringify({ offset: latest.offset, limit: latest.limit }),
    )
    const windowed = (await fetch(
      `${seeded.url}/api/sessions/${sessionId}?offset=1&limit=1`,
    ).then(r => r.json())) as Page
    check(
      'an explicit window is honored',
      windowed.offset === 1 && windowed.limit === 1 && windowed.messages.length === 1 &&
        windowed.messages[0]?.role === 'assistant',
      JSON.stringify(windowed.messages.map(m => m.role)),
    )
    const fromStart = (await fetch(
      `${seeded.url}/api/sessions/${sessionId}?offset=0&limit=10`,
    ).then(r => r.json())) as Page
    check('offset 0 reads the beginning', fromStart.offset === 0 && fromStart.messages[0]?.role === 'user')
    const clamped = (await fetch(
      `${seeded.url}/api/sessions/${sessionId}?offset=99`,
    ).then(r => r.json())) as Page
    check('an offset past the end clamps', clamped.offset === 2 && clamped.messages.length === 0)
    const badLimit = (await fetch(
      `${seeded.url}/api/sessions/${sessionId}?limit=abc`,
    ).then(r => r.json())) as Page
    check('a non-numeric limit falls back', badLimit.limit === 40)
    const bigLimit = (await fetch(
      `${seeded.url}/api/sessions/${sessionId}?limit=1000`,
    ).then(r => r.json())) as Page
    check('an oversized limit is clamped', bigLimit.limit === 40)
    const aroundFirst = (await fetch(
      `${seeded.url}/api/sessions/${sessionId}?around=u1&limit=1`,
    ).then(r => r.json())) as Page
    check(
      'around opens the window at the message',
      aroundFirst.offset === 0 && aroundFirst.messages[0]?.role === 'user',
      JSON.stringify({ offset: aroundFirst.offset, role: aroundFirst.messages[0]?.role }),
    )
    const aroundUnknown = (await fetch(
      `${seeded.url}/api/sessions/${sessionId}?around=no-such-message&limit=1`,
    ).then(r => r.json())) as Page
    check(
      'an unknown around falls back to the latest page',
      aroundUnknown.offset === 1 && aroundUnknown.messages[0]?.role === 'assistant',
      String(aroundUnknown.offset),
    )
    const offsetWins = (await fetch(
      `${seeded.url}/api/sessions/${sessionId}?around=u1&offset=1&limit=1`,
    ).then(r => r.json())) as Page
    check('an explicit offset wins over around', offsetWins.offset === 1)

    // -- transcript export ---------------------------------------------------
    const exported = await fetch(`${seeded.url}/api/sessions/${sessionId}/export`)
    const exportBody = await exported.text()
    check(
      'the export is an attachment',
      exported.status === 200 &&
        (exported.headers.get('content-type') ?? '').startsWith('text/markdown') &&
        (exported.headers.get('content-disposition') ?? '').includes(
          `fang-session-${sessionId}.md`,
        ),
      exported.headers.get('content-disposition') ?? '',
    )
    check(
      'the export carries the whole transcript',
      exportBody.includes('# Session') &&
        exportBody.includes('Fix the login button') &&
        exportBody.includes('Looking at it.'),
    )
    check(
      'the export is redacted',
      !exportBody.includes(secretValue),
      exportBody.includes('[REDACTED') ? 'redacted' : '',
    )
    check(
      'an unknown session export is 404',
      (await fetch(`${seeded.url}/api/sessions/nope/export`)).status === 404,
    )

    // -- secrets (names only) ---------------------------------------------
    const secrets = (await fetch(`${seeded.url}/api/secrets`).then(r =>
      r.json(),
    )) as { secrets: Array<{ name: string; scope: string }> }
    check(
      'secret names and scopes are listed',
      secrets.secrets.some(
        secret => secret.name === 'DASH_SECRET' && secret.scope === 'global',
      ),
      JSON.stringify(secrets.secrets),
    )
    check(
      'secret values are never listed',
      !JSON.stringify(secrets).includes(secretValue),
    )

    // -- logs -------------------------------------------------------------
    mkdirSync(join(sandbox, 'debug'), { recursive: true })
    writeFileSync(
      join(sandbox, 'debug', 'session.txt'),
      `line one\nKey: ${secretValue}\n`,
    )
    const logs = (await fetch(`${seeded.url}/api/logs`).then(r => r.json())) as {
      logs: Array<{ name: string }>
    }
    check(
      'debug logs are listed',
      logs.logs.some(log => log.name === 'session.txt'),
      JSON.stringify(logs.logs),
    )
    const tail = (await fetch(`${seeded.url}/api/logs/session.txt`).then(r =>
      r.json(),
    )) as { text: string }
    check('a log tail is served', tail.text.includes('line one'))
    check(
      'secret values are redacted from logs',
      !tail.text.includes(secretValue),
      tail.text,
    )
    check(
      'an invalid log name is 400',
      (await fetch(`${seeded.url}/api/logs/..%2Fsecrets.json`)).status === 400,
    )
    check(
      'an unknown log is 404',
      (await fetch(`${seeded.url}/api/logs/nope.txt`)).status === 404,
    )
    const exportedLog = await fetch(`${seeded.url}/api/logs/session.txt/export`)
    const exportedBody = await exportedLog.text()
    check(
      'a whole log is exported as an attachment',
      exportedLog.status === 200 &&
        (exportedLog.headers.get('content-disposition') ?? '').includes(
          'session.txt',
        ),
      exportedLog.headers.get('content-disposition') ?? '',
    )
    check('the export is redacted', !exportedBody.includes(secretValue), exportedBody.slice(0, 60))
    check(
      'an invalid log export is 400',
      (await fetch(`${seeded.url}/api/logs/bad%20name/export`)).status === 400,
    )
    check(
      'an unknown log export is 404',
      (await fetch(`${seeded.url}/api/logs/nope.txt/export`)).status === 404,
    )

    // -- model route -------------------------------------------------------
    const modelGet = (await fetch(`${seeded.url}/api/model`).then(r =>
      r.json(),
    )) as { provider: string; model: string; baseUrl: string; recent: unknown[] }
    check(
      'the model route is readable',
      typeof modelGet.provider === 'string' &&
        typeof modelGet.model === 'string' &&
        Array.isArray(modelGet.recent),
      JSON.stringify({ provider: modelGet.provider, model: modelGet.model }),
    )

    const postModel = (
      body: string,
      options: { origin?: string; contentType?: string } = {},
    ): Promise<Response> =>
      fetch(`${seeded.url}/api/model`, {
        method: 'POST',
        headers: {
          'content-type': options.contentType ?? 'application/json',
          ...(options.origin ? { origin: options.origin } : {}),
        },
        body,
      })

    const saved = await postModel(
      JSON.stringify({ provider: 'openrouter', model: 'anthropic/sonnet-4-6' }),
    )
    const savedPayload = (await saved.json()) as { provider: string; model: string; recent: Array<{ providerId: string; modelId: string }> }
    check(
      'a model update is applied',
      saved.status === 200 && savedPayload.provider === 'openrouter' && savedPayload.model === 'anthropic/sonnet-4-6',
      JSON.stringify(savedPayload.provider ? { provider: savedPayload.provider, model: savedPayload.model } : savedPayload),
    )
    check(
      'the update is remembered as recent',
      savedPayload.recent.some(ref => ref.providerId === 'openrouter' && ref.modelId === 'anthropic/sonnet-4-6'),
    )
    const reread = (await fetch(`${seeded.url}/api/model`).then(r => r.json())) as { provider: string; model: string }
    check(
      'a later read sees the update',
      reread.provider === 'openrouter' && reread.model === 'anthropic/sonnet-4-6',
      // The write goes through the CLI's config layer, which keeps writes
      // in memory under NODE_ENV=test (a check never touches real config).
    )

    check(
      'a base URL update is accepted',
      (await postModel(JSON.stringify({ baseUrl: 'https://gateway.example/v1' }))).status === 200,
    )
    check(
      'a non-http base URL is refused',
      (await postModel(JSON.stringify({ baseUrl: 'ftp://x' }))).status === 400,
    )
    check(
      'an empty field is refused',
      (await postModel(JSON.stringify({ model: '   ' }))).status === 400,
    )
    check(
      'an oversized field is refused',
      (await postModel(JSON.stringify({ model: 'x'.repeat(500) }))).status === 400,
    )
    check(
      'an empty update is refused',
      (await postModel('{}')).status === 400,
    )
    check(
      'invalid json is refused',
      (await postModel('{nope')).status === 400,
    )
    check(
      'a non-json body is refused',
      (await postModel('model=x', { contentType: 'text/plain' })).status === 415,
    )
    check(
      'a cross-origin update is refused',
      (await postModel(JSON.stringify({ model: 'x' }), { origin: 'http://evil.example' })).status === 403,
    )
    check(
      'a same-origin update is accepted',
      (await postModel(JSON.stringify({ baseUrl: 'https://ok.example/v1' }), { origin: seeded.url })).status === 200,
    )

    // -- favorites ---------------------------------------------------------
    const postFavorite = (body: string): Promise<Response> =>
      fetch(`${seeded.url}/api/model/favorite`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      })
    const favorited = (await postFavorite(
      JSON.stringify({ provider: 'openrouter', model: 'anthropic/sonnet-4-6' }),
    ).then(r => r.json())) as { favorites: Array<{ providerId: string; modelId: string }> }
    check(
      'a favorite is recorded',
      favorited.favorites.some(
        ref => ref.providerId === 'openrouter' && ref.modelId === 'anthropic/sonnet-4-6',
      ),
      JSON.stringify(favorited.favorites),
    )
    const unfavorited = (await postFavorite(
      JSON.stringify({ provider: 'openrouter', model: 'anthropic/sonnet-4-6' }),
    ).then(r => r.json())) as { favorites: unknown[] }
    check('toggling again removes it', unfavorited.favorites.length === 0)
    check(
      'a favorite needs both fields',
      (await postFavorite(JSON.stringify({ provider: 'openrouter' }))).status === 400,
    )
    check(
      'GET on the favorite route is refused',
      (await fetch(`${seeded.url}/api/model/favorite`)).status === 405,
    )

    // -- full-text search --------------------------------------------------
    const found = (await fetch(`${seeded.url}/api/search?q=login`).then(r =>
      r.json(),
    )) as {
      results: Array<{ sessionId: string; matches: Array<{ snippet: string }> }>
    }
    check(
      'full-text search finds the session',
      found.results.some(hit => hit.sessionId === sessionId),
      JSON.stringify(found.results.map(hit => hit.sessionId)),
    )
    check(
      'a match carries a snippet',
      found.results.some(hit =>
        hit.matches.some(match => match.snippet.includes('login')),
      ),
      JSON.stringify(found.results[0]?.matches),
    )
    const emptySearch = (await fetch(`${seeded.url}/api/search?q=`).then(r =>
      r.json(),
    )) as { results: unknown[] }
    check('an empty query searches nothing', emptySearch.results.length === 0)
    const missSearch = (await fetch(
      `${seeded.url}/api/search?q=zzz-nothing-matches`,
    ).then(r => r.json())) as { results: unknown[] }
    check(
      'a non-matching query returns nothing',
      missSearch.results.length === 0,
    )
  } finally {
    seeded.stop()
  }

  // -- chat: the real CLI, run headless ------------------------------------
  // A stub CLI stands in for Fang here: the real one would need model
  // credentials, but the contract under test is the spawn and the relay.
  const stubCli = join(sandbox, 'stub-cli.ts')
  writeFileSync(
    stubCli,
    [
      'const args = process.argv.slice(2)',
      "const promptIndex = args.indexOf('-p')",
      "const prompt = promptIndex >= 0 ? (args[promptIndex + 1] ?? '') : ''",
      "console.log(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'partial' } } }))",
      "console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'echo: ' + prompt }] } }))",
      "console.log(JSON.stringify({ type: 'result', subtype: 'success', session_id: 'stub-session', result: args.join(' ') }))",
    ].join('\n'),
  )
  const chat = startDashboard({ port: 0, cliEntry: stubCli })
  try {
    const postChat = (
      origin: string | null,
      body: string,
      contentType = 'application/json',
    ): Promise<{ status: number; body: string }> => {
      const target = new URL(chat.url)
      return new Promise((resolve, reject) => {
        const headers: Record<string, string | number> = {
          'content-type': contentType,
          'content-length': Buffer.byteLength(body),
        }
        if (origin !== null) headers.origin = origin
        const req = request(
          {
            host: target.hostname,
            port: target.port,
            path: '/api/chat',
            method: 'POST',
            headers,
          },
          res => {
            let data = ''
            res.on('data', chunk => {
              data += chunk
            })
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data }))
          },
        )
        req.on('error', reject)
        req.end(body)
      })
    }

    const turn = await postChat(null, JSON.stringify({ prompt: 'hello' }))
    check(
      'a chat turn streams the CLI events',
      turn.status === 200 &&
        turn.body.includes('echo: hello') &&
        turn.body.includes('stub-session'),
      turn.body.slice(0, 140),
    )
    check(
      'partial-message streaming is requested',
      turn.body.includes('--include-partial-messages'),
    )
    check(
      'stream_event records are relayed',
      turn.body.includes('"type":"stream_event"') && turn.body.includes('text_delta'),
    )
    const resumed = await postChat(
      null,
      JSON.stringify({ prompt: 'again', sessionId: 'stub-session' }),
    )
    check(
      'the session is resumed',
      resumed.status === 200 && resumed.body.includes('--resume stub-session'),
      resumed.body.slice(0, 160),
    )
    check(
      'a same-origin turn is accepted',
      (await postChat(new URL(chat.url).origin, JSON.stringify({ prompt: 'hi' })))
        .status === 200,
    )
    check(
      'a cross-origin turn is refused',
      (await postChat('http://evil.example', JSON.stringify({ prompt: 'hi' })))
        .status === 403,
    )
    check(
      'a non-JSON body is refused',
      (await postChat(null, 'hi', 'text/plain')).status === 415,
    )
    check(
      'an empty prompt is refused',
      (await postChat(null, JSON.stringify({ prompt: '   ' }))).status === 400,
    )
    check(
      'an invalid session id is refused',
      (await postChat(null, JSON.stringify({ prompt: 'x', sessionId: '../escape' })))
        .status === 400,
    )
    check('GET on chat is refused', (await fetch(`${chat.url}/api/chat`)).status === 405)
  } finally {
    chat.stop()
  }
} finally {
  rmSync(sandbox, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
