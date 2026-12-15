/**
 * View projection for context collapse: maps the full message history to the
 * messages the model actually sees, replacing each archived span with its
 * summary placeholder.
 */
import type { UUID } from 'crypto'
import type { Message } from '../../types/message.js'
import { getCommits } from './persist.js'

function summaryPlaceholderMessage(
  summaryUuid: string,
  summaryContent: string,
  timestamp: string,
): Message {
  return {
    type: 'user',
    message: { role: 'user', content: summaryContent },
    uuid: summaryUuid as UUID,
    timestamp,
    isMeta: true,
  }
}

/**
 * Apply all committed collapses to a message list.
 *
 * Each commit archives the span [firstArchivedUuid, lastArchivedUuid]; that
 * span is replaced by a single summary placeholder. Commits whose span no
 * longer exists in the list (e.g. trimmed history) are ignored.
 */
export function projectView(messages: Message[]): Message[] {
  const commits = getCommits()
  if (commits.length === 0) return messages

  const commitByFirst = new Map<string, (typeof commits)[number]>()
  for (const commit of commits) {
    commitByFirst.set(commit.firstArchivedUuid, commit)
  }

  const result: Message[] = []
  let i = 0
  while (i < messages.length) {
    const message = messages[i]!
    const commit = commitByFirst.get(message.uuid)
    if (!commit) {
      result.push(message)
      i++
      continue
    }

    // Find the end of the archived span.
    let end = i
    while (end < messages.length && messages[end]!.uuid !== commit.lastArchivedUuid) {
      end++
    }
    if (end >= messages.length) {
      // Stale commit (span trimmed away) - keep the message as-is.
      result.push(message)
      i++
      continue
    }

    result.push(
      summaryPlaceholderMessage(
        commit.summaryUuid,
        commit.summaryContent,
        message.timestamp,
      ),
    )
    i = end + 1
  }
  return result
}
