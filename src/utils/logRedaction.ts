/**
 * Redaction hook for log writers.
 *
 * `debug.ts` is foundational - the secrets service itself logs through it -
 * so the redactor is registered here by the secrets service instead of the
 * log writers importing secrets (a cycle). Until registration, text passes
 * through unchanged.
 */

let redact: ((text: string) => string) | null = null

/** Install (or clear) the redactor used by log writers. */
export function setLogRedactor(
  fn: ((text: string) => string) | null,
): void {
  redact = fn
}

/**
 * Redact secrets from text about to reach a log sink.
 *
 * Never throws: a redactor failure must not cost the log line.
 */
export function redactLogText(text: string): string {
  if (redact === null) {
    return text
  }
  try {
    return redact(text)
  } catch {
    return text
  }
}
