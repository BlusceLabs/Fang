/**
 * Trajectory compression: post-process agent trajectories into a token budget.
 *
 * Strategy: protect the head (system, human, first gpt, first tool) and the
 * last N turns; from the middle, summarize only as many turns as needed
 * (never splitting a gpt <tool_call> / tool <tool_response> pair) and replace
 * them with one human summary turn.
 *
 * Ported from the open-source Python `trajectory_compressor.py` and adapted to
 * Fang's conventions: pure functions, injectable summarizer and token counter,
 * no provider client. `scripts/compress-trajectories.ts` is the CLI.
 */

import { roughTokenCountEstimation } from '../tokenEstimation.js'

// ── Types ────────────────────────────────────────────────────────────────

/** One turn in a trajectory: `from` is the role (system/human/gpt/tool). */
export interface TrajectoryTurn {
  from: string
  value: string
  [key: string]: unknown
}

/** Counts tokens in a string. Defaults to `roughTokenCountEstimation`. */
export type TokenCounter = (text: string) => number

/**
 * Produces a summary for the turns being replaced. Receives the formatted
 * turns and the full prompt; must resolve to the summary text.
 */
export type Summarizer = (content: string, prompt: string) => Promise<string>

export interface TrajectoryCompressionConfig {
  targetMaxTokens: number
  summaryTargetTokens: number
  protectFirstSystem: boolean
  protectFirstHuman: boolean
  protectFirstGpt: boolean
  protectFirstTool: boolean
  protectLastNTurns: number
  addSummaryNotice: boolean
  summaryNoticeText: string
  maxRetries: number
  retryDelay: number
}

export const DEFAULT_TRAJECTORY_COMPRESSION_CONFIG: TrajectoryCompressionConfig =
  {
    targetMaxTokens: 15250,
    summaryTargetTokens: 750,
    protectFirstSystem: true,
    protectFirstHuman: true,
    protectFirstGpt: true,
    protectFirstTool: true,
    protectLastNTurns: 4,
    addSummaryNotice: true,
    summaryNoticeText:
      '\n\nSome of your previous tool responses may be summarized to preserve context.',
    maxRetries: 3,
    retryDelay: 2,
  }

/** Metrics for a single trajectory compression. */
export interface TrajectoryMetrics {
  originalTokens: number
  compressedTokens: number
  tokensSaved: number
  compressionRatio: number
  originalTurns: number
  compressedTurns: number
  turnsRemoved: number
  turnsCompressedStartIdx: number
  turnsCompressedEndIdx: number
  turnsInCompressedRegion: number
  wasCompressed: boolean
  stillOverLimit: boolean
  skippedUnderTarget: boolean
  summarizationApiCalls: number
  summarizationErrors: number
}

export function emptyTrajectoryMetrics(): TrajectoryMetrics {
  return {
    originalTokens: 0,
    compressedTokens: 0,
    tokensSaved: 0,
    compressionRatio: 1,
    originalTurns: 0,
    compressedTurns: 0,
    turnsRemoved: 0,
    turnsCompressedStartIdx: -1,
    turnsCompressedEndIdx: -1,
    turnsInCompressedRegion: 0,
    wasCompressed: false,
    stillOverLimit: false,
    skippedUnderTarget: false,
    summarizationApiCalls: 0,
    summarizationErrors: 0,
  }
}

/** Aggregate metrics across all trajectories. */
export interface AggregateMetrics {
  totalTrajectories: number
  trajectoriesCompressed: number
  trajectoriesSkippedUnderTarget: number
  trajectoriesStillOverLimit: number
  trajectoriesFailed: number
  totalTokensBefore: number
  totalTokensAfter: number
  totalTokensSaved: number
  totalTurnsBefore: number
  totalTurnsAfter: number
  totalTurnsRemoved: number
  totalSummarizationCalls: number
  totalSummarizationErrors: number
  compressionRatios: number[]
  tokensSavedList: number[]
  turnsRemovedList: number[]
}

