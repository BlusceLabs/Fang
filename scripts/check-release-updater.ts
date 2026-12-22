#!/usr/bin/env bun
/**
 * Self-checks for the GitHub release updater (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Covers the pure target/URL/checksum parsing plus the guard that keeps a
 * source run from ever reaching the network. Live lookups are deliberately
 * not exercised: `bun run check` runs this offline.
 *
 * Run: bun scripts/check-release-updater.ts
 */
Object.assign(globalThis, { MACRO: { VERSION: 'test' } })

const {
  getReleaseAssetName,
  parseChecksumForAsset,
  parseFeedRelease,
  parseFeedReleases,
  parseReleaseTag,
  resolveReleaseTarget,
  updateReleaseInstall,
} = await import('../src/utils/releaseUpdater.js')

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

// --- targets: what the installers and the release pipeline agree on ---------
check(
  'linux x64 target',
  resolveReleaseTarget({ os: 'linux', arch: 'x64' }) === 'linux-x64',
)
check(
  'darwin arm64 target',
  resolveReleaseTarget({ os: 'darwin', arch: 'arm64' }) === 'darwin-arm64',
)
check(
  'windows x64 target',
  resolveReleaseTarget({ os: 'windows', arch: 'x64' }) === 'windows-x64',
)
check(
  'musl appends a suffix on linux',
  resolveReleaseTarget({ os: 'linux', arch: 'x64', isMusl: true }) ===
    'linux-x64-musl',
)
check(
  'musl is ignored on platforms that have no musl build',
  resolveReleaseTarget({ os: 'darwin', arch: 'x64', isMusl: true }) ===
    'darwin-x64',
)

// --- asset names: the archive extension follows the OS, as in install.sh ----
check(
  'linux archives are tar.gz',
  getReleaseAssetName('linux-x64') === 'fang-linux-x64.tar.gz',
)
check(
  'darwin archives are zip',
  getReleaseAssetName('darwin-arm64') === 'fang-darwin-arm64.zip',
)
check(
  'windows archives are zip',
  getReleaseAssetName('windows-x64') === 'fang-windows-x64.zip',
)
check(
  'a musl target keeps its suffix in the asset name',
  getReleaseAssetName('linux-x64-musl') === 'fang-linux-x64-musl.tar.gz',
)

// --- version lookups --------------------------------------------------------
const redirect =
  'https://github.com/BlusceLabs/Fang/releases/tag/v0.0.51'
check(
  'reads the version out of a /releases/latest redirect',
  parseReleaseTag(redirect)?.version === '0.0.51' &&
    parseReleaseTag(redirect)?.tag === 'v0.0.51',
)
check(
  'a tag without the v prefix keeps its version',
  parseReleaseTag('https://example.com/r/releases/tag/1.2.3')?.version ===
    '1.2.3',
)
check(
  'a URL that is not a release page yields nothing',
  parseReleaseTag('https://github.com/BlusceLabs/Fang/releases') === null,
)

// A trimmed copy of the real releases Atom feed: newest entry first, with a
// prerelease behind it. The `latest` channel reads this, `stable` reads the
// /releases/latest redirect above.
const FEED = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Release notes from Fang</title>
  <updated>2026-12-20T07:21:35Z</updated>
  <entry>
    <updated>2026-12-20T07:37:16Z</updated>
    <link rel="alternate" type="text/html" href="https://github.com/BlusceLabs/Fang/releases/tag/v0.0.51"/>
    <title>Fang v0.0.51</title>
  </entry>
  <entry>
    <updated>2026-12-18T11:51:50Z</updated>
    <link rel="alternate" type="text/html" href="https://github.com/BlusceLabs/Fang/releases/tag/v0.0.50"/>
    <title>Fang v0.0.50 (pre-release)</title>
  </entry>
</feed>`
check('takes the newest entry from the feed', parseFeedRelease(FEED)?.version === '0.0.51')
check(
  'lists every entry from the feed in order',
  JSON.stringify(parseFeedReleases(FEED).map(r => r.version)) ===
    JSON.stringify(['0.0.51', '0.0.50']),
)
check('a feed with no entries yields nothing', parseFeedRelease('<feed></feed>') === null)
check('an empty feed lists nothing', parseFeedReleases('<feed></feed>').length === 0)

// --- checksums: the release pipeline writes `sha256sum` output --------------
const SUMS = [
  'e7134ef1f0abe19e617505b212f84684611d03b4abaf7aa235cb1a3633bb0575  fang-darwin-arm64.zip',
  '4a30c42660512f6644a826f30acecf072f8f37f9d4f14a680dbc0eda9454093f  fang-linux-x64.tar.gz',
  '66f9b2f4335dbe99448c339a785e4b9a911dd2e1938a3414b1a9e96c240105ce  fang-windows-x64.zip',
].join('\n')
check(
  'finds the line for the asset being installed',
  parseChecksumForAsset(SUMS, 'fang-windows-x64.zip') ===
    '66f9b2f4335dbe99448c339a785e4b9a911dd2e1938a3414b1a9e96c240105ce',
)
check(
  'reads a sums file with CRLF line endings',
  parseChecksumForAsset(SUMS.replaceAll('\n', '\r\n'), 'fang-linux-x64.tar.gz') ===
    '4a30c42660512f6644a826f30acecf072f8f37f9d4f14a680dbc0eda9454093f',
)
check(
  'refuses an asset the release did not publish',
  parseChecksumForAsset(SUMS, 'fang-linux-x64-baseline.tar.gz') === null,
)
check(
  'refuses a hash that is not a sha256',
  parseChecksumForAsset('deadbeef  fang-windows-x64.zip', 'fang-windows-x64.zip') === null,
)
check(
  'normalises an uppercase hash',
  parseChecksumForAsset(
    `${'A'.repeat(64)}  fang-windows-x64.zip`,
    'fang-windows-x64.zip',
  ) === 'a'.repeat(64),
)

// --- the guard --------------------------------------------------------------
// A source run execs bun and an npm run execs node; replacing either would
// clobber the runtime instead of Fang. Stub fetch so a regression that drops
// the guard fails loudly without touching the network.
const originalFetch = globalThis.fetch
let fetchCalls = 0
globalThis.fetch = (() => {
  fetchCalls++
  return Promise.reject(new Error('network is disabled in checks'))
}) as typeof globalThis.fetch
try {
  const result = await updateReleaseInstall('latest')
  check(
    'a source run never reaches the network',
    fetchCalls === 0 && result.latestVersion === null && !result.wasUpdated,
    `fetch calls: ${fetchCalls}`,
  )
} finally {
  globalThis.fetch = originalFetch
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) {
  process.exit(1)
}
