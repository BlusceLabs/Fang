import { homedir } from 'node:os'
import { join } from 'node:path'
import React, { useEffect, useState } from 'react'
import type { CommandResultDisplay } from 'src/commands.js'
import { logEvent } from 'src/services/analytics/index.js'
import { StatusIcon } from '../components/design-system/StatusIcon.js'
import { Box, render, Text } from '../ink.js'
import { isInBundledMode } from '../utils/bundledMode.js'
import { logForDebugging } from '../utils/debug.js'
import { env } from '../utils/env.js'
import { errorMessage } from '../utils/errors.js'
import {
  checkInstall,
  cleanupNpmInstallations,
  cleanupShellAliases,
} from '../utils/nativeInstaller/index.js'
import {
  getLatestReleaseVersion,
  installReleaseVersion,
} from '../utils/releaseUpdater.js'
import { ensureScraplingInstalled } from '../services/scrapling/setup.js'
import {
  getInitialSettings,
  updateSettingsForSource,
} from '../utils/settings/settings.js'

interface InstallProps {
  onDone: (result: string, options?: { display?: CommandResultDisplay }) => void
  force?: boolean
  target?: string // 'latest', 'stable', or version like '1.0.34'
}

type InstallState =
  | { type: 'checking' }
  | { type: 'cleaning-npm' }
  | { type: 'installing'; version: string }
  | { type: 'setting-up' }
  | { type: 'installing-scrapling'; message?: string }
  | { type: 'set-up'; messages: string[] }
  | { type: 'success'; version: string; setupMessages?: string[] }
  | { type: 'error'; message: string; warnings?: string[] }