export function emptyAggregateMetrics(): AggregateMetrics {
  return {
    totalTrajectories: 0,
    trajectoriesCompressed: 0,
    trajectoriesSkippedUnderTarget: 0,
    trajectoriesStillOverLimit: 0,
    trajectoriesFailed: 0,
    totalTokensBefore: 0,
    totalTokensAfter: 0,
    totalTokensSaved: 0,
    totalTurnsBefore: 0,
    totalTurnsAfter: 0,
    totalTurnsRemoved: 0,
    totalSummarizationCalls: 0,
    totalSummarizationErrors: 0,
    compressionRatios: [],
    tokensSavedList: [],
    turnsRemovedList: [],
  }
}

/** Add one trajectory's metrics to the aggregate (mutates `aggregate`). */
export function addTrajectoryMetrics(
  aggregate: AggregateMetrics,
  metrics: TrajectoryMetrics,
): void {
  aggregate.totalTrajectories += 1
  aggregate.totalTokensBefore += metrics.originalTokens
  aggregate.totalTokensAfter += metrics.compressedTokens
  aggregate.totalTokensSaved += metrics.tokensSaved
  aggregate.totalTurnsBefore += metrics.originalTurns
  aggregate.totalTurnsAfter += metrics.compressedTurns
  aggregate.totalTurnsRemoved += metrics.turnsRemoved
  aggregate.totalSummarizationCalls += metrics.summarizationApiCalls
  aggregate.totalSummarizationErrors += metrics.summarizationErrors
  if (metrics.wasCompressed) {
    aggregate.trajectoriesCompressed += 1
    aggregate.compressionRatios.push(metrics.compressionRatio)
    aggregate.tokensSavedList.push(metrics.tokensSaved)
    aggregate.turnsRemovedList.push(metrics.turnsRemoved)
  }
  if (metrics.skippedUnderTarget) aggregate.trajectoriesSkippedUnderTarget += 1
  if (metrics.stillOverLimit) aggregate.trajectoriesStillOverLimit += 1
}

// ── Core algorithm ──────────────────────────────────────────────────────

/** Default summary used when summarization fails after retries. */
export const SUMMARY_FALLBACK =
  '[CONTEXT SUMMARY]: [Summary generation failed - previous turns contained tool calls and responses that have been compressed to save context space.]'

/** Token count of every turn in the trajectory. */
export function countTurnTokens(
  trajectory: readonly TrajectoryTurn[],
  countTokens: TokenCounter = roughTokenCountEstimation,
): number[] {
  return trajectory.map(turn => countTokens(String(turn.value ?? '')))
}

/**
 * Protected indices plus the compressible `[start, end)` window between the
 * protected head and tail.
 */
export function findProtectedIndices(
  trajectory: readonly TrajectoryTurn[],
  config: TrajectoryCompressionConfig,
): { protected: Set<number>; start: number; end: number } {
  const n = trajectory.length
  const firstSeen = new Map<string, number>()
  trajectory.forEach((turn, i) => {
    const from = turn.from ?? ''
    if (!firstSeen.has(from)) firstSeen.set(from, i)
  })

  const protectedSet = new Set<number>()
  const protects: Array<[string, boolean]> = [
    ['system', config.protectFirstSystem],
    ['human', config.protectFirstHuman],
    ['gpt', config.protectFirstGpt],
    ['tool', config.protectFirstTool],
  ]
  for (const [role, enabled] of protects) {
    const index = firstSeen.get(role)
    if (enabled && index !== undefined) protectedSet.add(index)
  }
  for (let i = Math.max(0, n - config.protectLastNTurns); i < n; i++) {
    protectedSet.add(i)
  }

  // Compressible region: after the last protected head turn, before the
  // first tail turn.
  const head = [...protectedSet].filter(i => i < Math.floor(n / 2))
  const tail = [...protectedSet].filter(i => i >= Math.floor(n / 2))
  return {
    protected: protectedSet,
    start: head.length > 0 ? Math.max(...head) + 1 : 0,
    end: tail.length > 0 ? Math.min(...tail) : n,
  }
}

/**
 * Move a boundary onto the nearest turn boundary within `[minIdx, maxIdx]`
 * that does not split a gpt `<tool_call>` / tool `<tool_response>` pair.
 *
 * A `tool` turn always directly follows the `gpt` turn it answers, so a
 * boundary landing *on* a tool turn cuts the pair; only the end of the
 * trajectory or a non-`tool` turn is clean. Forward is preferred (folds an
 * orphaned `tool` turn into the region holding its `gpt` turn); backward only
 * when nothing clean lies ahead.
 */
