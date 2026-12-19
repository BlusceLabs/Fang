/**
 * History-reuse budgets for native image embeds.
 *
 * A native image read bakes the image into conversation history, where it is
 * re-sent on every later API call. `visionMaxCallsPerImage` (settings) bounds
 * how often the same image may be embedded per session. Delegated subagents
 * run unattended and cannot be steered mid-loop, so they get a small cap by
 * default; the main agent stays unlimited unless configured.
 *
 * Identity is the resolved path: reading `./a.png`, `a.png` and `C:\x\a.png`
 * is one image.
 */
import { resolve } from 'path'
import { getSessionId } from '../../bootstrap/state.js'
import { isSubagentContext, getAgentContext } from '../../utils/agentContext.js'
import { getInitialSettings } from '../../utils/settings/settings.js'

/** Per-image embed cap for subagents when nothing is configured. */
export const SUBAGENT_REPEAT_CAP = 3
const MAX_KEYS = 4096

// (session, image) -> embeds, insertion-ordered so the oldest evicts first.
const repeatCounts = new Map<string, number>()

function resolveRepeatCap(): number {
  const configured = (
    getInitialSettings() as { visionMaxCallsPerImage?: number }
  ).visionMaxCallsPerImage
  if (typeof configured === 'number' && Number.isFinite(configured)) {
    return Math.max(Math.trunc(configured), 0)
  }
  return isSubagentContext(getAgentContext()) ? SUBAGENT_REPEAT_CAP : 0
}

function countKey(imagePath: string): string {
  return `${getSessionId()}\0${resolve(imagePath)}`
}

function record(key: string): void {
  repeatCounts.set(key, (repeatCounts.get(key) ?? 0) + 1)
  // Bound long-lived memory: evict the oldest (session, image) entries.
  while (repeatCounts.size > MAX_KEYS) {
    const oldest = repeatCounts.keys().next().value
    if (oldest === undefined) break
    repeatCounts.delete(oldest)
  }
}

/**
 * Reserve one embed of `imagePath` for this session. Returns a refusal message
 * when the cap is already spent, else null. The check and the count are one
 * synchronous step, so concurrent reads of one image cannot all pass. Call
 * {@link releaseEmbed} when the embed then fails.
 */
export function repeatRefusal(imagePath: string): string | null {
  const cap = resolveRepeatCap()
  if (cap <= 0) return null
  const key = countKey(imagePath)
  const count = repeatCounts.get(key) ?? 0
  if (count < cap) {
    record(key)
    return null
  }
  return (
    `Read refused: this image has already been loaded into context ${count} time(s) in this ` +
    'session, and every native load re-sends the full image on each later API call. Answer ' +
    'from what you can already see, or ask the user. ' +
    `(visionMaxCallsPerImage = ${cap}; 0 = unlimited)`
  )
}

/** Count one successful embed on an uncapped path. */
export function recordEmbed(imagePath: string): void {
  record(countKey(imagePath))
}

/** Give back a slot reserved by {@link repeatRefusal} when the embed did not happen. */
export function releaseEmbed(imagePath: string): void {
  const key = countKey(imagePath)
  const count = repeatCounts.get(key) ?? 0
  if (count <= 1) {
    repeatCounts.delete(key)
  } else {
    repeatCounts.set(key, count - 1)
  }
}

/** Clear every count (tests). */
export function resetEmbedBudget(): void {
  repeatCounts.clear()
}
