/**
 * Scrapling integration (https://github.com/D4Vinci/Scrapling).
 *
 * Scrapling is a Python web-scraping framework: browser-grade TLS
 * fingerprints and header generation for fetching, plus a fast HTML parser.
 * Fang uses it as an optional fetch backend for WebFetch and WebSearch so
 * bot-protected pages and search engines answer us like they would a real
 * browser. The existing fetch paths remain the fallback whenever Python or
 * Scrapling is unavailable.
 *
 * The Python interpreter is discovered from FANG_SCRAPLING_PYTHON, a
 * project-local .venv, or PATH.
 */
import { type ChildProcessWithoutNullStreams, spawn } from 'child_process'
import { logForDebugging } from '../../utils/debug.js'
import { errorMessage } from '../../utils/errors.js'
import { subprocessEnv } from '../../utils/subprocessEnv.js'
import { SCRAPLING_BRIDGE_SOURCE } from './bridgeSource.js'
import {
  isScraplingEnabled,
  scraplingInterpreterCandidates,
} from './paths.js'

export { isScraplingEnabled }
export {
  SCRAPLING_DISABLE_ENV,
  SCRAPLING_PYTHON_ENV,
} from './paths.js'

const PROBE_TIMEOUT_MS = 5_000
const DEFAULT_TIMEOUT_MS = 30_000
// Document conversion can be CPU-heavy on large PDFs.
const DEFAULT_DOCUMENT_TIMEOUT_MS = 120_000
// The Python side enforces the request timeout itself; this is only a
// backstop for a wedged process.
const TIMEOUT_GRACE_MS = 5_000
// Statuses that usually mean "the site does not like this client".
const ESCALATION_STATUSES = new Set([403, 429, 503])
const CHALLENGE_PATTERN =
  /captcha|challenge|just a moment|verify(?:ing)? you are (?:a )?human|access denied|unusual traffic|enablejs|httpservice\/retry/i

type BridgeResponse = {
  id: number | null
  ok: boolean
  error?: string
  status?: number
  url?: string
  reason?: string
  headers?: Record<string, string>
  html?: string
  body_base64?: string
  truncated?: boolean
  markdown?: string
  title?: string | null
  results?: Array<{ title?: string; url?: string; snippet?: string }>
}

type PendingRequest = {
  resolve: (value: BridgeResponse) => void
  reject: (reason: Error) => void
}

type Bridge = {
  child: ChildProcessWithoutNullStreams
  nextId: number
  pending: Map<number, PendingRequest>
  stdoutBuffer: string
  /** Removes the process-exit hook that kills the child. */
  killOnExit: () => void
}

let bridge: Bridge | undefined
let interpreterPromise: Promise<string | undefined> | undefined
let bridgePromise: Promise<Bridge | undefined> | undefined
// When the bridge can't start (no Python, missing fetchers, ...) wait before
// retrying: each attempt costs a Python import. A long-running session can
// recover once Scrapling is installed.
let bridgeRetryAt = 0
const BRIDGE_RETRY_COOLDOWN_MS = 5 * 60 * 1000

