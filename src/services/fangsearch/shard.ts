/**
 * A shard: the write buffer, translog, segment list and merge policy for one
 * copy of an index shard.
 *
 * Writes go to an in-memory buffer and an append-only translog (durability).
 * `refresh()` turns the buffer into a searchable immutable segment
 * (near-real-time semantics, like OpenSearch's default 1s refresh).
 * Deletes are tombstones applied at search time and purged on merge.
 */

import { appendFile, mkdir, readdir, readFile, rm, writeFile } from 'fs/promises'
import { existsSync } from 'fs'
import { join } from 'path'
import {
  accumulateAggs,
  mergeAggPartials,
  type AggPartial,
} from './aggregations.js'
import { evaluateQuery, type EvalContext, type ScoredDocs } from './query.js'
import { Segment } from './segment.js'
import type { AggSpec, Mapping, Query, SortSpec, Source } from './types.js'

export type ShardHit = {
  id: string
  score: number
  version: number
  source: Source
  sortValues: Array<number | string | null>
}

export type ShardSearchResult = {
  hits: ShardHit[]
  total: number
  maxScore: number | null
  aggPartial?: AggPartial
}

type TranslogOp = {
  seq: number
  op: 'index' | 'delete'
  id: string
  version: number
  source?: Source
}

const MERGE_THRESHOLD = 4

export class Shard {
  readonly dir: string
  private mapping: Mapping
  private segments: Segment[] = []
  private buffer = new Map<string, { source: Source; version: number }>()
  private versions = new Map<string, number>()
  private deleted = new Set<string>()
  private seq = 0
  private writeChain: Promise<unknown> = Promise.resolve()

  private constructor(dir: string, mapping: Mapping) {
    this.dir = dir
    this.mapping = mapping
  }

  static async open(dir: string, mapping: Mapping): Promise<Shard> {
    const shard = new Shard(dir, mapping)
    await mkdir(dir, { recursive: true })
    await shard.loadSegments()
    await shard.replayTranslog()
    return shard
  }

  /** Keep every shard copy in sync with the index mapping. */
  updateMapping(mapping: Mapping): void {
    this.mapping = mapping
  }

  private get translogPath(): string {
    return join(this.dir, 'translog.jsonl')
  }

  private get checkpointPath(): string {
    return join(this.dir, 'checkpoint.json')
  }

  private get deletesPath(): string {
    return join(this.dir, 'deletes.json')
  }

  private get segmentsDir(): string {
    return join(this.dir, 'segments')
  }

  private async loadSegments(): Promise<void> {
    this.segments = []
    let entries: string[] = []
    try {
      entries = await readdir(this.segmentsDir)
    } catch {
      return
    }
    for (const entry of entries.sort()) {
      const segment = await Segment.load(join(this.segmentsDir, entry))
      this.segments.push(segment)
      segment.docs.forEach(doc => {
        const known = this.versions.get(doc.id) ?? 0
        if (doc.version > known) this.versions.set(doc.id, doc.version)
      })
    }
    try {
      const raw = await readFile(this.deletesPath, 'utf8')
      for (const id of JSON.parse(raw) as string[]) this.deleted.add(id)
    } catch {
      // No persisted deletes.
    }
  }

  private async replayTranslog(): Promise<void> {
    let checkpoint = 0
    try {
      checkpoint = (JSON.parse(await readFile(this.checkpointPath, 'utf8')) as {
        seq: number
      }).seq
    } catch {
      // Nothing checkpointed yet.
    }
    let raw: string
    try {
      raw = await readFile(this.translogPath, 'utf8')
    } catch {
      return
    }
    for (const line of raw.split('\n')) {
      if (!line) continue
      const op = JSON.parse(line) as TranslogOp
      this.seq = Math.max(this.seq, op.seq)
      if (op.seq <= checkpoint) continue
      if (op.op === 'index' && op.source) {
        // A crash between segment save and checkpoint can replay ops that
        // are already indexed; skip anything the segments already have.
        if ((this.versions.get(op.id) ?? 0) >= op.version) continue
        this.buffer.set(op.id, { source: op.source, version: op.version })
        this.versions.set(op.id, op.version)
      } else if (op.op === 'delete') {
        this.buffer.delete(op.id)
        this.deleted.add(op.id)
        this.versions.set(op.id, op.version)
      }
    }
  }

