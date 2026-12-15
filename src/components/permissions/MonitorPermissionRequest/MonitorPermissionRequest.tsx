import React, { useCallback, useMemo } from 'react'
import { Box, Text } from '../../../ink.js'
import { MonitorTool } from '../../../tools/MonitorTool/MonitorTool.js'
import { PermissionDialog } from '../PermissionDialog.js'
import {
  PermissionPrompt,
  type PermissionPromptOption,
} from '../PermissionPrompt.js'
import type { PermissionRequestProps } from '../PermissionRequest.js'

type MonitorOptionValue = 'yes' | 'no'

/** Permission dialog for starting an MCP monitor. */
export function MonitorPermissionRequest({
  toolUseConfirm,
  onDone,
  onReject,
  workerBadge,
}: PermissionRequestProps): React.ReactNode {
  const parsed = MonitorTool.inputSchema.safeParse(toolUseConfirm.input)
  const server = parsed.success ? parsed.data.server : 'unknown server'

  const options = useMemo(
    (): PermissionPromptOption<MonitorOptionValue>[] => [
      { label: 'Yes, start monitoring', value: 'yes' },
      { label: 'No', value: 'no', feedbackConfig: { type: 'reject' } },
    ],
    [],
  )

  const handleSelect = useCallback(
    (value: MonitorOptionValue, feedback?: string) => {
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
      title={`Monitor MCP server "${server}"?`}
      workerBadge={workerBadge}
    >
      <Box flexDirection="column" gap={1}>
        <Text>
          Fang will keep a background monitor on this server for the rest of
          the session.
        </Text>
        <PermissionPrompt
          options={options}
          onSelect={handleSelect}
          onCancel={handleCancel}
        />
      </Box>
    </PermissionDialog>
  )
}
