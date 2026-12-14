import * as React from 'react'
import { Box, Text } from '../../ink.js'
import { Select } from '../CustomSelect/select.js'

/**
 * Prompt shown when an agent-memory snapshot changed. The original wiring is
 * not part of this snapshot; this version offers the three documented
 * outcomes (merge / keep / replace).
 */
export function SnapshotUpdateDialog({
  agentType,
  scope,
  snapshotTimestamp,
  onComplete,
  onCancel,
}: {
  agentType: string
  scope: unknown
  snapshotTimestamp: string
  onComplete: (choice: 'merge' | 'keep' | 'replace') => void
  onCancel: () => void
}): React.ReactNode {
  void scope
  return (
    <Box flexDirection="column" gap={1}>
      <Text bold>
        Agent memory snapshot for {agentType} changed ({snapshotTimestamp})
      </Text>
      <Text>How should the existing memory be updated?</Text>
      <Select
        options={[
          { label: <Text>Merge the snapshot into existing memory</Text>, value: 'merge' },
          { label: <Text>Keep existing memory (discard snapshot)</Text>, value: 'keep' },
          { label: <Text>Replace memory with the snapshot</Text>, value: 'replace' },
        ]}
        onChange={value => onComplete(value as 'merge' | 'keep' | 'replace')}
        onCancel={onCancel}
      />
    </Box>
  )
}
