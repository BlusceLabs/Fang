/**
 * Input passed to a custom file-suggestion command via stdin.
 * Extends the base hook input with the partial path being completed.
 */
export type FileSuggestionCommandInput = {
  session_id: string
  transcript_path: string
  cwd: string
  permission_mode?: string
  agent_id?: string
  agent_type?: string
  /** The partial path typed by the user. */
  query: string
}
