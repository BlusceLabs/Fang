import React from 'react'
import { MessageResponse } from '../../components/MessageResponse.js'
import { TOOL_SUMMARY_MAX_LENGTH } from '../../constants/toolLimits.js'
import { Box, Text } from '../../ink.js'
import type { ToolProgressData } from '../../Tool.js'
import type { ProgressMessage } from '../../types/message.js'
import { formatFileSize, truncate } from '../../utils/format.js'
import type { Output } from './WebFetchTool.js'

export function renderToolUseMessage(
  { url, format }: Partial<{ url: string; format: string }>,
  { verbose }: { theme?: string; verbose: boolean },
): React.ReactNode {
  if (!url) {
    return null
  }
  if (verbose && format) {
    return `url: "${url}", format: ${format}`
  }
  return url
}

export function renderToolUseProgressMessage(): React.ReactNode {
  return (
    <MessageResponse height={1}>
      <Text dimColor>Fetching…</Text>
    </MessageResponse>
  )
}

export function renderToolResultMessage(
  { url, contentType, output, code, codeText }: Output,
  _progressMessagesForMessage: ProgressMessage<ToolProgressData>[],
  { verbose }: { verbose: boolean },
): React.ReactNode {
  const formattedSize = formatFileSize(Buffer.byteLength(output))
  if (verbose) {
    return (
      <Box flexDirection="column">
        <MessageResponse height={1}>
          <Text>
            Received <Text bold>{formattedSize}</Text> from {url} ({code}{' '}
            {codeText})
          </Text>
        </MessageResponse>
        <Box flexDirection="column">
          <Text>{output}</Text>
        </Box>
      </Box>
    )
  }
  return (
    <MessageResponse height={1}>
      <Text>
        Received <Text bold>{formattedSize}</Text>{' '}
        {contentType ? `(${contentType})` : `(${code} ${codeText})`}
      </Text>
    </MessageResponse>
  )
}

export function getToolUseSummary(
  input: Partial<{ url: string }> | undefined,
): string | null {
  if (!input?.url) {
    return null
  }
  return truncate(input.url, TOOL_SUMMARY_MAX_LENGTH)
}
