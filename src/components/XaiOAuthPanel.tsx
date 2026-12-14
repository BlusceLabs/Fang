import React, { useEffect, useState } from 'react'
import { Box, Text } from '../ink.js'
import { Spinner } from './Spinner.js'
import { runXaiOAuthFlow } from '../services/oauth/xai.js'

/**
 * Runs the xAI / Grok OAuth login and reports progress.
 *
 * Renders the authorize URL (the browser is opened too), then waits for the
 * localhost callback. On success the tokens are stored and `onDone` fires.
 */
export function XaiOAuthPanel({
  onDone,
  onCancel,
}: {
  onDone(): void
  onCancel?(): void
}): React.ReactNode {
  const [url, setUrl] = useState<string | undefined>()
  const [error, setError] = useState<string | undefined>()

  useEffect(() => {
    let cancelled = false
    runXaiOAuthFlow({ onUrl: value => !cancelled && setUrl(value) })
      .then(() => {
        if (!cancelled) onDone()
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      cancelled = true
    }
  }, [onDone])

  if (error) {
    return (
      <Box flexDirection="column" gap={1} marginTop={1}>
        <Text color="error">Grok login failed</Text>
        <Text>{error}</Text>
        <Text dimColor>
          Use the API option with XAI_API_KEY if OAuth isn't available.
        </Text>
        {onCancel && <Text dimColor>Press Esc to go back.</Text>}
      </Box>
    )
  }

  return (
    <Box flexDirection="column" gap={1} marginTop={1}>
      <Box>
        <Spinner />
        <Text> Waiting for Grok login…</Text>
      </Box>
      {url ? (
        <Box flexDirection="column">
          <Text dimColor>If the browser didn't open, visit:</Text>
          <Text>{url}</Text>
        </Box>
      ) : (
        <Text dimColor>Preparing login…</Text>
      )}
    </Box>
  )
}