function getInstallationPath(): string {
  if (isInBundledMode()) {
    return process.execPath
  }
  const isWindows = env.platform === 'win32'
  const homeDir = homedir()
  if (isWindows) {
    return join(homeDir, '.fang', 'bin', 'fang.exe').replace(/\//g, '\\')
  }
  return join(homeDir, '.fang', 'bin', 'fang')
}

function SetupNotes({ messages }: { messages: string[] }): React.ReactNode {
  if (messages.length === 0) return null

  return (
    <Box flexDirection="column" gap={0} marginBottom={1}>
      <Box>
        <Text color="warning">
          <StatusIcon status="warning" withSpace />
          Setup notes:
        </Text>
      </Box>
      {messages.map((message, index) => (
        <Box key={index} marginLeft={2}>
          <Text dimColor>• {message}</Text>
        </Box>
      ))}
    </Box>
  )
}

function Install({ onDone, force, target }: InstallProps): React.ReactNode {
  const [state, setState] = useState<InstallState>({ type: 'checking' })

  useEffect(() => {
    async function run() {
      try {
        logForDebugging(
          `Install: Starting installation process (force=${force}, target=${target})`,
        )

        // Install native build first
        const channelOrVersion =
          target || getInitialSettings()?.autoUpdatesChannel || 'latest'
        setState({ type: 'installing', version: channelOrVersion })

        const resolvedVersion =
          channelOrVersion === 'latest' || channelOrVersion === 'stable'
            ? await getLatestReleaseVersion(channelOrVersion)
            : channelOrVersion.replace(/^v/, '')

        if (!resolvedVersion) {
          throw new Error(
            `Could not resolve a Fang release for "${channelOrVersion}". Check your connection and try again.`,
          )
        }

        const alreadyInstalled = isInBundledMode() && MACRO.VERSION === resolvedVersion
        logForDebugging(
          `Install: resolved=${resolvedVersion} force=${force} alreadyInstalled=${alreadyInstalled}`,
        )
        const result = alreadyInstalled && !force
          ? { latestVersion: resolvedVersion, wasUpdated: false, lockFailed: false }
          : await installReleaseVersion(resolvedVersion)

        if (result.lockFailed) {
          throw new Error(
            'Could not install - another process is currently installing Fang. Please try again in a moment.',
          )
        }
        if (!result.wasUpdated && !alreadyInstalled) {
          throw new Error(
            'Could not install this release (only bundled Fang installs can be replaced in place).',
          )
        }

        if (!result.wasUpdated) {
          logForDebugging('Install: Already up to date')
        }

        // Set up launcher and shell integration
        setState({ type: 'setting-up' })
        const setupMessages = await checkInstall(true)

        logForDebugging(
          `Install: Setup launcher completed with ${setupMessages.length} messages`,
        )
        if (setupMessages.length > 0) {
          setupMessages.forEach(msg =>
            logForDebugging(`Install: Setup message: ${msg.message}`),
          )
        }

        // Provision optional runtime requirements (the Scrapling web fetcher).
        // Best-effort: a failure here never fails the Fang install.
        setState({ type: 'installing-scrapling' })
        const scraplingResult = await ensureScraplingInstalled({
          force,
          onProgress: message =>
            setState({ type: 'installing-scrapling', message }),
        })
        const scraplingNotes = scraplingResult.message
          ? [scraplingResult.message]
          : []
        logForDebugging(
          `Install: Scrapling setup ${scraplingResult.status}${
            scraplingResult.message ? ` - ${scraplingResult.message}` : ''
          }`,
        )

        // Now that native installation succeeded, clean up old npm installations
        logForDebugging(
          'Install: Cleaning up npm installations after successful install',
        )
        const { removed, errors, warnings } = await cleanupNpmInstallations()

        if (removed > 0) {
          logForDebugging(`Cleaned up ${removed} npm installation(s)`)
        }

        if (errors.length > 0) {
          logForDebugging(`Cleanup errors: ${errors.join(', ')}`)
          // Continue despite cleanup errors - native install already succeeded
        }

        // Clean up old shell aliases
        const aliasMessages = await cleanupShellAliases()
        if (aliasMessages.length > 0) {
          logForDebugging(
            `Shell alias cleanup: ${aliasMessages.map(m => m.message).join('; ')}`,
          )
        }

        // Log success event
        logEvent('tengu_claude_install_command', {
          has_version: result.latestVersion ? 1 : 0,
          forced: force ? 1 : 0,
        })

        // If user explicitly specified a channel, save it to settings
        if (target === 'latest' || target === 'stable') {
          updateSettingsForSource('userSettings', {
            autoUpdatesChannel: target,
          })
          logForDebugging(
            `Install: Saved autoUpdatesChannel=${target} to user settings`,
          )
        }

        // Combine all warning/info messages (convert SetupMessage to string)
        const allWarnings = [...warnings, ...aliasMessages.map(m => m.message)]

        // Check if there were any setup errors or notes
        const setupNotes = [
          ...setupMessages.map(m => m.message),
          ...scraplingNotes,
        ]
        if (setupNotes.length > 0) {
          setState({
            type: 'set-up',
            messages: setupNotes,
          })
          // Still mark as success but show both setup messages and cleanup warnings
          setTimeout(setState, 2000, {
            type: 'success' as const,
            version: result.latestVersion || 'current',
            setupMessages: [...setupNotes, ...allWarnings],
          })
        } else {
          // No setup messages, go straight to success (but still show cleanup warnings if any)
          logForDebugging('Install: Shell PATH already configured')
          setState({
            type: 'success',
            version: result.latestVersion || 'current',
            setupMessages: allWarnings.length > 0 ? allWarnings : undefined,
          })
        }
      } catch (error) {
        logForDebugging(`Install command failed: ${error}`, {
          level: 'error',
        })
        setState({
          type: 'error',
          message: errorMessage(error),
        })
      }
    }

    void run()
  }, [force, target])

  useEffect(() => {
    if (state.type === 'success') {
      // Give success message time to render before exiting
      setTimeout(
        onDone,
        2000,
        'Fang installation completed successfully',
        {
          display: 'system' as const,
        },
      )
    } else if (state.type === 'error') {
      // Give error message time to render before exiting
      setTimeout(onDone, 3000, 'Fang installation failed', {
        display: 'system' as const,
      })
    }
  }, [state, onDone])

  return (
    <Box flexDirection="column" marginTop={1}>
      {state.type === 'checking' && (
        <Text color="claude">Checking installation status...</Text>
      )}

      {state.type === 'cleaning-npm' && (
        <Text color="warning">Cleaning up old npm installations...</Text>
      )}

      {state.type === 'installing' && (
        <Text color="claude">
          Installing Fang native build {state.version}...
        </Text>
      )}

      {state.type === 'setting-up' && (
        <Text color="claude">Setting up launcher and shell integration...</Text>
      )}

      {state.type === 'installing-scrapling' && (
        <Text color="claude">
          {state.message ?? 'Installing web-fetch dependencies (Scrapling)...'}
        </Text>
      )}

      {state.type === 'set-up' && <SetupNotes messages={state.messages} />}

      {state.type === 'success' && (
        <Box flexDirection="column" gap={1}>
          <Box>
            <StatusIcon status="success" withSpace />
            <Text color="success" bold>
              Fang successfully installed!
            </Text>
          </Box>
          <Box marginLeft={2} flexDirection="column" gap={1}>
            {state.version !== 'current' && (
              <Box>
                <Text dimColor>Version: </Text>
                <Text color="claude">{state.version}</Text>
              </Box>
            )}
            <Box>
              <Text dimColor>Location: </Text>
              <Text color="text">{getInstallationPath()}</Text>
            </Box>
          </Box>
          <Box marginLeft={2} flexDirection="column" gap={1}>
            <Box marginTop={1}>
              <Text dimColor>Next: Run </Text>
              <Text color="claude" bold>
                fang --help
              </Text>
              <Text dimColor> to get started</Text>
            </Box>
          </Box>
          {state.setupMessages && <SetupNotes messages={state.setupMessages} />}
        </Box>
      )}

      {state.type === 'error' && (
        <Box flexDirection="column" gap={1}>
          <Box>
            <StatusIcon status="error" withSpace />
            <Text color="error">Installation failed</Text>
          </Box>
          <Text color="error">{state.message}</Text>
          <Box marginTop={1}>
            <Text dimColor>Try running with --force to override checks</Text>
          </Box>
        </Box>
      )}
    </Box>
  )
}

// This is only used from cli.tsx, not as a slash command
export const install = {
  type: 'local-jsx' as const,
  name: 'install',
  description: 'Install Fang native build',
  argumentHint: '[options]',
  async call(
    onDone: (
      result: string,
      options?: { display?: CommandResultDisplay },
    ) => void,
    _context: unknown,
    args: string[],
  ) {
    // Parse arguments
    const force = args.includes('--force')
    const nonFlagArgs = args.filter(arg => !arg.startsWith('--'))
    const target = nonFlagArgs[0] // 'latest', 'stable', or version like '1.0.34'

    const { unmount } = await render(
      <Install
        onDone={(result, options) => {
          unmount()
          onDone(result, options)
        }}
        force={force}
        target={target}
      />,
    )
  },
}
