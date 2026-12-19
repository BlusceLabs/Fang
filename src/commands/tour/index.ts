/**
 * Tour command - minimal metadata only.
 * Implementation is lazy-loaded from tour.tsx to reduce startup time.
 */
import type { Command } from '../../commands.js'

const tour = {
  type: 'local-jsx',
  name: 'tour',
  description: 'Guided tour of the Fang interface',
  argumentHint: '[quick|full|<n>]',
  load: () => import('./tour.js'),
} satisfies Command

export default tour