  private append(op: Omit<TranslogOp, 'seq'>): Promise<void> {
    const seq = ++this.seq
    const run = this.writeChain.then(async () => {
      await appendFile(this.translogPath, `${JSON.stringify({ seq, ...op })}\n`)
      return seq
    })
    this.writeChain = run.catch(() => undefined)
    return run.then(() => undefined)
  }

  /** Index one document. Returns the assigned version. */
  async index(id: string, source: Source, version?: number): Promise<number> {
    const assigned = version ?? (this.versions.get(id) ?? 0) + 1
    this.buffer.set(id, { source, version: assigned })
    this.versions.set(id, assigned)
    this.deleted.delete(id)
    await this.append({ op: 'index', id, version: assigned, source })
    return assigned
  }

  /** Delete one document. Returns the version, or undefined if unknown. */
  async delete(id: string): Promise<number | undefined> {
    if (!this.buffer.has(id) && !this.deleted.has(id)) {
      const exists = this.segments.some(segment =>
        segment.docs.some(doc => doc.id === id),
      )
      if (!exists) return undefined
    }
    const version = (this.versions.get(id) ?? 0) + 1
    this.buffer.delete(id)
    this.deleted.add(id)
    this.versions.set(id, version)
    await this.append({ op: 'delete', id, version })
    await writeFile(this.deletesPath, JSON.stringify([...this.deleted]))
    return version
  }

  /** Make buffered documents searchable by writing a new segment. */
  async refresh(): Promise<void> {
    if (this.buffer.size === 0) return
    const id = `seg-${this.seq.toString().padStart(10, '0')}`
    const docs = [...this.buffer.entries()].map(([docId, entry]) => ({
      id: docId,
      source: entry.source,
      version: entry.version,
    }))
    const segment = Segment.build(id, docs, this.mapping)
    await segment.save(join(this.segmentsDir, id))
    this.segments.push(segment)
    this.buffer.clear()
    await writeFile(this.checkpointPath, JSON.stringify({ seq: this.seq }))
    await this.maybeMerge()
  }

  private async maybeMerge(): Promise<void> {
    if (this.segments.length < MERGE_THRESHOLD) return
    await this.mergeNow()
  }

  private async mergeNow(): Promise<void> {
    if (this.segments.length === 0) return
    const merged = this.segments.flatMap(segment =>
      segment.docs
        .filter(doc => !this.deleted.has(doc.id))
        .map(doc => ({ id: doc.id, source: doc.source, version: doc.version })),
    )
    const id = `merge-${this.seq.toString().padStart(10, '0')}`
    const segment = Segment.build(id, merged, this.mapping)
    await segment.save(join(this.segmentsDir, id))
    const old = this.segments
    this.segments = [segment]
    for (const previous of old) {
      await rm(join(this.segmentsDir, previous.id), { recursive: true, force: true })
    }
  }

  async forceMerge(): Promise<void> {
    await this.refresh()
    await this.mergeNow()
  }

  get(id: string): { source: Source; version: number } | undefined {
    const buffered = this.buffer.get(id)
    if (buffered) return buffered
    if (this.deleted.has(id)) return undefined
    for (let i = this.segments.length - 1; i >= 0; i--) {
      const segment = this.segments[i]!
      for (let docId = segment.docs.length - 1; docId >= 0; docId--) {
        const doc = segment.docs[docId]
        if (doc?.id === id && !this.deleted.has(id)) {
          return { source: doc.source, version: doc.version }
        }
      }
    }
    return undefined
  }

  liveDocCount(): number {
    let count = 0
    for (const segment of this.segments) {
      for (const doc of segment.docs) if (!this.deleted.has(doc.id)) count++
    }
    for (const id of this.buffer.keys()) if (!this.deleted.has(id)) count++
    return count
  }

  stats(): { docCount: number; fieldTotals: Record<string, number> } {
    const fieldTotals: Record<string, number> = {}
    let docCount = 0
    for (const segment of this.segments) {
      segment.docs.forEach((doc, docId) => {
        if (this.deleted.has(doc.id)) return
        docCount++
        for (const field of Object.keys(this.mapping)) {
          fieldTotals[field] =
            (fieldTotals[field] ?? 0) + segment.docLength(field, docId)
        }
      })
    }
    for (const [id, entry] of this.buffer) {
      if (this.deleted.has(id)) continue
      docCount++
      // Approximate buffer contributions without re-analyzing.
      for (const field of Object.keys(this.mapping)) {
        const raw = entry.source[field]
        if (raw === undefined || raw === null) continue
        fieldTotals[field] = (fieldTotals[field] ?? 0) + 1
      }
    }
    return { docCount, fieldTotals }
  }

