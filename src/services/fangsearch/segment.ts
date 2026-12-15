/**
 * An immutable index segment, the unit Lucene-style engines search and merge.
 *
 * A segment holds a contiguous set of documents plus, for every mapped field,
 * an inverted index (term → posting list with frequencies and positions),
 * per-document field lengths for BM25, and exact values for filtering,
 * sorting and aggregations. Segments are written once and never modified;
 * deletes are tombstones applied at search time and purged on merge.
 */

import { mkdir, readFile, writeFile } from 'fs/promises'
import { join } from 'path'
import { analyze } from './analyzer.js'
import type { FieldMapping, Mapping, Source, FieldType } from './types.js'

export type Posting = {
  docId: number
  freq: number
  positions: number[]
}

export type SegmentDoc = {
  id: string
  source: Source
  version: number
}

type FieldIndex = Map<string, Posting[]>

/** Normalize a non-text value to the exact term stored in the index. */
export function exactTerm(type: FieldType, value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined
  switch (type) {
    case 'keyword':
      return String(value)
    case 'number': {
      const n = Number(value)
      return Number.isFinite(n) ? String(n) : undefined
    }
    case 'date': {
      const ms =
        typeof value === 'number' ? value : Date.parse(String(value))
      return Number.isFinite(ms) ? String(ms) : undefined
    }
    case 'boolean':
      return String(Boolean(value))
    case 'text':
      return String(value).toLowerCase()
  }
}

/** Resolve the mapped type for a field, defaulting to text. */
export function fieldType(mapping: Mapping, field: string): FieldType {
  return mapping[field]?.type ?? 'text'
}

function addPosting(
  index: FieldIndex,
  term: string,
  docId: number,
  position: number,
): void {
  const existing = index.get(term)
  if (existing) {
    const last = existing[existing.length - 1]
    if (last && last.docId === docId) {
      last.freq++
      last.positions.push(position)
      return
    }
    existing.push({ docId, freq: 1, positions: [position] })
  } else {
    index.set(term, [{ docId, freq: 1, positions: [position] }])
  }
}

export class Segment {
  readonly id: string
  readonly docs: SegmentDoc[]
  private readonly fields: Map<string, FieldIndex>
  private readonly fieldLengths: Map<string, number[]>
  private readonly fieldTotals: Map<string, number>
  private readonly exactValues: Map<string, unknown[]>
  private readonly deleted: Set<number>

  private constructor(
    id: string,
    docs: SegmentDoc[],
    fields: Map<string, FieldIndex>,
    fieldLengths: Map<string, number[]>,
    fieldTotals: Map<string, number>,
    exactValues: Map<string, unknown[]>,
    deleted: Set<number>,
  ) {
    this.id = id
    this.docs = docs
    this.fields = fields
    this.fieldLengths = fieldLengths
    this.fieldTotals = fieldTotals
    this.exactValues = exactValues
    this.deleted = deleted
  }

  /** Analyze and index a batch of documents into a new segment. */
  static build(
    id: string,
    docs: SegmentDoc[],
    mapping: Mapping,
  ): Segment {
    const fields = new Map<string, FieldIndex>()
    const fieldLengths = new Map<string, number[]>()
    const fieldTotals = new Map<string, number>()
    const exactValues = new Map<string, unknown[]>()

    const fieldIndex = (field: string): FieldIndex => {
      let index = fields.get(field)
      if (!index) {
        index = new Map()
        fields.set(field, index)
      }
      return index
    }

    docs.forEach((doc, docId) => {
      for (const [field, raw] of Object.entries(doc.source)) {
        if (raw === null || raw === undefined) continue
        const mappingEntry: FieldMapping = mapping[field] ?? { type: 'text' }
        let lengths = fieldLengths.get(field)
        if (!lengths) {
          lengths = new Array<number>(docs.length).fill(0)
          fieldLengths.set(field, lengths)
        }
        let values = exactValues.get(field)
        if (!values) {
          values = new Array<unknown>(docs.length)
          exactValues.set(field, values)
        }
        values[docId] = raw

        if (mappingEntry.type === 'text') {
          const analyzed = analyze(String(raw))
          const index = fieldIndex(field)
          analyzed.tokens.forEach((token, i) => {
            addPosting(index, token, docId, analyzed.positions[i]!)
          })
          lengths[docId] = analyzed.tokens.length
          fieldTotals.set(field, (fieldTotals.get(field) ?? 0) + analyzed.tokens.length)
        } else {
          const term = exactTerm(mappingEntry.type, raw)
          if (term === undefined) continue
          addPosting(fieldIndex(field), term, docId, 0)
          lengths[docId] = 1
          fieldTotals.set(field, (fieldTotals.get(field) ?? 0) + 1)
        }
      }
    })

    return new Segment(
      id,
      docs,
      fields,
      fieldLengths,
      fieldTotals,
      exactValues,
      new Set(),
    )
  }

