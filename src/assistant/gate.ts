/**
 * The assistant (KAIROS) entitlement gate.
 *
 * `isKairosEnabled` is a blocking-but-cached GrowthBook check: it returns the
 * disk-cached value instantly when known, otherwise it initializes GrowthBook
 * and fetches a fresh value (bounded, ~5s worst case).
 */
import { checkGate_CACHED_OR_BLOCKING } from '../services/analytics/growthbook.js'

/** GrowthBook gate that entitles a user to assistant mode. */
const KAIROS_GATE = 'tengu_kairos'

/** Whether the KAIROS assistant is enabled for this user. */
export async function isKairosEnabled(): Promise<boolean> {
  return checkGate_CACHED_OR_BLOCKING(KAIROS_GATE)
}
