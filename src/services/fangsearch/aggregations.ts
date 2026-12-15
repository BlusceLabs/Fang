/**
 * Aggregations, computed map/reduce style: each shard copy accumulates
 * partials over its matching documents, the coordinator merges them, and
 * `finishAggs` renders the OpenSearch-shaped response.
 */

import type { Segment } from './segment.js'
import type { AggSpec, FieldType, Mapping } from './types.js'
import type { ScoredDocs } from './query.js'

type StatsState = {
  count: number
  sum: number
  min: number | null
  max: number | null
}

export type AggState =
  | { kind: 'terms'; counts: Record<string, number> }
  | { kind: 'date_histogram'; interval: string; counts: Record<string, number> }
  | { kind: 'range'; ranges: Array<{ from?: number; to?: number }>; counts: number[] }
  | { kind: 'stats'; stats: StatsState }
  | { kind: 'cardinality'; values: string[] }

export type AggPartial = Record<string, AggState>

function numericValue(type: FieldType, raw: unknown): number | undefined {
  if (raw === null || raw === undefined) return undefined
  if (type === 'date') {
    const ms = typeof raw === 'number' ? raw : Date.parse(String(raw))
    return Number.isFinite(ms) ? ms : undefined
  }
  const n = Number(raw)
  return Number.isFinite(n) ? n : undefined
}

function bucketKey(ms: number, interval: string): number {
  const date = new Date(ms)
  switch (interval) {
    case 'hour':
      date.setUTCMinutes(0, 0, 0)
      break
    case 'day':
      date.setUTCHours(0, 0, 0, 0)
      break
    case 'month':
      date.setUTCDate(1)
      date.setUTCHours(0, 0, 0, 0)
      break
    case 'year':
      date.setUTCMonth(0, 1)
      date.setUTCHours(0, 0, 0, 0)
      break
  }
  return date.getTime()
}

function accumulateStats(state: StatsState, value: number): void {
  state.count++
  state.sum += value
  state.min = state.min === null ? value : Math.min(state.min, value)
  state.max = state.max === null ? value : Math.max(state.max, value)
}

/** Accumulate one segment's contribution for a shard search. */
export function accumulateAggs(
  aggs: AggSpec,
  segment: Segment,
  matched: ScoredDocs,
  mapping: Mapping,
): AggPartial {
  const partial: AggPartial = {}
  for (const [name, spec] of Object.entries(aggs)) {
    const type = (field: string): FieldType => mapping[field]?.type ?? 'text'
    if (spec.terms) {
      const counts: Record<string, number> = {}
      for (const docId of matched.keys()) {
        const raw = segment.exactValue(spec.terms.field, docId)
        if (raw === undefined || raw === null) continue
        const key = String(raw)
        counts[key] = (counts[key] ?? 0) + 1
      }
      partial[name] = { kind: 'terms', counts }
    } else if (spec.date_histogram) {
      const interval = spec.date_histogram.calendar_interval
      const counts: Record<string, number> = {}
      for (const docId of matched.keys()) {
        const ms = numericValue(
          type(spec.date_histogram.field),
          segment.exactValue(spec.date_histogram.field, docId),
        )
        if (ms === undefined) continue
        const key = String(bucketKey(ms, interval))
        counts[key] = (counts[key] ?? 0) + 1
      }
      partial[name] = { kind: 'date_histogram', interval, counts }
    } else if (spec.range) {
      const counts = spec.range.ranges.map(() => 0)
      for (const docId of matched.keys()) {
        const value = numericValue(
          type(spec.range.field),
          segment.exactValue(spec.range.field, docId),
        )
        if (value === undefined) continue
        spec.range.ranges.forEach((range, index) => {
          const aboveFrom = range.from === undefined || value >= range.from
          const belowTo = range.to === undefined || value < range.to
          if (aboveFrom && belowTo) counts[index]!++
        })
      }
      partial[name] = { kind: 'range', ranges: spec.range.ranges, counts }
    } else if (spec.stats ?? spec.avg ?? spec.sum ?? spec.min ?? spec.max) {
      const field =
        spec.stats?.field ??
        spec.avg?.field ??
        spec.sum?.field ??
        spec.min?.field ??
        spec.max?.field ??
        ''
      const stats: StatsState = { count: 0, sum: 0, min: null, max: null }
      for (const docId of matched.keys()) {
        const value = numericValue(
          type(field),
          segment.exactValue(field, docId),
        )
        if (value !== undefined) accumulateStats(stats, value)
      }
      partial[name] = { kind: 'stats', stats }
    } else if (spec.cardinality) {
      const values = new Set<string>()
      for (const docId of matched.keys()) {
        const raw = segment.exactValue(spec.cardinality.field, docId)
        if (raw !== undefined && raw !== null) values.add(String(raw))
      }
      partial[name] = { kind: 'cardinality', values: [...values] }
    }
  }
  return partial
}

