/**
 * Assistant-mode session transcript.
 *
 * In assistant mode (KAIROS) the agent appends to a date-named daily log
 * instead of maintaining MEMORY.md live. This module writes reduced
 * conversation segments into that log (after compaction and on date change)
 * so the nightly /dream skill can distill them.
 */
import { appendFile, mkdir } from 'fs/promises'
import { dirname } from 'path'
import { getAutoMemDailyLogPath } from '../../memdir/paths.js'
import type { Message } from '../../types/message.js'
import { logForDebugging } from '../../utils/debug.js'

/** Max characters kept per message. */
const MAX_MESSAGE_CHARS = 2_000
/** Max characters kept per written segment. */
const MAX_SEGMENT_CHARS = 40_000

function formatMessage(message: Message): string | null {
  if (message.type === 'assistant') {
    const text = message.message.content
      .map(block =>
        block.type === 'text'
          ? block.text
          : block.type === 'tool_use'
            ? `[tool: ${block.name}]`
            : '',
      )
      .filter(Boolean)
      .join('\n')
    if (!text.trim()) return null
    return `**assistant** (${message.timestamp}):\n${text.slice(0, MAX_MESSAGE_CHARS)}`
  }
  if (message.type === 'user') {
    const content = message.message.content
    const text =
      typeof content === 'string'
        ? content
        : content
            .map(block =>
              block.type === 'text'
                ? block.text
                : block.type === 'tool_result'
                  ? '[tool result]'
                  : '',
            )
            .filter(Boolean)
            .join('\n')
    if (!text.trim()) return null
    return `**user** (${message.timestamp}):\n${text.slice(0, MAX_MESSAGE_CHARS)}`
  }
  if (message.type === 'system' && message.subtype === 'compact_boundary') {
    return `**compaction** (${message.timestamp}): conversation summarized`
  }
  return null
}

/**
 * Append a reduced transcript segment for the given messages to the daily
 * log. Errors are logged and swallowed (fire-and-forget callers).
 */
export async function writeSessionTranscriptSegment(
  messages: Message[],
  date: Date = new Date(),
): Promise<void> {
  try {
    const lines = messages
      .map(formatMessage)
      .filter((line): line is string => line !== null)
    if (lines.length === 0) return

    let segment = lines.join('\n\n')
    if (segment.length > MAX_SEGMENT_CHARS) {
      segment = segment.slice(-MAX_SEGMENT_CHARS)
    }

    const path = getAutoMemDailyLogPath(date)
    await mkdir(dirname(path), { recursive: true })
    await appendFile(
      path,
      `\n\n## Session segment (${new Date().toISOString()})\n\n${segment}\n`,
      'utf8',
    )
  } catch (error) {
    logForDebugging(`[session-transcript] write failed: ${error}`)
  }
}

/**
 * Flush messages to their per-day files when the calendar date changes.
 * Buckets by each message's own timestamp so a multi-day gap flushes every
 * day correctly.
 */
export function flushOnDateChange(
  messages: Message[],
  _currentDate: string,
): void {
  const byDay = new Map<string, { date: Date; messages: Message[] }>()
  for (const message of messages) {
    const day = message.timestamp.slice(0, 10)
    if (!day) continue
    const entry = byDay.get(day) ?? { date: new Date(day), messages: [] }
    entry.messages.push(message)
    byDay.set(day, entry)
  }
  for (const { date, messages: dayMessages } of byDay.values()) {
    void writeSessionTranscriptSegment(dayMessages, date)
  }
}
