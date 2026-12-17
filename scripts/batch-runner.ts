#!/usr/bin/env bun
/**
 * Batch agent runner - run the CLI over a JSONL prompt dataset in parallel.
 *
 *   bun scripts/batch-runner.ts --dataset prompts.jsonl --batch-size 10 \
 *     --run-name my-run --workers 4 [--resume] [--max-samples 100]
 *
 * Each prompt runs as its own headless CLI process
 * (`fang -p ... --output-format stream-json`), so one crashing or wedged
 * prompt never takes a batch down. A batch writes rows to
 * `data/<run-name>/batch_N.jsonl`; `checkpoint.json` records completed
 * prompts; `--resume` skips prompts already present in the batch files,
 * matched by content rather than index (indices don't line up after a
 * partial run). `trajectories.jsonl` merges every batch and
 * `statistics.json` summarizes tool usage.
 *
 * The helpers are exported so scripts/check-batch-runner.ts can exercise
 * them without spending model calls.
 */
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
  writeSync,
} from 'fs'
import { join } from 'path'

const CLI_ENTRY = join(import.meta.dir, '..', 'src', 'entrypoints', 'cli.tsx')

/** Prompts longer than this go to the CLI on stdin (Windows caps a command line at ~32K). */
const ARGV_PROMPT_LIMIT = 8_000
const DEFAULT_BATCH_SIZE = 10
const DEFAULT_WORKERS = 4
const DEFAULT_TIMEOUT_MS = 10 * 60_000

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type PromptEntry = {
  /** Index in the valid-entry sequence (stable across runs of the same dataset). */
  index: number
  prompt: string
  data: Record<string, unknown>
}

export type ToolStats = Record<
  string,
  { count: number; success: number; failure: number }
>

export type PromptRow = {
  prompt_index: number
  prompt: string
  success: boolean
  /** Resume skips rows that are not failed. */
  failed?: boolean
  error?: string
  session_id?: string
  result?: string
  cost_usd?: number
  turns?: number
  usage?: unknown
  tool_stats: ToolStats
  duration_ms: number
}

export type Checkpoint = {
  runName: string
  completedPrompts: string[]
  batchStats: Record<string, { processed: number; skipped: number }>
  lastUpdated: string | null
}

export type Options = {
  datasetFile: string
  runName: string
  batchSize: number
  workers: number
  resume: boolean
  maxSamples?: number
  timeoutMs: number
  model?: string
}

// ---------------------------------------------------------------------------
// Dataset and batching
// ---------------------------------------------------------------------------

/** Parse JSONL dataset text, keeping entries with a non-empty `prompt`. */
export function loadDataset(text: string): {
  entries: PromptEntry[]
  warnings: string[]
} {
  const entries: PromptEntry[] = []
  const warnings: string[] = []
  text.split('\n').forEach((raw, lineIndex) => {
    const line = raw.trim()
    if (!line) return
    let data: unknown
    try {
      data = JSON.parse(line)
    } catch (error) {
      warnings.push(`line ${lineIndex + 1}: invalid JSON (${String(error)})`)
      return
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      warnings.push(`line ${lineIndex + 1}: not an object`)
      return
    }
    const prompt = (data as { prompt?: unknown }).prompt
    if (typeof prompt !== 'string' || !prompt.trim()) {
      warnings.push(`line ${lineIndex + 1}: missing 'prompt'`)
      return
    }
    entries.push({ index: entries.length, prompt, data: data as Record<string, unknown> })
  })
  return { entries, warnings }
}

/** Split entries into batches, preserving their original indices. */
export function chunk<T>(items: T[], size: number): T[][] {
  if (!Number.isInteger(size) || size < 1) {
    throw new Error('batch size must be a positive integer')
  }
  const batches: T[][] = []
  for (let start = 0; start < items.length; start += size) {
    batches.push(items.slice(start, start + size))
  }
  return batches
}

