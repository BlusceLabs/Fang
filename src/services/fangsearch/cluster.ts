/**
 * The cluster: node registry, shard allocation, replica promotion and
 * cluster health.
 *
 * Nodes are logical (this runs in one process), but allocation, routing and
 * failover behave like a real multi-node cluster: primaries are spread round
 * robin across nodes, replicas live on different nodes, failing a node
 * promotes its replicas and reallocates copies onto surviving nodes, and
 * health turns yellow/red when copies cannot be assigned.
 */

import { existsSync } from 'fs'
import { mkdir, readFile, rename, rm, writeFile } from 'fs/promises'
import { join } from 'path'
import { ensureIndexDir, IndexNamespace } from './indexNamespace.js'
import type {
  ClusterHealth,
  ClusterState,
  IndexMetadata,
  IndexSettings,
  Mapping,
  NodeInfo,
  ShardRouting,
} from './types.js'

export class FangSearchError extends Error {
  readonly type: string
  readonly status: number

  constructor(type: string, reason: string, status: number) {
    super(reason)
    this.type = type
    this.status = status
  }
}

const DEFAULT_SETTINGS: IndexSettings = {
  number_of_shards: 1,
  number_of_replicas: 1,
  refresh_interval_ms: 1000,
}

export type ClusterOptions = {
  clusterName?: string
  numberOfNodes?: number
}

export class Cluster {
  state: ClusterState
  readonly dataDir: string
  private readonly indices = new Map<string, IndexNamespace>()

  private constructor(state: ClusterState, dataDir: string) {
    this.state = state
    this.dataDir = dataDir
  }

  static async open(dataDir: string, options: ClusterOptions = {}): Promise<Cluster> {
    await mkdir(dataDir, { recursive: true })
    const statePath = join(dataDir, 'cluster.json')
    let state: ClusterState | undefined
    if (existsSync(statePath)) {
      state = JSON.parse(await readFile(statePath, 'utf8')) as ClusterState
    }
    state ??= createInitialState(
      options.clusterName ?? 'fangsearch',
      options.numberOfNodes ?? 3,
    )
    const cluster = new Cluster(state, dataDir)
    for (const name of Object.keys(state.indices)) {
      await cluster.openIndex(name)
    }
    await cluster.persist()
    return cluster
  }

  private async openIndex(name: string): Promise<void> {
    const metadata = this.state.indices[name]
    const routing = this.state.routing[name]
    if (!metadata || !routing) return
    const namespace = new IndexNamespace(metadata, routing, this.dataDir)
    for (const [shardKey, shardRouting] of Object.entries(routing)) {
      const shard = Number(shardKey)
      const assigned = [
        ...(shardRouting.primary ? [shardRouting.primary] : []),
        ...shardRouting.replicas,
      ]
      for (const nodeId of assigned) {
        const node = this.state.nodes.find(n => n.id === nodeId)
        if (node?.status !== 'alive') continue
        await namespace.openCopy(shard, nodeId)
      }
    }
    namespace.startRefreshTimer()
    this.indices.set(name, namespace)
  }

  private aliveNodes(): string[] {
    return this.state.nodes.filter(n => n.status === 'alive').map(n => n.id)
  }

  private allocate(
    shard: number,
    settings: IndexSettings,
    seed: number,
  ): ShardRouting {
    const alive = this.aliveNodes()
    if (alive.length === 0) return { primary: null, replicas: [] }
    const primary = alive[(shard + seed) % alive.length]!
    const replicas: string[] = []
    for (let i = 1; i < alive.length && replicas.length < settings.number_of_replicas; i++) {
      const candidate = alive[(alive.indexOf(primary) + i) % alive.length]!
      if (candidate !== primary) replicas.push(candidate)
    }
    return { primary, replicas }
  }

  async persist(): Promise<void> {
    this.state.version++
    const path = join(this.dataDir, 'cluster.json')
    const tmp = `${path}.tmp`
    await writeFile(tmp, JSON.stringify(this.state, null, 2))
    await rename(tmp, path)
  }

  private indexOrThrow(name: string): IndexNamespace {
    const index = this.indices.get(name)
    if (!index) {
      throw new FangSearchError(
        'index_not_found_exception',
        `no such index [${name}]`,
        404,
      )
    }
    return index
  }

  getIndex(name: string): IndexNamespace {
    return this.indexOrThrow(name)
  }

  hasIndex(name: string): boolean {
    return this.indices.has(name)
  }

