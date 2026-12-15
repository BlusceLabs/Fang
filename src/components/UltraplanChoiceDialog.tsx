import * as React from 'react'
import { randomUUID } from 'crypto'
import type { UUID } from 'crypto'
import { Box, Text } from '../ink.js'
import { Select } from './CustomSelect/select.js'
import { Dialog } from './design-system/Dialog.js'
import { Byline } from './design-system/Byline.js'
import { KeyboardShortcutHint } from './design-system/KeyboardShortcutHint.js'
import type { AppState } from '../state/AppState.js'
import { useSetAppState } from '../state/AppState.js'
import { RemoteAgentTask } from '../tasks/RemoteAgentTask/RemoteAgentTask.js'
import type { Message, UserMessage } from '../types/message.js'
import type { FileStateCache } from '../utils/fileStateCache.js'
import { logForDebugging } from '../utils/debug.js'

type Choice = 'execute-here' | 'keep-in-web' | 'dismiss'

type Props = {
  /** Plan produced by the remote session. */
  plan: string
  /** Remote session that produced the plan. */
  sessionId: string
  /** Local task tracking the remote session. */
  taskId: string
  setMessages: (updater: (prev: Message[]) => Message[]) => void
  readFileState: FileStateCache
  getAppState: () => AppState
  setConversationId: (id: UUID) => void
}

/**
 * After a remote ultraplan session is approved, the user decides what to do
 * with the plan: execute it locally, keep it in the web session, or dismiss.
 * The dialog owns archiving the remote session and clearing the pending state.
 */
export function UltraplanChoiceDialog({
  plan,
  sessionId,
  taskId,
  setMessages,
  readFileState,
  getAppState,
  setConversationId,
}: Props): React.ReactNode {
  const setAppState = useSetAppState()

  const finish = React.useCallback(
    async (choice: Choice) => {
      if (choice === 'execute-here') {
        const planMessage: UserMessage = {
          type: 'user',
          message: {
            role: 'user',
            content: `Implement the following plan:\n\n${plan}`,
          },
          planContent: plan,
          uuid: randomUUID() as UUID,
          timestamp: new Date().toISOString(),
        }
        setMessages(prev => [...prev, planMessage])
        // Hand the plan to the REPL's initial-message pipeline so it starts a
        // fresh query with a fresh conversation id.
        setConversationId(randomUUID() as UUID)
        setAppState(prev => ({
          ...prev,
          initialMessage: { message: planMessage },
          ultraplanPendingChoice: undefined,
          ultraplanSessionUrl: undefined,
        }))
      } else {
        setAppState(prev => ({
          ...prev,
          ultraplanPendingChoice: undefined,
          ultraplanSessionUrl: undefined,
        }))
      }

      // Stop tracking the remote session; kill() archives it.
      try {
        await RemoteAgentTask.kill(taskId, setAppState)
      } catch (error) {
        logForDebugging(`ultraplan: failed to stop remote task: ${error}`)
      }

      if (choice === 'keep-in-web') {
        logForDebugging(
          `ultraplan: keeping session ${sessionId} for ${getAppState().ultraplanSessionUrl ?? 'remote review'}`,
        )
      } else {
        // Nothing else reads the read file state here, but touching it keeps
        // the cache warm for the follow-up query (files the plan references
        // were read by the remote session's bundle).
        void readFileState
      }
    },
    [
      plan,
      sessionId,
      taskId,
      setMessages,
      readFileState,
      getAppState,
      setConversationId,
      setAppState,
    ],
  )

  return (
    <Dialog
      title="Ultraplan approved"
      subtitle={<Text dimColor>The plan is ready. What next?</Text>}
      onCancel={() => void finish('dismiss')}
      color="background"
      inputGuide={() => (
        <Byline>
          <KeyboardShortcutHint shortcut="↑↓" action="navigate" />
          <KeyboardShortcutHint shortcut="Enter" action="select" />
          <KeyboardShortcutHint shortcut="Esc" action="dismiss" />
        </Byline>
      )}
    >
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column" paddingX={1} maxHeight={12} overflow="hidden">
          <Text>{plan}</Text>
        </Box>
        <Select
          options={[
            {
              label: 'Execute the plan here',
              value: 'execute-here' as const,
              description: 'Start implementing it in this terminal',
            },
            {
              label: 'Keep it in the web session',
              value: 'keep-in-web' as const,
              description: 'Stop polling but leave the remote session running',
            },
            {
              label: 'Dismiss',
              value: 'dismiss' as const,
              description: 'Stop tracking this ultraplan',
            },
          ]}
          onChange={choice => void finish(choice)}
          onCancel={() => void finish('dismiss')}
        />
      </Box>
    </Dialog>
  )
}
