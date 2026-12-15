/**
 * Workflow scripts are user-authored orchestrations that run through the
 * Workflow tool: a script exports a function that receives a context with
 * `agent()` (spawn a sub-agent and await its report), `phase()` and `log()`.
 *
 * Files live in `workflows/` config directories (.claude/workflows in the
 * project, ~/.claude/workflows for the user) and are surfaced as slash
 * commands by getWorkflowCommands().
 */
import { existsSync, readdirSync } from 'fs'
import { basename, extname, join } from 'path'
import type { Command } from '../../commands.js'
import { getClaudeConfigHomeDir } from '../../utils/envUtils.js'
import { WORKFLOW_TOOL_NAME } from './constants.js'

/** Context passed into a workflow script. */
export type WorkflowContext = {
  /** Spawn a sub-agent with the given prompt and return its final report. */
  agent: (
    prompt: string,
    options?: { name?: string; model?: string },
  ) => Promise<string>
  /** Announce a phase; agents spawned afterwards belong to it. */
  phase: (name: string) => void
  /** Append a line to the workflow log. */
  log: (message: string) => void
  /** Workflow metadata (name/description). */
  meta: { name: string; description?: string }
  /** Raw arguments passed after the workflow name. */
  args: string[]
}

/** A workflow script's main function. */
export type WorkflowScript = (context: WorkflowContext) => Promise<unknown>

/** A workflow: either a script file or an in-code (bundled) script. */
export type WorkflowDefinition = {
  name: string
  description: string
  scriptPath?: string
  run?: WorkflowScript
}

const registeredWorkflows = new Map<string, WorkflowDefinition>()

/** Register a built-in workflow (called by bundled/index.ts). */
export function registerWorkflow(workflow: WorkflowDefinition): void {
  registeredWorkflows.set(workflow.name, workflow)
}

/** Workflows registered in code. */
export function getRegisteredWorkflows(): WorkflowDefinition[] {
  return [...registeredWorkflows.values()]
}

/** Directories searched for workflow scripts, project first. */
function getWorkflowDirs(cwd: string): string[] {
  return [
    join(cwd, '.claude', 'workflows'),
    join(getClaudeConfigHomeDir(), 'workflows'),
  ]
}

const SCRIPT_EXTENSIONS = new Set(['.js', '.ts', '.mjs', '.cjs'])

/** All workflow scripts found on disk (project shadows user). */
export function listWorkflowScripts(cwd: string): WorkflowDefinition[] {
  const byName = new Map<string, WorkflowDefinition>()
  for (const dir of getWorkflowDirs(cwd)) {
    let files: string[]
    try {
      files = readdirSync(dir)
    } catch {
      continue
    }
    for (const file of files) {
      if (!SCRIPT_EXTENSIONS.has(extname(file))) continue
      const name = basename(file, extname(file))
      if (byName.has(name)) continue
      byName.set(name, {
        name,
        description: `Run the '${name}' workflow`,
        scriptPath: join(dir, file),
      })
    }
  }
  return [...byName.values()]
}

/** Every available workflow (registered + on disk). */
export function listWorkflows(cwd: string): WorkflowDefinition[] {
  return [...registeredWorkflows.values(), ...listWorkflowScripts(cwd)]
}

/** Resolve a workflow by name or script path. */
export function resolveWorkflow(
  nameOrPath: string,
  cwd: string,
): WorkflowDefinition | null {
  const registered = registeredWorkflows.get(nameOrPath)
  if (registered) return registered

  if (existsSync(nameOrPath) && SCRIPT_EXTENSIONS.has(extname(nameOrPath))) {
    const name = basename(nameOrPath, extname(nameOrPath))
    return {
      name,
      description: `Run the '${name}' workflow`,
      scriptPath: nameOrPath,
    }
  }

  const byName = listWorkflowScripts(cwd).find(w => w.name === nameOrPath)
  return byName ?? null
}

/** Build one slash command per available workflow. */
export async function getWorkflowCommands(cwd: string): Promise<Command[]> {
  const workflows = listWorkflows(cwd)
  return workflows.map(workflow => ({
    type: 'prompt' as const,
    name: `workflow-${workflow.name}`,
    description: workflow.description,
    progressMessage: `running ${workflow.name} workflow`,
    contentLength: 0,
    source: 'builtin' as const,
    async getPromptForCommand(args: string) {
      const scriptRef = workflow.scriptPath ?? workflow.name
      return [
        {
          type: 'text' as const,
          text: `Run the '${workflow.name}' workflow using the ${WORKFLOW_TOOL_NAME} tool.\n\nScript: ${scriptRef}\n${args ? `Arguments: ${args}\n` : ''}Then summarize the workflow's outcome for the user.`,
        },
      ]
    },
  }))
}
