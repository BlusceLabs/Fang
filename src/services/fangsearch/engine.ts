/**
 * FangSearchEngine: the facade used by the REST server and the agent tool.
 * Wraps one Cluster and exposes OpenSearch-shaped operations.
 */

import { cp, mkdir, rename, rm } from 'fs/promises'
import { join } from 'path'
import { Cluster, FangSearchError, type ClusterOptions } from './cluster.js'
import { hashId } from './indexNamespace.js'
import type {
  ClusterHealth,
  IndexMetadata,
  IndexSettings,
  Mapping,
  NodeInfo,
  SearchRequest,
  SearchResponse,
  ShardRouting,
  Source,
} from './types.js'

export type IndexDocResult = {
  _index: string
  _id: string
  _version: number
  result: 'created' | 'updated' | 'deleted'
  _shards: { total: number; successful: number; failed: number }
}

export type BulkOperation =
  | { action: 'index' | 'create'; index: string; id?: string; source: Source }
  | { action: 'delete'; index: string; id: string }

export type BulkItemResult = {
  [action: string]: {
    _index: string
    _id: string
    _version?: number
    result?: string
    status: number
    error?: { type: string; reason: string }
  }
}

export class FangSearchEngine {
  private clusterRef: Cluster
  readonly dataDir: string

  private constructor(cluster: Cluster, dataDir: string) {
    this.clusterRef = cluster
    this.dataDir = dataDir
  }

  static async open(dataDir: string, options: ClusterOptions = {}): Promise<FangSearchEngine> {
    const cluster = await Cluster.open(dataDir, options)
    return new FangSearchEngine(cluster, dataDir)
  }

  get cluster(): Cluster {
    return this.clusterRef
  }

  // ── Indices ──────────────────────────────────────────────────────────

  async createIndex(
    name: string,
    body: { settings?: Partial<IndexSettings>; mappings?: Mapping } = {},
  ): Promise<{ acknowledged: true; index: string; metadata: IndexMetadata }> {
    const metadata = await this.clusterRef.createIndex(name, body)
    return { acknowledged: true, index: name, metadata }
  }

  async deleteIndex(name: string): Promise<{ acknowledged: true }> {
    await this.clusterRef.deleteIndex(name)
    return { acknowledged: true }
  }

  getIndexMetadata(name: string): IndexMetadata {
    return this.clusterRef.getIndex(name).metadata
  }

  // ── Documents ────────────────────────────────────────────────────────

  async indexDoc(
    index: string,
    id: string | null,
    source: Source,
  ): Promise<IndexDocResult> {
    const namespace = this.clusterRef.getIndex(index)
    const docId = id ?? crypto.randomUUID()
    const existed = namespace.get(docId) !== undefined
    const { version } = await namespace.indexDoc(docId, source)
    return {
      _index: index,
      _id: docId,
      _version: version,
      result: existed ? 'updated' : 'created',
      _shards: {
        total: 1 + namespace.metadata.settings.number_of_replicas,
        successful:
          1 +
          namespace.routing[
            String(hashId(docId) % namespace.metadata.settings.number_of_shards)
          ]!.replicas.length,
        failed: 0,
      },
    }
  }

  async getDoc(
    index: string,
    id: string,
  ): Promise<{ _index: string; _id: string; _version: number; found: true; _source: Source } | { _index: string; _id: string; found: false }> {
    const doc = this.clusterRef.getIndex(index).get(id)
    if (!doc) return { _index: index, _id: id, found: false }
    return {
      _index: index,
      _id: id,
      _version: doc.version,
      found: true,
      _source: doc.source,
    }
  }

  async deleteDoc(
    index: string,
    id: string,
  ): Promise<IndexDocResult> {
    const namespace = this.clusterRef.getIndex(index)
    const result = await namespace.deleteDoc(id)
    if (!result) {
      throw new FangSearchError(
        'document_missing_exception',
        `[${id}]: document missing`,
        404,
      )
    }
    return {
      _index: index,
      _id: id,
      _version: result.version,
      result: 'deleted',
      _shards: { total: 1, successful: 1, failed: 0 },
    }
  }

  async bulk(operations: BulkOperation[]): Promise<{
    took: number
    errors: boolean
    items: BulkItemResult[]
  }> {
    const started = performance.now()
    const items: BulkItemResult[] = []
    let errors = false
    for (const operation of operations) {
      try {
        if (operation.action === 'delete') {
          const result = await this.deleteDoc(operation.index, operation.id)
          items.push({
            delete: {
              _index: result._index,
              _id: result._id,
              _version: result._version,
              result: 'deleted',
              status: 200,
            },
          })
        } else {
          const result = await this.indexDoc(
            operation.index,
            operation.id ?? null,
            operation.source,
          )
          items.push({
            [operation.action]: {
              _index: result._index,
              _id: result._id,
              _version: result._version,
              result: result.result,
              status: result.result === 'created' ? 201 : 200,
            },
          })
        }
      } catch (error) {
        errors = true
        const failure = error as FangSearchError
        items.push({
          [operation.action]: {
            _index: operation.index,
            _id: 'id' in operation ? (operation.id ?? '') : '',
            status: failure.status ?? 500,
            error: {
              type: failure.type ?? 'exception',
              reason: failure.message,
            },
          },
        })
      }
    }
    return {
      took: Math.max(Math.round(performance.now() - started), 1),
      errors,
      items,
    }
  }

