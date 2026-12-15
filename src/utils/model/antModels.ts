/**
 * Internal (ant-only) model registry.
 *
 * Ant builds can point at internal model deployments through a JSON config:
 *   {
 *     "defaultModel": "<model-id>",
 *     "models": [{ "model": "<model-id>", "alias": "<alias>", "label": "<label>" }]
 *   }
 * Read from $CLAUDE_CODE_ANT_MODELS (inline JSON) or
 * ~/.claude/ant-models.json. External builds never contain the codenames.
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import type { EffortLevel } from '../../entrypoints/sdk/runtimeTypes.js'
import { logForDebugging } from '../debug.js'
import { getClaudeConfigHomeDir } from '../envUtils.js'

/** One internal model deployment. */
export type AntModel = {
  /** Full model id used for API requests. */
  model: string
  /** Short alias accepted from the user (e.g. `/model <alias>`). */
  alias: string
  /** Display label. */
  label: string
  /** Optional longer description. */
  description?: string
  /** Context window in tokens. */
  contextWindow?: number
  /** Default max output tokens. */
  defaultMaxTokens?: number
  /** Hard cap on max output tokens. */
  upperMaxTokensLimit?: number
  /** Default reasoning effort. */
  defaultEffortLevel?: EffortLevel
  /** Default reasoning effort as a numeric budget value. */
  defaultEffortValue?: EffortLevel | number
  /** Keep extended thinking on for every request to this model. */
  alwaysOnThinking?: boolean
}

/** Top-level ant-model override config. */
export type AntModelOverrideConfig = {
  /** Model used when the user passes no --model. */
  defaultModel?: string
  /** Default reasoning effort for {@link defaultModel}. */
  defaultModelEffortLevel?: EffortLevel
  /** Extra text appended to the system prompt for internal models. */
  defaultSystemPromptSuffix?: string
  models?: AntModel[]
}

let cache: { raw: string | undefined; config: AntModelOverrideConfig | undefined } | null =
  null

function readRawConfig(): string | undefined {
  const inline = process.env.CLAUDE_CODE_ANT_MODELS
  if (inline) return inline
  try {
    return readFileSync(join(getClaudeConfigHomeDir(), 'ant-models.json'), 'utf8')
  } catch {
    return undefined
  }
}

/** The parsed ant-model override config, if one is configured. */
export function getAntModelOverrideConfig(): AntModelOverrideConfig | undefined {
  const raw = readRawConfig()
  if (cache && cache.raw === raw) return cache.config

  let config: AntModelOverrideConfig | undefined
  if (raw) {
    try {
      config = JSON.parse(raw) as AntModelOverrideConfig
    } catch (error) {
      logForDebugging(`[antModels] invalid ant-model config: ${error}`)
    }
  }
  cache = { raw, config }
  return config
}

/** All configured internal models. */
export function getAntModels(): AntModel[] {
  return getAntModelOverrideConfig()?.models ?? []
}

/**
 * Resolve a user-supplied model string (full id or alias) to a configured
 * internal model. Returns undefined in external builds or when it doesn't
 * match.
 */
export function resolveAntModel(model: string): AntModel | undefined {
  if (process.env.USER_TYPE !== 'ant') return undefined
  const needle = model.toLowerCase().replace(/\[1m\]$/, '')
  return getAntModels().find(
    antModel =>
      antModel.alias.toLowerCase() === needle ||
      antModel.model.toLowerCase().replace(/\[1m\]$/, '') === needle,
  )
}

/** Drop the cached config (tests / config reload). */
export function clearAntModelsCache(): void {
  cache = null
}
