/**
 * First-run installer for the optional Scrapling web-fetch backend.
 *
 * Fang ships as a single binary, so the Python side is provisioned on demand:
 * a virtualenv under the Fang config directory plus `scrapling[fetchers]`.
 * This is intentionally best-effort - WebFetch and WebSearch keep working
 * through their built-in fetch paths when Python or the network is missing.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { execa } from 'execa'
import { jsonParse, jsonStringify } from '../../utils/slowOperations.js'
import { logForDebugging } from '../../utils/debug.js'
import { errorMessage } from '../../utils/errors.js'
import { subprocessEnv } from '../../utils/subprocessEnv.js'
import {
  basePythonCandidates,
  getScraplingInstallDir,
  getScraplingSetupMarkerPath,
  getScraplingVenvDir,
  getScraplingVenvPython,
  isScraplingAutoInstallEnabled,
  isScraplingEnabled,
  SCRAPLING_PYTHON_ENV,
} from './paths.js'

/** Don't retry a failed install more than once a day. */
const RETRY_AFTER_MS = 24 * 60 * 60 * 1000
const PROBE_TIMEOUT_MS = 15_000
const VENV_TIMEOUT_MS = 5 * 60 * 1000
const PIP_TIMEOUT_MS = 10 * 60 * 1000
/** Minimum Python supported by Scrapling. */
const MIN_PYTHON = [3, 10] as const

/**
 * Run one setup command. In background mode the child is killed when the CLI
 * exits, so a slow pip install never blocks shutdown.
 */
async function runSetupCommand(
  command: string,
  args: string[],
  options: { timeout: number; background?: boolean },
): Promise<void> {
  const subprocess = execa(command, args, {
    timeout: options.timeout,
    env: subprocessEnv(),
    stdout: 'ignore',
    stderr: 'pipe',
    windowsHide: true,
  })
  if (!options.background) {
    await subprocess
    return
  }
  const killOnExit = () => subprocess.nodeChildProcess.kill()
  process.once('exit', killOnExit)
  try {
    await subprocess
  } finally {
    process.removeListener('exit', killOnExit)
  }
}

export type ScraplingSetupStatus =
  | 'already-installed'
  | 'installed'
  | 'skipped'
  | 'failed'

export type ScraplingSetupResult = {
  status: ScraplingSetupStatus
  message?: string
}

type SetupMarker = {
  lastAttemptAt?: number
  lastError?: string
}

function readMarker(): SetupMarker {
  try {
    return jsonParse(
      readFileSync(getScraplingSetupMarkerPath(), 'utf8'),
    ) as SetupMarker
  } catch {
    return {}
  }
}

function writeMarker(marker: SetupMarker): void {
  try {
    mkdirSync(getScraplingInstallDir(), { recursive: true })
    writeFileSync(getScraplingSetupMarkerPath(), jsonStringify(marker))
  } catch (error) {
    logForDebugging(`[scrapling] could not write setup marker: ${errorMessage(error)}`)
  }
}

/** Whether this interpreter provides scrapling's fetchers. */
async function canImportFetchers(python: string): Promise<boolean> {
  try {
    await execa(
      python,
      ['-c', 'from scrapling.fetchers import Fetcher'],
      {
        timeout: PROBE_TIMEOUT_MS,
        env: subprocessEnv(),
        stdout: 'ignore',
        stderr: 'ignore',
        reject: true,
        windowsHide: true,
      },
    )
    return true
  } catch {
    return false
  }
}

/** Whether this interpreter provides MarkItDown document conversion. */
async function canImportMarkItDown(python: string): Promise<boolean> {
  try {
    await execa(python, ['-c', 'import markitdown'], {
      timeout: PROBE_TIMEOUT_MS,
      env: subprocessEnv(),
      stdout: 'ignore',
      stderr: 'ignore',
      reject: true,
      windowsHide: true,
    })
    return true
  } catch {
    return false
  }
}

/** First base interpreter on PATH that is new enough for Scrapling. */
async function findBasePython(): Promise<string | undefined> {
  const check = [
    '-c',
    'import sys; print("%d.%d" % sys.version_info[:2]); ' +
      `sys.exit(0 if sys.version_info >= (${MIN_PYTHON[0]}, ${MIN_PYTHON[1]}) else 1)`,
  ]
  for (const candidate of basePythonCandidates()) {
    try {
      await execa(candidate, check, {
        timeout: PROBE_TIMEOUT_MS,
        env: subprocessEnv(),
        stdout: 'ignore',
        stderr: 'ignore',
        reject: true,
        windowsHide: true,
      })
      return candidate
    } catch {
      // Not installed, or too old - try the next candidate.
    }
  }
  return undefined
}

/**
 * Ensure Scrapling is installed in Fang's managed venv. Idempotent and
 * best-effort: resolves with a status instead of throwing.
 */
