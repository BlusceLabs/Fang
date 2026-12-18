/**
 * Update channel rules.
 *
 * Ported from the update service's client-side semantics: preview build
 * numbers normalize into semver, a publish may only target the channels its
 * ref and event allow, and a channel rollout gives every caller a
 * deterministic position so releases become available gradually.
 *
 * The service's D1 storage and admin surface are not part of this checkout;
 * these are the rules that decide what a caller sees.
 */

import { createHash } from 'crypto'
import semver from 'semver'

/** `next` is the historical name for the beta channel. */
export function resolveChannel(channel: string): string {
  return channel === 'next' ? 'beta' : channel
}

/**
 * Normalize a version so semver can compare it. Preview builds use a hyphen
 * before the run number (`0.0.0-dev-18952`), which semver reads as a
 * prerelease of `0.0.0-dev`; turn it into a numeric prerelease identifier so
 * build numbers compare numerically and historical `next` builds land in beta.
 * Returns null when the input isn't a version.
 */
export function releaseVersion(input: string): string | null {
  return semver.valid(
    input.replace(
      /^(v?0\.0\.0)-(next|beta|dev)-(\d+)(?=\.|$)/,
      (_, core: string, channel: string, build: string) =>
        `${core}-${resolveChannel(channel)}.${build}`,
    ),
  )
}

/**
 * Which channels a publish may target. Pushes to dev ship dev builds; only a
 * manual dispatch of a versioned release may ship to latest.
 */
export function allowedChannels(claims: {
  ref: string
  event_name: string
}): string[] {
  if (claims.ref === 'refs/heads/dev') {
    return claims.event_name === 'workflow_dispatch' ? ['dev', 'latest'] : ['dev']
  }
  if (claims.ref === 'refs/heads/beta') return ['beta']
  return []
}

/**
 * Deterministic rollout position of one caller in (0, 1].
 *
 * The same IP keeps its position across releases because it hashes only the
 * channel and IP. Undefined without an IP: that caller waits for the full
 * rollout.
 */
export function rolloutPosition(
  channel: string,
  ip: string | undefined,
): number | undefined {
  if (!ip) return undefined
  const digest = createHash('sha256').update(`${channel}:${ip}`).digest()
  return (digest.readUInt32BE(0) + 1) / 2 ** 32
}

/**
 * Releases published before this time are fully rolled out for this caller.
 * With no position (no IP) the whole duration must pass.
 */
export function rolloutCutoff(
  now: number,
  durationMs: number,
  position: number | undefined,
): number {
  return now - durationMs * (position ?? 1)
}

/**
 * Parse the update client's User-Agent:
 *   fang/<channel>/<version>/cli   or   fang/<version>
 */
export function parseUpdateUserAgent(userAgent: string | null | undefined): {
  source?: string
  current?: string
} {
  const agent = userAgent?.match(/^fang\/(?:([^/]+)\/([^/]+)\/cli|(.*))$/)
  const source = agent?.[1]
  const current = agent?.[2] ?? agent?.[3]
  return {
    ...(source !== undefined && { source }),
    ...(current !== undefined && { current }),
  }
}

/**
 * A caller's version is only trusted for the channel it claims: a version
 * reported from another channel's build is ignored, so it can't be used to
 * skip rollout.
 */
export function callerVersion(
  current: string | undefined,
  source: string | undefined,
  channel: string,
): string | undefined {
  if (source === undefined || resolveChannel(source) === channel) return current
  return undefined
}

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------

export const UPDATE_IDENTIFIER = /^[a-zA-Z0-9._-]{1,64}$/
export const UPDATE_VERSION = /^[a-zA-Z0-9.+_-]{1,128}$/

export function isValidUpdateIdentifier(input: unknown): input is string {
  return typeof input === 'string' && UPDATE_IDENTIFIER.test(input)
}

export function isValidUpdateVersion(input: unknown): input is string {
  return typeof input === 'string' && UPDATE_VERSION.test(input)
}

export type GitHubPublishClaims = {
  repository: string
  repository_id: string
  repository_owner_id: string
  workflow_ref: string
  ref: string
  event_name: string
  environment: string
  sha: string
  run_id: string
  run_attempt: string
  actor: string
}

/**
 * Whether GitHub OIDC claims come from this repository's release workflow.
 *
 * The numeric IDs, not just the names, pin the repository: a renamed or
 * transferred repository keeps its ID, so a lookalike name can't publish.
 * The release environment is set only on publish jobs, which never execute
 * repository code.
 */
export function validGitHubClaims(
  claims: Record<string, unknown>,
  expected: {
    repository: string
    repositoryId: string
    ownerId: string
    /** e.g. ".github/workflows/release.yml" */
    workflowPath: string
  },
): claims is Record<string, unknown> & GitHubPublishClaims {
  if (claims.repository !== expected.repository) return false
  if (claims.repository_id !== expected.repositoryId) return false
  if (claims.repository_owner_id !== expected.ownerId) return false
  if (typeof claims.workflow_ref !== 'string' || typeof claims.ref !== 'string') {
    return false
  }
  if (
    claims.workflow_ref !==
    `${expected.repository}/${expected.workflowPath}@${claims.ref}`
  ) {
    return false
  }
  if (claims.environment !== 'release') return false
  if (typeof claims.event_name !== 'string') return false
  return [claims.sha, claims.run_id, claims.run_attempt, claims.actor].every(
    value => typeof value === 'string',
  )
}
