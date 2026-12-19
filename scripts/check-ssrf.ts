#!/usr/bin/env bun
/**
 * Self-checks for the SSRF address helpers (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-ssrf.ts
 */
import {
  ipv4Readings,
  ipv6Bytes,
  isAlwaysBlockedAddress,
  isMetadataHostname,
  literalTargetsMetadata,
  normalizeHostname,
  urlLiterals,
} from '../src/utils/ssrf.js'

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
// Normalization
// ---------------------------------------------------------------------------
check('a trailing dot is dropped', normalizeHostname('Example.com.') === 'example.com')
check('brackets are stripped', normalizeHostname('[::1]') === '::1')
check(
  'IDNA dot variants are read as dots',
  normalizeHostname('169.254.169.254\u3002') === '169.254.169.254',
)

// ---------------------------------------------------------------------------
// IPv6 parsing and unwrapping
// ---------------------------------------------------------------------------
check('a mapped literal expands', ipv6Bytes('::ffff:169.254.169.254')?.length === 16)
check('a short form expands', ipv6Bytes('::1')?.join(',') === '0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1')
check('garbage does not parse', ipv6Bytes('not-an-ip') === null)
check('two :: are rejected', ipv6Bytes('1::2::3') === null)
check(
  'a mapped address reads as its IPv4',
  ipv4Readings('::ffff:169.254.169.254')[0]?.join('.') === '169.254.169.254',
)
check(
  'the hex spelling reads as its IPv4',
  ipv4Readings('::ffff:a9fe:a9fe')[0]?.join('.') === '169.254.169.254',
  'the form a WHATWG URL parser produces',
)
check(
  'an IPv4-translated address reads as its IPv4',
  ipv4Readings('::ffff:0:a9fe:a9fe')[0]?.join('.') === '169.254.169.254',
)
check(
  'a NAT64 address reads as its IPv4',
  ipv4Readings('64:ff9b::a9fe:a9fe')[0]?.join('.') === '169.254.169.254',
)
check(
  '6to4 carries its IPv4',
  ipv4Readings('2002:a9fe:a9fe::1').some(([a, b, c, d]) => `${a}.${b}.${c}.${d}` === '169.254.169.254'),
)
check(
  'Teredo carries its client IPv4',
  ipv4Readings('2001:0:4136:e378:8000:63bf:5601:5601').some(
    ([a, b, c, d]) => `${a}.${b}.${c}.${d}` === '169.254.169.254',
  ),
  ipv4Readings('2001:0:4136:e378:8000:63bf:5601:5601').map(r => r.join('.')).join(' '),
  // The client address is inverted in the packet: 5601:5601 -> a9fe:a9fe.
)

// ---------------------------------------------------------------------------
// The floor
// ---------------------------------------------------------------------------
check('AWS metadata is blocked', isAlwaysBlockedAddress('169.254.169.254'))
check('ECS metadata is blocked', isAlwaysBlockedAddress('169.254.170.2'))
check('Alibaba metadata is blocked', isAlwaysBlockedAddress('100.100.100.200'))
check('AWS IPv6 metadata is blocked', isAlwaysBlockedAddress('fd00:ec2::254'))
check('link-local is blocked', isAlwaysBlockedAddress('169.254.1.1'))
check('link-local IPv6 is blocked', isAlwaysBlockedAddress('fe80::1'))
check(
  'the mapped form is blocked',
  isAlwaysBlockedAddress('::ffff:169.254.169.254') && isAlwaysBlockedAddress('[::ffff:a9fe:a9fe]'),
)
check('the NAT64 form is blocked', isAlwaysBlockedAddress('64:ff9b::a9fe:a9fe'))
check(
  'a public address is not blocked',
  !isAlwaysBlockedAddress('93.184.216.34') && !isAlwaysBlockedAddress('2606:2800:220:1::1'),
)
check(
  'a private address is not the floor\'s business',
  !isAlwaysBlockedAddress('10.0.0.1') && !isAlwaysBlockedAddress('192.168.1.1'),
  'the private-host opt-out covers these; metadata never',
)
check('a hostname is not an address', !isAlwaysBlockedAddress('example.com'))

// ---------------------------------------------------------------------------
// Metadata hostnames
// ---------------------------------------------------------------------------
check('metadata.google.internal is blocked', isMetadataHostname('metadata.google.internal'))
check('metadata.goog is blocked', isMetadataHostname('Metadata.Goog.'))
check('an ordinary host is not', !isMetadataHostname('example.com'))

// ---------------------------------------------------------------------------
// URL literals in free text
// ---------------------------------------------------------------------------
const literals = (text: string, protocolRelative = false) =>
  urlLiterals(text, { protocolRelative })

check(
  'a fetch URL is found',
  JSON.stringify(literals('fetch("https://example.com/a")')) === JSON.stringify(['https://example.com/a']),
)
check(
  'trailing punctuation is dropped',
  JSON.stringify(literals('see https://x.com/a.')) === JSON.stringify(['https://x.com/a']),
)
check(
  'several literals are found in order',
  JSON.stringify(literals('a https://one.com/x b http://two.com/y')) ===
    JSON.stringify(['https://one.com/x', 'http://two.com/y']),
)
check(
  'a literal stops at a quote, space or paren',
  JSON.stringify(literals('"https://a.com/x) y"')) === JSON.stringify(['https://a.com/x']),
)
check(
  'a bracketed IPv6 host is read whole',
  JSON.stringify(literals('http://[::1]:8080/x')) === JSON.stringify(['http://[::1]:8080/x']),
)
check('scheme-relative literals are off by default', literals('//evil.com/x').length === 0)
check(
  'scheme-relative literals are found on request',
  JSON.stringify(literals('//evil.com/x', true)) === JSON.stringify(['//evil.com/x']),
)
check('a path double slash is not a target', literals('a//b', true).length === 0)
check(
  'a // inside an http literal is part of it',
  JSON.stringify(literals('https://x/?next=//y', true)) === JSON.stringify(['https://x/?next=//y']),
)
check(
  'the host after a cut userinfo is also returned',
  JSON.stringify(literals('http://x)@host/')) === JSON.stringify(['http://x', 'http://host/']),
)
check('plain text has no literals', literals('no links here').length === 0)

check('a metadata URL literal is flagged', literalTargetsMetadata('http://169.254.169.254/latest'))
check('a metadata hostname literal is flagged', literalTargetsMetadata('http://metadata.google.internal/'))
check('a numeric IPv4 spelling is flagged', literalTargetsMetadata('http://0xa9fea9fe/'))
check('a scheme-relative metadata literal is flagged', literalTargetsMetadata('//169.254.169.254/x'))
check('a public literal is not flagged', !literalTargetsMetadata('https://example.com/x'))
check('a TODO comment is not a target', !literalTargetsMetadata('//TODO'))

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