  private searchableSegments(): Segment[] {
    const segments = [...this.segments]
    if (this.buffer.size > 0) {
      segments.push(
        Segment.build(
          'buffer',
          [...this.buffer.entries()].map(([id, entry]) => ({
            id,
            source: entry.source,
            version: entry.version,
          })),
          this.mapping,
        ),
      )
    }
    return segments
  }

  search(options: {
    query: Query
    from?: number
    size?: number
    sort?: SortSpec[]
    aggs?: AggSpec
  }): ShardSearchResult {
    const segments = this.searchableSegments()
    const stats = this.stats()
    const avgLengths = new Map<string, number>()
    for (const [field, total] of Object.entries(stats.fieldTotals)) {
      avgLengths.set(field, stats.docCount > 0 ? total / stats.docCount : 0)
    }
    const ctx: EvalContext = {
      mapping: this.mapping,
      docCount: stats.docCount,
      avgFieldLength: field => avgLengths.get(field) ?? 0,
    }

    const sort = options.sort ?? [{ field: '_score', order: 'desc' }]
    const from = options.from ?? 0
    const size = options.size ?? 10
    const limit = from + size
    const hits: ShardHit[] = []
    let total = 0
    let maxScore: number | null = null
    let aggPartial: AggPartial | undefined

    for (const segment of segments) {
      const matched: ScoredDocs = evaluateQuery(segment, options.query, ctx)
      for (const [docId, score] of matched) {
        const doc = segment.getDoc(docId)
        if (!doc || this.deleted.has(doc.id)) continue
        total++
        if (maxScore === null || score > maxScore) maxScore = score
        hits.push({
          id: doc.id,
          score,
          version: doc.version,
          source: doc.source,
          sortValues: sort.map(spec => sortValue(spec, score, doc.source)),
        })
      }
      if (options.aggs) {
        const partial = accumulateAggs(
          options.aggs,
          segment,
          matched,
          this.mapping,
        )
        aggPartial = aggPartial
          ? mergeAggPartials(aggPartial, partial)
          : partial
      }
    }

    hits.sort((a, b) => compareHits(a, b, sort))
    return {
      hits: hits.slice(0, limit),
      total,
      maxScore,
      ...(aggPartial ? { aggPartial } : {}),
    }
  }

  async close(): Promise<void> {
    await this.writeChain.catch(() => undefined)
    await this.refresh()
  }

  /** Copy this shard's on-disk state to another directory (replica recovery). */
  async copyTo(destination: string): Promise<void> {
    await this.close()
    await rm(destination, { recursive: true, force: true })
    await mkdir(destination, { recursive: true })
    const entries = existsSync(this.dir) ? await readdir(this.dir) : []
    const { cp } = await import('fs/promises')
    for (const entry of entries) {
      await cp(join(this.dir, entry), join(destination, entry), {
        recursive: true,
      })
    }
  }
}

function normalizeSortValue(value: unknown): number | string | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'number') return value
  if (typeof value === 'boolean') return value ? 1 : 0
  const asNumber = Number(value)
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(asNumber)) {
    return asNumber
  }
  return String(value)
}

function sortValue(
  spec: SortSpec,
  score: number,
  source: Source,
): number | string | null {
  if (spec.field === '_score') return score
  return normalizeSortValue(source[spec.field])
}

export function compareHits(a: ShardHit, b: ShardHit, sort: SortSpec[]): number {
  for (let i = 0; i < sort.length; i++) {
    const order = sort[i]!.order === 'asc' ? 1 : -1
    const left = a.sortValues[i] ?? null
    const right = b.sortValues[i] ?? null
    if (left === right) continue
    if (left === null) return 1
    if (right === null) return -1
    if (typeof left === typeof right) {
      return (left < right ? -1 : 1) * order
    }
    return (String(left) < String(right) ? -1 : 1) * order
  }
  return a.id.localeCompare(b.id)
}
