/**
 * BM25 relevance scoring (k1 = 1.2, b = 0.75), the same family of scoring
 * OpenSearch uses by default.
 */

export const BM25_K1 = 1.2
export const BM25_B = 0.75

/** Inverse document frequency with the smoothing Lucene-style engines use. */
export function idf(docCount: number, docFreq: number): number {
  return Math.log(1 + (docCount - docFreq + 0.5) / (docFreq + 0.5))
}

export function bm25TermScore(
  termFreq: number,
  docLength: number,
  avgDocLength: number,
  idfValue: number,
): number {
  if (termFreq <= 0) return 0
  const lengthNorm =
    avgDocLength > 0 ? 1 - BM25_B + (BM25_B * docLength) / avgDocLength : 1
  return (
    (idfValue * termFreq * (BM25_K1 + 1)) /
    (termFreq + BM25_K1 * lengthNorm)
  )
}
