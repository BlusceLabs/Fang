import * as React from 'react'
import { Box, Text } from '../../ink.js'
import { useAppState } from '../../state/AppState.js'

/**
 * Sticky web-browser panel (WEB_BROWSER_TOOL, codename "bagel").
 *
 * The browser tool drives the actual page; this panel only mirrors the
 * session state kept in AppState: whether a browser session is active, the
 * current URL and the user's panel-visibility toggle.
 */
export function WebBrowserPanel(): React.ReactNode {
  const active = useAppState(s => s.bagelActive ?? false)
  const visible = useAppState(s => s.bagelPanelVisible ?? false)
  const url = useAppState(s => s.bagelUrl)

  if (!visible) return null

  return (
    <Box
      borderStyle="round"
      borderColor="ide"
      flexDirection="column"
      paddingX={1}
    >
      <Box justifyContent="space-between">
        <Text bold>Web browser</Text>
        <Text dimColor>{active ? 'active' : 'idle'}</Text>
      </Box>
      <Text dimColor>{url ?? 'No page open'}</Text>
      {!active && (
        <Text dimColor>
          Ask Fang to browse a page to start a browser session.
        </Text>
      )}
    </Box>
  )
}
