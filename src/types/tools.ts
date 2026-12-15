/**
 * Tool progress payloads. Centralized here to break import cycles between
 * tools, Tool.ts and the UI components.
 */
import type { TaskType } from '../Task.js'
import type { AgentId } from './ids.js'
import type {
  AssistantMessage,
  NormalizedUserMessage,
} from './message.js'

/** Common shape of shell command progress (bash / powershell). */
export type ShellProgress = {
  /** Tail of the command output (ANSI included). */
  output: string
  /** Complete output captured so far. */
  fullOutput: string
  /** Seconds elapsed since the command started. */
  elapsedTimeSeconds: number
  /** Total number of output lines. */
  totalLines?: number
  /** Total number of output bytes. */
  totalBytes?: number
  /** Configured command timeout, if any. */
  timeoutMs?: number
  /** Background task id, when the command runs as a task. */
  taskId?: string
}

/** Progress of a Bash tool call. */
export type BashProgress = ShellProgress & {
  type: 'bash_progress'
}

/** Progress of a PowerShell tool call. */
export type PowerShellProgress = ShellProgress & {
  type: 'powershell_progress'
}

/** Progress of an agent (subagent) tool call. */
export type AgentToolProgress = {
  type: 'agent_progress'
  /** Latest message produced by the subagent. */
  message: AssistantMessage | NormalizedUserMessage
  /** The prompt that started the subagent. */
  prompt: string
  /** Id of the subagent. */
  agentId?: AgentId
}

/** Progress of a skill tool call. */
export type SkillToolProgress = {
  type: 'skill_progress'
  /** Latest message produced while running the skill. */
  message: AssistantMessage | NormalizedUserMessage
  /** The skill content being executed. */
  prompt: string
  /** Id of the agent running the skill. */
  agentId?: AgentId
}

/** Progress of an MCP tool call. */
export type MCPProgress = {
  type: 'mcp_progress'
  status: 'started' | 'completed' | 'failed' | 'progress'
  serverName: string
  toolName: string
  /** Milliseconds elapsed, set for completed/failed. */
  elapsedTimeMs?: number
  /** Progress counter forwarded from the MCP server, if any. */
  progress?: number
  /** Total work forwarded from the MCP server, if any. */
  total?: number
  /** Progress message forwarded from the MCP server, if any. */
  progressMessage?: string
}

/** Progress of a web search tool call. */
export type WebSearchProgress =
  | {
      type: 'query_update'
      query: string
    }
  | {
      type: 'search_results_received'
      query: string
      resultCount: number
    }

/** Progress of a task-output tool call while it waits for the task. */
export type TaskOutputProgress = {
  type: 'waiting_for_task'
  taskDescription: string
  taskType: TaskType
}

/** Progress of a REPL tool call while evaluating code. */
export type REPLToolProgress = {
  type: 'repl_tool_call'
  /** Lifecycle phase of the inner tool call. */
  phase: 'start' | 'end'
  /** Name of the inner tool being run. */
  toolName?: string
  /** Input of the inner tool being run. */
  toolInput?: unknown
}

/**
 * Serialized workflow progress delta. Clients upsert entries by
 * `${type}:${index}` and group them by phaseIndex to rebuild the phase tree.
 */
export type SdkWorkflowProgress = {
  /** Kind of the updated workflow node. */
  type: string
  /** Index of the node within its kind. */
  index: number
  /** Index of the phase the node belongs to. */
  phaseIndex: number
  [key: string]: unknown
}

/** Progress of a background indexing operation. */
export type IndexingProgress = {
  type: 'indexing'
  /** Number of documents indexed so far. */
  documents: number
}

/** Any tool progress payload. */
export type ToolProgressData =
  | BashProgress
  | PowerShellProgress
  | AgentToolProgress
  | SkillToolProgress
  | MCPProgress
  | WebSearchProgress
  | TaskOutputProgress
  | REPLToolProgress
  | IndexingProgress