  async createIndex(
    name: string,
    body: { settings?: Partial<IndexSettings>; mappings?: Mapping } = {},
  ): Promise<IndexMetadata> {
    if (this.indices.has(name)) {
      throw new FangSearchError(
        'resource_already_exists_exception',
        `index [${name}] already exists`,
        400,
      )
    }
    const settings: IndexSettings = { ...DEFAULT_SETTINGS, ...body.settings }
    if (settings.number_of_shards < 1 || settings.number_of_shards > 1024) {
      throw new FangSearchError(
        'illegal_argument_exception',
        'number_of_shards must be between 1 and 1024',
        400,
      )
    }
    if (settings.number_of_replicas < 0) {
      throw new FangSearchError(
        'illegal_argument_exception',
        'number_of_replicas must be >= 0',
        400,
      )
    }
    const metadata: IndexMetadata = {
      uuid: crypto.randomUUID(),
      name,
      settings,
      mappings: body.mappings ?? {},
      created_at: Date.now(),
    }
    const seed = Object.keys(this.state.indices).length
    const routing: Record<string, ShardRouting> = {}
    for (let shard = 0; shard < settings.number_of_shards; shard++) {
      routing[String(shard)] = this.allocate(shard, settings, seed)
    }
    this.state.indices[name] = metadata
    this.state.routing[name] = routing
    await ensureIndexDir(this.dataDir, name)
    const namespace = new IndexNamespace(metadata, routing, this.dataDir)
    for (const [shardKey, shardRouting] of Object.entries(routing)) {
      const shard = Number(shardKey)
      for (const nodeId of [
        ...(shardRouting.primary ? [shardRouting.primary] : []),
        ...shardRouting.replicas,
      ]) {
        await namespace.openCopy(shard, nodeId)
      }
    }
    namespace.startRefreshTimer()
    this.indices.set(name, namespace)
    await this.persist()
    return metadata
  }

  async deleteIndex(name: string): Promise<void> {
    const namespace = this.indexOrThrow(name)
    await namespace.close()
    this.indices.delete(name)
    delete this.state.indices[name]
    delete this.state.routing[name]
    await rm(join(this.dataDir, 'indices', name), { recursive: true, force: true })
    await this.persist()
  }

  /** Copy a shard's data to a new node and open it there (replica recovery). */
  private async assignCopy(
    index: string,
    shard: number,
    fromNode: string,
    toNode: string,
  ): Promise<void> {
    const namespace = this.indexOrThrow(index)
    const source = await namespace.closeCopy(shard, fromNode)
    if (!source) return
    // Reopen the source (closeCopy released it) after copying.
    await source.copyTo(namespace.copyDir(shard, toNode))
    await namespace.openCopy(shard, fromNode)
    await namespace.openCopy(shard, toNode)
  }

  async failNode(nodeId: string): Promise<ClusterHealth> {
    const node = this.state.nodes.find(n => n.id === nodeId)
    if (!node) {
      throw new FangSearchError('node_not_found', `node [${nodeId}] not found`, 404)
    }
    node.status = 'dead'
    if (this.state.master === nodeId) {
      this.state.master = this.aliveNodes()[0] ?? nodeId
    }
    for (const [indexName, routing] of Object.entries(this.state.routing)) {
      const namespace = this.indices.get(indexName)
      const settings = this.state.indices[indexName]!.settings
      for (const [shardKey, shardRouting] of Object.entries(routing)) {
        const shard = Number(shardKey)
        if (shardRouting.primary === nodeId) {
          const promoted = shardRouting.replicas.shift() ?? null
          shardRouting.primary = promoted
        }
        shardRouting.replicas = shardRouting.replicas.filter(id => id !== nodeId)
        await namespace?.closeCopy(shard, nodeId)
        if (
          namespace &&
          shardRouting.primary &&
          shardRouting.replicas.length < settings.number_of_replicas
        ) {
          const candidate = this.aliveNodes().find(
            id =>
              id !== shardRouting.primary && !shardRouting.replicas.includes(id),
          )
          if (candidate) {
            await this.assignCopy(indexName, shard, shardRouting.primary, candidate)
            shardRouting.replicas.push(candidate)
          }
        }
      }
    }
    await this.persist()
    return this.health()
  }

