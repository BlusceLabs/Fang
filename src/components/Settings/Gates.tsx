import * as React from 'react'
import { useMemo, useState } from 'react'
import { Box, Text } from '../../ink.js'
import {
  clearGrowthBookConfigOverrides,
  getAllGrowthBookFeatures,
  getGrowthBookConfigOverrides,
  setGrowthBookConfigOverride,
} from '../../services/analytics/growthbook.js'
import { Select } from '../CustomSelect/select.js'

type Props = {
  /** Tells the Settings dialog whether this pane handles Esc itself. */
  onOwnsEscChange?: (ownsEsc: boolean) => void
  /** Height available for the list (for pagination). */
  contentHeight?: number
}

type GateOption = {
  name: string
  value: unknown
  override: unknown
}

function formatValue(value: unknown): string {
  if (value === undefined) return 'unset'
  if (typeof value === 'object' && value !== null) {
    try {
      return JSON.stringify(value).slice(0, 40)
    } catch {
      return '[object]'
    }
  }
  return String(value)
}

/**
 * Ant-only Settings pane: inspect GrowthBook gates and cycle overrides
 * (default → true → false → cleared).
 */
export function Gates({
  onOwnsEscChange: _onOwnsEscChange,
  contentHeight,
}: Props): React.ReactNode {
  const [version, setVersion] = useState(0)

  const gates = useMemo((): GateOption[] => {
    const features = getAllGrowthBookFeatures()
    const overrides = getGrowthBookConfigOverrides()
    return Object.keys({ ...features, ...overrides })
      .sort()
      .map(name => ({
        name,
        value: features[name],
        override: overrides[name],
      }))
  }, [version])

  const cycleOverride = (name: string): void => {
    const overrides = getGrowthBookConfigOverrides()
    if (!(name in overrides)) {
      setGrowthBookConfigOverride(name, true)
    } else if (overrides[name] === true) {
      setGrowthBookConfigOverride(name, false)
    } else {
      // Clearing one gate: rewrite the remaining overrides.
      const remaining = { ...overrides }
      delete remaining[name]
      clearGrowthBookConfigOverrides()
      for (const [other, value] of Object.entries(remaining)) {
        setGrowthBookConfigOverride(other, value)
      }
    }
    setVersion(v => v + 1)
  }

  const visibleOptionCount =
    contentHeight !== undefined ? Math.max(3, contentHeight - 4) : undefined

  return (
    <Box flexDirection="column" gap={1}>
      <Text bold>GrowthBook gates</Text>
      <Text dimColor>
        Enter cycles the override: default → true → false → cleared.
      </Text>
      <Select
        options={gates.map(gate => ({
          label: gate.name,
          value: gate.name,
          description: `${formatValue(gate.value)}${gate.override !== undefined ? ` (override: ${formatValue(gate.override)})` : ''}`,
        }))}
        onChange={cycleOverride}
        visibleOptionCount={visibleOptionCount}
      />
    </Box>
  )
}