/** Cheap check (no heavy import): can this interpreter see scrapling? */
function canImportScrapling(python: string): Promise<boolean> {
  return new Promise(resolve => {
    let settled = false
    const finish = (value: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const child = spawn(
      python,
      [
        '-c',
        'import importlib.util, sys; sys.exit(0 if importlib.util.find_spec("scrapling") else 1)',
      ],
      {
        stdio: ['ignore', 'ignore', 'ignore'],
        env: subprocessEnv(),
        windowsHide: true,
      },
    )
    const timer = setTimeout(() => {
      child.kill()
      finish(false)
    }, PROBE_TIMEOUT_MS)
    child.on('error', () => finish(false))
    child.on('exit', code => finish(code === 0))
  })
}

function resolveInterpreter(): Promise<string | undefined> {
  if (!isScraplingEnabled()) return Promise.resolve(undefined)
  interpreterPromise ??= (async () => {
    for (const candidate of scraplingInterpreterCandidates()) {
      if (await canImportScrapling(candidate)) return candidate
    }
    logForDebugging(
      '[scrapling] not found; set FANG_SCRAPLING_PYTHON or install "scrapling[fetchers]"',
    )
    return undefined
  })()
  return interpreterPromise
}

function handleBridgeLine(active: Bridge, line: string): void {
  let response: BridgeResponse
  try {
    response = JSON.parse(line) as BridgeResponse
  } catch {
    logForDebugging(`[scrapling] ignoring malformed bridge output: ${line}`)
    return
  }
  if (typeof response.id !== 'number') {
    logForDebugging(
      `[scrapling] bridge error: ${response.error ?? 'unknown error'}`,
    )
    return
  }
  const pending = active.pending.get(response.id)
  if (!pending) return
  active.pending.delete(response.id)
  if (response.ok) {
    pending.resolve(response)
  } else {
    pending.reject(new Error(response.error ?? 'Scrapling request failed'))
  }
}

function failBridge(active: Bridge, error: Error): void {
  if (bridge === active) bridge = undefined
  active.killOnExit()
  for (const pending of active.pending.values()) pending.reject(error)
  active.pending.clear()
}

/**
 * Release a stdio pipe so it doesn't keep the event loop alive. Streams expose
 * unref() on Node and Bun but it isn't part of the public stream type.
 */
function unrefStream(stream: unknown): void {
  if (
    stream !== null &&
    typeof stream === 'object' &&
    'unref' in stream &&
    typeof stream.unref === 'function'
  ) {
    stream.unref()
  }
}

function startBridge(python: string): Promise<Bridge | undefined> {
  return new Promise(resolve => {
    let child: ChildProcessWithoutNullStreams
    try {
      child = spawn(python, ['-c', SCRAPLING_BRIDGE_SOURCE], {
        stdio: ['pipe', 'pipe', 'pipe'],
        // The bridge speaks JSON over stdio; force UTF-8 regardless of the
        // host console encoding.
        env: {
          ...subprocessEnv(),
          PYTHONUTF8: '1',
          PYTHONIOENCODING: 'utf-8',
        },
        windowsHide: true,
      })
    } catch (error) {
      logForDebugging(`[scrapling] failed to start bridge: ${errorMessage(error)}`)
      resolve(undefined)
      return
    }

    const killOnExit = () => {
      process.removeListener('exit', killOnExit)
      child.kill()
    }
    const active: Bridge = {
      child,
      nextId: 1,
      pending: new Map(),
      stdoutBuffer: '',
      killOnExit,
    }
    process.once('exit', killOnExit)

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      active.stdoutBuffer += chunk
      let newline = active.stdoutBuffer.indexOf('\n')
      while (newline !== -1) {
        const line = active.stdoutBuffer.slice(0, newline).trim()
        active.stdoutBuffer = active.stdoutBuffer.slice(newline + 1)
        if (line) handleBridgeLine(active, line)
        newline = active.stdoutBuffer.indexOf('\n')
      }
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      const text = chunk.trim()
      if (text) logForDebugging(`[scrapling] ${text}`)
    })
    child.stdin.on('error', error => {
      failBridge(
        active,
        new Error(`Scrapling bridge stdin failed: ${error.message}`),
      )
    })
    child.on('error', error => {
      failBridge(active, new Error(`Scrapling bridge failed: ${error.message}`))
    })
    child.on('exit', (code, signal) => {
      failBridge(
        active,
        new Error(
          `Scrapling bridge exited (${signal ?? code ?? 'unknown'})`,
        ),
      )
    })

    // Never keep the CLI alive just for the bridge; it exits on stdin EOF.
    child.unref()
    // unref() only covers the child process handle - the stdio pipes keep
    // the event loop referenced on some runtimes, so release those too.
    unrefStream(child.stdin)
    unrefStream(child.stdout)
    unrefStream(child.stderr)

    request(active, { action: 'ping' }, { timeoutMs: PROBE_TIMEOUT_MS })
      .then(response => {
        if (response.ok) {
          bridge = active
          resolve(active)
        } else {
          child.kill()
          resolve(undefined)
        }
      })
      .catch(error => {
        logForDebugging(`[scrapling] bridge probe failed: ${errorMessage(error)}`)
        child.kill()
        resolve(undefined)
      })
  })
}

