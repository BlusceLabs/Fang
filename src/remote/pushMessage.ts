/**
 * Push notification message sizing.
 *
 * Phone clients receive one small JSON object per notification. The relay's
 * box limit means a message is at most PUSH_MESSAGE_MAX_BYTES of UTF-8, and
 * the sender cuts it in a fixed order so the most useful parts survive. The
 * full version is always fetchable by id, so a cut message is a pointer, not
 * lost data.
 *
 * Fang does not yet have a push relay in this checkout; this module is the
 * format-independent part: the envelope and the ordered trimming.
 */

export const PUSH_MESSAGE_MAX_BYTES = 2600

export type PushMessageType = 'permission' | 'form' | 'turn' | 'plugin'

export type PushMessageData = {
  truncated?: true
  [key: string]: unknown
}

export type PushMessage = {
  v: 1
  type: PushMessageType
  /** Opaque, unique only within one server: a later message with the same id replaces it. */
  id: string
  /** When the event happened, in ms since the epoch. */
  time: number
  sessionID?: string
  directory?: string
  /** True when the notification needs the person, such as a permission or form. */
  attention?: boolean
  title: string
  body: string
  data: PushMessageData
}

export type PushClear = {
  v: 1
  type: 'clear'
  ids: string[]
  time: number
}

const encoder = new TextEncoder()

/** UTF-8 size of a message as it goes on the wire. */
export function pushMessageBytes(message: PushMessage | PushClear): number {
  return encoder.encode(JSON.stringify(message)).length
}

/**
 * Cut a message until it fits `maxBytes`, following the documented order:
 *
 *   1. `inlineReply`      2. `text`          3. `error.message`
 *   4. `resources`        5. option descriptions
 *   6. field descriptions 7. reduce `data` to its essentials
 *
 * `title`, `body`, `id` and `time` are never cut. A shortened value ends in
 * an ellipsis; a value that cannot fit even as an ellipsis is left out
 * instead. Whenever something in `data` was cut or left out,
 * `data.truncated` is true so the client fetches the full version.
 */
export function fitPushMessage(
  input: PushMessage,
  maxBytes: number = PUSH_MESSAGE_MAX_BYTES,
): PushMessage {
  const message: PushMessage = structuredClone(input)
  const fits = () => pushMessageBytes(message) <= maxBytes
  if (fits()) return message

  // Everything below is a cut, so the marker counts toward the size from
  // here on: clients fetch the full version when they see it.
  message.data.truncated = true

  // 1. inlineReply
  if (message.data.inlineReply !== undefined) {
    delete message.data.inlineReply
    if (fits()) return message
  }

  // 2. text
  if (message.data.text !== undefined) {
    delete message.data.text
    if (fits()) return message
  }

  // 3. error.message, cut from its end
  const error = asRecord(message.data.error)
  if (error && typeof error.message === 'string') {
    const shortened = shrinkString(error.message, candidate => {
      error.message = candidate
    }, fits)
    if (shortened === undefined) delete error.message
    if (fits()) return message
  }

  // 4. resources in order while they fit; the next is shortened or left out
  if (Array.isArray(message.data.resources)) {
    fitResources(message, fits)
    if (fits()) return message
  }

  // 5. option descriptions
  for (const field of fieldsOf(message)) {
    for (const option of optionsOf(field)) {
      delete option.description
    }
  }
  if (fits()) return message

  // 6. field descriptions, cut from their end
  for (const field of fieldsOf(message)) {
    if (typeof field.description !== 'string') continue
    const shortened = shrinkString(field.description, candidate => {
      field.description = candidate
    }, fits)
    if (shortened === undefined) delete field.description
    if (fits()) return message
  }

  // 7. reduce data to its essentials and drop the directory
  const essentials: PushMessageData = {}
  for (const key of [
    'requestID',
    'formID',
    'replySessionID',
    'messageID',
    'idleMessageID',
    'kind',
    'fieldCount',
    'decisions',
    'outcome',
    'background',
  ]) {
    if (message.data[key] !== undefined) essentials[key] = message.data[key]
  }
  essentials.truncated = true
  message.data = essentials
  delete message.directory

  return message
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

type PushField = {
  description?: string
  options?: Array<{ description?: string; [key: string]: unknown }>
  [key: string]: unknown
}

function fieldsOf(message: PushMessage): PushField[] {
  const fields = message.data.fields
  return Array.isArray(fields) ? (fields as PushField[]) : []
}

function optionsOf(field: PushField) {
  return Array.isArray(field.options) ? field.options : []
}

/**
 * Shorten a string from its end until the message fits. Returns the kept
 * prefix length, or undefined when not even an ellipsis fits.
 */
function shrinkString(
  value: string,
  set: (candidate: string) => void,
  fits: () => boolean,
): number | undefined {
  const chars = Array.from(value)
  let best = -1
  let low = 0
  let high = chars.length - 1
  while (low <= high) {
    const mid = (low + high) >> 1
    set(mid === 0 ? '…' : chars.slice(0, mid).join('') + '…')
    if (fits()) {
      best = mid
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  if (best <= 0) return undefined
  set(chars.slice(0, best).join('') + '…')
  return best
}

function fitResources(message: PushMessage, fits: () => boolean): void {
  const resources = (message.data.resources as unknown[]).map(String)
  const kept: string[] = []
  for (const resource of resources) {
    kept.push(resource)
    message.data.resources = [...kept]
    if (fits()) continue

    // Shorten this one; if even an ellipsis won't fit, drop it and the rest.
    const shortened = shrinkString(resource, candidate => {
      kept[kept.length - 1] = candidate
      message.data.resources = [...kept]
    }, fits)
    if (shortened === undefined) kept.pop()
    break
  }
  message.data.resources = kept
}
