import * as React from 'react'
import { Box, Text } from '../ink.js'
import { Select } from '../components/CustomSelect/select.js'

/**
 * Pick a bridge session to attach to. The original is not part of this
 * snapshot; this renders the provided session list.
 */
export function AssistantSessionChooser({
  sessions,
  onSelect,
  onCancel,
}: {
  sessions: Array<{ id: string; title?: string }>
  onSelect: (id: string) => void
  onCancel: () => void
}): React.ReactNode {
  return (
    <Box flexDirection="column" gap={1}>
      <Text bold>Choose an assistant session</Text>
      {sessions.length === 0 ? (
        <Text dimColor>No sessions found.</Text>
      ) : (
        <Select
          options={sessions.map(s => ({
            label: <Text>{s.title ?? s.id}</Text>,
            value: s.id,
          }))}
          onChange={onSelect}
          onCancel={onCancel}
        />
      )}
    </Box>
  )
}
