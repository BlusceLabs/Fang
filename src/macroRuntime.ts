/**
 * Runtime fallback for build-time `MACRO` constants.
 *
 * The production build inlines `MACRO` (version, product URLs, etc.) via Bun's
 * bundler defines. When running from source there is no bundler step, so this
 * module populates `globalThis.MACRO` from package metadata and env overrides.
 * Import it once, before any code that reads `MACRO`.
 */

import pkg from '../package.json'

interface Macro {
  VERSION: string
  PACKAGE_URL: string
  ISSUES_EXPLAINER: string
  [key: string]: unknown
}

const fallback: Macro = {
  // package.json is the version authority; the release build may still
  // override it with a bundler define or FANG_VERSION.
  VERSION: process.env.FANG_VERSION ?? pkg.version,
  PACKAGE_URL: process.env.FANG_PACKAGE_URL ?? 'fang',
  ISSUES_EXPLAINER:
    process.env.FANG_ISSUES_EXPLAINER ??
    'report the issue at https://github.com/BlusceLabs/Fang/issues',
}

const existing = (globalThis as unknown as { MACRO?: Partial<Macro> }).MACRO
;(globalThis as unknown as { MACRO?: Macro }).MACRO = {
  ...fallback,
  ...existing,
}

export const MACRO = (globalThis as unknown as { MACRO: Macro }).MACRO