function scheduleBridgeRetry(): void {
  bridgeRetryAt = Date.now() + BRIDGE_RETRY_COOLDOWN_MS
  // A failed probe may be stale once the environment changes.
  interpreterPromise = undefined
}

/**
 * First web call found no usable Scrapling: provision it in the background so
 * later calls can use it. The current call keeps its fallback path.
 */
function requestScraplingInstall(): void {
  void import('./setup.js')
    .then(({ maybeInstallScraplingInBackground }) => {
      maybeInstallScraplingInBackground(() => {
        // Fresh install: let the next call rediscover it immediately.
        bridgeRetryAt = 0
        interpreterPromise = undefined
      })
    })
    .catch((error: unknown) => {
      logForDebugging(
        `[scrapling] could not start background setup: ${errorMessage(error)}`,
      )
    })
}

function getBridge(): Promise<Bridge | undefined> {
  if (bridge) return Promise.resolve(bridge)
  if (Date.now() < bridgeRetryAt) return Promise.resolve(undefined)
  bridgePromise ??= (async () => {
    const python = await resolveInterpreter()
    if (!python) {
      scheduleBridgeRetry()
      requestScraplingInstall()
      return undefined
    }
    const started = await startBridge(python)
    if (!started) {
      scheduleBridgeRetry()
      requestScraplingInstall()
    }
    return started
  })().finally(() => {
    bridgePromise = undefined
  })
  return bridgePromise
}

