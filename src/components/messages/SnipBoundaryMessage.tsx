import * as React from 'react'
import { Box, Text } from '../../ink.js'
import type { SystemSnipBoundaryMessage } from '../../types/message.js'

type Props = {
  message: SystemSnipBoundaryMessage
}

/** Renders the "context snipped" boundary marker. */
export function SnipBoundaryMessage({ message }: Props): React.ReactNode {
  const count = message.snipMetadata?.snippedMessageUuids?.length ?? 0
  const saved = message.snipMetadata?.tokensSaved
  const details = [
    count > 0 ? `${count} message${count === 1 ? '' : 's'}` : null,
    saved ? `~${saved} tokens saved` : null,
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <Box marginTop={1}>
      <Text dimColor>
        ⏏ Context snipped{details ? ` · ${details}` : ''}
      </Text>
    </Box>
  )
}
