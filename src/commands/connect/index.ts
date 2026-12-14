import type { Command } from '../../commands.js'

export default {
  type: 'local-jsx',
  name: 'connect',
  description: 'Connect an AI provider and choose a model',
  argumentHint: '[provider]',
  aliases: ['auth'],
  load: () => import('./connect.js'),
} satisfies Command