// ---------------------------------------------------------------------------
// Stream-json statistics
// ---------------------------------------------------------------------------

/**
 * Judge one tool result: an explicit `is_error` fails; otherwise JSON content
 * with a non-null `error` or `success: false` fails, and non-JSON content fails
 * only when empty or starting with `Error:` (no substring matching).
 */
export function toolCallSucceeded(result: {
  is_error?: unknown
  content?: unknown
}): boolean {
  if (result.is_error === true) return false
  const content = result.content
  let parsed: unknown = content
  if (typeof content === 'string') {
    try {
      parsed = JSON.parse(content)
    } catch {
      const text = content.trim()
      return text !== '' && !text.toLowerCase().startsWith('error:')
    }
  }
  if (!parsed || typeof parsed !== 'object') return true
  const value = parsed as { error?: unknown; success?: unknown; content?: unknown }
  if (value.error !== undefined && value.error !== null) return false
  const inner = value.content
  if (inner && typeof inner === 'object' && (inner as { error?: unknown }).error != null) {
    return false
  }
  return value.success !== false
}

/** Per-tool call counts and success/failure tallies from stream-json events. */
export function extractToolStats(events: unknown[]): ToolStats {
  const stats: ToolStats = {}
  const callNames = new Map<string, string>()
  const bump = (name: string, field: 'count' | 'success' | 'failure'): void => {
    const entry = (stats[name] ??= { count: 0, success: 0, failure: 0 })
    entry[field]++
  }
  for (const event of events) {
    if (!event || typeof event !== 'object') continue
    const record = event as { type?: string; message?: { content?: unknown } }
    if (record.type !== 'assistant' && record.type !== 'user') continue
    const content = record.message?.content
    if (!Array.isArray(content)) continue
    for (const block of content) {
      if (!block || typeof block !== 'object') continue
      const item = block as {
        type?: string
        id?: string
        name?: string
        tool_use_id?: string
        is_error?: unknown
        content?: unknown
      }
      if (record.type === 'assistant' && item.type === 'tool_use' && item.id && item.name) {
        bump(item.name, 'count')
        callNames.set(item.id, item.name)
      } else if (record.type === 'user' && item.type === 'tool_result' && item.tool_use_id) {
        const name = callNames.get(item.tool_use_id)
        if (!name) continue
        bump(name, toolCallSucceeded(item) ? 'success' : 'failure')
      }
    }
  }
  return stats
}

/** Add `stats` into `total` in place. */
export function mergeToolStats(total: ToolStats, stats: ToolStats): void {
  for (const [name, entry] of Object.entries(stats)) {
    const aggregate = (total[name] ??= { count: 0, success: 0, failure: 0 })
    aggregate.count += entry.count
    aggregate.success += entry.success
    aggregate.failure += entry.failure
  }
}

// ---------------------------------------------------------------------------
// Output files
// ---------------------------------------------------------------------------

