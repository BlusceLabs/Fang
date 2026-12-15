/**
 * WorkflowTool: runs an orchestration script that can spawn sub-agents in
 * phases. The workflow shows up as a `local_workflow` background task while
 * it runs.
 */
import { spawn } from 'child_process'
import { pathToFileURL } from 'url'
import { z } from 'zod/v4'
import { createTaskStateBase, generateTaskId } from '../../Task.js'
import { buildTool, type ToolDef } from '../../Tool.js'
import type { LocalWorkflowTaskState } from '../../tasks/LocalWorkflowTask/LocalWorkflowTask.js'
import { getCwd } from '../../utils/cwd.js'
import { lazySchema } from '../../utils/lazySchema.js'
import { registerTask, updateTaskState } from '../../utils/task/framework.js'
import { WORKFLOW_TOOL_NAME } from './constants.js'
import {
  resolveWorkflow,
  type WorkflowContext,
  type WorkflowScript,
} from './createWorkflowCommand.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    script: z
      .string()
      .min(1)
      .describe('Workflow name or path to the workflow script'),
    args: z
      .array(z.string())
      .optional()
      .describe('Arguments passed to the workflow'),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>

const outputSchema = lazySchema(() =>
  z.object({
    name: z.string(),
    agentCount: z.number(),
    phases: z.array(
      z.object({ name: z.string(), agentCount: z.number() }),
    ),
    result: z.string(),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>
export type Output = z.infer<OutputSchema>

/** Load a workflow script file and return its main function. */
async function loadWorkflowScript(scriptPath: string): Promise<WorkflowScript> {
  const mod = (await import(pathToFileURL(scriptPath).href)) as {
    default?: unknown
    run?: unknown
  }
  const run = mod.default ?? mod.run
  if (typeof run !== 'function') {
    throw new Error(
      `Workflow script ${scriptPath} must export a default function`,
    )
  }
  return run as WorkflowScript
}

/** Spawn a sub-agent CLI process and return its final text output. */
function runAgentProcess(
  prompt: string,
  options: { model?: string } = {},
): Promise<string> {
  const entry = process.argv[1]
  if (!entry) {
    return Promise.reject(new Error('CLI entrypoint not found'))
  }
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        entry,
        '-p',
        prompt,
        ...(options.model ? ['--model', options.model] : []),
      ],
      { cwd: getCwd(), stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let stdout = ''
    let stderr = ''
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk
    })
    child.once('error', reject)
    child.once('exit', code => {
      if (code === 0) {
        resolve(stdout.trim())
      } else {
        reject(
          new Error(
            `Agent exited with code ${code ?? 'null'}${stderr ? `: ${stderr.trim().slice(-500)}` : ''}`,
          ),
        )
      }
    })
  })
}

