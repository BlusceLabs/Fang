import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { readFile } from 'fs/promises'
import { Box, Text } from '../../../ink.js'
import { ReviewArtifactTool } from '../../../tools/ReviewArtifactTool/ReviewArtifactTool.js'
import { truncateToLines } from '../../../utils/stringUtils.js'
import { PermissionDialog } from '../PermissionDialog.js'
import {
  PermissionPrompt,
  type PermissionPromptOption,
} from '../PermissionPrompt.js'
import type { PermissionRequestProps } from '../PermissionRequest.js'

type ReviewOptionValue = 'approve' | 'reject'

/** Max lines of the artifact shown in the dialog. */
const PREVIEW_LINES = 30

/** Permission dialog asking the user to review an artifact file. */
export function ReviewArtifactPermissionRequest({
  toolUseConfirm,
  onDone,
  onReject,
  workerBadge,
}: PermissionRequestProps): React.ReactNode {
  const parsed = ReviewArtifactTool.inputSchema.safeParse(toolUseConfirm.input)
  const artifactPath = parsed.success ? parsed.data.artifact : undefined
  const description = parsed.success ? parsed.data.description : undefined

  const [preview, setPreview] = useState<string | null>(null)
  useEffect(() => {
    if (!artifactPath) return
    let cancelled = false
    void readFile(artifactPath, 'utf8')
      .then(content => {
        if (!cancelled) setPreview(truncateToLines(content, PREVIEW_LINES))
      })
      .catch(() => {
        if (!cancelled) setPreview(null)
      })
    return () => {
      cancelled = true
    }
  }, [artifactPath])

  const options = useMemo(
    (): PermissionPromptOption<ReviewOptionValue>[] => [
      { label: 'Approve', value: 'approve' },
      { label: 'Reject', value: 'reject', feedbackConfig: { type: 'reject' } },
    ],
    [],
  )

  const handleSelect = useCallback(
    (value: ReviewOptionValue, feedback?: string) => {
      if (value === 'approve') {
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
      title={`Review artifact${artifactPath ? `: ${artifactPath}` : ''}`}
      workerBadge={workerBadge}
    >
      <Box flexDirection="column" gap={1}>
        {description && <Text>{description}</Text>}
        {preview !== null ? (
          <Box flexDirection="column" paddingX={2}>
            <Text dimColor>{preview}</Text>
          </Box>
        ) : (
          <Text dimColor>Could not read the artifact.</Text>
        )}
        <PermissionPrompt
          options={options}
          onSelect={handleSelect}
          onCancel={handleCancel}
        />
      </Box>
    </PermissionDialog>
  )
}