/** Append one JSON row and fsync, so a crash never loses an acknowledged prompt. */
export function appendJsonl(path: string, row: unknown): void {
  const fd = openSync(path, 'a')
  try {
    writeSync(fd, `${JSON.stringify(row)}\n`)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

/** Write the checkpoint atomically (temp file + rename). */
export function saveCheckpoint(path: string, data: Checkpoint): void {
  data.lastUpdated = new Date().toISOString()
  const temporary = `${path}.${process.pid}.tmp`
  writeFileSync(temporary, JSON.stringify(data, null, 2))
  renameSync(temporary, path)
}

export function emptyCheckpoint(runName: string): Checkpoint {
  return { runName, completedPrompts: [], batchStats: {}, lastUpdated: null }
}

/** Load a checkpoint, or an empty one when missing, unreadable, or from another run. */
export function loadCheckpoint(path: string, runName: string): Checkpoint {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Checkpoint
    return parsed.runName === runName ? parsed : emptyCheckpoint(runName)
  } catch {
    return emptyCheckpoint(runName)
  }
}

/**
 * Prompt texts already processed, scanned from every `batch_*.jsonl`.
 * Matching on content rather than index lets resume recover when indices
 * don't line up. Failed rows are skipped so they are retried.
 */
export function completedPrompts(outputDir: string): Set<string> {
  const completed = new Set<string>()
  let files: string[]
  try {
    files = readdirSync(outputDir)
      .filter(name => /^batch_\d+\.jsonl$/.test(name))
      .sort()
  } catch {
    return completed
  }
  for (const name of files) {
    for (const line of readFileSync(join(outputDir, name), 'utf8').split('\n')) {
      if (!line.trim()) continue
      try {
        const row = JSON.parse(line) as { failed?: boolean; prompt?: unknown }
        if (row.failed) continue
        if (typeof row.prompt === 'string' && row.prompt) completed.add(row.prompt)
      } catch {
        // Torn trailing line from a crash: ignore it.
      }
    }
  }
  return completed
}

export function filterCompleted(
  entries: PromptEntry[],
  completed: Set<string>,
): { remaining: PromptEntry[]; skipped: number } {
  const remaining = entries.filter(entry => !completed.has(entry.prompt))
  return { remaining, skipped: entries.length - remaining.length }
}

/**
 * Merge every `batch_*.jsonl` into `trajectories.jsonl`, dropping failed rows
 * and invalid JSON. Returns the counts.
 */
export function mergeBatchFiles(outputDir: string): {
  kept: number
  files: number
  skipped: number
} {
  const rows: string[] = []
  let files = 0
  let skipped = 0
  let names: string[]
  try {
    names = readdirSync(outputDir)
      .filter(name => /^batch_\d+\.jsonl$/.test(name))
      .sort()
  } catch {
    names = []
  }
  for (const name of names) {
    files++
    for (const line of readFileSync(join(outputDir, name), 'utf8').split('\n')) {
      if (!line.trim()) continue
      try {
        const row = JSON.parse(line) as { failed?: boolean; discarded?: unknown }
        if (row.failed || row.discarded) {
          skipped++
          continue
        }
        rows.push(line)
      } catch {
        skipped++
      }
    }
  }
  writeFileSync(
    join(outputDir, 'trajectories.jsonl'),
    rows.length > 0 ? `${rows.join('\n')}\n` : '',
  )
  return { kept: rows.length, files, skipped }
}

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

const USAGE =
  'Usage: bun scripts/batch-runner.ts --dataset <file.jsonl> --run-name <name> ' +
  '[--batch-size 10] [--workers 4] [--resume] [--max-samples N] ' +
  '[--timeout-s 600] [--model <id>]'

/** Parse the runner's flags; throws with the usage line on a bad invocation. */
export function parseArgs(argv: string[]): Options {
  const options: Options = {
    datasetFile: '',
    runName: '',
    batchSize: DEFAULT_BATCH_SIZE,
    workers: DEFAULT_WORKERS,
    resume: false,
    timeoutMs: DEFAULT_TIMEOUT_MS,
  }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!
    const next = (): string => {
      const value = argv[++index]
      if (value === undefined) throw new Error(`${arg} needs a value\n${USAGE}`)
      return value
    }
    switch (arg) {
      case '--dataset':
        options.datasetFile = next()
        break
      case '--run-name':
        options.runName = next()
        break
      case '--batch-size':
        options.batchSize = Number(next())
        break
      case '--workers':
        options.workers = Number(next())
        break
      case '--resume':
        options.resume = true
        break
      case '--max-samples':
        options.maxSamples = Number(next())
        break
      case '--timeout-s':
        options.timeoutMs = Number(next()) * 1000
        break
      case '--model':
        options.model = next()
        break
      case '--help':
      case '-h':
        throw new Error(USAGE)
      default:
        throw new Error(`unknown argument: ${arg}\n${USAGE}`)
    }
  }
  if (!options.datasetFile) throw new Error(`--dataset is required\n${USAGE}`)
  if (!options.runName) throw new Error(`--run-name is required\n${USAGE}`)
  if (!Number.isInteger(options.batchSize) || options.batchSize < 1) {
    throw new Error(`--batch-size must be a positive integer\n${USAGE}`)
  }
  if (!Number.isInteger(options.workers) || options.workers < 1) {
    throw new Error(`--workers must be a positive integer\n${USAGE}`)
  }
  if (!(options.timeoutMs > 0)) {
    throw new Error(`--timeout-s must be positive\n${USAGE}`)
  }
  return options
}

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------

