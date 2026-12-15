/**
 * Locations and interpreter discovery shared by the Scrapling bridge and its
 * first-run installer.
 *
 * Kept separate from index.ts/setup.ts so both can use it without a cycle.
 */
import { existsSync } from 'fs'
import { join } from 'path'
import { getClaudeConfigHomeDir, isEnvTruthy } from '../../utils/envUtils.js'

/** Overrides which Python interpreter runs the bridge. */
export const SCRAPLING_PYTHON_ENV = 'FANG_SCRAPLING_PYTHON'
/** Set to 1 to disable Scrapling even when it is installed. */
export const SCRAPLING_DISABLE_ENV = 'FANG_DISABLE_SCRAPLING'
/** Set to 1 to disable automatic Scrapling installation. */
export const SCRAPLING_AUTO_INSTALL_ENV = 'FANG_DISABLE_SCRAPLING_INSTALL'

export function isScraplingEnabled(): boolean {
  return !isEnvTruthy(process.env[SCRAPLING_DISABLE_ENV])
}

export function isScraplingAutoInstallEnabled(): boolean {
  return (
    isScraplingEnabled() && !isEnvTruthy(process.env[SCRAPLING_AUTO_INSTALL_ENV])
  )
}

/** Root of Fang's Scrapling installation (venv + setup marker). */
export function getScraplingInstallDir(): string {
  return join(getClaudeConfigHomeDir(), 'scrapling')
}

/** Fang-managed Python environment for Scrapling (created on first install). */
export function getScraplingVenvDir(): string {
  return join(getScraplingInstallDir(), 'venv')
}

export function getScraplingVenvPython(): string {
  return process.platform === 'win32'
    ? join(getScraplingVenvDir(), 'Scripts', 'python.exe')
    : join(getScraplingVenvDir(), 'bin', 'python')
}

/** Marker recording the last failed install attempt. */
export function getScraplingSetupMarkerPath(): string {
  return join(getScraplingInstallDir(), 'setup.json')
}

/**
 * Interpreters to try for the bridge, in priority order: explicit override,
 * Fang-managed venv, project-local venv (dev), then PATH.
 */
export function scraplingInterpreterCandidates(): string[] {
  const override = process.env[SCRAPLING_PYTHON_ENV]?.trim()
  if (override) return [override]

  const candidates: string[] = []
  const managed = getScraplingVenvPython()
  if (existsSync(managed)) candidates.push(managed)

  const projectVenv =
    process.platform === 'win32'
      ? join(process.cwd(), '.venv', 'Scripts', 'python.exe')
      : join(process.cwd(), '.venv', 'bin', 'python')
  if (existsSync(projectVenv)) candidates.push(projectVenv)

  if (process.platform === 'win32') {
    candidates.push('python', 'py')
  } else {
    candidates.push('python3', 'python')
  }
  return candidates
}

/** Base interpreters that could host a new virtualenv. */
export function basePythonCandidates(): string[] {
  return process.platform === 'win32'
    ? ['python', 'py']
    : ['python3', 'python']
}
