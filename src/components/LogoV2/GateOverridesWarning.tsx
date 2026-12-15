import * as React from 'react'
import { Text } from '../../ink.js'
import { getGrowthBookConfigOverrides } from '../../services/analytics/growthbook.js'

/**
 * Ant-only: warns when GrowthBook gate overrides are active in this process
 * (set via env or the /gates settings pane).
 */
export function GateOverridesWarning(): React.ReactNode {
  const overrides = getGrowthBookConfigOverrides()
  const names = Object.keys(overrides)
  if (names.length === 0) return null

  const shown = names.slice(0, 4).join(', ')
  const more = names.length > 4 ? ` +${names.length - 4} more` : ''
  return (
    <Text color="warning">
      ⚠ Gate overrides active: {shown}
      {more}
    </Text>
  )
}
