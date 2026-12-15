/**
 * Query DSL evaluation.
 *
 * Queries are evaluated per segment: each returns a scored map of segment-local
 * document ids. BM25 statistics (document count, average field length) come
 * from the whole shard so scores are comparable across segments.
 */

import { analyzeQuery } from './analyzer.js'
import { bm25TermScore, idf } from './bm25.js'
import { exactTerm, type Segment } from './segment.js'
import type { FieldType, Mapping, Query } from './types.js'

export type ScoredDocs = Map<number, number>

export type EvalContext = {
  mapping: Mapping
  /** Live documents in the shard, for IDF. */
  docCount: number
  /** Average analyzed length of a field across the shard. */
  avgFieldLength(field: string): number
}

function fieldTypeOf(ctx: EvalContext, field: string): FieldType {
  return ctx.mapping[field]?.type ?? 'text'
}

function intersectScores(a: ScoredDocs, b: ScoredDocs): ScoredDocs {
  const result: ScoredDocs = new Map()
  for (const [docId, score] of a) {
    const other = b.get(docId)
    if (other !== undefined) result.set(docId, score + other)
  }
  return result
}

function intersectKeepLeft(a: ScoredDocs, b: ScoredDocs): ScoredDocs {
  const result: ScoredDocs = new Map()
  for (const [docId, score] of a) if (b.has(docId)) result.set(docId, score)
  return result
}

function zeroScores(docs: ScoredDocs): ScoredDocs {
  const result: ScoredDocs = new Map()
  for (const docId of docs.keys()) result.set(docId, 0)
  return result
}

function matchQuery(
  segment: Segment,
  field: string,
  value: string,
  operator: 'and' | 'or',
  ctx: EvalContext,
): ScoredDocs {
  const terms = analyzeQuery(value)
  const scores: ScoredDocs = new Map()
  let all: Set<number> | undefined
  for (const term of terms) {
    const list = segment.postings(field, term)
    const idfValue = idf(ctx.docCount, segment.docFreq(field, term))
    const termDocs = new Set<number>()
    if (list) {
      for (const posting of list) {
        if (segment.isDeleted(posting.docId)) continue
        termDocs.add(posting.docId)
        const score = bm25TermScore(
          posting.freq,
          segment.docLength(field, posting.docId),
          ctx.avgFieldLength(field),
          idfValue,
        )
        scores.set(posting.docId, (scores.get(posting.docId) ?? 0) + score)
      }
    }
    all = all ? new Set([...all].filter(docId => termDocs.has(docId))) : termDocs
  }
  if (operator === 'and') {
    for (const docId of [...scores.keys()]) {
      if (!all?.has(docId)) scores.delete(docId)
    }
  }
  return scores
}

function matchPhrase(
  segment: Segment,
  field: string,
  value: string,
  ctx: EvalContext,
): ScoredDocs {
  const terms = analyzeQuery(value)
  if (terms.length === 0) return new Map()
  const lists = terms.map(term => segment.postings(field, term))
  if (lists.some(list => !list)) return new Map()
  const scores: ScoredDocs = new Map()
  const first = lists[0]!
  for (const posting of first) {
    const docId = posting.docId
    if (segment.isDeleted(docId)) continue
    for (const start of posting.positions) {
      let matched = true
      for (let i = 1; i < lists.length; i++) {
        const next = lists[i]!.find(p => p.docId === docId)
        if (!next || !next.positions.includes(start + i)) {
          matched = false
          break
        }
      }
      if (matched) {
        let score = 0
        for (let i = 0; i < terms.length; i++) {
          score += bm25TermScore(
            1,
            segment.docLength(field, docId),
            ctx.avgFieldLength(field),
            idf(ctx.docCount, segment.docFreq(field, terms[i]!)),
          )
        }
        scores.set(docId, (scores.get(docId) ?? 0) + score)
        break
      }
    }
  }
  return scores
}

function termQuery(
  segment: Segment,
  field: string,
  value: unknown,
  ctx: EvalContext,
): ScoredDocs {
  const type = fieldTypeOf(ctx, field)
  const term =
    type === 'text'
      ? String(value).toLowerCase()
      : exactTerm(type, value)
  if (term === undefined) return new Map()
  const scores: ScoredDocs = new Map()
  const list = segment.postings(field, term)
  if (!list) return scores
  const idfValue = idf(ctx.docCount, segment.docFreq(field, term))
  for (const posting of list) {
    if (segment.isDeleted(posting.docId)) continue
    scores.set(
      posting.docId,
      bm25TermScore(
        posting.freq,
        segment.docLength(field, posting.docId),
        ctx.avgFieldLength(field),
        idfValue,
      ),
    )
  }
  return scores
}

