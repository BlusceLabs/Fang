import React from 'react'
import { TourDialog } from '../../components/Tour/TourDialog.js'
import { parseTourInput } from '../../components/Tour/tourSteps.js'
import type { LocalJSXCommandOnDone } from '../../types/command.js'

const USAGE = [
  'Usage: /tour [quick|full|<step number>]',
  '',
  '- /tour         every step (same as full)',
  '- /tour quick   the four essentials',
  '- /tour 3       start at step 3',
  '',
  'In the tour: → or n next, ← or p previous, esc or q close.',
].join('\n')

export async function call(
  onDone: LocalJSXCommandOnDone,
  _context: unknown,
  args?: string,
): Promise<React.ReactNode> {
  const arg = args?.trim().toLowerCase() ?? ''

  if (arg === 'help' || arg === '-h' || arg === '--help') {
    onDone(USAGE)
    return null
  }

  // A bare number starts the full tour there.
  const startAt = /^\d+$/.test(arg) ? Number(arg) - 1 : undefined
  const parsed = parseTourInput(
    startAt !== undefined
      ? { preset: 'full' }
      : arg === 'quick' || arg === 'full'
        ? { preset: arg }
        : {},
  )
  if (!parsed.ok) {
    onDone(`${parsed.error}\n\n${USAGE}`)
    return null
  }

  return (
    <TourDialog
      steps={parsed.steps}
      initialStep={startAt}
      onDone={summary => onDone(summary)}
    />
  )
}
