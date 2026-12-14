/**
 * Git trailer lines appended to PR bodies so attribution survives a
 * squash-merge. Kept in its own module (behind a dynamic import) because it
 * contains strings that must be tree-shaken from external builds.
 */
import type {
  AttributionData,
  AttributionState,
} from './commitAttribution.js'

/**
 * Build the trailer lines for a PR body.
 *
 * @param data attribution computed for the staged change
 * @param state current attribution state (surface, prompt counts, ...)
 */
export function buildPRTrailers(
  data: AttributionData,
  state: AttributionState,
): string[] {
  const trailers: string[] = []

  const percent = Math.round(data.summary.claudePercent)
  trailers.push(`Claude-Attribution: ${percent}% of this change`)

  const surfaces = data.summary.surfaces.length
    ? data.summary.surfaces
    : [state.surface]
  trailers.push(`Claude-Surface: ${surfaces.join(', ')}`)

  if (data.sessions.length > 0) {
    trailers.push(`Claude-Sessions: ${data.sessions.join(', ')}`)
  }

  const models = Object.keys(data.surfaceBreakdown)
  if (models.length > 0) {
    trailers.push(`Claude-Models: ${models.join(', ')}`)
  }

  const prompts = state.promptCount - state.promptCountAtLastCommit
  trailers.push(`Claude-Prompts: ${Math.max(0, prompts)}`)

  return trailers
}

/** Format the trailers as a single commit-message block. */
export function formatAttributionTrailer(
  data: AttributionData,
  state: AttributionState,
): string {
  return buildPRTrailers(data, state).join('\n')
}