function comparable(type: FieldType, value: unknown): number | string | undefined {
  if (value === null || value === undefined) return undefined
  if (type === 'number') {
    const n = Number(value)
    return Number.isFinite(n) ? n : undefined
  }
  if (type === 'date') {
    const ms = typeof value === 'number' ? value : Date.parse(String(value))
    return Number.isFinite(ms) ? ms : undefined
  }
  return String(value)
}

function inRange(
  value: number | string | undefined,
  range: { gte?: unknown; gt?: unknown; lte?: unknown; lt?: unknown },
  type: FieldType,
): boolean {
  if (value === undefined) return false
  const bounds = {
    gte: comparable(type, range.gte),
    gt: comparable(type, range.gt),
    lte: comparable(type, range.lte),
    lt: comparable(type, range.lt),
  }
  if (bounds.gte !== undefined && !(value >= bounds.gte)) return false
  if (bounds.gt !== undefined && !(value > bounds.gt)) return false
  if (bounds.lte !== undefined && !(value <= bounds.lte)) return false
  if (bounds.lt !== undefined && !(value < bounds.lt)) return false
  return true
}

function rangeQuery(
  segment: Segment,
  field: string,
  range: { gte?: unknown; gt?: unknown; lte?: unknown; lt?: unknown },
  ctx: EvalContext,
): ScoredDocs {
  const type = fieldTypeOf(ctx, field)
  const scores: ScoredDocs = new Map()
  segment.docs.forEach((_, docId) => {
    if (segment.isDeleted(docId)) return
    const raw = segment.exactValue(field, docId)
    if (inRange(comparable(type, raw), range, type)) scores.set(docId, 1)
  })
  return scores
}

export function evaluateQuery(
  segment: Segment,
  query: Query,
  ctx: EvalContext,
): ScoredDocs {
  switch (query.type) {
    case 'match_all': {
      const scores: ScoredDocs = new Map()
      segment.docs.forEach((_, docId) => {
        if (!segment.isDeleted(docId)) scores.set(docId, 1)
      })
      return scores
    }
    case 'match': {
      const scores = matchQuery(
        segment,
        query.field,
        query.value,
        query.operator ?? 'or',
        ctx,
      )
      if (query.boost && query.boost !== 1) {
        for (const [docId, score] of scores) scores.set(docId, score * query.boost)
      }
      return scores
    }
    case 'match_phrase':
      return matchPhrase(segment, query.field, query.value, ctx)
    case 'term':
      return termQuery(segment, query.field, query.value, ctx)
    case 'terms': {
      const scores: ScoredDocs = new Map()
      for (const value of query.values) {
        for (const [docId, score] of termQuery(segment, query.field, value, ctx)) {
          scores.set(docId, (scores.get(docId) ?? 0) + score)
        }
      }
      return scores
    }
    case 'range':
      return rangeQuery(segment, query.field, query, ctx)
    case 'bool': {
      let result: ScoredDocs | undefined
      for (const clause of query.must ?? []) {
        const matches = evaluateQuery(segment, clause, ctx)
        result = result ? intersectScores(result, matches) : matches
      }
      for (const clause of query.filter ?? []) {
        const matches = evaluateQuery(segment, clause, ctx)
        result = result ? intersectKeepLeft(result, matches) : zeroScores(matches)
      }
      const shouldMatches: ScoredDocs[] = (query.should ?? []).map(clause =>
        evaluateQuery(segment, clause, ctx),
      )
      const minimumShould =
        query.minimum_should_match ??
        (query.must?.length || query.filter?.length ? 0 : 1)
      if (shouldMatches.length > 0) {
        const counts = new Map<number, number>()
        const sums = new Map<number, number>()
        for (const matches of shouldMatches) {
          for (const [docId, score] of matches) {
            counts.set(docId, (counts.get(docId) ?? 0) + 1)
            sums.set(docId, (sums.get(docId) ?? 0) + score)
          }
        }
        if (result) {
          for (const [docId, score] of result) {
            if ((counts.get(docId) ?? 0) >= minimumShould) {
              result.set(docId, score + (sums.get(docId) ?? 0))
            } else if (minimumShould > 0) {
              result.delete(docId)
            }
          }
        } else {
          result = new Map()
          for (const [docId, count] of counts) {
            if (count >= minimumShould) result.set(docId, sums.get(docId) ?? 0)
          }
        }
      }
      for (const clause of query.must_not ?? []) {
        const matches = evaluateQuery(segment, clause, ctx)
        if (result) for (const docId of matches.keys()) result.delete(docId)
      }
      return result ?? new Map()
    }
  }
}