  // ── Search ───────────────────────────────────────────────────────────

  search(index: string | null, request: SearchRequest): SearchResponse {
    if (index) return this.clusterRef.getIndex(index).search(request)
    // Search every index and merge the hit lists by score.
    const started = performance.now()
    const responses = Object.keys(this.clusterRef.state.indices)
      .filter(name => this.clusterRef.hasIndex(name))
      .map(name => this.clusterRef.getIndex(name).search(request))
    const hits = responses
      .flatMap(response => response.hits.hits)
      .sort((a, b) => (b._score ?? 0) - (a._score ?? 0))
    return {
      took: Math.max(Math.round(performance.now() - started), 1),
      timed_out: false,
      hits: {
        total: {
          value: responses.reduce((sum, response) => sum + response.hits.total.value, 0),
          relation: 'eq',
        },
        max_score: hits.reduce<number | null>(
          (max, hit) =>
            hit._score === null ? max : max === null ? hit._score : Math.max(max, hit._score),
          null,
        ),
        hits: hits.slice(request.from ?? 0, (request.from ?? 0) + (request.size ?? 10)),
      },
    }
  }

  async refresh(index?: string): Promise<{ _shards: { total: number; successful: number; failed: number } }> {
    if (index) {
      await this.clusterRef.getIndex(index).refresh()
    } else {
      for (const name of Object.keys(this.clusterRef.state.indices)) {
        if (this.clusterRef.hasIndex(name)) await this.clusterRef.getIndex(name).refresh()
      }
    }
    return { _shards: { total: 1, successful: 1, failed: 0 } }
  }

  async forceMerge(index?: string): Promise<void> {
    if (index) {
      await this.clusterRef.getIndex(index).forceMerge()
      return
    }
    for (const name of Object.keys(this.clusterRef.state.indices)) {
      if (this.clusterRef.hasIndex(name)) await this.clusterRef.getIndex(name).forceMerge()
    }
  }

  // ── Cluster ops ──────────────────────────────────────────────────────

  health(): ClusterHealth {
    return this.clusterRef.health()
  }

  clusterState(): {
    cluster_name: string
    version: number
    master: string
    nodes: NodeInfo[]
    indices: Record<string, IndexMetadata>
    routing: Record<string, Record<string, ShardRouting>>
  } {
    const state = this.clusterRef.state
    return {
      cluster_name: state.cluster_name,
      version: state.version,
      master: state.master,
      nodes: state.nodes,
      indices: state.indices,
      routing: state.routing,
    }
  }

  catIndices(): Array<Record<string, unknown>> {
    return this.clusterRef.catIndices()
  }

  catShards(): Array<Record<string, unknown>> {
    return this.clusterRef.catShards()
  }

  failNode(nodeId: string): Promise<ClusterHealth> {
    return this.clusterRef.failNode(nodeId)
  }

  startNode(nodeId: string): Promise<ClusterHealth> {
    return this.clusterRef.startNode(nodeId)
  }

  // ── Snapshots ────────────────────────────────────────────────────────

  private get snapshotsDir(): string {
    return join(this.dataDir, 'snapshots')
  }

  async snapshot(name: string): Promise<{ acknowledged: true; snapshot: string }> {
    const target = join(this.snapshotsDir, name)
    await rm(target, { recursive: true, force: true })
    await mkdir(target, { recursive: true })
    await cp(join(this.dataDir, 'indices'), join(target, 'indices'), {
      recursive: true,
    })
    await cp(join(this.dataDir, 'cluster.json'), join(target, 'cluster.json'))
    return { acknowledged: true, snapshot: name }
  }

  async restore(name: string): Promise<{ acknowledged: true; snapshot: string }> {
    const source = join(this.snapshotsDir, name)
    const staging = join(this.dataDir, `restore-${name}`)
    await rm(staging, { recursive: true, force: true })
    await cp(source, staging, { recursive: true })
    await this.clusterRef.close()
    await rm(join(this.dataDir, 'indices'), { recursive: true, force: true })
    await cp(join(staging, 'indices'), join(this.dataDir, 'indices'), {
      recursive: true,
    })
    await rename(join(staging, 'cluster.json'), join(this.dataDir, 'cluster.json'))
    await rm(staging, { recursive: true, force: true })
    this.clusterRef = await Cluster.open(this.dataDir)
    return { acknowledged: true, snapshot: name }
  }

  async close(): Promise<void> {
    await this.clusterRef.close()
  }
}
