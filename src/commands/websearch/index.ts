import type { Command } from '../../commands.js'

export default {
  type: 'local-jsx',
  name: 'websearch',
  description: 'Choose the web search provider or disable web search',
  load: () => import('./websearch.js'),
} satisfies Command