export async function ensureScraplingInstalled(
  options: {
    /** Retry even if a recent attempt failed. */
    force?: boolean
    /** Run as a background job: don't keep the process alive on exit. */
    background?: boolean
    onProgress?: (message: string) => void
  } = {},
): Promise<ScraplingSetupResult> {
  if (!isScraplingEnabled()) {
    return { status: 'skipped', message: 'Scrapling is disabled' }
  }

  const override = process.env[SCRAPLING_PYTHON_ENV]?.trim()
  if (override) {
    if (await canImportFetchers(override)) {
      return { status: 'already-installed', message: `Using ${override}` }
    }
    return {
      status: 'skipped',
      message: `${SCRAPLING_PYTHON_ENV} is set but does not provide scrapling.fetchers`,
    }
  }

  const python = getScraplingVenvPython()
  const venvExists = existsSync(python)
  if (venvExists) {
    const [hasFetchers, hasMarkItDown] = await Promise.all([
      canImportFetchers(python),
      canImportMarkItDown(python),
    ])
    if (hasFetchers && hasMarkItDown) {
      return { status: 'already-installed' }
    }
    // Venv exists but deps are missing (e.g. markitdown not installed yet).
    // Fall through to pip install to repair.
  }

  if (!options.force) {
    const marker = readMarker()
    // Only a failed attempt backs off; a successful marker is just a record.
    if (
      marker.lastError !== undefined &&
      marker.lastAttemptAt !== undefined &&
      Date.now() - marker.lastAttemptAt < RETRY_AFTER_MS
    ) {
      return {
        status: 'failed',
        message: `Scrapling setup failed recently${
          marker.lastError ? ` (${marker.lastError})` : ''
        }; retrying in 24h`,
      }
    }
  }

  // If the venv already exists we can repair it without a base python.
  if (!venvExists) {
    const base = await findBasePython()
    if (!base) {
      writeMarker({
        lastAttemptAt: Date.now(),
        lastError: `Python ${MIN_PYTHON.join('.')}+ not found`,
      })
      return {
        status: 'failed',
        message: `Python ${MIN_PYTHON.join('.')}+ is required for the Scrapling web fetcher`,
      }
    }

    options.onProgress?.('Creating Python environment for Scrapling...')
    try {
      await runSetupCommand(base, ['-m', 'venv', getScraplingVenvDir()], {
        timeout: VENV_TIMEOUT_MS,
        background: options.background,
      })
    } catch (error) {
      const message = `Could not create the Scrapling Python environment: ${errorMessage(error)}`
      writeMarker({ lastAttemptAt: Date.now(), lastError: message })
      return { status: 'failed', message }
    }
  }

  options.onProgress?.('Installing Scrapling...')
  try {
    await runSetupCommand(
      python,
      [
        '-m',
        'pip',
        'install',
        '--disable-pip-version-check',
        '--quiet',
        'scrapling[fetchers]',
        'markitdown[pdf,docx,xlsx,pptx]',
        'ddgs',
      ],
      { timeout: PIP_TIMEOUT_MS, background: options.background },
    )
  } catch (error) {
    const message = `Scrapling install failed: ${errorMessage(error)}`
    writeMarker({ lastAttemptAt: Date.now(), lastError: message })
    return { status: 'failed', message }
  }

  const [hasFetchers, hasMarkItDown] = await Promise.all([
    canImportFetchers(python),
    canImportMarkItDown(python),
  ])
  if (!hasFetchers || !hasMarkItDown) {
    const missing = [
      !hasFetchers ? 'scrapling.fetchers' : null,
      !hasMarkItDown ? 'markitdown' : null,
    ].filter(Boolean).join(', ')
    const message = `Scrapling setup incomplete: missing ${missing}`
    writeMarker({ lastAttemptAt: Date.now(), lastError: message })
    return { status: 'failed', message }
  }

  writeMarker({ lastAttemptAt: Date.now() })
  return { status: 'installed' }
}

let backgroundInstall: Promise<ScraplingSetupResult> | undefined

/**
 * Fire-and-forget provisioning for the first web tool call that needs
 * Scrapling. Deduped per process; callers keep using the fallback fetch path
 * while it runs. `onInstalled` fires when a fresh install succeeded, so
 * callers can reset their availability caches.
 */
export function maybeInstallScraplingInBackground(
  onInstalled?: () => void,
): void {
  if (!isScraplingAutoInstallEnabled() || backgroundInstall) return
  backgroundInstall = ensureScraplingInstalled({ background: true })
    .then(result => {
      logForDebugging(
        `[scrapling] background setup ${result.status}${
          result.message ? `: ${result.message}` : ''
        }`,
      )
      if (result.status === 'installed') onInstalled?.()
      return result
    })
    .catch((error: unknown) => ({
      status: 'failed' as const,
      message: errorMessage(error),
    }))
    .finally(() => {
      backgroundInstall = undefined
    })
}
