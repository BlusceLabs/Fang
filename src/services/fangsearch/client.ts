/**
 * HTTP client for the local FangSearch server (OpenSearch-shaped helpers).
 */

import type { BulkOperation } from './engine.js'
import { ensureFangSearchServer, type StartFangSearchOptions } from './server.js'
import type {
  ClusterHealth,
  IndexMetadata,
  IndexSettings,
  Mapping,
  SearchRequest,
  SearchResponse,
} from './types.js'

export class FangSearchClientError extends Error {
  readonly status: number
  readonly type: string

  constructor(status: number, type: string, reason: string) {
    super(reason)
    this.status = status
    this.type = type
  }
}

export class FangSearchClient {
  readonly baseUrl: string

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl
  }

  /** Discover the local server (starting one if needed). */
  static async ensure(
    options: StartFangSearchOptions = {},
  ): Promise<FangSearchClient> {
    const { url } = await ensureFangSearchServer(options)
    return new FangSearchClient(url)
  }

  async request<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      ...(body !== undefined
        ? {
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {}),
    })
    const text = await response.text()
    const parsed = text ? (JSON.parse(text) as unknown) : undefined
    if (!response.ok) {
      const errorBody = parsed as
        | { error?: { type?: string; reason?: string } }
        | undefined
      throw new FangSearchClientError(
        response.status,
        errorBody?.error?.type ?? 'unknown_error',
        errorBody?.error?.reason ?? `HTTP ${response.status}`,
      )
    }
    return parsed as T
  }

  // ── Indices ──────────────────────────────────────────────────────────

  createIndex(
    name: string,
    body: { settings?: Partial<IndexSettings>; mappings?: Mapping } = {},
  ): Promise<{ acknowledged: boolean }> {
    return this.request('PUT', `/${encodeURIComponent(name)}`, body)
  }

  /** Create the index unless it already exists. */
  async ensureIndex(
    name: string,
    body: { settings?: Partial<IndexSettings>; mappings?: Mapping } = {},
  ): Promise<void> {
    try {
      await this.createIndex(name, body)
    } catch (error) {
      if (
        error instanceof FangSearchClientError &&
        error.type === 'resource_already_exists_exception'
      ) {
        return
      }
      throw error
    }
  }

  deleteIndex(name: string): Promise<{ acknowledged: boolean }> {
    return this.request('DELETE', `/${encodeURIComponent(name)}`)
  }

  getIndex(name: string): Promise<IndexMetadata> {
    return this.request('GET', `/${encodeURIComponent(name)}`)
  }

  // ── Documents ───────────────────────────────────────────────────────

  indexDoc(
    index: string,
    id: string | null,
    source: Record<string, unknown>,
  ): Promise<{ _id: string; _version: number; result: string }> {
    return id
      ? this.request(
          'PUT',
          `/${encodeURIComponent(index)}/_doc/${encodeURIComponent(id)}`,
          source,
        )
      : this.request('POST', `/${encodeURIComponent(index)}/_doc`, source)
  }

  async bulk(operations: BulkOperation[]): Promise<{
    took: number
    errors: boolean
    items: unknown[]
  }> {
    const lines: string[] = []
    for (const operation of operations) {
      if (operation.action === 'delete') {
        lines.push(
          JSON.stringify({
            delete: { _index: operation.index, _id: operation.id },
          }),
        )
      } else {
        lines.push(
          JSON.stringify({
            [operation.action]: {
              _index: operation.index,
              ...(operation.id ? { _id: operation.id } : {}),
            },
          }),
        )
        lines.push(JSON.stringify(operation.source))
      }
    }
    const response = await fetch(`${this.baseUrl}/_bulk`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-ndjson' },
      body: `${lines.join('\n')}\n`,
    })
    const text = await response.text()
    const parsed = text ? (JSON.parse(text) as unknown) : undefined
    if (!response.ok) {
      const errorBody = parsed as
        | { error?: { type?: string; reason?: string } }
        | undefined
      throw new FangSearchClientError(
        response.status,
        errorBody?.error?.type ?? 'unknown_error',
        errorBody?.error?.reason ?? `HTTP ${response.status}`,
      )
    }
    return parsed as { took: number; errors: boolean; items: unknown[] }
  }

  deleteDoc(index: string, id: string): Promise<unknown> {
    return this.request(
      'DELETE',
      `/${encodeURIComponent(index)}/_doc/${encodeURIComponent(id)}`,
    )
  }

  // ── Search ──────────────────────────────────────────────────────────

  search(
    index: string | null,
    request: SearchRequest | Record<string, unknown>,
  ): Promise<SearchResponse> {
    const path = index
      ? `/${encodeURIComponent(index)}/_search`
      : '/_search'
    return this.request('POST', path, request)
  }

  refresh(index?: string): Promise<unknown> {
    return this.request('POST', index ? `/${encodeURIComponent(index)}/_refresh` : '/_refresh')
  }

  forceMerge(index?: string): Promise<unknown> {
    return this.request(
      'POST',
      index ? `/${encodeURIComponent(index)}/_forcemerge` : '/_forcemerge',
    )
  }

  // ── Cluster ─────────────────────────────────────────────────────────

  health(): Promise<ClusterHealth> {
    return this.request('GET', '/_cluster/health')
  }

  clusterState(): Promise<Record<string, unknown>> {
    return this.request('GET', '/_cluster/state')
  }

  catIndices(): Promise<Array<Record<string, unknown>>> {
    return this.request('GET', '/_cat/indices?format=json')
  }

  catShards(): Promise<Array<Record<string, unknown>>> {
    return this.request('GET', '/_cat/shards?format=json')
  }

  failNode(nodeId: string): Promise<ClusterHealth> {
    return this.request('POST', `/_cluster/nodes/${encodeURIComponent(nodeId)}/_fail`)
  }

  startNode(nodeId: string): Promise<ClusterHealth> {
    return this.request('POST', `/_cluster/nodes/${encodeURIComponent(nodeId)}/_start`)
  }

  snapshot(name: string): Promise<unknown> {
    return this.request('POST', `/_snapshot/${encodeURIComponent(name)}`)
  }

  restore(name: string): Promise<unknown> {
    return this.request('POST', `/_snapshot/${encodeURIComponent(name)}/_restore`)
  }
}
