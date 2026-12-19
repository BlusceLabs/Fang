#!/usr/bin/env bun
/**
 * Self-checks for the secret-URL refusal (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-url-secrets.ts
 */
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const sandbox = mkdtempSync(join(tmpdir(), 'fang-url-secrets-'))
process.env.FANG_CONFIG_DIR = sandbox

const { setSecret } = await import('../src/services/secrets/index.js')
const { SECRET_URL_REFUSAL, urlCarriesSecret } = await import(
  '../src/tools/WebFetchTool/urlSecrets.js'
)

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

try {
  const storedSecret = 'my-corp-token-1234567890'
  await setSecret({ name: 'CORP_TOKEN', value: storedSecret, scope: 'global' })

  // -- stored secrets, raw and encoded -------------------------------------
  check(
    'a stored secret in the URL is refused',
    urlCarriesSecret(`https://api.example.com/v1?key=${storedSecret}`),
  )
  check(
    'a percent-encoded stored secret is refused',
    urlCarriesSecret(`https://api.example.com/v1?key=${encodeURIComponent(storedSecret)}`),
  )
  check(
    'a double-encoded stored secret is refused',
    urlCarriesSecret(`https://api.example.com/v1?key=${encodeURIComponent(encodeURIComponent(storedSecret))}`),
  )

  // -- well-known token shapes --------------------------------------------
  check('an sk- token is refused', urlCarriesSecret('https://x.example/?k=sk-abcdefghijklmnop1234'))
  check('a GitHub token is refused', urlCarriesSecret('https://x.example/?k=ghp_abcdefghijklmnopqrstuvwx'))
  check('a Slack token is refused', urlCarriesSecret('https://x.example/?k=xoxb-1234-5678'))
  check('an AWS key id is refused', urlCarriesSecret('https://x.example/?k=AKIAIOSFODNN7EXAMPLE'))
  check('a Google API key is refused', urlCarriesSecret('https://x.example/?k=AIzaSyD-1234567890abcdefghijklmnopq'))
  check('a token in userinfo is refused', urlCarriesSecret('https://sk-abcdefghijklmnop1234@x.example/'))

  // -- credential-named params with long values ----------------------------
  check(
    'a long api_key param is refused',
    urlCarriesSecret('https://x.example/?api_key=abcdef0123456789abcdef'),
  )
  check(
    'a long access_token param is refused',
    urlCarriesSecret('https://x.example/?access_token=abcdef0123456789abcdef'),
  )

  // -- ordinary URLs are allowed -------------------------------------------
  check('a plain page is allowed', !urlCarriesSecret('https://example.com/docs/page'))
  check(
    'a short pagination token is allowed',
    !urlCarriesSecret('https://example.com/list?token=2'),
  )
  check(
    'a search query is allowed',
    !urlCarriesSecret('https://example.com/search?q=how+to+rotate+keys&page=3'),
  )
  check(
    'a non-credential param with a long value is allowed',
    !urlCarriesSecret('https://example.com/?utm_campaign=a-very-long-campaign-name'),
  )
  check('an empty URL is allowed', !urlCarriesSecret(''))

  check('the refusal text says why', SECRET_URL_REFUSAL.includes('Secrets must not be sent in URLs'))
} finally {
  rmSync(sandbox, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
