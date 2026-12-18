/**
 * Configuration policy statements.
 *
 * A policy controls whether an operation on a named resource is allowed.
 * Statements are evaluated in order and the last matching statement wins, so
 * ordering - not specificity - is the whole precedence model. Users author
 * them in configuration files; organization-managed statements are appended
 * after the reversed authored documents so they have final authority.
 *
 * This module is the policy engine. It does not itself gate providers or
 * tools: callers evaluate with the fallback appropriate for their operation
 * (provider use defaults to allow, tool use treats an allow as "unchanged").
 */

import { matchWildcardPattern } from './permissions/shellRuleMatching.js'

export const POLICY_ACTIONS = [
  'provider.use',
  'tool.use',
  'integration.connect',
  'integration.use',
  'mcp.use',
  'skill.use',
  'plugin.use',
  'websearch.use',
] as const

export type PolicyAction = (typeof POLICY_ACTIONS)[number]
export type PolicyEffect = 'allow' | 'deny'

export type PolicyStatement = {
  effect: PolicyEffect
  action: PolicyAction
  resource: string
}

const policyActions = new Set<string>(POLICY_ACTIONS)

export function isPolicyAction(value: unknown): value is PolicyAction {
  return typeof value === 'string' && policyActions.has(value)
}

/**
 * Validate statements read from configuration. Unsupported actions and
 * malformed entries are dropped (the caller can report `dropped`), so a
 * future action cannot invalidate the rest of the document.
 */
export function normalizePolicyStatements(raw: unknown): {
  statements: PolicyStatement[]
  dropped: number
} {
  const statements: PolicyStatement[] = []
  let dropped = 0
  if (!Array.isArray(raw)) {
    return { statements, dropped: raw === undefined ? 0 : 1 }
  }
  for (const entry of raw) {
    if (
      typeof entry === 'object' &&
      entry !== null &&
      ((entry as PolicyStatement).effect === 'allow' ||
        (entry as PolicyStatement).effect === 'deny') &&
      isPolicyAction((entry as PolicyStatement).action) &&
      typeof (entry as PolicyStatement).resource === 'string' &&
      (entry as PolicyStatement).resource.length > 0
    ) {
      const { effect, action, resource } = entry as PolicyStatement
      statements.push({ effect, action, resource })
    } else {
      dropped++
    }
  }
  return { statements, dropped }
}

/**
 * Decide one operation. Matching statements replace the decision in order;
 * the last match wins. `fallback` is the caller's default (provider use
 * supplies 'allow', so no statements means normal behavior).
 */
export function evaluatePolicy(
  action: string,
  resource: string,
  statements: readonly PolicyStatement[],
  fallback: PolicyEffect = 'allow',
): PolicyEffect {
  let decision: PolicyEffect = fallback
  for (const statement of statements) {
    if (
      matchWildcardPattern(statement.action, action) &&
      matchWildcardPattern(statement.resource, resource)
    ) {
      decision = statement.effect
    }
  }
  return decision
}

/**
 * Flatten configuration documents into evaluation order.
 *
 * `authoredDocuments` must be in the same order ordinary settings use
 * (lowest precedence first, e.g. user-global then project). Reversing them
 * makes user-global policy override repository policy; managed statements are
 * appended last and cannot be lifted by either.
 */
export function orderPolicyDocuments(
  authoredDocuments: ReadonlyArray<readonly PolicyStatement[]>,
  managed: readonly PolicyStatement[] = [],
): PolicyStatement[] {
  return [...authoredDocuments].reverse().flat().concat(managed)
}

/**
 * Convert the legacy provider allow/deny lists into equivalent statements.
 *
 * A disabled provider becomes one deny. An enabled list becomes deny-all
 * followed by one allow per provider, which is exactly its old meaning.
 * Explicit denies are appended last so they still win if both lists exist.
 */
export function policyStatementsFromLegacyProviders(legacy: {
  enabled?: readonly string[]
  disabled?: readonly string[]
}): PolicyStatement[] {
  const statements: PolicyStatement[] = []
  const enabled = legacy.enabled ?? []
  if (enabled.length > 0) {
    statements.push({ effect: 'deny', action: 'provider.use', resource: '*' })
    for (const provider of enabled) {
      statements.push({ effect: 'allow', action: 'provider.use', resource: provider })
    }
  }
  for (const provider of legacy.disabled ?? []) {
    statements.push({ effect: 'deny', action: 'provider.use', resource: provider })
  }
  return statements
}
