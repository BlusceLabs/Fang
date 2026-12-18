#!/usr/bin/env bun
/**
 * Self-checks for configuration policy evaluation (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Order is the precedence model: matching statements apply in order and the
 * last match wins. Authored documents are reversed (user-global overrides
 * repository) and managed statements come last.
 *
 * Run: bun scripts/check-policy.ts
 */
import {
  evaluatePolicy,
  normalizePolicyStatements,
  orderPolicyDocuments,
  policyStatementsFromLegacyProviders,
  type PolicyStatement,
} from '../src/utils/policy.js'

let failures = 0
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

const statement = (
  effect: 'allow' | 'deny',
  resource: string,
  action: PolicyStatement['action'] = 'provider.use',
): PolicyStatement => ({ effect, action, resource })

// --- within one document, the last match wins -------------------------------
const denyAllAllowAnthropic = [statement('deny', '*'), statement('allow', 'anthropic')]
check('deny all, allow anthropic -> anthropic allowed', evaluatePolicy('provider.use', 'anthropic', denyAllAllowAnthropic) === 'allow')
check('deny all, allow anthropic -> openai denied', evaluatePolicy('provider.use', 'openai', denyAllAllowAnthropic) === 'deny')

const internal = [
  statement('deny', '*'),
  statement('allow', 'company-*'),
  statement('deny', 'company-experimental-*'),
]
check('company-stable is allowed', evaluatePolicy('provider.use', 'company-stable', internal) === 'allow')
check('company-experimental-fast is denied', evaluatePolicy('provider.use', 'company-experimental-fast', internal) === 'deny')
check('openai is denied', evaluatePolicy('provider.use', 'openai', internal) === 'deny')

// Specificity has no precedence: a later broad statement beats an earlier
// specific one.
check(
  'written order beats specificity',
  evaluatePolicy('provider.use', 'openai', [statement('allow', 'openai'), statement('deny', '*')]) === 'deny',
)

// No statements -> the caller's fallback.
check('no statements keeps the fallback', evaluatePolicy('provider.use', 'openai', []) === 'allow')

// --- across documents --------------------------------------------------------
const userDoc = [statement('deny', 'openai')]
const projectDoc = [statement('allow', 'openai')]
// Authored documents arrive in settings order: user-global first.
const ordered = orderPolicyDocuments([userDoc, projectDoc])
check('user-global policy overrides repository policy', evaluatePolicy('provider.use', 'openai', ordered) === 'deny')

const managed = [statement('allow', 'openai')]
check(
  'organization-managed statements have final authority',
  evaluatePolicy('provider.use', 'openai', orderPolicyDocuments([userDoc, projectDoc], managed)) === 'allow',
)

// --- tool policy never grants ------------------------------------------------
const toolDeny = [statement('deny', 'shell:sudo *', 'tool.use')]
check('sudo ls is denied', evaluatePolicy('tool.use', 'shell:sudo ls', toolDeny, 'allow') === 'deny')
check('git status is unchanged', evaluatePolicy('tool.use', 'shell:git status', toolDeny, 'allow') === 'allow')
check(
  'an allow only cancels an earlier deny',
  evaluatePolicy(
    'tool.use',
    'shell:git status',
    [statement('deny', 'shell:*', 'tool.use'), statement('allow', 'shell:git status', 'tool.use')],
    'allow',
  ) === 'allow',
)

// --- normalization -----------------------------------------------------------
const normalized = normalizePolicyStatements([
  statement('deny', 'openai'),
  { effect: 'deny', action: 'future.use', resource: 'x' },
  { effect: 'maybe', action: 'provider.use', resource: 'y' },
  { effect: 'deny', action: 'provider.use', resource: '' },
])
check('supported statements survive in order', normalized.statements.length === 1 && normalized.statements[0]!.resource === 'openai')
check('unsupported and malformed statements are dropped', normalized.dropped === 3)

// --- legacy migration --------------------------------------------------------
const fromDisabled = policyStatementsFromLegacyProviders({ disabled: ['openai', 'google'] })
check('disabled providers become denies', evaluatePolicy('provider.use', 'openai', fromDisabled) === 'deny' && evaluatePolicy('provider.use', 'google', fromDisabled) === 'deny')
check('other providers stay allowed', evaluatePolicy('provider.use', 'anthropic', fromDisabled) === 'allow')

const fromEnabled = policyStatementsFromLegacyProviders({ enabled: ['anthropic', 'openai'] })
check('enabled providers become deny-all plus allows', evaluatePolicy('provider.use', 'anthropic', fromEnabled) === 'allow' && evaluatePolicy('provider.use', 'openai', fromEnabled) === 'allow')
check('a provider outside the enabled list is denied', evaluatePolicy('provider.use', 'google', fromEnabled) === 'deny')

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
