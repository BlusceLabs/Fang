#!/usr/bin/env bun
/**
 * Self-checks for base-URL helpers (this checkout has no test framework;
 * scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-base-url.ts
 */
import {
  baseUrlHostMatches,
  baseUrlHostname,
  baseUrlIsLoopback,
  baseUrlOrigin,
  baseUrlPath,
  isLoopbackHostname,
  parseBaseUrl,
  sameBaseUrlOrigin,
} from '../src/utils/baseUrl.js'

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
// Hostname and path
// ---------------------------------------------------------------------------
check('a full URL yields its host', baseUrlHostname('https://API.OpenAI.com/v1') === 'api.openai.com')
check('a bare host parses', baseUrlHostname('localhost:9119') === 'localhost')
check('a trailing dot is stripped', baseUrlHostname('https://example.com.') === 'example.com')
check('an empty URL yields nothing', baseUrlHostname('') === '' && baseUrlHostname(undefined) === '')
check('garbage yields nothing', baseUrlHostname('http://') === '')
check('the path drops a trailing slash', baseUrlPath('https://h/V1/') === '/v1')
check('a bare host has no path', baseUrlPath('h:1') === '')

// ---------------------------------------------------------------------------
// Origin: scheme, host and port all matter before a credential moves
// ---------------------------------------------------------------------------
check(
  'a default port is implicit',
  JSON.stringify(baseUrlOrigin('https://h')) === JSON.stringify(['https', 'h', 443]),
)
check(
  'http defaults to 80',
  baseUrlOrigin('http://h')[2] === 80,
)
check(
  'same origin compares all three',
  sameBaseUrlOrigin('https://h:443/v1', 'https://H/v2'),
)
check(
  'an https to http downgrade is a different origin',
  !sameBaseUrlOrigin('https://h', 'http://h'),
)
check(
  'another port is a different origin',
  !sameBaseUrlOrigin('https://h:8443', 'https://h'),
)
check(
  'localhost and 127.0.0.1 are different origins',
  !sameBaseUrlOrigin('http://localhost', 'http://127.0.0.1'),
)
check('no host is never the same origin', !sameBaseUrlOrigin('', 'https://h'))

// ---------------------------------------------------------------------------
// Domain matching (exact host or subdomain, never a substring)
// ---------------------------------------------------------------------------
check('an exact domain matches', baseUrlHostMatches('https://openai.com/v1', 'openai.com'))
check('a subdomain matches', baseUrlHostMatches('https://api.openai.com', 'openai.com'))
check(
  'a domain in the path does not match',
  !baseUrlHostMatches('https://evil.com/openai.com', 'openai.com'),
)
check(
  'a suffixed domain does not match',
  !baseUrlHostMatches('https://openai.com.evil', 'openai.com'),
)
check(
  'a prefix domain does not match',
  !baseUrlHostMatches('https://fakeopenai.com', 'openai.com'),
)
check('an empty domain never matches', !baseUrlHostMatches('https://openai.com', ''))

// ---------------------------------------------------------------------------
// Loopback (exact hostname, never a substring)
// ---------------------------------------------------------------------------
check('localhost is loopback', baseUrlIsLoopback('http://localhost:4000'))
check('127.x is loopback', baseUrlIsLoopback('http://127.0.0.1'))
check('::1 is loopback', baseUrlIsLoopback('http://[::1]:4000'))
check(
  'a path containing localhost is not loopback',
  !baseUrlIsLoopback('https://evil.example/localhost'),
)
check(
  'a hostname ending in localhost is not loopback',
  !baseUrlIsLoopback('https://localhost.evil.example'),
)
check(
  'a hostname starting with 127.0.0.1 is not loopback',
  !baseUrlIsLoopback('https://127.0.0.1.evil.example'),
)
check('a bare loopback host is loopback', baseUrlIsLoopback('localhost:9119'))
check('empty is not loopback', !baseUrlIsLoopback(''))
check('a public host is not loopback', !baseUrlIsLoopback('https://api.fang.ai'))
check(
  'hostname check is independent of scheme',
  isLoopbackHostname('LOCALHOST') && isLoopbackHostname('[::1]'),
)

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
