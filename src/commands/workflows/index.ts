import type { Command } from '../../commands.js'
import { WORKFLOW_TOOL_NAME } from '../../tools/WorkflowTool/constants.js'
import { listWorkflows } from '../../tools/WorkflowTool/createWorkflowCommand.js'
import { getCwd } from '../../utils/cwd.js'

/**
 * /workflows - list installed workflow scripts and run one by name.
 * `/workflows <name> [args]` asks the model to run it with the Workflow tool.
 */
const workflows = {
  type: 'prompt',
  name: 'workflows',
  description: 'List and run workflow scripts',
  progressMessage: 'checking workflows',
  contentLength: 0,
  source: 'builtin',
  async getPromptForCommand(args: string) {
    const available = listWorkflows(getCwd())
    if (available.length === 0) {
      return [
        {
          type: 'text' as const,
          text: 'No workflow scripts are installed. Add one under .claude/workflows/ (project) or ~/.claude/workflows/ (user).',
        },
      ]
    }

    const list = available
      .map(
        workflow =>
          `- ${workflow.name}: ${workflow.description}${workflow.scriptPath ? ` (${workflow.scriptPath})` : ''}`,
      )
      .join('\n')

    const requested = args.trim().split(/\s+/)[0]
    if (requested) {
      const workflow = available.find(w => w.name === requested)
      if (!workflow) {
        return [
          {
            type: 'text' as const,
            text: `Unknown workflow '${requested}'. Available workflows:\n${list}`,
          },
        ]
      }
      return [
        {
          type: 'text' as const,
          text: `Run the '${workflow.name}' workflow with the ${WORKFLOW_TOOL_NAME} tool (script: ${workflow.scriptPath ?? workflow.name}). Then summarize its outcome for the user.`,
        },
      ]
    }

    return [
      {
        type: 'text' as const,
        text: `Available workflows:\n${list}\n\nRun one with /workflows <name> [args].`,
      },
    ]
  },
} satisfies Command

export default workflows
