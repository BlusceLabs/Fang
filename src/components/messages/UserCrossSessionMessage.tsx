import type { TextBlockParam } from '@anthropic-ai/sdk/resources/index.mjs'
import * as React from 'react'
import { Box, Text } from '../../ink.js'

type Props = {
  addMargin: boolean
  param: TextBlockParam
}

type ParsedCrossSession = {
  from: string
  body: string
}

function parseCrossSessionMessage(text: string): ParsedCrossSession | null {
  const match =
    /<cross-session-message\s+from="([^"]*)"[^>]*>([\s\S]*?)<\/cross-session-message>/.exec(
      text,
    )
  if (!match) {
    // Unterminated tag: show whatever arrived after the opening tag.
    const open = /<cross-session-message\s+from="([^"]*)"[^>]*>([\s\S]*)$/.exec(
      text,
    )
    if (!open) return null
    return { from: open[1] ?? 'unknown', body: (open[2] ?? '').trim() }
  }
  return { from: match[1] || 'unknown', body: (match[2] ?? '').trim() }
}

/** Renders a message received from another live Claude session. */
export function UserCrossSessionMessage({
  addMargin,
  param: { text },
}: Props): React.ReactNode {
  const parsed = parseCrossSessionMessage(text)
  if (!parsed) return null

  return (
    <Box flexDirection="column" marginTop={addMargin ? 1 : 0}>
      <Box>
        <Text color="suggestion">Cross-session message</Text>
        <Text dimColor> · from </Text>
        <Text color="suggestion">{parsed.from}</Text>
      </Box>
      {parsed.body && (
        <Box marginLeft={2}>
          <Text>{parsed.body}</Text>
        </Box>
      )}
    </Box>
  )
}
