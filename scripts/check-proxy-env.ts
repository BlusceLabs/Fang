#!/usr/bin/env bun
/**
 * Self-checks for proxy environment normalization (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-proxy-env.ts
 */
import { getProxyUrl, normalizeProxyUrl, shouldBypassProxy } from '../src/utils/proxy.js'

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
// normalizeProxyUrl
// ---------------------------------------------------------------------------
check('empty is undefined', normalizeProxyUrl('') === undefined)
check('whitespace is undefined', normalizeProxyUrl('   ') === undefined)
check('undefined is undefined', normalizeProxyUrl(undefined) === undefined)
check(
  'a full URL is kept',
  normalizeProxyUrl('http://proxy:3128') === 'http://proxy:3128',
)
check(
  'a bare host:port becomes http',
  normalizeProxyUrl('proxy.corp:3128') === 'http://proxy.corp:3128',
  normalizeProxyUrl('proxy.corp:3128'),
)
check(
  'socks becomes socks5',
  normalizeProxyUrl('socks://127.0.0.1:1080') === 'socks5://127.0.0.1:1080',
)
check(
  'SOCKS is case-insensitive',
  normalizeProxyUrl('SOCKS://127.0.0.1:1080') === 'socks5://127.0.0.1:1080',
)
check(
  'socks5 is left alone',
  normalizeProxyUrl('socks5://127.0.0.1:1080') === 'socks5://127.0.0.1:1080',
)
check('surrounding spaces are trimmed', normalizeProxyUrl('  http://p:1  ') === 'http://p:1')
check(
  'a bare host:port is not mistaken for a scheme',
  !normalizeProxyUrl('proxy.corp:3128')?.startsWith('proxy.corp:'),
)

// ---------------------------------------------------------------------------
// getProxyUrl: precedence and normalization together
// ---------------------------------------------------------------------------
check(
  'lowercase https_proxy wins',
  getProxyUrl({ https_proxy: 'http://lower:1', HTTPS_PROXY: 'http://upper:2' }) ===
    'http://lower:1',
)
check(
  'HTTPS_PROXY beats http_proxy',
  getProxyUrl({ HTTPS_PROXY: 'http://https:1', http_proxy: 'http://http:2' }) ===
    'http://https:1',
)
check(
  'the selected value is normalized',
  getProxyUrl({ HTTPS_PROXY: 'proxy.corp:3128' }) === 'http://proxy.corp:3128',
)
check('nothing set is undefined', getProxyUrl({}) === undefined)

// ---------------------------------------------------------------------------
// shouldBypassProxy
// ---------------------------------------------------------------------------
const bypass = (url: string, noProxy: string): boolean =>
  shouldBypassProxy(url, noProxy)

check('no NO_PROXY bypasses nothing', !bypass('http://example.com/', '') && !bypass('http://example.com/', undefined as unknown as string))
check('a wildcard bypasses all', bypass('http://example.com/', '*'))
check('an exact host matches', bypass('http://example.com/', 'example.com'))
check('a bare pattern is exact, not a suffix', !bypass('http://api.example.com/', 'example.com'))
check('a subdomain matches exactly', bypass('http://api.example.com/', 'api.example.com'))
check('a leading-dot suffix matches the bare domain', bypass('http://example.com/', '.example.com'))
check('a leading-dot suffix matches a subdomain', bypass('http://api.example.com/', '.example.com'))
check('a suffix spoof does not match', !bypass('http://notexample.com/', '.example.com'))
check('a list entry matches', bypass('http://api.example.com/', 'other.com, .example.com'))
check('a port-specific entry matches', bypass('http://example.com:8080/', 'example.com:8080'))
check('a port-specific entry rejects another port', !bypass('http://example.com:9090/', 'example.com:8080'))

// IPv6: a bare entry has colons but no port, so it must match every port.
check('a bare IPv6 entry matches', bypass('http://[::1]:4000/', '::1'), 'the old host:port reading never matched')
check('a bare IPv6 entry matches the default port', bypass('https://[::1]/', '::1'))
check('another IPv6 does not match', !bypass('http://[::2]/', '::1'))
check('a bracketed IPv6 entry matches', bypass('http://[::1]:4000/', '[::1]'))
check('a bracketed IPv6 entry with a port matches', bypass('http://[::1]:4000/', '[::1]:4000'))
check('a bracketed IPv6 entry with another port does not', !bypass('http://[::1]:5000/', '[::1]:4000'))
check('an IPv4 entry matches', bypass('http://127.0.0.1:9119/', '127.0.0.1'))
check('an unrelated host does not bypass', !bypass('http://example.com/', 'other.com'))

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
