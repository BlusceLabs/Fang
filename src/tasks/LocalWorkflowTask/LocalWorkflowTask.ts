/**
 * Background task that runs a workflow script (feature-gated by
 * WORKFLOW_SCRIPTS).
 */
import type { SetAppState, Task, TaskStateBase } from '../../Task.js'
import { updateTaskState } from '../../utils/task/framework.js'

/** State of a running workflow task. */
export type LocalWorkflowTaskState = TaskStateBase & {
  type: 'local_workflow'
  /** Name of the workflow (from the script's meta.name). */
  workflowName?: string
  /** Short summary of what the workflow is doing. */
  summary?: string
  /** Number of agents currently orchestrated by the workflow. */
  agentCount: number
  /** Agents orchestrated by the workflow. */
  agents?: Array<{
    agentId: string
    status: 'pending' | 'running' | 'completed' | 'skipped' | 'failed'
  }>
  /** Agent ids the user chose to skip. */
  skippedAgentIds?: string[]
}

/** Kill a workflow task and mark it as stopped. */
export function killWorkflowTask(
  taskId: string,
  setAppState: SetAppState,
): void {
  updateTaskState<LocalWorkflowTaskState>(taskId, setAppState, task => ({
    ...task,
    status: 'killed',
    endTime: Date.now(),
  }))
}

/** Skip one agent of a running workflow. */
export function skipWorkflowAgent(
  taskId: string,
  agentId: string,
  setAppState: SetAppState,
): void {
  updateTaskState<LocalWorkflowTaskState>(taskId, setAppState, task => ({
    ...task,
    agents: task.agents?.map(agent =>
      agent.agentId === agentId ? { ...agent, status: 'skipped' } : agent,
    ),
    skippedAgentIds: [...(task.skippedAgentIds ?? []), agentId],
  }))
}

/** Retry one previously skipped agent of a workflow. */
export function retryWorkflowAgent(
  taskId: string,
  agentId: string,
  setAppState: SetAppState,
): void {
  updateTaskState<LocalWorkflowTaskState>(taskId, setAppState, task => ({
    ...task,
    agents: task.agents?.map(agent =>
      agent.agentId === agentId ? { ...agent, status: 'pending' } : agent,
    ),
    skippedAgentIds: task.skippedAgentIds?.filter(id => id !== agentId),
  }))
}

export const LocalWorkflowTask: Task = {
  name: 'LocalWorkflowTask',
  type: 'local_workflow',
  async kill(taskId, setAppState) {
    killWorkflowTask(taskId, setAppState)
  },
}