export function snapBoundary(
  trajectory: readonly TrajectoryTurn[],
  idx: number,
  minIdx: number,
  maxIdx: number,
): number {
  const clean = (i: number): boolean =>
    i >= trajectory.length || trajectory[i]!.from !== 'tool'

  let forward = idx
  while (forward < maxIdx && !clean(forward)) forward++
  if (clean(forward)) return forward

  let backward = idx
  while (backward > minIdx && !clean(backward)) backward--
  return backward
}

/**
 * Choose the `[start, until)` region to summarize, or null if nothing can be.
 * Fills the pre-compression metrics either way.
 */
export function planCompression(
  trajectory: readonly TrajectoryTurn[],
  config: TrajectoryCompressionConfig,
  metrics: TrajectoryMetrics,
  countTokens: TokenCounter = roughTokenCountEstimation,
): { start: number; until: number } | null {
  const turnTokens = countTurnTokens(trajectory, countTokens)
  const totalTokens = turnTokens.reduce((a, b) => a + b, 0)
  metrics.originalTurns = metrics.compressedTurns = trajectory.length
  metrics.originalTokens = metrics.compressedTokens = totalTokens

  if (totalTokens <= config.targetMaxTokens) {
    metrics.skippedUnderTarget = true
    return null
  }
  metrics.stillOverLimit = true

  let { start, end } = findProtectedIndices(trajectory, config)
  // Never *start* on an orphaned <tool_response> whose <tool_call> is in the
  // protected head.
  start = snapBoundary(trajectory, start, start, end)
  if (start >= end) return null

  // Replacing N turns with one summary saves sum(N) - summaryTargetTokens.
  const targetTokensToCompress =
    totalTokens - config.targetMaxTokens + config.summaryTargetTokens
  let accumulated = 0
  let until = start
  for (let i = start; i < end; i++) {
    accumulated += turnTokens[i]!
    until = i + 1
    if (accumulated >= targetTokensToCompress) break
  }
  if (accumulated < targetTokensToCompress && until < end) {
    until = end
  }
  // The remainder is kept verbatim, so a tail boundary on a tool turn would
  // orphan a marker.
  until = snapBoundary(trajectory, until, start, end)

  // A region no larger than the summary replacing it cannot shrink anything.
  const regionTokens = turnTokens
    .slice(start, until)
    .reduce((a, b) => a + b, 0)
  if (until <= start || regionTokens <= config.summaryTargetTokens) {
    return null
  }

  metrics.turnsCompressedStartIdx = start
  metrics.turnsCompressedEndIdx = until
  metrics.turnsInCompressedRegion = until - start
  return { start, until }
}

/** Format turns `[start, end)` for the summarization prompt (long values elided). */
export function extractTurnContentForSummary(
  trajectory: readonly TrajectoryTurn[],
  start: number,
  end: number,
): string {
  const parts: string[] = []
  for (let i = start; i < end; i++) {
    const turn = trajectory[i]!
    let value = String(turn.value ?? '')
    if (value.length > 3000) {
      value = `${value.slice(0, 1500)}\n…[${value.length - 2000} chars elided]…\n${value.slice(-500)}`
    }
    parts.push(`[Turn ${i} - ${(turn.from ?? 'unknown').toUpperCase()}]:\n${value}`)
  }
  return parts.join('\n\n')
}

/** Prompt sent to the summarizer. */
export function buildSummaryPrompt(
  content: string,
  config: TrajectoryCompressionConfig,
): string {
  return `Summarize the following agent conversation turns concisely. This summary will replace these turns in the conversation history.

Write the summary from a neutral perspective describing what the assistant did and learned. Include:
1. What actions the assistant took (tool calls, searches, file operations)
2. Key information or results obtained
3. Any important decisions or findings
4. Relevant data, file names, values, or outputs

Keep the summary factual and informative. Target approximately ${config.summaryTargetTokens} tokens.

---
TURNS TO SUMMARIZE:
${content}
---

Write only the summary, starting with "[CONTEXT SUMMARY]:" prefix.`
}

/** Ensure the summary carries the `[CONTEXT SUMMARY]:` prefix exactly once. */
export function normalizeSummary(text: string): string {
  const trimmed = text.trim()
  if (trimmed.startsWith('[CONTEXT SUMMARY]:')) return trimmed
  return trimmed ? `[CONTEXT SUMMARY]: ${trimmed}` : '[CONTEXT SUMMARY]:'
}

