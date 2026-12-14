/**
 * Signals describing why a skill-discovery pass ran.
 */
export type DiscoverySignal = {
  /** What triggered discovery, e.g. 'file-change', 'user-request', 'startup'. */
  type: string
  /** Free-form query or match terms associated with the trigger. */
  query?: string
  /** Files whose change contributed to the trigger. */
  files?: string[]
}
