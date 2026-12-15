/**
 * Starts a background monitor on an MCP server (feature MONITOR_TOOL).
 * The monitor shows up as a `monitor_mcp` background task.
 */
import { z } from 'zod/v4'
import { createTaskStateBase, generateTaskId } from '../../Task.js'
import { buildTool, type ToolDef } from '../../Tool.js'
import type { MonitorMcpTaskState } from '../../tasks/MonitorMcpTask/MonitorMcpTask.js'
import { lazySchema } from '../../utils/lazySchema.js'
import { registerTask } from '../../utils/task/framework.js'
import {
  DESCRIPTION,
  MONITOR_TOOL_NAME,
  PROMPT,
} from './prompt.js'

export { MONITOR_TOOL_NAME } from './prompt.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    server: z
      .string()
      .min(1)
      .describe('Name of the MCP server to monitor'),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>

const outputSchema = lazySchema(() =>
  z.object({
    taskId: z.string().describe('Id of the background monitor task'),
    server: z.string().describe('The monitored server'),
    message: z.string().describe('Human-readable status'),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>
export type Output = z.infer<OutputSchema>

export const MonitorTool = buildTool({
  name: MONITOR_TOOL_NAME,
  searchHint: 'monitor an MCP server in the background',
  maxResultSizeChars: 100_000,
  async description() {
    return DESCRIPTION
  },
  async prompt() {
    return PROMPT
  },
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  userFacingName() {
    return 'Monitor'
  },
  isEnabled() {
    return true
  },
  isConcurrencySafe() {
    return false
  },
  isReadOnly() {
    return false
  },
  async checkPermissions() {
    return {
      behavior: 'ask',
      message: 'Start a background monitor for an MCP server?',
    }
  },
  renderToolUseMessage({ server }) {
    return `Monitoring MCP server ${server}`
  },
  async call({ server }, context) {
    const taskId = generateTaskId('monitor_mcp')
    const task: MonitorMcpTaskState = {
      ...createTaskStateBase(
        taskId,
        'monitor_mcp',
        `Monitoring MCP server ${server}`,
      ),
      type: 'monitor_mcp',
      status: 'running',
      serverName: server,
      agentId: context.agentId,
    }
    registerTask(task, context.setAppState)
    return {
      data: {
        taskId,
        server,
        message: `Monitoring ${server} in the background (task ${taskId}).`,
      },
    }
  },
  mapToolResultToToolResultBlockParam({ message }, toolUseID) {
    return {
      type: 'tool_result',
      tool_use_id: toolUseID,
      content: message,
    }
  },
} satisfies ToolDef<InputSchema, Output>)
