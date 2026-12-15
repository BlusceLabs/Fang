/**
 * One index: mapping + settings, shard routing, primary/replica copies, and
 * the coordinator that merges per-shard search results.
 */

import { mkdir } from 'fs/promises'
import { join } from 'path'
import { finishAggs, mergeAggPartials, type AggPartial } from './aggregations.js'
import { compareHits, Shard, type ShardHit } from './shard.js'
import type {
  AggSpec,
  Hit,
  IndexMetadata,
  Mapping,
  SearchRequest,
  SearchResponse,
  ShardRouting,
  SortSpec,
  Source,
} from './types.js'

/** FNV-1a: deterministic document → shard routing. */
export function hashId(id: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/

/** Dynamic mapping: infer field types from the first value seen. */
export function detectMapping(mapping: Mapping, source: Source): Mapping {
  let updated: Mapping | undefined
  for (const [field, value] of Object.entries(source)) {
    if (value === null || value === undefined || mapping[field]) continue
    const type =
      typeof value === 'number'
        ? 'number'
        : typeof value === 'boolean'
          ? 'boolean'
          : typeof value === 'string' && DATE_PATTERN.test(value)
            ? 'date'
            : 'text'
    updated ??= { ...mapping }
    updated[field] = { type }
  }
  return updated ?? mapping
}

export class IndexNamespace {
  readonly metadata: IndexMetadata
  readonly routing: Record<string, ShardRouting>
  private readonly dataDir: string
  /** shard number → node id → shard copy */
  private readonly copies = new Map<number, Map<string, Shard>>()
  private roundRobin = 0
  private refreshTimer?: ReturnType<typeof setInterval>

  constructor(
    metadata: IndexMetadata,
    routing: Record<string, ShardRouting>,
    dataDir: string,
  ) {
    this.metadata = metadata
    this.routing = routing
    this.dataDir = dataDir
  }

  private get shardsDir(): string {
    return join(this.dataDir, 'indices', this.metadata.name, 'shards')
  }

  copyDir(shard: number, nodeId: string): string {
    return join(this.shardsDir, String(shard), nodeId)
  }

  /** Open (or create) the shard copies assigned in the routing table. */
  async openCopy(shard: number, nodeId: string): Promise<void> {
    let byNode = this.copies.get(shard)
    if (!byNode) {
      byNode = new Map()
      this.copies.set(shard, byNode)
    }
    if (byNode.has(nodeId)) return
    const copy = await Shard.open(
      this.copyDir(shard, nodeId),
      this.metadata.mappings,
    )
    byNode.set(nodeId, copy)
  }

  async closeCopy(shard: number, nodeId: string): Promise<Shard | undefined> {
    const copy = this.copies.get(shard)?.get(nodeId)
    if (!copy) return undefined
    await copy.close()
    this.copies.get(shard)?.delete(nodeId)
    return copy
  }

  async close(): Promise<void> {
    if (this.refreshTimer) clearInterval(this.refreshTimer)
    for (const byNode of this.copies.values()) {
      for (const copy of byNode.values()) await copy.close()
    }
    this.copies.clear()
  }

  /** Start the near-real-time refresh loop (default 1s). */
  startRefreshTimer(): void {
    if (this.refreshTimer) return
    const timer = setInterval(
      () => void this.refresh().catch(() => undefined),
      this.metadata.settings.refresh_interval_ms,
    )
    timer.unref?.()
    this.refreshTimer = timer
  }

  private primaryCopy(shard: number): Shard | undefined {
    const primaryNode = this.routing[String(shard)]?.primary
    if (!primaryNode) return undefined
    return this.copies.get(shard)?.get(primaryNode)
  }

  private updateMappingIfNeeded(source: Source): void {
    const updated = detectMapping(this.metadata.mappings, source)
    if (updated === this.metadata.mappings) return
    this.metadata.mappings = updated
    for (const byNode of this.copies.values()) {
      for (const copy of byNode.values()) copy.updateMapping(updated)
    }
  }

  /** Index a document: primary first, then every assigned replica. */
  async indexDoc(
    id: string,
    source: Source,
  ): Promise<{ version: number; shard: number }> {
    this.updateMappingIfNeeded(source)
    const shard = hashId(id) % this.metadata.settings.number_of_shards
    const primary = this.primaryCopy(shard)
    if (!primary) {
      throw Object.assign(
        new Error(`primary shard ${shard} of [${this.metadata.name}] is unassigned`),
        { type: 'unavailable_shards_exception', status: 503 },
      )
    }
    const version = await primary.index(id, source)
    const replicas = this.routing[String(shard)]?.replicas ?? []
    for (const nodeId of replicas) {
      const replica = this.copies.get(shard)?.get(nodeId)
      if (replica) await replica.index(id, source, version)
    }
    return { version, shard }
  }

  async deleteDoc(id: string): Promise<{ version: number; shard: number } | undefined> {
    const shard = hashId(id) % this.metadata.settings.number_of_shards
    const primary = this.primaryCopy(shard)
    if (!primary) return undefined
    const version = await primary.delete(id)
    if (version === undefined) return undefined
    for (const nodeId of this.routing[String(shard)]?.replicas ?? []) {
      const replica = this.copies.get(shard)?.get(nodeId)
      if (replica) await replica.delete(id)
    }
    return { version, shard }
  }

  get(id: string): { source: Source; version: number } | undefined {
    const shard = hashId(id) % this.metadata.settings.number_of_shards
    const available = [...(this.copies.get(shard)?.values() ?? [])]
    return available[0]?.get(id)
  }

  async refresh(): Promise<void> {
    for (const byNode of this.copies.values()) {
      for (const copy of byNode.values()) await copy.refresh()
    }
  }

  async forceMerge(): Promise<void> {
    for (const byNode of this.copies.values()) {
      for (const copy of byNode.values()) await copy.forceMerge()
    }
  }

  /** Live document count, read from one copy per shard. */
  docCount(): number {
    let count = 0
    for (const shard of this.copies.keys()) {
      const copy = this.primaryCopy(shard) ?? [...this.copies.get(shard)!.values()][0]
      count += copy?.liveDocCount() ?? 0
    }
    return count
  }

  /** Search: one copy per shard, then merge hits/scores/aggregations. */
  search(request: SearchRequest): SearchResponse {
    const started = performance.now()
    const query = request.query ?? { type: 'match_all' as const }
    const from = request.from ?? 0
    const size = request.size ?? 10
    const sort: SortSpec[] = request.sort?.length
      ? request.sort
      : [{ field: '_score', order: 'desc' }]

    const shardCount = this.metadata.settings.number_of_shards
    const hits: Array<ShardHit & { shard: number }> = []
    let total = 0
    let maxScore: number | null = null
    let aggPartial: AggPartial | undefined
    let searched = 0

    for (let shard = 0; shard < shardCount; shard++) {
      const available = [...(this.copies.get(shard)?.values() ?? [])]
      if (available.length === 0) continue
      const copy = available[this.roundRobin++ % available.length]!
      const result = copy.search({
        query,
        from,
        size,
        sort,
        aggs: request.aggs,
      })
      searched++
      total += result.total
      if (result.maxScore !== null) {
        maxScore = maxScore === null ? result.maxScore : Math.max(maxScore, result.maxScore)
      }
      for (const hit of result.hits) hits.push({ ...hit, shard })
      if (result.aggPartial) {
        aggPartial = aggPartial
          ? mergeAggPartials(aggPartial, result.aggPartial)
          : result.aggPartial
      }
    }

    hits.sort((a, b) => compareHits(a, b, sort))
    const page = hits.slice(from, from + size)
    const responseHits: Hit[] = page.map(hit => ({
      _index: this.metadata.name,
      _id: hit.id,
      _score: hit.score,
      _version: hit.version,
      _source: projectSource(hit.source, request._source),
    }))

    const aggregations: Record<string, unknown> | undefined =
      aggPartial && request.aggs
        ? finishAggs(aggPartial, request.aggs)
        : undefined

    return {
      took: Math.max(Math.round(performance.now() - started), 1),
      timed_out: false,
      hits: {
        total: { value: total, relation: 'eq' },
        max_score: maxScore,
        hits: responseHits,
      },
      ...(aggregations ? { aggregations } : {}),
      _shards: {
        total: shardCount,
        successful: searched,
        skipped: 0,
        failed: shardCount - searched,
      },
    } as SearchResponse
  }
}

function projectSource(
  source: Source,
  filter: SearchRequest['_source'],
): Source {
  if (filter === undefined || filter === true) return source
  if (filter === false) return {}
  const projected: Source = {}
  for (const field of filter) {
    if (field in source) projected[field] = source[field]
  }
  return projected
}

export async function ensureIndexDir(
  dataDir: string,
  name: string,
): Promise<void> {
  await mkdir(join(dataDir, 'indices', name), { recursive: true })
}

export type { AggSpec }
