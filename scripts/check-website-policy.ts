#!/usr/bin/env bun
/**
 * Self-checks for the website blocklist policy (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-website-policy.ts
 */
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const sandbox = mkdtempSync(join(tmpdir(), 'fang-website-policy-'))
process.env.FANG_CONFIG_DIR = sandbox
process.env.NODE_ENV = 'test'
Object.assign(globalThis, { MACRO: { VERSION: 'test' } })

const {
  checkWebsiteAccess,
  extractHostFromUriLike,
  matchHostAgainstRule,
  normalizeRule,
  resolveWebsitePolicy,
  WebsitePolicyError,
} = await import('../src/tools/WebFetchTool/websitePolicy.js')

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
function throws(fn: () => unknown): boolean {
  try {
    fn()
    return false
  } catch {
    return true
  }
}

try {
  // -- normalizeRule --------------------------------------------------------
  check('a bare host', normalizeRule('Example.COM') === 'example.com')
  check('a URL', normalizeRule('https://example.com/path?q=1') === 'example.com')
  check('host/path', normalizeRule('example.com/ads') === 'example.com')
  check('www is dropped', normalizeRule('www.example.com') === 'example.com')
  check('a trailing dot is dropped', normalizeRule('example.com.') === 'example.com')
  check('a comment is skipped', normalizeRule('  # note') === null)
  check('a blank is skipped', normalizeRule('   ') === null)
  check('a non-string is skipped', normalizeRule(42) === null)

  // -- matchHostAgainstRule ---------------------------------------------------
  check('exact', matchHostAgainstRule('example.com', 'example.com'))
  check('parent domain', matchHostAgainstRule('api.example.com', 'example.com'))
  check('a suffix spoof does not match', !matchHostAgainstRule('example.com.evil', 'example.com'))
  check('a prefix spoof does not match', !matchHostAgainstRule('fakeexample.com', 'example.com'))
  check('a glob matches deep subdomains', matchHostAgainstRule('a.b.example.com', '*.example.com'))
  check('a glob does not match the bare domain', !matchHostAgainstRule('example.com', '*.example.com'))
  check('a glob does not match a spoof', !matchHostAgainstRule('example.com.evil', '*.example.com'))
  check(
    'only *. patterns glob (a ? is literal)',
    !matchHostAgainstRule('a1.example.com', 'a?.example.com'),
  )
  check('empty inputs never match', !matchHostAgainstRule('', 'x') && !matchHostAgainstRule('x', ''))

  // -- extractHostFromUriLike ---------------------------------------------
  check('a URL host', extractHostFromUriLike('https://API.Example.com/x') === 'api.example.com')
  check('a schemeless host', extractHostFromUriLike('example.com/x') === 'example.com')
  check('a port is not part of the host', extractHostFromUriLike('http://example.com:8080/') === 'example.com')
  check('garbage yields empty', extractHostFromUriLike('::::') === '')

  // -- resolveWebsitePolicy -------------------------------------------------
  mkdirSync(join(sandbox, 'lists'), { recursive: true })
  writeFileSync(
    join(sandbox, 'lists', 'shared.txt'),
    '# header\nexample.org\nhttps://ads.example.net/path\n',
  )
  const policy = resolveWebsitePolicy({
    enabled: true,
    domains: ['example.com', 'example.com'],
    sharedFiles: ['lists/shared.txt', join(sandbox, 'lists', 'missing.txt')],
  })
  check('enabled is carried', policy.enabled)
  check(
    'config rules are deduped',
    policy.rules.filter(rule => rule.pattern === 'example.com').length === 1,
  )
  check(
    'shared file rules are loaded',
    policy.rules.some(rule => rule.pattern === 'example.org') &&
      policy.rules.some(rule => rule.pattern === 'ads.example.net'),
  )
  check(
    'shared file rules name their source',
    policy.rules.find(rule => rule.pattern === 'example.org')?.source.endsWith('shared.txt') === true,
  )
  check(
    'a malformed domains value is an error',
    throws(() => resolveWebsitePolicy({ domains: 'nope' as unknown as string[] })),
  )
  check(
    'a missing file does not disable the policy',
    policy.rules.length > 0,
  )

  // -- checkWebsiteAccess ---------------------------------------------------
  const explicit = { enabled: true, domains: ['blocked.example'] }
  check(
    'a blocked host is reported',
    checkWebsiteAccess('https://api.blocked.example/x', explicit)?.rule === 'blocked.example',
  )
  check(
    'the block names the host and rule',
    checkWebsiteAccess('https://blocked.example/', explicit)?.message.includes('blocked.example'),
  )
  check(
    'another host is allowed',
    checkWebsiteAccess('https://allowed.example/', explicit) === null,
  )
  check(
    'a disabled policy allows everything',
    checkWebsiteAccess('https://blocked.example/', { enabled: false, domains: ['blocked.example'] }) === null,
  )
  check(
    'a malformed policy throws when explicit',
    throws(() => checkWebsiteAccess('https://x.test/', { domains: 1 as unknown as string[] })),
  )
  check(
    'the settings-driven policy reads the sandboxed home',
    checkWebsiteAccess('https://nothing.example/') === null,
  )
  check('the error type is exported', new WebsitePolicyError('x').name === 'WebsitePolicyError')
} finally {
  rmSync(sandbox, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
