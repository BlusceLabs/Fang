/**
 * Assistant mode (KAIROS).
 *
 * Assistant mode turns the session into a persistent assistant: a custom
 * system prompt, brief view, scheduled check-in skills and an in-process
 * team leader that agents can join. It is activated by the `--assistant`
 * flag (daemon/Agent SDK mode), by `.claude/settings.json`'s `assistant: true`
 * or at runtime by the assistant chat viewer.
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import { getKairosActive } from '../bootstrap/state.js'
import type { AppState } from '../state/AppState.js'
import { logForDebugging } from '../utils/debug.js'
import { getClaudeConfigHomeDir } from '../utils/envUtils.js'
import { getSettings_DEPRECATED } from '../utils/settings/settings.js'
import { getTeamFilePath, readTeamFile } from '../utils/swarm/teamHelpers.js'
import { setLeaderTeamName } from '../utils/tasks.js'

/** Team the assistant leads when none is configured. */
const DEFAULT_ASSISTANT_TEAM_NAME = 'assistant'

const DEFAULT_ASSISTANT_ADDENDUM = `# Assistant mode

You are running as a persistent assistant. Keep responses brief and act on
the user's behalf without waiting for step-by-step instructions. Scheduled
check-ins may arrive as tick prompts; use them to make progress on open work
or to go back to sleep.`

let forced = false

/** Force assistant mode on. Called for `--assistant` before mode checks. */
export function markAssistantForced(): void {
  forced = true
}

/** Whether assistant mode was forced by a flag this process. */
export function isAssistantForced(): boolean {
  return forced
}

/** Where assistant mode was activated from (analytics), if at all. */
export function getAssistantActivationPath(): string | undefined {
  if (forced) return 'flag'
  if (getKairosActive()) return 'runtime'
  if (getSettings_DEPRECATED()?.assistant === true) return 'settings'
  return undefined
}

/** Whether this process should run in assistant mode. */
export function isAssistantMode(): boolean {
  return (
    forced || getKairosActive() || getSettings_DEPRECATED()?.assistant === true
  )
}

/**
 * Build the team context for the assistant leader so `Agent(name: â€¦)` can
 * spawn in-process teammates without TeamCreate.
 */
export async function initializeAssistantTeam(): Promise<
  AppState['teamContext'] | undefined
> {
  if (!isAssistantMode()) return undefined

  const teamName =
    process.env.FANG_ASSISTANT_TEAM ?? DEFAULT_ASSISTANT_TEAM_NAME
  const teamFile = readTeamFile(teamName)
  if (!teamFile) {
    logForDebugging(
      `[assistant] no team file for '${teamName}', skipping team init`,
    )
    return undefined
  }

  setLeaderTeamName(teamName)
  logForDebugging(`[assistant] initialized team '${teamName}'`)

  return {
    teamName,
    teamFilePath: getTeamFilePath(teamName),
    leadAgentId: teamFile.leadAgentId,
    selfAgentId: teamFile.leadAgentId,
    selfAgentName: 'team-lead',
    isLeader: true,
    teammates: {},
  }
}

/**
 * Extra system prompt text for assistant mode: the assistant agent
 * definition when installed, else a short default.
 */
export function getAssistantSystemPromptAddendum(): string {
  const candidates = [
    join(process.cwd(), '.fang', 'agents', 'assistant.md'),
    join(getClaudeConfigHomeDir(), 'assistant', 'assistant.md'),
  ]
  for (const candidate of candidates) {
    try {
      const content = readFileSync(candidate, 'utf8').trim()
      if (content) return content
    } catch {
      // not installed there
    }
  }
  return DEFAULT_ASSISTANT_ADDENDUM
}
