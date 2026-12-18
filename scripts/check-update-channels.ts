#!/usr/bin/env bun
/**
 * Self-checks for the update channel rules (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-update-channels.ts
 */
import semver from 'semver'
import {
  allowedChannels,
  callerVersion,
  isValidUpdateIdentifier,
  isValidUpdateVersion,
  parseUpdateUserAgent,
  releaseVersion,
  resolveChannel,
  rolloutCutoff,
  rolloutPosition,
  validGitHubClaims,
} from '../src/services/selfUpdate/channels.js'

let failures = 0
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

// --- channel names ----------------------------------------------------------
check('next is beta', resolveChannel('next') === 'beta')
check('other channels are unchanged', resolveChannel('dev') === 'dev' && resolveChannel('latest') === 'latest')

// --- version normalization --------------------------------------------------
check('a dev preview build is numeric', releaseVersion('0.0.0-dev-18952') === '0.0.0-dev.18952')
check('a next preview build lands in beta', releaseVersion('0.0.0-next-123') === '0.0.0-beta.123')
check('a stable version is unchanged', releaseVersion('2.5.1') === '2.5.1')
check('a leading v is accepted', releaseVersion('v1.2.3') === '1.2.3')
check('garbage has no release version', releaseVersion('not-a-version') === null)
check(
  'preview build numbers compare numerically',
  semver.lt(releaseVersion('0.0.0-dev-2')!, releaseVersion('0.0.0-dev-10')!),
)

// --- publish authorization --------------------------------------------------
check('a dev push ships dev only', JSON.stringify(allowedChannels({ ref: 'refs/heads/dev', event_name: 'push' })) === JSON.stringify(['dev']))
check(
  'a dev dispatch may ship latest',
  JSON.stringify(allowedChannels({ ref: 'refs/heads/dev', event_name: 'workflow_dispatch' })) === JSON.stringify(['dev', 'latest']),
)
check('beta always ships beta', JSON.stringify(allowedChannels({ ref: 'refs/heads/beta', event_name: 'push' })) === JSON.stringify(['beta']))
check('other refs publish nothing', allowedChannels({ ref: 'refs/heads/v2', event_name: 'push' }).length === 0)

// --- rollout ----------------------------------------------------------------
const position = rolloutPosition('latest', '203.0.113.7')
check('a caller has a position', position !== undefined && position > 0 && position <= 1)
check('the same caller keeps its position', rolloutPosition('latest', '203.0.113.7') === position)
check('another caller gets another position', rolloutPosition('latest', '203.0.113.8') !== position)
check('another channel hashes differently', rolloutPosition('dev', '203.0.113.7') !== position)
check('no IP has no position', rolloutPosition('latest', undefined) === undefined)

const now = 10_000_000
const hour = 3_600_000
check('no IP waits for the full rollout', rolloutCutoff(now, hour, undefined) === now - hour)
check('position 1 waits for the full rollout', rolloutCutoff(now, hour, 1) === now - hour)
check('a mid position gets half the rollout', rolloutCutoff(now, hour, 0.5) === now - hour / 2)
check('no rollout means everything is available', rolloutCutoff(now, 0, 0.1) === now)

// --- user agent -------------------------------------------------------------
const structured = parseUpdateUserAgent('fang/dev/0.0.0-dev-18952/cli')
check('a structured agent names its channel', structured.source === 'dev' && structured.current === '0.0.0-dev-18952')
check('a plain agent names a version', parseUpdateUserAgent('fang/2.5.1').current === '2.5.1')
check('another product is ignored', Object.keys(parseUpdateUserAgent('curl/8.0')).length === 0)
check('a missing agent is empty', Object.keys(parseUpdateUserAgent(undefined)).length === 0)

check('a matching channel trusts the version', callerVersion('2.0.0', 'dev', 'dev') === '2.0.0')
check('a mismatched channel drops the version', callerVersion('2.0.0', 'beta', 'dev') === undefined)
check('no channel still reports the version', callerVersion('2.0.0', undefined, 'dev') === '2.0.0')
check('next counts as beta for trust', callerVersion('2.0.0', 'next', 'beta') === '2.0.0')

// --- validation -------------------------------------------------------------
check('a normal identifier is valid', isValidUpdateIdentifier('a.b_c-1'))
check('an identifier with a space is invalid', !isValidUpdateIdentifier('has space'))
check('a long identifier is invalid', !isValidUpdateIdentifier('x'.repeat(65)))
check('a version is valid', isValidUpdateVersion('0.0.0-dev-1'))
check('a version with a space is invalid', !isValidUpdateVersion('1.0.0 beta'))

// --- GitHub claims ----------------------------------------------------------
const expected = {
  repository: 'BlusceLabs/Fang',
  repositoryId: '123',
  ownerId: '456',
  workflowPath: '.github/workflows/release.yml',
}
const claims = (): Record<string, unknown> => ({
  repository: 'BlusceLabs/Fang',
  repository_id: '123',
  repository_owner_id: '456',
  workflow_ref: 'BlusceLabs/Fang/.github/workflows/release.yml@refs/heads/dev',
  ref: 'refs/heads/dev',
  event_name: 'workflow_dispatch',
  environment: 'release',
  sha: '0'.repeat(40),
  run_id: '1',
  run_attempt: '1',
  actor: 'ashessalty',
})
check('a valid publish identity is accepted', validGitHubClaims(claims(), expected))
for (const [label, mutate] of [
  ['another repository', (c: Record<string, unknown>) => (c.repository = 'evil/fang')],
  ['another repository id', (c: Record<string, unknown>) => (c.repository_id = '999')],
  ['another owner id', (c: Record<string, unknown>) => (c.repository_owner_id = '999')],
  ['another workflow', (c: Record<string, unknown>) => (c.workflow_ref = 'BlusceLabs/Fang/.github/workflows/evil.yml@refs/heads/dev')],
  ['a mismatched ref', (c: Record<string, unknown>) => (c.ref = 'refs/heads/main')],
  ['a build job without the environment', (c: Record<string, unknown>) => (c.environment = '')],
  ['a missing sha', (c: Record<string, unknown>) => delete c.sha],
] as const) {
  const bad = claims()
  mutate(bad)
  check(`rejects ${label}`, !validGitHubClaims(bad, expected))
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
