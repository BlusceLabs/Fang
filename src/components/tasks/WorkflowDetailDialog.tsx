import React from 'react'
import type { DeepImmutable } from 'src/types/utils.js'
import { useElapsedTime } from '../../hooks/useElapsedTime.js'
import type { KeyboardEvent } from '../../ink/events/keyboard-event.js'
import { Box, Text } from '../../ink.js'
import { useKeybindings } from '../../keybindings/useKeybinding.js'
import type { LocalWorkflowTaskState } from '../../tasks/LocalWorkflowTask/LocalWorkflowTask.js'
import { plural } from '../../utils/stringUtils.js'
import { Byline } from '../design-system/Byline.js'
import { Dialog } from '../design-system/Dialog.js'
import { KeyboardShortcutHint } from '../design-system/KeyboardShortcutHint.js'

type Props = {
  workflow: DeepImmutable<LocalWorkflowTaskState>
  onDone: () => void
  onBack?: () => void
  onKill?: () => void
  onSkipAgent?: (agentId: string) => void
  onRetryAgent?: (agentId: string) => void
}

/** Detail view for a running workflow task. */
export function WorkflowDetailDialog({
  workflow,
  onDone,
  onBack,
  onKill,
  onSkipAgent,
  onRetryAgent,
}: Props): React.ReactNode {
  const elapsedTime = useElapsedTime(
    workflow.startTime,
    workflow.status === 'running',
    1000,
    0,
  )

  useKeybindings({ 'confirm:yes': onDone }, { context: 'Confirmation' })

  const skipped = workflow.skippedAgentIds ?? []
  const agents = workflow.agents ?? []
  const nextRunningAgent = agents.find(agent => agent.status === 'running')
  const nextSkippedAgent = agents.find(agent => agent.status === 'skipped')
  const canSkip =
    workflow.status === 'running' && onSkipAgent && nextRunningAgent
  const canRetry =
    workflow.status === 'running' && onRetryAgent && nextSkippedAgent

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === ' ') {
      e.preventDefault()
      onDone()
    } else if (e.key === 'left' && onBack) {
      e.preventDefault()
      onBack()
    } else if (e.key === 'x' && workflow.status === 'running' && onKill) {
      e.preventDefault()
      onKill()
    } else if (e.key === 's' && canSkip) {
      e.preventDefault()
      onSkipAgent(nextRunningAgent.agentId)
    } else if (e.key === 'r' && canRetry) {
      e.preventDefault()
      onRetryAgent(nextSkippedAgent.agentId)
    }
  }

  return (
    <Box flexDirection="column" tabIndex={0} autoFocus onKeyDown={handleKeyDown}>
      <Dialog
        title="Workflow"
        subtitle={
          <Text dimColor>
            {workflow.workflowName ?? workflow.summary ?? workflow.description}{' '}
            · {elapsedTime} · {workflow.agentCount}{' '}
            {plural(workflow.agentCount, 'agent')}
          </Text>
        }
        onCancel={onDone}
        color="background"
        inputGuide={exitState =>
          exitState.pending ? (
            <Text>Press {exitState.keyName} again to exit</Text>
          ) : (
            <Byline>
              {onBack && <KeyboardShortcutHint shortcut="←" action="go back" />}
              <KeyboardShortcutHint shortcut="Esc/Enter/Space" action="close" />
              {workflow.status === 'running' && onKill && (
                <KeyboardShortcutHint shortcut="x" action="stop" />
              )}
              {canSkip && (
                <KeyboardShortcutHint shortcut="s" action="skip agent" />
              )}
              {canRetry && (
                <KeyboardShortcutHint shortcut="r" action="retry agent" />
              )}
            </Byline>
          )
        }
      >
        <Box flexDirection="column" gap={1}>
          <Text>
            <Text bold>Status:</Text>{' '}
            {workflow.status === 'running' ? (
              <Text color="background">running</Text>
            ) : workflow.status === 'completed' ? (
              <Text color="success">{workflow.status}</Text>
            ) : (
              <Text color="error">{workflow.status}</Text>
            )}
          </Text>
          {workflow.summary && (
            <Text>
              <Text bold>Summary:</Text> {workflow.summary}
            </Text>
          )}
          {skipped.length > 0 && (
            <Text dimColor>
              {skipped.length} skipped {plural(skipped.length, 'agent')}
            </Text>
          )}
          {workflow.status === 'running' && (
            <Text dimColor>Waiting for agents to finish…</Text>
          )}
        </Box>
      </Dialog>
    </Box>
  )
}
