import { readFile, stat } from 'fs/promises'

export type ParsedToolCall = {
  id?: string
  name: string
  input: string
  output?: string
  error?: string
}

export type ParsedMessage = {
  messageId: string
  type: 'user' | 'assistant'
  timestamp: string
  text: string
  calls: ParsedToolCall[]
  isMeta: boolean
}

export type ParsedSession = {
  sessionId: string
  filePath: string
  directory: string
  title: string
  customTitle?: string
  summary?: string
  gitBranch?: string
  createdMs: number
  updatedMs: number
  created: string
  updated: string
  messages: ParsedMessage[]
}

const MAX_TOOL_INPUT_CHARS = 8_000
const MAX_TOOL_OUTPUT_CHARS = 12_000

function cap(value: string, max: number): string {
  if (value.length <= max) return value
  return `${value.slice(0, max)}\n…[truncated ${value.length - max} chars]`
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function stringifyInput(value: unknown): string {
  if (value === undefined) return '{}'
  try {
    return cap(JSON.stringify(value) ?? '{}', MAX_TOOL_INPUT_CHARS)
  } catch {
    return '{}'
  }
}

function toolResultText(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    const parts: string[] = []
    for (const item of value) {
      const block = asRecord(item)
      if (block && block.type === 'text' && typeof block.text === 'string') {
        parts.push(block.text)
      } else if (typeof item === 'string') {
        parts.push(item)
      }
    }
    return parts.join('\n')
  }
  return ''
}

function textFromContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const item of content) {
    if (typeof item === 'string') {
      parts.push(item)
      continue
    }
    const block = asRecord(item)
    if (block && block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text)
    }
  }
  return parts.join('\n\n')
}

export function formatTime(ms: number): string {
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) return ''
  return date.toISOString().slice(0, 16).replace('T', ' ')
}

function timestampMs(value: unknown): number | undefined {
  if (typeof value !== 'string' || !value) return undefined
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? undefined : ms
}

function titlePreview(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, 160)
}

/**
 * Parse one session JSONL file. When `withMessages` is false only metadata is
 * extracted (cheaper for listing). The active conversation branch is followed
 * from the last user/assistant entry through parentUuid; falls back to file
 * order for old transcripts without parent links.
 */
