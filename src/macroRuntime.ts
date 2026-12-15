/**
 * Runtime fallback for build-time `MACRO` constants.
 *
 * The production build inlines `MACRO` (version, product URLs, etc.) via Bun's
 * bundler defines. When running from source there is no bundler step, so this
 * module populates `globalThis.MACRO` from package metadata and env overrides.
 * Import it once, before any code that reads `MACRO`.
 */

interface Macro {
  VERSION: string
  PACKAGE_URL: string
  ISSUES_EXPLAINER: string
  [key: string]: unknown
}

const fallback: Macro = {
  VERSION: process.env.FANG_VERSION ?? '0.0.41',
  PACKAGE_URL: process.env.FANG_PACKAGE_URL ?? 'fang',
  ISSUES_EXPLAINER:
    process.env.FANG_ISSUES_EXPLAINER ??
    'report the issue at https://github.com/anthropics/claude-code/issues',
}

const existing = (globalThis as { MACRO?: Partial<Macro> }).MACRO
;(globalThis as { MACRO?: Macro }).MACRO = {
  ...fallback,
  ...existing,
}

export const MACRO = (globalThis as { MACRO: Macro }).MACRO

/**
 * Keep the legacy `CLAUDE_CODE_*` env names in sync with `FANG_*`.
 *
 * The source now reads/writes `FANG_*`, but external integrations (Agent SDK
 * hosts, GitHub Actions, existing shell profiles) still set `CLAUDE_CODE_*`,
 * and non-Fang child processes may expect them. Mirroring both ways at
 * startup means either name works.
 */
function mirrorEnvPrefix(a: string, b: string): void {
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    if (key.startsWith(a)) {
      const alias = b + key.slice(a.length)
      process.env[alias] ??= value
    } else if (key.startsWith(b)) {
      const alias = a + key.slice(b.length)
      process.env[alias] ??= value
    }
  }
}
mirrorEnvPrefix('CLAUDE_CODE_', 'FANG_')
