/**
 * Discovery of remote "assistant" sessions the user can attach to.
 */
import { logForDebugging } from '../utils/debug.js'
import { fetchCodeSessionsFromSessionsAPI } from '../utils/teleport/api.js'

/**
 * A discovered remote "assistant" session that the user can attach to.
 * Rendered by AssistantSessionChooser.
 */
export type AssistantSession = {
  /** Unique session identifier. */
  id: string
  /** Human-readable session title, when the server provides one. */
  title?: string
  /** ISO timestamp of the last activity in the session. */
  updatedAt?: string
}

/** Session statuses that can no longer be attached to. */
const UNATTACHABLE_STATUSES = new Set(['archived', 'cancelled', 'rejected'])

/**
 * List remote sessions that a viewer client can attach to.
 *
 * Uses the Sessions API (the same one `claude --teleport` uses) and drops
 * sessions that have reached a terminal state.
 */
export async function discoverAssistantSessions(): Promise<AssistantSession[]> {
  const sessions = await fetchCodeSessionsFromSessionsAPI()
  const attachable = sessions
    .filter(session => !UNATTACHABLE_STATUSES.has(session.status))
    .map(session => ({
      id: session.id,
      title: session.title || undefined,
      updatedAt: session.updated_at,
    }))
  logForDebugging(
    `[assistant] discovered ${attachable.length} attachable session(s) of ${sessions.length}`,
  )
  return attachable
}
