/**
 * Persisted model configuration for Fang.
 *
 * Values chosen in the login/provider UI are stored in the global config file
 * under `fangEnv` and re-applied to `process.env` at startup, so they survive
 * restarts without the user exporting variables by hand.
 *
 * The startup reader parses the config file directly: the full config layer
 * refuses access until `enableConfigs()` has run, which happens later in
 * initialization.
 */

import { readFileSync } from 'fs'
import { getGlobalClaudeFile } from './env.js'
import { getGlobalConfig, saveGlobalConfig } from './config.js'

export interface FangEnvOverrides {
  FANG_PROVIDER?: string
  FANG_MODEL?: string
  FANG_BASE_URL?: string
}

/** Apply saved overrides to process.env (never overwrites explicit env). */
export function applyFangEnvOverrides(): void {
  let saved: FangEnvOverrides | undefined
  try {
    const raw = JSON.parse(readFileSync(getGlobalClaudeFile(), 'utf8')) as {
      fangEnv?: FangEnvOverrides
    }
    saved = raw.fangEnv
  } catch {
    return // no config file yet, or unreadable
  }
  if (!saved) return
  for (const [key, value] of Object.entries(saved)) {
    if (value && process.env[key] === undefined) {
      process.env[key] = value
    }
  }
}

/** Persist overrides and apply them to the current process. */
export function setTokenEnvOverrides(overrides: FangEnvOverrides): void {
  saveGlobalConfig(config => ({
    ...config,
    fangEnv: {
      ...(config as { fangEnv?: FangEnvOverrides }).fangEnv,
      ...overrides,
    },
  }))
  for (const [key, value] of Object.entries(overrides)) {
    if (value) process.env[key] = value
  }
}

/** Current saved overrides (from the loaded config). */
export function getFangEnvOverrides(): FangEnvOverrides {
  return (getGlobalConfig() as { fangEnv?: FangEnvOverrides }).fangEnv ?? {}
}
