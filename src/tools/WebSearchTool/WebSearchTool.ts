import type { PermissionResult } from 'src/utils/permissions/PermissionResult.js'
import { z } from 'zod/v4'
import {
  getWebSearchSelection,
  hasWebSearchProvider,
  queryWebSearch,
} from '../../services/websearch/index.js'
import type { WebSearchResult } from '../../services/websearch/types.js'
import { buildTool, type ToolDef } from '../../Tool.js'
import { lazySchema } from '../../utils/lazySchema.js'
import { getWebSearchPrompt, WEB_SEARCH_TOOL_NAME } from './prompt.js'
import {
  getToolUseSummary,
  renderToolResultMessage,
  renderToolUseMessage,
  renderToolUseProgressMessage,
} from './UI.js'

// Re-export WebSearchProgress from centralized types to break import cycles
export type { WebSearchProgress } from '../../types/tools.js'

import type { WebSearchProgress } from '../../types/tools.js'

/** One normalized search hit. */
export type SearchResult = WebSearchResult

const inputSchema = lazySchema(() =>
  z.strictObject({
    query: z.string().min(2).describe('The search query to use'),
    allowed_domains: z
      .array(z.string())
      .optional()
      .describe('Only include search results from these domains'),
    blocked_domains: z
      .array(z.string())
      .optional()
      .describe('Never include search results from these domains'),
    max_results: z
      .number()
      .int()
      .min(1)
      .max(20)
      .optional()
      .describe('Maximum number of results to return (default 8, max 20)'),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>

const resultSchema = lazySchema(() =>
  z.object({
    url: z.string().describe('The URL of the search result'),
    title: z.string().optional().describe('The title of the search result'),
    content: z
      .string()
      .optional()
      .describe('Excerpt or summary of the page content'),
    published: z
      .number()
      .optional()
      .describe('Publication time in epoch milliseconds, when known'),
  }),
)

const outputSchema = lazySchema(() =>
  z.object({
    query: z.string().describe('The search query that was executed'),
    provider: z.string().describe('The web search provider that served the query'),
    rescuedFrom: z
      .string()
      .optional()
      .describe(
        'Set when a one-shot rescue served this call after the selected provider failed: its id',
      ),
    backendError: z
      .string()
      .optional()
      .describe('The original failure behind a rescued result'),
    results: z
      .array(resultSchema())
      .describe('Normalized search results'),
    durationSeconds: z
      .number()
      .describe('Time taken to complete the search operation'),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>

export type Output = z.infer<OutputSchema>

function matchesDomain(url: string, domain: string): boolean {
  try {
    const hostname = new URL(url).hostname.toLowerCase()
    const target = domain.trim().toLowerCase().replace(/^\./, '')
    return hostname === target || hostname.endsWith(`.${target}`)
  } catch {
    return false
  }
}

export const WebSearchTool = buildTool({
  name: WEB_SEARCH_TOOL_NAME,
  searchHint: 'search the web for current information',
  maxResultSizeChars: 100_000,
  shouldDefer: true,
  async description(input) {
    return `Fang wants to search the web for: ${input.query}`
  },
  userFacingName() {
    return 'Web Search'
  },
  getToolUseSummary,
  getActivityDescription(input) {
    const summary = getToolUseSummary(input)
    return summary ? `Searching for ${summary}` : 'Searching the web'
  },
  isEnabled() {
    return getWebSearchSelection() !== false && hasWebSearchProvider()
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
  isReadOnly() {
    return true
  },
  toAutoClassifierInput(input) {
    return input.query
  },
  async checkPermissions(_input): Promise<PermissionResult> {
    return {
      behavior: 'passthrough',
      message: 'WebSearchTool requires permission.',
      suggestions: [
        {
          type: 'addRules',
          rules: [{ toolName: WEB_SEARCH_TOOL_NAME }],
          behavior: 'allow',
          destination: 'localSettings',
        },
      ],
    }
  },
  async prompt() {
    return getWebSearchPrompt()
  },
  renderToolUseMessage,
  renderToolUseProgressMessage,
  renderToolResultMessage,
  extractSearchText() {
    // The result chrome only shows a count; the hits themselves are returned
    // to the model through mapToolResultToToolResultBlockParam.
    return ''
  },
  async validateInput(input) {
    const query = input.query.trim()
    const allowed = input.allowed_domains?.filter(d => d.trim().length > 0)
    const blocked = input.blocked_domains?.filter(d => d.trim().length > 0)
    if (!query.length) {
      return {
        result: false,
        message: 'Error: Missing query',
        errorCode: 1,
      }
    }
    if (allowed?.length && blocked?.length) {
      return {
        result: false,
        message:
          'Error: Cannot specify both allowed_domains and blocked_domains in the same request',
        errorCode: 2,
      }
    }
    return { result: true }
  },
  async call(input, context, _canUseTool, _parentMessage, onProgress) {
    const startTime = performance.now()
    const query = input.query.trim()
    const allowed = input.allowed_domains?.filter(d => d.trim().length > 0)
    const blocked = input.blocked_domains?.filter(d => d.trim().length > 0)

    onProgress?.({
      toolUseID: 'web-search-query',
      data: { type: 'query_update', query },
    })

    const response = await queryWebSearch(query, {
      signal: context.abortController.signal,
    })

    let results = response.results
    if (allowed?.length) {
      results = results.filter(result =>
        allowed.some(domain => matchesDomain(result.url, domain)),
      )
    }
    if (blocked?.length) {
      results = results.filter(
        result => !blocked.some(domain => matchesDomain(result.url, domain)),
      )
    }

    const maxResults = Math.max(1, Math.min(input.max_results ?? 8, 20))
    results = results.slice(0, maxResults)

    onProgress?.({
      toolUseID: 'web-search-results',
      data: {
        type: 'search_results_received',
        query,
        resultCount: results.length,
      },
    })

    const durationSeconds = (performance.now() - startTime) / 1000
    return {
      data: {
        query,
        provider: response.providerName,
        ...(response.rescuedFrom ? { rescuedFrom: response.rescuedFrom } : {}),
        ...(response.backendError ? { backendError: response.backendError } : {}),
        results,
        durationSeconds,
      },
    }
  },
  mapToolResultToToolResultBlockParam({ results, backendError }, toolUseID) {
    // Same markdown shape as upstream: one "## [title](url)" block per hit.
    const content =
      results.length === 0
        ? 'No search results found. Please try a different query.'
        : results
            .map(result => {
              const title = result.title ?? result.url
              const published = result.published
                ? `\nPublished: ${new Date(result.published).toISOString()}`
                : ''
              return `## [${title}](${result.url})${published}${
                result.content ? `\n\n${result.content}` : ''
              }`
            })
            .join('\n\n')
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      // The rescue note rides with the results so the model knows the next
      // call retries the configured provider.
      content: backendError ? `${content}\n\n[${backendError}]` : content,
    }
  },
} satisfies ToolDef<InputSchema, Output, WebSearchProgress>)
