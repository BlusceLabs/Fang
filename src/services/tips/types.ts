/**
 * Types for the spinner tips system.
 */
import type { FileStateCache } from '../../utils/fileStateCache.js'
import type { ThemeName } from '../../utils/theme.js'

/** Context made available to tip relevance checks and content builders. */
export type TipContext = {
  /** Active UI theme name (for tips that colorize their content). */
  theme: ThemeName
  /** Files read so far this session (for file-type-aware tips). */
  readFileState?: FileStateCache
  /** Bash commands run so far this session (for CLI-aware tips). */
  bashTools?: Set<string>
}

/** A single spinner tip. */
export type Tip = {
  id: string
  /** Builds the tip text. May use the theme to colorize parts. */
  content: (context: TipContext) => Promise<string>
  /** Number of sessions before this tip may be shown again. */
  cooldownSessions: number
  /** Whether the tip applies right now. */
  isRelevant: (context?: TipContext) => Promise<boolean>
}
