/**
 * Best-effort scrubbing of stored environment secrets from text and values.
 *
 * The redactor is built from the resolved secrets (global + project) plus
 * values that were rotated or removed during this process's lifetime, so a
 * secret that already leaked into an earlier tool result is still scrubbed
 * from later output.
 *
 * This is a safety net, not a guarantee: a transformed secret (encrypted,
 * hashed, split across chunks in a way no variant covers, or re-encoded in a
 * format not listed in `variants`) can still slip through.
 */

const MIN_SECRET_LENGTH = 6
const MAX_NEEDLE_LENGTH = 100_000
const MAX_NEEDLES = 256
// Values longer than this are matched with plain string replacement instead of
// a single alternation regex, which keeps large certificates/tokens from
// bloating the pattern.
const LONG_NEEDLE_THRESHOLD = 1024
const MAX_LONG_NEEDLES = 32

export type Redactor = {
  readonly active: boolean
  /** Replace every known secret variant in `input`. */
  readonly text: (input: string) => string
  /** Deep-walk strings (and plain-object keys) in `input`, replacing secrets. */
  readonly value: <T>(input: T) => T
}

const noop: Redactor = {
  active: false,
  text: input => input,
  value: <T>(input: T): T => input,
}

export type RetiredSecret = {
  readonly name: string
  readonly value: string
}

export function createRedactor(
  secrets: Readonly<Record<string, string>>,
  retired: ReadonlyArray<RetiredSecret> = [],
): Redactor {
  const shortNeedles = new Map<string, string>()
  const longNeedles: Array<[needle: string, replacement: string]> = []
  const longValues = new Set<string>()

  const register = (name: string, raw: string): void => {
    if (shortNeedles.size + longNeedles.length >= MAX_NEEDLES) return
    // A value this short would only produce noisy base64 variants; leave it
    // alone rather than redact unrelated text.
    if (raw.trim().length < MIN_SECRET_LENGTH) return
    const replacement = `[REDACTED:${name}]`
    for (const candidate of variants(raw)) {
      if (candidate.length < MIN_SECRET_LENGTH) continue
      if (candidate.length > MAX_NEEDLE_LENGTH) continue
      if (candidate.length > LONG_NEEDLE_THRESHOLD) {
        if (longNeedles.length >= MAX_LONG_NEEDLES) continue
        if (longValues.has(candidate)) continue
        longValues.add(candidate)
        longNeedles.push([candidate, replacement])
      } else if (!shortNeedles.has(candidate)) {
        shortNeedles.set(candidate, replacement)
      }
    }
  }

  for (const [name, raw] of Object.entries(secrets)) register(name, raw)
  for (const entry of retired) register(entry.name, entry.value)

  if (shortNeedles.size === 0 && longNeedles.length === 0) return noop

  // Longest first so a longer secret wins over any shorter substring.
  longNeedles.sort((a, b) => b[0].length - a[0].length)
  const ordered = Array.from(shortNeedles.keys()).sort(
    (a, b) => b.length - a.length,
  )
  const pattern =
    ordered.length > 0
      ? new RegExp(ordered.map(escapeRegExp).join('|'), 'g')
      : null

  const text = (input: string): string => {
    if (input.length < MIN_SECRET_LENGTH) return input
    let result = input
    for (const [needle, replacement] of longNeedles) {
      if (!result.includes(needle)) continue
      result = result.split(needle).join(replacement)
    }
    return pattern === null
      ? result
      : result.replace(pattern, match => shortNeedles.get(match) ?? '[REDACTED]')
  }

  return {
    active: true,
    text,
    value: <T>(input: T): T => walk(input, text, new WeakSet()) as T,
  }
}

/**
 * Variants a secret commonly takes once it has been printed: the raw value,
 * base64 (with and without padding/newline), JSON-escaped, and URL-encoded.
 * A command as ordinary as `echo "$KEY" | base64` must not defeat the
 * redactor.
 */
function variants(raw: string): string[] {
  const result = new Set<string>()
  const add = (candidate: string): void => {
    if (candidate.length >= MIN_SECRET_LENGTH) result.add(candidate)
  }

  add(raw)

  const bytes = Buffer.from(raw, 'utf8')
  add(bytes.toString('base64'))
  add(bytes.toString('base64url'))
  // `echo "$KEY" | base64` includes the trailing newline.
  add(Buffer.from(`${raw}\n`, 'utf8').toString('base64'))

  const jsonEscaped = JSON.stringify(raw).slice(1, -1)
  if (jsonEscaped !== raw) add(jsonEscaped)

  const encoded = encodeURIComponent(raw)
  if (encoded !== raw) {
    add(encoded)
    const lowerHex = encoded.replace(/%[0-9A-F]{2}/g, seq => seq.toLowerCase())
    if (lowerHex !== encoded) add(lowerHex)
  }

  return Array.from(result)
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function isPlainObject(value: object): value is Record<string, unknown> {
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * Returns `input` unchanged when nothing matched, so callers can cheaply
 * detect whether a redaction happened by identity.
 */
function walk(
  input: unknown,
  text: (value: string) => string,
  seen: WeakSet<object>,
): unknown {
  if (typeof input === 'string') return text(input)
  if (typeof input !== 'object' || input === null) return input
  if (seen.has(input)) return input

  if (Array.isArray(input)) {
    seen.add(input)
    let changed = false
    const next = input.map(item => {
      const scrubbed = walk(item, text, seen)
      if (scrubbed !== item) changed = true
      return scrubbed
    })
    return changed ? next : input
  }

  if (!isPlainObject(input)) return input

  seen.add(input)
  let changed = false
  const next: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(input)) {
    const scrubbedKey = text(key)
    const scrubbedItem = walk(item, text, seen)
    if (scrubbedKey !== key || scrubbedItem !== item) changed = true
    next[scrubbedKey] = scrubbedItem
  }
  return changed ? next : input
}
