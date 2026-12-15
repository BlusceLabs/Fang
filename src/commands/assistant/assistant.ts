import * as React from 'react'
import { useEffect } from 'react'
import { join } from 'path'
import { getClaudeConfigHomeDir } from '../../utils/envUtils.js'

/**
 * Assistant install wizard (original not part of this snapshot). The default
 * directory matches the assistant's conventional location; the wizard
 * reports that installation is unavailable in this build.
 */
export async function computeDefaultInstallDir(): Promise<string> {
  return join(getClaudeConfigHomeDir(), 'assistant')
}

export function NewInstallWizard({
  defaultDir,
  onError,
}: {
  defaultDir: string
  onInstalled: (dir: string) => void
  onCancel: () => void
  onError: (message: string) => void
}): React.ReactNode {
  useEffect(() => {
    onError(
      `The assistant installer is not available in this build (target directory: ${defaultDir}).`,
    )
  }, [defaultDir, onError])
  return null
}
