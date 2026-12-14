/**
 * A discovered remote "assistant" session that the user can attach to.
 * Produced by session discovery and rendered by AssistantSessionChooser.
 */
export type AssistantSession = {
  /** Unique session identifier. */
  id: string
  /** Human-readable session title, when the server provides one. */
  title?: string
  /** Working directory the remote session is running in. */
  cwd?: string
  /** ISO timestamp of the last activity in the session. */
  updatedAt?: string
}
