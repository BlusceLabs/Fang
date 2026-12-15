import * as React from 'react'
import { Box, Text } from '../../ink.js'
import {
  type AgentMemoryScope,
  getAgentMemoryDir,
} from '../../tools/AgentTool/agentMemory.js'
import { Select } from '../CustomSelect/select.js'

/**
 * Prompt prepended to the user's next message after they choose to merge a
 * memory snapshot update into the agent's existing memory.
 */
export function buildMergePrompt(
  agentType: string,
  scope: AgentMemoryScope,
): string {
  const memoryDir = getAgentMemoryDir(agentType, scope)
  return (
    `The memory snapshot for agent "${agentType}" was updated. ` +
    `Merge the snapshot into the existing memory under ${memoryDir}: keep entries that are still accurate, ` +
    `add anything new from the snapshot, and let the snapshot win on conflicts. ` +
    `Do this before addressing the rest of my message.`
  )
}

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
  scope: AgentMemoryScope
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
