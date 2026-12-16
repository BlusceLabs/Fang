/**
 * Checks for policies:
 * - wildcard matching (* / ? / trailing " *")
 * - statement validation and last-match-wins evaluation
 * - tool resource derivation and hard denials
 * - MCP server removal
 * - the settings schema
 *
 *   bun scripts/check-policies.ts
 */
Object.assign(globalThis, { MACRO: { VERSION: 'test' } })
process.env.NODE_ENV = 'test'

import {
  evaluatePolicy,
  filterProvidersByPolicy,
  findToolPolicyDenial,
  getToolPolicyResources,
  isMcpServerDenied,
  isPluginDenied,
  isPolicyDenied,
  isProviderDenied,
  isSkillDenied,
  isWebSearchProviderDenied,
  matchPolicyPattern,
  validatePolicies,
  type ValidPolicyStatement,
} from '../src/services/policies/index.js'
import { SettingsSchema } from '../src/utils/settings/types.js'

let passed = 0
let failed = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    passed++
    console.log(`PASS ${name}${detail ? ` - ${detail}` : ''}`)
  } else {
    failed++
    console.log(`FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

// ---------------------------------------------------------------------------
// Pattern matching
// ---------------------------------------------------------------------------
check('exact match', matchPolicyPattern('tool:Bash', 'tool:Bash'))
check('no partial match', !matchPolicyPattern('tool:Bash', 'tool:Bash:git status'))
check('star matches a suffix', matchPolicyPattern('tool:Bash:*', 'tool:Bash:git status'))
check('star matches the colon segment', matchPolicyPattern('tool:*', 'tool:Bash:git status'))
check('star matches nothing', matchPolicyPattern('tool:Bash:*', 'tool:Bash:'))
check('bare star matches everything', matchPolicyPattern('*', 'anything:at all'))
check('question mark is one character', matchPolicyPattern('tool:Bas?', 'tool:Bash'))
check('question mark is not zero characters', !matchPolicyPattern('tool:Bas?', 'tool:Bas'))
check(
  'regex metacharacters are literal',
  matchPolicyPattern('tool:Bash:a.b', 'tool:Bash:a.b') &&
    !matchPolicyPattern('tool:Bash:a.b', 'tool:Bash:axb'),
)
check(
  'trailing " *" covers the argument-less value',
  matchPolicyPattern('tool:Bash:git push *', 'tool:Bash:git push'),
)
check(
  'trailing " *" still matches with arguments',
  matchPolicyPattern('tool:Bash:git push *', 'tool:Bash:git push origin main'),
)
check(
  'trailing " *" does not cover a different command',
  !matchPolicyPattern('tool:Bash:git push *', 'tool:Bash:git pull'),
)

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------
check('unset policies validate to nothing', validatePolicies(undefined).policies.length === 0)
check('non-array policies are rejected', validatePolicies({}).invalid.length === 1)

const mixed = validatePolicies([
  { action: 'tool.use', resource: 'tool:Bash:rm -rf *', effect: 'deny' },
  { action: 'mcp.use', resource: '*', effect: 'deny' },
  { action: 'nope.use', resource: '*', effect: 'deny' },
  { action: 'tool.use', resource: '', effect: 'deny' },
  { action: 'tool.use', resource: '*', effect: 'maybe' },
  'not an object',
])
check('valid statements are kept in order', mixed.policies.length === 2, `${mixed.policies.length}`)
check('invalid statements are reported', mixed.invalid.length === 4, `${mixed.invalid.length}`)

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------
const policies: ValidPolicyStatement[] = [
  { action: 'tool.use', resource: 'tool:Bash:*', effect: 'deny' },
  { action: 'tool.use', resource: 'tool:Bash:git status', effect: 'allow' },
]
check('no match evaluates to undefined', evaluatePolicy(policies, 'tool.use', 'tool:Read') === undefined)
check('the last match wins (deny)', evaluatePolicy(policies, 'tool.use', 'tool:Bash:rm -rf /') === 'deny')
check('the last match wins (allow lifts deny)', evaluatePolicy(policies, 'tool.use', 'tool:Bash:git status') === 'allow')
check('other actions are ignored', evaluatePolicy(policies, 'mcp.use', 'tool:Bash:rm') === undefined)
check('isPolicyDenied follows the effect', isPolicyDenied(policies, 'tool.use', 'tool:Bash:rm'))
check('isPolicyDenied is false when allowed', !isPolicyDenied(policies, 'tool.use', 'tool:Bash:git status'))

// ---------------------------------------------------------------------------
// Tool resources and denials
// ---------------------------------------------------------------------------
check(
  'tool name alone is always a resource',
  JSON.stringify(getToolPolicyResources('TodoWrite', {})) === '["tool:TodoWrite"]',
)
check(
  'command is a resource for shell tools',
  getToolPolicyResources('Bash', { command: 'git push' }).includes('tool:Bash:git push'),
)
check(
  'file path is a resource for file tools',
  getToolPolicyResources('Read', { file_path: 'C:/a/.env' }).includes('tool:Read:C:/a/.env'),
)
check(
  'every present primary input becomes a resource',
  getToolPolicyResources('Grep', { pattern: 'secret', path: 'src' }).includes('tool:Grep:secret') &&
    getToolPolicyResources('Grep', { pattern: 'secret', path: 'src' }).includes('tool:Grep:src'),
)
check(
  'non-string inputs are ignored',
  getToolPolicyResources('Bash', { command: 42 }).length === 1,
)

const toolPolicies = validatePolicies([
  { action: 'tool.use', resource: 'tool:Bash:rm -rf *', effect: 'deny' },
]).policies
check(
  'a denied command is found',
  findToolPolicyDenial(toolPolicies, 'Bash', { command: 'rm -rf /' }) === 'tool:Bash:rm -rf /',
)
check(
  'other commands pass',
  findToolPolicyDenial(toolPolicies, 'Bash', { command: 'git status' }) === null,
)
check(
  'a denied tool name is found',
  findToolPolicyDenial(
    validatePolicies([{ action: 'tool.use', resource: 'tool:WebFetch', effect: 'deny' }]).policies,
    'WebFetch',
    { url: 'https://example.com' },
  ) === 'tool:WebFetch',
)

// ---------------------------------------------------------------------------
// MCP servers
// ---------------------------------------------------------------------------
const mcpPolicies = validatePolicies([
  { action: 'mcp.use', resource: '*', effect: 'deny' },
  { action: 'mcp.use', resource: 'github', effect: 'allow' },
]).policies
check('a denied MCP server is removed', isMcpServerDenied('slack', mcpPolicies))
check('an allowed MCP server survives', !isMcpServerDenied('github', mcpPolicies))

// ---------------------------------------------------------------------------
// Providers and skills
// ---------------------------------------------------------------------------
const catalogPolicies = validatePolicies([
  { action: 'provider.use', resource: '*', effect: 'deny' },
  { action: 'provider.use', resource: 'anthropic', effect: 'allow' },
  { action: 'skill.use', resource: 'dangerous-skill', effect: 'deny' },
]).policies
check('provider and skill actions validate', catalogPolicies.length === 3, `${catalogPolicies.length}`)

const filtered = filterProvidersByPolicy(
  { openai: { id: 'openai' }, anthropic: { id: 'anthropic' }, google: { id: 'google' } },
  catalogPolicies,
)
check('denied providers are removed from the catalog', !('openai' in filtered) && !('google' in filtered))
check('an allowed provider survives', 'anthropic' in filtered)
check(
  'the surviving catalog keeps its order',
  Object.keys(filterProvidersByPolicy({ a: 1, b: 2 }, [])).join() === 'a,b',
)
check('isProviderDenied follows the effect', isProviderDenied('openai', catalogPolicies))
check('isProviderDenied is false when allowed', !isProviderDenied('anthropic', catalogPolicies))
check('isSkillDenied follows the effect', isSkillDenied('dangerous-skill', catalogPolicies))
check('isSkillDenied is false for other skills', !isSkillDenied('safe-skill', catalogPolicies))

const extensionPolicies = validatePolicies([
  { action: 'plugin.use', resource: 'acme-*', effect: 'deny' },
  { action: 'websearch.use', resource: '*', effect: 'deny' },
  { action: 'websearch.use', resource: 'searxng', effect: 'allow' },
]).policies
check('plugin and websearch actions validate', extensionPolicies.length === 3, `${extensionPolicies.length}`)
check('isPluginDenied matches a wildcard', isPluginDenied('acme-tools', extensionPolicies))
check('isPluginDenied is false when unmatched', !isPluginDenied('other-plugin', extensionPolicies))
check('isWebSearchProviderDenied follows the effect', isWebSearchProviderDenied('exa', extensionPolicies))
check('isWebSearchProviderDenied is false when allowed', !isWebSearchProviderDenied('searxng', extensionPolicies))

// ---------------------------------------------------------------------------
// Settings schema
// ---------------------------------------------------------------------------
check(
  'schema accepts statements',
  SettingsSchema().safeParse({
    policies: [{ action: 'tool.use', resource: 'tool:Bash:*', effect: 'deny' }],
  }).success,
)
check(
  'schema rejects a missing resource',
  !SettingsSchema().safeParse({ policies: [{ action: 'tool.use', effect: 'deny' }] }).success,
)
check(
  'schema rejects unknown statement fields',
  !SettingsSchema().safeParse({
    policies: [{ action: 'tool.use', resource: '*', effect: 'deny', extra: 1 }],
  }).success,
)

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