/**
 * Summarize with retries. Returns the fallback summary after the last
 * failure. Never throws.
 */
export async function generateSummary(
  content: string,
  config: TrajectoryCompressionConfig,
  summarize: Summarizer,
  metrics: TrajectoryMetrics,
): Promise<string> {
  const prompt = buildSummaryPrompt(content, config)
  for (let attempt = 0; attempt < config.maxRetries; attempt++) {
    try {
      metrics.summarizationApiCalls += 1
      const text = await summarize(content, prompt)
      return normalizeSummary(text)
    } catch {
      metrics.summarizationErrors += 1
      if (attempt < config.maxRetries - 1) {
        const delay = Math.min(
          30_000,
          config.retryDelay * 1000 * 2 ** attempt + Math.random() * 1000,
        )
        await new Promise(resolve => setTimeout(resolve, delay))
      }
    }
  }
  return SUMMARY_FALLBACK
}

/**
 * Head (summary notice appended to the system turn) + summary human turn +
 * verbatim tail. Finalizes the metrics.
 */
export function assembleCompressed(
  trajectory: readonly TrajectoryTurn[],
  start: number,
  until: number,
  summary: string,
  config: TrajectoryCompressionConfig,
  metrics: TrajectoryMetrics,
  countTokens: TokenCounter = roughTokenCountEstimation,
): TrajectoryTurn[] {
  const compressed: TrajectoryTurn[] = []
  for (const turn of trajectory.slice(0, start)) {
    const copy = { ...turn }
    if (copy.from === 'system' && config.addSummaryNotice) {
      copy.value = String(copy.value ?? '') + config.summaryNoticeText
    }
    compressed.push(copy)
  }
  compressed.push({ from: 'human', value: summary })
  compressed.push(...trajectory.slice(until).map(turn => ({ ...turn })))

  metrics.compressedTurns = compressed.length
  metrics.compressedTokens = countTurnTokens(compressed, countTokens).reduce(
    (a, b) => a + b,
    0,
  )
  metrics.turnsRemoved = metrics.originalTurns - metrics.compressedTurns
  metrics.tokensSaved = metrics.originalTokens - metrics.compressedTokens
  metrics.compressionRatio =
    metrics.compressedTokens / Math.max(metrics.originalTokens, 1)
  metrics.wasCompressed = true
  metrics.stillOverLimit = metrics.compressedTokens > config.targetMaxTokens
  return compressed
}

/** Compress one trajectory into the target budget. */
export async function compressTrajectory(
  trajectory: readonly TrajectoryTurn[],
  config: TrajectoryCompressionConfig,
  summarize: Summarizer,
  countTokens: TokenCounter = roughTokenCountEstimation,
): Promise<{ trajectory: TrajectoryTurn[]; metrics: TrajectoryMetrics }> {
  const metrics = emptyTrajectoryMetrics()
  const region = planCompression(trajectory, config, metrics, countTokens)
  if (!region) return { trajectory: [...trajectory], metrics }

  const summary = await generateSummary(
    extractTurnContentForSummary(trajectory, region.start, region.until),
    config,
    summarize,
    metrics,
  )
  return {
    trajectory: assembleCompressed(
      trajectory,
      region.start,
      region.until,
      summary,
      config,
      metrics,
      countTokens,
    ),
    metrics,
  }
}

/**
 * Compress a JSONL entry's `conversations` field. Returns the entry unchanged
 * (with empty metrics) when it has no conversations.
 */
export async function compressEntry(
  entry: Record<string, unknown>,
  config: TrajectoryCompressionConfig,
  summarize: Summarizer,
  countTokens: TokenCounter = roughTokenCountEstimation,
): Promise<{ entry: Record<string, unknown>; metrics: TrajectoryMetrics }> {
  if (!entry || !Array.isArray(entry.conversations)) {
    return { entry, metrics: emptyTrajectoryMetrics() }
  }
  const { trajectory, metrics } = await compressTrajectory(
    entry.conversations as TrajectoryTurn[],
    config,
    summarize,
    countTokens,
  )
  const result: Record<string, unknown> = { ...entry, conversations: trajectory }
  if (metrics.wasCompressed) result.compression_metrics = metrics
  return { entry: result, metrics }
}
