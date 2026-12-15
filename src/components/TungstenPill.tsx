import * as React from 'react'
import figures from 'figures'
import { Text } from '../ink.js'

type Props = {
  selected: boolean
}

/** Ant-only footer pill shown when a tmux session is attached. */
export function TungstenPill({ selected }: Props): React.ReactNode {
  return (
    <Text color={selected ? 'suggestion' : undefined} inverse={selected}>
      {' '}
      {figures.squareSmallFilled} tmux{' '}
    </Text>
  )
}
