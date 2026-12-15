/**
 * OpenSearch-shaped REST API for FangSearch.
 *
 * Supported: index create/delete, document CRUD, _bulk, _search (query DSL,
 * sort, from/size, aggs), _refresh, _forcemerge, _cluster/health|state,
 * _cat/indices|shards, node fail/start and snapshots.
 */

import { FangSearchError } from './cluster.js'
import type { BulkOperation, FangSearchEngine } from './engine.js'
import type {
  AggSpec,
  Query,
  SearchRequest,
  SortSpec,
} from './types.js'

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function errorResponse(error: unknown): Response {
  if (error instanceof FangSearchError) {
    return json(error.status, {
      error: { type: error.type, reason: error.message },
      status: error.status,
    })
  }
  const message = error instanceof Error ? error.message : String(error)
  return json(500, {
    error: { type: 'internal_error', reason: message },
    status: 500,
  })
}

function parseError(reason: string): FangSearchError {
  return new FangSearchError('parsing_exception', reason, 400)
}

// ── Query DSL → AST ─────────────────────────────────────────────────────

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

export function parseQuery(json: unknown): Query {
  const body = asRecord(json)
  if (!body) return { type: 'match_all' }
  const [key] = Object.keys(body)
  const value = body[key!]
  switch (key) {
    case 'match_all':
      return { type: 'match_all' }
    case 'match': {
      const fieldBody = asRecord(value)
      if (!fieldBody) return { type: 'match_all' }
      const [field] = Object.keys(fieldBody)
      const fieldValue = fieldBody[field!]
      if (fieldValue && typeof fieldValue === 'object') {
        const options = fieldValue as Record<string, unknown>
        return {
          type: 'match',
          field: field!,
          value: String(options.query ?? ''),
          ...(options.operator === 'and' ? { operator: 'and' as const } : {}),
          ...(typeof options.boost === 'number' ? { boost: options.boost } : {}),
        }
      }
      return { type: 'match', field: field!, value: String(fieldValue ?? '') }
    }
    case 'match_phrase': {
      const phraseBody = asRecord(value) ?? {}
      const [field] = Object.keys(phraseBody)
      const fieldValue = phraseBody[field!]
      const text =
        fieldValue && typeof fieldValue === 'object'
          ? String((fieldValue as Record<string, unknown>).query ?? '')
          : String(fieldValue ?? '')
      return { type: 'match_phrase', field: field!, value: text }
    }
    case 'term': {
      const termBody = asRecord(value) ?? {}
      const [field] = Object.keys(termBody)
      let fieldValue = termBody[field!]
      if (fieldValue && typeof fieldValue === 'object') {
        fieldValue = (fieldValue as Record<string, unknown>).value
      }
      return { type: 'term', field: field!, value: fieldValue }
    }
    case 'terms': {
      const termsBody = asRecord(value) ?? {}
      const [field] = Object.keys(termsBody)
      const values = termsBody[field!]
      return {
        type: 'terms',
        field: field!,
        values: Array.isArray(values) ? values : [values],
      }
    }
    case 'range': {
      const rangeBody = asRecord(value) ?? {}
      const [field] = Object.keys(rangeBody)
      const bounds = asRecord(rangeBody[field!]) ?? {}
      return {
        type: 'range',
        field: field!,
        gte: bounds.gte,
        gt: bounds.gt,
        lte: bounds.lte,
        lt: bounds.lt,
      }
    }
    case 'bool': {
      const boolBody = asRecord(value) ?? {}
      const clauses = (name: string): Query[] | undefined => {
        const clause = boolBody[name]
        if (!clause) return undefined
        return Array.isArray(clause)
          ? clause.map(parseQuery)
          : [parseQuery(clause)]
      }
      return {
        type: 'bool',
        must: clauses('must'),
        should: clauses('should'),
        filter: clauses('filter'),
        must_not: clauses('must_not'),
        ...(typeof boolBody.minimum_should_match === 'number'
          ? { minimum_should_match: boolBody.minimum_should_match }
          : {}),
      }
    }
    default:
      throw parseError(`unknown query [${key}]`)
  }
}

