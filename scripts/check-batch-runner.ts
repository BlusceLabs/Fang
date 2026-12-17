#!/usr/bin/env bun
/**
 * Self-checks for the batch runner helpers (this checkout has no test
 * framework; scripts/check-*.ts fill that role). No model calls are made.
 *
 * Run: bun scripts/check-batch-runner.ts
 */
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  appendJsonl,
  chunk,
  completedPrompts,
  emptyCheckpoint,
  extractToolStats,
  filterCompleted,
  loadCheckpoint,
  loadDataset,
  mergeBatchFiles,
  mergeToolStats,
  parseArgs,
  saveCheckpoint,
  toolCallSucceeded,
} from './batch-runner.js'

let passed = 0
let failed = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    passed++
    console.log(`PASS ${name}${detail ? ` - ${detail}` : ''}`)
  } else {
    failed++
    console.log(`FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

// ---------------------------------------------------------------------------
// Dataset
// ---------------------------------------------------------------------------
const dataset = loadDataset(
  [
    '{"prompt": "first"}',
    '',
    'not json',
    '{"other": 1}',
    '{"prompt": "  "}',
    '{"prompt": "second", "image": "x.png"}',
  ].join('\n'),
)
check('valid entries are kept', dataset.entries.length === 2, `${dataset.entries.length}`)
check(
  'entries keep sequential indices',
  dataset.entries[0]!.index === 0 && dataset.entries[1]!.index === 1,
)
check('extra fields are preserved', dataset.entries[1]!.data.image === 'x.png')
check('bad lines are reported', dataset.warnings.length === 3, `${dataset.warnings.length}`)

// ---------------------------------------------------------------------------
// Batching
// ---------------------------------------------------------------------------
check(
  'chunking keeps order',
  JSON.stringify(chunk([1, 2, 3, 4, 5], 2)) === JSON.stringify([[1, 2], [3, 4], [5]]),
)
let chunkThrew = false
try {
  chunk([1], 0)
} catch {
  chunkThrew = true
}
check('a zero batch size is rejected', chunkThrew)

// ---------------------------------------------------------------------------
// Tool statistics
// ---------------------------------------------------------------------------
check('an error flag fails', !toolCallSucceeded({ is_error: true }))
check('an error field fails', !toolCallSucceeded({ content: '{"error": "boom"}' }))
check('success:false fails', !toolCallSucceeded({ content: '{"success": false}' }))
check('success:true passes', toolCallSucceeded({ content: '{"success": true}' }))
check('a nested error fails', !toolCallSucceeded({ content: '{"content": {"error": "x"}}' }))
check('"Error:" text fails', !toolCallSucceeded({ content: 'Error: nope' }))
check('plain text passes', toolCallSucceeded({ content: 'done' }))
check('empty text fails', !toolCallSucceeded({ content: '' }))

const events = [
  { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Read' }] } },
  { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: false }] } },
  { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't2', name: 'Bash' }] } },
  { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't2', is_error: true }] } },
  { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'unknown' }] } },
]
const stats = extractToolStats(events)
check(
  'tool calls are counted',
  stats.Read?.count === 1 && stats.Bash?.count === 1,
  JSON.stringify(stats),
)
check('successes are tallied', stats.Read?.success === 1 && stats.Read?.failure === 0)
check('failures are tallied', stats.Bash?.failure === 1)
check('unmatched results are ignored', Object.keys(stats).length === 2)

const merged = {}
mergeToolStats(merged, stats)
mergeToolStats(merged, stats)
check('stats merge additively', merged.Read?.count === 2)

// ---------------------------------------------------------------------------
// Output files, checkpoint and resume
// ---------------------------------------------------------------------------
const sandbox = mkdtempSync(join(tmpdir(), 'fang-batch-runner-'))
try {
  const batchFile = join(sandbox, 'batch_0.jsonl')
  appendJsonl(batchFile, { prompt: 'a' })
  appendJsonl(batchFile, { prompt: 'b', failed: true })
  appendJsonl(batchFile, { prompt: 'c' })
  appendJsonl(batchFile, { prompt: 'd', discarded: true })
  const completed = completedPrompts(sandbox)
  check(
    'completed prompts are matched by content',
    completed.has('a') && completed.has('c') && !completed.has('b'),
    [...completed].join(','),
  )
  const entries = ['a', 'b', 'e'].map((prompt, index) => ({ index, prompt, data: {} }))
  const filtered = filterCompleted(entries, completed)
  check(
    'resume keeps only unprocessed prompts',
    filtered.remaining.map(entry => entry.prompt).join(',') === 'b,e' &&
      filtered.skipped === 1,
  )

  const mergedFiles = mergeBatchFiles(sandbox)
  const trajectories = readFileSync(join(sandbox, 'trajectories.jsonl'), 'utf8')
  check(
    'the merge drops failed rows',
    mergedFiles.kept === 2 && !trajectories.includes('"failed"'),
    `${mergedFiles.kept}/${mergedFiles.skipped}`,
  )

  const checkpointPath = join(sandbox, 'checkpoint.json')
  const checkpoint = emptyCheckpoint('run-a')
  checkpoint.completedPrompts = ['a']
  saveCheckpoint(checkpointPath, checkpoint)
  const reloaded = loadCheckpoint(checkpointPath, 'run-a')
  check(
    'the checkpoint round-trips',
    reloaded.completedPrompts.join(',') === 'a' && reloaded.lastUpdated !== null,
  )
  check(
    'another run gets a fresh checkpoint',
    loadCheckpoint(checkpointPath, 'run-b').completedPrompts.length === 0,
  )
} finally {
  rmSync(sandbox, { recursive: true, force: true })
}

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------
const defaults = parseArgs(['--dataset', 'd.jsonl', '--run-name', 'r'])
check(
  'defaults are applied',
  defaults.batchSize === 10 && defaults.workers === 4 && !defaults.resume,
)
const explicit = parseArgs([
  '--dataset', 'd.jsonl', '--run-name', 'r', '--batch-size', '2', '--workers', '3',
  '--resume', '--max-samples', '5', '--timeout-s', '30', '--model', 'm',
])
check(
  'flags are parsed',
  explicit.batchSize === 2 && explicit.workers === 3 && explicit.resume &&
    explicit.maxSamples === 5 && explicit.timeoutMs === 30_000 && explicit.model === 'm',
)
let missingThrew = false
try {
  parseArgs(['--dataset', 'd.jsonl'])
} catch {
  missingThrew = true
}
check('a missing run name is rejected', missingThrew)
let unknownThrew = false
try {
  parseArgs(['--dataset', 'd.jsonl', '--run-name', 'r', '--bogus'])
} catch {
  unknownThrew = true
}
check('an unknown flag is rejected', unknownThrew)

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