type ResultEvent = {
  type: 'result'
  subtype?: string
  is_error?: boolean
  result?: string
  session_id?: string
  total_cost_usd?: number
  num_turns?: number
  usage?: unknown
}

/** Run one prompt through the CLI and return its row (never throws). */
export async function runPrompt(entry: PromptEntry, options: Options): Promise<PromptRow> {
  const started = Date.now()
  const args = [CLI_ENTRY, '-p']
  const viaStdin = entry.prompt.length > ARGV_PROMPT_LIMIT
  if (!viaStdin) args.push(entry.prompt)
  args.push('--output-format', 'stream-json')
  if (options.model) args.push('--model', options.model)

  try {
    const child = Bun.spawn([process.execPath, ...args], {
      stdin: viaStdin ? new TextEncoder().encode(entry.prompt) : 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        // Already gone.
      }
    }, options.timeoutMs)
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    clearTimeout(timer)

    const events: unknown[] = []
    for (const line of stdout.split('\n')) {
      if (!line.trim()) continue
      try {
        events.push(JSON.parse(line))
      } catch {
        // Non-JSON noise on stdout.
      }
    }
    const resultEvent = events.find(
      (event): event is ResultEvent =>
        !!event && typeof event === 'object' && (event as { type?: string }).type === 'result',
    )
    const success =
      exitCode === 0 &&
      resultEvent !== undefined &&
      resultEvent.subtype === 'success' &&
      resultEvent.is_error !== true
    return {
      prompt_index: entry.index,
      prompt: entry.prompt,
      success,
      ...(success
        ? {}
        : {
            failed: true,
            error:
              exitCode !== 0
                ? `exit ${exitCode}: ${stderr.slice(-500)}`
                : (resultEvent?.result ?? 'no result event'),
          }),
      session_id: resultEvent?.session_id,
      result: resultEvent?.result,
      cost_usd: resultEvent?.total_cost_usd,
      turns: resultEvent?.num_turns,
      usage: resultEvent?.usage,
      tool_stats: extractToolStats(events),
      duration_ms: Date.now() - started,
    }
  } catch (error) {
    return {
      prompt_index: entry.index,
      prompt: entry.prompt,
      success: false,
      failed: true,
      error: String(error),
      tool_stats: {},
      duration_ms: Date.now() - started,
    }
  }
}

async function runBatches(
  batches: PromptEntry[][],
  outputDir: string,
  checkpointPath: string,
  checkpoint: Checkpoint,
  completed: Set<string>,
  options: Options,
): Promise<{ processed: number; toolStats: ToolStats }> {
  const toolStats: ToolStats = {}
  let processed = 0
  let nextBatch = 0

  const worker = async (): Promise<void> => {
    while (nextBatch < batches.length) {
      const batchNumber = nextBatch++
      const batch = batches[batchNumber]!
      const pending = batch.filter(entry => !completed.has(entry.prompt))
      const file = join(outputDir, `batch_${batchNumber}.jsonl`)
      let processedHere = 0
      for (const entry of pending) {
        const row = await runPrompt(entry, options)
        appendJsonl(file, row)
        mergeToolStats(toolStats, row.tool_stats)
        processedHere++
        processed++
        if (row.success) {
          completed.add(row.prompt)
        }
        checkpoint.completedPrompts = [...completed].sort()
        checkpoint.batchStats[String(batchNumber)] = {
          processed: processedHere,
          skipped: batch.length - pending.length,
        }
        console.log(
          `   ${row.success ? '✅' : '❌'} batch ${batchNumber} prompt ${entry.index} (${row.duration_ms}ms)`,
        )
        try {
          saveCheckpoint(checkpointPath, checkpoint)
        } catch (error) {
          console.log(`⚠️  checkpoint write failed: ${String(error)}`)
        }
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(options.workers, batches.length) }, () => worker()),
  )
  return { processed, toolStats }
}

