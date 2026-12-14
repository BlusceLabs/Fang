/**
 * Resume a conversation from a ccshare link (ant-only).
 *
 * A ccshare id looks like `boris-20260311-211036` and is reachable at
 * https://go/ccshare/<id>. The endpoint returns the shared transcript as
 * JSONL (one transcript message per line).
 */
import axios from 'axios'
import type { LogOption, TranscriptMessage } from '../types/logs.js'
import { jsonParse, jsonStringify } from './slowOperations.js'

/** Matches ids like `boris-20260311-211036`. */
const CCSHARE_ID_PATTERN = /^[a-z0-9][a-z0-9-]*-[0-9]{8}-[0-9]{6}$/i

function getCcshareBaseUrl(): string {
  return process.env.CLAUDE_CODE_CCSHARE_BASE_URL ?? 'https://go/ccshare'
}

/**
 * Extract a ccshare id from a URL or bare id.
 * Returns null when the input isn't a ccshare reference.
 */
export function parseCcshareId(input: string): string | null {
  const fromUrl = /\/ccshare\/([^/?#\s]+)/i.exec(input)
  if (fromUrl?.[1]) return fromUrl[1]
  const trimmed = input.trim()
  return CCSHARE_ID_PATTERN.test(trimmed) ? trimmed : null
}

function parseTranscript(raw: unknown): TranscriptMessage[] {
  let entries: unknown[] = []
  if (typeof raw === 'string') {
    entries = raw
      .split(/\r?\n/)
      .filter(line => line.trim())
      .map(line => {
        try {
          return jsonParse(line)
        } catch {
          return null
        }
      })
      .filter(entry => entry !== null)
  } else if (Array.isArray(raw)) {
    entries = raw
  } else if (raw && typeof raw === 'object' && 'messages' in raw) {
    const messages = (raw as { messages?: unknown }).messages
    if (Array.isArray(messages)) entries = messages
  }

  return entries.filter((entry): entry is TranscriptMessage => {
    if (!entry || typeof entry !== 'object') return false
    const e = entry as Record<string, unknown>
    return (
      typeof e['type'] === 'string' &&
      typeof e['uuid'] === 'string' &&
      typeof e['timestamp'] === 'string'
    )
  })
}

function firstPromptOf(messages: TranscriptMessage[]): string {
  for (const message of messages) {
    if (message.type !== 'user') continue
    const content = message.message?.content
    if (typeof content === 'string') return content.slice(0, 200)
    if (Array.isArray(content)) {
      const text = content.find(block => block.type === 'text')
      if (text && text.type === 'text') return text.text.slice(0, 200)
    }
  }
  return ''
}

function buildLogOption(
  transcript: TranscriptMessage[],
  ccshareId: string,
): LogOption {
  const first = transcript[0]!
  const last = transcript.at(-1)!
  return {
    date: last.timestamp,
    messages: transcript,
    value: 0,
    created: new Date(first.timestamp),
    modified: new Date(last.timestamp),
    firstPrompt: firstPromptOf(transcript),
    messageCount: transcript.length,
    isSidechain: first.isSidechain,
    teamName: first.teamName,
    agentName: first.agentName,
    customTitle: `ccshare:${ccshareId}`,
    gitBranch: last.gitBranch,
    projectPath: first.cwd,
  }
}

/**
 * Fetch a shared transcript and turn it into a resumable LogOption.
 * Returns null when the share has no transcript entries.
 */
export async function loadCcshare(
  ccshareId: string,
): Promise<LogOption | null> {
  const response = await axios.get(
    `${getCcshareBaseUrl()}/${encodeURIComponent(ccshareId)}`,
    {
      headers: { Accept: 'application/jsonl, application/json, text/plain' },
      timeout: 15_000,
      maxRedirects: 5,
      transformResponse: [data => data],
    },
  )
  const transcript = parseTranscript(response.data)
  if (transcript.length === 0) return null
  return buildLogOption(transcript, ccshareId)
}

/** Serialize a LogOption's messages back to JSONL (for tests/tools). */
export function transcriptToJsonl(log: LogOption): string {
  return log.messages.map(message => jsonStringify(message)).join('\n')
}
