/**
 * Evidence model for web research: one record per fetched source, one
 * verdict per claim, and citations that point back to a source passage.
 *
 * These types mirror the blueprint's Evidence / Citation objects (source
 * provenance, content hash, credibility, supporting passages) while staying
 * serializable for tool output.
 */

/** Where a source sits in the primary -> tertiary hierarchy. */
export type SourceType =
  | 'primary'
  | 'secondary'
  | 'tertiary'
  | 'user-generated'
  | 'unknown'

/** One fetched, normalized web source. */
export type EvidenceSource = {
  /** Stable id used by citations, e.g. "src_001". */
  id: string
  url: string
  canonicalUrl: string
  title?: string
  sourceType: SourceType
  /** Heuristic 0..1 trust score based on the domain class. */
  credibility: number
  /** ISO timestamp of retrieval. */
  retrievedAt: string
  /** SHA-256 of the extracted content, for dedupe/audit. */
  contentHash: string
  bytes: number
  warnings: string[]
}

/** One addressable chunk of a source's content. */
export type EvidencePassage = {
  /** e.g. "src_001:p3". */
  id: string
  sourceId: string
  text: string
  /** Character offsets into the source content. */
  start: number
  end: number
}

/** A claim-to-source link that can be rendered as a citation. */
export type Citation = {
  sourceId: string
  passageId: string
  url: string
  title?: string
  retrievedAt: string
  excerpt: string
  start: number
  end: number
}

/**
 * Claim verification states:
 * - supported: evidence directly covers the claim
 * - partially-supported: evidence covers only part of it
 * - contradicted: evidence conflicts on a checked detail (negation/numbers)
 * - unverified: not enough evidence
 * - conflicting: sources disagree with each other
 */
export type ClaimStatus =
  | 'supported'
  | 'partially-supported'
  | 'contradicted'
  | 'unverified'
  | 'conflicting'

export type ClaimVerdict = {
  claim: string
  status: ClaimStatus
  /** 0..1 lexical coverage of the claim by the best passage. */
  confidence: number
  citations: Citation[]
}

export type EvidenceBundle = {
  sources: EvidenceSource[]
  claims: ClaimVerdict[]
  warnings: string[]
  durationSeconds: number
}
