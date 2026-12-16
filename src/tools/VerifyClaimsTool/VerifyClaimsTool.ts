import pMap from 'p-map'
import { z } from 'zod/v4'
import {
  createEvidenceSource,
  splitIntoPassages,
  verifyClaim,
} from '../../services/evidence/index.js'
import type {
  EvidencePassage,
  EvidenceSource,
} from '../../services/evidence/types.js'
import { buildTool, type ToolDef } from '../../Tool.js'
import { errorMessage } from '../../utils/errors.js'
import { lazySchema } from '../../utils/lazySchema.js'
import { getURLMarkdownContent } from '../WebFetchTool/utils.js'
import { WebFetchTool } from '../WebFetchTool/WebFetchTool.js'

export const VERIFY_CLAIMS_TOOL_NAME = 'VerifyClaims'

const MAX_CLAIMS = 20
const MAX_URLS = 10
const FETCH_CONCURRENCY = 3
const FETCH_TIMEOUT_SECONDS = 30

const PROMPT = `Check claims against web sources and return traceable citations.

This tool fetches each URL (through the same URL validation, SSRF guard and permission rules as WebFetch), splits the content into addressable passages, and matches every claim against them. It is a deterministic lexical check - no model is involved - so:
- "supported" means the vocabulary of the claim is covered by a passage; it is good evidence, not proof.
- "partially-supported" means only part of the claim was found (often a missing number).
- "contradicted"/"conflicting" flag negation mismatches between the claim and the passages.
- "unverified" means not enough evidence was found. Treat it as unknown, never as true.

Every verdict carries citations (source id, passage id, URL, excerpt, character offsets) so you can quote the exact evidence. Source credibility is a domain-class prior (primary > secondary > tertiary > user-generated), not an independent judgement.

Use it before asserting important factual claims, numbers, dates or quotes, or when the user asks for citations. Prefer primary sources. Do not pass more than ${MAX_URLS} URLs or ${MAX_CLAIMS} claims per call.`

const citationSchema = z.object({
  source_id: z.string(),
  passage_id: z.string(),
  url: z.string(),
  title: z.string().optional(),
  retrieved_at: z.string(),
  excerpt: z.string(),
  start: z.number(),
  end: z.number(),
})

const sourceSchema = z.object({
  id: z.string(),
  url: z.string(),
  canonical_url: z.string(),
  title: z.string().optional(),
  source_type: z.enum([
    'primary',
    'secondary',
    'tertiary',
    'user-generated',
    'unknown',
  ]),
  credibility: z.number(),
  retrieved_at: z.string(),
  content_hash: z.string(),
  bytes: z.number(),
  warnings: z.array(z.string()),
})

const claimSchema = z.object({
  claim: z.string(),
  status: z.enum([
    'supported',
    'partially-supported',
    'contradicted',
    'unverified',
    'conflicting',
  ]),
  confidence: z.number(),
  citations: z.array(citationSchema),
})

