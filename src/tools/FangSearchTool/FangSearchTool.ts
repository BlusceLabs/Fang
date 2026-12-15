import { createHash } from 'crypto'
import type { PermissionResult } from 'src/utils/permissions/PermissionResult.js'
import { z } from 'zod/v4'
import { FangSearchClient } from '../../services/fangsearch/client.js'
import type { BulkOperation } from '../../services/fangsearch/engine.js'
import type { Hit, Mapping } from '../../services/fangsearch/types.js'
import {
  hasWebSearchProvider,
  queryWebSearch,
} from '../../services/websearch/index.js'
import type { WebSearchResult } from '../../services/websearch/types.js'
import { buildTool, type ToolDef } from '../../Tool.js'
import { lazySchema } from '../../utils/lazySchema.js'
import { FANG_SEARCH_TOOL_NAME, getFangSearchPrompt } from './prompt.js'
import {
  getToolUseSummary,
  renderToolResultMessage,
  renderToolUseMessage,
  renderToolUseProgressMessage,
} from './UI.js'

export type FangSearchProgress =
  | { type: 'query_update'; query: string }
  | { type: 'indexing'; documents: number }
  | { type: 'search_results_received'; query: string; resultCount: number }

const DEFAULT_INDEX = 'web'

const WEB_INDEX_MAPPING: Mapping = {
  url: { type: 'keyword' },
  domain: { type: 'keyword' },
  title: { type: 'text' },
  content: { type: 'text' },
  published: { type: 'date' },
  fetched_at: { type: 'date' },
}

