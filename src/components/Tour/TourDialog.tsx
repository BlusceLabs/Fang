import React, { useState } from 'react'
import { Box, Text, useInput } from '../../ink.js'
import { stepIndex, type TourStep } from './tourSteps.js'

type Props = {
  steps: readonly TourStep[]
  initialStep?: number
  onDone: (summary: string) => void
}

/**
 * Pages through tour steps: →/n next, ←/p previous, esc/q close. The last
 * Next finishes the tour, and closing early reports where it stopped.
 */
export function TourDialog({ steps, initialStep, onDone }: Props): React.ReactNode {
  const [position, setPosition] = useState(() => stepIndex(initialStep, steps.length))
  const step = steps[position]
  const last = position >= steps.length - 1

  const finish = (reason: string) => {
    onDone(reason)
  }

  useInput((input, key) => {
    if (key.escape || input === 'q') {
      finish(`Tour closed at step ${position + 1} of ${steps.length}. Run /tour to see it again.`)
      return
    }
    if (key.rightArrow || input === 'n') {
      if (last) finish('Tour complete. Run /tour quick for the essentials or /tour full for every step.')
      else setPosition(position + 1)
      return
    }
    if (key.leftArrow || input === 'p') {
      setPosition(Math.max(0, position - 1))
    }
  })

  if (!step) return null

  return (
    <Box flexDirection="column" marginTop={1} borderStyle="round" paddingX={1}>
      <Text dimColor>
        {position + 1}/{steps.length}
      </Text>
      {step.title ? <Text bold>{step.title}</Text> : null}
      {step.target ? <Text color="suggestion">▸ {step.target}</Text> : null}
      {step.text ? <Text>{step.text}</Text> : null}
      <Text dimColor>
        {position > 0 ? '← prev · ' : ''}
        {last ? '→ finish · esc close' : '→ next · esc close'}
      </Text>
    </Box>
  )
}
