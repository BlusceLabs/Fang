/**
 * FangSearch: a small OpenSearch-style search engine.
 *
 * Types shared by the indexing pipeline (analyzer → segments → shards), the
 * distributed layer (cluster state, routing, replicas) and the REST API.
 */

export type FieldType = 'text' | 'keyword' | 'number' | 'date' | 'boolean'

export type FieldMapping = {
  type: FieldType
}

export type Mapping = Record<string, FieldMapping>

export type Source = Record<string, unknown>

export type IndexSettings = {
  number_of_shards: number
  number_of_replicas: number
  refresh_interval_ms: number
}

export type IndexMetadata = {
  uuid: string
  name: string
  settings: IndexSettings
  mappings: Mapping
  created_at: number
}

// ── Query DSL (internal AST) ─────────────────────────────────────────────

export type Query =
  | { type: 'match_all' }
  | { type: 'match'; field: string; value: string; operator?: 'and' | 'or'; boost?: number }
  | { type: 'match_phrase'; field: string; value: string }
  | { type: 'term'; field: string; value: unknown }
  | { type: 'terms'; field: string; values: unknown[] }
  | {
      type: 'range'
      field: string
      gte?: unknown
      gt?: unknown
      lte?: unknown
      lt?: unknown
    }
  | {
      type: 'bool'
      must?: Query[]
      should?: Query[]
      filter?: Query[]
      must_not?: Query[]
      minimum_should_match?: number
    }

export type SortSpec =
  | { field: '_score'; order: 'asc' | 'desc' }
  | { field: string; order: 'asc' | 'desc' }

export type AggSpec = Record<
  string,
  {
    terms?: { field: string; size?: number }
    date_histogram?: {
      field: string
      calendar_interval: 'hour' | 'day' | 'month' | 'year'
    }
    range?: { field: string; ranges: Array<{ from?: number; to?: number }> }
    avg?: { field: string }
    sum?: { field: string }
    min?: { field: string }
    max?: { field: string }
    stats?: { field: string }
    cardinality?: { field: string }
  }
>

export type SearchRequest = {
  query?: Query
  sort?: SortSpec[]
  from?: number
  size?: number
  aggs?: AggSpec
  _source?: boolean | string[]
}

export type Hit = {
  _index: string
  _id: string
  _score: number | null
  _version: number
  _source: Source
  highlight?: Record<string, string[]>
}

export type SearchResponse = {
  took: number
  timed_out: boolean
  hits: {
    total: { value: number; relation: 'eq' | 'gte' }
    max_score: number | null
    hits: Hit[]
  }
  aggregations?: Record<string, unknown>
  _shards?: {
    total: number
    successful: number
    skipped: number
    failed: number
  }
}

// ── Cluster ──────────────────────────────────────────────────────────────

export type NodeInfo = {
  id: string
  name: string
  status: 'alive' | 'dead'
}

/** Which node holds the primary and replica copies of one shard. */
export type ShardRouting = {
  primary: string | null
  replicas: string[]
}

export type ClusterState = {
  cluster_name: string
  version: number
  master: string
  nodes: NodeInfo[]
  indices: Record<string, IndexMetadata>
  /** index name → shard number → routing */
  routing: Record<string, Record<string, ShardRouting>>
}

export type ClusterHealth = {
  cluster_name: string
  status: 'green' | 'yellow' | 'red'
  number_of_nodes: number
  number_of_data_nodes: number
  active_primary_shards: number
  active_shards: number
  unassigned_shards: number
  relocating_shards: number
  initializing_shards: number
}

export type IndexErrorBody = {
  error: { type: string; reason: string }
  status: number
}
