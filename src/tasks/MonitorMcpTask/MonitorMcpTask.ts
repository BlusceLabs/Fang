/**
 * Background task that monitors an MCP server (feature-gated by
 * MONITOR_TOOL).
 */
import type { AgentId } from '../../types/ids.js'
import type { AppState } from '../../state/AppState.js'
import type { SetAppState, Task, TaskStateBase } from '../../Task.js'
import { updateTaskState } from '../../utils/task/framework.js'

/** State of a running MCP monitor task. */
export type MonitorMcpTaskState = TaskStateBase & {
  type: 'monitor_mcp'
  /** Name of the MCP server being monitored. */
  serverName?: string
  /** Agent that started the monitor, if any. */
  agentId?: AgentId
}

function getTaskState(appState: AppState, taskId: string): MonitorMcpTaskState | undefined {
  const task = appState.tasks?.[taskId]
  return task?.type === 'monitor_mcp' ? task : undefined
}

/** Kill a single MCP monitor task. */
export function killMonitorMcp(
  taskId: string,
  setAppState: SetAppState,
): void {
  updateTaskState<MonitorMcpTaskState>(taskId, setAppState, task => ({
    ...task,
    status: 'killed',
    endTime: Date.now(),
  }))
}

/** Kill all MCP monitor tasks started by the given agent. */
export function killMonitorMcpTasksForAgent(
  agentId: AgentId,
  getAppState: () => AppState,
  setAppState: SetAppState,
): void {
  const appState = getAppState()
  for (const task of Object.values(appState.tasks ?? {})) {
    if (task.type === 'monitor_mcp' && getTaskState(appState, task.id)?.agentId === agentId) {
      killMonitorMcp(task.id, setAppState)
    }
  }
}

export const MonitorMcpTask: Task = {
  name: 'MonitorMcpTask',
  type: 'monitor_mcp',
  async kill(taskId, setAppState) {
    killMonitorMcp(taskId, setAppState)
  },
}
