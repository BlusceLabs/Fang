#!/usr/bin/env bun
/**
 * Self-checks for named identities (this checkout has no test framework;
 * scripts/check-*.ts fill that role).
 *
 * Covers the client-side rules that don't need a browser: JWT expiry,
 * command output parsing, credential binding, renewal timing, ID-token
 * reuse and header templates.
 *
 * Run: bun scripts/check-identities.ts
 */
import {
  credentialMatchesIdentity,
  isTokenRenewalDue,
  jwtExpiry,
  nextIdToken,
  parseCommandToken,
  requireIdentity,
  resolveIdentityHeaders,
  type IdentityMap,
  type OidcIdentity,
} from '../src/utils/identities.js'

let failures = 0
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

const jwt = (payload: Record<string, unknown>): string =>
  [
    Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url'),
    Buffer.from(JSON.stringify(payload)).toString('base64url'),
    'signature',
  ].join('.')

// --- JWT expiry -------------------------------------------------------------
check('a JWT exp is read in ms', jwtExpiry(jwt({ exp: 1_700_000_000 })) === 1_700_000_000_000)
check('a JWT without exp has no expiry', jwtExpiry(jwt({ sub: 'a' })) === undefined)
check('an opaque token has no expiry', jwtExpiry('opaque-token') === undefined)
check('a malformed JWT has no expiry', jwtExpiry('a.!!!.c') === undefined)

// --- command output ---------------------------------------------------------
check('a bare token is accepted', parseCommandToken(' tok-1 \n')?.token === 'tok-1')
check(
  'JSON with an ISO expiry is accepted',
  parseCommandToken('{"token":"t","expires_at":"2030-01-01T00:00:00Z"}')?.expiresAt === Date.parse('2030-01-01T00:00:00Z'),
)
check(
  'JSON with a Unix-seconds expiry is accepted',
  parseCommandToken('{"token":"t","expires_at":1893456000}')?.expiresAt === 1_893_456_000_000,
)
check('JSON without a token is rejected', parseCommandToken('{"expires_at":1}') === undefined)
check('broken JSON is rejected', parseCommandToken('{"token":') === undefined)
check('empty output is rejected', parseCommandToken('   ') === undefined)

// --- credential binding -----------------------------------------------------
const identity: OidcIdentity = {
  type: 'oidc',
  issuer: 'https://acme.okta.com/oauth2/default',
  client_id: '0oa1b2c3d4',
}
check('a matching credential is bound', credentialMatchesIdentity({ issuer: identity.issuer, clientId: identity.client_id }, identity))
check('another client is not bound', !credentialMatchesIdentity({ issuer: identity.issuer, clientId: 'other' }, identity))
check('another issuer is not bound', !credentialMatchesIdentity({ issuer: 'https://evil.example', clientId: identity.client_id }, identity))

// --- renewal timing ---------------------------------------------------------
const now = 1_800_000_000_000
check('a token outside the window is not renewed', !isTokenRenewalDue({ expiresAt: now + 31_000, hasRefreshToken: true, now }))
check('a token inside the window is renewed', isTokenRenewalDue({ expiresAt: now + 30_000, hasRefreshToken: true, now }))
check('an expired token is renewed', isTokenRenewalDue({ expiresAt: now - 1, hasRefreshToken: true, now }))
check(
  'an opaque token renews after an hour with a refresh token',
  isTokenRenewalDue({ issuedAt: now - 3_600_001, hasRefreshToken: true, now }),
)
check(
  'an opaque token without a refresh token is not renewed',
  !isTokenRenewalDue({ issuedAt: now - 3_600_001, hasRefreshToken: false, now }),
)

// --- ID token reuse ---------------------------------------------------------
const validId = jwt({ exp: Math.floor(now / 1000) + 60 })
const expiredId = jwt({ exp: Math.floor(now / 1000) - 60 })
check('a fresh ID token wins', nextIdToken(validId, 'new-id', now) === 'new-id')
check('an unexpired previous ID token is reused', nextIdToken(validId, undefined, now) === validId)
check('an expired previous ID token is dropped', nextIdToken(expiredId, undefined, now) === undefined)
check('an opaque previous ID token is dropped', nextIdToken('opaque', undefined, now) === undefined)

// --- header templates -------------------------------------------------------
const headers = resolveIdentityHeaders(
  {
    authorization: 'Bearer {identity:acme}',
    'x-portkey-api-key': '{identity:acme}',
    'x-home': '{env:HOME}',
    'x-missing': '{identity:nope}',
  },
  id => (id === 'acme' ? 'token-1' : undefined),
)!
check('identity templates are replaced', headers.authorization === 'Bearer token-1' && headers['x-portkey-api-key'] === 'token-1')
check('other template forms are left alone', headers['x-home'] === '{env:HOME}')
check('an unknown identity is left for its error path', headers['x-missing'] === '{identity:nope}')
check('undefined headers stay undefined', resolveIdentityHeaders(undefined, () => 'x') === undefined)

// --- undefined identity -----------------------------------------------------
const identities: IdentityMap = { acme: identity }
check('a defined identity resolves', requireIdentity(identities, 'acme') === identity)
let message = ''
try {
  requireIdentity(identities, 'missing')
} catch (error) {
  message = (error as Error).message
}
check('an undefined identity fails without falling back', message === "identity missing isn't defined", message)

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
