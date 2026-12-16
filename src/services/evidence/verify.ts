/**
 * Deterministic, lexical claim verification.
 *
 * For each claim we score the evidence passages by how much of the claim's
 * meaningful vocabulary they cover, then derive a verdict from that coverage
 * plus two cheap correctness signals: numbers and negation. This is a
 * transparent baseline - no model call - so verdicts are fast, reproducible
 * and explainable. `unverified` is always a safe answer.
 */
import type {
  Citation,
  ClaimStatus,
  ClaimVerdict,
  EvidencePassage,
  EvidenceSource,
} from './types.js'

const STOPWORDS = new Set([
  'a', 'about', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'but', 'by',
  'can', 'could', 'did', 'do', 'does', 'for', 'from', 'had', 'has', 'have',
  'he', 'her', 'here', 'his', 'how', 'if', 'in', 'into', 'is', 'it', 'its',
  'may', 'might', 'more', 'most', 'must', 'my', 'no', 'not', 'of', 'on', 'or',
  'our', 'should', 'so', 'some', 'such', 'than', 'that', 'the', 'their',
  'them', 'then', 'there', 'these', 'they', 'this', 'to', 'up', 'us', 'was',
  'we', 'were', 'what', 'when', 'where', 'which', 'who', 'why', 'will',
  'with', 'would', 'yes', 'you', 'your',
])

const NEGATION_PATTERN =
  /\b(?:not|no|never|without|cannot|can't|doesn't|don't|isn't|aren't|won't|wasn't|weren't|hasn't|haven't)\b/i

const MAX_CITATIONS = 3
const MIN_COVERAGE = 0.35

/** Meaningful, lowercased claim tokens (numbers included). */
export function tokenizeClaim(text: string): string[] {
  const tokens =
    text
      .toLowerCase()
      .match(/[\p{L}\p{N}][\p{L}\p{N}._/-]*/gu)
      ?.filter(
        token =>
          !STOPWORDS.has(token) &&
          // Keep single-digit numbers ("3 tools"), drop single letters.
          (token.length >= 2 || /^\d$/.test(token)),
      ) ?? []
  return [...new Set(tokens)]
}

/** Numeric literals with separators normalized ("1,000" and "1 000" -> "1000"). */
export function extractNumbers(text: string): string[] {
  const matches = text.match(/\d[\d.,:/-]*\d|\d/g) ?? []
  return [
    ...new Set(
      matches.map(match => match.replace(/[,\s]/g, '').replace(/[.:/-]+$/, '')),
    ),
  ].filter(Boolean)
}

export function hasNegation(text: string): boolean {
  return NEGATION_PATTERN.test(text)
}

type ScoredPassage = {
  passage: EvidencePassage
  coverage: number
}

function scorePassage(
  terms: string[],
  passage: EvidencePassage,
): ScoredPassage {
  const text = passage.text.toLowerCase()
  const matched = terms.filter(term => text.includes(term)).length
  return {
    passage,
    coverage: terms.length === 0 ? 0 : matched / terms.length,
  }
}

/** Readable window around the first matched term. */
function excerptFor(passage: EvidencePassage, terms: string[]): string {
  const lower = passage.text.toLowerCase()
  const positions = terms
    .map(term => lower.indexOf(term))
    .filter(position => position >= 0)
  const first = positions.length > 0 ? Math.min(...positions) : 0
  const start = Math.max(0, first - 60)
  const end = Math.min(passage.text.length, first + 240)
  const body = passage.text.slice(start, end).replace(/\s+/g, ' ').trim()
  return `${start > 0 ? '…' : ''}${body}${end < passage.text.length ? '…' : ''}`
}

function citationFor(
  passage: EvidencePassage,
  source: EvidenceSource | undefined,
  terms: string[],
): Citation {
  return {
    sourceId: passage.sourceId,
    passageId: passage.id,
    url: source?.url ?? '',
    ...(source?.title ? { title: source.title } : {}),
    retrievedAt: source?.retrievedAt ?? '',
    excerpt: excerptFor(passage, terms),
    start: passage.start,
    end: passage.end,
  }
}

/**
 * Verify one claim against the collected passages.
 *
 * Heuristic rules:
 * - coverage < 0.35: unverified
 * - strong passages disagree on negation: conflicting
 * - negated claim but the best passage is not negated, at high coverage: contradicted
 * - a number in the claim is absent from the best passages: partially-supported
 * - coverage >= 0.75: supported
 * - coverage >= 0.5: partially-supported
 */
export function verifyClaim(
  claim: string,
  passages: EvidencePassage[],
  sourcesById: ReadonlyMap<string, EvidenceSource>,
): ClaimVerdict {
  const terms = tokenizeClaim(claim)
  const scored = passages
    .map(passage => scorePassage(terms, passage))
    .filter(entry => entry.coverage > 0)
    .sort((a, b) => b.coverage - a.coverage)

  const best = scored[0]
  if (!best || best.coverage < MIN_COVERAGE) {
    return {
      claim,
      status: 'unverified',
      confidence: Math.round((best?.coverage ?? 0) * 100) / 100,
      citations: [],
    }
  }

  const citations = scored
    .slice(0, MAX_CITATIONS)
    .map(entry =>
      citationFor(
        entry.passage,
        sourcesById.get(entry.passage.sourceId),
        terms,
      ),
    )

  const numbers = extractNumbers(claim)
  const topText = scored
    .slice(0, MAX_CITATIONS)
    .map(entry => entry.passage.text.toLowerCase().replace(/[,\s]/g, ''))
    .join('\n')
  const missingNumber = numbers.find(number => !topText.includes(number))
  // Asymmetric on purpose: a negated claim against a positive passage is a
  // contradiction, but a stray negation in the passage (e.g. "without
  // permission") must not flip a positive claim.
  const negationMismatch = hasNegation(claim) && !hasNegation(best.passage.text)

  const strong = scored.filter(entry => entry.coverage >= 0.7)
  const strongPolarities = new Set(
    strong.map(entry => hasNegation(entry.passage.text)),
  )

  let status: ClaimStatus
  let confidence = best.coverage
  if (strong.length >= 2 && strongPolarities.size > 1) {
    status = 'conflicting'
    confidence = 0.5
  } else if (best.coverage >= 0.75 && negationMismatch) {
    status = 'contradicted'
    confidence = Math.min(best.coverage, 0.8)
  } else if (best.coverage >= 0.75 && !missingNumber) {
    status = 'supported'
  } else if (best.coverage >= 0.5) {
    status = 'partially-supported'
    if (missingNumber) confidence = Math.min(confidence, 0.5)
  } else {
    status = 'unverified'
  }

  return {
    claim,
    status,
    confidence: Math.round(confidence * 100) / 100,
    citations,
  }
}
