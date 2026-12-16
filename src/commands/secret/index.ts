import type { Command } from '../../commands.js'

/**
 * Interactive secret manager. The value is only ever typed into the masked
 * prompt rendered by secret.tsx; it never exists in command arguments, the
 * transcript, or model context.
 */
export default {
  type: 'local-jsx',
  name: 'secret',
  description: 'List, add or remove stored environment secrets',
  argumentHint: '[list|set NAME|remove NAME|path] [--global]',
  immediate: true,
  load: () => import('./secret.js'),
} satisfies Command
