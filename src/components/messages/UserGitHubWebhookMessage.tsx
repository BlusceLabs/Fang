import type { TextBlockParam } from '@anthropic-ai/sdk/resources/index.mjs'
import * as React from 'react'
import { Box, Text } from '../../ink.js'

type Props = {
  addMargin: boolean
  param: TextBlockParam
}

const OPEN_TAG = '<github-webhook-activity>'
const CLOSE_TAG = '</github-webhook-activity>'

type WebhookActivity = {
  event?: string
  action?: string
  repository?: string | { full_name?: string }
  sender?: string | { login?: string }
  title?: string
  body?: string
  url?: string
  html_url?: string
  [key: string]: unknown
}

function parseWebhookActivity(text: string): WebhookActivity | null {
  const start = text.indexOf(OPEN_TAG)
  const end = text.lastIndexOf(CLOSE_TAG)
  if (start === -1 || end === -1 || end < start) return null
  const raw = text.slice(start + OPEN_TAG.length, end).trim()
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object'
      ? (parsed as WebhookActivity)
      : null
  } catch {
    return null
  }
}

function repoName(repo: WebhookActivity['repository']): string | undefined {
  return typeof repo === 'string' ? repo : repo?.full_name
}

function actorName(sender: WebhookActivity['sender']): string | undefined {
  return typeof sender === 'string' ? sender : sender?.login
}

/** Renders inbound GitHub webhook activity as a compact one-liner. */
export function UserGitHubWebhookMessage({
  addMargin,
  param: { text },
}: Props): React.ReactNode {
  const activity = parseWebhookActivity(text)
  if (!activity) return null

  const event = activity.event ?? 'event'
  const action = activity.action ? ` · ${activity.action}` : ''
  const repo = repoName(activity.repository)
  const actor = actorName(activity.sender)
  const url = activity.html_url ?? activity.url
  const title = activity.title

  return (
    <Box flexDirection="column" marginTop={addMargin ? 1 : 0}>
      <Box>
        <Text color="suggestion">GitHub</Text>
        <Text> {event}{action}</Text>
        {repo && <Text dimColor> · {repo}</Text>}
        {actor && <Text dimColor> · @{actor}</Text>}
      </Box>
      {title && (
        <Box marginLeft={2}>
          <Text>{title}</Text>
        </Box>
      )}
      {url && (
        <Box marginLeft={2}>
          <Text dimColor>{url}</Text>
        </Box>
      )}
    </Box>
  )
}
