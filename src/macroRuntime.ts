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
  VERSION: process.env.FANG_VERSION ?? '0.0.44',
  PACKAGE_URL: process.env.FANG_PACKAGE_URL ?? 'fang',
  ISSUES_EXPLAINER:
    process.env.FANG_ISSUES_EXPLAINER ??
    'report the issue at https://github.com/anthropics/claude-code/issues',
}

const existing = (globalThis as unknown as { MACRO?: Partial<Macro> }).MACRO
;(globalThis as unknown as { MACRO?: Macro }).MACRO = {
  ...fallback,
  ...existing,
}

export const MACRO = (globalThis as unknown as { MACRO: Macro }).MACRO
