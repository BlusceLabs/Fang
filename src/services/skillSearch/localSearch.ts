/**
 * Local skill index and search. Skills are indexed by name and description
 * and queried with a simple token-overlap score.
 */

/** Minimal skill shape needed for indexing. */
export type SkillEntry = {
  name: string
  description: string
}

/** One ranked search hit. */
export type SkillSearchResult = {
  skill: SkillEntry
  score: number
  /** Terms from the query that matched this skill. */
  matchedTerms: string[]
}

type Index = {
  entries: SkillEntry[]
  /** token -> indices of entries containing it. */
  postings: Map<string, Set<number>>
}

let cachedIndex: Index | null = null

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'in', 'is',
  'it', 'of', 'on', 'or', 'that', 'the', 'this', 'to', 'with', 'you', 'your',
])

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(token => token.length > 1 && !STOP_WORDS.has(token))
}

function buildIndex(entries: SkillEntry[]): Index {
  const postings = new Map<string, Set<number>>()
  entries.forEach((entry, i) => {
    for (const token of new Set(tokenize(`${entry.name} ${entry.description}`))) {
      const set = postings.get(token) ?? new Set<number>()
      set.add(i)
      postings.set(token, set)
    }
  })
  return { entries, postings }
}

/** Drop the cached index (skills changed). */
export function clearSkillIndexCache(): void {
  cachedIndex = null
}

/**
 * Rank skills against a query. Returns at most `limit` hits, best first.
 */
export function searchLocalSkills(
  query: string,
  entries: SkillEntry[],
  limit = 5,
): SkillSearchResult[] {
  if (entries.length === 0 || !query.trim()) return []
  if (!cachedIndex || cachedIndex.entries !== entries) {
    cachedIndex = buildIndex(entries)
  }
  const { postings } = cachedIndex

  const queryTerms = [...new Set(tokenize(query))]
  if (queryTerms.length === 0) return []

  const hits = new Map<number, string[]>()
  for (const term of queryTerms) {
    for (const index of postings.get(term) ?? []) {
      const matched = hits.get(index) ?? []
      matched.push(term)
      hits.set(index, matched)
    }
  }

  return [...hits.entries()]
    .map(([index, matchedTerms]) => {
      const skill = entries[index]!
      // Name matches count double: a skill called "pdf" should beat one that
      // merely mentions pdf in its description.
      const nameTerms = new Set(tokenize(skill.name))
      const score = matchedTerms.reduce(
        (sum, term) => sum + (nameTerms.has(term) ? 2 : 1),
        0,
      )
      return { skill, score, matchedTerms }
    })
    .sort((a, b) => b.score - a.score || a.skill.name.localeCompare(b.skill.name))
    .slice(0, limit)
}
