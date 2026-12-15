/**
 * HISTORY_SNIP projection: maps the full transcript (kept for the UI) to the
 * view the model should see, with snipped messages removed.
 */
import type { UUID } from 'crypto'
import type {
  Message,
  SystemSnipBoundaryMessage,
} from '../../types/message.js'

/** Type guard: is this a snip boundary marker? */
export function isSnipBoundaryMessage(
  message: { type: string; subtype?: string },
): message is SystemSnipBoundaryMessage {
  return message.type === 'system' && message.subtype === 'snip_boundary'
}

/**
 * Project a message list through all snip boundaries: every message whose
 * UUID was snipped is dropped.
 */
export function projectSnippedView(messages: Message[]): Message[] {
  const snipped = new Set<UUID>()
  for (const message of messages) {
    if (!isSnipBoundaryMessage(message)) continue
    for (const uuid of message.snipMetadata?.snippedMessageUuids ?? []) {
      snipped.add(uuid)
    }
  }
  if (snipped.size === 0) return messages
  return messages.filter(message => !snipped.has(message.uuid))
}
