/**
 * Latest request size, for the spinner's sent-token counter.
 *
 * The API layer records an estimate when a request starts and replaces it
 * with the provider's exact usage when the response finishes. The spinner
 * reads this on every animation frame, so it lives outside React state: it
 * changes once per request while the spinner re-renders every 50ms.
 */

let inputTokens = 0
let inputIsExact = false

/** Prompt tokens (messages + system) of the latest API request. */
export function getRequestInputTokens(): number {
  return inputTokens
}

/** True once the provider reported the exact prompt size. */
export function hasExactInputTokens(): boolean {
  return inputIsExact
}

/** A request is starting; only an estimate of its prompt size is known yet. */
export function beginRequest(estimatedInputTokens: number): void {
  inputTokens = Math.max(0, Math.round(estimatedInputTokens))
  inputIsExact = false
}

/** The response finished and reported its usage; prefer the exact count. */
export function recordRequestUsage(input: number | undefined): void {
  if (input === undefined || input <= 0) return
  inputTokens = Math.round(input)
  inputIsExact = true
}