function request(
  active: Bridge,
  payload: Record<string, unknown>,
  options: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<BridgeResponse> {
  const id = active.nextId++
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS

  return new Promise<BridgeResponse>((resolve, reject) => {
    const settle = (fn: () => void) => {
      active.pending.delete(id)
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      fn()
    }
    const onAbort = () => {
      const reason = options.signal?.reason
      settle(() =>
        reject(
          reason instanceof Error ? reason : new Error('Scrapling request aborted'),
        ),
      )
    }
    const timer = setTimeout(() => {
      settle(() =>
        reject(new Error(`Scrapling request timed out after ${timeoutMs}ms`)),
      )
      // The bridge serves requests one at a time; a request that outlives its
      // timeout blocks every later one, so restart the process.
      active.child.kill()
      failBridge(active, new Error('Scrapling bridge restarted after timeout'))
    }, timeoutMs + TIMEOUT_GRACE_MS)

    active.pending.set(id, {
      resolve: value => settle(() => resolve(value)),
      reject: error => settle(() => reject(error)),
    })

    if (options.signal) {
      if (options.signal.aborted) {
        onAbort()
        return
      }
      options.signal.addEventListener('abort', onAbort, { once: true })
    }

    try {
      active.child.stdin.write(JSON.stringify({ ...payload, id }) + '\n')
    } catch (error) {
      settle(() =>
        reject(error instanceof Error ? error : new Error(String(error))),
      )
    }
  })
}

export type ScraplingFetchMode = 'http' | 'stealth' | 'auto'

export type ScraplingFetchOptions = {
  /** Extra request headers. Omitted headers are generated by Scrapling. */
  headers?: Record<string, string>
  /** Overall budget for the request, in milliseconds. */
  timeoutMs?: number
  signal?: AbortSignal
  /** Browser fingerprint to impersonate, e.g. "chrome". */
  impersonate?: string
  /** Generate browser-like headers for the target site. */
  stealthyHeaders?: boolean
  /**
   * Fetch strategy: plain HTTP (default), headless browser, or HTTP with a
   * browser retry when the site blocks or challenges the request.
   */
  mode?: ScraplingFetchMode
  /** Retries Scrapling performs for transient network failures. */
  retries?: number
  /** Cap on returned body bytes (default 10MB on the Python side). */
  maxBytes?: number
  /**
   * Follow redirects inside Scrapling. Off by default so WebFetch can
   * permission-check each hop; WebSearch enables it for engine URLs.
   */
  followRedirects?: boolean
}

export type ScraplingFetchResponse = {
  status: number
  statusText: string
  url: string
  headers: Record<string, string>
  html: string
  /** Raw body for binary responses (documents, images). */
  body?: Buffer
  /** Whether the body hit the maxBytes cap. */
  truncated: boolean
}

/** Whether a usable Python + Scrapling installation was found. */
export async function isScraplingAvailable(): Promise<boolean> {
  return (await getBridge()) !== undefined
}

async function fetchViaBridge(
  url: string,
  options: ScraplingFetchOptions,
  mode: 'http' | 'stealth',
): Promise<ScraplingFetchResponse> {
  const active = await getBridge()
  if (!active) {
    throw new Error('Scrapling is not available')
  }
  const response = await request(
    active,
    {
      action: 'fetch',
      url,
      mode,
      headers: options.headers,
      timeout:
        options.timeoutMs !== undefined
          ? Math.max(1, Math.ceil(options.timeoutMs / 1000))
          : undefined,
      retries: options.retries,
      max_bytes: options.maxBytes,
      follow_redirects: options.followRedirects,
      impersonate: options.impersonate,
      stealthy_headers: options.stealthyHeaders,
    },
    { timeoutMs: options.timeoutMs, signal: options.signal },
  )
  const status = response.status ?? 0
  if (status === 0) {
    throw new Error('Scrapling fetch failed: no HTTP status')
  }
  return {
    status,
    statusText: response.reason ?? '',
    url: response.url ?? url,
    headers: response.headers ?? {},
    html: response.html ?? '',
    ...(response.body_base64
      ? { body: Buffer.from(response.body_base64, 'base64') }
      : {}),
    truncated: response.truncated ?? false,
  }
}

function shouldEscalate(response: ScraplingFetchResponse): boolean {
  if (ESCALATION_STATUSES.has(response.status)) return true
  return (
    response.status < 400 &&
    CHALLENGE_PATTERN.test(response.html.slice(0, 20_000))
  )
}

/**
 * Fetch a URL with Scrapling. Redirects are not followed by the HTTP fetcher
 * so callers can validate each hop. Throws when Scrapling is unavailable or
 * the request fails.
 */
export async function scraplingFetch(
  url: string,
  options: ScraplingFetchOptions = {},
): Promise<ScraplingFetchResponse> {
  const mode = options.mode ?? 'http'
  if (mode === 'stealth') {
    return fetchViaBridge(url, options, 'stealth')
  }

  let httpResponse: ScraplingFetchResponse
  try {
    httpResponse = await fetchViaBridge(url, options, 'http')
  } catch (httpError) {
    // A transport-level failure (TLS, proxy, connection reset) may still
    // succeed in a real browser.
    if (mode === 'http') throw httpError
    logForDebugging(
      `[scrapling] HTTP fetch failed for ${url}: ${errorMessage(httpError)}; trying stealth`,
    )
    try {
      return await fetchViaBridge(url, options, 'stealth')
    } catch {
      throw httpError
    }
  }

  if (mode === 'http' || !shouldEscalate(httpResponse)) {
    return httpResponse
  }

  logForDebugging(
    `[scrapling] escalating to stealth fetch for ${url} (HTTP ${httpResponse.status})`,
  )
  try {
    return await fetchViaBridge(url, options, 'stealth')
  } catch (error) {
    logForDebugging(
      `[scrapling] stealth fetch failed for ${url}: ${errorMessage(error)}; using the HTTP response`,
    )
    return httpResponse
  }
}

export type ConvertedDocument = {
  markdown: string
  title?: string
}

async function ensureScraplingReadyForConversion(): Promise<void> {
  const { ensureScraplingInstalled } = await import('./setup.js')
  const result = await ensureScraplingInstalled({ force: true })
  if (result.status === 'failed' || result.status === 'skipped') {
    throw new Error(result.message ?? 'Scrapling setup did not complete')
  }
  // Reset bridge discovery so the new/repair install is picked up.
  bridgeRetryAt = 0
  interpreterPromise = undefined
}

/**
 * Convert a document (PDF, DOCX, XLSX, PPTX, ...) to Markdown with
 * Microsoft MarkItDown, which runs in the shared Python bridge.
 */
export async function convertDocumentWithMarkItDown(
  data: Buffer,
  options: {
    /** Original filename or path; its extension guides the converter. */
    filename?: string
    timeoutMs?: number
    signal?: AbortSignal
  } = {},
): Promise<ConvertedDocument> {
  let active = await getBridge()
  if (!active) {
    // Best-effort self-heal: provision/repair the Python bridge, then retry once.
    try {
      await ensureScraplingReadyForConversion()
      active = await getBridge()
    } catch (error) {
      logForDebugging(`[scrapling] markitdown setup retry failed: ${errorMessage(error)}`)
    }
  }
  if (!active) {
    throw new Error('The Python document converter is not available')
  }
  let response
  try {
    response = await request(
      active,
      {
        action: 'convert',
        data_base64: data.toString('base64'),
        filename: options.filename,
      },
      {
        timeoutMs: options.timeoutMs ?? DEFAULT_DOCUMENT_TIMEOUT_MS,
        signal: options.signal,
      },
    )
  } catch (error) {
    // If markitdown is missing in an existing bridge/env, repair and retry once.
    const msg = errorMessage(error)
    if (/markitdown unavailable|No module named ['"]?markitdown/i.test(msg)) {
      await ensureScraplingReadyForConversion()
      // Restart bridge against repaired env.
      try { active.child.kill() } catch {}
      bridge = undefined
      active = await getBridge()
      if (!active) throw error
      response = await request(
        active,
        {
          action: 'convert',
          data_base64: data.toString('base64'),
          filename: options.filename,
        },
        {
          timeoutMs: options.timeoutMs ?? DEFAULT_DOCUMENT_TIMEOUT_MS,
          signal: options.signal,
        },
      )
    } else {
      throw error
    }
  }
  return {
    markdown: response.markdown ?? '',
    ...(response.title ? { title: response.title } : {}),
  }
}

export type DdgsSearchResult = {
  title: string
  url: string
  snippet: string
}

export type DdgsSearchOptions = {
  maxResults?: number
  /** e.g. "us-en", "uk-en", "de-de". */
  region?: string
  safeSearch?: 'on' | 'moderate' | 'off'
  /** e.g. "d" (day), "w" (week), "m" (month), "y" (year). */
  timeLimit?: string
  timeoutMs?: number
  signal?: AbortSignal
}

/**
 * Metasearch through DDGS, which runs in the shared Python bridge. DDGS
 * aggregates several engines and needs no API key.
 */
export async function searchWithDDGS(
  query: string,
  options: DdgsSearchOptions = {},
): Promise<DdgsSearchResult[]> {
  const active = await getBridge()
  if (!active) {
    throw new Error('DDGS search is not available')
  }
  const response = await request(
    active,
    {
      action: 'search',
      query,
      max_results: options.maxResults,
      region: options.region,
      safesearch: options.safeSearch,
      timelimit: options.timeLimit,
    },
    {
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      signal: options.signal,
    },
  )
  return (response.results ?? []).flatMap(result =>
    result.url
      ? [
          {
            title: result.title ?? '',
            url: result.url,
            snippet: result.snippet ?? '',
          },
        ]
      : [],
  )
}
