/**
 * Policies: a binary, non-interactive deny layer on top of permissions.
 *
 * A statement is `{ action, resource, effect }`. Resources are matched as
 * whole values with `*` (any run of characters) and `?` (one character); the
 * last matching statement wins, and no match means allowed. An `allow`
 * statement only lifts an earlier `deny` from this list - it never grants
 * anything permissions would not already allow.
 *
 * Supported actions:
 * - `tool.use` - resources are `tool:<ToolName>` and
 *   `tool:<ToolName>:<argument>` for the tool's primary string inputs.
 * - `mcp.use` - the MCP server name.
 * - `provider.use` - the provider id from the models.dev catalog.
 * - `skill.use` - the skill (command) name.
 * - `plugin.use` - the plugin name.
 * - `websearch.use` - the web search provider id.
 */

import { getInitialSettings } from '../../utils/settings/settings.js'

export type PolicyAction =
  | 'tool.use'
  | 'mcp.use'
  | 'provider.use'
  | 'skill.use'
  | 'plugin.use'
  | 'websearch.use'
export type PolicyEffect = 'allow' | 'deny'

export type PolicyStatement = {
  action: string
  resource: string
  effect: string
}

export type ValidPolicyStatement = {
  action: PolicyAction
  resource: string
  effect: PolicyEffect
}

const POLICY_ACTIONS: ReadonlySet<string> = new Set([
  'tool.use',
  'mcp.use',
  'provider.use',
  'skill.use',
  'plugin.use',
  'websearch.use',
])
const POLICY_EFFECTS: ReadonlySet<string> = new Set(['allow', 'deny'])

/**
 * Whole-value wildcard match: `*` matches any run of characters (including
 * none) and `?` matches exactly one. A pattern ending in ` *` also matches the
 * value without arguments, so `tool:Bash:git push *` covers `git push`.
 */
export function matchPolicyPattern(pattern: string, value: string): boolean {
  const matches = (candidate: string): boolean => {
    let source = '^'
    for (const char of candidate) {
      if (char === '*') source += '.*'
      else if (char === '?') source += '.'
      else source += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    }
    return new RegExp(`${source}$`, 's').test(value)
  }
  if (matches(pattern)) return true
  return pattern.endsWith(' *') && matches(pattern.slice(0, -2))
}

/**
 * Keep only well-formed statements. Invalid ones are dropped with a reason so
 * a typo never silently widens access - the rest of the list still applies.
 */
export function validatePolicies(statements: unknown): {
  policies: ValidPolicyStatement[]
  invalid: Array<{ statement: unknown; reason: string }>
} {
  const policies: ValidPolicyStatement[] = []
  const invalid: Array<{ statement: unknown; reason: string }> = []

  if (statements === undefined) return { policies, invalid }
  if (!Array.isArray(statements)) {
    invalid.push({ statement: statements, reason: 'policies must be an array' })
    return { policies, invalid }
  }

  for (const statement of statements) {
    if (statement === null || typeof statement !== 'object') {
      invalid.push({ statement, reason: 'statement must be an object' })
      continue
    }
    const { action, resource, effect } = statement as Record<string, unknown>
    if (typeof action !== 'string' || !POLICY_ACTIONS.has(action)) {
      invalid.push({ statement, reason: `unsupported action` })
      continue
    }
    if (typeof resource !== 'string' || resource.length === 0) {
      invalid.push({ statement, reason: 'resource must be a non-empty string' })
      continue
    }
    if (typeof effect !== 'string' || !POLICY_EFFECTS.has(effect)) {
      invalid.push({ statement, reason: `effect must be allow or deny` })
      continue
    }
    policies.push({
      action: action as PolicyAction,
      resource,
      effect: effect as PolicyEffect,
    })
  }

  return { policies, invalid }
}

/** The last matching statement wins; undefined when nothing matches. */
export function evaluatePolicy(
  policies: readonly ValidPolicyStatement[],
  action: PolicyAction,
  resource: string,
): PolicyEffect | undefined {
  let effect: PolicyEffect | undefined
  for (const policy of policies) {
    if (policy.action !== action) continue
    if (!matchPolicyPattern(policy.resource, resource)) continue
    effect = policy.effect
  }
  return effect
}

export function isPolicyDenied(
  policies: readonly ValidPolicyStatement[],
  action: PolicyAction,
  resource: string,
): boolean {
  return evaluatePolicy(policies, action, resource) === 'deny'
}

/** Valid policies from the merged settings. */
export function getPolicies(): ValidPolicyStatement[] {
  return validatePolicies(getInitialSettings().policies).policies
}

/**
 * String inputs a tool checks, in a stable order. Each present value becomes
 * its own resource, so policies can target a command, a path, a URL, etc.
 */
const PRIMARY_INPUT_KEYS = [
  'command',
  'file_path',
  'notebook_path',
  'path',
  'url',
  'query',
  'pattern',
  'skill',
  'agent',
] as const

/** Resources a tool invocation is checked against: `tool:<name>[:<value>]`. */
export function getToolPolicyResources(
  toolName: string,
  input: Record<string, unknown>,
): string[] {
  const resources = [`tool:${toolName}`]
  for (const key of PRIMARY_INPUT_KEYS) {
    const value = input[key]
    if (typeof value === 'string' && value.length > 0) {
      resources.push(`tool:${toolName}:${value}`)
    }
  }
  return resources
}

/**
 * The first denied resource for a tool invocation, or null. Callers treat a
 * non-null result as a hard denial that overrides rules and approvals.
 */
export function findToolPolicyDenial(
  policies: readonly ValidPolicyStatement[],
  toolName: string,
  input: Record<string, unknown>,
): string | null {
  for (const resource of getToolPolicyResources(toolName, input)) {
    if (isPolicyDenied(policies, 'tool.use', resource)) return resource
  }
  return null
}

/** True when a policy removes an MCP server. */
export function isMcpServerDenied(
  serverName: string,
  policies: readonly ValidPolicyStatement[] = getPolicies(),
): boolean {
  return isPolicyDenied(policies, 'mcp.use', serverName)
}

/** True when a policy removes a provider from the catalog and model selection. */
export function isProviderDenied(
  providerId: string,
  policies: readonly ValidPolicyStatement[] = getPolicies(),
): boolean {
  return isPolicyDenied(policies, 'provider.use', providerId)
}

/** True when a policy removes a skill from the Skill tool listing. */
export function isSkillDenied(
  skillName: string,
  policies: readonly ValidPolicyStatement[] = getPolicies(),
): boolean {
  return isPolicyDenied(policies, 'skill.use', skillName)
}

/** True when a policy prevents a plugin from loading. */
export function isPluginDenied(
  pluginName: string,
  policies: readonly ValidPolicyStatement[] = getPolicies(),
): boolean {
  return isPolicyDenied(policies, 'plugin.use', pluginName)
}

/** True when a policy removes a web search provider. */
export function isWebSearchProviderDenied(
  providerId: string,
  policies: readonly ValidPolicyStatement[] = getPolicies(),
): boolean {
  return isPolicyDenied(policies, 'websearch.use', providerId)
}

/** Drop providers denied by policy; keeps the input order. */
export function filterProvidersByPolicy<T>(
  providers: Record<string, T>,
  policies: readonly ValidPolicyStatement[] = getPolicies(),
): Record<string, T> {
  const allowed: Record<string, T> = {}
  for (const [id, provider] of Object.entries(providers)) {
    if (!isPolicyDenied(policies, 'provider.use', id)) allowed[id] = provider
  }
  return allowed
}
