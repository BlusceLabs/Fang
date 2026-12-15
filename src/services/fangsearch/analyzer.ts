/**
 * Text analysis for FangSearch.
 *
 * The standard analyzer lowercases, splits on Unicode word boundaries, drops
 * English stopwords, and emits CJK runs as overlapping bigrams (so Chinese
 * and Japanese text is searchable without a dictionary tokenizer).
 */

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'but', 'by', 'for', 'from',
  'has', 'have', 'he', 'her', 'his', 'i', 'in', 'is', 'it', 'its', 'of',
  'on', 'or', 'our', 'she', 'that', 'the', 'their', 'they', 'this', 'to',
  'was', 'we', 'were', 'will', 'with', 'you', 'your',
])

// Word characters plus CJK ranges; everything else separates tokens.
const WORD_PATTERN = /[\p{L}\p{N}_]+/gu
const CJK_PATTERN = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]/

export type AnalyzedText = {
  /** Tokens in emission order. */
  tokens: string[]
  /** Token position (index into `tokens` is the ordinal; positions allow gaps). */
  positions: number[]
}

function isCjk(char: string): boolean {
  return CJK_PATTERN.test(char)
}

/**
 * Analyze a text value. CJK runs become bigrams; everything else is
 * lowercased, stopword-filtered words.
 */
export function analyze(text: string): AnalyzedText {
  const tokens: string[] = []
  const positions: number[] = []
  let position = 0

  for (const match of text.matchAll(WORD_PATTERN)) {
    const word = match[0].toLowerCase()
    const chars = [...word]
    if (chars.some(isCjk)) {
      // Emit CJK segments: contiguous CJK chars as bigrams, other chars as-is.
      let run: string[] = []
      const flushRun = () => {
        if (run.length === 1) {
          tokens.push(run[0]!)
          positions.push(position++)
        } else {
          for (let i = 0; i + 1 < run.length; i++) {
            tokens.push(run[i]! + run[i + 1]!)
            positions.push(position++)
          }
        }
        run = []
      }
      for (const char of chars) {
        if (isCjk(char)) {
          run.push(char)
        } else {
          flushRun()
          if (!STOPWORDS.has(char)) {
            tokens.push(char)
            positions.push(position++)
          }
        }
      }
      flushRun()
      continue
    }
    if (STOPWORDS.has(word)) {
      // Stopwords still occupy a position so phrase queries stay aligned.
      position++
      continue
    }
    tokens.push(word)
    positions.push(position++)
  }

  return { tokens, positions }
}

/** Tokens only, for query analysis. */
export function analyzeQuery(text: string): string[] {
  return analyze(text).tokens
}