export async function parseSessionFile(
  filePath: string,
  sessionId: string,
  options: { withMessages: boolean },
): Promise<ParsedSession> {
  const [text, info] = await Promise.all([
    readFile(filePath, 'utf8'),
    stat(filePath),
  ])

  let directory = ''
  let customTitle: string | undefined
  let summary: string | undefined
  let aiTitle: string | undefined
  let gitBranch: string | undefined
  let firstTimestampMs: number | undefined
  let firstPrompt = ''
  let hasParentLinks = false

  const byUuid = new Map<string, Record<string, unknown>>()
  const ordered: Record<string, unknown>[] = []

  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      continue
    }
    const entry = asRecord(parsed)
    if (!entry) continue
    const entryType = typeof entry.type === 'string' ? entry.type : ''
    if (!directory && typeof entry.cwd === 'string' && entry.cwd) {
      directory = entry.cwd
    }
    if (!gitBranch && typeof entry.gitBranch === 'string' && entry.gitBranch) {
      gitBranch = entry.gitBranch
    }
    if (entryType === 'custom-title' && typeof entry.customTitle === 'string') {
      customTitle = entry.customTitle
    } else if (entryType === 'summary' && typeof entry.summary === 'string') {
      summary = entry.summary
    } else if (entryType === 'ai-title' && typeof entry.aiTitle === 'string') {
      aiTitle = entry.aiTitle
    }

    const uuid = typeof entry.uuid === 'string' ? entry.uuid : undefined
    if (uuid) byUuid.set(uuid, entry)
    if (entryType !== 'user' && entryType !== 'assistant') continue

    if (uuid) ordered.push(entry)
    const ts = timestampMs(entry.timestamp)
    if (ts !== undefined && (firstTimestampMs === undefined || ts < firstTimestampMs)) {
      firstTimestampMs = ts
    }
    if (entry.parentUuid !== null && entry.parentUuid !== undefined) {
      hasParentLinks = true
    }
    if (!firstPrompt && entryType === 'user' && entry.isMeta !== true) {
      const message = asRecord(entry.message)
      const contentText = textFromContent(message?.content)
      if (contentText.trim()) firstPrompt = titlePreview(contentText)
    }
  }

  const mtimeMs = info.mtimeMs
  const createdMs =
    firstTimestampMs ?? (Number.isFinite(info.birthtimeMs) ? info.birthtimeMs : mtimeMs)
  const title =
    customTitle ||
    summary ||
    aiTitle ||
    firstPrompt ||
    '(untitled)'

  const base: ParsedSession = {
    sessionId,
    filePath,
    directory,
    title,
    ...(customTitle ? { customTitle } : {}),
    ...(summary ? { summary } : {}),
    ...(gitBranch ? { gitBranch } : {}),
    createdMs,
    updatedMs: mtimeMs,
    created: formatTime(createdMs),
    updated: formatTime(mtimeMs),
    messages: [],
  }
  if (!options.withMessages || ordered.length === 0) return base

  let chosen = ordered
  if (hasParentLinks && ordered.length > 1) {
    const chain: Record<string, unknown>[] = []
    const seen = new Set<string>()
    const leaf = ordered.at(-1)
    const leafUuid = leaf && typeof leaf.uuid === 'string' ? leaf.uuid : undefined
    let current = leafUuid ? byUuid.get(leafUuid) : undefined
    while (current) {
      const uuid = typeof current.uuid === 'string' ? current.uuid : ''
      if (!uuid || seen.has(uuid)) break
      seen.add(uuid)
      chain.push(current)
      current =
        typeof current.parentUuid === 'string'
          ? byUuid.get(current.parentUuid)
          : undefined
    }
    chain.reverse()
    if (chain.length > 1) {
      chosen = chain.filter(
        entry => entry.type === 'user' || entry.type === 'assistant',
      )
    }
  }

  const messages: ParsedMessage[] = []
  const callsById = new Map<string, ParsedToolCall>()

  for (const entry of chosen) {
    const entryType = entry.type
    if (entryType !== 'user' && entryType !== 'assistant') continue
    const message = asRecord(entry.message)
    if (!message) continue
    const messageId = typeof entry.uuid === 'string' ? entry.uuid : ''
    if (!messageId) continue
    const timestamp = typeof entry.timestamp === 'string' ? entry.timestamp : ''
    const isMeta = entry.isMeta === true
    const content = message.content

    if (entryType === 'assistant') {
      const text = textFromContent(content)
      const calls: ParsedToolCall[] = []
      if (Array.isArray(content)) {
        for (const item of content) {
          const block = asRecord(item)
          if (!block || block.type !== 'tool_use') continue
          const name = typeof block.name === 'string' ? block.name : 'tool'
          const id = typeof block.id === 'string' ? block.id : undefined
          const call: ParsedToolCall = {
            ...(id ? { id } : {}),
            name,
            input: stringifyInput(block.input),
          }
          calls.push(call)
          if (id) callsById.set(id, call)
        }
      }
      if (!text.trim() && calls.length === 0) continue
      messages.push({
        messageId,
        type: 'assistant',
        timestamp,
        text,
        calls,
        isMeta,
      })
      continue
    }

    if (Array.isArray(content)) {
      for (const item of content) {
        const block = asRecord(item)
        if (!block || block.type !== 'tool_result') continue
        const toolUseId =
          typeof block.tool_use_id === 'string' ? block.tool_use_id : undefined
        if (!toolUseId) continue
        const call = callsById.get(toolUseId)
        if (!call) continue
        const resultText = cap(
          toolResultText(block.content),
          MAX_TOOL_OUTPUT_CHARS,
        )
        call.output = resultText
        if (block.is_error === true) {
          call.error = resultText || 'Tool returned an error'
        }
      }
    }
    const text = textFromContent(content)
    if (!text.trim()) continue
    messages.push({
      messageId,
      type: 'user',
      timestamp,
      text,
      calls: [],
      isMeta,
    })
  }

  return { ...base, messages }
}