function parseSort(sort: unknown): SortSpec[] | undefined {
  if (!sort) return undefined
  const entries = Array.isArray(sort) ? sort : [sort]
  return entries.map(entry => {
    if (typeof entry === 'string') {
      const [field, order] = entry.split(':')
      return { field: field!, order: order === 'asc' ? 'asc' : 'desc' }
    }
    const record = asRecord(entry) ?? {}
    const [field] = Object.keys(record)
    const value = record[field!]
    const order =
      value === 'asc' || value === 'desc'
        ? value
        : ((asRecord(value)?.order as 'asc' | 'desc' | undefined) ?? 'desc')
    return { field: field!, order }
  })
}

export function parseSearchBody(body: Record<string, unknown>): SearchRequest {
  return {
    ...(body.query ? { query: parseQuery(body.query) } : {}),
    ...(body.sort ? { sort: parseSort(body.sort) } : {}),
    ...(typeof body.from === 'number' ? { from: body.from } : {}),
    ...(typeof body.size === 'number' ? { size: body.size } : {}),
    ...(body.aggs ? { aggs: body.aggs as AggSpec } : {}),
    ...(body._source !== undefined
      ? { _source: body._source as boolean | string[] }
      : {}),
  }
}

// ── Routing ─────────────────────────────────────────────────────────────

async function readJson(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text()
  if (!text.trim()) return {}
  try {
    return (JSON.parse(text) as Record<string, unknown>) ?? {}
  } catch {
    throw parseError('request body must be valid JSON')
  }
}

function parseBulk(ndjson: string): BulkOperation[] {
  const lines = ndjson.split('\n').filter(line => line.trim().length > 0)
  const operations: BulkOperation[] = []
  for (let i = 0; i < lines.length; i++) {
    let action: Record<string, unknown>
    try {
      action = JSON.parse(lines[i]!) as Record<string, unknown>
    } catch {
      throw parseError(`bulk line ${i + 1} is not valid JSON`)
    }
    const [actionName] = Object.keys(action)
    const meta = asRecord(action[actionName!]) ?? {}
    const index = String(meta._index ?? '')
    if (!index) throw parseError('bulk action is missing _index')
    const id = meta._id !== undefined ? String(meta._id) : undefined
    if (actionName === 'delete') {
      if (!id) throw parseError('bulk delete is missing _id')
      operations.push({ action: 'delete', index, id })
      continue
    }
    if (actionName !== 'index' && actionName !== 'create') {
      throw parseError(`unsupported bulk action [${actionName}]`)
    }
    const sourceLine = lines[++i]
    if (sourceLine === undefined) throw parseError('bulk action is missing a source line')
    let source: Record<string, unknown>
    try {
      source = JSON.parse(sourceLine) as Record<string, unknown>
    } catch {
      throw parseError(`bulk source line ${i + 1} is not valid JSON`)
    }
    operations.push({ action: actionName, index, id, source })
  }
  return operations
}

function catTable(rows: Array<Record<string, unknown>>): string {
  if (rows.length === 0) return ''
  const columns = Object.keys(rows[0]!)
  const header = columns.join(' ')
  const lines = rows.map(row =>
    columns.map(column => String(row[column] ?? '-')).join(' '),
  )
  return [header, ...lines].join('\n')
}

