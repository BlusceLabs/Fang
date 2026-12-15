import { isInBundledMode } from 'src/utils/bundledMode.js'
import { getCurrentInstallationType } from 'src/utils/doctorDiagnostic.js'
import { isEnvTruthy } from 'src/utils/envUtils.js'
import { useStartupNotification } from './useStartupNotification.js'

const NPM_DEPRECATION_MESSAGE =
  'Fang has switched from npm to native installer. Run `fang install` or see https://docs.anthropic.com/en/docs/claude-code/getting-started for more options.'

export function useNpmDeprecationNotification(): void {
  useStartupNotification(async () => {
    if (
      isInBundledMode() ||
      isEnvTruthy(process.env.DISABLE_INSTALLATION_CHECKS)
    ) {
      return null
    }
    const installationType = await getCurrentInstallationType()
    // Only warn when actually installed through a package manager; running
    // from source reports 'development' or 'unknown'.
    if (
      installationType !== 'package-manager' &&
      installationType !== 'npm-local'
    ) {
      return null
    }
    return {
      timeoutMs: 15000,
      key: 'npm-deprecation-warning',
      text: NPM_DEPRECATION_MESSAGE,
      color: 'warning',
      priority: 'high',
    }
  })
}