export const WorkflowTool = buildTool({
  name: WORKFLOW_TOOL_NAME,
  searchHint: 'run a multi-agent workflow script',
  maxResultSizeChars: 100_000,
  async description() {
    return 'Run an orchestration workflow that spawns multiple sub-agents'
  },
  async prompt() {
    return `Run a workflow script: a small program that orchestrates sub-agents in phases.

The script receives a context with:
- agent(prompt, { name?, model? }): spawn a sub-agent and await its report
- phase(name): start a new phase (agents spawned after it group under it)
- log(message): append to the workflow log
- meta: { name, description }
- args: string[] passed from the tool input

Use it when a task decomposes into parallel or staged sub-tasks (research + write, per-file fixes, spec → plan → verify). Workflows appear as background tasks and can be stopped from the tasks dialog.`
  },
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  userFacingName() {
    return 'Workflow'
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
  async checkPermissions(input) {
    return {
      behavior: 'ask',
      message: `Run workflow '${input.script}'?`,
    }
  },
  renderToolUseMessage({ script }) {
    return `Running workflow ${script}`
  },
  async call({ script, args }, context) {
    const cwd = getCwd()
    const workflow = resolveWorkflow(script, cwd)
    if (!workflow) {
      throw new Error(`Unknown workflow '${script}'`)
    }

    const taskId = generateTaskId('local_workflow')
    const initialTask: LocalWorkflowTaskState = {
      ...createTaskStateBase(
        taskId,
        'local_workflow',
        `Running workflow ${workflow.name}`,
      ),
      type: 'local_workflow',
      status: 'running',
      workflowName: workflow.name,
      summary: workflow.description,
      agentCount: 0,
      agents: [],
    }
    registerTask(initialTask, context.setAppState)

    const isKilled = (): boolean =>
      context.getAppState().tasks[taskId]?.status === 'killed'

    const phases: Array<{ name: string; agentCount: number }> = []
    let agentCount = 0
    let currentPhase: { name: string; agentCount: number } | null = null

    const workflowContext: WorkflowContext = {
      meta: { name: workflow.name, description: workflow.description },
      args: args ?? [],
      phase(name) {
        currentPhase = { name, agentCount: 0 }
        phases.push(currentPhase)
        updateTaskState<LocalWorkflowTaskState>(
          taskId,
          context.setAppState,
          task => ({ ...task, summary: name }),
        )
      },
      log(message) {
        updateTaskState<LocalWorkflowTaskState>(
          taskId,
          context.setAppState,
          task => ({ ...task, summary: message.slice(0, 200) }),
        )
      },
      async agent(prompt, options) {
        if (isKilled()) {
          throw new Error('Workflow stopped by user')
        }
        const agentId = `wf_${taskId.slice(2)}-${agentCount}`
        agentCount++
        if (currentPhase) currentPhase.agentCount++
        updateTaskState<LocalWorkflowTaskState>(
          taskId,
          context.setAppState,
          task => ({
            ...task,
            agentCount,
            agents: [
              ...(task.agents ?? []),
              { agentId, status: 'running' },
            ],
          }),
        )
        try {
          const output = await runAgentProcess(prompt, {
            model: options?.model,
          })
          updateTaskState<LocalWorkflowTaskState>(
            taskId,
            context.setAppState,
            task => ({
              ...task,
              agents: task.agents?.map(agent =>
                agent.agentId === agentId
                  ? { ...agent, status: 'completed' }
                  : agent,
              ),
            }),
          )
          return output
        } catch (error) {
          updateTaskState<LocalWorkflowTaskState>(
            taskId,
            context.setAppState,
            task => ({
              ...task,
              agents: task.agents?.map(agent =>
                agent.agentId === agentId
                  ? { ...agent, status: 'failed' }
                  : agent,
              ),
            }),
          )
          throw error
        }
      },
    }

    try {
      const run = workflow.run ?? (await loadWorkflowScript(workflow.scriptPath!))
      const result = await run(workflowContext)
      updateTaskState<LocalWorkflowTaskState>(
        taskId,
        context.setAppState,
        task => ({
          ...task,
          status: 'completed',
          endTime: Date.now(),
          summary: 'Workflow completed',
        }),
      )
      return {
        data: {
          name: workflow.name,
          agentCount,
          phases,
          result:
            typeof result === 'string'
              ? result
              : result === undefined
                ? 'Workflow completed'
                : JSON.stringify(result),
        },
      }
    } catch (error) {
      updateTaskState<LocalWorkflowTaskState>(
        taskId,
        context.setAppState,
        task => ({
          ...task,
          status: 'failed',
          endTime: Date.now(),
          summary: error instanceof Error ? error.message : String(error),
        }),
      )
      throw error
    }
  },
  mapToolResultToToolResultBlockParam({ name, agentCount, phases, result }, toolUseID) {
    const phaseLines = phases
      .map(phase => `- ${phase.name}: ${phase.agentCount} agent(s)`)
      .join('\n')
    return {
      type: 'tool_result',
      tool_use_id: toolUseID,
      content: [
        `Workflow '${name}' finished with ${agentCount} agent(s).`,
        phaseLines ? `Phases:\n${phaseLines}` : '',
        '',
        result,
      ]
        .filter(line => line !== '')
        .join('\n'),
    }
  },
} satisfies ToolDef<InputSchema, Output>)