  // ── Persistence ───────────────────────────────────────────────────────

  async save(dir: string): Promise<void> {
    await mkdir(dir, { recursive: true })
    const postings: Record<string, Record<string, Posting[]>> = {}
    for (const [field, index] of this.fields) {
      const terms: Record<string, Posting[]> = {}
      for (const [term, list] of index) terms[term] = list
      postings[field] = terms
    }
    const meta = {
      id: this.id,
      docCount: this.docs.length,
      deleted: [...this.deleted],
      fieldTotals: Object.fromEntries(this.fieldTotals),
      fieldLengths: Object.fromEntries(this.fieldLengths),
      exactValues: Object.fromEntries(this.exactValues),
    }
    await Promise.all([
      writeFile(join(dir, 'meta.json'), JSON.stringify(meta)),
      writeFile(
        join(dir, 'docs.jsonl'),
        this.docs.map(doc => JSON.stringify(doc)).join('\n'),
      ),
      writeFile(join(dir, 'postings.json'), JSON.stringify(postings)),
    ])
  }

  static async load(dir: string): Promise<Segment> {
    const [metaRaw, docsRaw, postingsRaw] = await Promise.all([
      readFile(join(dir, 'meta.json'), 'utf8'),
      readFile(join(dir, 'docs.jsonl'), 'utf8'),
      readFile(join(dir, 'postings.json'), 'utf8'),
    ])
    const meta = JSON.parse(metaRaw) as {
      id: string
      deleted: number[]
      fieldTotals: Record<string, number>
      fieldLengths: Record<string, number[]>
      exactValues: Record<string, unknown[]>
    }
    const docs = docsRaw
      .split('\n')
      .filter(line => line.length > 0)
      .map(line => JSON.parse(line) as SegmentDoc)
    const postings = JSON.parse(postingsRaw) as Record<
      string,
      Record<string, Posting[]>
    >
    const fields = new Map<string, FieldIndex>()
    for (const [field, terms] of Object.entries(postings)) {
      fields.set(field, new Map(Object.entries(terms)))
    }
    return new Segment(
      meta.id,
      docs,
      fields,
      new Map(Object.entries(meta.fieldLengths)),
      new Map(Object.entries(meta.fieldTotals)),
      new Map(Object.entries(meta.exactValues)),
      new Set(meta.deleted),
    )
  }

  // ── Reads ────────────────────────────────────────────────────────────

  postings(field: string, term: string): Posting[] | undefined {
    return this.fields.get(field)?.get(term)
  }

  docFreq(field: string, term: string): number {
    const list = this.postings(field, term)
    if (!list) return 0
    let count = 0
    for (const posting of list) if (!this.deleted.has(posting.docId)) count++
    return count
  }

  docLength(field: string, docId: number): number {
    return this.fieldLengths.get(field)?.[docId] ?? 0
  }

  totalLength(field: string): number {
    return this.fieldTotals.get(field) ?? 0
  }

  exactValue(field: string, docId: number): unknown {
    return this.exactValues.get(field)?.[docId]
  }

  exactValuesFor(field: string): unknown[] | undefined {
    return this.exactValues.get(field)
  }

  getDoc(docId: number): SegmentDoc | undefined {
    return this.docs[docId]
  }

  isDeleted(docId: number): boolean {
    return this.deleted.has(docId)
  }

  markDeleted(docId: number): void {
    this.deleted.add(docId)
  }

  liveDocCount(): number {
    return this.docs.length - this.deleted.size
  }

  /** Rebuild the segment without tombstoned documents. */
  compact(mapping: Mapping): Segment {
    const kept = this.docs.filter((_, docId) => !this.deleted.has(docId))
    return Segment.build(`${this.id}-merged`, kept, mapping)
  }
}
