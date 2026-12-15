/**
 * Session state for remote (canonical) skills discovered during a session.
 * Canonical skills are addressed as `_canonical_<slug>`.
 */
import { logForDebugging } from '../../utils/debug.js'

/** Prefix that marks a canonical remote skill name. */
const CANONICAL_PREFIX = '_canonical_'

/** Metadata for a discovered remote skill. */
export type RemoteSkillMeta = {
  slug: string
  name: string
  description: string
  /** Location of the skill bundle (gs://, s3://, http(s)://). */
  url: string
}

const discovered = new Map<string, RemoteSkillMeta>()

/**
 * If `name` is a canonical remote skill name, return its slug; else null.
 */
export function stripCanonicalPrefix(name: string): string | null {
  return name.startsWith(CANONICAL_PREFIX)
    ? name.slice(CANONICAL_PREFIX.length)
    : null
}

/** Build the canonical command name for a remote skill slug. */
export function toCanonicalName(slug: string): string {
  return `${CANONICAL_PREFIX}${slug}`
}

/** Register a discovered remote skill (later registrations win). */
export function addDiscoveredRemoteSkill(meta: RemoteSkillMeta): void {
  discovered.set(meta.slug, meta)
  logForDebugging(`[remote-skills] discovered ${meta.slug}`)
}

/** Look up a discovered remote skill. */
export function getDiscoveredRemoteSkill(
  slug: string,
): RemoteSkillMeta | undefined {
  return discovered.get(slug)
}

/** All discovered remote skills, in registration order. */
export function getDiscoveredRemoteSkills(): RemoteSkillMeta[] {
  return [...discovered.values()]
}

/** Forget all discovered remote skills (session reset). */
export function clearDiscoveredRemoteSkills(): void {
  discovered.clear()
}
