/**
 * Built-in workflows shipped with Fang. Registered at startup by tools.ts
 * (feature-gated WORKFLOW_SCRIPTS).
 */
import type { WorkflowScript } from '../createWorkflowCommand.js'
import { registerWorkflow } from '../createWorkflowCommand.js'

/** Explore the repo, then write an implementation spec. */
const specWorkflow: WorkflowScript = async context => {
  const request = context.args.join(' ') || 'the current task'

  context.phase('Explore')
  const findings = await context.agent(
    `Explore this repository and gather the facts needed to specify: ${request}. Report the relevant files, existing behavior and constraints. Keep it under 400 words.`,
    { name: 'explore' },
  )

  context.phase('Spec')
  const spec = await context.agent(
    `Write a concise implementation spec for: ${request}

Repository findings:
${findings}

Include: goal, non-goals, affected files, step-by-step plan and a test plan. Output markdown only.`,
    { name: 'spec-writer' },
  )
  return spec
}

/** Review a change and report bugs + missing tests. */
const verifyWorkflow: WorkflowScript = async context => {
  const target = context.args.join(' ') || 'the current uncommitted changes'

  context.phase('Review')
  const [bugs, tests] = await Promise.all([
    context.agent(
      `Review ${target} for correctness bugs. List concrete issues with file:line references. If there are none, say so explicitly.`,
      { name: 'bug-review' },
    ),
    context.agent(
      `Look at ${target} and propose the highest-value missing tests, with a one-line rationale each.`,
      { name: 'test-review' },
    ),
  ])

  context.phase('Report')
  return `## Review\n${bugs}\n\n## Test gaps\n${tests}`
}

let initialized = false

/** Register the bundled workflows (idempotent). */
export function initBundledWorkflows(): void {
  if (initialized) return
  initialized = true
  registerWorkflow({
    name: 'spec',
    description: 'Explore the codebase and write an implementation spec',
    run: specWorkflow,
  })
  registerWorkflow({
    name: 'verify',
    description: 'Review a change for bugs and missing tests',
    run: verifyWorkflow,
  })
}
