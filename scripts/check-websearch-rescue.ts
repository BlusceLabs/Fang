#!/usr/bin/env bun
/**
 * Self-checks for the one-shot web-search rescue (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-websearch-rescue.ts
 */
import {
  isPolicyBlock,
  rescueCandidates,
} from '../src/services/websearch/index.js'
import type { WebSearchProvider } from '../src/services/websearch/types.js'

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

const provider = (
  id: string,
  flags: Partial<WebSearchProvider> = {},
): WebSearchProvider => ({
  id,
  name: id,
  search: async () => [],
  ...flags,
})

const available = [
  provider('exa', { env: 'EXA_API_KEY' }),
  provider('bing', { keylessByDefault: true }),
  provider('ddgs', { keylessByDefault: true }),
  provider('tavily', { env: 'TAVILY_API_KEY' }),
  provider('searxng', { env: 'SEARXNG_URL' }),
]

// -- eligibility ------------------------------------------------------------
const rescued = rescueCandidates(available, 'exa', new Error('429'))
check(
  'only keyless providers are rescue candidates',
  rescued.map(p => p.id).join(',') === 'bing,ddgs',
  rescued.map(p => p.id).join(','),
)
check(
  'the failed provider is never a candidate',
  rescueCandidates(available, 'bing', new Error('boom')).every(p => p.id !== 'bing'),
)
check(
  'a policy block is never rescued',
  rescueCandidates(available, 'exa', new Error('Blocked by website policy: nope')).length === 0,
)
check(
  'a cooldown excludes a candidate',
  rescueCandidates(available, 'exa', new Error('x'), id => id === 'bing').map(p => p.id).join(',') === 'ddgs',
)
check(
  'no keyless provider means no rescue',
  rescueCandidates([provider('exa')], 'exa', new Error('x')).length === 0,
)

// -- policy-block detection ---------------------------------------------------
check('the policy message is recognized', isPolicyBlock(new Error('Blocked by website policy: evil')))
check('case does not matter', isPolicyBlock(new Error('BLOCKED BY WEBSITE POLICY')))
check('an ordinary error is not a policy block', !isPolicyBlock(new Error('HTTP 500')))
check('junk is not a policy block', !isPolicyBlock(undefined) && !isPolicyBlock(42))

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
