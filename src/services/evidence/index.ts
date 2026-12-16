/**
 * Evidence & citations engine.
 *
 * Turns fetched web sources into provenance-tracked evidence, splits them into
 * citable passages, and checks claims against those passages. Used by the
 * VerifyClaims tool, and available to any other caller that already has
 * content in hand.
 */
import { createHash } from 'crypto'
import { canonicalizeUrl, classifySource } from './sourceQuality.js'
import type { EvidenceSource } from './types.js'

export { canonicalizeUrl, classifySource } from './sourceQuality.js'
export { splitIntoPassages } from './passages.js'
export {
  extractNumbers,
  hasNegation,
  tokenizeClaim,
  verifyClaim,
} from './verify.js'
export type * from './types.js'

/** Build the provenance record for one fetched source. */
export function createEvidenceSource(params: {
  id: string
  url: string
  content: string
  title?: string
  retrievedAt?: Date
  warnings?: string[]
}): EvidenceSource {
  const { sourceType, credibility } = classifySource(params.url)
  return {
    id: params.id,
    url: params.url,
    canonicalUrl: canonicalizeUrl(params.url),
    ...(params.title ? { title: params.title } : {}),
    sourceType,
    credibility,
    retrievedAt: (params.retrievedAt ?? new Date()).toISOString(),
    contentHash: createHash('sha256')
      .update(params.content)
      .digest('hex'),
    bytes: Buffer.byteLength(params.content),
    warnings: params.warnings ?? [],
  }
}
