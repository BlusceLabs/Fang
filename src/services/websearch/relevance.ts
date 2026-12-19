/**
 * Relevance ranking for web search results.
 *
 * Adapted from a coverage-ranking model for tool search: a query is a set of
 * terms, each term weighs more the rarer it is in the result pool (IDF-ish),
 * a hit in a stronger field (title > content > URL) counts more, and results
 * are ordered by how much of the query they cover before how strongly.
 *
 * Coverage first matters because a page matching one rare term strongly is
 * usually less relevant than one matching every term. Results sharing no
 * meaningful term with the query are dropped: HTML engines occasionally
 * serve an unrelated page (a cached query, a consent wall, navigation
 * chrome), and an empty list is the signal that lets the caller fail over.
 */

export type RankableResult = {
  url: string
  title?: string
  content?: string
}

/** Words that carry no signal when checking whether a result matches a query. */
const STOPWORDS = new Set([
  'a', 'about', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'could',
  'did', 'do', 'does', 'for', 'from', 'had', 'has', 'have', 'how', 'in', 'is',
  'it', 'its', 'may', 'might', 'must', 'my', 'no', 'not', 'of', 'on', 'or',
  'our', 'should', 'so', 'that', 'the', 'their', 'them', 'then', 'there',
  'these', 'they', 'this', 'to', 'was', 'we', 'were', 'what', 'when', 'where',
  'which', 'who', 'why', 'will', 'with', 'would', 'yes', 'you', 'your',
])

/** How much a hit in each field counts: the title says the most. */
const TITLE_WEIGHT = 3
const CONTENT_WEIGHT = 2
const URL_WEIGHT = 1

/** Below this share of the query matched, a result is not a candidate. */
const PARTIAL_COVERAGE = 0.34
/** The floor for an IDF weight, so a very common term still counts a little. */
const MIN_TERM_WEIGHT = 0.25

/** Meaningful query terms, lowercased and deduplicated. */
export function queryTerms(query: string): string[] {
  const terms = query
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(term => term.length >= 2 && !STOPWORDS.has(term))
  return [...new Set(terms)]
}

type Scored<T> = {
  result: T
  coverage: number
  relevance: number
}

function fields(result: RankableResult): Array<[string, number]> {
  return [
    [(result.title ?? '').toLowerCase(), TITLE_WEIGHT],
    [(result.content ?? '').toLowerCase(), CONTENT_WEIGHT],
    [result.url.toLowerCase(), URL_WEIGHT],
  ]
}

/**
 * Weight of one term: log-scaled by how many results contain it, so a term
 * found everywhere barely separates results while a rare one separates
 * strongly. Falls back to 1 for a term the pool has never seen.
 */
function termWeight(_term: string, frequency: number, size: number): number {
  if (!frequency || size <= 1) return 1
  const weight =
    Math.log((size + 1) / (frequency + 0.5)) / Math.log((size + 1) / 1.5)
  return Math.max(MIN_TERM_WEIGHT, weight)
}

/**
 * Keep only results that share at least one meaningful term with the query,
 * best match first. Ties break by URL length, then URL, so the order is
 * stable across runs.
 */
export function rankByRelevance<T extends RankableResult>(
  query: string,
  results: T[],
): T[] {
  const terms = queryTerms(query)
  if (terms.length === 0) return results

  const fieldsByResult = new Map(results.map(result => [result, fields(result)]))
  const frequency = new Map<string, number>()
  for (const term of terms) {
    let count = 0
    for (const resultFields of fieldsByResult.values()) {
      if (resultFields.some(([text]) => text.includes(term))) count++
    }
    frequency.set(term, count)
  }
  const weights = new Map(
    terms.map(term => [term, termWeight(term, frequency.get(term) ?? 0, results.length)]),
  )
  const totalWeight = terms.reduce((sum, term) => sum + weights.get(term)!, 0)

  const scored: Scored<T>[] = []
  for (const result of results) {
    let score = 0
    let relevance = 0
    for (const [text, fieldWeight] of fieldsByResult.get(result)!) {
      for (const term of terms) {
        if (!text.includes(term)) continue
        const weight = weights.get(term)!
        score += weight
        relevance += weight * fieldWeight
      }
    }
    const coverage = totalWeight > 0 ? score / totalWeight : 0
    // Matching the same term in two fields would double-count above; cap so
    // coverage stays a share of the query.
    const bounded = Math.min(1, coverage)
    if (bounded < PARTIAL_COVERAGE) continue
    scored.push({ result, coverage: bounded, relevance })
  }

  return scored
    .sort(
      (a, b) =>
        b.coverage - a.coverage ||
        b.relevance - a.relevance ||
        a.result.url.length - b.result.url.length ||
        a.result.url.localeCompare(b.result.url),
    )
    .map(entry => entry.result)
}