const inputSchema = lazySchema(() =>
  z.strictObject({
    action: z
      .enum(['search', 'crawl', 'index', 'stats', 'refresh', 'delete'])
      .describe('Operation to run against the FangSearch cluster'),
    query: z
      .string()
      .optional()
      .describe('Search text (full-text query) for search or crawl'),
    dsl: z
      .record(z.string(), z.unknown())
      .optional()
      .describe(
        'Raw OpenSearch request body for search (query DSL, sort, aggs, from/size)',
      ),
    index: z
      .string()
      .optional()
      .describe(`Index name (default "${DEFAULT_INDEX}")`),
    size: z.number().optional().describe('Maximum results to return'),
    documents: z
      .array(
        z.object({
          url: z.string().describe('Document URL (also the document id source)'),
          title: z.string().optional(),
          content: z.string().optional(),
          published: z.number().optional().describe('Epoch milliseconds'),
        }),
      )
      .optional()
      .describe('Documents for the index action'),
    id: z
      .string()
      .optional()
      .describe('Document id for the delete action (omit to delete the index)'),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>

const resultSchema = lazySchema(() =>
  z.object({
    url: z.string(),
    title: z.string().optional(),
    content: z.string().optional(),
    published: z.number().optional(),
  }),
)

const outputSchema = lazySchema(() =>
  z.object({
    action: z.string(),
    query: z.string().optional(),
    provider: z.string().optional(),
    took: z.number().optional(),
    total: z.number().optional(),
    results: z.array(resultSchema()).optional(),
    aggregations: z.record(z.string(), z.unknown()).optional(),
    health: z.string().optional(),
    active_shards: z.number().optional(),
    unassigned_shards: z.number().optional(),
    indices: z.array(z.record(z.string(), z.unknown())).optional(),
    message: z.string().optional(),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>
export type Output = z.infer<OutputSchema>

function documentId(url: string): string {
  return createHash('sha1').update(url).digest('hex')
}

function hostnameOf(url: string): string | undefined {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return undefined
  }
}

function hitToResult(hit: Hit): WebSearchResult {
  const source = hit._source
  const published = source.published
  return {
    url: String(source.url ?? ''),
    ...(source.title ? { title: String(source.title) } : {}),
    ...(source.content ? { content: String(source.content) } : {}),
    ...(typeof published === 'number'
      ? { published }
      : typeof published === 'string' && Number.isFinite(Date.parse(published))
        ? { published: Date.parse(published) }
        : {}),
  }
}

function toBulkOperations(
  index: string,
  results: WebSearchResult[],
): BulkOperation[] {
  return results.map(result => ({
    action: 'index' as const,
    index,
    id: documentId(result.url),
    source: {
      url: result.url,
      ...(hostnameOf(result.url) ? { domain: hostnameOf(result.url) } : {}),
      ...(result.title ? { title: result.title } : {}),
      ...(result.content ? { content: result.content } : {}),
      ...(result.published !== undefined ? { published: result.published } : {}),
      fetched_at: new Date().toISOString(),
    },
  }))
}

function fullTextQuery(query: string): Record<string, unknown> {
  return {
    bool: {
      should: [
        { match: { title: { query, boost: 2 } } },
        { match: { content: query } },
      ],
      minimum_should_match: 1,
    },
  }
}

export const FangSearchTool = buildTool({
  name: FANG_SEARCH_TOOL_NAME,
  searchHint: 'search locally indexed web content with BM25',
  maxResultSizeChars: 100_000,
  shouldDefer: true,
  async description(input) {
    return input.query
      ? `Fang wants to search its local web index for: ${input.query}`
      : `Fang wants to run FangSearch action: ${input.action}`
  },
  userFacingName() {
    return 'FangSearch'
  },
  getToolUseSummary,
  getActivityDescription(input) {
    const summary = getToolUseSummary(input)
    return summary ? `Searching for ${summary}` : 'Querying FangSearch'
  },
  isEnabled() {
    return process.env.FANGSEARCH_DISABLED !== '1'
  },
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  isConcurrencySafe() {
    return true
  },
  isReadOnly(input) {
    return input.action === 'search' || input.action === 'stats'
  },
  toAutoClassifierInput(input) {
    return input.query ?? input.action
  },
  async checkPermissions(_input): Promise<PermissionResult> {
    return {
      behavior: 'passthrough',
      message: 'FangSearchTool requires permission.',
      suggestions: [
        {
          type: 'addRules',
          rules: [{ toolName: FANG_SEARCH_TOOL_NAME }],
          behavior: 'allow',
          destination: 'localSettings',
        },
      ],
    }
  },
  async prompt() {
    return getFangSearchPrompt()
  },
  renderToolUseMessage,
  renderToolUseProgressMessage,
  renderToolResultMessage,
  extractSearchText() {
    return ''
  },
  async validateInput(input) {
    if (input.action === 'search' && !input.query && !input.dsl) {
      return {
        result: false,
        message: 'Error: search requires query or dsl',
        errorCode: 1,
      }
    }
    if (input.action === 'crawl' && !input.query) {
      return { result: false, message: 'Error: crawl requires query', errorCode: 2 }
    }
    if (input.action === 'index' && !input.documents?.length) {
      return {
        result: false,
        message: 'Error: index requires documents',
        errorCode: 3,
      }
    }
    return { result: true }
  },
  async call(input, context, _canUseTool, _parentMessage, onProgress) {
    const startTime = performance.now()
    const index = input.index ?? DEFAULT_INDEX
    const client = await FangSearchClient.ensure()

    switch (input.action) {
      case 'search': {
        onProgress?.({
          toolUseID: 'fangsearch-query',
          data: { type: 'query_update', query: input.query ?? 'dsl' },
        })
        const response = await client.search(index, {
          ...(input.dsl
            ? (input.dsl as Record<string, unknown>)
            : { query: fullTextQuery(input.query!) }),
          ...(input.size ? { size: input.size } : {}),
        })
        const results = response.hits.hits.map(hitToResult)
        onProgress?.({
          toolUseID: 'fangsearch-results',
          data: {
            type: 'search_results_received',
            query: input.query ?? 'dsl',
            resultCount: results.length,
          },
        })
        return {
          data: {
            action: 'search',
            ...(input.query ? { query: input.query } : {}),
            took: response.took,
            total: response.hits.total.value,
            results,
            ...(response.aggregations ? { aggregations: response.aggregations } : {}),
          },
        }
      }

      case 'crawl': {
        if (!hasWebSearchProvider()) {
          throw new Error(
            'No web search provider is configured to crawl from.',
          )
        }
        onProgress?.({
          toolUseID: 'fangsearch-crawl',
          data: { type: 'query_update', query: input.query! },
        })
        const web = await queryWebSearch(input.query!, {
          signal: context.abortController.signal,
        })
        await client.ensureIndex(index, {
          settings: {
            number_of_shards: 3,
            number_of_replicas: 1,
            refresh_interval_ms: 1000,
          },
          ...(index === DEFAULT_INDEX ? { mappings: WEB_INDEX_MAPPING } : {}),
        })
        const operations = toBulkOperations(index, web.results)
        onProgress?.({
          toolUseID: 'fangsearch-indexing',
          data: { type: 'indexing', documents: operations.length },
        })
        if (operations.length > 0) await client.bulk(operations)
        await client.refresh(index)
        const response = await client.search(index, {
          query: fullTextQuery(input.query!),
          size: input.size ?? 8,
        })
        const results = response.hits.hits.map(hitToResult)
        return {
          data: {
            action: 'crawl',
            query: input.query,
            provider: web.providerName,
            took: response.took,
            total: response.hits.total.value,
            results,
          },
        }
      }

      case 'index': {
        await client.ensureIndex(index, {
          ...(index === DEFAULT_INDEX ? { mappings: WEB_INDEX_MAPPING } : {}),
        })
        const operations = toBulkOperations(index, input.documents!)
        const bulk = await client.bulk(operations)
        await client.refresh(index)
        return {
          data: {
            action: 'index',
            took: Math.round(performance.now() - startTime),
            total: operations.length,
            message: bulk.errors
              ? 'Some documents failed to index'
              : `Indexed ${operations.length} document(s)`,
          },
        }
      }

      case 'stats': {
        const [health, indices] = await Promise.all([
          client.health(),
          client.catIndices(),
        ])
        return {
          data: {
            action: 'stats',
            health: health.status,
            active_shards: health.active_shards,
            unassigned_shards: health.unassigned_shards,
            indices,
          },
        }
      }

      case 'refresh': {
        await client.refresh(index)
        return { data: { action: 'refresh', message: `Refreshed ${index}` } }
      }

      case 'delete': {
        if (input.id) {
          await client.deleteDoc(index, input.id)
          return {
            data: { action: 'delete', message: `Deleted ${input.id} from ${index}` },
          }
        }
        await client.deleteIndex(index)
        return { data: { action: 'delete', message: `Deleted index ${index}` } }
      }
    }
  },
  mapToolResultToToolResultBlockParam(output, toolUseID) {
    let content: string
    if (output.results) {
      const header = `FangSearch · ${output.total ?? output.results.length} hit(s)${
        output.provider ? ` · crawled via ${output.provider}` : ''
      }${output.took !== undefined ? ` · ${output.took}ms` : ''}`
      content =
        output.results.length === 0
          ? `${header}\n\nNo results. Try crawl to fetch fresh web content.`
          : [header, '', ...output.results.map(formatResult)].join('\n')
    } else if (output.indices) {
      content = `FangSearch cluster: ${output.health} · ${output.active_shards} active shard(s) · ${output.unassigned_shards} unassigned\n\n${output.indices
        .map(
          entry =>
            `${entry.index}: health=${entry.health} docs=${entry['docs.count']} shards=${entry.pri}p/${entry.rep}r`,
        )
        .join('\n')}`
    } else {
      content = output.message ?? `FangSearch ${output.action} completed`
    }
    return { tool_use_id: toolUseID, type: 'tool_result', content }
  },
} satisfies ToolDef<InputSchema, Output, FangSearchProgress>)

function formatResult(result: WebSearchResult): string {
  const title = result.title ?? result.url
  const published = result.published
    ? `\nPublished: ${new Date(result.published).toISOString()}`
    : ''
  return `## [${title}](${result.url})${published}${
    result.content ? `\n\n${result.content}` : ''
  }`
}