export async function handleFangSearchRequest(
  engine: FangSearchEngine,
  req: Request,
): Promise<Response> {
  const url = new URL(req.url)
  const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
  const method = req.method.toUpperCase()

  try {
    // GET /
    if (parts.length === 0) {
      if (method !== 'GET') return json(405, { error: 'method not allowed' })
      return json(200, {
        name: 'fangsearch',
        cluster_name: engine.health().cluster_name,
        version: { distribution: 'fangsearch', number: '1.0.0' },
        tagline: 'You know, for search.',
      })
    }

    // _bulk
    if (parts[0] === '_bulk') {
      if (method !== 'POST' && method !== 'PUT') return json(405, {})
      return json(200, await engine.bulk(parseBulk(await req.text())))
    }

    // _search across all indices
    if (parts[0] === '_search' && parts.length === 1) {
      const body = method === 'GET' ? {} : await readJson(req)
      return json(200, engine.search(null, parseSearchBody(body)))
    }

    if (parts[0] === '_refresh') {
      return json(200, await engine.refresh())
    }

    // _cluster/*
    if (parts[0] === '_cluster') {
      if (parts[1] === 'health' && method === 'GET') return json(200, engine.health())
      if (parts[1] === 'state' && method === 'GET') return json(200, engine.clusterState())
      if (parts[1] === 'nodes' && parts[3] === '_fail' && method === 'POST') {
        return json(200, await engine.failNode(parts[2]!))
      }
      if (parts[1] === 'nodes' && parts[3] === '_start' && method === 'POST') {
        return json(200, await engine.startNode(parts[2]!))
      }
      return json(404, { error: { type: 'resource_not_found', reason: url.pathname } })
    }

    // _cat/*
    if (parts[0] === '_cat') {
      const asJson = url.searchParams.get('format') === 'json'
      if (parts[1] === 'indices') {
        const rows = engine.catIndices()
        return asJson
          ? json(200, rows)
          : new Response(catTable(rows), { headers: { 'content-type': 'text/plain' } })
      }
      if (parts[1] === 'shards') {
        const rows = engine.catShards()
        return asJson
          ? json(200, rows)
          : new Response(catTable(rows), { headers: { 'content-type': 'text/plain' } })
      }
    }

    // _snapshot/*
    if (parts[0] === '_snapshot' && parts[1]) {
      if (parts[2] === '_restore' && method === 'POST') {
        return json(200, await engine.restore(parts[1]))
      }
      if (method === 'POST' || method === 'PUT') {
        return json(200, await engine.snapshot(parts[1]))
      }
    }

    const index = parts[0]!

    // /{index}
    if (parts.length === 1) {
      if (method === 'PUT') {
        const body = await readJson(req)
        return json(200, await engine.createIndex(index, {
          settings: asRecord(body.settings) as never,
          mappings: asRecord(body.mappings) as never,
        }))
      }
      if (method === 'DELETE') return json(200, await engine.deleteIndex(index))
      if (method === 'GET') return json(200, engine.getIndexMetadata(index))
      return json(405, { error: 'method not allowed' })
    }

    const operation = parts[1]

    if (operation === '_doc') {
      const id = parts[2] ? decodeURIComponent(parts[2]) : null
      if (method === 'POST' || method === 'PUT') {
        const source = await readJson(req)
        return json(201, await engine.indexDoc(index, id, source))
      }
      if (method === 'GET' && id) {
        const result = await engine.getDoc(index, id)
        return json(result.found ? 200 : 404, result)
      }
      if (method === 'DELETE' && id) return json(200, await engine.deleteDoc(index, id))
      return json(405, { error: 'method not allowed' })
    }

    if (operation === '_search') {
      const body = method === 'GET' ? {} : await readJson(req)
      return json(200, engine.search(index, parseSearchBody(body)))
    }

    if (operation === '_refresh' && method === 'POST') {
      return json(200, await engine.refresh(index))
    }

    if (operation === '_forcemerge' && method === 'POST') {
      await engine.forceMerge(index)
      return json(200, { _shards: { total: 1, successful: 1, failed: 0 } })
    }

    return json(404, {
      error: { type: 'resource_not_found', reason: `no handler for ${url.pathname}` },
    })
  } catch (error) {
    return errorResponse(error)
  }
}
