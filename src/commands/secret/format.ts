/**
 * Pure argument parsing and text formatting for the /secret command.
 *
 * Kept free of React and of the filesystem so it can be unit-checked from
 * `scripts/check-secret-command.ts`.
 */

import type {
  SecretScope,
  SecretSummary,
} from '../../services/secrets/index.js'
import { formatDuration } from '../../utils/format.js'

export const SECRET_USAGE = `Manage local environment secrets (values are never sent to the model).

  /secret                       list configured secrets
  /secret set NAME              store a value for this project (masked prompt)
  /secret set NAME --global     store a value for every project
  /secret remove NAME           remove the effective secret
  /secret remove NAME --global  remove the global secret
  /secret path                  print the store location

Values are typed into a masked prompt, stored on this machine only, injected
into shell commands and MCP/LSP servers, and redacted from tool output.`

export type SecretAction = 'list' | 'set' | 'remove' | 'path' | 'help'

export type ParsedSecretArgs =
  | { ok: true; action: 'list' | 'path' | 'help'; global: false }
  | { ok: true; action: 'set' | 'remove'; global: boolean; name: string }
  | { ok: false; error: string }

const ACTIONS: Readonly<Record<string, SecretAction>> = {
  list: 'list',
  ls: 'list',
  set: 'set',
  add: 'set',
  remove: 'remove',
  rm: 'remove',
  delete: 'remove',
  path: 'path',
  location: 'path',
  help: 'help',
}

const GLOBAL_FLAGS = new Set(['--global', '-g'])
const HELP_FLAGS = new Set(['--help', '-h'])

/**
 * Parse `/secret ...` arguments. Unknown actions are reported rather than
 * guessed, so a typo cannot silently overwrite a secret.
 */
export function parseSecretArgs(raw: string): ParsedSecretArgs {
  const tokens = raw.trim().split(/\s+/).filter(Boolean)

  let global = false
  const positional: string[] = []
  for (const token of tokens) {
    if (GLOBAL_FLAGS.has(token)) {
      global = true
      continue
    }
    positional.push(HELP_FLAGS.has(token) ? 'help' : token)
  }

  if (positional.length === 0) {
    return global
      ? { ok: false, error: 'The --global flag only applies to "set" and "remove".' }
      : { ok: true, action: 'list', global: false }
  }

  const verb = positional[0]
  if (verb === undefined) {
    return { ok: false, error: 'Missing secret action.' }
  }
  const rest = positional.slice(1)
  const action = ACTIONS[verb.toLowerCase()]
  if (action === undefined) {
    return { ok: false, error: `Unknown secret action "${verb}".` }
  }

  if (action !== 'set' && action !== 'remove') {
    if (global) {
      return {
        ok: false,
        error: 'The --global flag only applies to "set" and "remove".',
      }
    }
    if (rest.length > 0) {
      return { ok: false, error: `"${verb}" does not take arguments.` }
    }
    return { ok: true, action, global: false }
  }

  const name = rest[0]
  if (name === undefined) {
    return { ok: false, error: `Missing secret name for "${verb}".` }
  }
  if (rest.length > 1) {
    return {
      ok: false,
      error: `Expected exactly one secret name after "${verb}", got ${rest.length} arguments.`,
    }
  }
  return { ok: true, action, global, name }
}

/**
 * Human-readable list. Never includes values: `SecretSummary` only carries
 * name, scope and timestamp.
 */
export function formatSecretList(
  summaries: readonly SecretSummary[],
  filePath: string,
  now: number = Date.now(),
  shadowedGlobalNames: ReadonlySet<string> = new Set(),
): string {
  const lines: string[] = []
  if (summaries.length === 0) {
    lines.push('No environment secrets are configured.', '')
  } else {
    lines.push(`Environment secrets (${summaries.length}):`)
    const width = summaries.reduce(
      (max, summary) => Math.max(max, summary.name.length),
      0,
    )
    for (const summary of summaries) {
      const age = formatDuration(Math.max(0, now - summary.updatedAt))
      const shadowed =
        summary.scope === 'project' && shadowedGlobalNames.has(summary.name)
          ? '  (overrides global)'
          : ''
      lines.push(
        `  ${summary.name.padEnd(width)}  ${summary.scope.padEnd(7)}  updated ${age} ago${shadowed}`,
      )
    }
    lines.push('')
  }
  lines.push(`Store: ${filePath}`)
  lines.push('Values are never shown here or sent to the model.')
  lines.push('')
  lines.push(
    'Add: /secret set NAME [--global]    Remove: /secret remove NAME [--global]',
  )
  return lines.join('\n')
}

export type RemovalPlan =
  | { kind: 'remove'; scope: SecretScope }
  | { kind: 'missing'; message: string }

/**
 * Decide which scope `/secret remove NAME` should delete. Without `--global`
 * the effective secret (project overriding global) is removed first, so a
 * second removal reaches the shadowed global value.
 */
export function planRemoveSecret(
  name: string,
  global: boolean,
  summaries: readonly SecretSummary[],
  hasGlobal: boolean,
): RemovalPlan {
  if (global) {
    return hasGlobal
      ? { kind: 'remove', scope: 'global' }
      : { kind: 'missing', message: `No secret named ${name} in the global scope.` }
  }
  const summary = summaries.find(candidate => candidate.name === name)
  return summary
    ? { kind: 'remove', scope: summary.scope }
    : { kind: 'missing', message: `No secret named ${name}.` }
}
