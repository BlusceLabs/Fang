import React from 'react'
import { MessageResponse } from '../../components/MessageResponse.js'
import { TOOL_SUMMARY_MAX_LENGTH } from '../../constants/toolLimits.js'
import { Box, Text } from '../../ink.js'
import type { ProgressMessage } from '../../types/message.js'
import { truncate } from '../../utils/format.js'
import type { FangSearchProgress, Output } from './FangSearchTool.js'

export function renderToolUseMessage(
  input: Partial<{ action: string; query: string; index?: string }>,
  { verbose }: { verbose: boolean },
): React.ReactNode {
  if (!input.action) return null
  const index = input.index ? ` on ${input.index}` : ''
  if (input.query) {
    return verbose
      ? `${input.action} "${input.query}"${index}`
      : `${input.action} "${input.query}"`
  }
  return `${input.action}${index}`
}

export function renderToolUseProgressMessage(
  progressMessages: ProgressMessage<FangSearchProgress>[],
): React.ReactNode {
  const last = progressMessages[progressMessages.length - 1]?.data
  if (!last) return null
  switch (last.type) {
    case 'query_update':
      return (
        <MessageResponse>
          <Text dimColor>FangSearch: {last.query}</Text>
        </MessageResponse>
      )
    case 'indexing':
      return (
        <MessageResponse>
          <Text dimColor>Indexing {last.documents} document(s)…</Text>
        </MessageResponse>
      )
    case 'search_results_received':
      return (
        <MessageResponse>
          <Text dimColor>
            Found {last.resultCount} results for &quot;{last.query}&quot;
          </Text>
        </MessageResponse>
      )
    default:
      return null
  }
}

export function renderToolResultMessage(output: Output): React.ReactNode {
  const count = output.results?.length ?? output.total
  const plural = count === 1 ? '' : 's'
  const detail =
    count !== undefined
      ? `${count} result${plural}`
      : output.health
        ? `cluster ${output.health}`
        : output.message
  const timing = output.took !== undefined ? ` in ${output.took}ms` : ''
  return (
    <Box justifyContent="space-between" width="100%">
      <MessageResponse height={1}>
        <Text>
          FangSearch {output.action}
          {output.provider ? ` via ${output.provider}` : ''} · {detail}
          {timing}
        </Text>
      </MessageResponse>
    </Box>
  )
}

export function getToolUseSummary(
  input: Partial<{ action: string; query: string }> | undefined,
): string | null {
  if (!input) return null
  if (input.query) return truncate(input.query, TOOL_SUMMARY_MAX_LENGTH)
  return input.action ?? null
}
