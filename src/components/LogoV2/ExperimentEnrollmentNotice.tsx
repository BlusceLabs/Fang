import * as React from 'react'
import { Text } from '../../ink.js'
import {
  getAllGrowthBookFeatures,
  hasGrowthBookEnvOverride,
} from '../../services/analytics/growthbook.js'

/**
 * Ant-only: shows which GrowthBook experiments are overridden through the
 * environment, so dogfooders know they're not seeing the default assignment.
 */
export function ExperimentEnrollmentNotice(): React.ReactNode {
  const overridden = Object.keys(getAllGrowthBookFeatures()).filter(name =>
    hasGrowthBookEnvOverride(name),
  )
  if (overridden.length === 0) return null

  return (
    <Text dimColor>
      Experiment overrides: {overridden.slice(0, 6).join(', ')}
      {overridden.length > 6 ? ` +${overridden.length - 6} more` : ''}
    </Text>
  )
}
