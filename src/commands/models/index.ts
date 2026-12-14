import type { Command } from '../../commands.js'

export default {
  type: 'local-jsx',
  name: 'models',
  description: 'List and switch between AI models across providers',
  argumentHint: '[filter]',
  load: () => import('./models.js'),
} satisfies Command