const inputSchema = lazySchema(() =>
  z.strictObject({
    claims: z
      .array(z.string().min(3))
      .min(1)
      .max(MAX_CLAIMS)
      .describe('Claims to check against the sources'),
    urls: z
      .array(z.string().url())
      .min(1)
      .max(MAX_URLS)
      .describe('Source URLs to fetch and search for supporting evidence'),
    question: z
      .string()
      .optional()
      .describe('The research question the claims answer, for context'),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>

const outputSchema = lazySchema(() =>
  z.object({
    sources: z.array(sourceSchema),
    claims: z.array(claimSchema),
    warnings: z.array(z.string()),
    duration_seconds: z.number(),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>

export type Output = z.infer<OutputSchema>

function extractTitle(content: string): string | undefined {
  const heading = /^#\s+(.+)$/m.exec(content)?.[1]?.trim()
  return heading || undefined
}

function hostnameOf(url: string): string | undefined {
  try {
    return new URL(url).hostname
  } catch {
    return undefined
  }
}

type UrlEvidence =
  | { source: EvidenceSource; passages: EvidencePassage[] }
  | { warning: string }

export const VerifyClaimsTool = buildTool({
  name: VERIFY_CLAIMS_TOOL_NAME,
  searchHint: 'verify claims against web sources with citations',
  maxResultSizeChars: 100_000,
  shouldDefer: true,
  async description() {
    return 'Verify claims against web sources and return citations'
  },
  async prompt() {
    return PROMPT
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
    return `${input.claims.length} claim(s), ${input.urls.length} source(s)`
  },
  async checkPermissions(input, context) {
    // Reuse WebFetch's per-domain rules so this tool can never fetch a URL
    // WebFetch itself couldn't.
    const decisions = await Promise.all(
      input.urls.map(url =>
        WebFetchTool.checkPermissions({ url, format: 'markdown' }, context),
      ),
    )
    const denied = decisions.find(decision => decision.behavior === 'deny')
    if (denied) return denied
    const asks = decisions.filter(decision => decision.behavior === 'ask')
    if (asks.length > 0) {
      const suggestions = asks.flatMap(decision =>
        'suggestions' in decision && decision.suggestions
          ? decision.suggestions
          : [],
      )
      const seen = new Set<string>()
      return {
        behavior: 'ask',
        message: `Fang requested permission to fetch ${asks.length} URL(s) for claim verification.`,
        suggestions: suggestions.filter(suggestion => {
          const key = JSON.stringify(suggestion)
          if (seen.has(key)) return false
          seen.add(key)
          return true
        }),
      }
    }
    return { behavior: 'allow', updatedInput: input }
  },
  renderToolUseMessage(input) {
    return `Verifying ${input.claims?.length ?? 0} claim(s) against ${input.urls?.length ?? 0} source(s)`
  },
  getActivityDescription(input) {
    return input?.claims
      ? `Verifying ${input.claims.length} claim(s)`
      : 'Verifying claims'
  },
  async call({ claims, urls }, context) {
    const startTime = performance.now()

    const perUrl = await pMap(
      urls,
      async (url, index): Promise<UrlEvidence> => {
        const sourceId = `src_${String(index + 1).padStart(3, '0')}`
        try {
          const fetched = await getURLMarkdownContent(
            url,
            context.abortController,
            { format: 'markdown', timeoutSeconds: FETCH_TIMEOUT_SECONDS },
          )
          if ('type' in fetched) {
            return {
              warning: `${url} redirected to ${fetched.redirectUrl} (not followed)`,
            }
          }
          const title = extractTitle(fetched.content) ?? hostnameOf(url)
          const source = createEvidenceSource({
            id: sourceId,
            url,
            content: fetched.content,
            title,
          })
          return {
            source,
            passages: splitIntoPassages(sourceId, fetched.content),
          }
        } catch (error) {
          return { warning: `${url}: ${errorMessage(error)}` }
        }
      },
      { concurrency: FETCH_CONCURRENCY },
    )

    const sources: EvidenceSource[] = []
    const passages: EvidencePassage[] = []
    const warnings: string[] = []
    for (const entry of perUrl) {
      if ('warning' in entry) {
        warnings.push(entry.warning)
      } else {
        sources.push(entry.source)
        passages.push(...entry.passages)
      }
    }

    const sourcesById = new Map(sources.map(source => [source.id, source]))
    const verdicts = claims.map(claim =>
      verifyClaim(claim, passages, sourcesById),
    )

    return {
      data: {
        sources: sources.map(source => ({
          id: source.id,
          url: source.url,
          canonical_url: source.canonicalUrl,
          ...(source.title ? { title: source.title } : {}),
          source_type: source.sourceType,
          credibility: source.credibility,
          retrieved_at: source.retrievedAt,
          content_hash: source.contentHash,
          bytes: source.bytes,
          warnings: source.warnings,
        })),
        claims: verdicts.map(verdict => ({
          claim: verdict.claim,
          status: verdict.status,
          confidence: verdict.confidence,
          citations: verdict.citations.map(citation => ({
            source_id: citation.sourceId,
            passage_id: citation.passageId,
            url: citation.url,
            ...(citation.title ? { title: citation.title } : {}),
            retrieved_at: citation.retrievedAt,
            excerpt: citation.excerpt,
            start: citation.start,
            end: citation.end,
          })),
        })),
        warnings,
        duration_seconds: (performance.now() - startTime) / 1000,
      },
    }
  },
  mapToolResultToToolResultBlockParam(data, toolUseID) {
    const lines: string[] = [
      `Checked ${data.claims.length} claim(s) against ${data.sources.length} fetched source(s).`,
    ]
    if (data.sources.length > 0) {
      lines.push('', '## Sources')
      for (const [index, source] of data.sources.entries()) {
        lines.push(
          `${index + 1}. ${source.title ?? source.url} - ${source.url} (${source.source_type}, credibility ${source.credibility.toFixed(2)}, retrieved ${source.retrieved_at})`,
        )
      }
    }
    lines.push('', '## Claims')
    for (const claim of data.claims) {
      lines.push(
        `- **${claim.status}** (confidence ${claim.confidence.toFixed(2)}): ${claim.claim}`,
      )
      for (const citation of claim.citations) {
        lines.push(
          `  - citation ${citation.passage_id} [${citation.title ?? citation.url}](${citation.url}): "${citation.excerpt}"`,
        )
      }
    }
    if (data.warnings.length > 0) {
      lines.push('', '## Warnings', ...data.warnings.map(w => `- ${w}`))
    }
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: lines.join('\n'),
    }
  },
} satisfies ToolDef<InputSchema, Output>)
