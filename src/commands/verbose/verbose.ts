import type { LocalCommandCall } from '../../types/command.js'
import { saveGlobalConfig } from '../../utils/config.js'

export const call: LocalCommandCall = async (_args, context) => {
  const enabled = !context.getAppState().verbose
  context.setAppState(prev => ({ ...prev, verbose: enabled }))
  // Persist so the choice survives a restart; --verbose still overrides it.
  saveGlobalConfig(current => ({ ...current, verbose: enabled }))
  return {
    type: 'text',
    value: enabled
      ? 'Verbose mode on: thinking, tool details and other internals are shown in full.'
      : 'Verbose mode off: thinking collapses to a preview. ctrl+o still opens the full transcript.',
  }
}
