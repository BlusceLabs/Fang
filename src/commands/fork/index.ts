import type { Command } from '../../commands.js'

const fork = {
  type: 'local',
  name: 'fork',
  description:
    'Fork this conversation into a background worker with a directive',
  argumentHint: '<directive>',
  supportsNonInteractive: false,
  load: () => import('./fork.js'),
} satisfies Command

export default fork
