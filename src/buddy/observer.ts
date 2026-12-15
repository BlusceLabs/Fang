/**
 * Companion observer: watches the conversation and produces a short,
 * in-character reaction for the buddy sprite.
 *
 * Heuristic by design - this runs after every query, so it never makes a
 * model call. Reactions are throttled so the companion doesn't chatter.
 */
import type { Message } from '../types/message.js'
import { getCompanion } from './companion.js'

/** Minimum time between two reactions. */
const MIN_INTERVAL_MS = 30_000

const REACTIONS = {
  error: ['😬', '🩹', 'oof', '🫂'],
  success: ['🌱', '✨', 'nice', '🍀'],
  edit: ['✏️', '📝', '🛠️'],
  question: ['🤔', '👀', '❓'],
  idle: ['🌿', '☕', '…'],
} as const

const FRUSTRATION = /\b(?:broken|still (?:not|doesn't)|why (?:doesn't|isn't)|wtf|again)\b/i

let lastFiredAt = 0

function pick<T>(options: readonly T[]): T {
  return options[Math.floor(Math.random() * options.length)]!
}

function messageText(message: Message): string {
  if (message.type === 'user') {
    const content = message.message.content
    if (typeof content === 'string') return content
    return content
      .map(block =>
        block.type === 'text'
          ? block.text
          : block.type === 'tool_result'
            ? typeof block.content === 'string'
              ? block.content
              : ''
            : '',
      )
      .join('\n')
  }
  if (message.type === 'assistant') {
    return message.message.content
      .map(block => (block.type === 'text' ? block.text : ''))
      .join('\n')
  }
  return ''
}

function classify(messages: Message[]): keyof typeof REACTIONS | undefined {
  const recent = messages.slice(-6)
  if (recent.length === 0) return undefined

  let sawError = false
  let sawEdit = false
  let sawTool = false
  let userText = ''

  for (const message of recent) {
    const text = messageText(message)
    if (message.type === 'user') {
      userText += text
      sawError = sawError || /\b(?:error|failed|exception|traceback)\b/i.test(text)
    } else if (message.type === 'assistant') {
      for (const block of message.message.content) {
        if (block.type !== 'tool_use') continue
        sawTool = true
        if (/edit|write|notebook/i.test(block.name)) sawEdit = true
      }
    }
  }

  if (FRUSTRATION.test(userText) || sawError) return 'error'
  if (sawEdit) return 'edit'
  if (sawTool) return 'success'
  if (userText.trim().endsWith('?')) return 'question'
  return 'idle'
}

/**
 * Produce a reaction for the latest conversation state.
 * Throttled; resolves quietly when nothing should be said.
 */
export async function fireCompanionObserver(
  messages: Message[],
  onReaction: (reaction: string) => void,
): Promise<void> {
  if (Date.now() - lastFiredAt < MIN_INTERVAL_MS) return
  if (!getCompanion()) return

  const kind = classify(messages)
  if (!kind) return

  lastFiredAt = Date.now()
  onReaction(pick(REACTIONS[kind]))
}