export function mergeAggPartials(a: AggPartial, b: AggPartial): AggPartial {
  const merged: AggPartial = { ...a }
  for (const [name, state] of Object.entries(b)) {
    const existing = merged[name]
    if (!existing) {
      merged[name] = state
      continue
    }
    if (existing.kind === 'terms' && state.kind === 'terms') {
      for (const [key, count] of Object.entries(state.counts)) {
        existing.counts[key] = (existing.counts[key] ?? 0) + count
      }
    } else if (
      existing.kind === 'date_histogram' &&
      state.kind === 'date_histogram'
    ) {
      for (const [key, count] of Object.entries(state.counts)) {
        existing.counts[key] = (existing.counts[key] ?? 0) + count
      }
    } else if (existing.kind === 'range' && state.kind === 'range') {
      state.counts.forEach((count, index) => {
        existing.counts[index] = (existing.counts[index] ?? 0) + count
      })
    } else if (existing.kind === 'stats' && state.kind === 'stats') {
      const target = existing.stats
      const source = state.stats
      target.count += source.count
      target.sum += source.sum
      if (source.min !== null) {
        target.min = target.min === null ? source.min : Math.min(target.min, source.min)
      }
      if (source.max !== null) {
        target.max = target.max === null ? source.max : Math.max(target.max, source.max)
      }
    } else if (existing.kind === 'cardinality' && state.kind === 'cardinality') {
      existing.values = [...new Set([...existing.values, ...state.values])]
    }
  }
  return merged
}

export function finishAggs(
  partial: AggPartial,
  aggs: AggSpec,
): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const [name, state] of Object.entries(partial)) {
    const spec = aggs[name] ?? {}
    if (state.kind === 'terms') {
      const size = spec.terms?.size ?? 10
      const buckets = Object.entries(state.counts)
        .sort((x, y) => y[1] - x[1])
        .slice(0, size)
        .map(([key, doc_count]) => ({ key, doc_count }))
      result[name] = { buckets }
    } else if (state.kind === 'date_histogram') {
      const buckets = Object.entries(state.counts)
        .map(([key, doc_count]) => ({ key: Number(key), doc_count }))
        .sort((x, y) => x.key - y.key)
        .map(bucket => ({
          ...bucket,
          key_as_string: new Date(bucket.key).toISOString(),
        }))
      result[name] = { buckets }
    } else if (state.kind === 'range') {
      result[name] = {
        buckets: state.ranges.map((range, index) => ({
          key: `${range.from ?? '*'}-${range.to ?? '*'}`,
          from: range.from,
          to: range.to,
          doc_count: state.counts[index] ?? 0,
        })),
      }
    } else if (state.kind === 'stats') {
      const { count, sum, min, max } = state.stats
      const avg = count > 0 ? sum / count : null
      if (spec.avg) result[name] = { value: avg }
      else if (spec.sum) result[name] = { value: count > 0 ? sum : 0 }
      else if (spec.min) result[name] = { value: min }
      else if (spec.max) result[name] = { value: max }
      else result[name] = { count, sum, min, max, avg }
    } else if (state.kind === 'cardinality') {
      result[name] = { value: state.values.length }
    }
  }
  return result
}
