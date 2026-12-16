#!/usr/bin/env bun
/**
 * Self-checks for the trajectory compressor (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-trajectory-compressor.ts
 */

import {
  compressTrajectory,
  DEFAULT_TRAJECTORY_COMPRESSION_CONFIG,
  findProtectedIndices,
  planCompression,
  snapBoundary,
  emptyTrajectoryMetrics,
  type TrajectoryTurn,
} from '../src/services/compact/trajectoryCompressor.js'

let failures = 0
function check(name: string, condition: boolean): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}`)
  }
}

const turn = (from: string, value: string): TrajectoryTurn => ({ from, value })

// ── findProtectedIndices ────────────────────────────────────────────────
const traj: TrajectoryTurn[] = [
  turn('system', 'sys'),
  turn('human', 'task'),
  turn('gpt', 'call tool'),
  turn('tool', 'result'),
  turn('gpt', 'more'),
  turn('human', 'follow up'),
  turn('gpt', 'answer'),
]
const protectedInfo = findProtectedIndices(
  traj,
  DEFAULT_TRAJECTORY_COMPRESSION_CONFIG,
)
check('protects first system/human/gpt/tool', [0, 1, 2, 3].every(i => protectedInfo.protected.has(i)))
check('protects last N turns', [3, 4, 5, 6].every(i => protectedInfo.protected.has(i)))
check('compressible window is between head and tail', protectedInfo.start === 4 && protectedInfo.end === 3 || protectedInfo.start >= protectedInfo.end)

// ── snapBoundary ───────────────────────────────────────────────────────
// Landing on a tool turn must not split its gpt/tool pair.
check('forward past a tool turn', snapBoundary(traj, 3, 0, 5) === 4)
check('clean boundary unchanged', snapBoundary(traj, 5, 0, 5) === 5)

// ── planCompression ────────────────────────────────────────────────────
const long: TrajectoryTurn[] = [
  turn('system', 'system prompt'),
  turn('human', 'do the task'),
  ...Array.from({ length: 6 }, (_, i) => [
    turn('gpt', `call ${i} ` + 'x'.repeat(2000)),
    turn('tool', `result ${i} ` + 'y'.repeat(2000)),
  ]).flat(),
  turn('gpt', 'final answer'),
  turn('human', 'thanks'),
  turn('gpt', 'done'),
]
const planMetrics = emptyTrajectoryMetrics()
const plan = planCompression(
  long,
  { ...DEFAULT_TRAJECTORY_COMPRESSION_CONFIG, targetMaxTokens: 1000 },
  planMetrics,
)
check('plans a compression region', plan !== null)
check('region starts after protected head', !!plan && plan.start >= 2)
check('region does not start/end on a tool turn', !!plan && long[plan.start]?.from !== 'tool' && (plan.until >= long.length || long[plan.until]?.from !== 'tool'))
check('metrics record region', planMetrics.turnsInCompressedRegion > 0)

const small = [turn('system', 's'), turn('human', 'hi')]
const smallMetrics = emptyTrajectoryMetrics()
check('skips trajectories under target', planCompression(small, DEFAULT_TRAJECTORY_COMPRESSION_CONFIG, smallMetrics) === null)
check('marks skipped', smallMetrics.skippedUnderTarget)

// ── compressTrajectory ────────────────────────────────────────────────
const summarize = async (_content: string, _prompt: string) => 'the middle was summarized'
const { trajectory, metrics } = await compressTrajectory(
  long,
  { ...DEFAULT_TRAJECTORY_COMPRESSION_CONFIG, targetMaxTokens: 1000, summaryTargetTokens: 50 },
  summarize,
)
check('compressed', metrics.wasCompressed && trajectory.length < long.length)
check('summary turn inserted', trajectory.some(t => t.value === '[CONTEXT SUMMARY]: the middle was summarized'))
check('head and tail preserved', trajectory[0]?.value.startsWith('system prompt') && trajectory.at(-1)?.value === 'done')
check('tokens saved positive', metrics.tokensSaved > 0)
check('notice appended to system', trajectory[0]?.value.includes('summarized to preserve context'))

// Summarizer failure falls back without throwing.
const failing = await compressTrajectory(
  long,
  { ...DEFAULT_TRAJECTORY_COMPRESSION_CONFIG, targetMaxTokens: 1000, maxRetries: 2, retryDelay: 0 },
  async () => {
    throw new Error('boom')
  },
)
check('uses fallback summary on failure', failing.trajectory.some(t => t.value.startsWith('[CONTEXT SUMMARY]: [Summary generation failed')))
check('counts summarization errors', failing.metrics.summarizationErrors === 2)

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