async function main(): Promise<void> {
  let options: Options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error(String(error instanceof Error ? error.message : error))
    process.exit(2)
  }

  const outputDir = join('data', options.runName)
  mkdirSync(outputDir, { recursive: true })
  const checkpointPath = join(outputDir, 'checkpoint.json')

  const { entries, warnings } = loadDataset(readFileSync(options.datasetFile, 'utf8'))
  for (const warning of warnings) console.log(`⚠️  ${warning}`)
  if (entries.length === 0) {
    console.error(`No valid entries in ${options.datasetFile}`)
    process.exit(1)
  }
  const dataset =
    options.maxSamples !== undefined && options.maxSamples < entries.length
      ? entries.slice(0, options.maxSamples)
      : entries
  console.log(
    `📊 ${dataset.length} prompt(s) from ${options.datasetFile} -> ${outputDir}`,
  )

  const checkpoint = loadCheckpoint(checkpointPath, options.runName)
  const completed = new Set(checkpoint.completedPrompts)
  let runEntries = dataset
  if (options.resume) {
    const byContent = completedPrompts(outputDir)
    for (const prompt of byContent) completed.add(prompt)
    const filtered = filterCompleted(dataset, completed)
    console.log(
      `📂 resume: ${filtered.skipped} already completed, ${filtered.remaining.length} to run`,
    )
    if (filtered.remaining.length === 0) {
      console.log('✅ All prompts have already been processed!')
      return
    }
    runEntries = filtered.remaining
  }

  const batches = chunk(runEntries, options.batchSize)
  const started = Date.now()
  const { processed, toolStats } = await runBatches(
    batches,
    outputDir,
    checkpointPath,
    checkpoint,
    completed,
    options,
  )
  const merged = mergeBatchFiles(outputDir)

  const statistics = {
    runName: options.runName,
    model: options.model ?? null,
    totalPrompts: dataset.length,
    totalBatches: batches.length,
    batchSize: options.batchSize,
    processedThisRun: processed,
    completedPrompts: completed.size,
    trajectories: merged.kept,
    mergedFiles: merged.files,
    skippedRows: merged.skipped,
    durationSeconds: Math.round((Date.now() - started) / 100) / 10,
    completedAt: new Date().toISOString(),
    toolStatistics: toolStats,
  }
  writeFileSync(
    join(outputDir, 'statistics.json'),
    JSON.stringify(statistics, null, 2),
  )

  console.log('\n' + '='.repeat(70))
  console.log('📊 BATCH RUN COMPLETE')
  console.log(`   processed this run: ${processed}`)
  console.log(`   trajectories:       ${merged.kept} (${merged.files} batch file(s))`)
  console.log(`   duration:           ${statistics.durationSeconds}s`)
  const toolRows = Object.entries(toolStats).sort(
    (a, b) => b[1].count - a[1].count,
  )
  if (toolRows.length > 0) {
    console.log('\n📈 Tool usage:')
    for (const [name, stats] of toolRows) {
      const calls = stats.success + stats.failure
      const rate = calls > 0 ? Math.round((stats.success / calls) * 1000) / 10 : 0
      console.log(
        `   ${name.padEnd(28)} ${String(stats.count).padStart(5)} call(s)  ${rate}% ok`,
      )
    }
  }
  console.log(`\n💾 ${outputDir}`)
}

if (import.meta.main) {
  await main()
}
