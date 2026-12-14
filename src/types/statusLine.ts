/**
 * JSON input passed to the user's statusLine command via stdin.
 */
import type { VimMode } from './textInputTypes.js'

/** Context-window usage summary included in the status line input. */
export type StatusLineContextWindow = {
  /** Total input tokens used in this session (cumulative). */
  total_input_tokens: number
  /** Total output tokens used in this session (cumulative). */
  total_output_tokens: number
  /** Context window size for the current model. */
  context_window_size: number
  /** Token usage from the last API call, or null if no messages yet. */
  current_usage: {
    input_tokens: number
    output_tokens: number
    cache_creation_input_tokens: number
    cache_read_input_tokens: number
  } | null
  /** Percentage of the context window used (0-100), null if unknown. */
  used_percentage: number | null
  /** Percentage of the context window remaining (0-100), null if unknown. */
  remaining_percentage: number | null
}

/** Subscription rate-limit usage included in the status line input. */
export type StatusLineRateLimits = {
  five_hour?: {
    used_percentage: number
    /** Unix epoch seconds when this window resets. */
    resets_at: number
  }
  seven_day?: {
    used_percentage: number
    /** Unix epoch seconds when this window resets. */
    resets_at: number
  }
}

/** Cost and duration summary included in the status line input. */
export type StatusLineCost = {
  total_cost_usd: number
  total_duration_ms: number
  total_api_duration_ms: number
  total_lines_added: number
  total_lines_removed: number
}

/** Everything passed to the statusLine command as JSON. */
export type StatusLineCommandInput = {
  session_id: string
  /** Human-readable session name set via /rename. */
  session_name?: string
  transcript_path: string
  cwd: string
  permission_mode?: string
  agent_id?: string
  agent_type?: string
  model: {
    id: string
    display_name: string
  }
  workspace: {
    current_dir: string
    project_dir: string
    added_dirs: string[]
  }
  version: string
  output_style: {
    name: string
  }
  cost: StatusLineCost
  context_window: StatusLineContextWindow
  exceeds_200k_tokens: boolean
  rate_limits?: StatusLineRateLimits
  vim?: {
    mode: VimMode
  }
  agent?: {
    name: string
    type?: string
  }
  remote?: {
    session_id: string
  }
  worktree?: {
    name: string
    path: string
    branch?: string
    original_cwd: string
    original_branch?: string
  }
}
