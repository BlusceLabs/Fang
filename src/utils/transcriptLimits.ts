/**
 * Transcript size limits callers pass to the resume and export verbs.
 *
 * Configured under `sessions` in Fang's settings (`.fang/settings.json`):
 *
 *   { "sessions": { "maxResumeMessages": 5000, "maxExportMessages": 20000 } }
 *
 * A value of 0 disables the limit. An unreadable config means the default.
 */

import { getSettings_DEPRECATED } from './settings/settings.js'

/** resume/export guard default */
export const MAX_SAFE_MESSAGES = 20_000

function configuredTranscriptLimit(key: string, fallback = MAX_SAFE_MESSAGES): number {
  try {
    const sessions = (getSettings_DEPRECATED() as { sessions?: Record<string, unknown> })
      ?.sessions
    const value = sessions?.[key]
    if (value === undefined || value === null) return fallback
    const limit = Number(value)
    return Number.isInteger(limit) && limit >= 0 ? limit : fallback
  } catch {
    // An unreadable config means the default limit.
    return fallback
  }
}

/** Message limit applied when resuming a session. */
export function resolvedMaxResumeMessages(): number {
  return configuredTranscriptLimit('maxResumeMessages')
}

/** Message limit applied when exporting a session. */
export function resolvedMaxExportMessages(): number {
  return configuredTranscriptLimit('maxExportMessages')
}

/** Apply a limit to a list: 0 disables it, otherwise keep the most recent. */
export function applyMessageLimit<T>(messages: T[], limit: number): {
  messages: T[]
  truncated: number
} {
  if (limit <= 0 || messages.length <= limit) {
    return { messages, truncated: 0 }
  }
  // Newest messages are the ones that matter for resume/export.
  return { messages: messages.slice(-limit), truncated: messages.length - limit }
}
