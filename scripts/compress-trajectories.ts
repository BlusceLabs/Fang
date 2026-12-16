#!/usr/bin/env bun
/**
 * Trajectory compressor CLI.
 *
 * Post-processes agent trajectories (JSONL with a `conversations` array) into
 * a token budget by summarizing the middle turns. Ported from the Python
 * `trajectory_compressor.py`; see src/services/compact/trajectoryCompressor.ts
 * for the algorithm.
 *
 * Usage:
 *   bun scripts/compress-trajectories.ts --input=data/run
 *   bun scripts/compress-trajectories.ts --input=data/traj.jsonl --sample-percent=15
 *   bun scripts/compress-trajectories.ts --input=t.jsonl --output=out.jsonl --target-max-tokens=16000
 *   bun scripts/compress-trajectories.ts --input=t.jsonl --dry-run
 *   bun scripts/compress-trajectories.ts --input=t.jsonl --no-summarize
 *
 * With --no-summarize (or when the model call fails) a placeholder summary is
 * used, so the tool works offline.
 */

import { existsSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'fs'
import { basename, dirname, join } from 'path'
import {
  addTrajectoryMetrics,
  compressEntry,
  DEFAULT_TRAJECTORY_COMPRESSION_CONFIG,
  type AggregateMetrics,
  type Summarizer,
  type TrajectoryCompressionConfig,
} from '../src/services/compact/trajectoryCompressor.js'
import { queryText } from '../src/services/ai/query.js'

// ── Args ────────────────────────────────────────────────────────────────

function parseArgs(argv: string[]): Record<string, string | true> {
  const out: Record<string, string | true> = {}
  for (const arg of argv) {
    const match = /^--([^=]+)(?:=(.*))?$/.exec(arg)
    if (!match) continue
    out[match[1]!] = match[2] ?? true
  }
  return out
}

const args = parseArgs(process.argv.slice(2))
if (!args.input || args.input === true) {
  console.error(
    'Usage: bun scripts/compress-trajectories.ts --input=<file.jsonl|dir> [--output=...] [--target-max-tokens=N] [--sample-percent=N] [--seed=N] [--dry-run] [--no-summarize]',
  )
  process.exit(1)
}

const num = (value: string | true | undefined): number | undefined =>
  typeof value === 'string' && value.trim() !== '' ? Number(value) : undefined

const config: TrajectoryCompressionConfig = {
  ...DEFAULT_TRAJECTORY_COMPRESSION_CONFIG,
  ...(num(args['target-max-tokens']) !== undefined
    ? { targetMaxTokens: num(args['target-max-tokens'])! }
    : {}),
  ...(num(args['summary-target-tokens']) !== undefined
    ? { summaryTargetTokens: num(args['summary-target-tokens'])! }
    : {}),
  ...(num(args['protect-last-n-turns']) !== undefined
    ? { protectLastNTurns: num(args['protect-last-n-turns'])! }
    : {}),
}

const dryRun = args['dry-run'] === true
const noSummarize = args['no-summarize'] === true
const samplePercent = num(args['sample-percent'])
const seed = num(args.seed) ?? 42

// ── Summarizer ─────────────────────────────────────────────────────────

const summarize: Summarizer = noSummarize
  ? async (_content, _prompt) =>
      '[CONTEXT SUMMARY]: (summarization disabled - middle turns omitted)'
  : async (_content, prompt) => {
      const result = await queryText({
        system:
          'You compress agent conversation histories. Reply with the summary only.',
        messages: [{ role: 'user', content: prompt }],
        maxOutputTokens: config.summaryTargetTokens * 2,
        temperature: 0.3,
      })
      return result.text
  }

// ── JSONL helpers ──────────────────────────────────────────────────────

type Entry = Record<string, unknown>

function loadJsonl(path: string): Entry[] {
  const entries: Entry[] = []
  const lines = readFileSync(path, 'utf8').split('\n')
  lines.forEach((line, index) => {
    if (!line.trim()) return
    try {
      entries.push(JSON.parse(line) as Entry)
    } catch (error) {
      console.warn(`Skipping invalid JSON at ${basename(path)}:${index + 1}: ${String(error)}`)
    }
  })
  return entries
}

function writeJsonl(path: string, entries: Entry[]): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(
    path,
    entries.map(entry => JSON.stringify(entry)).join('\n') + '\n',
    'utf8',
  )
}

/** Deterministic sample (mulberry32 on the given seed). */
function sample<T>(items: T[], percent: number, seedValue: number): T[] {
  const count = Math.min(
    Math.max(1, Math.floor((items.length * percent) / 100)),
    items.length,
  )
  let state = seedValue >>> 0
  const rand = (): number => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const copy = [...items]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j]!, copy[i]!]
  }
  return copy.slice(0, count)
}

// ── Run ────────────────────────────────────────────────────────────────

const inputPath = String(args.input)
if (!existsSync(inputPath)) {
  console.error(`Input not found: ${inputPath}`)
  process.exit(1)
}

const isDirectory = statSync(inputPath).isDirectory()
const outputPath =
  typeof args.output === 'string'
    ? args.output
    : isDirectory
      ? inputPath.replace(/[\\/]$/, '') + '_compressed'
      : join(dirname(inputPath), basename(inputPath, '.jsonl') + '_compressed.jsonl')

const files = isDirectory
  ? (await import('fs'))
      .readdirSync(inputPath)
      .filter(f => f.endsWith('.jsonl'))
      .map(f => join(inputPath, f))
  : [inputPath]

if (files.length === 0) {
  console.warn('No JSONL files found.')
  process.exit(0)
}

const aggregate: AggregateMetrics = {
  ...(await import('../src/services/compact/trajectoryCompressor.js')).emptyAggregateMetrics(),
}

const startTime = Date.now()
for (const file of files) {
  let entries = loadJsonl(file)
  if (samplePercent !== undefined) {
    entries = sample(entries, samplePercent, seed)
  }
  console.log(`${basename(file)}: ${entries.length} trajectories`)

  if (dryRun) {
    console.log(`  (dry run) would compress to ${outputPath}`)
    continue
  }

  const out: Entry[] = []
  for (const entry of entries) {
    const { entry: compressed, metrics } = await compressEntry(
      entry,
      config,
      summarize,
    )
    addTrajectoryMetrics(aggregate, metrics)
    out.push(compressed)
  }
  writeJsonl(
    isDirectory ? join(outputPath, basename(file)) : outputPath,
    out,
  )
}

if (!dryRun) {
  const seconds = ((Date.now() - startTime) / 1000).toFixed(1)
  const ratio =
    aggregate.totalTokensAfter / Math.max(aggregate.totalTokensBefore, 1)
  console.log(
    [
      `done in ${seconds}s`,
      `${aggregate.totalTrajectories} trajectories (${aggregate.trajectoriesCompressed} compressed)`,
      `tokens ${aggregate.totalTokensBefore} -> ${aggregate.totalTokensAfter} (${(ratio * 100).toFixed(1)}%)`,
      `turns removed ${aggregate.totalTurnsRemoved}`,
      `summary calls ${aggregate.totalSummarizationCalls} (${aggregate.totalSummarizationErrors} errors)`,
    ].join('\n'),
  )
  mkdirSync(dirname(outputPath), { recursive: true })
  writeFileSync(
    isDirectory
      ? join(outputPath, 'compression_metrics.json')
      : outputPath.replace(/\.jsonl$/, '_metrics.json'),
    JSON.stringify(aggregate, null, 2),
    'utf8',
  )
}
