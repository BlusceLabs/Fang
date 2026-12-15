import type { Command } from '../../commands.js'

const peers = {
  type: 'local-jsx',
  name: 'peers',
  description: 'List other Fang sessions and send them a message',
  load: () => import('./peers.js'),
} satisfies Command

export default peers
