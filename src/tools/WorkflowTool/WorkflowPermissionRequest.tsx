import React, { useCallback, useMemo } from 'react'
import { Box, Text } from '../../ink.js'
import { PermissionDialog } from '../../components/permissions/PermissionDialog.js'
import {
  PermissionPrompt,
  type PermissionPromptOption,
} from '../../components/permissions/PermissionPrompt.js'
import type { PermissionRequestProps } from '../../components/permissions/PermissionRequest.js'
import { WorkflowTool } from './WorkflowTool.js'

type WorkflowOptionValue = 'yes' | 'no'

/** Permission dialog for running a workflow script. */
export function WorkflowPermissionRequest({
  toolUseConfirm,
  onDone,
  onReject,
  workerBadge,
}: PermissionRequestProps): React.ReactNode {
  const parsed = WorkflowTool.inputSchema.safeParse(toolUseConfirm.input)
  const script = parsed.success ? parsed.data.script : 'unknown'
  const args = parsed.success ? (parsed.data.args ?? []) : []

  const options = useMemo(
    (): PermissionPromptOption<WorkflowOptionValue>[] => [
      { label: 'Yes, run it', value: 'yes' },
      { label: 'No', value: 'no', feedbackConfig: { type: 'reject' } },
    ],
    [],
  )

  const handleSelect = useCallback(
    (value: WorkflowOptionValue, feedback?: string) => {
      if (value === 'yes') {
        toolUseConfirm.onAllow(toolUseConfirm.input, [], feedback)
      } else {
        toolUseConfirm.onReject(feedback)
        onReject()
      }
      onDone()
    },
    [toolUseConfirm, onDone, onReject],
  )

  const handleCancel = useCallback(() => {
    toolUseConfirm.onReject()
    onReject()
    onDone()
  }, [toolUseConfirm, onDone, onReject])

  return (
    <PermissionDialog
      title={`Run workflow "${script}"?`}
      workerBadge={workerBadge}
    >
      <Box flexDirection="column" gap={1}>
        <Text>
          This workflow can spawn multiple sub-agents that read and modify
          files on your machine.
        </Text>
        {args.length > 0 && <Text dimColor>Arguments: {args.join(' ')}</Text>}
        <PermissionPrompt
          options={options}
          onSelect={handleSelect}
          onCancel={handleCancel}
        />
      </Box>
    </PermissionDialog>
  )
}
