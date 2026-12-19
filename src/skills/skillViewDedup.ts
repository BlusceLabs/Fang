/**
 * Repeat-view dedup for skill content: per-session cache of (resolved skill
 * name, file path) -> digest of the result served.
 *
 * A repeat view whose result is byte-identical returns a short stub - the
 * earlier tool result already carries the content verbatim. Digests need no
 * file timestamps, so a same-size rewrite is never mistaken for "unchanged".
 * The cache must be cleared on context compression and on a committed prune,
 * because both replace the original content with a one-line marker.
 *
 * Each entry keeps the tool call that served it, so a view the model received
 * as anything but that whole result (a spill preview, a stub) is released by
 * that call; a notice appended after the whole result keeps it.
 *
 * Adapted from NousResearch/hermes-agent (tools/skills_tool_dedup.py).
 */

import { createHash } from 'crypto'

export const SKILL_VIEW_DEDUP_CAP = 200

export const SKILL_VIEW_DEDUP_MESSAGE =
  'Skill content unchanged since it was loaded earlier in this conversation - refer to the earlier skill view result; it is still current and complete. (Re-issued after context compression, this returns the full content again.)'

type Entry = { digest: string; toolCallId?: string; length: number }

export type SkillViewInput = {
  sessionId: string
  /** The skill name as resolved, not the requested alias. */
  name: string
  filePath?: string
  /** A view whose readiness may have changed must always be served in full. */
  setupNeeded?: boolean
  readinessStatus?: string
  /** The complete result about to be served. */
  result: string
  toolCallId?: string
}

export type SkillViewDedup = {
  /**
   * The "unchanged" stub when this session was already served exactly this
   * result for this skill file; otherwise undefined, after recording it.
   */
  dedup: (input: SkillViewInput) => string | undefined
  /** Forget the view `toolCallId` recorded unless `delivered` starts with that whole result. */
  release: (input: { sessionId: string; toolCallId: string; delivered: string }) => void
  /** Clear one session's entries, or all of them. */
  reset: (sessionId?: string) => void
}

function digest(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export function createSkillViewDedup(
  options: { cap?: number } = {},
): SkillViewDedup {
  const cap = options.cap ?? SKILL_VIEW_DEDUP_CAP
  const sessions = new Map<string, Map<string, Entry>>()

  const keyFor = (name: string, filePath: string | undefined): string =>
    `${name}\u0000${filePath ?? ''}`

  return {
    dedup(input) {
      // Readiness depends on config/environment that changes without the file
      // changing: the model must always see the refreshed status.
      if (!input.sessionId || input.setupNeeded || input.readinessStatus === 'setup_needed') {
        return undefined
      }
      const resolved = input.name
      const key = keyFor(resolved, input.filePath)
      const current = digest(input.result)
      let cache = sessions.get(input.sessionId)
      if (!cache) {
        cache = new Map()
        sessions.set(input.sessionId, cache)
      }
      const entry = cache.get(key)
      if (entry && entry.digest === current) {
        return JSON.stringify({
          success: true,
          status: 'unchanged',
          name: resolved,
          file: input.filePath || 'SKILL.md',
          dedup: true,
          content_returned: false,
          message: SKILL_VIEW_DEDUP_MESSAGE,
        })
      }
      // Re-insert at the end: FIFO eviction keeps the recently served.
      cache.delete(key)
      cache.set(key, {
        digest: current,
        ...(input.toolCallId !== undefined && { toolCallId: input.toolCallId }),
        length: input.result.length,
      })
      while (cache.size > cap) {
        const oldest = cache.keys().next().value
        if (oldest === undefined) break
        cache.delete(oldest)
      }
      return undefined
    },

    release({ sessionId, toolCallId, delivered }) {
      if (!toolCallId) return
      const cache = sessions.get(sessionId)
      if (!cache) return
      for (const [key, entry] of cache) {
        if (entry.toolCallId !== toolCallId) continue
        if (digest(delivered.slice(0, entry.length)) !== entry.digest) {
          cache.delete(key)
        }
        return
      }
    },

    reset(sessionId) {
      if (sessionId === undefined) sessions.clear()
      else sessions.delete(sessionId)
    },
  }
}

// One process-wide registry: the skill paths and the compaction cleanup are
// different modules that must agree on the same cache.
let shared: SkillViewDedup | undefined

export function sharedSkillViewDedup(): SkillViewDedup {
  shared ??= createSkillViewDedup()
  return shared
}

/** Clear the shared registry after compaction (the earlier content may be gone). */
export function resetSharedSkillViewDedup(): void {
  shared?.reset()
}
