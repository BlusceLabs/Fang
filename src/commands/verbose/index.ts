/**
 * Verbose command - minimal metadata only.
 * Implementation is lazy-loaded from verbose.ts to reduce startup time.
 */
import type { Command } from '../../commands.js'

const verbose = {
  type: 'local',
  name: 'verbose',
  description:
    'Toggle verbose mode: full thinking, tool details and other internals',
  supportsNonInteractive: false,
  load: () => import('./verbose.js'),
} satisfies Command

export default verbose
