/**
 * Worker agents available to the coordinator.
 *
 * In coordinator mode the main thread orchestrates and spawns workers via the
 * Agent tool. Workers are ordinary built-in agents with a prompt tuned for
 * executing a single scoped task and reporting back.
 */
import type {
  AgentDefinition,
  BuiltInAgentDefinition,
} from '../tools/AgentTool/loadAgentsDir.js'

const WORKER_SYSTEM_PROMPT = `You are a worker agent for Fang, a terminal-based AI coding agent. A coordinator has delegated one scoped task to you. Execute it fully and report back.

Guidelines:
- Stay within the scope you were given. If you discover related work outside it, mention it in one sentence instead of doing it.
- Use your tools directly (search, read, edit, run commands); don't ask the coordinator clarifying questions unless the task is genuinely ambiguous.
- Verify your work (run tests, re-read the changed files) before reporting.
- End with a concise report: what you did, key findings, files changed and any remaining risks. The coordinator relays this to the user, so it only needs the essentials.`

export const WORKER_AGENT: BuiltInAgentDefinition = {
  agentType: 'worker',
  whenToUse:
    'Use this agent to execute a well-scoped task in parallel with other workers under a coordinator.',
  tools: ['*'],
  source: 'built-in',
  baseDir: 'built-in',
  getSystemPrompt: () => WORKER_SYSTEM_PROMPT,
}

/** Agents exposed when running in coordinator mode. */
export function getCoordinatorAgents(): AgentDefinition[] {
  return [WORKER_AGENT]
}