  async startNode(nodeId: string): Promise<ClusterHealth> {
    const node = this.state.nodes.find(n => n.id === nodeId)
    if (!node) {
      throw new FangSearchError('node_not_found', `node [${nodeId}] not found`, 404)
    }
    node.status = 'alive'
    for (const [indexName, routing] of Object.entries(this.state.routing)) {
      const namespace = this.indices.get(indexName)
      if (!namespace) continue
      const settings = this.state.indices[indexName]!.settings
      for (const [shardKey, shardRouting] of Object.entries(routing)) {
        const shard = Number(shardKey)
        if (!shardRouting.primary) {
          shardRouting.primary = nodeId
          await namespace.openCopy(shard, nodeId)
        } else if (
          shardRouting.replicas.length < settings.number_of_replicas &&
          shardRouting.primary !== nodeId &&
          !shardRouting.replicas.includes(nodeId)
        ) {
          await this.assignCopy(indexName, shard, shardRouting.primary, nodeId)
          shardRouting.replicas.push(nodeId)
        }
      }
    }
    await this.persist()
    return this.health()
  }

  health(): ClusterHealth {
    let activePrimary = 0
    let activeShards = 0
    let unassigned = 0
    for (const [indexName, routing] of Object.entries(this.state.routing)) {
      const settings = this.state.indices[indexName]!.settings
      for (const shardRouting of Object.values(routing)) {
        if (shardRouting.primary) {
          activePrimary++
          activeShards++
        } else {
          unassigned++
        }
        activeShards += shardRouting.replicas.length
        unassigned += settings.number_of_replicas - shardRouting.replicas.length
      }
    }
    const status: ClusterHealth['status'] =
      unassigned > 0
        ? activePrimary === totalPrimaries(this.state)
          ? 'yellow'
          : 'red'
        : 'green'
    const alive = this.aliveNodes().length
    return {
      cluster_name: this.state.cluster_name,
      status,
      number_of_nodes: alive,
      number_of_data_nodes: alive,
      active_primary_shards: activePrimary,
      active_shards: activeShards,
      unassigned_shards: unassigned,
      relocating_shards: 0,
      initializing_shards: 0,
    }
  }

  catIndices(): Array<Record<string, unknown>> {
    return Object.entries(this.state.indices).map(([name, metadata]) => {
      const namespace = this.indices.get(name)
      return {
        health: this.indexHealth(name),
        status: 'open',
        index: name,
        uuid: metadata.uuid,
        pri: metadata.settings.number_of_shards,
        rep: metadata.settings.number_of_replicas,
        'docs.count': namespace?.docCount() ?? 0,
      }
    })
  }

  private indexHealth(name: string): 'green' | 'yellow' | 'red' {
    const routing = this.state.routing[name] ?? {}
    const settings = this.state.indices[name]!.settings
    const missingPrimary = Object.values(routing).some(s => !s.primary)
    if (missingPrimary) return 'red'
    const missingReplica = Object.values(routing).some(
      s => s.replicas.length < settings.number_of_replicas,
    )
    return missingReplica ? 'yellow' : 'green'
  }

  catShards(): Array<Record<string, unknown>> {
    const rows: Array<Record<string, unknown>> = []
    for (const [indexName, routing] of Object.entries(this.state.routing)) {
      const namespace = this.indices.get(indexName)
      for (const [shardKey, shardRouting] of Object.entries(routing)) {
        const shard = Number(shardKey)
        if (shardRouting.primary) {
          rows.push({
            index: indexName,
            shard,
            prirep: 'p',
            state: 'STARTED',
            node: shardRouting.primary,
            docs: namespace?.docCount() ?? 0,
          })
        } else {
          rows.push({
            index: indexName,
            shard,
            prirep: 'p',
            state: 'UNASSIGNED',
            node: null,
          })
        }
        shardRouting.replicas.forEach((nodeId, i) => {
          rows.push({
            index: indexName,
            shard,
            prirep: 'r',
            replica: i,
            state: 'STARTED',
            node: nodeId,
          })
        })
      }
    }
    return rows
  }

  nodes(): NodeInfo[] {
    return this.state.nodes
  }

  async close(): Promise<void> {
    for (const namespace of this.indices.values()) await namespace.close()
    this.indices.clear()
    await this.persist()
  }
}

function totalPrimaries(state: ClusterState): number {
  let total = 0
  for (const routing of Object.values(state.routing)) {
    total += Object.keys(routing).length
  }
  return total
}

function createInitialState(clusterName: string, numberOfNodes: number): ClusterState {
  const nodes: NodeInfo[] = Array.from({ length: Math.max(numberOfNodes, 1) }, (_, i) => ({
    id: `node-${i}`,
    name: `fang-${i}`,
    status: 'alive' as const,
  }))
  return {
    cluster_name: clusterName,
    version: 0,
    master: nodes[0]!.id,
    nodes,
    indices: {},
    routing: {},
  }
}
